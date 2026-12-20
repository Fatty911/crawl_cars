#!/usr/bin/env python3
"""Shared publish identity rules for release and Pages safety checks."""

from __future__ import annotations

import re
from datetime import date
from typing import Any


YEAR_RE = re.compile(r"(?:19|20)\d{2}")
CAR_ID_FIELDS = ("车款ID", "易车车型ID", "车型ID", "spec_id", "specId")
INVALID_PRICE_VALUES = {"", "-", "--", "None", "null", "暂无", "暂无报价"}
MAX_PUBLISH_ACCELERATION_SECONDS = 10.0
ACCELERATION_0_100_COLUMNS = (
    "百公里加速(s)",
    "官方百公里加速时间(s)",
    "官方百公里加速(s)",
    "官方0-100km/h加速(s)",
    "官方0-100km_h加速_s_",
    "0-100km/h加速(s)",
    "0-100km/h加速时间(s)",
    "0-100km_h加速时间_s_",
    "百公里加速时间",
    "实测0-100km/h加速(s)",
    "实测0-100km_h加速(s)",
)
_ACCEL_0_100_LABEL_RE = re.compile(r"0\s*[-~～—–]\s*100\s*(?:km/h)?", re.IGNORECASE)
_ACCEL_SOURCE_PREFIX_RE = re.compile(r"^\s*(?:汽车之家|懂车帝|易车)\s*[:：]\s*")
_ACCEL_UNKNOWN_TOKENS = {
    "", "-", "--", "—", "－", "待查", "暂无", "未知", "未公布", "未提供", "none", "null", "nan", "n/a"
}


def extract_acceleration_seconds(row: dict[str, Any]) -> list[float]:
    """Extract explicit positive 0-100 km/h acceleration readings (in seconds)."""
    if not isinstance(row, dict):
        return []
    readings: list[float] = []
    for col in ACCELERATION_0_100_COLUMNS:
        raw = row.get(col)
        if raw is None or isinstance(raw, bool):
            continue
        text = str(raw).strip()
        if not text or text.lower() in _ACCEL_UNKNOWN_TOKENS:
            continue
        for part in re.split(r"[|/／;；,，]+", text):
            cleaned = _ACCEL_SOURCE_PREFIX_RE.sub("", part).strip()
            if not cleaned or cleaned.lower() in _ACCEL_UNKNOWN_TOKENS:
                continue
            cleaned = _ACCEL_0_100_LABEL_RE.sub(" ", cleaned)
            cleaned = cleaned.replace("−", "-").replace("－", "-")
            cleaned = re.sub(r"(?<=\d)\s*[-~～—–]\s*(?=\d)", " ", cleaned)
            for num in re.findall(r"[-+]?\d+(?:\.\d+)?", cleaned):
                val = float(num)
                if val > 0:
                    readings.append(val)
    return readings


def excluded_by_acceleration_limit(
    row: dict[str, Any],
    max_seconds: float = MAX_PUBLISH_ACCELERATION_SECONDS,
) -> bool:
    """Drop rows whose explicit 0-100 km/h acceleration readings are all > max_seconds."""
    readings = extract_acceleration_seconds(row)
    return bool(readings) and all(val > max_seconds for val in readings)


def value(row: dict[str, Any], field: str) -> str:
    text = str(row.get(field, "") or "").strip()
    return "" if text in {"", "-", "None", "null"} else text


def valid_official_price(value_text: Any) -> str:
    text = str(value_text or "").strip()
    if text in INVALID_PRICE_VALUES:
        return ""
    if "暂无" in text or "报价" in text and not re.search(r"\d", text):
        return ""
    return text if re.search(r"\d", text) else ""


def normalize_official_price(row: dict[str, Any]) -> str:
    current = valid_official_price(row.get("官方指导价"))
    if current:
        return current
    if is_autohome_row(row):
        return valid_official_price(row.get("厂商指导价_元_"))
    if is_yiche_row(row):
        return valid_official_price(row.get("价格"))
    return ""


def normalize_publish_official_price(row: dict[str, Any]) -> bool:
    price = normalize_official_price(row)
    if not price:
        return False
    row["官方指导价"] = price
    return True


def has_valid_listing_time(row: dict[str, Any], today: date | None = None) -> bool:
    text = value(row, "上市时间")
    if not text:
        return False
    current = today or date.today()
    for year, month, day in re.findall(r"((?:19|20)\d{2})[年./-]([01]?\d)(?:[月./-]([0-3]?\d))?", text):
        y = int(year)
        m = int(month)
        d = int(day) if day else 1
        if not 1 <= m <= 12 or not 1 <= d <= 31:
            continue
        if date(y, m, min(d, 28)) <= current:
            return True
    return False


def has_chinese(text: str) -> bool:
    return bool(re.search(r"[\u4e00-\u9fff]", text))


def is_slug_series(text: str) -> bool:
    return bool(re.fullmatch(r"[a-z][a-z0-9-]*-\d+", text))


