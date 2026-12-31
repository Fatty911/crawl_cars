#!/usr/bin/env python3
"""Build a sparse, recent-model JSON payload for the static Pages UI."""

from __future__ import annotations

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import copy
import hashlib
import json
import re
import tempfile
from collections import Counter
from pathlib import Path
from typing import Any

DIR = Path(__file__).resolve().parents[1]

from publish_value_domains import clean_vehicle_level

try:
    from publish_identity import (
        autohome_publish_identity_valid,
        yiche_latin_identity_verified,
        excluded_by_acceleration_limit,
        is_autohome_row,
        is_yiche_row,
        has_valid_listing_time,
        normalize_publish_official_price,
        publish_boundary_valid,
        row_car_id,
        yiche_publish_identity_valid,
    )
except ModuleNotFoundError:
    from scripts.publish_identity import (
        autohome_publish_identity_valid,
        yiche_latin_identity_verified,
        excluded_by_acceleration_limit,
        is_autohome_row,
        is_yiche_row,
        has_valid_listing_time,
        normalize_publish_official_price,
        publish_boundary_valid,
        row_car_id,
        yiche_publish_identity_valid,
    )

try:
    from merge_data import (
        BRAND_NORMALIZE,
        ev_range_observations,
        format_ev_range,
        _base_yiche_match_score,
        _merge_distinct_values,
        atomic_source_names,
        match_score,
        model_variant_conflict_reason,
        model_variant_signature,
        header_alias_lookup,
        normalize_audited_publish_header,
        normalize_match_text,
        series_year_key,
        yiche_match_score,
    )
except ModuleNotFoundError:
    from scripts.merge_data import (
        BRAND_NORMALIZE,
        ev_range_observations,
        format_ev_range,
        _base_yiche_match_score,
        _merge_distinct_values,
        atomic_source_names,
        match_score,
        model_variant_conflict_reason,
        model_variant_signature,
        header_alias_lookup,
        normalize_audited_publish_header,
        normalize_match_text,
        series_year_key,
        yiche_match_score,
    )

YEAR_RE = re.compile(r"(?:19|20)\d{2}")
VISIBLE_COMPONENT_ID = "跨源归并ID"
VISIBLE_COMPONENT_EVIDENCE = "跨源归并证据"
VISIBLE_COMPONENT_SCHEMA = "visible-f-v1"
VISIBLE_ABSORPTION_SCHEMA = "visible-f-v2"
VISIBLE_APPROVED_SCHEMA = "visible-f-v3"
VISIBLE_BSYP_SCHEMA = "visible-f-v4"
VISIBLE_COMPLEMENTARY_BSYP_SCHEMA = "visible-f-v5"
VISIBLE_STRICT_MODEL_SCHEMA = "visible-f-v6"
_VISIBLE_BRAND_NORMALIZE = {
    **BRAND_NORMALIZE,
    "mg": "名爵",
    "luxeed智界": "智界",
    "kgm": "双龙",
    "钧天汽车": "钧天",
}
_BSYP_PRICE_PATTERN = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(?:万(?:元)?)?\s*$")
_MODEL_TEXT_PUNCTUATION = re.compile(r"[·・,，.。/／\\()（）\-_+]")
_EXTRA_TIER_PATTERN = re.compile(
    r"(?<![a-z0-9])(ultra\+|pro\+|max\+|ultra|pro|max|plus|core|air)(?![a-z])",
    re.IGNORECASE,
)
_BODY_FIELDS = ("车体结构", "车身结构", "车身型式", "车身形式")
_NEGATIVE_EQUIPMENT_VALUES = {"", "-", "无", "不支持", "否", "没有", "未配备", "不提供", "0", "0.0"}
_SOURCE_ORDER = {"汽车之家": 0, "懂车帝": 1, "易车": 2}
_NAMED_BATTERY_PATTERN = re.compile(r"(?<!\d)(\d{2,3}(?:\.\d+)?)\s*kwh", re.IGNORECASE)
_NAMED_RANGE_PATTERN = re.compile(r"(?<!\d)(\d{3,4}(?:\.\d+)?)\s*(?:km|公里)", re.IGNORECASE)
_SERIES_POWERTRAIN_SUFFIXES = (
    "插电式混合动力",
    "插电式混动",
    "插电混动",
    "phev",
    "dm-i",
    "dmi",
    "dm",
    "ev",
)
_BATTERY_FIELDS = (
    "电池能量(kWh)",
    "电池能量_kWh_",
    "电池容量(kWh)",
    "电池容量_kWh_",
    "电池能量",
    "电池容量",
    "动力电池容量",
)
_RANGE_FIELDS = (
    "纯电续航(km)",
    "纯电续航_km_",
    "纯电续航里程(km)",
    "纯电续航里程_km_",
    "CLTC纯电续航(km)",
    "CLTC纯电续航_km_",
    "CLTC纯电续航里程(km)",
    "CLTC纯电续航里程_km_",
    "工信部纯电续航里程(km)",
    "工信部纯电续航里程_km_",
)
_SOURCE_MARKER_PATTERN = re.compile(r"(?:^|\|)(汽车之家|懂车帝|易车):")
_ABSORPTION_MANIFEST_PATH = (
    Path(__file__).resolve().parents[1]
    / "config"
    / "safe_v2_absorption_manifest.json"
)


def model_year(row: dict[str, Any]) -> int | None:
    for value in (row.get("年款"), row.get("车型名称")):
        match = YEAR_RE.search(str(value or ""))
        if match:
            return int(match.group(0))
    return None


def keep_value(value: Any) -> bool:
    return value is not None and (not isinstance(value, str) or value.strip() not in {"", "-"})


def positive_value(value: Any) -> bool:
    return str(value if value is not None else "").strip() not in _NEGATIVE_EQUIPMENT_VALUES


def source_allows_missing_year(row: dict[str, Any]) -> bool:
    return False


def has_chinese(value: Any) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", str(value or "")))


_EXTERNAL_HIDDEN_COLUMNS: set[str] = set()
_HIDDEN_COLUMNS_MTIME = -1.0


def _load_hidden_columns() -> set[str]:
    """Load the AI-maintainable hidden-column list (mtime-checked cache)."""
    global _EXTERNAL_HIDDEN_COLUMNS, _HIDDEN_COLUMNS_MTIME
    path = os.path.join(DIR, "config", "hidden_columns.json")
    try:
        current_mtime = os.path.getmtime(path)
    except OSError:
        current_mtime = -1.0
    if current_mtime == _HIDDEN_COLUMNS_MTIME:
        return _EXTERNAL_HIDDEN_COLUMNS
    hidden: set[str] = set()
    if current_mtime >= 0:
        try:
            with open(path, encoding="utf-8") as handle:
                value = json.load(handle)
            hidden_raw = value.get("hidden") if isinstance(value, dict) else None
            if isinstance(hidden_raw, list):
                for column in hidden_raw:
                    if isinstance(column, str) and column.strip():
                        hidden.add(column.strip())
        except (OSError, ValueError, TypeError):
            pass
    _HIDDEN_COLUMNS_MTIME = current_mtime
    _EXTERNAL_HIDDEN_COLUMNS = hidden
    return hidden


try:
    from column_name_diagnostics import confirmed_value_suffix, VALUE_SUFFIX_ATTRIBUTE_MAP
except ModuleNotFoundError:
    from scripts.column_name_diagnostics import confirmed_value_suffix, VALUE_SUFFIX_ATTRIBUTE_MAP

HEADER_NORMALIZATION_EVIDENCE = "__header_normalization_evidence"

# 状态判定：只做"是否"的规范化，不做任何数值推断。
# * 肯定（标配）→ 后缀即具体值，如 interior_light_v2_64色=● -> 车内氛围灯="64色"
# * 选装 → 后缀 + "(选装)"，如 lcd_dashboard_size_v2_4.2=○ -> "4.2(选装)"
# * 未知 / 否定 / 自由文本 / 空 → 保留原列名与原文，不填后缀值
#   （禁止把 "4.2(待查)" 这类文本写进数值列，避免被前端数值筛选当成 4.2）
_AFFIRMATIVE_STATUS = {
    "●", "● ●", "支持", "标配", "标准配置", "有", "是", "true", "yes", "y", "1", "1.0", "包含",
}
_OPTIONAL_STATUS = {
    "○", "○ ●", "选配", "选装", "可选", "可选装", "optional", "o", "√?", "加装", "选装包",
}
# 懂车帝状态列常带附加词（如 "○ 暂无价格" = 选装但无报价），
# 去空格后按状态符号前缀判定，避免这类真实状态落入 unknown 而丢失后缀值。
_OPTIONAL_PREFIXES = ("○", "◯", "〇")
_AFFIRMATIVE_PREFIXES = ("●", "◉")


def _value_suffix_status(value: Any) -> str:
    text = re.sub(r"\s+", "", str(value if value is not None else "")).casefold()
    if not text:
        return "unknown"
    if text in _OPTIONAL_STATUS or text.startswith(_OPTIONAL_PREFIXES):
        return "optional"
    if text in _AFFIRMATIVE_STATUS or text.startswith(_AFFIRMATIVE_PREFIXES):
        return "affirmative"
    return "unknown"


def _absorb_header_normalization_evidence(normalized: dict[str, Any], incoming: Any) -> None:
    """Merge an upstream evidence blob into ``normalized`` without losing items.

    证据字段可能被二次归一透传（prepare 重跑）。按 column 去重合并，
    以行内已有（本轮写入）的条目为准，避免行内证据被旧条目覆盖。
    """
    if not isinstance(incoming, dict):
        return
    items = incoming.get("items")
    if not isinstance(items, list):
        return
    current = normalized.get(HEADER_NORMALIZATION_EVIDENCE)
    if not isinstance(current, dict):
        current = {}
    current.setdefault("schema", incoming.get("schema") or "header-normalization-v1")
    merged = list(current.get("items") or [])
    known = {item.get("column") for item in merged if isinstance(item, dict)}
    for item in items:
        if not isinstance(item, dict):
            continue
        if item.get("column") in known:
            continue
        merged.append(copy.deepcopy(item))
        known.add(item.get("column"))
    current["items"] = merged
    normalized[HEADER_NORMALIZATION_EVIDENCE] = current


def _note_header_normalization_evidence(
    normalized: dict[str, Any],
    column: str,
    attribute: str,
    value_suffix: str,
    original: Any,
    written: str,
    status: str,
) -> None:
    """Record the raw column/value as audit evidence on the row.

    证据字段随行透传，这里深拷贝后再累加，避免与上游行共享同一个 dict；
    同一列重复归一（幂等重跑）时不重复追加，防止证据无限膨胀。
    """
    source = normalized.get(HEADER_NORMALIZATION_EVIDENCE)
    if isinstance(source, dict):
        evidence = copy.deepcopy(source)
    else:
        evidence = {}
    evidence.setdefault("schema", "header-normalization-v1")
    items = evidence.get("items")
    if not isinstance(items, list):
        items = []
    items = [
        item
        for item in items
        if not (isinstance(item, dict) and item.get("column") == column)
    ]
    items.append(
        {
            "column": column,
            "attribute": attribute,
            "value_suffix": value_suffix,
            "raw_value": original,
            "normalized_value": written,
            "status": status,
        }
    )
    evidence["items"] = items
    normalized[HEADER_NORMALIZATION_EVIDENCE] = evidence


def _fold_value_suffix_header(
    normalized: dict[str, Any],
    column: str,
    value: Any,
    _canonical: str,
) -> bool:
    """Fold a confirmed one-hot value column into its canonical attribute.

    Returns ``True`` when the original column was consumed (renamed) and must
    not also be kept under its own header name.
    """
    # 必须用原始列名识别后缀：normalize_audited_publish_header 会把
    # ``high_precision_map_v4_●`` 直接映射成 canonical，canonical 里已无后缀。
    confirmed = confirmed_value_suffix(column)
    if not confirmed:
        return False
    _base, attribute, suffix = confirmed
    if not attribute or not suffix:
        return False
    # v4 的 one-hot 列是「列表槽号」（camera_count_v4_1="前视"、
    # ultrasonic_radar_v4_12="12"），不能折叠成 摄像头数量="1"，
    # 那会把槽序号伪装成真实数量。已确认的 v2 基列（lcd_dashboard_size_v2_7）
    # 的数字后缀是真实尺寸，必须保留。
    if _base.endswith("_v4") and re.fullmatch(r"\d+", suffix):
        return False
    # 后缀本身是状态符号（high_precision_map_v4_●）时代表的是"是否配备"，
    # 不是属性取值：保持原列并入 canonical 的既有行为，不写入 "●" 值。
    if _value_suffix_status(suffix) != "unknown":
        return False
    status = _value_suffix_status(value)
    if status == "affirmative":
        written = suffix
    elif status == "optional":
        written = f"{suffix}(选装)"
    else:
        # Preserve uncertainty/absence as text, never infer the header's value.
        written = copy.deepcopy(value)
    if attribute in normalized:
        normalized[attribute] = _merge_distinct_values(normalized[attribute], written)
    else:
        normalized[attribute] = written
    _note_header_normalization_evidence(
        normalized, column, attribute, suffix, value, written, status
    )
    return True


def normalize_publish_row_headers(row: dict[str, Any]) -> dict[str, Any]:
    normalized = {}
    hidden_columns = _load_hidden_columns()
    # 纯电续航(km)="0" 是 annotate_ev_range 写入的"不能充电"权威标记：
    # 无论字段遍历顺序（NEDC/CLTC/WLTC/工信部 等标准字段经 alias 归一到同一
    # canonical 可能先于 0 进入 normalized），该 canonical 一律锁定为 "0"，
    # 防止 _merge_distinct_values("605", "0") 因 0 非正值把 0 丢弃。
    ev_zero_lock = str(row.get("纯电续航(km)") or "").strip() in ("0", "0.0")
    for key, value in row.items():
        if key == HEADER_NORMALIZATION_EVIDENCE:
            # 内部审计字段：只做证据合并，不参与属性归一。
            _absorb_header_normalization_evidence(normalized, value)
            continue
        if key == "选装包列表":
            # 页面用结构化选装证据判断哪些名称不能作为独立属性列。
            try:
                packages = json.loads(value) if isinstance(value, str) else value
            except ValueError:
                continue
            if isinstance(packages, dict) and packages:
                normalized[key] = value
            continue
        canonical = normalize_audited_publish_header(key)
        if _fold_value_suffix_header(normalized, key, value, canonical):
            continue
        if key in hidden_columns:
            continue
        if canonical == "纯电续航(km)" and ev_zero_lock:
            normalized[canonical] = "0"
            continue
        alias = header_alias_lookup(key)
        if alias and alias.get("value") and positive_value(value):
            value = alias["value"]
        if canonical == "纯电续航(km)" and (canonical != key or canonical in normalized):
            readings = ev_range_observations(key, value)
            prior = ev_range_observations(canonical, normalized.get(canonical, ""))
            if readings and prior is not None:
                normalized[canonical] = format_ev_range(prior + readings)
                continue
            if readings:
                value = format_ev_range(readings)
        if canonical in normalized:
            normalized[canonical] = _merge_distinct_values(normalized[canonical], value)
        else:
            normalized[canonical] = value
    return normalized


def _clean_model_text(value: Any) -> str:
    text = re.sub(r"\s+", "", str(value or "")).lower().replace("改款", "")
    return _MODEL_TEXT_PUNCTUATION.sub("", text)


def frontend_visible_key(row: dict[str, Any]) -> str:
    component_id = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
    if component_id:
        return f"audited|{component_id}"
    name = str(row.get("车型名称", "") or "").strip()
    series = str(row.get("车系", "") or "").strip()
    year = model_year(row)
    clean_name = _clean_model_text(name)
    parts = []
    if series and _clean_model_text(series) not in clean_name:
        parts.append(series)
    if year and f"{year}款" not in clean_name and str(year) not in clean_name:
        parts.append(f"{year}款")
    if name:
        parts.append(name)
    model_key = _clean_model_text(" ".join(parts))
    if model_key:
        return f"model|{model_key}"
    fallback = "|".join(
        re.sub(r"\s+", "", str(row.get(field, "") or "")).lower()
        for field in ("品牌", "车系", "车型名称", "年款")
    )
    return f"fallback|{fallback}"


def _frontend_nodes(
    rows: list[dict[str, Any]],
    key_function=frontend_visible_key,
) -> list[dict[str, Any]]:
    groups: dict[str, dict[str, Any]] = {}
    for index, row in enumerate(rows):
        key = key_function(row)
        if key not in groups:
            groups[key] = {"row": {}, "sources": set(), "indexes": [], "key": key}
        group = groups[key]
        group["indexes"].append(index)
        group["sources"].update(atomic_source_names(row.get("数据来源")))
        for field, value in row.items():
            if not positive_value(group["row"].get(field)) and positive_value(value):
                group["row"][field] = value
    return list(groups.values())


