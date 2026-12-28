#!/usr/bin/env python3
"""Preserve every currently published identity in a debug merge candidate."""

from __future__ import annotations

import argparse
from collections import Counter
import json
import os
import re
import tempfile
from pathlib import Path

from cars_data_core import match_unique_rows, merge_partial
from merge_data import (
    _declared_pair_conflict,
    _preserved_value_parts,
    _price_norm,
    IDENTITY_FIELDS,
    atomic_source_names,
    collect_fields,
    clean_brand_field,
    is_excluded_brand,
    annotate_ev_range,
    filter_car,
    has_explicit_battery_field_inconsistency,
    keep_pages_year,
    match_score,
    model_variant_conflict_reason,
    model_variant_signature,
    narrow_pages_rows,
    normalize_series_match_text,
    partition_publishable_rows,
    row_year,
    write_csv,
    write_json,
)
from prepare_debug_merge_inputs import filter_valid_identity_rows, identity_key, load_json_rows
from prepare_pages_payload import prepare_rows
from publish_identity import publish_boundary_valid


ALIAS_ENRICH_THRESHOLD = 0.85


def unique_keys(label: str, rows: list[dict]) -> list[tuple[str, ...]]:
    keys = [identity_key(row) for row in rows]
    if len(set(keys)) != len(keys):
        raise ValueError(f"{label} input contains duplicate identities")
    return keys


def missing_value(value: object) -> bool:
    return value is None or str(value).strip() in {"", "-"}


SCALAR_COUNT_FIELDS = frozenset({
    "毫米波雷达数量", "毫米波雷达数量(个)",
    "超声波雷达数量", "超声波雷达数量(个)",
    "激光雷达数量", "激光雷达数量(个)",
    "车外摄像头数量", "车外摄像头数量(个)",
    "车内摄像头数量", "车内摄像头数量(个)",
    "摄像头数量",
    "扬声器数量",
})

PAIRED_SENSOR_COUNT_FIELDS = (
    ("毫米波雷达数量", "毫米波雷达数量(个)"),
    ("超声波雷达数量", "超声波雷达数量(个)"),
    ("激光雷达数量", "激光雷达数量(个)"),
    ("车外摄像头数量", "车外摄像头数量(个)"),
    ("车内摄像头数量", "车内摄像头数量(个)"),
)

_COUNT_TOKEN_RE = re.compile(r"^(\d+)(?:\.0+)?\s*(?:个|喇叭)?$")
_UNKNOWN_COUNT_TOKEN_RE = re.compile(r"^(?:待查|未知|暂无|[-－—]+)$")
_POLLUTED_DISQUALIFIER_RE = re.compile(r"(?:汽车之家|懂车帝|易车)\s*[:：]|○|选[装配]")
_OPTIONAL_SOURCE_PREFIX_RE = re.compile(r"^(?:汽车之家|懂车帝|易车)\s*[:：]\s*")


def _is_legacy_polluted_scalar_count(value: object) -> bool:
    """Return True for unprefixed series-polluted multi-value count strings."""
    if not isinstance(value, str) or "|" not in value or _POLLUTED_DISQUALIFIER_RE.search(value):
        return False
    parts = [part.strip() for part in value.split("|") if part.strip()]
    if len(parts) < 2:
        return False
    has_numeric = False
    for part in parts:
        if _COUNT_TOKEN_RE.fullmatch(part):
            has_numeric = True
        elif not _UNKNOWN_COUNT_TOKEN_RE.fullmatch(part):
            return False
    return has_numeric


def _clean_single_scalar_count(value: object) -> str:
    """Extract a canonical single integer count string, or '' if ambiguous/missing."""
    if missing_value(value):
        return ""
    text = str(value).strip()
    if any(sep in text for sep in ("|", "/", "／")) or "○" in text or "选配" in text or "选装" in text:
        return ""
    text = _OPTIONAL_SOURCE_PREFIX_RE.sub("", text).strip()
    match = _COUNT_TOKEN_RE.fullmatch(text)
    return match.group(1) if match else ""


def refold_source_segments(value: str) -> str:
    """把存量脏值重折成「每源一段」：复用 merge_data 的源段切分器。

    与 merge_data 同一条口径：无源前缀的尾段归属上一个源；同源多段按字面并集；
    不跨源折叠；同源段内重复前缀（叠前缀）就地剥掉。
    """
    previous = ""
    order: list[str] = []
    tokens: dict[str, list[str]] = {}
    for label, text in _preserved_value_parts(value):
        source = label or previous
        if label:
            previous = label
        if source not in tokens:
            tokens[source] = []
            order.append(source)
        folded = text
        while source and folded.startswith(f"{source}:"):
            folded = folded[len(source) + 1:]
        if folded not in tokens[source]:
            tokens[source].append(folded)
    return "|".join(
        f"{source}:{'|'.join(tokens[source])}" if source else "|".join(tokens[source])
        for source in order
    )


