#!/usr/bin/env python3
"""Freeze a rank-aware AWS target list from saved source-local evidence."""

import argparse
import calendar
from collections import deque
from datetime import date
import hashlib
import json
import os
from pathlib import Path
import re

POSITIVE_ID = re.compile(r"[1-9][0-9]{0,9}")
TARGET_FIELDS = {
    "autohome": {"car_id", "series", "brand"},
    "dongchedi": {"id", "name", "brand"},
    "yiche": {"serial_id", "series", "brand"},
}
CADENCE = {"hot": 3, "new_gap": 2, "oldest": 1}

BRAND_PEER_ALIASES = {
    "一汽-大众": "大众", "一汽大众": "大众", "上汽大众": "大众", "大众安徽": "大众",
    "一汽丰田": "丰田", "广汽丰田": "丰田", "丰田gr": "丰田",
    "华晨宝马": "宝马",
    "北京奔驰": "奔驰", "北京奔驰-eq": "奔驰", "梅赛德斯-迈巴赫": "奔驰", "梅赛德斯-迈巴赫eq": "奔驰",
    "一汽奥迪": "奥迪", "上汽奥迪": "奥迪",
    "东风本田": "本田", "广汽本田": "本田",
    "东风日产": "日产", "郑州日产": "日产",
    "长安福特": "福特", "江铃福特": "福特",
    "长安马自达": "马自达",
    "上汽通用别克": "别克", "上汽通用雪佛兰": "雪佛兰", "上汽通用凯迪拉克": "凯迪拉克", "上汽通用五菱": "五菱汽车",
    "上汽大通": "大通", "上汽大通maxus": "大通",
    "东风标致": "标致", "东风雪铁龙": "雪铁龙", "东风英菲尼迪": "英菲尼迪",
    "北京现代": "现代", "现代n": "现代", "悦达起亚": "起亚",
    "广汽三菱": "三菱", "广汽讴歌": "讴歌", "奇瑞捷豹路虎": "路虎", "长安林肯": "林肯",
    "特斯拉中国": "特斯拉",
    "一汽奔腾": "奔腾", "一汽红旗": "红旗", "一汽吉林": "一汽", "一汽海马": "海马", "海马汽车": "海马",
    "奇瑞汽车": "奇瑞", "长安汽车": "长安", "长城汽车": "长城",
    "小鹏汽车": "小鹏", "腾势汽车": "腾势", "岚图汽车": "岚图",
    "aito问界": "问界", "aito 问界": "问界", "ds汽车": "ds", "阿维塔科技": "阿维塔",
    "北汽新能源": "极狐", "arcfox极狐": "极狐", "埃尚汽车": "埃尚", "云度新能源": "云度", "kgm": "双龙",
    "华晨中华": "中华", "众泰汽车": "众泰", "凯翼汽车": "凯翼", "东南汽车": "东南",
    "观致汽车": "观致", "知豆汽车": "知豆", "陆风汽车": "陆风", "爱驰汽车": "爱驰",
    "恒驰汽车": "恒驰", "恒天汽车": "恒天", "比速汽车": "比速", "领途汽车": "领途",
    "九龙汽车": "九龙", "宝腾汽车": "宝腾", "巴菲特汽车": "巴菲特", "钧天机械": "钧天汽车", "mg": "名爵",
    "luxeed智界": "智界",
}


def canonical_brand(brand):
    text = (brand or "").strip().casefold()
    text = re.sub(r"^进口", "", text)
    text = re.sub(r"(?:\(进口\)|（进口）)$", "", text)
    text = re.sub(r"·新能源$", "", text)
    text = text.strip()
    return BRAND_PEER_ALIASES.get(text, text)


def peer_key(source, target):
    series_name = target["name"] if source == "dongchedi" else target["series"]
    return (canonical_brand(target["brand"]), series_name.strip().casefold())


def target_identity(source, target):
    if source not in TARGET_FIELDS or not isinstance(target, dict):
        raise ValueError("unknown source or malformed target")
    fields = TARGET_FIELDS[source]
    if source == "yiche":
        fields = fields | {"url"}
    if target.keys() != fields or any(not isinstance(value, str) or not value.strip() for value in target.values()):
        raise ValueError("target fields differ from the source collector")
    series_id = target[{"autohome": "car_id", "dongchedi": "id", "yiche": "serial_id"}[source]]
    if not POSITIVE_ID.fullmatch(series_id):
        raise ValueError("invalid source-local series ID")
    if source == "yiche" and not re.fullmatch(r"https://car\.yiche\.com/[a-z0-9-]+/peizhi/", target["url"]):
        raise ValueError("invalid Yiche source URL")
    return series_id