def _strict_frontend_visible_key(row: dict[str, Any]) -> str:
    component_id = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
    if component_id:
        return f"audited|{component_id}"
    name = str(row.get("车型名称", "") or "").strip()
    series = str(row.get("车系", "") or "").strip()
    year = model_year(row)

    def clean(value: Any) -> str:
        text = re.sub(r"\s+", "", str(value or "")).lower()
        return re.sub(r"[·・,，.。/／\\()（）\-_]", "", text)

    clean_name = clean(name)
    parts = []
    if series and clean(series) not in clean_name:
        parts.append(series)
    if year and f"{year}款" not in clean_name and str(year) not in clean_name:
        parts.append(f"{year}款")
    if name:
        parts.append(name)
    model_key = clean(" ".join(parts))
    return f"strict-model|{model_key}" if model_key else frontend_visible_key(row)


def _canonical_brand_and_series(row: dict[str, Any]) -> tuple[str, str]:
    brand = normalize_match_text(row.get("品牌"))
    brand = _VISIBLE_BRAND_NORMALIZE.get(brand, brand)
    series = normalize_match_text(row.get("车系"))
    if brand == "鸿蒙智行":
        for hima_brand, canonical_hima in (
            ("问界", "问界"),
            ("智界", "智界"),
            ("享界", "享界"),
            ("尊界", "尊界"),
            ("尚界", "尚界"),
        ):
            if series.startswith(hima_brand):
                brand = canonical_hima
                break
    elif brand == "上汽集团" and series.startswith("mg"):
        brand = "名爵"
    elif brand == "吉利汽车" and series.startswith("银河"):
        brand = "吉利银河"
    elif brand == "道朗格" and "太浩" in series:
        brand = "雪佛兰"
    elif brand == "捷途" and series == "捷途旅行者cdm":
        brand = "捷途山海"
    if brand and series.startswith(brand):
        series = series[len(brand):]
    for suffix in _SERIES_POWERTRAIN_SUFFIXES:
        if series.endswith(suffix) and len(series) > len(suffix):
            series = series[:-len(suffix)]
            break
    return brand, series


def canonical_series_name(row: dict[str, Any]) -> str:
    return _canonical_brand_and_series(row)[1]


def canonical_brand_series(row: dict[str, Any]) -> tuple[str, str] | None:
    brand, series = _canonical_brand_and_series(row)
    return (brand, series) if brand and series else None


def canonical_series_year_key(row: dict[str, Any]) -> str:
    brand, series = _canonical_brand_and_series(row)
    year = model_year(row)
    if not brand or not series or year is None:
        return ""
    return f"{brand}|{series}|{year}"


def _energy_signature(row: dict[str, Any]) -> set[str]:
    text = " ".join(str(row.get(field, "") or "") for field in ("能源类型", "车型名称")).lower()
    compact = normalize_match_text(text)
    values = set()
    if "增程" in compact:
        values.add("range_extender")
    if "插电" in compact or "插混" in compact or "phev" in compact or "dmi" in compact or "dmp" in compact:
        values.add("plug_in_hybrid")
    if (
        "range_extender" not in values
        and "plug_in_hybrid" not in values
        and ("纯电" in compact or re.search(r"(?:^|[^a-z])ev(?:$|[^a-z])", text))
    ):
        values.add("battery_electric")
    if "48v轻混" in compact:
        values.add("48v_mild_hybrid")
    elif "油混" in compact or "油电" in compact or "混合动力" in compact or "混动" in compact or "hev" in compact:
        values.add("oil_hybrid")
    if not values and not str(row.get("能源类型") or "").strip():
        series_text = str(row.get("车系", "") or "").lower()
        series_compact = normalize_match_text(series_text)
        if "增程" in series_compact:
            values.add("range_extender")
        elif "插电" in series_compact or "插混" in series_compact or "phev" in series_compact or "dmi" in series_compact or "dmp" in series_compact:
            values.add("plug_in_hybrid")
        elif "纯电" in series_compact or re.search(r"(?:^|[^a-z])ev(?:$|[^a-z])", series_text):
            values.add("battery_electric")
    if not values and "汽油" in compact:
        values.add("gasoline")
    if not values and "柴油" in compact:
        values.add("diesel")
    return values


def _powertrain_signature(row: dict[str, Any]) -> set[str]:
    text = normalize_match_text(
        " ".join(str(row.get(field, "") or "") for field in ("能源类型", "车型名称"))
    )
    values = set()
    if "dmi" in text:
        values.add("dm_i")
    if "dmp" in text:
        values.add("dm_p")
    return values


def _extra_tier_signature(row: dict[str, Any]) -> set[str]:
    text = str(row.get("车型名称", "") or "").lower().replace("＋", "+")
    return {match.lower() for match in _EXTRA_TIER_PATTERN.findall(text)}


def _generic_drive_signature(row: dict[str, Any]) -> set[str]:
    text = " ".join(
        [str(row.get("车型名称", "") or "")]
        + [
            str(row.get(field, "") or "")
            for field in ("驱动形式", "驱动方式", "驱动形式分组", "电机布局", "四驱形式", "四驱类型")
        ]
    )
    values = set()
    if re.search(r"四驱|4wd|awd", text, re.IGNORECASE):
        values.add("4wd")
    if re.search(r"两驱|2wd", text, re.IGNORECASE):
        values.add("2wd")
    return values


def _lidar_presence(row: dict[str, Any]) -> set[str]:
    values = set()
    name = str(row.get("车型名称", "") or "")
    if "无激光雷达" in name:
        values.add("absent")
    elif "激光雷达" in name:
        values.add("present")
    for field, value in row.items():
        if "激光雷达" not in str(field):
            continue
        if not keep_value(value):
            continue
        if positive_value(value):
            values.add("present")
        elif str(value if value is not None else "").strip() in _NEGATIVE_EQUIPMENT_VALUES:
            values.add("absent")
    return values


def _lidar_line_signature(row: dict[str, Any]) -> set[str]:
    text = " ".join(
        str(value or "")
        for field, value in row.items()
        if field == "车型名称" or "激光雷达" in str(field)
    )
    return set(
        re.findall(
            r"(\d{2,4})\s*线[^|，,；;()（）]{0,20}激光雷达",
            text,
            re.IGNORECASE,
        )
    )


def _motor_count_signature(row: dict[str, Any]) -> set[str]:
    text = " ".join(
        str(value or "")
        for field, value in row.items()
        if field == "车型名称" or "电机" in str(field)
    )
    values = set()
    for token, count in (
        ("单电机", "1"),
        ("双电机", "2"),
        ("两电机", "2"),
        ("三电机", "3"),
        ("四电机", "4"),
    ):
        if token in text:
            values.add(count)
    for match in re.finditer(r"(?:驱动)?电机(?:数量|数|个数)\D{0,3}([1-4])", text):
        values.add(match.group(1))
    return values


def _engine_count_signature(row: dict[str, Any]) -> set[str]:
    text = " ".join(
        str(value or "")
        for field, value in row.items()
        if field == "车型名称" or "发动机" in str(field)
    )
    values = set()
    for token, count in (("单发动机", "1"), ("双发动机", "2"), ("两发动机", "2")):
        if token in text:
            values.add(count)
    for match in re.finditer(r"发动机(?:数量|数|个数)\D{0,3}([1-4])", text):
        values.add(match.group(1))
    return values


def _porsche_drive_badge(row: dict[str, Any]) -> set[str]:
    brand_series = normalize_match_text(
        f"{row.get('品牌', '')} {row.get('车系', '')}"
    )
    name = str(row.get("车型名称", "") or "").lower()
    if "保时捷" not in brand_series or "carrera" not in name:
        return set()
    return {"4"} if re.search(r"\bcarrera\s+4(?:\s|$)", name) else {"base"}


def _named_battery_chemistry(row: dict[str, Any]) -> frozenset[str]:
    name = str(row.get("车型名称", "") or "")
    found = set()
    if "三元锂" in name:
        found.add("nmc")
    if "磷酸铁锂" in name:
        found.add("lfp")
    return frozenset(found)


def _named_grade_signature(row: dict[str, Any]) -> set[str]:
    text = normalize_match_text(row.get("车型名称"))
    values = set()
    for token, grade in (
        ("标准版", "standard"),
        ("豪华版", "luxury"),
        ("纵野版", "wilderness"),
        ("享境版", "enjoy"),
        ("智境乾崑版", "smart_qiankun"),
        ("性能版", "performance"),
        ("智选版", "smart_choice"),
    ):
        if token in text:
            values.add(grade)
    return values


def _same_vehicle_name(left: dict[str, Any], right: dict[str, Any]) -> bool:
    def compact(row: dict[str, Any]) -> str:
        text = str(row.get("车型名称", "") or "").lower()
        text = re.sub(r"[（(][^）)]*(?:选装|可选装)[^）)]*[）)]", "", text)
        text = text.replace("改款", "")
        text = re.sub(r"(?:19|20)\d{2}款?", "", text)
        text = re.sub(r"[\s·・,，.。/／\\()（）\-_+]", "", text)
        for field in ("品牌", "车系"):
            prefix = re.sub(
                r"[\s·・,，.。/／\\()（）\-_+]",
                "",
                str(row.get(field, "") or "").lower(),
            )
            if prefix and text.startswith(prefix):
                text = text[len(prefix):]
        return text

    return bool(compact(left) and compact(left) == compact(right))


def _body_signature(row: dict[str, Any]) -> dict[str, set[str]]:
    text = normalize_match_text(
        " ".join(str(row.get(field, "") or "") for field in _BODY_FIELDS)
    )
    structure = set()
    shape = set()
    if "非承载式" in text:
        structure.add("non_load_bearing")
    elif "承载式" in text:
        structure.add("load_bearing")
    for token, canonical in (
        ("敞篷", "convertible"),
        ("旅行车", "wagon"),
        ("两厢", "hatchback"),
        ("三厢", "sedan"),
        ("掀背", "liftback"),
        ("suv", "suv"),
        ("mpv", "mpv"),
        ("皮卡", "pickup"),
        ("跑车", "coupe"),
    ):
        if token in text:
            shape.add(canonical)
    return {"structure": structure, "shape": shape}


def _level_signature(row: dict[str, Any]) -> set[str]:
    text = normalize_match_text(row.get("级别"))
    size = next(
        (
            token
            for token in ("中大型", "紧凑型", "微型", "小型", "中型", "大型")
            if token in text
        ),
        "",
    )
    body = next(
        (
            canonical
            for token, canonical in (
                ("suv", "suv"),
                ("mpv", "mpv"),
                ("轿车", "sedan"),
                ("跑车", "coupe"),
                ("皮卡", "pickup"),
            )
            if token in text
        ),
        "",
    )
    return {f"{size}|{body}"} if size or body else set()


def _named_variant_evidence(row: dict[str, Any]) -> dict[str, set[str]]:
    name = str(row.get("车型名称", "") or "").lower()
    battery = {f"{float(value):g}" for value in _NAMED_BATTERY_PATTERN.findall(name)}
    driving_range = {f"{float(value):g}" for value in _NAMED_RANGE_PATTERN.findall(name)}
    range_class = set()
    if "超长续航" in name:
        range_class.add("extra_long_range")
    elif "长续航" in name:
        range_class.add("long_range")
    if "标准续航" in name or "标准版" in name:
        range_class.add("standard_range")
    return {"battery": battery, "range": driving_range, "range_class": range_class}


def _is_non_plugin_energy_row(row: dict[str, Any]) -> bool:
    """Return True only when explicit text marks a non-plugin powertrain."""
    text = " ".join(
        str(row.get(field, "") or "")
        for field in ("能源类型", "燃料形式", "燃料类型", "燃油类型", "车系", "车型名称")
    ).lower()
    compact = normalize_match_text(text)
    if (
        any(tok in compact for tok in ("纯电", "插电", "插混", "增程", "phev", "reev", "dmi", "dmp"))
        or re.search(r"(?:^|[^a-z])ev(?:$|[^a-z])", text)
    ):
        return False
    return (
        any(tok in compact for tok in ("汽油", "柴油", "油电混合", "油混", "轻混", "48v", "氢燃料", "天然气", "cng", "甲醇"))
        or bool(re.search(r"(?:^|[^a-z])hev(?:$|[^a-z])", text))
    )


def _field_measure_values(row: dict[str, Any], fields: tuple[str, ...]) -> set[str]:
    values = set()
    ignore_zero = (
        fields == _BATTERY_FIELDS
        or (fields == _RANGE_FIELDS and not _is_non_plugin_energy_row(row))
    )
    for field in fields:
        for number in re.findall(r"\d+(?:\.\d+)?", str(row.get(field, "") or "")):
            numeric = float(number)
            if ignore_zero and numeric <= 0:
                continue
            values.add(f"{numeric:g}")
    return values


def _optional_measure_values(row: dict[str, Any]) -> dict[str, set[str]]:
    battery = set()
    driving_range = set()
    for field, value in row.items():
        text = f"{field} {value}"
        if "选装" not in text and "选配" not in text:
            continue
        battery.update(f"{float(number):g}" for number in _NAMED_BATTERY_PATTERN.findall(text))
        driving_range.update(f"{float(number):g}" for number in _NAMED_RANGE_PATTERN.findall(text))
    return {"battery": battery, "range": driving_range}


def _measure_sets_disjoint(
    left_values: set[str],
    right_values: set[str],
    *,
    tolerance: float,
) -> bool:
    return not any(
        abs(float(left) - float(right))
        <= max(tolerance, 0.01 * max(abs(float(left)), abs(float(right))))
        for left in left_values
        for right in right_values
    )


def visible_component_conflict_reason(left: dict[str, Any], right: dict[str, Any]) -> str:
    left_year = model_year(left)
    right_year = model_year(right)
    if left_year is not None and right_year is not None and left_year != right_year:
        return "year_mismatch"
    reason = model_variant_conflict_reason(left, right)
    if reason:
        return reason
    for label, left_values, right_values in (
        ("tier_mismatch", _extra_tier_signature(left), _extra_tier_signature(right)),
        ("drive_mismatch", _generic_drive_signature(left), _generic_drive_signature(right)),
        ("lidar_mismatch", _lidar_line_signature(left), _lidar_line_signature(right)),
        ("lidar_mismatch", _lidar_presence(left), _lidar_presence(right)),
        ("energy_mismatch", _energy_signature(left), _energy_signature(right)),
        ("powertrain_mismatch", _powertrain_signature(left), _powertrain_signature(right)),
        ("motor_count_mismatch", _motor_count_signature(left), _motor_count_signature(right)),
        ("engine_count_mismatch", _engine_count_signature(left), _engine_count_signature(right)),
        ("porsche_drive_badge_mismatch", _porsche_drive_badge(left), _porsche_drive_badge(right)),
        ("grade_mismatch", _named_grade_signature(left), _named_grade_signature(right)),
    ):
        if left_values and right_values and left_values.isdisjoint(right_values):
            return label
    left_chem = _named_battery_chemistry(left)
    right_chem = _named_battery_chemistry(right)
    if left_chem and right_chem and left_chem != right_chem:
        return "battery_chemistry_mismatch"
    left_body = _body_signature(left)
    right_body = _body_signature(right)
    for dimension in ("structure", "shape"):
        if (
            left_body[dimension]
            and right_body[dimension]
            and left_body[dimension].isdisjoint(right_body[dimension])
        ):
            return "body_mismatch"
    left_level = _level_signature(left)
    right_level = _level_signature(right)
    if left_level and right_level and left_level.isdisjoint(right_level):
        return "level_mismatch"
    left_evidence = _named_variant_evidence(left)
    right_evidence = _named_variant_evidence(right)
    for field in ("battery", "range", "range_class"):
        if (
            left_evidence[field]
            and right_evidence[field]
            and left_evidence[field].isdisjoint(right_evidence[field])
        ):
            return f"{field}_mismatch"
    left_optional = _optional_measure_values(left)
    right_optional = _optional_measure_values(right)
    for field, fields in (("battery", _BATTERY_FIELDS), ("range", _RANGE_FIELDS)):
        left_values = _field_measure_values(left, fields)
        right_values = _field_measure_values(right, fields)
        tolerance = 0.15 if field == "battery" else 1.0
        if (
            not left_values
            or not right_values
            or not _measure_sets_disjoint(
                left_values,
                right_values,
                tolerance=tolerance,
            )
        ):
            continue
        if (
            left_optional[field]
            and not _measure_sets_disjoint(
                left_optional[field],
                right_values,
                tolerance=tolerance,
            )
            or right_optional[field]
            and not _measure_sets_disjoint(
                right_optional[field],
                left_values,
                tolerance=tolerance,
            )
        ):
            continue
        if (
            field == "battery"
            and _same_vehicle_name(left, right)
            and not _measure_sets_disjoint(
                _field_measure_values(left, _RANGE_FIELDS),
                _field_measure_values(right, _RANGE_FIELDS),
                tolerance=1.0,
            )
        ):
            continue
        return f"{field}_mismatch"
    left_signature = model_variant_signature(left)
    right_signature = model_variant_signature(right)
    for field in ("seat", "lidar", "drive"):
        if (
            left_signature[field]
            and right_signature[field]
            and left_signature[field].isdisjoint(right_signature[field])
        ):
            return f"{field}_mismatch"
    return ""


