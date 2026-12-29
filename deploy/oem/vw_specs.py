"""FAW-Volkswagen's public model selector and its aligned configuration columns."""
from __future__ import annotations

import json
import re
import unicodedata


_HOME = "https://vw.faw-vw.com/"
FAW_MENU = _HOME + "api/business/home/series/all"
FAW_TABLE = _HOME + "api/business/home/attr/new?vsid="
FAW_PAGE = _HOME + "#/CarParamDetails?vsid="

# Separate generations, packs and powertrains remain in the displayed column
# name. This map selects the local series, never a price, trim or feature.
_SERIES = {
    "迈腾": "迈腾", "迈腾3000万辆甄选款": "迈腾", "迈腾PHEV": "迈腾PHEV",
    "速腾L": "速腾", "速腾3000万辆甄选款": "速腾", "全新速腾S": "速腾",
    "探岳L": "探岳", "探岳3000万辆甄选款": "探岳", "探岳L PHEV": "探岳L PHEV",
    "探岳X": "探岳X", "探歌": "探歌", "全新揽境": "揽境",
    "全新揽巡": "揽巡", "揽巡": "揽巡", "高尔夫": "高尔夫", "高尔夫GTI": "高尔夫GTI",
    "CC3000万辆甄选款": "一汽-大众CC", "CC猎装车3000万辆甄选款": "一汽-大众CC", "宝来": "宝来",
}


def _data(raw):
    if not isinstance(raw, bytes) or len(raw) > 3_000_000:
        raise ValueError("invalid VW catalogue response")
    obj = json.loads(raw.decode("utf-8"))
    if not isinstance(obj, dict) or obj.get("code") != 200:
        raise ValueError("unavailable VW catalogue")
    return obj.get("data")


def faw_series_name(raw_name, *, allow_dynamic=False):
    if not isinstance(raw_name, str):
        return ""
    cleaned = raw_name.strip()
    if cleaned in _SERIES:
        return _SERIES[cleaned]
    if not allow_dynamic:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9\u4e00-\u9fff .+-]{2,36}", cleaned):
        return ""
    # Strip marketing launch prefixes/editions while keeping actual model lines.
    name = re.sub(r"^(?:全新一代|全新|新一代)", "", cleaned)
    name = re.sub(r"(?:3000万辆甄选款|众享款|纪念版|焕新款)$", "", name).strip()
    return name if len(name) >= 2 else ""


def faw_sources(raw, *, allow_dynamic=False):
    """Build fixed-origin registry entries from the public FAW-VW menu."""
    rows = _data(raw)
    if not isinstance(rows, list) or not 0 < len(rows) <= 120:
        raise ValueError("invalid VW model selector")
    result, seen = [], set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("invalid VW series")
        name, sid = row.get("seriesName"), row.get("id")
        if type(sid) is not int or not 0 < sid < 1000000 or sid in seen:
            raise ValueError("invalid or duplicate VW series id")
        seen.add(sid)
        series = faw_series_name(name, allow_dynamic=allow_dynamic)
        if series:
            result.append([f"fawSpec{sid}", FAW_TABLE + str(sid), series])
    return result


def _metadata(sid, code, cells, compact):
    result = {"year": "", "sourceUrl": FAW_PAGE + sid, "modelCode": code}
    readings = {}
    for label, value in cells:
        readings.setdefault(compact(label), set()).add(compact(value))
    for k, values in readings.items():
        if len(values) != 1:
            continue
        v = next(iter(values))
        if k == "变速箱型式":
            if re.search("DSG|双离合", v, re.I):
                result["gear"] = "dsg"
            elif "自动" in v:
                result["gear"] = "auto"
            elif "手动" in v:
                result["gear"] = "manual"
        elif k == "最小转弯直径(m)" and re.fullmatch(r"\d{1,2}(?:\.\d{1,3})?", v) and 4 < float(v) < 30:
            # Never use this direct diameter as a radius or a blank-cell fill.
            result["diameter"] = v
        elif k == "CLTC纯电续航(km)" and re.fullmatch(r"\d{2,4}", v):
            result["electricKm"] = v
    return result