def age(value, today):
    if value is None:
        return None
    days = (today - date.fromisoformat(value)).days
    if days < 0:
        raise ValueError("observation date is in the future")
    return days


def eligible_ranks(rankings, today, source):
    """Use each fresh list independently; a missing listing is unknown."""
    result = {}
    for kind in ("sales", "heat"):
        signal = rankings.get(kind)
        if not signal:
            continue
        observed_age = age(signal["observed_on"], today)
        if kind == "heat" and observed_age > 7:
            continue
        if kind == "sales":
            metric = signal.get("metric")
            monthly_sales = metric == "monthly_retail" or (source == "autohome" and metric == "autohome_monthly_sales")
            if not monthly_sales or observed_age > 45:
                continue
            month = date.fromisoformat(signal["period"] + "-01")
            month_end = month.replace(day=calendar.monthrange(month.year, month.month)[1])
            if month_end >= date.fromisoformat(signal["observed_on"]) or (today - month_end).days > 75:
                continue
        ranks = signal["ranks"]
        if any(not POSITIVE_ID.fullmatch(key) or type(rank) is not int or rank <= 0 for key, rank in ranks.items()):
            raise ValueError("invalid source-local rank")
        result[kind] = ranks
    return result


def gap_catalogs(catalogs, today, history, *, coverage=None):
    """Share a rank only across unambiguous exact brand/series peers.

    Count accepted source-series observations for pacing, never as SKU matches.
    Stale or missing ranks cannot justify slowing down the catch-up.
    """
    groups = {}
    for source, catalog in catalogs.items():
        signals = eligible_ranks(catalog.get("rankings", {}), today, source)
        for item in catalog["targets"]:
            t = item["target"]
            sid = target_identity(source, t)
            key = peer_key(source, t)
            ranks = [values[sid] for values in signals.values() if sid in values]
            groups.setdefault(key, []).append((source, sid, item, min(ranks, default=10**9)))
    priorities = {source: {} for source in catalogs}
    hot = covered = shared = shared_covered = 0
    for group in groups.values():
        if len({entry[0] for entry in group}) != len(group):
            continue
        best = min(entry[3] for entry in group)
        recent = {source for source, sid, _, _ in group if history.get(source, {}).get(sid)
                  and age(history[source][sid], today) <= 30}
        if len(group) >= 2:
            shared += 1
            shared_covered += int(len(recent) >= 2)
            if best <= 100:
                hot += 1
                covered += int(len(recent) >= 2)
        for source, sid, item, _ in group:
            gap = item.get("missing_source") or (source not in recent and len(group) >= 2)
            peers = len(recent - {source})
            # A confirmed gap beats routine refresh. Prefer ready peers at equal rank.
            priorities[source][sid] = (not gap, best, -peers)
    if coverage is not None:
        coverage.update(shared=shared, shared_covered=shared_covered)
    return priorities, hot, covered


def sku_series_key(brand, series):
    """Catalog lookup only. Never use these aliases to merge trims."""
    brand = canonical_brand(brand)
    name = "".join(series.casefold().split())
    if brand == "鸿蒙智行" and name.startswith("智界"):
        brand = "智界"
    elif brand == "上汽集团" and name.startswith("mg"):
        brand = "名爵"
    elif brand == "吉利汽车" and name.startswith("银河"):
        brand = "吉利银河"
    if name in ("深蓝l06", "深蓝l07") and brand == "深蓝":
        brand = "深蓝汽车"
    if name == "海豹07dm" and brand == "比亚迪":
        name = "海豹07dm-i"
    return brand, name