def refold_row(row: dict) -> dict:
    """只改值：把行内非身份/非来源字段的存量脏值重折成每源一段。"""
    result = dict(row)
    for field, value in row.items():
        if field == "数据来源" or field in IDENTITY_FIELDS:
            continue
        if not isinstance(value, str) or missing_value(value):
            continue
        folded = refold_source_segments(value)
        if folded != value:
            result[field] = folded
    return result


def enrich_baseline_row(
    baseline: dict, candidate: dict, *, keep_existing_values: bool = False
) -> tuple[dict, bool]:
    enriched = dict(baseline) if keep_existing_values else refold_row(baseline)
    changed = False
    sources = atomic_source_names(baseline.get("数据来源"))
    for source in atomic_source_names(candidate.get("数据来源")):
        if source not in sources:
            sources.append(source)
            changed = True
    if changed:
        enriched["数据来源"] = "+".join(sources)
        # A series match contributes observations, not an independently verified trim.
        if (atomic_source_names(baseline.get("数据来源")) == ["汽车之家"]
                and candidate.get("数据来源") == "汽车之家+懂车帝(车系级)"):
            enriched["数据来源"] = candidate["数据来源"]

    for field, value in candidate.items():
        if field == "数据来源" or field in IDENTITY_FIELDS:
            continue
        existing = enriched.get(field)
        if field == "纯电续航(km)" and re.fullmatch(r"(?:0|999)(?:\.0+)?", str(existing).strip()):
            normalized = annotate_ev_range(dict(baseline)).get(field)
            observed = annotate_ev_range(dict(candidate)).get(field)
            # A retained legacy sentinel is replaceable only when the old row
            # does not establish a real zero and a source supplies a distance.
            if missing_value(normalized) and any(
                (match := re.fullmatch(r"(?:(?:CLTC|WLTC|NEDC|WLTP|EPA|工信部)\s*[:：]\s*)?(\d+(?:\.\d+)?)\s*(?:km)?", part.strip(), flags=re.I))
                and float(match[1]) not in (0, 999)
                for part in re.split(r"[|｜/／]", str(observed or ""))
            ):
                enriched[field] = observed
                changed = True
            continue
        if field in SCALAR_COUNT_FIELDS and _is_legacy_polluted_scalar_count(existing):
            clean_val = _clean_single_scalar_count(value)
            if clean_val:
                enriched[field] = clean_val
                changed = True
                continue
        if missing_value(existing) and not missing_value(value):
            enriched[field] = value
            changed = True
    for raw_col, unit_col in PAIRED_SENSOR_COUNT_FIELDS:
        if _is_legacy_polluted_scalar_count(enriched.get(raw_col)):
            unit_clean = _clean_single_scalar_count(enriched.get(unit_col))
            if unit_clean:
                enriched[raw_col] = unit_clean
                changed = True
        if _is_legacy_polluted_scalar_count(enriched.get(unit_col)):
            raw_clean = _clean_single_scalar_count(candidate.get(raw_col))
            if raw_clean:
                enriched[unit_col] = raw_clean
                changed = True
    return enriched, changed


def variant_bucket(row: dict) -> tuple[str, int] | None:
    series = normalize_series_match_text(row.get("车系", ""))
    year = row_year(row)
    return (series, year) if series and year else None


def stale_source_retirement_is_proven(
    baseline: dict,
    candidate: dict,
    retired_sources: set[str],
    candidate_rows_by_bucket: dict[tuple[str, int], list[dict]],
) -> bool:
    if has_explicit_battery_field_inconsistency(baseline):
        return True

    bucket = variant_bucket(candidate)
    if bucket is None:
        return False
    bucket_rows = candidate_rows_by_bucket.get(bucket, [])
    for source in retired_sources:
        source_rows = [
            row
            for row in bucket_rows
            if source in atomic_source_names(row.get("数据来源"))
        ]
        if len(source_rows) != 1:
            return False
        if model_variant_conflict_reason(candidate, source_rows[0]) != "tier_mismatch":
            return False
    return True


def format_sources(sources: set[str]) -> str:
    ordered = [source for source in ("汽车之家", "懂车帝", "易车") if source in sources]
    return f"仅{ordered[0]}" if len(ordered) == 1 else "+".join(ordered)


def retired_sources_without_identity_overlap(
    baseline: dict,
    candidate_rows_by_bucket: dict[tuple[str, int], list[dict]],
) -> set[str]:
    sources = set(atomic_source_names(baseline.get("数据来源")))
    if sources != {"汽车之家", "懂车帝"} or missing_value(baseline.get("车款ID")):
        return set()
    if has_explicit_battery_field_inconsistency(baseline):
        return {"懂车帝"}

    bucket = variant_bucket(baseline)
    if bucket is None:
        return set()
    dongchedi_rows = [
        row
        for row in candidate_rows_by_bucket.get(bucket, [])
        if "懂车帝" in atomic_source_names(row.get("数据来源"))
    ]
    if len(dongchedi_rows) != 1:
        return set()
    dongchedi_tiers = model_variant_signature(dongchedi_rows[0])["tier"]
    if dongchedi_tiers == {"basic"} and model_variant_conflict_reason(baseline, dongchedi_rows[0]) == "tier_mismatch":
        return {"懂车帝"}
    return set()


