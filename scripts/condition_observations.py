"""Reproduce field-specific, independent witnesses from dated public parameter tables.

Only source names, identity anchors, selected public specification tokens and
response digests are published. No fetcher, headers or browser state are needed.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import date
import gzip
from hashlib import sha256
import json
from pathlib import Path
import re
import unicodedata

from . import catalogue_observations as catalogue
from .cars_data_core import pack_sheets
from .metric_evidence import edition, NATIVE

# Canonical names retain the difference between a dedicated switch and an
# operation in a longer list. A generic phone-control tick says nothing about start.
SWITCHES = {
    "远程启动功能": "远程启动", "发动机远程启动": "远程启动", "远程启动": "远程启动",
    "自动头灯": "自动大灯", "自动大灯": "自动大灯", "热泵空调": "热泵空调", "热泵管理系统": "热泵空调",
    "整体主动转向系统": "整体主动转向系统", "后轮主动转向系统": "整体主动转向系统",
    "座椅记忆": "座椅记忆", "外后视镜记忆": "外后视镜记忆", "后视镜记忆": "外后视镜记忆",
    "哨兵模式": "哨兵模式/千里眼", "哨兵模式/千里眼": "哨兵模式/千里眼", "哨兵(千里眼)模式": "哨兵模式/千里眼",
    "前排座椅放平": "前排座椅放平", "雨量感应式雨刷": "雨量感应式雨刷",
    "胎压显示": "胎压显示", "胎压显示功能": "胎压显示", "蓝牙钥匙": "蓝牙钥匙",
    "手机蓝牙钥匙": "手机蓝牙钥匙", "UWB钥匙": "UWB钥匙", "UWB数字钥匙": "UWB数字钥匙",
}
MEMBERS = {
    "远程控制": ("手机App远程控制", {"车辆启动", "发动机启动", "远程启动", "空调控制", "车门控制", "车窗控制",
                              "充电控制", "充电管理", "鸣笛闪灯", "远程空调", "远程车门"}),
    "大灯功能": ("大灯功能", {"自动开闭", "自动头灯", "自动大灯"}),
    "钥匙类型": ("蓝牙/数字钥匙", {"手机蓝牙钥匙", "蓝牙钥匙", "UWB钥匙", "UWB数字钥匙", "蓝牙", "UWB"}),
    "感应雨刷方式": ("感应雨刷方式", {"雨量感应式", "雨量感应"}),
    "胎压监测系统": ("胎压监测系统", {"胎压显示", "胎压报警", "胎压胎温显示"}),
    "电动座椅记忆功能": ("座椅记忆", {"驾驶位", "主驾驶位", "副驾驶位", "后排", "前排", "第二排"}),
    "外后视镜功能": ("外后视镜功能", {"记忆", "后视镜记忆", "位置记忆"}),
}
for alias in ("手机APP远程功能", "手机App远程控制", "远程控制功能", "手机APP远程控制", "手机远程控制"):
    MEMBERS[alias] = MEMBERS["远程控制"]
for alias in ("胎压监测功能", "胎压监测"):
    MEMBERS[alias] = MEMBERS["胎压监测系统"]
for alias in ("遥控钥匙类型", "蓝牙/数字钥匙"):
    MEMBERS[alias] = MEMBERS["钥匙类型"]
for alias in ("前排座椅功能", "第二排座椅功能", "第一排座椅功能"):
    MEMBERS[alias] = (catalogue.name_of(alias), {"记忆"})
MEMBERS["感应雨刷功能"] = MEMBERS["感应雨刷方式"]
AXES = ("长(mm)", "宽(mm)", "高(mm)", "轴距(mm)")
FIELDS = set(SWITCHES) | set(MEMBERS) | set(AXES) | {"能源类型", "驱动方式", "座位数(个)", "整备质量(kg)"}
MARKS = {"●": "●", "标配": "●", "标准配置": "●", "○": "○", "选装": "○", "选配": "○",
         "支持": "支持", "有": "支持", "是": "支持", "不支持": "×", "未配备": "×", "×": "×"}
SIZE = 16 * 1024 * 1024
CODE = re.compile(r"(ah|ay|yc|ys|sg|s|dc)([1-9]\d{0,9}(?:-[1-9]\d{0,9}){0,19})(?:_(20\d{2}))?\.gz")


def _plain(value):
    return unicodedata.normalize("NFKC", value).strip() if isinstance(value, str) else ""


def _mark(value):
    return MARKS.get(re.sub(r"^(○|选装|选配)\s*(?:\d{1,7}元|暂无价格|\(\d{1,7}元\))$", r"\1", _plain(value)))


def _put(output, field, value):
    if not value:
        return
    items = output.get(field, "").split("|") if field in output else []
    if value not in items:
        items.append(value)
    output[field] = "|".join(items)


def capture(output, label, scalar, children=()):
    """Read the provider's own marks, never borrow a mark from another item."""
    name = catalogue.name_of(_plain(label))
    if name not in FIELDS:
        return
    if name in SWITCHES:
        pairs = list(children)
        raw = [_plain(scalar)] + [_plain(v) for title, v in pairs if not _plain(title)]
        for word in raw:
            _put(output, SWITCHES[name], _mark(word))
    elif name in MEMBERS:
        field, accepted = MEMBERS[name]
        for word, mark in children:
            member = _plain(word)
            grade = _mark(mark)
            if member in accepted and grade in ("●", "○"):
                _put(output, field, grade + member)
        if isinstance(scalar, str):
            for token in re.split(r"[|/、，,]", _plain(scalar)):
                match = re.fullmatch(r"(●|○|标配|选配|选装)?\s*(.+)", token.strip())
                if match and match[2] in accepted:
                    _put(output, field, MARKS.get(match[1], "") + match[2])
    else:
        catalogue.add(output, name, scalar, children)


