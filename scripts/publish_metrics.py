"""Publish a manifest-bound supplement without mutating the three primary sources."""
from __future__ import annotations

from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re

from . import aws_raw_bundle as raw
from . import metric_evidence as me
from . import dongchedi_grid as grid


def previous(site):
    manifest = json.loads((site / "data/manifest.json").read_bytes())
    found = [v for v in manifest["files"].get("additionalDataAssets", []) if v["path"] == me.ASSET]
    if not found:
        return []
    data = (site / me.ASSET).read_bytes()
    if len(found) != 1 or len(data) != found[0]["size"] or sha256(data).hexdigest() != found[0]["sha256"]:
        raise ValueError("metric archive digest mismatch")
    [feed] = json.loads(data)
    if feed.get("schema") != 1 or not isinstance(feed["records"], list):
        raise ValueError("invalid metric archive")
    return feed["records"]


def validate(item):
    expected = {"source", "series", "seriesId", "id", "price", "year", "name", "sha256",
                "values", "url", "observedOn", "dimensions"}
    if (not isinstance(item, dict) or set(item) != expected or item["source"] not in me.SOURCES
            or not all(isinstance(item[k], str) and 0 < len(item[k]) <= 512
                       and not re.search(r"[\x00-\x1f<>|]", item[k]) for k in expected - {"values", "dimensions"})
            or not re.fullmatch(me.NATIVE, item["id"]) or not re.fullmatch(me.NATIVE, item["seriesId"])
            or not re.fullmatch(r"[0-9a-f]{64}", item["sha256"]) or not re.fullmatch(r"20[0-9]{2}", item["year"])
            or not re.fullmatch(r"[1-9]\d{0,3}(?:\.\d{1,5})?", item["price"])
            or not me.edition(item["series"], item["year"], item["name"], item["price"])):
        raise ValueError("invalid metric identity")
    observed = date.fromisoformat(item["observedOn"])
    if observed.isoformat() != item["observedOn"] or observed > datetime.now(timezone.utc).date():
        raise ValueError("invalid metric date")
    url = item["url"]
    if item["source"] == "太平洋汽车":
        if (url != f"https://price.pcauto.com.cn/sg{item['seriesId']}/config.html" and
                not re.fullmatch(r"https://price\.pcauto\.com\.cn/s[1-9]\d{0,9}/config\.html", url)):
            raise ValueError("unexpected PCauto reference")
    else:
        base = next((base for base in (me.API, me.TABLE, me.PAGE) if url.startswith(base)), me.PAGE)
        delimiter = "-" if base == me.PAGE else ","
        ids = url.removeprefix(base).split(delimiter)
        if (not url.startswith(base) or not 1 <= len(ids) <= 20 or item["id"] not in ids or len(set(ids)) != len(ids)
                or not all(re.fullmatch(me.NATIVE, v) for v in ids)):
            raise ValueError("unexpected Dongchedi reference")
    values, dimensions = item["values"], item["dimensions"]
    if (not isinstance(values, dict) or not values or not values.keys() <= me.BOUNDS.keys()
            or any(me._scalar(k, v) != v or not isinstance(v, str) for k, v in values.items())
            or not isinstance(dimensions, dict) or not dimensions.keys() <= {"长(mm)", "宽(mm)", "高(mm)", "轴距(mm)"}
            or not all(isinstance(v, str) and re.fullmatch("[1-9][0-9]{2,4}", v) for v in dimensions.values())):
        raise ValueError("invalid metric reading")