def alias_match_score(baseline: dict, candidate: dict, source: str) -> float:
    if source == "懂车帝":
        score, _reasons = match_score(candidate, baseline, True)
    else:
        score, _reasons = match_score(baseline, candidate, True)
    return score


def cross_identity_alias_matches(
    baseline_rows: list[dict],
    baseline_keys: list[tuple[str, ...]],
    candidate_keys: set[tuple[str, ...]],
    candidate_rows_by_bucket: dict[tuple[str, int], list[dict]],
) -> list[tuple[int, dict]]:
    """Return conservative one-to-one source aliases without changing identities."""
    baselines_by_source_bucket: dict[tuple[str, tuple[str, int]], list[tuple[int, dict]]] = {}
    for index, (row, key) in enumerate(zip(baseline_rows, baseline_keys)):
        if key in candidate_keys:
            continue
        sources = atomic_source_names(row.get("数据来源"))
        bucket = variant_bucket(row)
        if len(sources) != 1 or sources[0] not in {"汽车之家", "懂车帝"} or bucket is None:
            continue
        baselines_by_source_bucket.setdefault((sources[0], bucket), []).append((index, row))

    matches: list[tuple[int, dict]] = []
    for (source, bucket), baseline_group in baselines_by_source_bucket.items():
        candidate_group = [
            row
            for row in candidate_rows_by_bucket.get(bucket, [])
            if {"汽车之家", "懂车帝"}.issubset(
                atomic_source_names(row.get("数据来源"))
            )
        ]
        if not candidate_group or len(baseline_group) * len(candidate_group) > 20_000:
            continue

        best_by_baseline: dict[int, tuple[float, int, bool]] = {}
        best_by_candidate: dict[int, tuple[float, int, bool]] = {}
        for baseline_position, (_index, baseline) in enumerate(baseline_group):
            for candidate_position, candidate in enumerate(candidate_group):
                score = alias_match_score(baseline, candidate, source)
                if score < ALIAS_ENRICH_THRESHOLD:
                    continue
                current = best_by_baseline.get(baseline_position)
                if current is None or score > current[0]:
                    best_by_baseline[baseline_position] = (score, candidate_position, False)
                elif score == current[0]:
                    best_by_baseline[baseline_position] = (score, current[1], True)
                current = best_by_candidate.get(candidate_position)
                if current is None or score > current[0]:
                    best_by_candidate[candidate_position] = (score, baseline_position, False)
                elif score == current[0]:
                    best_by_candidate[candidate_position] = (score, current[1], True)

        for baseline_position, (_score, candidate_position, baseline_tied) in best_by_baseline.items():
            candidate_best = best_by_candidate.get(candidate_position)
            if (
                baseline_tied
                or candidate_best is None
                or candidate_best[2]
                or candidate_best[1] != baseline_position
            ):
                continue
            index, baseline = baseline_group[baseline_position]
            candidate = candidate_group[candidate_position]
            enriched, changed = enrich_baseline_row(baseline, candidate)
            if not changed or not publish_boundary_valid(enriched):
                continue
            try:
                if identity_key(enriched) != baseline_keys[index]:
                    continue
            except ValueError:
                continue
            matches.append((index, candidate))
    return matches