def capture_wide(row):
    result = {}
    for key, raw in row.items():
        base, sep, member = key.partition(" - ")
        if base not in FIELDS or not isinstance(raw, str) or len(raw) > 800:
            continue
        if sep:
            capture(result, base, None, [(member, raw)])
        else:
            for value in raw.split("|"):
                capture(result, base, value)
    return {k: v for k, v in result.items() if v and k not in AXES and k not in catalogue.NUMBERS
            and k not in catalogue.SPECS}


def _body(path):
    with gzip.open(path, "rb") as fp:
        body = fp.read(SIZE + 1)
    if not 0 < len(body) <= SIZE:
        raise ValueError("invalid cached specification size")
    return body


def _entries(prefix, sid, year, body, years, series_ids):
    if prefix in ("ah", "ay"):
        for rec in catalogue.autohome(body, sid, collect=capture):
            if not year or rec[3] == year:
                yield rec[:7] + (sid, None)
    elif prefix in ("yc", "ys"):
        serial = sid
        if prefix == "ys":
            ids = json.loads(body)["data"][0]["items"][0]["paramValues"]
            if len(ids) != 1 or str(ids[0]["id"]) != sid:
                raise ValueError("unexpected individual trim")
            serial = str(json.loads(ids[0]["baseInfo"])["serialId"])
        for rec in catalogue.yiche(body, serial, collect=capture):
            if prefix != "ys" or rec[1] == sid:
                yield rec[:7] + (serial, None)
    elif prefix == "dc":
        yield from (rec + (None,) for rec in catalogue.dongchedi(
            body, sid.split("-"), collect=capture, allowed=FIELDS))
    else:
        from . import pcauto_features, pcauto_specs

        series, target = (years[sid] if prefix == "s" else (sid, None))
        if series not in series_ids:
            return
        for rec in pcauto_specs.parse_series(body, series, years=target,
                                            year_id=sid if target else None, read_cell=pcauto_features.read_cell):
            yield (rec["source"], rec["id"], rec["series"], rec["year"], rec["name"], rec["price"],
                   {**rec["dimensions"], **rec.get("features", {})}, series, sid if target else None)


def _year_index(cache, series_ids):
    """Only follow a historical table identity established by its parent catalogue."""
    from . import pcauto_specs

    links = {}
    for path in sorted(cache.glob("sg*.gz")):
        sid = path.stem[2:]
        if sid not in series_ids:
            continue
        try:
            years = pcauto_specs.year_pages(_body(path), sid)
        except ValueError:
            continue
        for year, native in years.items():
            pair = sid, year
            links[native] = pair if links.get(native, pair) == pair else None
    return {k: v for k, v in links.items() if v}