_SKU_ID_SOURCES = ("汽车之家", "懂车帝", "易车")
_SKU_ID_BASE_FIELDS = ("车款id", "车型id", "spec_id", "specid")
# 明确提供方主车型/车款 ID 字段名（去空格、小写）：
# 泛型名，或"来源前缀 + 主 SKU 名"（易车车型ID / 汽车之家车款ID …）。
# 车系ID、跨源归并ID、关联/相关 ID、hash 派生列都不在此集合，不得当主 SKU 身份。
_MODEL_ID_FIELD_NAMES = frozenset(
    {base for base in _SKU_ID_BASE_FIELDS}
    | {source + base for source in _SKU_ID_SOURCES for base in _SKU_ID_BASE_FIELDS}
    | {"车款id_" + source for source in _SKU_ID_SOURCES}
)
_MODEL_ID_QUALIFIED_VALUE = re.compile(
    r"^(?P<source>" + "|".join(_SKU_ID_SOURCES) + r")\s*[:：|]\s*(?P<id>\d+)$"
)
_MODEL_ID_PURE_VALUE = re.compile(r"^\d+$")


def _model_id_field_source(field: str) -> str:
    """字段名自带来源前缀时返回该来源，否则返回空串。"""
    compact = re.sub(r"\s+", "", str(field))
    for source in _SKU_ID_SOURCES:
        if compact.lower() == "车款id_" + source:
            return source
        if compact.startswith(source) and compact[len(source):].lower() in _SKU_ID_BASE_FIELDS:
            return source
    return ""


def _model_id_fields(row: dict[str, Any]) -> dict[str, str]:
    """收集明确的提供方主车型/车款 ID 原文（保留原始证据，不做取值解析）。"""
    values = {}
    for field, value in row.items():
        compact = re.sub(r"\s+", "", str(field))
        if compact.lower() not in _MODEL_ID_FIELD_NAMES:
            continue
        text = str(value or "").strip()
        if text and text != "-":
            values[str(field)] = text
    return values


def _model_id_evidence(row: dict[str, Any]) -> set[tuple[str, str]]:
    """(来源命名空间, 主 SKU ID) 证据对。

    只接受完整纯数字值或严格带来源前缀的值；不从任意字符串抠数字片段。
    单来源行的泛型 ID 绑定其真实原子来源；多来源且无来源标记的泛型 ID 无法归属
    提供方，保持未知、不产出证据（不按数字位数猜提供方）。
    """
    row_sources = atomic_source_names(row.get("数据来源"))
    evidence: set[tuple[str, str]] = set()
    generic: set[tuple[str, str]] = set()
    for field, text in _model_id_fields(row).items():
        field_source = _model_id_field_source(field)
        qualified = _MODEL_ID_QUALIFIED_VALUE.fullmatch(text)
        if qualified:
            if field_source and field_source != qualified.group("source"):
                continue
            if int(qualified.group("id")) == 0:
                continue
            evidence.add((qualified.group("source"), qualified.group("id")))
            continue
        if not _MODEL_ID_PURE_VALUE.fullmatch(text):
            continue
        if int(text) == 0:
            continue
        if field_source:
            evidence.add((field_source, text))
        elif len(row_sources) == 1:
            generic.add((row_sources[0], text))
    explicit_dcd = any(source == "懂车帝" for source, _ in evidence)
    # Historical 懂车帝 rows can carry a generic ID from another source.
    evidence.update((source, value) for source, value in generic
                    if source != "懂车帝" or not explicit_dcd)
    counts = Counter(source for source, _ in evidence)
    return {pair for pair in evidence if counts[pair[0]] == 1}


def _model_ids(row: dict[str, Any]) -> set[str]:
    """带来源命名空间的主 SKU ID 集合；不同来源的同数字 ID 不相等。"""
    return {
        f"{source}|{model_id}"
        for source, model_id in _model_id_evidence(row)
    }


def _strong_existing_multi_variant(left: dict[str, Any], right: dict[str, Any]) -> bool:
    left_battery = _field_measure_values(left, _BATTERY_FIELDS)
    right_battery = _field_measure_values(right, _BATTERY_FIELDS)
    if len(left_battery) != 1 or left_battery != right_battery:
        return False
    left_energy, right_energy = _energy_signature(left), _energy_signature(right)
    if len(left_energy) != 1 or left_energy != right_energy:
        return False
    # A model name must not override a contradicting explicit energy field.
    left_field_energy = _energy_signature({"能源类型": left.get("能源类型")})
    right_field_energy = _energy_signature({"能源类型": right.get("能源类型")})
    if left_field_energy != left_energy or right_field_energy != right_energy:
        return False
    a, b = model_variant_signature(left), model_variant_signature(right)
    return all(len(a[field]) == 1 and a[field] == b[field] for field in ("tier", "seat", "drive"))


def _component_pair_score(left: dict[str, Any], right: dict[str, Any]) -> tuple[float, list[str]]:
    left_sources = set(left["sources"])
    right_sources = set(right["sources"])
    if left_sources == {"易车"} and right_sources != {"易车"}:
        score, reasons = yiche_match_score(right["row"], left["row"], True)
        if reasons == ["energy_ambiguous"]:
            left_energy = _energy_signature(left["row"])
            right_energy = _energy_signature(right["row"])
            if len(left_energy) == len(right_energy) == 1 and left_energy == right_energy:
                return _base_yiche_match_score(right["row"], left["row"], True)
        return score, reasons
    if right_sources == {"易车"} and left_sources != {"易车"}:
        score, reasons = yiche_match_score(left["row"], right["row"], True)
        if reasons == ["energy_ambiguous"]:
            left_energy = _energy_signature(left["row"])
            right_energy = _energy_signature(right["row"])
            if len(left_energy) == len(right_energy) == 1 and left_energy == right_energy:
                return _base_yiche_match_score(left["row"], right["row"], True)
        return score, reasons
    return match_score(left["row"], right["row"], True)


def _legacy_component_pair_score(
    left: dict[str, Any],
    right: dict[str, Any],
) -> tuple[float, list[str]]:
    left_sources = set(left["sources"])
    right_sources = set(right["sources"])
    if left_sources & right_sources:
        return 0.0, ["source_overlap"]
    if "易车" in left_sources and "易车" not in right_sources:
        return yiche_match_score(right["row"], left["row"], True)
    if "易车" in right_sources and "易车" not in left_sources:
        return yiche_match_score(left["row"], right["row"], True)
    return match_score(left["row"], right["row"], True)


def _candidate_pairs(nodes: list[dict[str, Any]]) -> set[tuple[int, int]]:
    pairs = set()
    buckets: dict[str, list[int]] = {}
    ids: dict[str, list[int]] = {}
    for index, node in enumerate(nodes):
        bucket = canonical_series_year_key(node["row"])
        if bucket:
            buckets.setdefault(bucket, []).append(index)
        series = canonical_series_name(node["row"])
        year = model_year(node["row"])
        if series and year is not None:
            buckets.setdefault(f"series|{series}|{year}", []).append(index)
        series_id = str(node["row"].get("车系ID", "") or "").strip()
        if series_id and series_id != "-" and year is not None:
            buckets.setdefault(f"series-id|{series_id}|{year}", []).append(index)
        for model_id in _model_ids(node["row"]):
            ids.setdefault(model_id, []).append(index)
    for indexes in [*buckets.values(), *ids.values()]:
        for position, left in enumerate(indexes):
            for right in indexes[position + 1:]:
                pairs.add((min(left, right), max(left, right)))
    return pairs