def preserve_rows(baseline_rows: list[dict], candidate_rows: list[dict]) -> tuple[list[dict], dict[str, int]]:
    baseline_rows = [row for row in baseline_rows if keep_pages_year(row)]
    candidate_rows = [row for row in candidate_rows if keep_pages_year(row)]
    if not baseline_rows:
        raise ValueError("2022+ baseline must be non-empty")
    if not candidate_rows:
        raise ValueError("2022+ candidate must be non-empty")

    baseline_keys = unique_keys("baseline", baseline_rows)
    candidate_keys = unique_keys("candidate", candidate_rows)
    output_indexes = {key: index for index, key in enumerate(baseline_keys)}
    candidate_rows_by_bucket: dict[tuple[str, int], list[dict]] = {}
    for row in prepare_rows(candidate_rows, min_year=2022):
        bucket = variant_bucket(row)
        if bucket is not None:
            candidate_rows_by_bucket.setdefault(bucket, []).append(row)
    preserved = list(baseline_rows)
    candidate_added = 0
    candidate_enriched = 0
    candidate_deenriched = 0
    for row, key in zip(candidate_rows, candidate_keys):
        if key not in output_indexes:
            output_indexes[key] = len(preserved)
            preserved.append(row)
            candidate_added += 1
            continue
        index = output_indexes[key]
        baseline_sources = set(atomic_source_names(preserved[index].get("数据来源")))
        candidate_sources = set(atomic_source_names(row.get("数据来源")))
        retired_sources = baseline_sources - candidate_sources
        if (
            candidate_sources
            and candidate_sources < baseline_sources
            and stale_source_retirement_is_proven(
                preserved[index],
                row,
                retired_sources,
                candidate_rows_by_bucket,
            )
        ):
            preserved[index] = row
            candidate_deenriched += 1
            continue
        preserved[index], changed = enrich_baseline_row(preserved[index], row)
        candidate_enriched += int(changed)

    candidate_key_set = set(candidate_keys)
    candidate_alias_enriched = 0
    for index, candidate in cross_identity_alias_matches(
        preserved,
        baseline_keys,
        candidate_key_set,
        candidate_rows_by_bucket,
    ):
        preserved[index], changed = enrich_baseline_row(preserved[index], candidate)
        candidate_alias_enriched += int(changed)

    for index, key in enumerate(baseline_keys):
        if key in candidate_key_set:
            continue
        retired_sources = retired_sources_without_identity_overlap(
            preserved[index],
            candidate_rows_by_bucket,
        )
        if not retired_sources:
            continue
        remaining_sources = set(atomic_source_names(preserved[index].get("数据来源"))) - retired_sources
        if not remaining_sources:
            continue
        preserved[index] = dict(preserved[index], 数据来源=format_sources(remaining_sources))
        candidate_deenriched += 1

    preserved = [refold_row(row) for row in preserved]

    stats = {
        "baseline_rows": len(baseline_rows),
        "candidate_input_rows": len(candidate_rows),
        "overlap_kept_baseline": len(candidate_rows) - candidate_added,
        "candidate_added": candidate_added,
        "candidate_enriched": candidate_enriched,
        "candidate_output_rows": len(preserved),
    }
    if candidate_deenriched:
        stats["candidate_deenriched"] = candidate_deenriched
    if candidate_alias_enriched:
        stats["candidate_alias_enriched"] = candidate_alias_enriched
    return preserved, stats


def autohome_trim_id(row: dict) -> str:
    sources = set(atomic_source_names(row.get("数据来源")))
    if "汽车之家" not in sources:
        return ""
    native = str(row.get("车款ID_汽车之家") or "").strip()
    if sources == {"汽车之家"}:
        primary = str(row.get("车款ID") or "").strip()
        if native and primary and native != primary:
            return ""
        native = native or primary
    return native if native.isascii() and native.isdecimal() and not native.startswith("0") else ""


def city_road_status_refines(legacy: object, fresh: object) -> bool:
    if not isinstance(legacy, str) or not isinstance(fresh, str):
        return False
    old_parts = [part.strip() for part in legacy.replace("／", "/").split("/")]
    new_parts = [part.strip() for part in fresh.replace("／", "/").split("/")]
    if len(old_parts) != len(new_parts):
        return False
    marked = False
    for old, new in zip(old_parts, new_parts):
        if old == new:
            continue
        if old not in {"城市路段", "城区路段", "高速路段"} or new not in {"●" + old, "○" + old, "不支持" + old}:
            return False
        marked = True
    return marked


def _unique_trim_matches(baseline, incoming, trim_id):
    # Every occurrence claims its ID, even if later evidence checks reject it.
    return match_unique_rows(
        baseline, incoming, bucket=trim_id, identity=trim_id,
        compatible=lambda _base, _row: True,
    )