def autohome_series_valid(series: str) -> bool:
    return bool(series and series != "-" and not is_slug_series(series))


def is_autohome_row(row: dict[str, Any]) -> bool:
    return "汽车之家" in str(row.get("数据来源", "") or "")


def is_yiche_row(row: dict[str, Any]) -> bool:
    return "易车" in str(row.get("数据来源", "") or "")


def row_car_id(row: dict[str, Any]) -> str:
    for field in CAR_ID_FIELDS:
        text = value(row, field)
        if text:
            return text
    return ""


def publish_year(row: dict[str, Any]) -> str:
    year = value(row, "年款")
    if YEAR_RE.fullmatch(year):
        return year
    match = YEAR_RE.search(value(row, "车型名称"))
    return match.group(0) if match else ""


def autohome_publish_identity_valid(row: dict[str, Any]) -> bool:
    if not is_autohome_row(row):
        return True
    brand = value(row, "品牌")
    series = value(row, "车系")
    model = value(row, "车型名称")
    year = value(row, "年款")
    car_id = row_car_id(row)
    return (
        bool(brand and model and YEAR_RE.fullmatch(year))
        and has_chinese(brand)
        and autohome_series_valid(series)
        and car_id.isdigit()
    )


def yiche_latin_identity_verified(row: dict[str, Any]) -> bool:
    """无汉字的名称必须有 SKU 级易车配置链接佐证，不能拿目录 slug 补身份。"""
    for field in ("品牌", "车系"):
        name = value(row, field)
        if has_chinese(name):
            continue
        if name.casefold() in {"unknown", "null", "none", "n/a", "na", "undefined", "placeholder"}:
            return False
        if field == "品牌" and name == "smart":
            continue
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 .+&'()#-]{0,79}", name):
            return False
        if not re.search("[A-Z]", name) and not (field == "车系" and name.isdigit()):
            return False

    match = re.fullmatch(
        r"https://car\.yiche\.com/([a-z][a-z0-9-]{1,99})/m([1-9][0-9]{0,11})/peizhi/",
        value(row, "易车车型链接"),
    )
    if not match:
        return False
    slug, sku = match.groups()
    if slug.startswith("serial-") or slug in {
        "api", "article", "assets", "authenservice", "citybase", "current",
        "issue", "message", "videos", "peizhi",
    }:
        return False
    # 多源记录的通用车款 ID 可能属于另一平台，不能拿来证明易车身份。
    ids = {value(row, key) for key in ("易车车型ID", "车款ID_易车")}
    if value(row, "数据来源") in {"易车", "仅易车"}:
        ids.add(value(row, "车款ID"))
    return ids - {""} == {sku}


def yiche_publish_identity_valid(row: dict[str, Any]) -> bool:
    if not is_yiche_row(row):
        return True
    brand = value(row, "品牌")
    series = value(row, "车系")
    model = value(row, "车型名称")
    year = value(row, "年款")
    status = value(row, "易车上市状态")
    car_id = row_car_id(row)
    return (
        bool(brand and series and model and YEAR_RE.fullmatch(year))
        and (has_chinese(brand) or yiche_latin_identity_verified(row))
        and not is_slug_series(series)
        and car_id.isdigit()
        and status == "approved"
    )


def publish_boundary_valid(row: dict[str, Any]) -> bool:
    if not isinstance(row, dict):
        return False
    if value(row, "数据来源") and (not normalize_publish_official_price(row) or not has_valid_listing_time(row)):
        return False
    if is_yiche_row(row):
        return yiche_publish_identity_valid(row)
    if is_autohome_row(row):
        return autohome_publish_identity_valid(row)
    brand = value(row, "品牌")
    series = value(row, "车系")
    model = value(row, "车型名称")
    year = publish_year(row)
    if not value(row, "数据来源"):
        return bool(brand and model and year)
    return bool(brand and series and model and year and not is_slug_series(series))


def identity_key(row: dict[str, Any]) -> tuple[str, ...]:
    if not isinstance(row, dict):
        raise ValueError("each row must be a JSON object")
    if is_yiche_row(row) and not yiche_publish_identity_valid(row):
        raise ValueError("Yiche identity requires approved status and verified brand/series")
    if is_autohome_row(row) and not autohome_publish_identity_valid(row):
        raise ValueError("Autohome identity requires brand, series, model and year")

    model = value(row, "车型名称")
    year = publish_year(row)
    if not model or not year:
        raise ValueError("identity requires 车型名称 and 年款")

    series_id = value(row, "车系ID")
    if series_id:
        return ("series_id", series_id, model, year)

    brand = value(row, "品牌")
    series = value(row, "车系")
    if not brand or not series:
        raise ValueError("identity without 车系ID requires 品牌 and 车系")
    if is_slug_series(series):
        raise ValueError("identity requires non-slug 车系")
    return ("fallback", brand, series, model, year)