def sku_gap_summary(report):
    """Retain missing-source counts, never import URLs or target IDs from Pages."""
    counts, selected = report["counts"], report["selectedCounts"]
    if (type(report["schema"]) is not int or report["schema"] != 1 or not isinstance(report["gaps"], list)
            or not all(isinstance(row, list) and len(row) == 4 and
                       all(type(n) is int and n >= 0 for n in row) for row in (counts, selected))
            or any(a > b for a, b in zip(selected, counts))):
        raise ValueError("invalid SKU link counts")
    totals, defaults, groups = [0, 0], [0, 0], {}
    for sku in report["gaps"]:
        links = sku["links"]
        if (not isinstance(links, dict) or len(links) > 1 or not links.keys() <= TARGET_FIELDS.keys()
                or any(not isinstance(v, str) or not re.fullmatch(r"[1-9][0-9]{0,11}", v) for v in links.values())
                or type(sku["selected"]) is not bool
                or not all(isinstance(sku[k], str) for k in ("brand", "series", "year", "trim", "energy"))):
            raise ValueError("invalid SKU link gap")
        totals[len(links)] += 1
        defaults[len(links)] += sku["selected"]
        brand, name = sku_series_key(sku["brand"], sku["series"])
        if not brand or not name or "-" in (brand, name):
            continue
        for source in TARGET_FIELDS:
            if source in links:
                continue
            series = name
            if source == "dongchedi" and (brand, name) == ("名爵", "mg07"):
                suffix = {"纯电动": "ev", "插电式混合动力": "phev"}.get(sku["energy"])
                if not suffix:
                    continue
                series += suffix
            bucket = groups.setdefault((source, brand, series), [0, 0])
            bucket[0] += sku["selected"]
            bucket[1] += 1
    if totals != counts[:2] or defaults != selected[:2]:
        raise ValueError("inconsistent SKU link counts")
    return [[*key, *values] for key, values in sorted(groups.items())]


def metric_gap_summary(report):
    """Only promote source-local series names; never propagate URLs or untrusted trim IDs."""
    allowed = {"最小转弯半径(m)", "6万公里保养总成本预估(元)", "风阻系数(Cd)", "前备厢容积(L)"}
    if (not isinstance(report, dict) or report.get("schema") != 1
            or not isinstance(report.get("gaps"), list) or len(report["gaps"]) > 50000
            or not isinstance(report.get("columns"), list) or set(report["columns"]) != allowed):
        raise ValueError("invalid metric coverage report")
    counts = {}
    for row in report["gaps"]:
        if (not isinstance(row, dict) or not isinstance(row.get("missing"), list)
                or not row["missing"] or not set(row["missing"]) <= allowed
                or not all(isinstance(row.get(k), str) and 0 < len(row[k]) <= 160
                           and not re.search(r"[\x00-\x1f]|://", row[k]) for k in ("brand", "series"))):
            raise ValueError("invalid parameter gap")
        brand, series = sku_series_key(row["brand"], row["series"])
        # The two supplemental tables travel with the DCD worker. Do not
        # refresh a car merely for an unpublished optional boot or cost.
        if brand and series and ("最小转弯半径(m)" in row["missing"] or "风阻系数(Cd)" in row["missing"]):
            counts[brand, series] = counts.get((brand, series), 0) + 1
    result = [["dongchedi", brand, series, 0, n] for (brand, series), n in sorted(counts.items())]
    extra = report.get("fieldPriorities", [])
    if not isinstance(extra, list) or len(extra) > 192:
        raise ValueError("invalid evidence feedback budget")
    for item in extra:
        if (not isinstance(item, list) or len(item) != 4 or item[0] not in TARGET_FIELDS
                or not all(isinstance(s, str) and 0 < len(s) <= 120 and not re.search(r"[\x00-\x1f]|://", s)
                           for s in item[1:3])
                or type(item[3]) is not int or not 0 < item[3] <= 1000000):
            raise ValueError("invalid evidence priority")
        brand, series = sku_series_key(item[1], item[2])
        if brand and series:
            result.append([item[0], brand, series, 0, item[3]])
    return result


def _base_series_name(name):
    for suffix in ("dm-i", "dmi", "dm", "ev", "phev"):
        if name.endswith(suffix) and len(name) > len(suffix):
            return name[:-len(suffix)]
    return name


def sku_gap_order(catalog, summary):
    """Resolve only unique matches in the approved source-local catalog."""
    source = catalog["source"]
    index = {}
    for item in catalog["targets"]:
        target = item["target"]
        key = sku_series_key(*peer_key(source, target))
        index[key] = None if key in index else target_identity(source, target)
    result = {}
    for provider, brand, name, selected, total in summary:
        if source != provider:
            continue
        sid = index.get((brand, name))
        if sid is None and (brand, name) not in index and provider == "yiche":
            base = _base_series_name(name)
            if base != name:
                sid = index.get((brand, base))
        if sid:
            prev_sel, prev_tot = result.get(sid, (0, 0))
            result[sid] = (prev_sel + selected, prev_tot + total)
    return result