def refine_published_autohome_evidence(
    output: list[dict], baseline_rows: list[dict], candidate_rows: list[dict],
    verified_legacy_ids: dict[int, str] | None = None,
) -> tuple[int, int]:
    """Refresh road and sales evidence from a uniquely identified Autohome trim.

    A second observation with a conflicting name still makes the ID ambiguous.

    >>> base = dict(数据来源="仅汽车之家", 车款ID="1", 车系="A", 车型名称="A",
    ...             年款="2026", 官方指导价="10万", 辅助驾驶路段="城市路段")
    >>> fresh = dict(base, 辅助驾驶路段="●城市路段")
    >>> refine_published_autohome_evidence([base], [base], [fresh, dict(fresh, 车型名称="B")])
    (0, 0)
    >>> refine_published_autohome_evidence([base], [base], [fresh])
    (1, 0)
    """
    verified_legacy_ids = verified_legacy_ids or {}
    published = (
        (verified_legacy_ids.get(index) or autohome_trim_id(row), index)
        for index, row in enumerate(baseline_rows)
    )
    observations = ((autohome_trim_id(row), row) for row in candidate_rows)

    road_refined = sale_refined = 0
    road_field = "辅助驾驶路段"
    sale_field = "上市状态_汽车之家"
    for (native, index), match in _unique_trim_matches(observations, published, lambda item: item[0]):
        if match is None:
            continue
        base = baseline_rows[index]
        fresh = match[1]
        if set(atomic_source_names(fresh.get("数据来源"))) != {"汽车之家"}:
            continue
        refine_road = city_road_status_refines(base.get(road_field), fresh.get(road_field))
        base_series = str(base.get("车系ID") or "").strip()
        refine_sale = (
            base.get(sale_field) == "在售" and fresh.get(sale_field) == "停产在售"
            and autohome_trim_id(base) == native and base_series.isdecimal()
            and base_series == str(fresh.get("车系ID") or "").strip()
            and bool(base.get("品牌")) and base["品牌"] == fresh.get("品牌")
        )
        if not refine_road and not refine_sale:
            continue
        if any(str(base.get(key) or "").strip() != str(fresh.get(key) or "").strip()
               for key in ("车系", "车型名称")) or row_year(base) != row_year(fresh):
            continue
        price = _price_norm(base.get("官方指导价"))
        fresh_price = _price_norm(fresh.get("官方指导价"))
        if missing_value(price) or missing_value(fresh_price):
            continue
        if price != fresh_price:
            refine_sale = False
            if not refine_road:
                continue
            # A source can revise the price of the same trim. Require its
            # published native ID, series and matching configuration before
            # taking the city marker alone from the newer observation.
            fields = (
                "品牌", "车系ID", "能源类型", "纯电续航(CLTC)", "轴距(mm)",
                "座位数(个)", "电动机总功率(kW)", "辅助驾驶系统",
            )
            if (autohome_trim_id(base) != native
                    or any(missing_value(base.get(key)) or base[key] != fresh.get(key)
                           for key in fields)):
                continue
        if model_variant_conflict_reason(base, fresh):
            continue
        updated = dict(output[index])
        if refine_road:
            updated[road_field] = fresh[road_field]
            road_refined += 1
        if refine_sale:
            updated[sale_field] = fresh[sale_field]
            if updated.get("上市状态") == "在售":
                # Force callers to read the refreshed per-source evidence.
                del updated["上市状态"]
            sale_refined += 1
        output[index] = updated
    return road_refined, sale_refined


def _can_reuse_published_autohome_name(base: dict, fresh: dict) -> bool:
    """Verify same series/brand/series_id/year/price and zero variant/spec conflict."""
    old_series = re.sub(r"\.\s+", ".", str(base.get("车系") or "")).strip()
    new_series = re.sub(r"\.\s+", ".", str(fresh.get("车系") or "")).strip()
    if not old_series or old_series != new_series:
        return False
    series_id = str(base.get("车系ID") or "").strip()
    if not series_id or series_id != str(fresh.get("车系ID") or "").strip():
        return False
    if not base.get("品牌") or base["品牌"] != fresh.get("品牌"):
        return False
    if row_year(base) != row_year(fresh):
        return False
    old_price = _price_norm(base.get("官方指导价"))
    if not old_price or old_price != _price_norm(fresh.get("官方指导价")):
        return False
    if model_variant_conflict_reason(base, fresh) or _declared_pair_conflict(base, fresh):
        return False
    return True


def _same_trim_moved_series(base: dict, fresh: dict, native: str) -> bool:
    """A provider may move the unchanged native trim to a new series id.

    The caller checks native uniqueness on both sides. Never infer identity
    from the name, the brand or an old/new pair of series ids alone.
    """
    old, new = (str(row.get("车系ID") or "").strip() for row in (base, fresh))
    dcd = _dongchedi_id(base)
    if (not native or not dcd or dcd == native or old == new or not row_year(base)
            or not all(re.fullmatch(r"[1-9][0-9]*", value) for value in (old, new))
            or str(base.get("车款ID") or "") != native
            or str(fresh.get("车款ID_汽车之家") or "") != native
            or str(base.get("车款ID_汽车之家") or native) != native
            or set(atomic_source_names(fresh.get("数据来源"))) != {"汽车之家"}
            or set(atomic_source_names(base.get("数据来源"))) != {"汽车之家", "懂车帝"}
            or any(not missing_value(fresh.get(k)) for k in ("懂车帝车型ID", "车款ID_懂车帝"))
            or any(not missing_value(row.get(k)) for row in (base, fresh) for k in ("车款ID_易车", "易车车型ID"))
            or any(missing_value(base.get(k)) or base[k] != fresh.get(k) for k in ("品牌", "车系", "车型名称"))):
        return False
    return _can_reuse_published_autohome_name(base, {**fresh, "车系ID": old})