def assemble(seed, history, current, tag, *, comparisons=()):
    if seed.get("schema") != 1 or not re.fullmatch("[0-9a-f]{64}", seed["baselineSha256"]):
        raise ValueError("invalid seed")
    records = {}
    for group in (seed["records"], history, current["records"] if current else []):
        seen = set()
        for item in group:
            validate(item)
            key = item["source"], item["id"]
            if key in seen:
                raise ValueError("duplicate observation of one source trim")
            seen.add(key)
            prior = records.get(key)
            if prior:
                identity = ("series", "seriesId", "year", "name", "price")
                if any(item[k] != prior[k] for k in identity):
                    raise ValueError("reassigned source ID")
                if item["observedOn"] < prior["observedOn"]:
                    continue
                # A partial refresh cannot silently drop old fields, or
                # re-label an old number with a newer URL, date and digest.
                if not prior["values"].keys() <= item["values"].keys():
                    continue
            records[key] = item
    # A captured comparison is a page observation, never a successful request
    # by this AWS batch. Do not replace a previous record or re-date its fields.
    captured = {}
    for page in comparisons:
        for entry in grid.project(page):
            validate(entry)
            key = entry["source"], entry["id"]
            if key in captured:
                raise ValueError("ambiguous desktop comparison ID")
            captured[key] = entry
    for key, entry in captured.items():
        records.setdefault(key, entry)
    counters = current["collection"] if current else {}
    for row in (counters, seed["collection"]):
        if not isinstance(row, dict) or not all(re.fullmatch("[a-zA-Z][a-zA-Z0-9_]{0,45}", key)
                                                and type(n) is int and 0 <= n <= 10000000 for key, n in row.items()):
            raise ValueError("invalid metric counters")
    if not records or len(records) > 60000:
        raise ValueError("empty or oversized metric feed")
    return {"schema": 1, "records": [records[key] for key in sorted(records)],
            "collection": {"batch": tag, "current": counters, "seed": seed["collection"],
                           "desktop": {"pages": len(comparisons), "radii": len(captured),
                                       "adopted": sum(records[k] == v for k, v in captured.items())},
                           "baselineSha256": seed["baselineSha256"]}}


def main():
    bundle = Path("aws-raw-input")
    tag = os.environ["AWS_RAW_RELEASE"]
    manifest = raw.verify(bundle, tag)
    current = None
    if "metrics" in manifest["assets"]:
        current = json.loads((bundle / raw.SOURCES["metrics"][0]).read_bytes())
        # The sidecar is subordinate to the approved batch, never an
        # instruction to accept unrelated series, dates or new primary rows.
        rows = json.loads((bundle / raw.SOURCES["dongchedi"][0]).read_bytes())
        editions = {me.edition(r.get("车系"), r.get("年款"), r.get("车型名称"), r.get("官方指导价"))
                    for r in rows}
        ids = {str(r.get("懂车帝车型ID")) for r in rows}
        for record in current["records"]:
            validate(record)
            key = me.edition(record["series"], record["year"], record["name"], record["price"])
            if key not in editions or (record["source"] == "懂车帝" and record["id"] not in ids):
                raise ValueError("metric observation outside raw batch")
    seed = json.loads(Path("config/metric-evidence.json").read_bytes())
    pages = json.loads(Path("config/dongchedi-comparisons.json").read_bytes())
    result = assemble(seed, previous(Path("src-data/published-site")), current, tag, comparisons=pages)
    encoded = json.dumps([result], ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
    if len(encoded) > 16 * 1024 * 1024:
        raise ValueError("metric evidence exceeds the publication budget")
    (Path("site") / me.ASSET).write_bytes(encoded)
    c = result["collection"]["current"]
    print("Parameter evidence records", len(result["records"]), "collection", c)
    if c.get("pageAttempts") and not c.get("pageRadii"):
        print("::warning title=懂车帝半径补采无结果::本批网页没有取得半径。请检查参数覆盖率报告中的空响应、异常表和缺项数。")
    if c.get("pcAttempts") and not c.get("pcValidTables") or c.get("directoryErrors"):
        print("::warning title=太平洋汽车补采不可用::保留已有证据，检查本批参数来源。")
    if not current and "dongchedi" in manifest["assets"]:
        print("::warning title=缺少本批补证收据::该批次仅能使用已有核验记录，不能算补采成功。")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as out:
            out.write("### 本批参数来源\n\n")
            desktop = result["collection"]["desktop"]
            out.write(f"- 懂车帝桌面配置表归档 {desktop['pages']} 页，已采用 {desktop['adopted']} 款，单独统计\n")
            out.write(f"- 懂车帝网页请求 {c.get('pageAttempts',0)}，空响应 {c.get('page_empty',0)}，"
                      f"解析到半径 {c.get('pageRadii',0)} 款\n")
            out.write(f"- 太平洋汽车有效配置表 {c.get('pcValidTables',0)}，有补充读数 {c.get('pcTrims',0)} 款\n\n")


if __name__ == "__main__":
    main()