def _value(raw):
    value = unicodedata.normalize("NFKC", raw).strip()
    if value == "O":
        return "○"
    if re.fullmatch(r"O[0-9]{1,3}(?:/O[0-9]{1,3})*", value):
        # A numbered pack is not the individual option. Preserve its code(s).
        return "○ 选装包 " + value
    return raw


def faw_columns(key, url, series, raw, price, compact, *, allow_dynamic=False):
    """Reject a changed order in any section, including its repeated price row."""
    ref = re.fullmatch(r"fawSpec([1-9]\d{0,5})", key)
    if not ref or url != FAW_TABLE + ref[1]:
        raise ValueError("invalid VW origin")
    body = _data(raw)
    if not isinstance(body, dict):
        raise ValueError("invalid VW sheet")
    size, models, groups = body.get("size"), body.get("vs"), body.get("data")
    if (type(size) is not int or not 0 < size <= 32 or not isinstance(models, list) or len(models) != 1
            or not isinstance(models[0], dict) or not isinstance(groups, list) or not 1 <= len(groups) <= 48):
        raise ValueError("invalid VW sheet shape")
    model = models[0].get("name")
    if not isinstance(model, str) or faw_series_name(model, allow_dynamic=allow_dynamic) != series or not series:
        raise ValueError("VW series mismatch")
    result = [[] for _ in range(size)]
    amounts = names = codes = None
    for group in groups:
        if not isinstance(group, dict) or not isinstance(group.get("name"), str):
            raise ValueError("invalid VW section")
        prices, rows, titles = group.get("pList"), group.get("vList"), group.get("tList")
        if (not isinstance(prices, list) or len(prices) != size or not all(isinstance(v, dict) for v in prices)
                or not isinstance(rows, list) or not isinstance(titles, list) or len(rows) != len(titles)):
            raise ValueError("invalid VW section width")
        section = group["name"].strip()
        current = [v.get("modelCode") for v in prices]
        msrp = [v.get("price") for v in prices]
        if (current != group.get("mList") or not all(isinstance(v, str) and re.fullmatch(
                r"[A-Za-z0-9 _+-]{1,40}", v) for v in current) or len(set(current)) != size
                or not all(type(v) is int and v > 0 for v in msrp)
                or codes is not None and (current != codes or msrp != amounts)):
            raise ValueError("VW model or price order changed")
        codes, amounts = current, msrp
        for head, row in zip(titles, rows, strict=True):
            if not isinstance(row, dict) or not isinstance(head, dict):
                raise ValueError("invalid VW feature")
            label, labels, cells = row.get("titleName"), row.get("cxName"), row.get("value")
            if (not isinstance(label, str) or not label.strip() or head.get("name") != label
                    or not isinstance(head.get("key"), str) or head["key"] != row.get("keyVal")
                    or not isinstance(labels, list) or len(labels) != size or not all(
                        isinstance(n, str) and n.startswith(model + " / ") and n.split(" / ", 1)[1].strip()
                        for n in labels) or len(set(map(compact, labels))) != size
                    or not isinstance(cells, list) or len(cells) != size
                    or names is not None and labels != names):
                raise ValueError("VW trim order or attribute changed")
            names = labels
            if "限时价" in section:
                continue
            if re.search(r"选装|特别版|套装|权益|包$", section):
                label = "选装包 · " + section + " · " + label
            for target, cell in zip(result, cells, strict=True):
                if not isinstance(cell, str):
                    raise ValueError("invalid VW feature cell")
                target.append((label, _value(cell)))
    if not names:
        raise ValueError("no VW columns")
    parsed = [(n, price(str(amount)), cells) for n, amount, cells in zip(names, amounts, result, strict=True)]
    meta = {n: _metadata(ref[1], code, cells, compact) for n, code, cells in zip(names, codes, result, strict=True)}
    return parsed, meta