def _reparented_trim(base: dict, fresh: dict, native: str) -> dict | None:
    """An exact subseries name moved from before the model year into the trim.

    Keep the published identity, and only accept additional evidence for a
    unique AutoHome spec with matching date, dimensions, price and variant.
    """
    old, new = (str(row.get("车系") or "").strip() for row in (base, fresh))
    year = row_year(base)
    if (not native or not year or not new or not old.startswith(new) or old == new
            or not base.get("车系ID") or not fresh.get("车系ID") or base["车系ID"] == fresh["车系ID"]
            or str(base.get("车款ID") or "") != native or str(fresh.get("车款ID_汽车之家") or "") != native
            or str(base.get("车款ID_汽车之家") or native) != native
            or set(atomic_source_names(fresh.get("数据来源"))) != {"汽车之家"}
            or set(atomic_source_names(base.get("数据来源"))) not in ({"汽车之家"}, {"汽车之家", "懂车帝"})
            or any(not missing_value(r.get(k)) for r in (base, fresh) for k in ("易车车型ID", "车款ID_易车"))
            or any(missing_value(base.get(k)) or base[k] != fresh.get(k)
                   for k in ("上市时间", "长x宽x高(mm)", "轴距(mm)", "能源类型", "座位数(个)"))):
        return None
    prefix, _, trim = str(base.get("车型名称") or "").partition(f" {year}款 ")
    new_prefix, _, moved = str(fresh.get("车型名称") or "").partition(f" {year}款 ")
    suffix = old[len(new):]
    if prefix != old or new_prefix != new or not trim or not suffix.strip():
        return None
    # The source may repeat the model stem without its brand after the year.
    if not moved.endswith(" " + trim):
        return None
    moved_prefix = moved[:-(len(trim) + 1)]
    if not moved_prefix.endswith(suffix) or not new.endswith(moved_prefix[:-len(suffix)]):
        return None
    projected = {**fresh, **{key: base[key] for key in ("车系", "车系ID", "车型名称")}}
    return projected if _can_reuse_published_autohome_name(base, projected) else None


def _dongchedi_id(row):
    ids = {str(row.get(key) or "").strip() for key in ("车款ID_懂车帝", "懂车帝车型ID")} - {"", "-"}
    if len(ids) != 1:
        return ""
    value = next(iter(ids))
    return value if re.fullmatch(r"[1-9][0-9]{0,11}", value) else ""


def _yiche_id(row):
    values = {str(row.get(k) or "").strip() for k in ("易车车型ID", "车款ID_易车")} - {"", "-"}
    if len(values) != 1:
        return ""
    native = next(iter(values))
    return native if re.fullmatch(r"[1-9][0-9]{0,11}", native) else ""


def _keep_yiche_identity(base, fresh):
    """A new DCD series ID must not re-key a published Yiche-only trim."""
    if (base is None or not missing_value(base.get("车系ID"))
            or fresh.get("数据来源") != "懂车帝+易车"
            or base.get("数据来源") not in {"仅易车", "易车+懂车帝"}
            or not re.fullmatch(r"[1-9][0-9]{0,11}", str(fresh.get("车系ID") or ""))
            or not _dongchedi_id(fresh) or not _yiche_id(base)
            or base.get("易车上市状态") != "approved" or fresh.get("易车上市状态") != "approved"):
        return fresh
    for row in (base, fresh):
        if (_yiche_id(row) != _yiche_id(base) or str(row.get("车款ID")) != _yiche_id(base)
                or any(not missing_value(row.get(k)) for k in ("车款ID_汽车之家", "汽车之家车款ID"))):
            return fresh
    if any(not missing_value(base.get(k)) and str(base[k]) != _dongchedi_id(fresh)
           for k in ("车款ID_懂车帝", "懂车帝车型ID")):
        return fresh
    if (not _price_norm(base.get("官方指导价"))
            or _price_norm(base.get("官方指导价")) != _price_norm(fresh.get("官方指导价"))
            or model_variant_conflict_reason(base, fresh) or _declared_pair_conflict(base, fresh)):
        return fresh
    # Keep both providers' native trim IDs. Only the generic series key
    # belongs to the incoming DCD record, not to this Yiche publication.
    projected = {k: v for k, v in fresh.items() if k != "车系ID"}
    return projected if identity_key(projected) == identity_key(base) else fresh


def _published_observation(base, fresh, *, electric_alias=False):
    """Use an established provider key only for an exact, compatible trim."""
    if not base.get("品牌") or base["品牌"] != fresh.get("品牌") or not row_year(base):
        return fresh
    if not str(base.get("车系ID") or "").isdigit() or not base.get("车型名称"):
        return fresh
    name = str(fresh.get("车型名称") or "")
    if electric_alias:
        # A mixed catalogue may list EV trims under its hybrid series ID.
        if not (base.get("能源类型") == fresh.get("能源类型") == "纯电动"
                and str(base.get("车系", "")).endswith("EV")
                and str(fresh.get("车系", "")).endswith("DM-i")):
            return fresh
        name = re.sub(r"(?<=款)\s*EV\s+", "", name)
        if not name.replace(" ", "").startswith(base["车系"].replace(" ", "")):
            return fresh
    else:
        if not base.get("车系") or fresh.get("车系") != base["车系"]:
            return fresh
        name = name.removeprefix(f'{base["车系"]} {row_year(base)}款 ')
    if name.replace(" ", "") != base["车型名称"].replace(" ", ""):
        return fresh
    projected = {**fresh, **{key: base[key] for key in ("车系", "车系ID", "车型名称")}}
    return projected if _can_reuse_published_autohome_name(base, projected) else fresh


