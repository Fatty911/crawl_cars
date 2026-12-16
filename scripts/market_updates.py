"""Carry dated price and software observations across partial AWS releases."""
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re

from .aws_raw_bundle import SOURCES, verify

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


def update(history, bundle, tag):
    manifest = verify(bundle, tag)
    batch = datetime.strptime(tag, "aws-raw-%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
    day = batch.astimezone(timezone(timedelta(hours=8))).date().isoformat()
    inputs = {}
    for source in manifest["assets"]:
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
    for key, row in inputs.items():
        if not row:
            continue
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