def _component_evidence(
    component_id: str,
    nodes: list[dict[str, Any]],
    edges: list[tuple[int, int, float, list[str]]],
    *,
    schema: str = VISIBLE_COMPONENT_SCHEMA,
) -> str:
    members = []
    ordered_nodes = sorted(
        nodes,
        key=lambda item: (
            tuple(_SOURCE_ORDER.get(source, 99) for source in sorted(item["sources"])),
            str(item["row"].get("车型名称", "") or ""),
        ),
    )
    for node in ordered_nodes:
        row = node["row"]
        member_sources = sorted(
            node["sources"],
            key=lambda source: _SOURCE_ORDER.get(source, 99),
        )
        member = {
            "source": "+".join(member_sources),
            "brand": str(row.get("品牌", "") or ""),
            "series": str(row.get("车系", "") or ""),
            "year": str(row.get("年款", "") or ""),
            "model": str(row.get("车型名称", "") or ""),
            "ids": _model_id_fields(row),
        }
        if schema != VISIBLE_COMPONENT_SCHEMA:
            member["sources"] = member_sources
        members.append(member)
    source_by_node = {
        id(node): "+".join(
            sorted(node["sources"], key=lambda source: _SOURCE_ORDER.get(source, 99))
        )
        for node in nodes
    }
    edge_evidence = [
        {
            "left": source_by_node[id(nodes[left])],
            "right": source_by_node[id(nodes[right])],
            "score": round(score, 4),
            "reasons": reasons,
        }
        for left, right, score, reasons in edges
    ]
    evidence = {
        "schema": schema,
        "component": component_id,
        "sources": sorted(
            {source for node in nodes for source in node["sources"]},
            key=lambda source: _SOURCE_ORDER.get(source, 99),
        ),
        "members": members,
        "edges": sorted(edge_evidence, key=lambda item: (item["left"], item["right"])),
    }
    return json.dumps(evidence, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _annotate_v1_components(rows: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], dict[str, int]]:
    annotated = []
    for row in rows:
        clean_row = dict(row)
        clean_row.pop(VISIBLE_COMPONENT_ID, None)
        clean_row.pop(VISIBLE_COMPONENT_EVIDENCE, None)
        annotated.append(clean_row)
    nodes = _frontend_nodes(annotated)
    buckets: dict[str, list[int]] = {}
    for index, node in enumerate(nodes):
        bucket = series_year_key(node["row"])
        if bucket:
            buckets.setdefault(bucket, []).append(index)

    adjacency: dict[int, set[int]] = {}
    all_edges: list[tuple[int, int, float, list[str]]] = []
    for indexes in buckets.values():
        for position, left_index in enumerate(indexes):
            for right_index in indexes[position + 1:]:
                left = nodes[left_index]
                right = nodes[right_index]
                if set(left["sources"]) & set(right["sources"]):
                    continue
                score, reasons = _legacy_component_pair_score(left, right)
                if score < 0.58:
                    continue
                adjacency.setdefault(left_index, set()).add(right_index)
                adjacency.setdefault(right_index, set()).add(left_index)
                all_edges.append((left_index, right_index, score, reasons))

    components = []
    visited = set()
    for start in sorted(adjacency):
        if start in visited:
            continue
        pending = [start]
        visited.add(start)
        component = []
        while pending:
            current = pending.pop()
            component.append(current)
            for neighbor in adjacency[current]:
                if neighbor not in visited:
                    visited.add(neighbor)
                    pending.append(neighbor)
        components.append(sorted(component))

    rejection_counts: Counter[str] = Counter()
    accepted = []
    for component in components:
        component_nodes = [nodes[index] for index in component]
        if not all(len(node["sources"]) == 1 for node in component_nodes):
            rejection_counts["visibleFRejectedExistingMulti"] += 1
            continue
        source_counts = Counter(
            source
            for node in component_nodes
            for source in node["sources"]
        )
        if any(count != 1 for count in source_counts.values()):
            rejection_counts["visibleFRejectedDuplicateSource"] += 1
            continue
        if any(len(node["indexes"]) != 1 for node in component_nodes):
            rejection_counts["visibleFRejectedSameSourceFold"] += 1
            continue
        conflict = ""
        for left in range(len(component_nodes)):
            for right in range(left + 1, len(component_nodes)):
                conflict = _legacy_visible_component_conflict_reason(
                    component_nodes[left]["row"], component_nodes[right]["row"]
                )
                if conflict:
                    break
            if conflict:
                break
        if conflict:
            rejection_counts["visibleFRejectedHardConflict"] += 1
            continue
        bucket = series_year_key(component_nodes[0]["row"])
        multi_nodes = [
            nodes[index]
            for index in buckets.get(bucket, [])
            if len(nodes[index]["sources"]) > 1
        ]
        if any(
            _model_ids(node["row"]) & _model_ids(multi["row"])
            for node in component_nodes
            for multi in multi_nodes
        ):
            rejection_counts["visibleFRejectedExistingMultiId"] += 1
            continue
        # Unknown-owner IDs on existing multisource rows must not become
        # provider IDs. Defer an otherwise valid single-source component to
        # the existing-multi absorption pass only when its complete member
        # set has one strongly matching, conflict-free existing target.
        existing_targets = [
            multi
            for multi in multi_nodes
            if set().union(*(set(node["sources"]) for node in component_nodes)).issubset(set(multi["sources"]))
            and all(
                not visible_component_conflict_reason(node["row"], multi["row"])
                and _strong_existing_multi_variant(node["row"], multi["row"])
                and _component_pair_score(node, multi)[0] >= 0.80
                for node in component_nodes
            )
        ]
        if len(existing_targets) == 1:
            rejection_counts["visibleFRejectedExistingMultiFeatures"] += 1
            continue
        accepted.append(component)

    for component in accepted:
        component_nodes = [nodes[index] for index in component]
        component_edges = [
            (component.index(left), component.index(right), score, reasons)
            for left, right, score, reasons in all_edges
            if left in component and right in component
        ]
        fingerprint = [
            {
                "source": next(iter(node["sources"])),
                "key": node["key"],
                "ids": _model_id_fields(node["row"]),
            }
            for node in sorted(
                component_nodes,
                key=lambda item: _SOURCE_ORDER.get(next(iter(item["sources"])), 99),
            )
        ]
        digest = hashlib.sha256(
            json.dumps(fingerprint, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
        ).hexdigest()[:24]
        component_id = f"{VISIBLE_COMPONENT_SCHEMA}:{digest}"
        evidence = _component_evidence(component_id, component_nodes, component_edges)
        for node in component_nodes:
            row_index = node["indexes"][0]
            annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
            annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence

    stats = {
        "visibleFResolvedComponents": len(accepted),
        "visibleFResolvedRows": sum(len(component) for component in accepted),
        "visibleFTwoSourceComponents": sum(len(component) == 2 for component in accepted),
        "visibleFThreeSourceComponents": sum(len(component) == 3 for component in accepted),
        **rejection_counts,
    }
    return annotated, {key: value for key, value in stats.items() if value}


def _manifest_member(node: dict[str, Any]) -> dict[str, Any]:
    row = node["row"]
    return {
        "brand": str(row.get("品牌", "") or "").strip(),
        "series": str(row.get("车系", "") or "").strip(),
        "model": str(row.get("车型名称", "") or "").strip(),
        "year": str(row.get("年款", "") or "").strip(),
        "sources": sorted(node["sources"], key=lambda source: _SOURCE_ORDER.get(source, 99)),
    }


def _annotate_approved_components(
    rows: list[dict[str, Any]],
    components: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    annotated = [dict(row) for row in rows]
    nodes = _frontend_nodes(annotated, key_function=_strict_frontend_visible_key)
    nodes_by_member: dict[str, list[int]] = {}
    for index, node in enumerate(nodes):
        member_key = json.dumps(
            _manifest_member(node),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        nodes_by_member.setdefault(member_key, []).append(index)

    assigned_nodes: set[int] = set()
    assigned_rows = 0
    accepted = 0
    stale = 0
    rejected = Counter()
    for component in components:
        indexes = []
        for member in component["members"]:
            key = json.dumps(
                member,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            )
            matches = nodes_by_member.get(key, [])
            if len(matches) != 1:
                indexes = []
                rejected["visibleFApprovedRejectedNonUnique"] += 1
                break
            indexes.append(matches[0])
        if len(indexes) != 2 or len(set(indexes)) != 2:
            stale += 1
            continue
        if any(index in assigned_nodes for index in indexes):
            rejected["visibleFApprovedRejectedOverlap"] += 1
            continue
        component_nodes = [nodes[index] for index in indexes]
        left_sources = set(component_nodes[0]["sources"])
        right_sources = set(component_nodes[1]["sources"])
        source_overlap_is_subset = (
            left_sources < right_sources or right_sources < left_sources
        )
        if (
            len(left_sources | right_sources) < 2
            or left_sources & right_sources and not source_overlap_is_subset
        ):
            rejected["visibleFApprovedRejectedSourceOverlap"] += 1
            continue
        conflict = visible_component_conflict_reason(
            component_nodes[0]["row"],
            component_nodes[1]["row"],
        )
        if conflict:
            rejected["visibleFApprovedRejectedHardConflict"] += 1
            continue
        score, reasons = _component_pair_score(component_nodes[0], component_nodes[1])
        component_id = f"{VISIBLE_APPROVED_SCHEMA}:{component['candidate_id']}"
        evidence = _component_evidence(
            component_id,
            component_nodes,
            [(0, 1, score, [*reasons, "llm_approved_manifest"])],
            schema=VISIBLE_APPROVED_SCHEMA,
        )
        for node in component_nodes:
            for row_index in node["indexes"]:
                annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
                annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence
                assigned_rows += 1
        assigned_nodes.update(indexes)
        accepted += 1

    stats = {
        "visibleFApprovedComponents": accepted,
        "visibleFApprovedRows": assigned_rows,
        "visibleFApprovedStale": stale,
        **rejected,
    }
    return annotated, {key: value for key, value in stats.items() if value}


def _raw_node_rows(
    node: dict[str, Any],
    rows: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    return [rows[index] for index in node["indexes"]]


def _absorption_policy() -> dict[str, Any]:
    with _ABSORPTION_MANIFEST_PATH.open(encoding="utf-8") as handle:
        manifest = json.load(handle)
    if manifest.get("schema") != "safe-v2-absorption-policy-v1":
        raise ValueError("safe-v2 absorption manifest schema is invalid")
    return manifest


def _absorption_scope_identities(
    manifest: dict[str, Any] | None = None,
) -> set[tuple[str, str, str, str]]:
    manifest = _absorption_policy() if manifest is None else manifest
    identities = {
        (
            str(item["brand"]),
            str(item["series"]),
            str(item["model"]),
            str(item["year"]),
        )
        for item in manifest.get("allowed_identities", [])
    }
    if len(identities) != len(manifest.get("allowed_identities", [])):
        raise ValueError("safe-v2 absorption manifest has duplicate identities")
    return identities


def _approved_components(
    manifest: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    manifest = _absorption_policy() if manifest is None else manifest
    components = manifest.get("approved_components", [])
    if not isinstance(components, list):
        raise ValueError("approved_components must be an array")
    candidate_ids = [str(item.get("candidate_id", "")) for item in components if isinstance(item, dict)]
    if len(candidate_ids) != len(components) or len(set(candidate_ids)) != len(candidate_ids):
        raise ValueError("approved_components contains invalid or duplicate candidate IDs")
    for component in components:
        candidate_id = str(component.get("candidate_id", ""))
        if not re.fullmatch(r"[0-9a-f]{24}", candidate_id):
            raise ValueError("approved component candidate ID is invalid")
        members = component.get("members")
        if not isinstance(members, list) or len(members) != 2:
            raise ValueError("approved component must contain exactly two members")
        for member in members:
            if not isinstance(member, dict):
                raise ValueError("approved component member must be an object")
            if set(member) != {"brand", "series", "model", "year", "sources"}:
                raise ValueError("approved component member schema is invalid")
            if any(not isinstance(member[field], str) or not member[field] for field in ("brand", "series", "model", "year")):
                raise ValueError("approved component member identity is invalid")
            sources = member.get("sources")
            if not isinstance(sources, list) or not sources or any(not isinstance(source, str) or not source for source in sources):
                raise ValueError("approved component member sources are invalid")
            canonical_sources = sorted(set(sources), key=lambda source: _SOURCE_ORDER.get(source, 99))
            if sources != canonical_sources or any(source not in _SOURCE_ORDER for source in sources):
                raise ValueError("approved component member sources are not canonical")
        fingerprint = json.dumps(
            members,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        if hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:24] != candidate_id:
            raise ValueError("approved component candidate ID does not match its members")
    expected_count = manifest.get("expected", {}).get("approved_components")
    if expected_count is not None and expected_count != len(components):
        raise ValueError("approved component count does not match manifest metadata")
    return components


def _row_scope_identity(row: dict[str, Any]) -> tuple[str, str, str, str]:
    return (
        str(row.get("品牌", "") or "").strip(),
        str(row.get("车系", "") or "").strip(),
        str(row.get("车型名称", "") or "").strip(),
        str(row.get("年款", "") or "").strip(),
    )


def _raw_component_conflict_reason(
    component: list[int],
    nodes: list[dict[str, Any]],
    rows: list[dict[str, Any]],
) -> str:
    members = [
        row
        for node_index in component
        for row in _raw_node_rows(nodes[node_index], rows)
    ]
    for left_index, left in enumerate(members):
        for right in members[left_index + 1:]:
            reason = visible_component_conflict_reason(left, right)
            if reason:
                return reason
    return ""


def _absorption_edge(
    left: dict[str, Any],
    right: dict[str, Any],
) -> tuple[float, list[str], bool] | None:
    left_brand, left_series = _canonical_brand_and_series(left["row"])
    right_brand, right_series = _canonical_brand_and_series(right["row"])
    shared_commercial_series = bool(
        left_series
        and left_series == right_series
        and len(left_series) >= 4
        and re.search(r"[\u4e00-\u9fff]", left_series)
    )
    if left_brand != right_brand and not shared_commercial_series:
        return None

    shared_ids = _model_ids(left["row"]) & _model_ids(right["row"])
    stable_id_match = bool(
        shared_ids
        and left_brand
        and left_brand == right_brand
        and model_year(left["row"]) == model_year(right["row"])
    )
    canonical_alias_match = bool(
        canonical_series_year_key(left["row"])
        and canonical_series_year_key(left["row"])
        == canonical_series_year_key(right["row"])
        and series_year_key(left["row"]) != series_year_key(right["row"])
    )
    score, reasons = _component_pair_score(left, right)
    if canonical_alias_match:
        alias_left = dict(left, row=dict(left["row"], 车系=left_series))
        alias_right = dict(right, row=dict(right["row"], 车系=right_series))
        alias_score, alias_reasons = _component_pair_score(alias_left, alias_right)
        if alias_score > score:
            score, reasons = alias_score, alias_reasons
    if score < 0.58 and not stable_id_match:
        return None
    if stable_id_match:
        reasons = [*reasons, "stable_model_id"]
    if canonical_alias_match and "canonical_series_alias" not in reasons:
        reasons = [*reasons, "canonical_series_alias"]
    return score, reasons, stable_id_match


def _annotate_safe_absorptions(
    rows: list[dict[str, Any]],
    absorption_scope: set[tuple[str, str, str, str]] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    annotated = [dict(row) for row in rows]
    allowed = (
        _absorption_scope_identities()
        if absorption_scope is None
        else absorption_scope
    )
    nodes = _frontend_nodes(annotated, key_function=_strict_frontend_visible_key)
    eligible = {
        index
        for index, node in enumerate(nodes)
        if not str(node["key"]).startswith("audited|")
    }
    multi_indexes = {
        index
        for index in eligible
        if len(nodes[index]["sources"]) > 1
    }
    single_indexes = {
        index
        for index in eligible
        if len(nodes[index]["sources"]) == 1
        and len(nodes[index]["indexes"]) == 1
        and _row_scope_identity(
            annotated[nodes[index]["indexes"][0]]
        ) in allowed
    }
    edge_records: dict[tuple[int, int], tuple[float, list[str], bool]] = {}
    edges_by_node: dict[int, dict[int, tuple[float, list[str], bool]]] = {}
    rejection_counts: Counter[str] = Counter()

    for left_index, right_index in sorted(_candidate_pairs(nodes)):
        if left_index not in eligible or right_index not in eligible:
            continue
        if left_index not in single_indexes and right_index not in single_indexes:
            continue
        if _raw_component_conflict_reason(
            [left_index, right_index],
            nodes,
            annotated,
        ):
            continue
        edge = _absorption_edge(nodes[left_index], nodes[right_index])
        if edge is None:
            continue
        edge_records[(left_index, right_index)] = edge
        edges_by_node.setdefault(left_index, {})[right_index] = edge
        edges_by_node.setdefault(right_index, {})[left_index] = edge

    target_by_single: dict[int, tuple[int, float, list[str], bool]] = {}
    for single_index in sorted(single_indexes):
        candidates = {
            target: edge
            for target, edge in edges_by_node.get(single_index, {}).items()
            if target in multi_indexes
            and set(nodes[single_index]["sources"]).issubset(nodes[target]["sources"])
        }
        if not candidates:
            continue
        stable_targets = [
            target
            for target, (_score, _reasons, stable) in candidates.items()
            if stable
        ]
        if len(stable_targets) == 1:
            target = stable_targets[0]
            score, reasons, stable = candidates[target]
            target_by_single[single_index] = (target, score, reasons, stable)
            continue
        if len(stable_targets) > 1:
            rejection_counts["visibleFRejectedAmbiguousUniverse"] += 1
            continue
        highest = max(score for score, _reasons, _stable in candidates.values())
        winners = [
            target
            for target, (score, _reasons, _stable) in candidates.items()
            if abs(score - highest) <= 1e-12
        ]
        if len(winners) != 1:
            rejection_counts["visibleFRejectedAmbiguousUniverse"] += 1
            continue
        target = winners[0]
        score, reasons, stable = candidates[target]
        target_by_single[single_index] = (target, score, reasons, stable)

    incoming_by_target: dict[int, list[int]] = {}
    for single_index, (target, _score, _reasons, _stable) in target_by_single.items():
        incoming_by_target.setdefault(target, []).append(single_index)

    absorbed_components: list[list[int]] = []
    for target, incoming in sorted(incoming_by_target.items()):
        component = [target, *sorted(incoming)]
        conflict = _raw_component_conflict_reason(component, nodes, annotated)
        if conflict:
            rejection_counts["visibleFRejectedAbsorptionHardConflict"] += len(incoming)
            continue
        target_sources = set(nodes[target]["sources"])
        final_sources = {
            source
            for node_index in component
            for source in nodes[node_index]["sources"]
        }
        if not target_sources.issubset(final_sources):
            rejection_counts["visibleFRejectedSourceRegression"] += len(incoming)
            continue
        absorbed_components.append(component)

    assigned_rows: set[int] = set()
    for component in absorbed_components:
        component_nodes = [nodes[index] for index in component]
        component_edges = []
        target = component[0]
        for single in component[1:]:
            score, reasons, _stable = edge_records[
                (min(single, target), max(single, target))
            ]
            component_edges.append(
                (
                    component.index(single),
                    component.index(target),
                    score,
                    reasons,
                )
            )
        fingerprint = [
            {
                "sources": sorted(
                    node["sources"],
                    key=lambda source: _SOURCE_ORDER.get(source, 99),
                ),
                "key": node["key"],
                "ids": _model_id_fields(node["row"]),
                "payloadIndexes": node["indexes"],
            }
            for node in sorted(
                component_nodes,
                key=lambda item: (
                    tuple(
                        _SOURCE_ORDER.get(source, 99)
                        for source in sorted(item["sources"])
                    ),
                    item["key"],
                ),
            )
        ]
        digest = hashlib.sha256(
            json.dumps(
                fingerprint,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:24]
        component_id = f"{VISIBLE_ABSORPTION_SCHEMA}:{digest}"
        evidence = _component_evidence(
            component_id,
            component_nodes,
            component_edges,
            schema=VISIBLE_ABSORPTION_SCHEMA,
        )
        for node in component_nodes:
            for row_index in node["indexes"]:
                if row_index in assigned_rows:
                    raise ValueError("payload row assigned to multiple visible-f-v2 components")
                assigned_rows.add(row_index)
                annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
                annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence

    if len(annotated) != len(rows):
        raise ValueError("visible-f-v2 payload row count changed")
    component_source_counts = [
        len(
            {
                source
                for index in component
                for source in nodes[index]["sources"]
            }
        )
        for component in absorbed_components
    ]
    stats = {
        "visibleFAbsorbedComponents": len(absorbed_components),
        "visibleFAbsorbedSingles": sum(
            len(component) - 1 for component in absorbed_components
        ),
        "visibleFAbsorbedPayloadRows": len(assigned_rows),
        "visibleFAbsorbedTwoSourceComponents": sum(
            count == 2 for count in component_source_counts
        ),
        "visibleFAbsorbedThreeSourceComponents": sum(
            count == 3 for count in component_source_counts
        ),
        **rejection_counts,
    }
    return annotated, {key: value for key, value in stats.items() if value}


def _bsyp_price_key(row: dict[str, Any]) -> str:
    raw = str(row.get("官方指导价", "") or "").strip()
    if not raw or raw == "-" or "|" in raw:
        return ""
    matched = _BSYP_PRICE_PATTERN.fullmatch(raw)
    if not matched:
        return ""
    val = float(matched.group(1))
    return f"{val:.2f}" if val > 0 else ""


def _raw_car_id(row: dict[str, Any]) -> set[str]:
    car_id = str(row.get("车款ID", "") or "").strip()
    if _MODEL_ID_PURE_VALUE.fullmatch(car_id) and int(car_id) > 0:
        return {car_id}
    return set()


_BSYP_STOP_TOKENS = frozenset({
    "两驱", "四驱", "前驱", "后驱", "纯电", "插混", "增程", "混动",
    "手动", "自动", "改款",
})


def _bsyp_name_tokens(row: dict[str, Any]) -> set[str]:
    text = str(row.get("车型名称", "") or "").lower()
    series = str(row.get("车系", "") or "").lower()
    brand = str(row.get("品牌", "") or "").lower()
    if brand and brand in text:
        text = text.replace(brand, " ")
    if series and series in text:
        text = text.replace(series, " ")
    text = re.sub(r"(?:20\d{2}|\d{2})\s*款", " ", text)
    text = re.sub(r"\d+(?:\.\d+)?\s*(?:km|kwh|kw|ps|匹|座)", " ", text, flags=re.IGNORECASE)
    tokens: set[str] = set()
    for alnum in re.findall(r"[a-z0-9]+(?:\.[a-z0-9]+)?", text):
        if len(alnum) >= 2 and not re.fullmatch(r"\d+", alnum) or (re.fullmatch(r"\d{3,4}", alnum)):
            tokens.add(alnum)
    for han in re.findall(r"[\u4e00-\u9fff]+", text):
        cleaned = han
        for stop in _BSYP_STOP_TOKENS:
            cleaned = cleaned.replace(stop, " ")
        for piece in cleaned.split():
            stem = piece.rstrip("型版款")
            if len(stem) >= 2:
                tokens.add(stem)
            for idx in range(max(0, len(stem) - 1)):
                tokens.add(stem[idx:idx + 2])
    return tokens


def _bsyp_has_name_overlap(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return bool(_bsyp_name_tokens(left["row"]) & _bsyp_name_tokens(right["row"]))


def _annotate_cross_source_bsyp_components(
    rows: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Link remaining conflict-free cross-source trims sharing exact (brand, series, year, price)."""
    annotated = [dict(row) for row in rows]
    nodes = _frontend_nodes(annotated, key_function=_strict_frontend_visible_key)
    series_multi_nodes: dict[str, list[int]] = {}
    buckets: dict[tuple[str, str, int, str], list[int]] = {}
    for index, node in enumerate(nodes):
        row = node["row"]
        sy_key = canonical_series_year_key(row)
        if row.get(VISIBLE_COMPONENT_ID) or len(node["sources"]) > 1:
            if sy_key:
                series_multi_nodes.setdefault(sy_key, []).append(index)
        if str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip():
            continue
        if len(node["indexes"]) != 1 or not node["sources"]:
            continue
        bs = canonical_brand_series(row)
        year = model_year(row)
        price = _bsyp_price_key(row)
        if bs and year is not None and price:
            buckets.setdefault((bs[0], bs[1], year, price), []).append(index)

    def _has_external_id_competition(component: list[int]) -> bool:
        comp_set = set(component)
        sy_key = canonical_series_year_key(nodes[component[0]]["row"])
        for m_idx in series_multi_nodes.get(sy_key, ()):
            if m_idx in comp_set:
                continue
            m_sources = nodes[m_idx]["sources"]
            m_mids = _model_ids(nodes[m_idx]["row"])
            m_rids = _raw_car_id(nodes[m_idx]["row"])
            for u_idx in component:
                if not (nodes[u_idx]["sources"] & m_sources):
                    continue
                if (m_mids & _model_ids(nodes[u_idx]["row"])) or (
                    m_rids & _raw_car_id(nodes[u_idx]["row"])
                ):
                    return True
        return False

    accepted_components: list[tuple[list[int], dict[tuple[int, int], tuple[float, list[str]]]]] = []
    for _bkey, bucket_idxs in sorted(buckets.items()):
        if len(bucket_idxs) < 2:
            continue
        all_sources = [s for idx in bucket_idxs for s in nodes[idx]["sources"]]
        if (
            len(all_sources) == len(set(all_sources))
            and not _raw_component_conflict_reason(bucket_idxs, nodes, annotated)
            and not _has_external_id_competition(bucket_idxs)
            and all(
                _bsyp_has_name_overlap(nodes[u], nodes[v])
                for pos, u in enumerate(bucket_idxs)
                for v in bucket_idxs[pos + 1:]
            )
        ):
            edge_map: dict[tuple[int, int], tuple[float, list[str]]] = {}
            for pos, u in enumerate(bucket_idxs):
                for v in bucket_idxs[pos + 1:]:
                    score, reasons = _component_pair_score(nodes[u], nodes[v])
                    edge_map[(u, v)] = (score, [*reasons, "exact_bsyp_unique"])
            accepted_components.append((sorted(bucket_idxs), edge_map))
            continue

        # Multi-trim / overlapping-source bucket: accept only mutually unambiguous best pairs.
        edge_map = {}
        neighbors: dict[int, list[tuple[int, float]]] = {}
        for pos, u in enumerate(bucket_idxs):
            for v in bucket_idxs[pos + 1:]:
                if nodes[u]["sources"] & nodes[v]["sources"]:
                    continue
                if _raw_component_conflict_reason([u, v], nodes, annotated):
                    continue
                if _has_external_id_competition([u, v]):
                    continue
                score, reasons = _component_pair_score(nodes[u], nodes[v])
                if score < 0.58:
                    continue
                edge_map[(u, v)] = (score, [*reasons, "exact_bsyp_mutual"])
                neighbors.setdefault(u, []).append((v, score))
                neighbors.setdefault(v, []).append((u, score))

        def _beats_same_side(src: int, dst: int, score: float) -> bool:
            dst_sources = nodes[dst]["sources"]
            rivals = [
                s2
                for other, s2 in neighbors.get(src, [])
                if other != dst and (nodes[other]["sources"] & dst_sources)
            ]
            return not rivals or (score - max(rivals)) >= 0.08 - 1e-12

        mutual_adj: dict[int, set[int]] = {}
        for (u, v), (score, _reasons) in edge_map.items():
            if _beats_same_side(u, v, score) and _beats_same_side(v, u, score):
                mutual_adj.setdefault(u, set()).add(v)
                mutual_adj.setdefault(v, set()).add(u)

        visited: set[int] = set()
        for start in sorted(mutual_adj):
            if start in visited:
                continue
            comp: list[int] = []
            stack = [start]
            visited.add(start)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                for nxt in mutual_adj.get(cur, ()):
                    if nxt not in visited:
                        visited.add(nxt)
                        stack.append(nxt)
            comp.sort()
            if len(comp) < 2:
                continue
            comp_srcs = [s for idx in comp for s in nodes[idx]["sources"]]
            if len(comp_srcs) != len(set(comp_srcs)):
                continue
            if _raw_component_conflict_reason(comp, nodes, annotated):
                continue
            if _has_external_id_competition(comp):
                continue
            accepted_components.append((comp, edge_map))

    assigned_rows: set[int] = set()
    component_source_counts: list[int] = []
    for comp, edge_map in accepted_components:
        comp_nodes = [nodes[idx] for idx in comp]
        comp_edges = []
        for pos, u in enumerate(comp):
            for v in comp[pos + 1:]:
                pair_info = edge_map.get((min(u, v), max(u, v)))
                if pair_info is not None:
                    comp_edges.append((comp.index(u), comp.index(v), pair_info[0], pair_info[1]))
        fingerprint = [
            {
                "sources": sorted(
                    node["sources"],
                    key=lambda source: _SOURCE_ORDER.get(source, 99),
                ),
                "key": node["key"],
                "ids": _model_id_fields(node["row"]),
            }
            for node in sorted(
                comp_nodes,
                key=lambda item: (
                    tuple(_SOURCE_ORDER.get(source, 99) for source in sorted(item["sources"])),
                    item["key"],
                ),
            )
        ]
        digest = hashlib.sha256(
            json.dumps(
                fingerprint,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:24]
        component_id = f"{VISIBLE_BSYP_SCHEMA}:{digest}"
        evidence = _component_evidence(
            component_id,
            comp_nodes,
            comp_edges,
            schema=VISIBLE_BSYP_SCHEMA,
        )
        for node in comp_nodes:
            for row_index in node["indexes"]:
                if row_index in assigned_rows:
                    raise ValueError("payload row assigned to multiple visible-f-v4 components")
                assigned_rows.add(row_index)
                annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
                annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence
        component_source_counts.append(
            len({s for node in comp_nodes for s in node["sources"]})
        )

    stats = {
        "visibleFBsypComponents": len(accepted_components),
        "visibleFBsypRows": len(assigned_rows),
        "visibleFBsypTwoSourceComponents": sum(c == 2 for c in component_source_counts),
        "visibleFBsypThreeSourceComponents": sum(c == 3 for c in component_source_counts),
    }
    return annotated, {k: v for k, v in stats.items() if v}


_SENTINEL_ID_VALUES = frozenset({"", "-", "--", "无", "none", "null"})
_YICHE_LINK_ID_PATTERN = re.compile(r"^https://car\.yiche\.com/[a-z][a-z0-9-]*/m([1-9][0-9]{0,11})(?:/peizhi)?/?$")


def _clean_exact_id_value(value: Any) -> str:
    text = str(value if value is not None else "").strip()
    return "" if text.lower() in _SENTINEL_ID_VALUES else text


def _explicit_provider_ids(rows: list[dict[str, Any]]) -> dict[str, set[str]]:
    """Collect ONLY platform-qualified exact provider IDs (never generic 车款ID fallback)."""
    collected: dict[str, set[str]] = {}
    for row in rows:
        ah_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_汽车之家", "汽车之家车款ID")
        } - {""}
        if ah_vals:
            collected.setdefault("汽车之家", set()).update(ah_vals)
        dcd_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_懂车帝", "懂车帝车型ID")
        } - {""}
        if dcd_vals:
            collected.setdefault("懂车帝", set()).update(dcd_vals)
        yc_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_易车", "易车车型ID")
        } - {""}
        yc_link = _clean_exact_id_value(row.get("易车车型链接"))
        if yc_link:
            match = _YICHE_LINK_ID_PATTERN.match(yc_link)
            yc_vals.add(match.group(1) if match else yc_link)
        if yc_vals:
            collected.setdefault("易车", set()).update(yc_vals)
    return collected


def _unit_exact_provider_ids(rows: list[dict[str, Any]]) -> tuple[dict[str, set[str]], bool]:
    """Collect per-provider exact IDs matching frontend skuSourceLinks semantics."""
    collected: dict[str, set[str]] = {}
    for row in rows:
        row_sources = set(atomic_source_names(row.get("数据来源")))
        ah_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_汽车之家", "汽车之家车款ID")
        } - {""}
        if not ah_vals and "汽车之家" in row_sources and "易车" not in row_sources:
            fallback = _clean_exact_id_value(row.get("车款ID"))
            if fallback:
                ah_vals.add(fallback)
        if ah_vals:
            collected.setdefault("汽车之家", set()).update(ah_vals)

        dcd_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_懂车帝", "懂车帝车型ID")
        } - {""}
        if dcd_vals:
            collected.setdefault("懂车帝", set()).update(dcd_vals)

        yc_vals = {
            _clean_exact_id_value(row.get(field))
            for field in ("车款ID_易车", "易车车型ID")
        } - {""}
        yc_link = _clean_exact_id_value(row.get("易车车型链接"))
        if yc_link:
            match = _YICHE_LINK_ID_PATTERN.match(yc_link)
            yc_vals.add(match.group(1) if match else yc_link)
        if not yc_vals and row_sources == {"易车"}:
            fallback = _clean_exact_id_value(row.get("车款ID"))
            if fallback:
                yc_vals.add(fallback)
        if yc_vals:
            collected.setdefault("易车", set()).update(yc_vals)

    has_conflict = any(len(values) > 1 for values in collected.values())
    singletons = {source: next(iter(values)) for source, values in collected.items() if len(values) == 1}
    return singletons, has_conflict


def _annotate_complementary_bsyp_components(
    rows: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Pass 5: link complementary units (multi-row or complementary exact IDs) in exact BSYP buckets."""
    annotated = [dict(row) for row in rows]
    nodes = _frontend_nodes(annotated, key_function=_strict_frontend_visible_key)
    units: list[dict[str, Any]] = []
    vid_to_unit: dict[str, int] = {}
    for index, node in enumerate(nodes):
        row = node["row"]
        vid = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
        if vid and vid in vid_to_unit:
            unit = units[vid_to_unit[vid]]
            unit["node_idxs"].append(index)
            unit["indexes"].extend(node["indexes"])
            unit["sources"] |= set(node["sources"])
        else:
            unit = {
                "node_idxs": [index],
                "indexes": list(node["indexes"]),
                "sources": set(node["sources"]),
                "vid": vid,
                "row": row,
            }
            if vid:
                vid_to_unit[vid] = len(units)
            units.append(unit)

    series_multi_units: dict[str, list[int]] = {}
    buckets: dict[tuple[str, str, int, str], list[int]] = {}
    for uidx, unit in enumerate(units):
        unit_rows = [annotated[i] for i in unit["indexes"]]
        exact_ids, id_conflict = _unit_exact_provider_ids(unit_rows)
        unit["exact_ids"] = exact_ids
        unit["explicit_ids"] = _explicit_provider_ids(unit_rows)
        unit["id_conflict"] = id_conflict
        unit["model_ids"] = {mid for r in unit_rows for mid in _model_ids(r)}
        unit["raw_car_ids"] = {rid for r in unit_rows for rid in _raw_car_id(r)}
        unit["member_uidxs"] = {uidx}
        sy_key = canonical_series_year_key(unit["row"])
        if unit["vid"] or len(unit["sources"]) > 1:
            if sy_key:
                series_multi_units.setdefault(sy_key, []).append(uidx)
        if id_conflict or not unit["sources"]:
            continue
        bs = canonical_brand_series(unit["row"])
        year = model_year(unit["row"])
        price = _bsyp_price_key(unit["row"])
        if bs and year is not None and price:
            buckets.setdefault((bs[0], bs[1], year, price), []).append(uidx)

    def _units_complementary(left: dict[str, Any], right: dict[str, Any]) -> bool:
        for provider in left["exact_ids"].keys() & right["exact_ids"].keys():
            if left["exact_ids"][provider] != right["exact_ids"][provider]:
                return False
        overlap = left["sources"] & right["sources"]
        if not overlap:
            return bool(
                left["vid"]
                or right["vid"]
                or len(left["indexes"]) > 1
                or len(right["indexes"]) > 1
            )
        if any(s in left["exact_ids"] and s in right["exact_ids"] for s in overlap):
            return False
        adds_overlap_id = any((s in left["exact_ids"]) != (s in right["exact_ids"]) for s in overlap)
        return adds_overlap_id

    def _has_unit_external_id_competition(comp_uidxs: list[int]) -> bool:
        comp_set = {m for u in comp_uidxs for m in units[u]["member_uidxs"]}
        sy_key = canonical_series_year_key(units[comp_uidxs[0]]["row"])
        for m_uidx in series_multi_units.get(sy_key, ()):
            if m_uidx in comp_set:
                continue
            m_unit = units[m_uidx]
            for u_idx in comp_uidxs:
                u_unit = units[u_idx]
                if not (u_unit["sources"] & m_unit["sources"]):
                    continue
                if (u_unit["model_ids"] & m_unit["model_ids"]) or (u_unit["raw_car_ids"] & m_unit["raw_car_ids"]):
                    return True
        return False

    def _unit_name_overlap(left: dict[str, Any], right: dict[str, Any]) -> bool:
        return any(
            _bsyp_has_name_overlap(nodes[a], nodes[b])
            for a in left["node_idxs"]
            for b in right["node_idxs"]
        )

    def _best_node_pair(left: dict[str, Any], right: dict[str, Any]) -> tuple[float, list[str]]:
        best_score = -1.0
        best_reasons: list[str] = []
        for a in left["node_idxs"]:
            for b in right["node_idxs"]:
                sc, rs = _component_pair_score(nodes[a], nodes[b])
                if sc > best_score:
                    best_score = sc
                    best_reasons = rs
        return max(best_score, 0.0), best_reasons

    accepted: list[tuple[list[int], dict[tuple[int, int], tuple[float, list[str]]]]] = []
    coalesced_edges: dict[int, list[tuple[int, int, float, list[str]]]] = {}
    for _bkey, bucket_uidxs in sorted(buckets.items()):
        if len(bucket_uidxs) < 2:
            continue
        # Coalesce renamed twin units inside the same BSYP bucket when they
        # share an explicit platform-qualified ID without conflicts or rivals.
        parent = {u: u for u in bucket_uidxs}

        def _uf_find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        raw_coalesce_pairs: list[tuple[int, int, list[str]]] = []
        for pos, u_idx in enumerate(bucket_uidxs):
            for v_idx in bucket_uidxs[pos + 1:]:
                u_unit, v_unit = units[u_idx], units[v_idx]
                if u_unit["id_conflict"] or v_unit["id_conflict"]:
                    continue
                shared_providers = u_unit["exact_ids"].keys() & v_unit["exact_ids"].keys()
                if not shared_providers:
                    continue
                if any(u_unit["exact_ids"][p] != v_unit["exact_ids"][p] for p in shared_providers):
                    continue
                explicit_shared = sorted(
                    p for p in shared_providers
                    if (
                        u_unit["exact_ids"][p] in u_unit["explicit_ids"].get(p, set())
                        or v_unit["exact_ids"][p] in v_unit["explicit_ids"].get(p, set())
                    )
                )
                if not explicit_shared:
                    continue
                if _raw_component_conflict_reason(u_unit["node_idxs"] + v_unit["node_idxs"], nodes, annotated):
                    continue
                ru, rv = _uf_find(u_idx), _uf_find(v_idx)
                if ru != rv:
                    parent[max(ru, rv)] = min(ru, rv)
                    raw_coalesce_pairs.append((u_idx, v_idx, explicit_shared))
        if raw_coalesce_pairs:
            groups: dict[int, list[int]] = {}
            for u_idx in bucket_uidxs:
                groups.setdefault(_uf_find(u_idx), []).append(u_idx)
            new_bucket: list[int] = []
            for root_u in sorted(groups):
                members = sorted(groups[root_u])
                if len(members) == 1:
                    new_bucket.append(members[0])
                    continue
                # Verify transitive union has no cross-member ID clashes or conflicts.
                seen_group_ids: dict[str, str] = {}
                group_clash = False
                for m_idx in members:
                    for p, val in units[m_idx]["exact_ids"].items():
                        if p in seen_group_ids and seen_group_ids[p] != val:
                            group_clash = True
                            break
                        seen_group_ids[p] = val
                    if group_clash:
                        break
                if (
                    group_clash
                    or _raw_component_conflict_reason(
                        [n for m_idx in members for n in units[m_idx]["node_idxs"]],
                        nodes,
                        annotated,
                    )
                    or _has_unit_external_id_competition(members)
                ):
                    new_bucket.extend(members)
                    continue
                base_u = units[members[0]]
                c_list = coalesced_edges.setdefault(members[0], [])
                for u_idx, v_idx, provs in raw_coalesce_pairs:
                    if _uf_find(u_idx) == root_u:
                        c_list.append((
                            units[u_idx]["node_idxs"][0],
                            units[v_idx]["node_idxs"][0],
                            1.0,
                            [f"bsyp_same_explicit_id:{','.join(provs)}"],
                        ))
                for m_idx in members[1:]:
                    other = units[m_idx]
                    base_u["node_idxs"].extend(other["node_idxs"])
                    base_u["indexes"].extend(other["indexes"])
                    base_u["sources"] |= other["sources"]
                    base_u["exact_ids"].update(other["exact_ids"])
                    for p, vals in other["explicit_ids"].items():
                        base_u["explicit_ids"].setdefault(p, set()).update(vals)
                    base_u["model_ids"] |= other["model_ids"]
                    base_u["raw_car_ids"] |= other["raw_car_ids"]
                    base_u["member_uidxs"] |= other["member_uidxs"]
                    base_u["vid"] = base_u["vid"] or other["vid"]
                new_bucket.append(members[0])
            bucket_uidxs = new_bucket
            if len(bucket_uidxs) < 2:
                for u_idx in bucket_uidxs:
                    if u_idx in coalesced_edges and (len(units[u_idx]["sources"]) >= 2 or len(units[u_idx]["indexes"]) >= 2):
                        accepted.append(([u_idx], {}))
                continue
        edge_info: dict[tuple[int, int], tuple[float, list[str]]] = {}
        neighbors: dict[int, list[tuple[int, float]]] = {}
        for pos, u_idx in enumerate(bucket_uidxs):
            for v_idx in bucket_uidxs[pos + 1:]:
                u_unit, v_unit = units[u_idx], units[v_idx]
                if not _units_complementary(u_unit, v_unit):
                    continue
                if _raw_component_conflict_reason(u_unit["node_idxs"] + v_unit["node_idxs"], nodes, annotated):
                    continue
                if _has_unit_external_id_competition([u_idx, v_idx]):
                    continue
                if not _unit_name_overlap(u_unit, v_unit):
                    continue
                sc, rs = _best_node_pair(u_unit, v_unit)
                if not (u_unit["sources"] & v_unit["sources"]):
                    has_better_rival = False
                    for s_idx, p_idx in ((u_idx, v_idx), (v_idx, u_idx)):
                        if len(units[s_idx]["sources"]) != 1:
                            continue
                        for r_idx in bucket_uidxs:
                            if r_idx == s_idx or r_idx == p_idx:
                                continue
                            if not (units[r_idx]["sources"] & units[p_idx]["sources"]):
                                continue
                            if units[r_idx]["sources"] & units[s_idx]["sources"]:
                                continue
                            if _raw_component_conflict_reason(units[s_idx]["node_idxs"] + units[r_idx]["node_idxs"], nodes, annotated):
                                continue
                            rival_sc, _ = _best_node_pair(units[s_idx], units[r_idx])
                            if rival_sc >= sc - 0.08 + 1e-12:
                                has_better_rival = True
                                break
                        if has_better_rival:
                            break
                    if has_better_rival:
                        continue
                edge_info[(u_idx, v_idx)] = (sc, rs)
                neighbors.setdefault(u_idx, []).append((v_idx, sc))
                neighbors.setdefault(v_idx, []).append((u_idx, sc))
        if not edge_info:
            for u_idx in bucket_uidxs:
                if u_idx in coalesced_edges and (len(units[u_idx]["sources"]) >= 2 or len(units[u_idx]["indexes"]) >= 2):
                    accepted.append(([u_idx], {}))
            continue

        if len(bucket_uidxs) == 2 and (bucket_uidxs[0], bucket_uidxs[1]) in edge_info:
            u_idx, v_idx = bucket_uidxs
            sc, rs = edge_info[(u_idx, v_idx)]
            accepted.append(([u_idx, v_idx], {(u_idx, v_idx): (sc, [*rs, "complementary_bsyp_unique"])}))
            continue

        mutual_adj: dict[int, set[int]] = {}
        for (u_idx, v_idx), (sc, _rs) in edge_info.items():
            u_rivals = [s2 for other, s2 in neighbors.get(u_idx, ()) if other != v_idx]
            v_rivals = [s2 for other, s2 in neighbors.get(v_idx, ()) if other != u_idx]
            u_ok = (not u_rivals) or (sc >= 0.50 and (sc - max(u_rivals)) >= 0.08 - 1e-12)
            v_ok = (not v_rivals) or (sc >= 0.50 and (sc - max(v_rivals)) >= 0.08 - 1e-12)
            if u_ok and v_ok:
                mutual_adj.setdefault(u_idx, set()).add(v_idx)
                mutual_adj.setdefault(v_idx, set()).add(u_idx)

        visited: set[int] = set()
        for start in sorted(mutual_adj):
            if start in visited:
                continue
            comp: list[int] = []
            stack = [start]
            visited.add(start)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                for nxt in mutual_adj.get(cur, ()):
                    if nxt not in visited:
                        visited.add(nxt)
                        stack.append(nxt)
            comp.sort()
            if len(comp) < 2:
                continue
            seen_ids: dict[str, str] = {}
            id_clash = False
            for u_idx in comp:
                for provider, id_val in units[u_idx]["exact_ids"].items():
                    if provider in seen_ids and seen_ids[provider] != id_val:
                        id_clash = True
                        break
                    seen_ids[provider] = id_val
                if id_clash:
                    break
            if id_clash:
                continue
            all_node_idxs = [n_idx for u_idx in comp for n_idx in units[u_idx]["node_idxs"]]
            if _raw_component_conflict_reason(all_node_idxs, nodes, annotated):
                continue
            if _has_unit_external_id_competition(comp):
                continue
            comp_edges: dict[tuple[int, int], tuple[float, list[str]]] = {}
            for p_idx, u_idx in enumerate(comp):
                for v_idx in comp[p_idx + 1:]:
                    pair = (min(u_idx, v_idx), max(u_idx, v_idx))
                    if pair in edge_info:
                        sc, rs = edge_info[pair]
                        comp_edges[pair] = (sc, [*rs, "complementary_bsyp_mutual"])
            accepted.append((comp, comp_edges))
        accepted_units = {u_idx for comp, _ in accepted for u_idx in comp}
        for u_idx in bucket_uidxs:
            if u_idx not in accepted_units and u_idx in coalesced_edges and (len(units[u_idx]["sources"]) >= 2 or len(units[u_idx]["indexes"]) >= 2):
                accepted.append(([u_idx], {}))

    assigned_rows: set[int] = set()
    component_source_counts: list[int] = []
    for comp, comp_edge_map in accepted:
        comp_node_idxs = [n_idx for u_idx in comp for n_idx in units[u_idx]["node_idxs"]]
        comp_nodes = [nodes[n_idx] for n_idx in comp_node_idxs]
        comp_edges = []
        node_pos = {n_idx: pos for pos, n_idx in enumerate(comp_node_idxs)}
        for p_idx, u_idx in enumerate(comp):
            for v_idx in comp[p_idx + 1:]:
                pair_info = comp_edge_map.get((min(u_idx, v_idx), max(u_idx, v_idx)))
                if pair_info is None:
                    continue
                comp_edges.append((
                    node_pos[units[u_idx]["node_idxs"][0]],
                    node_pos[units[v_idx]["node_idxs"][0]],
                    pair_info[0],
                    pair_info[1],
                ))
        for u_idx in comp:
            for n_a, n_b, sc, rs in coalesced_edges.get(u_idx, ()):
                if n_a in node_pos and n_b in node_pos:
                    comp_edges.append((node_pos[n_a], node_pos[n_b], sc, rs))
        fingerprint = [
            {
                "sources": sorted(
                    node["sources"],
                    key=lambda source: _SOURCE_ORDER.get(source, 99),
                ),
                "key": node["key"],
                "ids": _model_id_fields(node["row"]),
            }
            for node in sorted(
                comp_nodes,
                key=lambda item: (
                    tuple(_SOURCE_ORDER.get(source, 99) for source in sorted(item["sources"])),
                    item["key"],
                ),
            )
        ]
        digest = hashlib.sha256(
            json.dumps(
                fingerprint,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:24]
        component_id = f"{VISIBLE_COMPLEMENTARY_BSYP_SCHEMA}:{digest}"
        evidence = _component_evidence(
            component_id,
            comp_nodes,
            comp_edges,
            schema=VISIBLE_COMPLEMENTARY_BSYP_SCHEMA,
        )
        for u_idx in comp:
            for row_index in units[u_idx]["indexes"]:
                if row_index in assigned_rows:
                    raise ValueError("payload row assigned to multiple visible-f-v5 components")
                assigned_rows.add(row_index)
                annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
                annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence
        component_source_counts.append(
            len({s for u_idx in comp for s in units[u_idx]["sources"]})
        )

    stats = {
        "visibleFCompBsypComponents": len(accepted),
        "visibleFCompBsypRows": len(assigned_rows),
        "visibleFCompBsypTwoSourceComponents": sum(c == 2 for c in component_source_counts),
        "visibleFCompBsypThreeSourceComponents": sum(c == 3 for c in component_source_counts),
    }
    return annotated, {k: v for k, v in stats.items() if v}


def _year_trim_key(row: dict[str, Any]) -> tuple[str, bool] | None:
    """Read a leading NN款 only when the separate year field confirms it."""
    year = str(row.get("年款") or "").strip()
    if not YEAR_RE.fullmatch(year) or not canonical_brand_series(row):
        return None
    name = str(row.get("车型名称") or "").strip().casefold()
    series = str(row.get("车系") or "").strip().casefold()
    if series and name.startswith(series):
        suffix = name[len(series):]
        if suffix[:1].isspace() or re.match(r"^(?:19|20)?[0-9]{2}\s*款", suffix):
            name = suffix.lstrip()
    match = re.match(r"^((?:19|20)?[0-9]{2})\s*款", name)
    short = False
    if match:
        token = match.group(1)
        if token not in (year, year[-2:]):
            return None
        short = len(token) == 2
        name = name[match.end():].strip()
    if not name or re.search(r"\d\s*款", name):
        return None
    # Ignore spacing between range and grade, but preserve distinct numbers,
    # decimal points, '+', 改款 and every other trim qualifier.
    trim = re.sub(r"(?<!\d) | (?!\d)", "", " ".join(name.split()))
    return trim, short


def _strict_model_candidates(nodes, rows):
    """Try whole equivalent name groups first; preserve exact groups on conflict."""
    buckets = {}
    shortened = set()
    for index, node in enumerate(nodes):
        if node["row"].get(VISIBLE_COMPONENT_ID):
            continue
        labels = [_year_trim_key(rows[i]) for i in node["indexes"]]
        if None in labels or len({label[0] for label in labels}) != 1:
            continue
        key = (canonical_series_year_key(node["row"]), labels[0][0])
        buckets.setdefault(key, []).append(index)
        if any(label[1] for label in labels):
            shortened.add(key)
    for key, indexes in buckets.items():
        if key in shortened and len(indexes) > 1:
            yield indexes, "strict-year|" + json.dumps(key, ensure_ascii=False)
    # Rows already accepted by an expanded group are skipped by the normal
    # component-ID guard. A failed expansion never breaks an exact match.
    for index, node in enumerate(nodes):
        yield [index], node["key"]


def _annotate_strict_model_components(
    rows: list[dict[str, Any]],
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Link collapsed exact-name cross-source nodes skipped by Passes 4-5."""
    annotated = [dict(row) for row in rows]
    nodes = _frontend_nodes(annotated, key_function=_strict_frontend_visible_key)
    series_multi_nodes: dict[str, list[int]] = {}
    provider_owners: dict[tuple[str, str], set[int]] = {}
    for index, node in enumerate(nodes):
        row = node["row"]
        sy_key = canonical_series_year_key(row)
        for i in node["indexes"]:
            ids, _ = _unit_exact_provider_ids([annotated[i]])
            for identity in ids.items():
                provider_owners.setdefault(identity, set()).add(index)
        if sy_key and (str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip() or len(node["sources"]) > 1):
            series_multi_nodes.setdefault(sy_key, []).append(index)

    accepted = 0
    assigned_rows = 0
    two_source = 0
    three_source = 0
    for component, key in _strict_model_candidates(nodes, annotated):
        indexes = [i for n in component for i in nodes[n]["indexes"]]
        union_sources = set().union(*(nodes[n]["sources"] for n in component))
        if len(indexes) < 2 or len(union_sources) < 2:
            continue
        node_rows = [annotated[i] for i in indexes]
        if any(str(r.get(VISIBLE_COMPONENT_ID, "") or "").strip() for r in node_rows):
            continue
        _exact_ids, id_conflict = _unit_exact_provider_ids(node_rows)
        if id_conflict:
            continue
        bs_values = {canonical_brand_series(r) for r in node_rows}
        years = {model_year(r) for r in node_rows}
        prices = {_bsyp_price_key(r) for r in node_rows}
        if (
            len(bs_values) != 1
            or None in bs_values
            or len(years) != 1
            or None in years
            or len(prices) != 1
            or "" in prices
        ):
            continue
        if _raw_component_conflict_reason(component, nodes, annotated):
            continue
        row_sources = [set(atomic_source_names(r.get("数据来源"))) for r in node_rows]
        row_exact_ids = [_unit_exact_provider_ids([r])[0] for r in node_rows]
        if len(component) > 1:
            # Never let an abbreviated label claim an ID owned by a
            # different edition, even if that other node is single-source.
            if any(not any(source in sources and re.fullmatch(r"[1-9][0-9]*", ident)
                           for source, ident in ids.items())
                   for sources, ids in zip(row_sources, row_exact_ids)):
                continue
            if any(provider_owners[identity].difference(component) for identity in _exact_ids.items()):
                continue
        union_exact_keys = set(_exact_ids)
        if not all(
            row_sources[pos] < union_sources or set(row_exact_ids[pos]) < union_exact_keys
            for pos in range(len(node_rows))
        ):
            continue
        overlap_rejected = False
        for left in range(len(node_rows)):
            for right in range(left + 1, len(node_rows)):
                overlap = row_sources[left] & row_sources[right]
                if not overlap:
                    continue
                if len(row_sources[left]) == 1 and len(row_sources[right]) == 1:
                    shared_provider = next(iter(overlap))
                    left_id = row_exact_ids[left].get(shared_provider)
                    right_id = row_exact_ids[right].get(shared_provider)
                    if not (left_id and right_id and left_id == right_id):
                        overlap_rejected = True
                        break
            if overlap_rejected:
                break
        if overlap_rejected:
            continue
        sy_key = canonical_series_year_key(node_rows[0])
        node_model_ids = {mid for r in node_rows for mid in _model_ids(r)}
        node_raw_ids = {rid for r in node_rows for rid in _raw_car_id(r)}
        external_conflict = False
        for other_index in series_multi_nodes.get(sy_key, ()):
            if other_index in component:
                continue
            other_node = nodes[other_index]
            if not (union_sources & other_node["sources"]):
                continue
            other_rows = [annotated[i] for i in other_node["indexes"]]
            other_model_ids = {mid for r in other_rows for mid in _model_ids(r)}
            other_raw_ids = {rid for r in other_rows for rid in _raw_car_id(r)}
            if (node_model_ids & other_model_ids) or (node_raw_ids & other_raw_ids):
                external_conflict = True
                break
        if external_conflict:
            continue

        fingerprint = [
            {
                "sources": sorted(
                    row_sources[pos],
                    key=lambda source: _SOURCE_ORDER.get(source, 99),
                ),
                "key": key,
                "ids": _model_id_fields(row),
            }
            for pos, row in sorted(
                enumerate(node_rows),
                key=lambda item: (
                    tuple(_SOURCE_ORDER.get(source, 99) for source in sorted(row_sources[item[0]])),
                    str(item[1].get("车型名称", "") or ""),
                ),
            )
        ]
        digest = hashlib.sha256(
            json.dumps(
                fingerprint,
                ensure_ascii=False,
                sort_keys=True,
                separators=(",", ":"),
            ).encode("utf-8")
        ).hexdigest()[:24]
        component_id = f"{VISIBLE_STRICT_MODEL_SCHEMA}:{digest}"
        member_nodes = [
            {"row": row, "sources": row_sources[pos]}
            for pos, row in enumerate(node_rows)
        ]
        edges: list[tuple[int, int, float, list[str]]] = []
        for left in range(len(member_nodes)):
            for right in range(left + 1, len(member_nodes)):
                if member_nodes[left]["sources"] & member_nodes[right]["sources"]:
                    reasons = ["strict_model_subset_overlap"]
                    score = 1.0
                else:
                    score, pair_reasons = _component_pair_score(member_nodes[left], member_nodes[right])
                    reasons = [*pair_reasons, "strict_model_exact_bsyp"]
                if len(component) > 1:
                    reasons.append("confirmed_short_model_year")
                edges.append((left, right, score, reasons))
        evidence = _component_evidence(
            component_id,
            member_nodes,
            edges,
            schema=VISIBLE_STRICT_MODEL_SCHEMA,
        )
        for row_index in indexes:
            annotated[row_index][VISIBLE_COMPONENT_ID] = component_id
            annotated[row_index][VISIBLE_COMPONENT_EVIDENCE] = evidence
            assigned_rows += 1
        accepted += 1
        if len(union_sources) == 2:
            two_source += 1
        elif len(union_sources) >= 3:
            three_source += 1

    stats = {
        "visibleFStrictModelComponents": accepted,
        "visibleFStrictModelRows": assigned_rows,
        "visibleFStrictModelTwoSourceComponents": two_source,
        "visibleFStrictModelThreeSourceComponents": three_source,
    }
    return annotated, {k: v for k, v in stats.items() if v}


def annotate_safe_visible_components(
    rows: list[dict[str, Any]],
    absorption_scope: set[tuple[str, str, str, str]] | None = None,
    approved_components: list[dict[str, Any]] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    legacy, legacy_stats = _annotate_v1_components(rows)
    approved, approved_stats = _annotate_approved_components(
        legacy,
        _approved_components() if approved_components is None else approved_components,
    )
    absorbed, absorption_stats = _annotate_safe_absorptions(
        approved,
        absorption_scope=absorption_scope,
    )
    bsyped, bsyp_stats = _annotate_cross_source_bsyp_components(absorbed)
    comp_bsyped, comp_bsyp_stats = _annotate_complementary_bsyp_components(bsyped)
    annotated, strict_stats = _annotate_strict_model_components(comp_bsyped)
    stats = dict(legacy_stats)
    stats.update(approved_stats)
    stats.update(absorption_stats)
    stats.update(bsyp_stats)
    stats.update(comp_bsyp_stats)
    stats.update(strict_stats)
    if comp_bsyp_stats or strict_stats:
        final_components: dict[str, set[str]] = {}
        final_rows = 0
        for row in annotated:
            component_id = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
            if not component_id:
                continue
            final_rows += 1
            final_components.setdefault(component_id, set()).update(
                atomic_source_names(row.get("数据来源"))
            )
        stats["visibleFResolvedComponents"] = len(final_components)
        stats["visibleFResolvedRows"] = final_rows
        stats["visibleFTwoSourceComponents"] = sum(
            len(sources) == 2 for sources in final_components.values()
        )
        stats["visibleFThreeSourceComponents"] = sum(
            len(sources) == 3 for sources in final_components.values()
        )
    else:
        stats["visibleFResolvedComponents"] = (
            legacy_stats.get("visibleFResolvedComponents", 0)
            + approved_stats.get("visibleFApprovedComponents", 0)
            + absorption_stats.get("visibleFAbsorbedComponents", 0)
            + bsyp_stats.get("visibleFBsypComponents", 0)
        )
        stats["visibleFResolvedRows"] = (
            legacy_stats.get("visibleFResolvedRows", 0)
            + approved_stats.get("visibleFApprovedRows", 0)
            + absorption_stats.get("visibleFAbsorbedPayloadRows", 0)
            + bsyp_stats.get("visibleFBsypRows", 0)
        )
        stats["visibleFTwoSourceComponents"] = (
            legacy_stats.get("visibleFTwoSourceComponents", 0)
            + approved_stats.get("visibleFApprovedComponents", 0)
            + absorption_stats.get("visibleFAbsorbedTwoSourceComponents", 0)
            + bsyp_stats.get("visibleFBsypTwoSourceComponents", 0)
        )
        stats["visibleFThreeSourceComponents"] = (
            legacy_stats.get("visibleFThreeSourceComponents", 0)
            + absorption_stats.get("visibleFAbsorbedThreeSourceComponents", 0)
            + bsyp_stats.get("visibleFBsypThreeSourceComponents", 0)
        )
    return annotated, {key: value for key, value in stats.items() if value}


def _effective_sources(rows: list[dict[str, Any]]) -> list[set[str]]:
    component_sources: dict[str, set[str]] = {}
    for row in rows:
        component_id = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
        if component_id:
            component_sources.setdefault(component_id, set()).update(
                atomic_source_names(row.get("数据来源"))
            )
    effective = []
    for row in rows:
        component_id = str(row.get(VISIBLE_COMPONENT_ID, "") or "").strip()
        if component_id:
            effective.append(set(component_sources.get(component_id, set())))
        else:
            effective.append(set(atomic_source_names(row.get("数据来源"))))
    return effective


def _qualified_value_segments(value: Any) -> list[tuple[str, str]] | None:
    text = str(value or "")
    matches = list(_SOURCE_MARKER_PATTERN.finditer(text))
    if not matches:
        return None
    segments = []
    if matches[0].start() > 0:
        prefix = text[:matches[0].start()].rstrip("|")
        if prefix:
            segments.append(("", prefix))
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        content = text[match.end():end]
        if content.endswith("|"):
            content = content[:-1]
        segments.append((match.group(1), content))
    return segments


def source_provenance_contradictions(
    rows: list[dict[str, Any]],
) -> list[tuple[int, str, str]]:
    contradictions = []
    for index, (row, effective_sources) in enumerate(zip(rows, _effective_sources(rows))):
        for field, value in row.items():
            if field in {"数据来源", VISIBLE_COMPONENT_ID, VISIBLE_COMPONENT_EVIDENCE}:
                continue
            segments = _qualified_value_segments(value)
            if segments is None:
                continue
            for source, _content in segments:
                if source and source not in effective_sources:
                    contradictions.append((index, str(field), source))
    return contradictions


def reconcile_source_provenance(
    rows: list[dict[str, Any]],
    *,
    cleanup_retired: bool,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    reconciled = [dict(row) for row in rows]
    effective_by_row = _effective_sources(reconciled)
    contradiction_fields = set()
    removed_segments = 0
    removed_fields = 0
    for index, (row, effective_sources) in enumerate(zip(reconciled, effective_by_row)):
        for field in list(row):
            if field in {"数据来源", VISIBLE_COMPONENT_ID, VISIBLE_COMPONENT_EVIDENCE}:
                continue
            segments = _qualified_value_segments(row[field])
            if segments is None:
                continue
            retired = [
                (source, content)
                for source, content in segments
                if source and source not in effective_sources
            ]
            if not retired:
                continue
            contradiction_fields.add((index, str(field)))
            if not cleanup_retired:
                continue
            kept = [
                (source, content)
                for source, content in segments
                if not source or source in effective_sources
            ]
            removed_segments += len(retired)
            if not kept:
                row.pop(field, None)
                removed_fields += 1
                continue
            row[field] = "|".join(
                f"{source}:{content}" if source else content
                for source, content in kept
            )
    stats = {
        "fieldSourceContradictions": len(contradiction_fields),
        "retiredFieldSegmentsRemoved": removed_segments,
        "retiredFieldsRemoved": removed_fields,
    }
    return reconciled, stats


_CAPABILITY_VALUE_DOMAIN_PATH = (
    Path(__file__).resolve().parents[1] / "config" / "capability_value_domain.json"
)
_CAPABILITY_VALUE_DOMAIN: dict[str, Any] | None = None


def _capability_value_domain() -> dict[str, Any]:
    """能力列取值域规则表（config/capability_value_domain.json，集中定义，不散在 if 分支）。"""
    global _CAPABILITY_VALUE_DOMAIN
    if _CAPABILITY_VALUE_DOMAIN is None:
        with open(_CAPABILITY_VALUE_DOMAIN_PATH, encoding="utf-8") as handle:
            raw = json.load(handle)
        section = raw.get("capabilityValueDomain") if isinstance(raw, dict) else None
        if not isinstance(section, dict):
            raise RuntimeError(
                "capability value domain config missing: %s" % _CAPABILITY_VALUE_DOMAIN_PATH
            )
        _CAPABILITY_VALUE_DOMAIN = {
            "columns": tuple(str(item) for item in (section.get("columns") or ())),
            "statusPrefixes": tuple(str(item) for item in (section.get("statusPrefixes") or ())),
            "allowedStatusValues": frozenset(
                str(item) for item in (section.get("allowedStatusValues") or ())
            ),
            "foreignPatterns": tuple(
                re.compile(str(item)) for item in (section.get("foreignPatterns") or ())
            ),
        }
    return _CAPABILITY_VALUE_DOMAIN


def _capability_status_prefixed(value: str, domain: dict[str, Any]) -> bool:
    """源状态符号开头的写法一律合法，必须逐字保留（先短路，别用正则负向查断）。"""
    text = value.strip()
    return bool(text) and text[0] in domain["statusPrefixes"]


def _capability_foreign_segment(value: Any, domain: dict[str, Any]) -> bool:
    text = str(value if value is not None else "").strip()
    if not text:
        return False
    if _capability_status_prefixed(text, domain):
        return False
    if text in domain["allowedStatusValues"]:
        return False
    return any(pattern.search(text) for pattern in domain["foreignPatterns"])


def _strip_capability_foreign_segments(value: Any, domain: dict[str, Any]) -> tuple[str, int]:
    text = str(value if value is not None else "")
    if not text.strip() or _capability_status_prefixed(text, domain):
        return text, 0
    segments = _qualified_value_segments(text)
    if segments is None:
        return ("", 1) if _capability_foreign_segment(text, domain) else (text, 0)
    kept: list[tuple[str, str]] = []
    removed = 0
    for source, content in segments:
        if _capability_foreign_segment(content, domain):
            removed += 1
        else:
            kept.append((source, content))
    if not removed:
        return text, 0
    if not kept:
        return "", removed
    return "|".join(f"{source}:{content}" if source else content for source, content in kept), removed


def capability_value_guard(rows: Any) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """能力列取值域守卫：清掉落在能力列里的外域值，行数守恒。

    - 列的含义由列名钉死，值必须落在该列取值域内；
      发动机规格/能源类型/裸价格文本不属于能力列取值域。
    - 源状态写法（`○ 暂无价格` / `● 暂无价格` …）先短路、逐字保留——这是"选装"的源证明。
    - 段级处理：`汽车之家:<非法>|懂车帝:标配` 只剔非法段，合法段连同源前缀留下
      （源前缀反过来指出是哪一个源写错了列）。
    - 剔除后无合法值 ⇒ 保留空串，不删行、不动其它列。
    """
    if not isinstance(rows, list):
        raise ValueError("capability_value_guard input must be a list of rows")
    domain = _capability_value_domain()
    guarded: list[dict[str, Any]] = []
    removed_by_column: dict[str, int] = {}
    affected_rows = 0
    for row in rows:
        if not isinstance(row, dict):
            guarded.append(row)
            continue
        cleaned_row = row
        for column in domain["columns"]:
            if column not in row:
                continue
            cleaned, removed = _strip_capability_foreign_segments(row.get(column), domain)
            if not removed:
                continue
            if cleaned_row is row:
                cleaned_row = dict(row)
            cleaned_row[column] = cleaned
            removed_by_column[column] = removed_by_column.get(column, 0) + removed
            affected_rows += 1
        guarded.append(cleaned_row)
    return guarded, {
        "capabilityValueRemovedSegments": removed_by_column,
        "capabilityValueAffectedRows": affected_rows,
    }


def capability_value_residual(rows: Any) -> dict[str, int]:
    """只读探测：能力列里还剩下多少外域段（进审计 JSON 的观测口径，不参与成败判定）。"""
    domain = _capability_value_domain()
    residual: dict[str, int] = {}
    for row in rows or ():
        if not isinstance(row, dict):
            continue
        for column in domain["columns"]:
            _cleaned, removed = _strip_capability_foreign_segments(row.get(column), domain)
            if removed:
                residual[column] = residual.get(column, 0) + removed
    return residual


def visible_card_stats(rows: list[dict[str, Any]]) -> dict[str, int | float]:
    groups: dict[str, set[str]] = {}
    for row in rows:
        groups.setdefault(frontend_visible_key(row), set()).update(
            atomic_source_names(row.get("数据来源"))
        )
    visible_single = sum(len(sources) == 1 for sources in groups.values())
    visible_multi = sum(len(sources) >= 2 for sources in groups.values())
    visible_rows = visible_single + visible_multi
    return {
        "payload_rows": len(rows),
        "visible_rows": visible_rows,
        "visible_single": visible_single,
        "visible_multi": visible_multi,
        "visible_rate": round((visible_multi / visible_rows * 100) if visible_rows else 0.0, 12),
    }


def _viewport_single_fingerprints(rows: list[dict[str, Any]]) -> set[str]:
    """Fingerprints of single-source rows inside the Pages default filter view.

    Uses the front-end default semantics (defaultMin/defaultMax/defaultEnabled)
    from config/filter_conditions.json, matching what a user sees on open.
    """
    try:
        from merge_data import check_numeric_condition as _cnc, check_feature as _cf, parse_numbers as _pn
    except ModuleNotFoundError:
        try:
            from scripts.merge_data import check_numeric_condition as _cnc, check_feature as _cf, parse_numbers as _pn
        except ModuleNotFoundError:
            return set()
    cfg_path = os.path.join(DIR, "config", "filter_conditions.json")
    try:
        with open(cfg_path, encoding="utf-8") as handle:
            cfg = json.load(handle)
    except (OSError, ValueError, TypeError, json.JSONDecodeError):
        return set()
    fps: set[str] = set()
    for r in rows:
        if not isinstance(r, dict):
            continue
        ok = True
        for c in cfg.get("conditions", []) if isinstance(cfg, dict) else []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "range":
                f = c.get("field")
                mn = c.get("defaultMin")
                mx = c.get("defaultMax")
                try:
                    mn_f = float(mn) if mn not in (None, "", "-") else None
                    mx_f = float(mx) if mx not in (None, "", "-") else None
                except (TypeError, ValueError):
                    return set()  # corrupt config: degrade to an empty viewport
                allow_missing = bool(c.get("allowMissing", False))
                has_num = any(_pn(r.get(cand, "-")) for cand in str(f or "").split("|"))
                if not has_num:
                    if not allow_missing:
                        ok = False
                        break
                    continue
                if mn_f is not None:
                    if not _cnc(r, f, mn_f, ">="):
                        ok = False
                        break
                if mx_f is not None:
                    if not _cnc(r, f, mx_f, "<="):
                        ok = False
                        break
            else:
                if not c.get("defaultEnabled", False):
                    continue
                if not _cf(r, c.get("fields", []), c.get("keywords", []), c.get("requireKeyword", False)):
                    ok = False
                    break
        if not ok:
            continue
        src = str(r.get("数据来源") or "")
        if "+" in src:
            continue
        brand = _norm_brand_series(r.get("品牌") or "")
        series = _norm_series_name(r.get("车系") or "")
        year = str(r.get("年款") or "").strip()
        if brand and series:
            fps.add(f"{brand}|{series}|{year}")
    return fps


def _norm_brand_series(value: Any) -> str:
    try:
        from merge_data import normalize_brand_text as _nbt
    except ModuleNotFoundError:
        try:
            from scripts.merge_data import normalize_brand_text as _nbt
        except ModuleNotFoundError:
            return str(value or "").strip().lower()
    try:
        return _nbt(value)
    except Exception:
        return str(value or "").strip().lower()


def _norm_series_name(value: Any) -> str:
    """Series normalization matching series_year_key semantics."""
    try:
        from merge_data import normalize_series_match_text as _nsmt
    except ModuleNotFoundError:
        try:
            from scripts.merge_data import normalize_series_match_text as _nsmt
        except ModuleNotFoundError:
            return str(value or "").strip().lower()
    try:
        return _nsmt(value)
    except Exception:
        return str(value or "").strip().lower()


def discover_single_source_candidates(
    rows: list[dict[str, Any]],
    *,
    limit: int = 80,
) -> dict[str, Any]:
    """Find bounded cross-source candidates from the full universe of single-source series.

    Candidates are ordered viewport-first (single rows inside the Pages
    default filter view), then hot-brand-first, then by match score/margin.
    """
    if limit < 1:
        raise ValueError("candidate limit must be positive")
    brand_row_counts: Counter[str] = Counter(
        str(row.get("品牌") or "").strip()
        for row in rows
        if isinstance(row, dict) and str(row.get("品牌") or "").strip()
    )
    viewport_fps = _viewport_single_fingerprints(rows)
    baseline, _stats = annotate_safe_visible_components(rows)
    nodes = _frontend_nodes(baseline, key_function=_strict_frontend_visible_key)
    single_indexes = {
        index
        for index, node in enumerate(nodes)
        if len(node["sources"]) == 1 and len(node["indexes"]) == 1
    }
    target_series = {
        key
        for index in single_indexes
        if (key := canonical_brand_series(nodes[index]["row"])) is not None
    }
    universe_indexes = {
        index
        for index, node in enumerate(nodes)
        if canonical_brand_series(node["row"]) in target_series
    }
    universe_by_series_year: dict[tuple[str, str, int], list[int]] = {}
    for index in universe_indexes:
        series_key = canonical_brand_series(nodes[index]["row"])
        year = model_year(nodes[index]["row"])
        if series_key is not None and year is not None:
            universe_by_series_year.setdefault((*series_key, year), []).append(index)

    counts = Counter()
    candidates_by_id: dict[str, dict[str, Any]] = {}
    for single_index in sorted(single_indexes):
        single = nodes[single_index]
        series_key = canonical_brand_series(single["row"])
        year = model_year(single["row"])
        if series_key is None or year is None:
            counts["missing_series_or_year"] += 1
            continue
        alternatives = []
        for other_index in universe_by_series_year.get((*series_key, year), []):
            if other_index == single_index:
                continue
            other = nodes[other_index]
            single_sources = set(single["sources"])
            other_sources = set(other["sources"])
            if single_sources & other_sources and not single_sources < other_sources:
                continue
            conflict = visible_component_conflict_reason(single["row"], other["row"])
            if conflict:
                counts["hard_conflict"] += 1
                continue
            score, reasons = _component_pair_score(single, other)
            alternatives.append((score, other_index, reasons))
        if not alternatives:
            counts["no_cross_source_candidate"] += 1
            continue
        alternatives.sort(key=lambda item: (-item[0], item[1]))
        best_score, best_index, best_reasons = alternatives[0]
        next_score = alternatives[1][0] if len(alternatives) > 1 else 0.0
        margin = best_score - next_score
        if best_score < 0.20:
            counts["insufficient_similarity"] += 1
            continue
        if len(alternatives) > 1 and margin < 0.08:
            counts["ambiguous_candidates"] += 1
            continue
        best = nodes[best_index]
        members = sorted(
            [_manifest_member(single), _manifest_member(best)],
            key=lambda item: (tuple(item["sources"]), item["brand"], item["series"], item["model"], item["year"]),
        )
        fingerprint = json.dumps(
            members,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
        candidate_id = hashlib.sha256(fingerprint.encode("utf-8")).hexdigest()[:24]
        is_new_candidate = candidate_id not in candidates_by_id
        single_member = _manifest_member(single)
        viewport_flag = 0
        if viewport_fps:
            fp = "|".join(
                [
                    _norm_brand_series(single_member.get("brand") or ""),
                    _norm_series_name(single_member.get("series") or ""),
                    str(single_member.get("year") or "").strip(),
                ]
            )
            if fp in viewport_fps:
                viewport_flag = 1
        previous = candidates_by_id.get(candidate_id, {}).get("viewport", 0)
        viewport_flag = viewport_flag or previous
        candidates_by_id[candidate_id] = {
            "candidate_id": candidate_id,
            "effect": (
                "new_multi_card"
                if len(single["sources"]) == 1 and len(best["sources"]) == 1
                else "absorb_single_into_multi"
            ),
            "brand": members[0]["brand"],
            "canonical_series": series_key[1],
            "year": year,
            "score": round(best_score, 4),
            "margin": round(margin, 4),
            "alternative_count": len(alternatives),
            "reasons": best_reasons,
            "members": members,
            "viewport": viewport_flag,
        }
        if is_new_candidate:
            counts["unique_candidate"] += 1

    ordered = sorted(
        candidates_by_id.values(),
        key=lambda item: (
            item["effect"] != "new_multi_card",
            -int(item.get("viewport") or 0),
            -brand_row_counts.get(str(item.get("brand") or "").strip(), 0),
            -item["score"],
            -item["margin"],
            item["candidate_id"],
        ),
    )
    disjoint = []
    used_members: set[str] = set()
    for candidate in ordered:
        fingerprints = {
            json.dumps(member, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            for member in candidate["members"]
        }
        if fingerprints & used_members:
            counts["overlapping_candidate"] += 1
            continue
        used_members.update(fingerprints)
        disjoint.append(candidate)
    return {
        "method": "single-series-to-full-universe-v1",
        "single_visible_rows": len(single_indexes),
        "target_brand_series": len(target_series),
        "full_universe_rows": len(universe_indexes),
        "baseline": visible_card_stats(baseline),
        "classification": dict(counts),
        "raw_candidate_count": len(ordered),
        "candidate_count": len(disjoint),
        "candidates": disjoint[:limit],
        "truncated": len(disjoint) > limit,
    }


from dealer_price_overlay import overlay_dealer_prices


def prepare_rows_with_stats(
    rows: Any,
    min_year: int,
    *,
    absorption_scope: set[tuple[str, str, str, str]] | None = None,
    refresh_dealer_prices: bool = False,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    if not isinstance(rows, list):
        raise ValueError("Pages payload input must be a JSON array")
    # refresh_dealer_prices=True：以 dealer 索引为准刷新已有单值报价。
    # 只在「本轮确实刷新过报价」时打开（工作流用环境变量告知），
    # 否则每次发布都用同一份旧索引覆盖，没有意义还制造 diff噪音。
    rows = overlay_dealer_prices(rows, refresh_existing=refresh_dealer_prices)
    prepared = []
    stats = {
        "droppedMissingOfficialPrice": 0,
        "droppedMissingListingTime": 0,
        "droppedFutureListingTime": 0,
        "droppedInvalidYear": 0,
        "vehicleLevelRemovedSegments": 0,
        "droppedIdentityMissing": 0,
        "droppedAutohomeIdentity": 0,
        "droppedOutOfBoundary": 0,
        "droppedBelowMinYear": 0,
        "droppedAccelerationOver10s": 0,
        "droppedYicheSeries": 0,
        "droppedYicheNotApproved": 0,
    }
    by_source = {}

    def drop(key, row):
        """每一条丢弃路径都要有名字与按源的分账——以前这些 continue 是静默的，
        现网 filtered 面整源消失（易车 5069 行）而日志里一个非零计数都没有。"""
        stats[key] = stats.get(key, 0) + 1
        label = str(row.get("数据来源") or "")
        src = "易车" if "易车" in label else ("汽车之家" if "汽车之家" in label else
              ("懂车帝" if "懂车帝" in label else "其它"))
        by_source.setdefault(key, {}).setdefault(src, 0)
        by_source[key][src] += 1
    for row in rows:
        if not isinstance(row, dict):
            continue
        row = normalize_publish_row_headers(row)
        brand = str(row.get("品牌") or "").strip()
        model = str(row.get("车型名称") or "").strip()
        if brand in {"", "-"} or model in {"", "-"} or not yiche_publish_identity_valid(row):
            drop("droppedIdentityMissing", row)
            continue
        if is_autohome_row(row) and not autohome_publish_identity_valid(row):
            drop("droppedAutohomeIdentity", row)
            continue
        if not normalize_publish_official_price(row):
            stats["droppedMissingOfficialPrice"] += 1
            continue
        listing_time = str(row.get("上市时间") or "").strip()
        if not listing_time or listing_time in {"-", "--", "None", "null"}:
            stats["droppedMissingListingTime"] += 1
            continue
        if not has_valid_listing_time(row):
            stats["droppedFutureListingTime"] += 1
            continue
        if not publish_boundary_valid(row):
            drop("droppedOutOfBoundary", row)
            continue
        year_text = str(row.get("年款") or "").strip()
        if not YEAR_RE.fullmatch(year_text):
            stats["droppedInvalidYear"] += 1
            continue
        year = int(year_text)
        if year is None or year < min_year:
            drop("droppedBelowMinYear", row)
            continue
        if excluded_by_acceleration_limit(row):
            drop("droppedAccelerationOver10s", row)
            continue
        if "易车" in str(row.get("数据来源", "") or ""):
            series = str(row.get("车系") or "").strip()
            status = str(row.get("易车上市状态") or "").strip()
            if not re.search(r"[\u4e00-\u9fff]", series) and not yiche_latin_identity_verified(row):
                drop("droppedYicheSeries", row)
                continue
            # 门禁保持严格：`易车上市状态` 现在随 `PAGES_IDENTITY_COLUMNS` 一起活过
            # `narrow_pages_rows`（这才是正修）。**不把"读不到"当合格**——那样这道保护
            # 在生产路径上永远不会触发，等于悄悄关掉；读不到时按不合格丢弃，但计数会点名。
            if status != "approved":
                drop("droppedYicheNotApproved", row)
                continue
        prepared_row = dict(row)
        normalize_publish_official_price(prepared_row)
        prepared_row["品牌"] = brand
        prepared_row["车型名称"] = model
        level, removed = clean_vehicle_level(prepared_row.get("级别"))
        if removed:
            prepared_row["级别"] = level
            stats["vehicleLevelRemovedSegments"] += len(removed)
        prepared.append(prepared_row)
    # 先裁掉空/占位符列再标注跨源归并ID，保证 prepare 与 audit_pages_payload 对齐
    prepared = [{key: value for key, value in r.items() if keep_value(value)} for r in prepared]
    prepared, component_stats = annotate_safe_visible_components(
        prepared,
        absorption_scope=absorption_scope,
    )
    stats.update(component_stats)
    prepared, provenance_stats = reconcile_source_provenance(
        prepared,
        cleanup_retired=True,
    )
    stats.update({key: value for key, value in provenance_stats.items() if value})
    # 能力列取值域守卫：发布面行级出口的最后一道，清掉越域值（行数守恒，不删行不删列）
    prepared, capability_stats = capability_value_guard(prepared)
    stats.update(capability_stats)
    # 只报数，不进返回码：每条丢弃路径按源的分账（缺它时上一轮整源消失也没人看得见）
    stats["dropBySource"] = by_source
    return prepared, stats


def prepare_rows(
    rows: Any,
    min_year: int,
    *,
    absorption_scope: set[tuple[str, str, str, str]] | None = None,
    refresh_dealer_prices: bool = False,
) -> list[dict[str, Any]]:
    prepared, _stats = prepare_rows_with_stats(
        rows,
        min_year,
        absorption_scope=absorption_scope,
        refresh_dealer_prices=refresh_dealer_prices,
    )
    return prepared


def write_atomic(path: Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(rows, handle, ensure_ascii=False, separators=(",", ":"))
        os.replace(temporary, path)
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        raise


def source_presence_problems(input_rows: Any, published_rows: Any) -> tuple[list, list]:
    """发布面是否把某个源整面丢掉、或把某个身份列裁成空列。

    返回 `(缺源清单, 被裁空的身份列清单)`，两者都空才算通过。口径全部取自被测代码自己：
    源名用 `atomic_source_names(数据来源)`（与窄化/门禁同一把尺），身份列用
    `merge_data.PAGES_IDENTITY_COLUMNS`（就是"活过窄化"的那几列，别在这里另写一份清单）。
    读不到权威清单（模块改名、循环导入）⇒ **不判通过**，直接返回一条问题让发布停下。
    """
    ins = [r for r in (input_rows or []) if isinstance(r, dict)]
    outs = [r for r in (published_rows or []) if isinstance(r, dict)]
    if not ins:
        return [], []
    try:
        import merge_data as _md  # 同目录；权威定义在它那里
        ident_cols = tuple(getattr(_md, "PAGES_IDENTITY_COLUMNS") or ())
    except Exception as exc:  # 读不到权威清单也不能当"没问题"
        return [(f"身份列清单读不到（{type(exc).__name__}）", len(ins), 0)], []
    if not ident_cols:
        return [("身份列清单为空 ⇒ 无法做在位核对", len(ins), 0)], []

    def by_source(rows):
        c = Counter()
        for r in rows:
            for s in atomic_source_names(r.get("数据来源")):
                c[s] += 1
        return c

    src_in, src_out = by_source(ins), by_source(outs)
    missing = [(s, n, src_out.get(s, 0)) for s, n in sorted(src_in.items()) if src_out.get(s, 0) == 0]
    blank = []
    for col in ident_cols:
        n_in = sum(1 for r in ins if str(r.get(col) or "").strip())
        n_out = sum(1 for r in outs if str(r.get(col) or "").strip())
        if n_in and not n_out:
            blank.append((col, n_in))
    return missing, blank


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--min-year", type=int, default=2022)
    parser.add_argument(
        "--refresh-dealer-prices",
        action="store_true",
        help="以 data/dealer_prices.json 为准刷新已有单值报价"
             "（报价源本轮刷新过时使用；区间/多值形态不会被覆盖）",
    )
    args = parser.parse_args()

    before_bytes = args.input.stat().st_size
    with args.input.open(encoding="utf-8") as handle:
        rows = json.load(handle)
    prepared, stats = prepare_rows_with_stats(
        rows,
        args.min_year,
        refresh_dealer_prices=args.refresh_dealer_prices,
    )
    # 发布前的"逐源在位"闸：一个源整面从发布面消失，过去是**没有任何计数**的
    # （10-18 现网实测：`latest` 有易车 5123 行，`filtered` 0 行，链照样绿、照样发布）。
    # 根因是窄化把身份列裁掉 ⇒ 下游身份闸永远读到空 ⇒ 整源被删。所以这里同时查两件事：
    #   1) 输入面里出现过的每个源，在发布面里必须还有行；
    #   2) 身份列（`PAGES_IDENTITY_COLUMNS`）在输入面有非空值时，发布面不能整列为空。
    # 两条都是**红就拒绝发布**，不是打印警告：宁可这一轮不发，也不能把"少了一个源"发上线。
    missing_source, blank_ident = source_presence_problems(rows, prepared)
    if missing_source or blank_ident:
        for src, n_in, n_out in missing_source:
            print(f"❌ 源整面丢失：{src} 输入 {n_in} 行 → 发布面 {n_out} 行", file=sys.stderr)
        for col, n_in in blank_ident:
            print(f"❌ 身份列被裁空：{col} 输入面有非空值 {n_in} 行，发布面整列为空", file=sys.stderr)
        print("❌ 拒绝写出发布面（上面任一条都是整源丢失，不是数据变少）", file=sys.stderr)
        return 3
    write_atomic(args.output, prepared)
    print(
        json.dumps(
            {
                "inputRows": len(rows),
                "outputRows": len(prepared),
                "inputBytes": before_bytes,
                "outputBytes": args.output.stat().st_size,
                "minYear": args.min_year,
                # 评审 S1：以前这里手写四个键，新增的丢弃计数器（含按源分账）永远进不了流水线日志
                # ⇒ 第 4 条声称只在测试里成立。改为**凡 dropped* 一律打印**，不再手写清单。
                **{k: v for k, v in stats.items() if k.startswith("dropped")},
                "dropBySource": stats.get("dropBySource") or {},
                **{
                    key: value
                    for key, value in stats.items()
                    if key.startswith("visibleF")
                    or key.startswith("fieldSource")
                    or key.startswith("retiredField")
                    or key.startswith("capability")
                    or key.startswith("vehicleLevel")
                },
            },
            ensure_ascii=False,
            sort_keys=True,
        )
    )
    return 0


def _legacy_visible_component_conflict_reason(left: dict[str, Any], right: dict[str, Any]) -> str:
    reason = model_variant_conflict_reason(left, right)
    if reason:
        return reason
    for label, left_values, right_values in (
        ("tier_mismatch", _extra_tier_signature(left), _extra_tier_signature(right)),
        ("drive_mismatch", _generic_drive_signature(left), _generic_drive_signature(right)),
        ("lidar_mismatch", _lidar_presence(left), _lidar_presence(right)),
        ("energy_mismatch", _energy_signature(left), _energy_signature(right)),
        ("powertrain_mismatch", _powertrain_signature(left), _powertrain_signature(right)),
    ):
        if left_values and right_values and left_values.isdisjoint(right_values):
            return label
    left_body = _body_signature(left)
    right_body = _body_signature(right)
    for dimension in ("structure", "shape"):
        if (
            left_body[dimension]
            and right_body[dimension]
            and left_body[dimension].isdisjoint(right_body[dimension])
        ):
            return "body_mismatch"
    left_level = normalize_match_text(left.get("级别"))
    right_level = normalize_match_text(right.get("级别"))
    if left_level and right_level and left_level != right_level:
        return "level_mismatch"
    left_evidence = _named_variant_evidence(left)
    right_evidence = _named_variant_evidence(right)
    for field in ("battery", "range", "range_class"):
        if (
            left_evidence[field]
            and right_evidence[field]
            and left_evidence[field].isdisjoint(right_evidence[field])
        ):
            return f"{field}_mismatch"
    left_signature = model_variant_signature(left)
    right_signature = model_variant_signature(right)
    for field in ("seat", "lidar", "drive"):
        if (
            left_signature[field]
            and right_signature[field]
            and left_signature[field].isdisjoint(right_signature[field])
        ):
            return f"{field}_mismatch"
    return ""


if __name__ == "__main__":
    raise SystemExit(main())