def preserve_partial_rows(
    baseline_rows: list[dict], candidate_rows: list[dict]
) -> tuple[list[dict], dict[str, int]]:
    """Supplement a verified baseline from a partial snapshot; absence is not retirement."""
    if not baseline_rows or not candidate_rows:
        raise ValueError("partial publication needs a nonempty baseline and observations")
    # Reuse the published spelling for exact native matches whose trim label was
    # edited upstream without changing SKU identity or specs, preserving published keys.
    native_baseline: dict[str, list[dict]] = {}
    legacy_by_id: dict[str, list[tuple[int, dict]]] = {}
    for index, row in enumerate(baseline_rows):
        native = str(row.get("车款ID") or "").strip()
        if native:
            legacy_by_id.setdefault(native, []).append((index, row))
    verified_legacy_ids = {}
    for base in baseline_rows:
        native = autohome_trim_id(base)
        if native:
            native_baseline.setdefault(native, []).append(base)
    native_counts = Counter(autohome_trim_id(row) for row in candidate_rows)
    normalized = []
    for fresh, peer in _unique_trim_matches(baseline_rows, candidate_rows, _dongchedi_id):
        native = autohome_trim_id(fresh)
        matches = native_baseline.get(native, [])
        if (native and native_counts[native] == 1 and peer is not None
                and fresh.get("数据来源") == "汽车之家+懂车帝(车系级)"
                and str(fresh.get("车款ID") or native) == native
                and ((not matches and atomic_source_names(peer.get("数据来源")) == ["懂车帝"]
                      and missing_value(peer.get("车款ID")))
                     or (len(matches) == 1 and matches[0] is peer
                         and str(peer.get("车款ID")) == native))):
            fresh = _published_observation(peer, fresh)
        fields = ("车系", "车型名称")
        saved = legacy_by_id.get(native, [])
        if native and native_counts[native] == 1 and len(saved) == 1:
            index, base = saved[0]
            projected = _reparented_trim(base, fresh, native)
            if projected:
                verified_legacy_ids[index] = native
                normalized.append(projected)
                continue
        if len(matches) == 1 and native_counts[native] == 1 and set(atomic_source_names(fresh.get("数据来源"))) == {"汽车之家"}:
            base = matches[0]
            if base.get("车系ID") != fresh.get("车系ID"):
                fresh = _published_observation(base, fresh, electric_alias=True)
            old = [str(base.get(key) or "").strip() for key in fields]
            new = [str(fresh.get(key) or "").strip() for key in fields]
            if old != new and all(old) and all(new) and _can_reuse_published_autohome_name(base, fresh):
                fresh = {**fresh, **dict(zip(fields, old))}
        elif not matches and native and native_counts[native] == 1 and set(atomic_source_names(fresh.get("数据来源"))) == {"汽车之家"}:
            legacy_exact = legacy_by_id.get(native, [])
            if len(legacy_exact) == 1:
                base = legacy_exact[0][1]
                old = [str(base.get(key) or "").strip() for key in fields]
                new = [str(fresh.get(key) or "").strip() for key in fields]
                if (old != new and all(old) and all(new)
                        and set(atomic_source_names(base.get("数据来源"))) == {"汽车之家"}
                        and str(base.get("车款ID_汽车之家") or "").strip() in ("", "-", native)
                        and not any(
                            str(base.get(id_field) or "").strip() not in ("", "-")
                            for id_field in ("车款ID_懂车帝", "懂车帝车型ID", "车款ID_易车", "易车车型ID")
                        )
                        and _can_reuse_published_autohome_name(base, fresh)):
                    fresh = {**fresh, **dict(zip(fields, old))}
        if len(saved) == 1 and native_counts[native] == 1:
            index, base = saved[0]
            if ((not matches or (len(matches) == 1 and matches[0] is base))
                    and _same_trim_moved_series(base, fresh, native)):
                verified_legacy_ids[index] = native
                fresh = {**fresh, "车系ID": base["车系ID"]}
        normalized.append(fresh)

    def enrich_match(base, row):
        for field in ("车款ID", "懂车帝车型ID", "易车车型ID"):
            if not missing_value(base.get(field)) and not missing_value(row.get(field)):
                if str(base[field]) != str(row[field]):
                    return None
        return enrich_baseline_row(base, row, keep_existing_values=True)

    # A newly paired DCD + Yiche row could otherwise be appended under
    # a second key and then replace the original during SKU deduplication.
    existing_keys = Counter(identity_key(row) for row in baseline_rows)
    incoming_keys = {identity_key(row) for row in normalized}
    candidate_rows = []
    for fresh, base in _unique_trim_matches(baseline_rows, normalized, _yiche_id):
        if (base is not None and existing_keys[identity_key(base)] == 1
                and identity_key(fresh) not in existing_keys and identity_key(base) not in incoming_keys):
            fresh = _keep_yiche_identity(base, fresh)
        candidate_rows.append(fresh)
    output, stats = merge_partial(
        baseline_rows, candidate_rows, identity=identity_key, enrich=enrich_match
    )
    road_refined, sale_refined = refine_published_autohome_evidence(
        output, baseline_rows, candidate_rows, verified_legacy_ids
    )
    if road_refined:
        stats["candidate_city_status_refined"] = road_refined
    if sale_refined:
        stats["candidate_autohome_sale_status_refined"] = sale_refined
    stats["candidate_output_rows"] = len(output)
    return output, stats