def combine(newer, older, excluded=()):
    """Use previous captures for missing IDs only. Do not mix editions or renew dates."""
    if older["observedOn"] >= newer["observedOn"]:
        raise ValueError("expected older observations")
    identities = {(r["source"], r["id"]) for r in newer["records"]}
    identities.update(excluded)
    additions = [dict(r, day=older["observedOn"]) for r in older["records"]
                 if (r["source"], r["id"]) not in identities]
    return {**newer, "records": [*newer["records"], *additions]}


def project(cache, rows, day, excluded=None):
    """Include only columns for an existing edition or its own provider-native key."""
    from . import pcauto_specs

    if date.fromisoformat(day) > date.today():
        raise ValueError("future observation")
    keys, anchors = set(), set()
    native_fields = {"汽车之家": ["车款ID_汽车之家", "汽车之家车款ID"], "懂车帝": ["车款ID_懂车帝", "懂车帝车型ID"],
                     "易车": ["车款ID_易车", "易车车型ID"]}
    for row in rows:
        key = edition(row.get("车系"), row.get("年款"), row.get("车型名称"), row.get("官方指导价"))
        if not key:
            continue
        keys.add(key)
        for source, ids in native_fields.items():
            for id_field in ids:
                if row.get(id_field):
                    anchors.add((source, str(row[id_field]), key[1], key[3]))
    series_ids = set(pcauto_specs.catalog(lambda _: _body(cache / "index.gz")).values())
    years = _year_index(cache, series_ids)
    records = {}
    rejected = Counter()
    for path in sorted(cache.glob("*.gz")):
        match = CODE.fullmatch(path.name)
        if not match:
            continue
        prefix, sid, year = match.groups()
        if (prefix != "dc" and "-" in sid) or (prefix == "ay") != bool(year):
            raise ValueError("invalid table filename")
        body = _body(path)
        digest = sha256(body).hexdigest()
        try:
            observations = list(_entries(prefix, sid, year, body, years, series_ids))
        except (ValueError, KeyError, IndexError, TypeError, AttributeError):
            rejected[prefix] += 1
            continue
        for source, native, series, version, title, price, values, serial, edition_id in observations:
            key = edition(series, version, title, price)
            if (not key or not all(re.fullmatch(NATIVE, v) for v in (native, serial))
                    or not all(isinstance(v, str) and 0 < len(v) <= 160 and not re.search(
                        r"[|\x00-\x1f<>]|://", v) for v in (series, title))
                    or key not in keys and (source, native, key[1], key[3]) not in anchors):
                continue
            data = {k: v for k, v in values.items() if v and len(v) <= 600 and not re.search(
                r"[\x00-\x1f<>]|://", v)}
            if not data:
                continue
            item = dict(source=source, id=native, seriesId=serial, series=series, year=key[1], name=title,
                        price=key[3], sha256=digest, values=data)
            if edition_id:
                item["editionId"] = edition_id
            owner = source, native
            if owner in records:
                prior = records[owner]
                if prior and all(prior[k] == item[k] for k in ("seriesId", "series", "year", "name", "price", "values")):
                    continue
                records[owner] = None
            else:
                records[owner] = item
    selected = [records[k] for k in sorted(records) if records[k]]
    if excluded is not None:
        excluded.update(k for k, record in records.items() if not record)
    if not selected or len(selected) > 30000:
        raise ValueError("empty or oversized selection")
    print("Rejected tables", dict(rejected), "ambiguous", sum(v is None for v in records.values()))
    print("Bound trim candidates", dict(Counter(v["source"] for v in selected)))
    return {"version": 1, "observedOn": day, "records": selected}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--rows", type=Path, required=True)
    parser.add_argument("--observed-on", required=True)
    parser.add_argument("--prior-cache", type=Path)
    parser.add_argument("--prior-day")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    rows = json.loads(args.rows.read_bytes())
    ambiguous = set()
    result = project(args.cache, rows, args.observed_on, ambiguous)
    if args.prior_cache or args.prior_day:
        if not args.prior_cache or not args.prior_day:
            parser.error("previous cache and date must be supplied together")
        result = combine(result, project(args.prior_cache, rows, args.prior_day), ambiguous)
    print("Total distinct source identities", len(result["records"]))
    data = pack_sheets(result, max_bytes=SIZE, max_compressed=1_500_000)
    with args.output.open("x", encoding="utf8", newline="\n") as target:
        target.write(json.dumps(data, sort_keys=True, separators=(",", ":")) + "\n")
