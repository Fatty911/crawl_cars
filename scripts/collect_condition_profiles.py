"""Replay PCauto trims from dated, public comparison tables.

Use --rows with the verified release and repeat --capture YYYY-MM-DD PATH
for each dated directory. Year URLs must be attested by a series page.
No network traffic or implicit refresh of older observations.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import date
import json
from pathlib import Path
import re

from . import metric_evidence as me
from . import pcauto_features, pcauto_specs
from .cars_data_core import pack_sheets
from .condition_observations import _body, SIZE


# Only series equivalents; the client independently checks trim, dated
# hardware and powertrain before using any alternative title.
def model_names(brand, series):
    name = me.clean(series)
    names = {name}
    if brand == "比亚迪":
        if m := re.fullmatch(r"(海豹0[678]|海狮0[5678])(?:ev|dm(?:-?i)?)", name):
            names.add(m[1])
        elif m := re.fullmatch(r"(宋pro|宋plus|唐|秦plus|汉|大唐)(?:ev|dm(?:-?i)?)", name):
            names.update({m[1], m[1] + "新能源"})
    elif brand == "东风奕派" and re.fullmatch(r"奕派00[78]", name):
        names.add("eπ" + name[2:])
    elif brand in {"极氪", "ZEEKR"} and (m := re.fullmatch(r"zeekr(\d{3}(?:gt)?|[789]x)", name)):
        names.add("极氪" + m[1])
    elif brand == "捷途山海" and (m := re.fullmatch(r"(山海[lt]\d+(?:plus)?)", name)):
        names.add("捷途" + m[1])
    elif brand == "凯翼":
        if name == "昆仑":
            names.add("凯翼昆仑")
        elif name in {"昆仑ihd", "凯翼昆仑ihd"}:
            names.update({"凯翼昆仑", "凯翼昆仑新能源"})
    elif brand == "奔驰" and (m := re.fullmatch(r"奔驰([a-z]{2,4})级", name)):
        names.add("奔驰" + m[1])
    elif brand == "哈弗" and name == "哈弗猛龙phev":
        names.add("哈弗猛龙新能源")
    elif brand == "吉利银河" and (m := re.fullmatch(r"(银河星舰\d+)(?:em-?i|ev|phev)", name)):
        names.add(m[1])
    elif brand == "吉利汽车" and name == "牛仔":
        names.add("吉利牛仔")
    elif brand == "长安" and (m := re.fullmatch(r"(长安cs55plus|逸动|长安uni-z)phev", name)):
        names.update({m[1], m[1] + "新能源"})
    elif brand == "领克" and (m := re.fullmatch(r"(领克0[69])em-?p", name)):
        names.add(m[1])
    elif brand == "东风风神":
        if m := re.fullmatch(r"风神(l7x|l7|l8)", name):
            names.add("东风" + name)
        elif name == "东风风神l8phev":
            names.add("东风风神l8")
    elif brand == "大众" and (m := re.fullmatch(r"(帕萨特|途观l)(?:phev|插电混动)", name)):
        names.add(m[1])
    elif brand == "腾势" and (m := re.fullmatch(r"(腾势(?:n9|n8l|z9gt))(?:dm|ev|phev)", name)):
        names.add(m[1])
    elif brand == "沃尔沃" and (m := re.fullmatch(r"(沃尔沃xc[69]0)phev", name)):
        names.add(m[1])
    elif brand == "路虎" and name == "路虎卫士":
        names.add("卫士")
    elif brand == "五菱汽车" and name == "五菱宏光miniev":
        names.add("宏光miniev")
    elif brand == "奇瑞QQ" and name == "qq3ev":
        names.add("奇瑞qq3ev")
    elif brand == "宾利" and (m := re.fullmatch(r"(飞驰|欧陆|添越)phev", name)):
        names.add(m[1])
    elif brand == "现代" and name == "现代ix35":
        names.add("北京现代ix35")
    elif brand == "星途" and name == "瑶光c-dm":
        names.update({"星途瑶光c-dm", "星途瑶光"})
    elif brand == "宝骏" and (m := re.fullmatch(r"(宝骏(?:云海|享境))(?:ev|phev)", name)):
        names.add(m[1])
    elif brand == "方程豹" and (m := re.fullmatch(r"(钛\d+)phev", name)):
        names.add(m[1])
    elif brand == "魏牌" and name == "魏牌v9xphev":
        names.add("魏牌v9x")
    elif brand == "仰望" and (m := re.fullmatch(r"(仰望u\d+)(?:ev|phev)", name)):
        names.add(m[1])
    elif brand == "MG" and name == "mg07ev":
        names.add("mg07")
    elif brand == "福特" and (m := re.fullmatch(r"(领睿|领裕)(?:phev|插电混动)", name)):
        names.update({m[1], m[1] + "新能源"})
    elif brand == "本田" and name == "皓影phev":
        names.update({"皓影", "皓影新能源"})
    elif brand == "丰田" and name == "威兰达phev":
        names.update({"威兰达", "威兰达新能源"})
    elif brand == "雷克萨斯" and name == "雷克萨斯nxphev":
        names.update({"雷克萨斯nx", "雷克萨斯nx新能源"})
    elif brand == "电动屋" and name == "电动屋悦01":
        names.add("悦01")
    elif brand == "英力士" and name == "掷弹兵":
        names.add("英力士掷弹兵")
    return names


def edition_prices(rows):
    allowed = set()
    for item in rows:
        key = me.edition(item.get("车系"), item.get("年款"), item.get("车型名称"), item.get("官方指导价"))
        if key:
            for name in model_names(item.get("品牌"), item["车系"]):
                allowed.add((name, key[1], key[3]))
    return allowed


def catalogue(captures):
    """Build unambiguous parent links without mixing archive dates."""
    years, series = defaultdict(set), defaultdict(set)
    for day, root in captures:
        if date.fromisoformat(day).isoformat() != day or day > date.today().isoformat():
            raise ValueError("invalid capture day")
        directory = pcauto_specs.catalog(lambda _: _body(root / "index.gz"))
        for label, code in directory.items():
            series[code].add(me.clean(label))
        for path in sorted(root.glob("sg*.gz")):
            code = path.stem[2:]
            if not re.fullmatch(me.NATIVE, code) or code not in series:
                continue
            try:
                links = pcauto_specs.year_pages(_body(path), code)
            except ValueError:
                continue
            for year, native in links.items():
                years[native].add((code, year))
    return ({k: next(iter(v)) for k, v in series.items() if len(v) == 1},
            {k: next(iter(v)) for k, v in years.items() if len(v) == 1})


def choose(items):
    """A later capture is whole. Never repair missing fields from another sheet."""
    latest = max(r["day"] for r in items)
    identity = ("seriesId", "series", "year", "name", "price")
    if len({tuple(r[k] for k in identity) for r in items}) != 1:
        return None
    candidates = [r for r in items if r["day"] == latest]
    for group in ("features", "dimensions", "values", "profile"):
        values = defaultdict(set)
        for r in candidates:
            for k, v in r[group].items():
                values[k].add(v)
        if any(len(v) > 1 for v in values.values()):
            return None
    return max(candidates, key=lambda r: (len(r["features"]), len(r["profile"]), "editionId" not in r))


def project(rows, captures):
    allowed = edition_prices(rows)
    series, years = catalogue(captures)
    observed = defaultdict(list)
    stats = Counter()
    for day, root in captures:
        for path in sorted(root.glob("s*.gz")):
            parsed = re.fullmatch(r"(sg?)([1-9]\d{0,9})\.gz", path.name)
            if not parsed:
                continue
            edition = parsed[2] if parsed[1] == "s" else None
            code, year = years.get(edition, (None, None)) if edition else (parsed[2], None)
            if code not in series:
                stats["unbound"] += 1
                continue
            try:
                trims = pcauto_specs.parse_series(_body(path), code, year_id=edition, years=year,
                                                   read_cell=pcauto_features.read_profile)
            except ValueError:
                stats["invalid"] += 1
                continue
            stats["tables"] += 1
            for record in trims:
                if (me.clean(record["series"]) != series[code] or
                        not all(isinstance(t, str) and 0 < len(t) <= 160 and
                                not re.search(r"[|<>\x00-\x1f]|://", t) for t in (record["name"], record["series"]))):
                    continue
                if (series[code], record["year"], record["price"]) not in allowed:
                    continue
                if not record.get("features"):
                    continue
                pcauto_features.validate(record["features"])
                if record.get("profile"):
                    pcauto_features.validate_profile(record["profile"])
                row = {k: record[k] for k in ("id", "seriesId", "series", "year", "name", "price",
                                              "dimensions", "sha256", "features", "values")}
                row.update(day=day, profile=record.get("profile", {}))
                if edition:
                    row["editionId"] = edition
                observed[row["id"]].append(row)
    selected = [r for k in sorted(observed) if (r := choose(observed[k]))]
    stats.update(ambiguous=len(observed) - len(selected), records=len(selected))
    if not 0 < len(selected) <= 30000:
        raise ValueError("unexpected comparison table volume")
    print(dict(stats))
    return {"version": 1, "records": selected}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rows", type=Path, required=True)
    parser.add_argument("--capture", nargs=2, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    archive = project(json.loads(args.rows.read_bytes()), [(d, Path(root)) for d, root in args.capture])
    packed = pack_sheets(archive, max_bytes=SIZE, max_compressed=1_500_000)
    with args.output.open("x", encoding="utf8", newline="\n") as out:
        out.write(json.dumps(packed, sort_keys=True, separators=(",", ":")) + "\n")