def write_publish_assets(
    rows: list[dict],
    merged_json: Path,
    merged_csv: Path,
    filtered_json: Path,
    filtered_csv: Path,
) -> None:
    targets = (merged_json, merged_csv, filtered_json, filtered_csv)
    parents = {target.parent.resolve() for target in targets}
    if len(parents) != 1:
        raise ValueError("publish assets must share one output directory")
    if len({target.resolve() for target in targets}) != len(targets):
        raise ValueError("publish asset paths must be distinct")

    for target in targets:
        target.parent.mkdir(parents=True, exist_ok=True)

    staged: dict[Path, Path] = {}
    try:
        for target in targets:
            descriptor, temp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=target.parent)
            os.close(descriptor)
            staged[target] = Path(temp_name)

        filtered_rows = [row for row in rows if filter_car(row)]
        filtered_rows = narrow_pages_rows(filtered_rows)
        header = collect_fields(rows)
        write_json(staged[merged_json], rows)
        write_csv(staged[merged_csv], rows, header)
        write_json(staged[filtered_json], filtered_rows)
        write_csv(staged[filtered_csv], filtered_rows, collect_fields(filtered_rows))
        for temp_path in staged.values():
            with temp_path.open("rb+") as file:
                os.fsync(file.fileno())
        for target, temp_path in staged.items():
            os.replace(temp_path, target)
    finally:
        for temp_path in staged.values():
            temp_path.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--merged-json", type=Path, required=True)
    parser.add_argument("--merged-csv", type=Path, required=True)
    parser.add_argument("--filtered-json", type=Path, required=True)
    parser.add_argument("--filtered-csv", type=Path, required=True)
    parser.add_argument("--partial-input", action="store_true",
                        help="preserve all published observations; add facts from partial input")
    args = parser.parse_args()

    if args.partial_input:
        baseline = load_json_rows(args.baseline)
        candidates, _ = partition_publishable_rows(load_json_rows(args.merged_json))
        rows, stats = preserve_partial_rows(baseline, candidates)
        write_publish_assets(rows, args.merged_json, args.merged_csv, args.filtered_json, args.filtered_csv)
        print(json.dumps(stats, ensure_ascii=False, sort_keys=True))
        return 0

    baseline_rows = [row for row in load_json_rows(args.baseline) if keep_pages_year(row)]
    seen_b = set()
    dedup_b = []
    for row in baseline_rows:
        try:
            k = identity_key(row)
        except ValueError:
            dedup_b.append(row)
            continue
        if k in seen_b:
            continue
        seen_b.add(k)
        dedup_b.append(row)
    if len(dedup_b) != len(baseline_rows):
        print(f"baseline identity 去重: {len(baseline_rows)} -> {len(dedup_b)} (旧管线重复行)")
    baseline_rows = dedup_b
    baseline_rows, baseline_publish_stats = partition_publishable_rows(baseline_rows)
    baseline_rows, invalid_baseline_rows = filter_valid_identity_rows(baseline_rows)
    candidate_rows, candidate_publish_stats = partition_publishable_rows(load_json_rows(args.merged_json))
    candidate_rows, invalid_candidate_rows = filter_valid_identity_rows(candidate_rows)
    rows, stats = preserve_rows(baseline_rows, candidate_rows)
    if invalid_baseline_rows:
        stats["baseline_invalid_identity_dropped"] = len(invalid_baseline_rows)
        print(f"warning: dropped {len(invalid_baseline_rows)} published baseline rows without a verifiable identity")
    if invalid_candidate_rows:
        stats["candidate_invalid_identity_dropped"] = len(invalid_candidate_rows)
        print(f"warning: dropped {len(invalid_candidate_rows)} candidate rows without a verifiable identity")
    for key, value in {
        "baseline_invalid_brand_dropped": baseline_publish_stats["invalid_brand"],
        "baseline_invalid_model_name_dropped": baseline_publish_stats["invalid_model_name"],
        "candidate_invalid_brand_dropped": candidate_publish_stats["invalid_brand"],
        "candidate_invalid_model_name_dropped": candidate_publish_stats["invalid_model_name"],
    }.items():
        if value:
            stats[key] = value
    rows = [annotate_ev_range(row) for row in rows]
    rows = [clean_brand_field(row) for row in rows]
    rows = [row for row in rows if not is_excluded_brand(row)]
    write_publish_assets(rows, args.merged_json, args.merged_csv, args.filtered_json, args.filtered_csv)
    print(json.dumps(stats, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
