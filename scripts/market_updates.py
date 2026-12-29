"""Carry dated price, software and trim observations across partial AWS releases."""
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re

from .aws_raw_bundle import SOURCES, verify
from .condition_observations import capture_wide
from .metric_evidence import ALIASES, _scalar, edition

ASSET = "data/market-observations.json"
PRICE = "经销商参考价"
FIELDS = {
    "经销商报价": PRICE, "城市参考价": PRICE, PRICE: PRICE,
    "哨兵模式_千里眼": "哨兵模式/千里眼", "哨兵模式": "哨兵模式/千里眼",
    "哨兵模式/千里眼": "哨兵模式/千里眼", "哨兵(千里眼)模式": "哨兵模式/千里眼",
    "辅助驾驶系统": "辅助驾驶系统", "辅助驾驶操作系统": "辅助驾驶操作系统",
    "辅助驾驶路段": "辅助驾驶路段", "导航辅助驾驶": "导航辅助驾驶",
    "NOA城市领航": "NOA城市领航", "高速辅助驾驶": "高速辅助驾驶", "OTA升级": "OTA升级",
    "远程启动功能": "远程启动", "远程启动": "远程启动",
    "车载智能系统": "车载智能系统", "手机App远程控制": "手机App远程控制",
    "手机APP远程功能": "远程控制", "远程控制功能": "远程控制",
}


def previous(site):
    manifest = json.loads((site / "data/manifest.json").read_bytes())
    matches = [e for e in manifest["files"].get("additionalDataAssets", []) if e["path"] == ASSET]
    if not matches:
        return {}
    raw = (site / ASSET).read_bytes()
    if (len(matches) != 1 or len(raw) != matches[0]["size"]
            or sha256(raw).hexdigest() != matches[0]["sha256"]):
        raise ValueError("market observations differ from verified manifest")
    # A single verified JSON chunk. Keep the original batch of each fact.
    [observations] = json.loads(raw)
    if not isinstance(observations, dict):
        raise ValueError("invalid market observations")
    return observations


def equipment_groups(row):
    """Use the status on each named subitem, never infer it from adjacent values."""
    groups = {}
    for key, value in row.items():
        # Keep inline grades before the wide-row merge. Use the mark on
        # each item only. Unmarked names are not evidence of an explicit mark.
        if isinstance(value, str) and key in {
            "电池温度管理", "电池温度管理系统", "辅助驾驶级别", "辅助驾驶等级", "驾驶辅助级别",
        }:
            pattern = (r"液态冷却|液冷|低温加热|电池预加热|风冷|直冷|冷媒直冷|冷媒冷却"
                       if "温度管理" in key else r"L[0-5]级?")
            for part in re.split(r"[|/／、]", value):
                marked = re.fullmatch(r"(●|标配|标准配置|○|◯|选装|选配)\s*(" + pattern + ")", part.strip())
                if marked:
                    slot = int(marked[1] in {"○", "◯", "选装", "选配"})
                    groups.setdefault(key, [set(), set()])[slot].add(marked[2])
        # Autohome can return an entire option list in one field. Require
        # explicit marks, complete typed values and no unparsed remainder.
        if isinstance(value, str) and key in {
            "前轮胎规格", "后轮胎规格", "摄像头数量", "车内摄像头数量", "车外摄像头数量",
            "超声波雷达数量", "毫米波雷达数量", "激光雷达数量",
        }:
            syntax = r"\d{3}/\d{2}\s*Z?R\d{2}" if "轮胎" in key else r"\d{1,2}(?:个|颗)?"
            parts = [re.fullmatch(r"([●○◯])\s*(" + syntax + ")", item.strip(), re.I)
                     for item in re.split(r"\||\s+/\s+", value)]
            if parts and all(parts):
                for part in parts:
                    slot = 0 if part[1] == "●" else 1
                    groups.setdefault(key, [set(), set()])[slot].add(part[2])
        field, sep, label = key.partition(" - ")
        label = label.strip()
        if (not sep or not field or not label or len(label) > 128 or len(field) > 96
                or not isinstance(value, str) or "|" in label or "选装包" in field
                or re.fullmatch(r"[-●○]+|暂无价格|选装|选配|标配|不支持|待查|未知|[\d.]+元", label)):
            continue
        text = value.strip()
        if "|" in text or re.search("未配备|不支持|不可选|停售|待开通|停止选", text):
            continue
        if re.match(r"^(?:[○◯]|选配|选装)", text):
            slot = 1
        elif re.match(r"^(?:●|标配|标准配置|支持|[√✓])", text):
            slot = 0
        else:
            continue
        groups.setdefault(field, [set(), set()])[slot].add(label)
    return {name: [sorted(standard), sorted(optional)] for name, (standard, optional) in groups.items()
            if not standard.intersection(optional)}


