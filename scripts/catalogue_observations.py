"""Exact China trim observations for holes and provider-level attribution.

Rebuild with python -m scripts.catalogue_observations --cache ... --rows ...
--observed-on YYYY-MM-DD --output ... . Cache inputs are public JSON/HTML,
never saved browser profiles, headers, credentials or executable page scripts.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
from datetime import date
import gzip
from hashlib import sha256
import json
from pathlib import Path
import re
import unicodedata

from .metric_evidence import ALIASES, clean, edition

TYRES = ("前轮胎规格", "后轮胎规格")
PHONE = "手机互联映射"
SEATS = ("前排座椅功能", "第二排座椅功能", "第三排座椅功能")
LISTS = {*TYRES, PHONE, *SEATS, "方向盘材质", "方向盘调节", "驾驶模式选择", "座椅材质",
         "驾驶辅助影像", "外后视镜功能", "内后视镜功能", "车窗一键升降", "近光灯", "远光灯",
         "语音识别控制系统", "多媒体充电接口", "大灯功能", "轮圈材质", "车内化妆镜", "天窗类型"}
NUMBERS = {"长(mm)": (1500, 10000), "宽(mm)": (800, 3500), "高(mm)": (800, 4500),
           "轴距(mm)": (1000, 8000), "车门数(个)": (1, 10), "座位数(个)": (1, 12),
           "整备质量(kg)": (300, 9000), "满载质量(kg)": (500, 12000),
           "最高车速(km/h)": (50, 520), "前轮距(mm)": (500, 3000), "后轮距(mm)": (500, 3000)}
SPECS = {"车身结构", "车体结构", "能源类型", "驱动方式", "变速箱类型", "车门开启方式",
         "前悬挂形式", "后悬挂形式", "转向类型", "前制动器类型", "后制动器类型", "驻车制动类型"}
LABELS = {alias: field for field, names in ALIASES.items() for alias in names}
LABELS.update({"长度(mm)": "长(mm)", "宽度(mm)": "宽(mm)", "高度(mm)": "高(mm)",
               "前轮胎规格尺寸": TYRES[0], "后轮胎规格尺寸": TYRES[1],
               "座位数": "座位数(个)", "车门数": "车门数(个)", "第一排座椅功能": SEATS[0],
               "前轮胎": TYRES[0], "后轮胎": TYRES[1], "手机互联/映射": PHONE, "手机互联": PHONE,
               "驱动形式": "驱动方式", "助力类型": "转向类型", "转向助力类型": "转向类型",
               "最大满载质量(kg)": "满载质量(kg)", "近光灯光源": "近光灯", "远光灯光源": "远光灯",
               "前悬架类型": "前悬挂形式", "后悬架类型": "后悬挂形式",
               "前悬挂类型": "前悬挂形式", "后悬挂类型": "后悬挂形式",
               "官方前备箱容积(L)": "前备厢容积(L)"})
ALLOWED = LISTS | SPECS | set(NUMBERS) | set(ALIASES)


def name_of(label):
    label = str(label).strip().replace("[", "(").replace("]", ")")
    return LABELS.get(label, label)


def label_value(field, v):
    s = unicodedata.normalize("NFKC", str(v or "")).replace("\u2060", "").replace("\u200b", "").strip()
    if not s or len(s) > 75 or re.search(r"[<>|\x00-\x1f]|://|暂无价格|待查", s):
        return ""
    if s in {"-", "—", "暂无", "×", "●", "○", "支持", "是", "不支持", "有", "无", "标配", "选配", "未配备"}:
        return ""
    if field in TYRES:
        m = re.fullmatch(r"(\d{3})/(\d\d)\s*/?\s*(Z?R)\s*(\d\d)(?:\s+\d{2,3}[A-Z])?", s, re.I)
        return f"{m[1]}/{m[2]} {m[3].upper()}{m[4]}" if m else ""
    if field in NUMBERS:
        lo, hi = NUMBERS[field]
        return s if re.fullmatch(r"[1-9]\d{0,4}", s) and lo <= int(s) <= hi else ""
    if field in ALIASES:
        from .metric_evidence import _scalar
        return _scalar(field, s) or ""
    if field == "能源类型" and not re.fullmatch(r"纯电动?|增程式(?:纯电动)?|插电(?:式)?混合(?:动力)?|油电混合(?:动力)?|汽油|柴油|(?:[汽柴]油\+)?48V轻混系统", s):
        return ""
    if field == "车身结构" and re.search("承载式|车身材料", s):
        return ""
    if field == "车体结构" and "承载式" not in s:
        return ""
    return s


def readings(field, scalar, children):
    parts = []
    if field in LISTS:
        for value, mark in children:
            v = label_value(field, value)
            if v and mark in ("●", "○", "标配", "选配", "选装", "标准配置"):
                parts.append(("○" if mark in ("○", "选配", "选装") else "●") + v)
    if parts:
        return "|".join(dict.fromkeys(parts))
    return label_value(field, scalar)


def add(target, label, scalar, children=()):
    field = name_of(label)
    if field not in ALLOWED:
        return
    value = readings(field, scalar, children)
    if value:
        if field in target and target[field] != value:
            target[field] = None  # No arbitrary winner for repeated headings.
        else:
            target[field] = value


def autohome(body, sid, *, collect=add):
    response = json.loads(body)
    obj = response.get("result") or {}
    bread = obj.get("bread") or {}
    if response.get("returncode") != 0 or str(bread.get("seriesid")) != sid:
        return
    labels = {}
    for group in obj["titlelist"]:
        for item in group["items"]:
            labels[item["titleid"]] = item["itemname"]
    for car in obj["datalist"]:
        name = re.fullmatch(r"(20\d\d)款\s+(.+)", car["specname"])
        if not name or str(car.get("year", 0)) not in ("0", name[1]):
            continue
        facts = {}
        for raw in car["paramconflist"]:
            collect(facts, labels.get(raw["titleid"]), raw.get("itemname"),
                    [(s.get("name"), s.get("value")) for s in raw.get("sublist") or []])
        yield ("汽车之家", str(car["specid"]), bread["seriesname"], name[1], name[2], car["minprice"], facts)


def yiche(body, sid, *, collect=add):
    response = json.loads(body)
    if str(response.get("status")) != "1":
        return
    titles, prices, claims = {}, {}, defaultdict(dict)
    for group in response["data"]:
        for item in group["items"]:
            label = item["name"]
            for raw in item["paramValues"]:
                native = str(raw.get("id", ""))
                if label == "车款名称":
                    info = json.loads(raw.get("baseInfo") or "{}")
                    if str(info.get("serialId")) == sid and info.get("serialName") and info.get("year"):
                        titles[native] = (info["serialName"], str(info["year"]), raw["value"]) if native not in titles else None
                elif label == "厂商指导价":
                    prices[native] = raw.get("value") if native not in prices else None
                else:
                    collect(claims[native], label, raw.get("value"),
                            [(s.get("desc"), s.get("value")) for s in raw.get("subList") or []])
    for native, identity in titles.items():
        if identity and prices.get(native):
            yield ("易车", native, *identity, prices[native], claims[native])


def dongchedi(body, request_ids, *, collect=add, allowed=ALLOWED):
    data = json.loads(body)
    if data.get("status") != "success":
        return
    payload = data["data"]
    for car in payload["car_info"]:
        native = str(car.get("car_id"))
        if native not in request_ids or not car.get("official_price"):
            continue
        facts = {}
        for item in payload["properties"]:
            field = name_of(item.get("text"))
            if field not in allowed:
                continue
            children = []
            for sub in item.get("sub_list") or []:
                status = car["info"].get(sub.get("key")) or {}
                marker = re.fullmatch(r"([●○])\s*(.*)", str(status.get("value", "")))
                if marker and (not marker[2] or marker[2] == sub.get("text")):
                    children.append((sub["text"], marker[1]))
            value = (car["info"].get(item.get("key")) or {}).get("value")
            collect(facts, field, value, children)
        yield ("懂车帝", native, car["series_name"], str(car["car_year"]).removesuffix("款"),
               car["car_name"], car["official_price"], facts, str(car["series_id"]))


def pacific(body, sid, year_id):
    from . import pcauto_specs

    def read(record, label, cell):
        if name_of(label) not in ALLOWED:
            return
        groups = []
        for child in cell.xpath('.//div[contains(@class,"text-left")]'):
            icons = child.xpath("./span/@class")
            if len(icons) == 1 and "bg-black" in icons[0].split():
                groups.append((child.text_content().strip(), "●"))
            elif len(icons) == 1 and "border-black" in icons[0].split():
                groups.append((child.text_content().strip(), "○"))
        add(record.setdefault("extra", {}), label, pcauto_specs._single_text(cell), groups)
    for row in pcauto_specs.parse_series(body, sid, year_id=year_id, read_cell=read):
        yield ("太平洋汽车", row["id"], row["series"], row["year"], row["name"], row["price"], row.get("extra", {}))


def project(cache, rows, observed):
    """Keep no raw HTML, request headers, cookies or classifier internals."""
    from . import pcauto_specs

    selected, anchors = defaultdict(set), defaultdict(set)
    for row in rows:
        identity = edition(row.get("车系"), row.get("年款"), row.get("车型名称"), row.get("官方指导价"))
        if not identity:
            continue
        missing = {k for k in ALLOWED if not row.get(k) or row.get(k) in ("-", "●", "○", "未知", "待查")}
        needed = (set(row["missingFields"]) & ALLOWED if "missingFields" in row
                  else missing | set(TYRES) | set(ALIASES))
        if not needed:
            continue
        selected[identity].update(needed)
        for vendor, field in [("汽车之家","车款ID_汽车之家"), ("易车","车款ID_易车"), ("易车","易车车型ID"),
                              ("懂车帝","车款ID_懂车帝"), ("懂车帝","懂车帝车型ID")]:
            if row.get(field):
                # Keep potential native matches for display-time series alias
                # checks. An ID still needs a matching series, year and price.
                anchors[vendor, str(row[field]), identity[1], identity[-1]].update(needed)
    year_index = json.loads((cache.parent / "year-index.json").read_bytes())
    catalog = pcauto_specs.catalog(lambda _: gzip.decompress((cache / "index.gz").read_bytes()))
    ids = set(catalog.values())
    items, rejected = {}, defaultdict(int)
    for path in sorted(cache.glob("*.gz")):
        match = re.fullmatch(r"(ah|ay|yc|ys|sg|s|dc)([1-9]\d{0,9}(?:-[1-9]\d{0,9}){0,19})(?:_(20\d{2}))?\.gz", path.name)
        if not match:
            continue
        prefix, sid, requested_year = match.groups()
        if ("-" in sid and prefix != "dc") or (prefix == "ay") != bool(requested_year):
            raise ValueError("unrecognised input reference")
        with gzip.open(path, "rb") as src:
            body = src.read(16 * 1024 * 1024 + 1)
        if not 0 < len(body) <= 16 * 1024 * 1024:
            raise ValueError("invalid response size")
        digest = sha256(body).hexdigest()
        try:
            if prefix in ("ah", "ay"):
                parsed = [r for r in autohome(body, sid) if not requested_year or r[3] == requested_year]
            elif prefix == "yc":
                parsed = list(yiche(body, sid))
            elif prefix == "ys":
                names = json.loads(body)["data"][0]["items"][0]["paramValues"]
                if len(names) != 1 or str(names[0]["id"]) != sid:
                    raise ValueError("unexpected individual Yiche trim")
                sid = str(json.loads(names[0]["baseInfo"])["serialId"])
                parsed = [r for r in yiche(body, sid) if r[1] == match[2]]
            elif prefix == "dc":
                parsed = list(dongchedi(body, sid.split("-")))
            else:
                edition_id = sid if prefix == "s" else None
                if edition_id:
                    sid, _ = year_index[edition_id]
                if sid not in ids:
                    continue
                parsed = list(pacific(body, sid, edition_id))
        except (ValueError, KeyError, TypeError, AttributeError):
            rejected[prefix] += 1
            continue
        for vendor, native, series, year, name, price, facts, *actual_series in parsed:
            key = edition(series, year, name, price)
            if not key or not re.fullmatch(r"[1-9]\d{0,11}", native):
                continue
            require = selected.get(key,set()) | anchors.get((vendor,native,key[1],key[3]),set())
            fields = {k:v for k,v in facts.items() if k in require and v}
            if not fields:
                continue
            item = dict(source=vendor, id=native, series=series, year=year, name=name, price=key[3],
                        sha256=digest, values=fields, seriesId=actual_series[0] if actual_series else sid)
            if prefix == "s":
                item["editionId"] = match[2]
            previous = items.get((vendor,native))
            if previous and previous["values"] == fields and all(previous[k] == item[k] for k in ("name","year","price","series","seriesId")):
                continue
            items[vendor,native] = item if (vendor,native) not in items else None
    print("Rejected tables:", dict(rejected))
    return {"version": 1, "observedOn": observed, "records": [x for x in items.values() if x]}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--cache", type=Path, required=True)
    ap.add_argument("--rows", type=Path, required=True)
    ap.add_argument("--output", type=Path, required=True)
    ap.add_argument("--observed-on", required=True)
    args = ap.parse_args()
    if date.fromisoformat(args.observed_on) > date.today():
        ap.error("future snapshot")
    doc = project(args.cache, json.loads(args.rows.read_bytes()), args.observed_on)
    if not doc["records"]:
        ap.error("no evidence")
    print("Trim observations:", len(doc["records"]))
    with args.output.open("x",encoding="utf-8",newline="\n") as stream:
        enc = lambda x: json.dumps(x,ensure_ascii=False,sort_keys=True,separators=(",", ":"))
        records = doc.pop("records")
        stream.write(enc(doc)[:-1] + ',"records":[\n' + ",\n".join(map(enc,records)) + "\n]}\n")