def share_peer_ranks(catalogs, today):
    """Propagate fresh sales/heat ranks across unambiguous normalized brand/series peers."""
    groups = {}
    for source, catalog in catalogs.items():
        signals = eligible_ranks(catalog.get("rankings", {}), today, source)
        for item in catalog["targets"]:
            t = item["target"]
            sid = target_identity(source, t)
            groups.setdefault(peer_key(source, t), []).append((source, sid, signals))
    propagated = {source: {} for source in catalogs}
    for group in groups.values():
        if len(group) < 2 or len({entry[0] for entry in group}) != len(group):
            continue
        for kind in ("sales", "heat"):
            ranks = [signals[kind][sid] for _, sid, signals in group if kind in signals and sid in signals[kind]]
            if not ranks:
                continue
            best = min(ranks)
            for source, sid, signals in group:
                if kind not in signals or sid not in signals[kind]:
                    propagated[source].setdefault(kind, {})[sid] = best
    return propagated


def plan(document, today, trim_budget, *, max_budget=30, max_series=30, gap_order=None, peer_ranks=None,
         sku_gaps=None):
    if type(max_budget) is not int or not 1 <= max_budget <= 120:
        raise ValueError("max_budget must be 1 to 120")
    if type(max_series) is not int or not 1 <= max_series <= 30:
        raise ValueError("max_series must be 1 to 30")
    if type(trim_budget) is not int or not 1 <= trim_budget <= max_budget:
        if max_budget == 30:
            raise ValueError("debug trim budget must be 1 to 30")
        raise ValueError(f"trim budget must be 1 to {max_budget}")
    source = document["source"]
    if source not in TARGET_FIELDS:
        raise ValueError("unknown source")
    ranked = eligible_ranks(document.get("rankings", {}), today, source)
    effective_ranks = {kind: dict(values) for kind, values in ranked.items()}
    if peer_ranks:
        for kind in ("sales", "heat"):
            peer_map = peer_ranks.get(kind) or {}
            if not peer_map:
                continue
            merged = effective_ranks.setdefault(kind, {})
            for sid, rank in peer_map.items():
                if sid not in merged:
                    merged[sid] = rank
            if not merged:
                effective_ranks.pop(kind, None)
    candidates = []
    seen = set()
    urls = set()
    for item in document["targets"]:
        target = item["target"]
        key = target_identity(source, target)
        url = target.get("url")
        cost = item["trim_cost"]
        if key in seen or (url and url in urls) or type(cost) is not int or cost <= 0:
            raise ValueError("duplicate target or invalid trim estimate")
        seen.add(key)
        if url:
            urls.add(url)
        since = age(item.get("last_success"), today)
        new_age = age(item.get("first_seen"), today)
        missing = item.get("missing_source", False)
        if type(missing) is not bool:
            raise ValueError("missing_source must be boolean")
        ranks = {kind: values[key] for kind, values in effective_ranks.items() if key in values}
        candidates.append({
            "target": target, "id": key, "cost": cost, "days_since_success": since,
            "new": new_age is not None and new_age <= 14, "missing_source": missing, "ranks": ranks,
        })

    def oldest(row):
        days = row["days_since_success"]
        return (days is not None, -(days or 0), bool(row["ranks"]), int(row["id"]))

    def due(row, lane):
        days = row["days_since_success"]
        # The age lane must not send a recently fetched ranked car around
        # the hot lane cooldown. A verified new/gap signal can refresh sooner.
        minimum = CADENCE["hot"] if lane == "oldest" and row["ranks"] else CADENCE[lane]
        if sku_gaps and row["id"] in sku_gaps:
            minimum = max(minimum, CADENCE["new_gap"])
        return days is None or days >= minimum

    oldest_rows = sorted(candidates, key=oldest)
    queues = {
        "hot": sorted((row for row in candidates if due(row, "hot") and min(row["ranks"].values(), default=101) <= 100),
                      key=lambda row: (min(row["ranks"].values()), *oldest(row))),
        "oldest": [row for row in oldest_rows if due(row, "oldest")],
        "new_gap": [row for row in oldest_rows if due(row, "new_gap") and (row["new"] or row["missing_source"])],
    }
    budgets = {"hot": trim_budget // 2, "oldest": trim_budget * 3 // 10}
    budgets["new_gap"] = trim_budget - sum(budgets.values())
    chosen = set()
    used = dict.fromkeys(queues, 0)
    picked = {lane: deque() for lane in queues}

    def allocate(lane, limit):
        for row in queues[lane]:
            if len(chosen) >= max_series:
                break
            if row["id"] not in chosen and row["cost"] <= limit:
                chosen.add(row["id"])
                picked[lane].append({**row, "lane": lane})
                used[lane] += row["cost"]
                limit -= row["cost"]
        return limit

    if gap_order is not None:
        # Use the entire batch for the highest priority due gaps first.
        queues["new_gap"] = sorted((row for row in candidates if row["id"] in gap_order
                                    and due(row, "new_gap") and not gap_order[row["id"]][0]),
                                   key=lambda row: (*gap_order[row["id"]], *oldest(row)))
        budgets = {"hot": 0, "oldest": 0, "new_gap": trim_budget}
        if sku_gaps:
            def by_sku(row):
                selected, total = sku_gaps[row["id"]]
                # Selected SKU link repairs take precedence. Sealed high bands
                # rank core before common filters. Preserve age for ties and legacy gaps.
                band = total // 1000 if total >= 500000 else 0
                return (not selected, -band, *oldest(row)[:2], -selected, -total, int(row["id"]))

            # Reserve room for normal series catch-up. Reuse spare capacity
            # when either queue is short. Keep the same per-source limits.
            ordinary = queues["new_gap"]
            links = sorted((r for r in candidates if r["id"] in sku_gaps and due(r, "new_gap")), key=by_sku)
            queues["new_gap"] = [r for r in links if sku_gaps[r["id"]][0]]
            allocate("new_gap", trim_budget)
            queues["new_gap"] = links
            allocate("new_gap", max(0, (trim_budget + 1) // 2 - used["new_gap"]))
            queues["new_gap"] = ordinary + links
    for lane in ("new_gap", "hot", "oldest"):
        allocate(lane, budgets[lane] - used[lane])
    remaining = trim_budget - sum(used.values())
    overflow_lanes = ("hot", "new_gap", "oldest") if gap_order is not None else ("oldest", "new_gap", "hot")
    for lane in overflow_lanes:
        remaining = allocate(lane, remaining)
    selected = []
    while any(picked.values()):
        for lane in ("hot", "oldest", "new_gap"):
            if picked[lane]:
                selected.append(picked[lane].popleft())
    targets = [row["target"] for row in selected]
    if source == "yiche":
        targets = {target["url"]: {key: value for key, value in target.items() if key != "url"} for target in targets}
    return targets, {
        "source": source, "as_of": today.isoformat(), "rankings_used": list(effective_ranks),
        "budget": trim_budget, "reserved_estimated_trims": budgets,
        "selected_estimated_trims": used, "estimated_trims_unused": remaining, "selected": selected,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evidence", type=Path, required=True, help="one source catalog plus saved rank lists")
    parser.add_argument("--output", type=Path, required=True, help="new directory; refuses to overwrite")
    parser.add_argument("--as-of", type=date.fromisoformat, required=True)
    parser.add_argument("--trim-budget", type=int, default=30)
    args = parser.parse_args()
    try:
        with args.evidence.open("rb") as stream:
            raw = stream.read(8 * 1024 * 1024 + 1)
        if len(raw) > 8 * 1024 * 1024:
            raise ValueError("evidence exceeds size limit")
        document = json.loads(raw)
        targets, report = plan(document, args.as_of, args.trim_budget)
        report["ranking_snapshots"] = {kind: {key: value for key, value in item.items() if key != "ranks"}
                                       for kind, item in document.get("rankings", {}).items()
                                       if kind in report["rankings_used"]}
        if not targets:
            raise ValueError("no due targets fit the budget")
        payload = (json.dumps(targets, ensure_ascii=False, indent=2) + "\n").encode()
        if len(payload) > 65536:
            raise ValueError("target manifest exceeds collector limit")
        report.update(evidence_sha256=hashlib.sha256(raw).hexdigest(),
                      targets_sha256=hashlib.sha256(payload).hexdigest())
        args.output.mkdir(mode=0o700)
        with (args.output / "decision.json").open("x", encoding="utf-8") as stream:
            json.dump(report, stream, ensure_ascii=False, indent=2)
        with (args.output / "targets.json").open("xb") as stream:
            stream.write(payload)
    except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    os.umask(0o077)
    main()
