"""Typed, per-cell PCauto observations for the public sg and edition tables.

Use parse_series(..., read_cell=read_cell). The caller retains the edition,
model ID, price, page digest and URL. No inference from other trim columns.
"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
import re
import unicodedata


# (public row number, catalogue column, allowed members). An empty member
# set is a boolean with its own label, not an unnamed list of options.
_RULES = {
    "远程启动": (751, "远程启动", ()),
    "钥匙类型": (88, "蓝牙/数字钥匙", (
        "遥控钥匙", "蓝牙钥匙", "手机蓝牙钥匙", "UWB数字钥匙", "UWB钥匙",
        "NFC钥匙", "手环钥匙", "密码钥匙")),
    "自动头灯": (305, "自动大灯", ()),
    "胎压监测装置": (120, "胎压监测系统", ("胎压报警", "胎压显示", "胎压胎温显示")),
    "热泵空调": (977, "热泵空调", ()),
    "感应雨刷": (322, "感应雨刷方式", ("雨量感应式", "雨量感应", "速度感应式")),
    "电动座椅记忆": (330, "座椅记忆", ("驾驶席", "副驾驶席", "后排")),
    "后视镜记忆": (388, "外后视镜记忆", ()),
    "哨兵模式/千里眼": (976, "哨兵模式/千里眼", ()),
    "后轮主动转向系统": (393, "整体主动转向系统", ()),
    "导航辅助驾驶": (927, "导航辅助驾驶", ("高速导航驾驶辅助", "城市导航驾驶辅助", "记忆领航")),
    "手机互联/映射": (831, "手机互联映射", (
        "CarPlay", "HUAWEI HiCar", "Carlink", "CarLife", "荣耀车联", "原厂互联/映射", "Android Auto")),
    "手机APP远程控制": (994, "手机App远程控制", (
        "车况查询/诊断", "车辆定位/寻车", "车门控制", "车辆启动", "车主服务", "空调控制",
        "充电管理", "预约保养/维修", "车窗控制", "车灯控制", "座椅加热", "座椅通风", "方向盘加热")),
}
_ALLOWED = {column: frozenset({"×"} | {
    mark + name for mark in ("●", "○") for name in (members or ("",))
}) for _, column, members in _RULES.values()}
FEATURES = frozenset(_ALLOWED)
_GROUPS = {
    751: 42, 88: 42, 305: 22, 120: 47, 977: 21, 322: 23, 330: 11,
    388: 23, 976: 42, 393: 53, 927: 65, 831: 31, 994: 31,
}


def validate(features):
    """Only accept the same literal, graded members that the parser can emit."""
    if not isinstance(features, dict) or not features or not features.keys() <= FEATURES:
        raise ValueError("invalid PCauto feature columns")
    for column, value in features.items():
        if not isinstance(value, str) or not value or len(value) > 512:
            raise ValueError("invalid PCauto feature observation")
        parts = value.split("|")
        if len(parts) != len(set(parts)) or not set(parts) <= _ALLOWED[column]:
            raise ValueError("invalid PCauto feature member or grade")


def _marker(icon):
    classes = set(icon.get("class", "").split())
    if "rounded-full" not in classes or len(icon) or (icon.text or "").strip():
        return None
    if "bg-black" in classes and "border-black" not in classes and "border" not in classes:
        return "●"
    if {"border", "border-solid", "border-black"} <= classes and "bg-black" not in classes:
        return "○"
    return None


def _legend(row, group):
    # PCauto repeats the key in each group. Only the preceding group defines
    # the meaning of this row's icons and dash. Do not reuse another table.
    for heading in row.itersiblings(preceding=True):
        if "table-is-title" not in heading.get("class", "").split():
            continue
        if heading.get("data-key") != f"group_{group}":
            return False
        icons = heading.xpath(".//i")
        if len(icons) != 3:
            return False
        solid, hollow, dash = icons
        names = [(icon.tail or "").strip() for icon in icons]
        return (names == ["标配", "选装", "无"] and _marker(solid) == "●" and _marker(hollow) == "○"
                and not len(dash) and (dash.text or "").strip() == "-")
    return False


def _line(item, members):
    if item.tag != "div" or (item.tail or "").strip():
        return None
    classes = set(item.get("class", "").split())
    if "cell-text-item-container" in classes:
        if ((item.text or "").strip() == "-" and len(item) == 1 and item[0].tag == "span"
                and not len(item[0]) and not (item[0].text or "").strip()
                and not item[0].get("class") and not (item[0].tail or "").strip()):
            return "×"
        return None
    if (not {"flex", "text-left"} <= classes or len(item) != 1 or item[0].tag != "span"
            or (item.text or "").strip()):
        return None
    marker = _marker(item[0])
    if not marker:
        return None
    value = unicodedata.normalize("NFKC", " ".join((item[0].tail or "").split()))
    # A quoted option price is not a separate feature. A named package,
    # market restriction or ambiguous qualifier cannot establish a grade.
    if marker == "○":
        value = re.sub(r"\((?:选装)?[0-9]{1,7}元\)$", "", value).strip()
    if members:
        return marker + value if value in members else None
    return marker if not value else None


def parse_cell(label, cell):
    """Return canonical Chinese field -> graded raw text, or {} if unbound."""
    rule = _RULES.get(label)
    if not rule:
        return {}
    number, field, members = rule
    row = cell.getparent()
    if (row is None or row.get("data-key") != f"equip_{number}" or not len(row)
            or "table-is-label" not in row[0].get("class", "").split()
            or " ".join(row[0].text_content().split()) != label
            or "table-cell" not in cell.get("class", "").split() or cell is row[0]
            or len(cell) != 1 or "cell-text" not in cell[0].get("class", "").split()
            or not 1 <= len(cell[0]) <= 48 or (cell.text or "").strip()
            or (cell[0].text or "").strip() or (cell[0].tail or "").strip()
            or not _legend(row, _GROUPS[number])):
        return {}
    for node in cell.iter():
        style = "".join(node.get("style", "").lower().split())
        if ("hidden" in node.attrib or "hidden" in node.get("class", "").split()
                or node.get("aria-hidden") == "true" or "display:none" in style or "visibility:hidden" in style):
            return {}
    entries = [_line(item, members) for item in cell[0]]
    if None in entries or ("×" in entries and len(entries) != 1):
        return {}
    return {field: "|".join(dict.fromkeys(entries))}


def read_cell(record, label, cell):
    """Retain repeated observations once per field within this PCauto trim."""
    for field, reading in parse_cell(label, cell).items():
        features = record.setdefault("features", {})
        previous = features.get(field)
        if previous:
            reading = "|".join(dict.fromkeys(previous.split("|") + reading.split("|")))
        features[field] = reading


# Independent identity checks for an offline replay. A technical value cannot
# change the grade of a feature or request another page. PCauto labels wcCszl
# only as vehicle weight, separately from payload and gross weight. Treat it
# as corroboration only, not authority to repair a missing curb mass.
_PROFILE = {
    ("上市时间", "productYear"): "上市时间",
    ("车重(kg)", "wcCszl"): "整备质量(kg)",
    ("座位数(个)", "rjBzzw"): "座位数(个)",
    ("驱动方式", "zxQdfs"): "驱动方式",
    ("能源类型", "nylx"): "能源类型",
    ("发动机特有技术", "yqTsjs"): "发动机特有技术",
    ("发动机最大功率(kW)", "yqGl#1"): "发动机最大功率(kW)",
    ("电动机总功率(kW)", "ddZdgl#1"): "电动机总功率(kW)",
    ("电动机总功率(kW)", "ddZdgl"): "电动机总功率(kW)",
    ("最高车速(km/h)", "yqZgss"): "最高车速(km/h)",
    ("官方0-100km/h加速(s)", "yqJssj"): "官方0-100km/h加速(s)",
    ("CLTC纯电续航里程(km)", "ddCltc#1"): "CLTC纯电续航(km)",
    ("CLTC纯电续航里程(km)", "ddCltc"): "CLTC纯电续航(km)",
    ("后悬挂类型", "zxHxg"): "后悬挂形式",
}
PROFILE_FIELDS = frozenset(_PROFILE.values())
_PROFILE_LABELS = frozenset(label for label, _ in _PROFILE)
_RANGES = {
    "整备质量(kg)": (400, 6000), "座位数(个)": (1, 12),
    "发动机最大功率(kW)": (1, 1500), "电动机总功率(kW)": (1, 2000),
    "最高车速(km/h)": (60, 500), "官方0-100km/h加速(s)": (1, 60),
    "CLTC纯电续航(km)": (1, 2000),
}


class _Profile(dict):
    """Remember conflicts across the repeated summary/detail rows, without exporting state."""

    def __init__(self, values):
        super().__init__(values)
        self.blocked = set()
        self.listed_day = None


def _scalar_text(cell, energy):
    """Accept one visible text run. Media jump icons are not measurements."""
    if (cell.tag != "div" or "table-cell" not in cell.get("class", "").split()
            or "table-is-label" in cell.get("class", "").split() or len(cell) != 1
            or cell[0].tag != "div" or cell[0].get("class") != "cell-text" or len(cell[0]) != 1):
        return None
    box = cell[0][0]
    expected = "energy-type-item-container" if energy else "cell-text-item-container"
    if (box.tag != "div" or box.get("class") != expected or len(box) not in (1, 2)
            or box[-1].tag != "span" or box[-1].get("class") or len(box[-1])):
        return None
    if len(box) == 2:
        icon = box[0]
        allowed = {"new-power-tag"} if energy else {"photo-tag", "video-tag"}
        if (icon.tag != "img" or icon.get("class") not in allowed or icon.get("alt")
                or icon.get("title") not in (None, "", "点击查看大图", "点击查看视频")):
            return None
    text = ((box[-1].text if energy else box.text) or "").strip()
    if not text or [v.strip() for v in cell.itertext() if v.strip()] != [text]:
        return None
    for node in cell.iter():
        style = "".join(node.get("style", "").lower().split())
        if ("hidden" in node.attrib or "hidden" in node.get("class", "").split()
                or node.get("aria-hidden") == "true" or "display:none" in style or "visibility:hidden" in style):
            return None
    return text


def _profile_value(field, text):
    if not text:
        return None
    if field == "上市时间":
        if re.fullmatch(r"20[0-9]{2}-[0-9]{2}-[0-9]{2}", text):
            try:
                return date.fromisoformat(text).isoformat()[:7]
            except ValueError:
                return None
        return None
    if field == "能源类型":
        return text if text in {"汽油", "柴油", "纯电动", "插电混动", "油电混合", "增程式"} else None
    if field == "发动机特有技术":
        # The fuel label alone cannot confirm a mild hybrid. Keep the
        # separate, explicit starter-generator technology of this trim.
        return text if text == "48V+启发电机" else None
    if field == "驱动方式":
        return text if re.fullmatch(r"(?:[前中后]置[前后四]驱|[双两三四]电机四驱)", text) else None
    if field == "后悬挂形式":
        return text if re.fullmatch(
            r"(?:[多三四五六]连杆|双叉臂|双横臂|麦弗逊|扭力梁|整体桥|拖曳臂)式?(?:非?独立)?悬挂", text) else None
    if not re.fullmatch(r"[1-9][0-9]{0,3}(?:\.[0-9]{1,4})?", text):
        return None
    if field == "座位数(个)" and "." in text:
        return None
    low, high = _RANGES[field]
    number = Decimal(text)
    return format(number.normalize(), "f") if low <= number <= high else None


def validate_profile(profile):
    """Only the normalized, scalar fields emitted by the public table reader."""
    if not isinstance(profile, dict) or not profile or not profile.keys() <= PROFILE_FIELDS:
        raise ValueError("invalid PCauto profile fields")
    for field, value in profile.items():
        if not isinstance(value, str) or not 0 < len(value) <= 64:
            raise ValueError("invalid PCauto profile value")
        # productYear is a calendar date at the source but only a month on
        # the wire. Never treat it as a production date or the model year.
        source = value + "-01" if field == "上市时间" else value
        if _profile_value(field, source) != value:
            raise ValueError("invalid PCauto profile value")


def read_profile(record, label, cell):
    """Read the equipment and the same trim's qualified identity anchors."""
    read_cell(record, label, cell)
    if label not in _PROFILE_LABELS:
        return
    row = cell.getparent()
    if (row is None or not len(row) or cell is row[0] or "table-is-label" not in row[0].get("class", "").split()
            or " ".join(row[0].text_content().split()) != label):
        return
    field = _PROFILE.get((label, row.get("data-key")))
    if not field:
        return
    values = record.get("profile")
    if not isinstance(values, _Profile):
        values = record["profile"] = _Profile(values or {})
    if field in values.blocked:
        return
    text = _scalar_text(cell, field == "能源类型")
    value = _profile_value(field, text)
    if field == "上市时间" and value is not None:
        if values.listed_day and text != values.listed_day:
            value = None
        values.listed_day = text
    if value is None or (field in values and value != values[field]):
        values.pop(field, None)
        values.blocked.add(field)
    else:
        values[field] = value