# Keep a narrow, dated copy of trim-level readings before the wide merge can
# combine values across model variants. Keys deliberately distinguish scopes.
TRIM_COUNTS = ("摄像头数量", "车内摄像头数量", "车外摄像头数量", "毫米波雷达数量",
               "超声波雷达数量", "激光雷达数量", "扬声器数量")
SPARE = {"无": "无备胎", "无备胎": "无备胎", "补胎工具": "仅补胎工具",
         "仅补胎工具": "仅补胎工具", "非全尺寸": "非全尺寸", "全尺寸": "全尺寸"}


def _reading(field, text):
    if field == "备胎":
        return SPARE.get(text)
    if field == "超声波雷达数量":
        layout = re.fullmatch(r"前([1-9]\d?)个[/／]后([1-9]\d?)个", text)
        if layout:
            total = int(layout[1]) + int(layout[2])
            return str(total) if total < 80 else None
    suffix = "个|只|喇叭|扬声器" if field == "扬声器数量" else "个|颗"
    count = re.fullmatch(r"(0|[1-9]\d?)(?:\.0+)?(?:" + suffix + ")?", text)
    return count[1] if count and int(count[1]) < 80 else None


SENSOR_COLUMNS = ("摄像头数量", "毫米波雷达数量", "超声波雷达数量")


def unambiguous_guide_price(raw):
    """Accept repeated representations of one positive MSRP without rounding."""
    if not isinstance(raw, str) or len(raw) > 256:
        return None
    amounts = set()
    for item in raw.split("|"):
        match = re.fullmatch(r"([1-9][0-9]{0,3})(?:\.([0-9]+))?万", item.strip())
        if not match:
            return None
        fraction = (match[2] or "").rstrip("0")
        amounts.add(match[1] + ("." + fraction if fraction else "") + "万")
    return next(iter(amounts)) if len(amounts) == 1 else None


def unknown_sensor_choices(row):
    """Describe only a demonstrably unselected list. Never treat its labels as readings."""
    result = {}
    for name in SENSOR_COLUMNS:
        # A real scalar, an option, a partial list or a qualified count defeats
        # this diagnosis. Legacy records are matched again before use in Pages.
        if row.get(name) != "待查" or row.get(name + "(个)") not in (None, "", "-"):
            continue
        choices = [(k[len(name)+3:], v) for k, v in row.items() if k.startswith(name + " - ")]
        if not 2 <= len(choices) <= 32:
            continue
        if all(re.fullmatch(r"[1-9]\d?", k) and int(k) < 80 and v in ("待查", "", "-") for k, v in choices):
            unknown = [k for k, v in choices if v == "待查"]
            if len(unknown) >= 2:
                result[name] = sorted(unknown, key=int)
    return result


def trim_readings(row):
    """One standard reading with explicit optional alternatives, or no decision."""
    collected = {}
    rejected = set()
    for raw_field, raw in row.items():
        if not isinstance(raw, (str, int)) or isinstance(raw, bool):
            continue
        key, _, child = raw_field.partition(" - ")
        key = key.removesuffix("(个)")
        if key in {"超声波雷达", "毫米波雷达", "车内摄像头", "车外摄像头"}:
            key += "数量"
        if key == "备胎规格":
            key = "备胎"
        if key not in TRIM_COUNTS and key != "备胎":
            continue
        if child:
            grade = re.fullmatch(
                r"(●|标配|标准配置|○|◯|选配|选装)(?:\s*(?:暂无价格|\d+(?:,\d{3})*(?:\.\d+)?万?元))?",
                str(raw).strip())
            if not grade:
                continue  # an available label or 待查 is not a selection
            parts = [grade[1] + child]
        else:
            parts = re.split(r"\||\s+[/／]\s+|[/／](?=[●○◯])", str(raw))
        for part in parts:
            part = re.sub(r"\s+", "", part)
            if part in {"", "-", "—", "待查", "未知", "暂无", "未提供", "暂无价格", "●", "○", "◯",
                        "标配", "选装", "选配", "支持", "○暂无价格"}:
                continue
            mark = re.match(r"^(●|标配|标准配置|○|◯|选配|选装)", part)
            text = part[mark.end():] if mark else part
            value = _reading(key, text)
            if value is None:
                # Position-only readings, pixel/line counts and prices are not totals.
                if not child and re.search(r"\d", text):
                    rejected.add(key)
                continue
            selected = collected.setdefault(key, [set(), set()])
            selected[int(bool(mark and mark[1] in {"○", "◯", "选配", "选装"}))].add(value)
    result = {}
    for key, (standard, options) in collected.items():
        if key in rejected or len(standard) != 1 or standard & options:
            continue
        result[key] = [next(iter(standard)), sorted(options)]
    return result


def declared_range_cycles(row):
    """Keep separately labelled pure-electric ranges from one source response."""
    cycles = {}
    for key, raw in row.items():
        match = re.fullmatch(r"(CLTC|WLTC|WLTP|NEDC|EPA|工信部)纯电续航(?:里程)?(?:\(km\)|\[km\]|_km_)?",
                             key, flags=re.I)
        if not match or raw in (None, "", "-", "待查"):
            continue
        number = re.fullmatch(r"([1-9][0-9]{0,3})(?:\.([0-9]+))?\s*(?:km|公里)?", str(raw).strip(), re.I)
        if not number:
            return {}
        fraction = (number[2] or "").rstrip("0")
        value = number[1] + ("." + fraction if fraction else "")
        cycle = match[1].upper()
        if value == "999" or cycles.setdefault(cycle, value) != value:
            return {}
    return cycles if len(set(cycles.values())) >= 2 else {}


def autohome_trim_identity(row, year, tag, digest):
    """Bind named count observations to the version, not just the series or price."""
    title = row.get("车型名称")
    series_id = str(row.get("车系ID") or "")
    if (not isinstance(title, str) or not 2 <= len(title) <= 160 or re.search(r"[<>|\r\n]", title)
            or not re.fullmatch(r"[1-9][0-9]{0,9}", series_id)):
        return None
    title = title.removeprefix(row["车系"]).strip()
    if not title.startswith(year + "款 ") or not title[len(year)+1:].strip():
        return None
    prices = {unambiguous_guide_price(row[k]) for k in ("厂商指导价_元_", "厂商指导价(元)", "官方指导价")
              if row.get(k) not in (None, "", "-")}
    if len(prices) != 1 or None in prices:
        return None
    return [tag, series_id, title, prices.pop(), digest]


def _filter_reading(row, year, tag):
    """Bind the complete set of observed conditions to a single native edition."""
    title = row.get("车型名称")
    if (not isinstance(title, str) or not 1 <= len(title) <= 160
            or re.search(r"[|<>\x00-\x1f]|://", title)):
        return None
    # Some AutoHome snapshots carry only the original provider price header.
    # Reject disagreements instead of choosing whichever alias appeared first.
    identities = {
        edition(row["车系"], year, title, row[field])
        for field in ("官方指导价", "价格", "厂商指导价_元_", "厂商指导价(元)")
        if row.get(field) not in (None, "", "-", "—")
    }
    if len(identities) != 1 or None in identities:
        return None
    identity = identities.pop()
    values = capture_wide(row)
    return [tag, title, identity[3], values] if values else None


def update(history, bundle, tag):
    manifest = verify(bundle, tag)
    batch = datetime.strptime(tag, "aws-raw-%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    day = batch.astimezone(timezone(timedelta(hours=8))).date().isoformat()
    inputs = {}
    for source in manifest["assets"]:
        if source == "metrics":
            continue  # Separate observations, never a new provider in the three-source SKU graph.
        filename, label = SOURCES[source]
        for row in json.loads((bundle / filename).read_bytes()):
            native = str(row.get("懂车帝车型ID" if source == "dongchedi" else "车款ID") or "")
            year = str(row.get("年款") or "").removesuffix("款")
            if not re.fullmatch("[1-9][0-9]{0,11}", native) or not re.fullmatch("20[0-9]{2}", year):
                continue
            identity = [label, native, row.get("品牌"), row.get("车系"), year]
            if not all(isinstance(s, str) and s.strip(" -") and "|" not in s for s in identity):
                continue
            key = "|".join(identity)
            # Reject duplicate native identities in the same batch.
            inputs[key] = None if key in inputs else row
    owners = Counter(key.rsplit("|", 3)[0] for key in inputs)
    for key, row in inputs.items():
        if not row:
            continue
        # Keep a snapshot, not a union of fields from different dates or prices.
        # One native ID claimed by multiple editions in this batch is ambiguous.
        owner, _, _, year = key.rsplit("|", 3)
        if owners[owner] == 1:
            saved = history.get(key, {}).get("filterReadings")
            if not saved or tag >= saved[0]:
                record = _filter_reading(row, year, tag)
                if record:
                    if saved and saved[0] == tag and saved != record:
                        raise ValueError("inconsistent filter readings in same AWS batch")
                    history.setdefault(key, {})["filterReadings"] = record
        # Capture the field owner before the wide merge can collapse equal
        # readings. Keep a dated observation per field so a partial batch
        # cannot silently refresh an older value or change its source.
        title = row.get("车型名称")
        identity = edition(row.get("车系"), year, title, row.get("官方指导价") or row.get("价格"))
        if identity:
            for field, aliases in ALIASES.items():
                samples = {_scalar(field, row[k]) for k in aliases if k in row and row[k] not in (None, "", "-")}
                if len(samples) == 1 and None not in samples:
                    report = [tag, title, identity[3], samples.pop()]
                    readings = history.setdefault(key, {}).setdefault("measurements", {})
                    saved = readings.get(field)
                    if saved and saved[0] == tag and saved != report:
                        raise ValueError("inconsistent measurement for source trim in same batch")
                    if not saved or tag > saved[0]:
                        readings[field] = report
            for axle in ("前", "后"):
                field = axle + "轮胎规格"
                sizes = {str(row[k]).strip() for k in (field, field+"尺寸", axle+"轮胎")
                         if k in row and re.fullmatch(r"\d{3}/\d{2}\s*Z?R\d{2}", str(row[k]).strip(), re.I)}
                if len(sizes) != 1:
                    continue
                value = [tag, title, identity[3], sizes.pop()]
                stored = history.setdefault(key, {}).setdefault("tyreReadings", {})
                prior = stored.get(field)
                if prior and prior[0] == tag and prior != value:
                    raise ValueError("inconsistent tyre reading in same AWS batch")
                if not prior or tag > prior[0]:
                    stored[field] = value
        # This is independent of changes in dealer offers or software. Never
        # interpret a mere count column label as a grade for the selected trim.
        if key.startswith("懂车帝|"):
            choices = unknown_sensor_choices(row)
            title = row.get("车型名称")
            price = unambiguous_guide_price(row.get("官方指导价") or row.get("价格"))
            if choices and isinstance(title, str) and 1 <= len(title) <= 128 and price:
                record = [tag, title, price, choices]
                prior = history.get(key, {}).get("unselected")
                if prior and prior[0] == tag and (len(prior) != 4 or prior[1] != title
                                                  or unambiguous_guide_price(prior[2]) != price
                                                  or prior[3] != choices):
                    raise ValueError("inconsistent unselected counts in same AWS batch")
                if not prior or tag > prior[0]:
                    history.setdefault(key, {})["unselected"] = record
        readings_for_trim = trim_readings(row)
        cycles = declared_range_cycles(row) if key.startswith("汽车之家|") else {}
        if key.startswith("汽车之家|") and (cycles or any(field in readings_for_trim for field in TRIM_COUNTS)):
            identity = autohome_trim_identity(row, year, tag, manifest["assets"]["autohome"]["sha256"])
            if identity:
                prior = history.get(key, {}).get("trimIdentity")
                if prior and prior[0] == tag and prior != identity:
                    raise ValueError("inconsistent AutoHome trim identity in same AWS batch")
                if not prior or tag > prior[0]:
                    history.setdefault(key, {})["trimIdentity"] = identity
                if cycles and row.get("能源类型") in ("纯电动", "增程式", "插电式混合动力"):
                    record = [identity, row["能源类型"], cycles]
                    saved = history[key].get("rangeCycles")
                    if saved and saved[0][0] == tag and saved != record:
                        raise ValueError("inconsistent range cycles in same AWS batch")
                    if not saved or tag > saved[0][0]:
                        history[key]["rangeCycles"] = record
        for field, (standard, optional) in readings_for_trim.items():
            readings = history.setdefault(key, {}).setdefault("trimReadings", {})
            record = [tag, standard, optional]
            prior = readings.get(field)
            if prior and prior[0] == tag and prior != record:
                raise ValueError("inconsistent trim readings in same AWS batch")
            if not prior or tag > prior[0]:
                readings[field] = record
        for field, statuses in equipment_groups(row).items():
            previous_group = history.get(key, {}).get("equipment", {}).get(field)
            if previous_group and tag < previous_group[0]:
                continue
            record = [tag, *statuses]
            if previous_group and tag == previous_group[0] and previous_group != record:
                raise ValueError("inconsistent equipment in same AWS batch")
            history.setdefault(key, {}).setdefault("equipment", {})[field] = record
        fields = {}
        for name, target in FIELDS.items():
            value = row.get(name)
            if not isinstance(value, str) or len(value) > 512:
                continue
            parts = [p.strip() for p in value.split("|") if p.strip() not in
                     {"", "-", "—", "待查", "未知", "暂无", "暂无报价", "待公布", "未提供", "N/A"}]
            value = "|".join(dict.fromkeys(parts))
            if not value:
                continue
            if target == PRICE and not (re.fullmatch(r"[0-9]+(?:\.[0-9]+)?万元?起?", value)
                                        and re.search("[1-9]", value)):
                continue
            fields.setdefault(target, set()).add(value)
        for target, values in fields.items():
            if len(values) != 1:
                continue
            observed = day
            if target == PRICE and row.get("报价采集日期") not in (None, "", "-"):
                try:
                    observed = date.fromisoformat(str(row["报价采集日期"])).isoformat()
                except ValueError:
                    continue
                if observed > day:
                    continue
            record = [observed, tag, next(iter(values))]
            prior = history.setdefault(key, {}).get(target)
            if prior and prior[1] == tag and prior != record:
                raise ValueError("inconsistent observation in same AWS batch")
            if not prior or (tag > prior[1] and observed >= prior[0]):
                history[key][target] = record
    return history


if __name__ == "__main__":
    data = previous(Path("src-data/published-site"))
    update(data, Path("aws-raw-input"), os.environ["AWS_RAW_RELEASE"])
    (Path("site") / ASSET).write_text(
        json.dumps([data], ensure_ascii=False, sort_keys=True, separators=(",", ":")), encoding="utf-8")
    print("Dated source records:", len(data), "with quotes:", sum(PRICE in row for row in data.values()))
