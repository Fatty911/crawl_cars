"""China-only public parameter observations. Keep raw SKU rows and source IDs intact."""
from __future__ import annotations

from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
import time
import unicodedata

from . import pcauto_features

RADIUS = "最小转弯半径(m)"
DRAG = "风阻系数(Cd)"
COST = "6万公里保养总成本预估(元)"
BOOT = "前备厢容积(L)"
BOUNDS = {RADIUS: (2, 15), DRAG: (0.1, 1.5), COST: (0, 1000000), BOOT: (0, 2000)}
ALIASES = {
    RADIUS: (RADIUS, "最小转弯半径", "最小转弯半径_m_", "最小转弯半径[米]"),
    DRAG: (DRAG, "风阻系数", "风阻系数_Cd_"),
    COST: (COST, "6万公里保养总成本预估", "6万公里保养总成本预估_元_"),
    BOOT: (BOOT, "前部行李舱容积(L)", "前备箱容积(L)"),
}
API = "https://www.dongchedi.com/motor/car_page/v4/get_entity_json/?car_id_list="
PAGE = "https://www.dongchedi.com/auto/params-carIds-"
TABLE = "https://www.dongchedi.com/motor/car_page/v1/get_entity/?car_id_list="
NATIVE = r"[1-9][0-9]{0,11}"
ASSET = "data/metric-observations.json"
SOURCES = ("懂车帝", "太平洋汽车")


def clean(text):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(text or ""))).lower()


def edition(series, year, name, price):
    series, year, label = clean(series), clean(year).removesuffix("款"), clean(name)
    if not series or not re.fullmatch(r"20[0-9]{2}", year):
        return None
    label = label.removeprefix(series)
    prefix = re.match(r"^((?:20)?[0-9]{2})款", label)
    if prefix:
        if not year.endswith(prefix[1]):
            return None
        label = label[prefix.end():]
    # The entity response repeats the MSRP in the header and in properties,
    # sometimes with a different number of decimal places.
    amounts = set()
    for part in clean(price).split("|"):
        amount = re.sub(r"^(?:汽车之家|懂车帝|易车):", "", part)
        match = re.fullmatch(r"([1-9]\d{0,3}(?:\.\d{1,5})?)(?:万元?)?", amount)
        if not match:
            return None
        amounts.add(Decimal(match[1]))
    if not label or "|" in label or len(amounts) != 1:
        return None
    return series, year, label, format(amounts.pop().normalize(), "f")


def missing(row):
    return {key for key, labels in ALIASES.items() if all(
        str(row.get(k, "") if row.get(k) is not None else "").strip()
        in ("", "-", "—", "未知", "待查", "暂无", "未提供", "未公布", "N/A") for k in labels)}


def gap_index(rows, *, include_complete=False):
    """Scan the complete raw baseline, including inactive and unlinked trims."""
    index = defaultdict(set)
    for row in rows:
        key = edition(row.get("车系"), row.get("年款"), row.get("车型名称"), row.get("官方指导价"))
        if key:
            index[key].update(missing(row))
    return {k: fields for k, fields in index.items() if fields or include_complete}


def _scalar(field, value):
    if isinstance(value, bool):
        return None
    v = str(value).strip()
    match = re.fullmatch(r"(\d{1,7}(?:\.\d{1,6})?)\s*" +
                         {RADIUS: r"(?:m|米)?", DRAG: r"(?:cd)?", COST: r"元?", BOOT: r"(?:L|升)?"}[field], v, re.I)
    lo, hi = BOUNDS[field]
    if match and lo <= float(match[1]) <= hi:
        return format(Decimal(match[1]).normalize(), "f")
    return None


def parse_entity(data, ids, digest):
    """Use the declared entity keys, never a positional join or a model's open_url."""
    fields = {label: k for k, aliases in ALIASES.items() for label in aliases}
    owners = Counter(str(car.get("car_id")) for car in data["car_info"])
    props = [(p.get("key"), fields[p["text"]]) for p in data["properties"]
             if p.get("key") and p.get("text") in fields and not p.get("sub_list")]
    url = API + ",".join(ids)
    results = []
    for car in data["car_info"]:
        native = str(car.get("car_id"))
        sid = str(car.get("series_id"))
        key = edition(car.get("series_name"), car.get("car_year"), car.get("car_name"), car.get("official_price"))
        if not key or native not in ids or owners[native] != 1 or not re.fullmatch(NATIVE, sid):
            continue
        values = defaultdict(set)
        for source_key, field in props:
            entry = car["info"].get(source_key)
            reading = _scalar(field, entry.get("value")) if isinstance(entry, dict) else None
            if reading is not None:
                values[field].add(reading)
        results.append(dict(source="懂车帝", id=native, seriesId=sid, series=car["series_name"],
                            year=key[1], name=car["car_name"], price=key[3], url=url, sha256=digest,
                            values={k: next(iter(v)) for k, v in values.items() if len(v) == 1},
                            dimensions={}))
    return results


def fetch_public(url):
    """Transport for PCauto inside the caller's existing network policy."""
    import requests
    if not re.fullmatch(r"https://price\.pcauto\.com\.cn/(?:sg?[1-9]\d{0,9}/config\.html)?", url):
        raise ValueError("unexpected parameter URL")
    with requests.get(url, timeout=(4, 10), stream=True, allow_redirects=False) as response:
        if response.status_code in (403, 429):
            raise PermissionError("source declined collection")
        if response.status_code != 200:
            raise ValueError("comparison HTTP status " + str(response.status_code))
        body = bytearray()
        for chunk in response.iter_content(65536):
            body.extend(chunk)
            if len(body) > 16 * 1024 * 1024:
                raise ValueError("comparison response too large")
        return bytes(body)


def catalogue_index(catalogue):
    choices = defaultdict(set)
    for name, native in catalogue.items():
        choices[clean(name)].add(native)
    return {k: next(iter(v)) for k, v in choices.items() if len(v) == 1}


def restrict(records, needs):
    """Keep requested measurements and same-edition features. Do not guess between trims."""
    keyed = [(r, edition(r["series"], r["year"], r["name"], r["price"])) for r in records]
    owners = defaultdict(set)
    for r, key in keyed:
        owners[key].add((r["source"], r["id"]))
    accepted = []
    for r, key in keyed:
        if key not in needs or len(owners[key]) != 1:
            continue
        values = {k: v for k, v in r["values"].items() if k in needs[key]}
        # Numeric-only records keep their original schema. A profile can
        # accompany feature evidence, never create a record on its own.
        entry = {k: v for k, v in r.items() if k != "profile"}
        if "features" in r:
            if r["source"] != "太平洋汽车":
                raise ValueError("unexpected feature source")
            pcauto_features.validate(r["features"])
            if r.get("profile"):
                pcauto_features.validate_profile(r["profile"])
                entry["profile"] = dict(r["profile"])
        if values or r.get("features"):
            accepted.append({**entry, "values": values})
    return accepted


def active_supplement(rows, batches, *, fetch=fetch_public, deadline=None):
    """The same approved series only, with no new trim discovery or dealer calls."""
    from . import pcauto_specs as pc
    import requests
    now = datetime.now(timezone.utc).date().isoformat()
    counts = Counter()
    evidence = []
    for batch in batches:
        for audit in batch.get("comparison_audit", []):
            channel = "table" if audit.get("table") else "page"
            counts[channel + "Attempts"] += 1
            counts[channel + "_" + audit["status"]] += 1
            counts["pageFields"] += audit["fields"]
            counts["pageRadii"] += audit["radii"]
            counts["dimensionReadings"] += audit.get("axes", 0)
            counts["unmatchedTrims"] += audit.get("unmatched", 0)
        evidence.extend(batch.get("comparison_records", []))
    # Request the very same numeric gaps. An already downloaded page may
    # contain other approved trims, but never request another year for them.
    approved = gap_index(rows, include_complete=True)
    gaps = {k: fields for k, fields in approved.items() if fields}
    requested = {key[0] for key in gaps}
    counts["trims"] = len(rows)
    counts["gapTrims"] = len(gaps)
    if requested:
        directory = {}
        try:
            if deadline is None or time.monotonic() < deadline:
                directory = catalogue_index(pc.catalog(fetch))
        except (OSError, ValueError, requests.RequestException):
            counts["directoryErrors"] += 1
        archived = []
        for name in sorted(requested):
            if deadline is not None and time.monotonic() >= deadline:
                counts["budgetExhausted"] = 1
                break
            if name not in directory:
                counts["unmatchedSeries"] += 1
                continue
            counts["pcAttempts"] += 1
            try:
                series_id = directory[name]
                body = fetch(f"{pc.ROOT}sg{series_id}/config.html")
                parsed = pc.parse_series(body, series_id, read_cell=pcauto_features.read_profile)
                counts["pcValidTables"] += 1
                wanted = {k: v for k, v in approved.items() if k[0] == name}
                evidence.extend(restrict(parsed, wanted))
                absent_years = {k[1] for k in wanted if k in gaps} - {r["year"] for r in parsed}
                if absent_years:
                    for year, ref in pc.year_pages(body, series_id).items():
                        if year in absent_years:
                            archived.append((year, series_id, ref, name))
            except PermissionError:
                counts["pcLimited"] += 1
                break
            except (OSError, ValueError, requests.RequestException):
                counts["pcErrors"] += 1
                if counts["pcErrors"] >= 3:
                    break
        # Current tables first. Spend only the remaining request/time budget
        # on historical editions of those same selected trims.
        for year, series_id, ref, name in sorted(archived, reverse=True):
            if counts["pcLimited"] or counts["pcErrors"] >= 3:
                break
            if counts["pcAttempts"] >= 30 or (deadline is not None and time.monotonic() >= deadline):
                counts["budgetExhausted"] = 1
                break
            counts["pcAttempts"] += 1
            try:
                past = pc.fetch_year(fetch, series_id, ref, year, read_cell=pcauto_features.read_profile)
                counts["pcValidTables"] += 1
                counts["pcYearTables"] += 1
                evidence.extend(restrict(past, {k: v for k, v in approved.items() if k[:2] == (name, year)}))
            except PermissionError:
                counts["pcLimited"] += 1
            except (OSError, ValueError, requests.RequestException):
                counts["pcErrors"] += 1
    counts["pcTrims"] = sum(x["source"] == "太平洋汽车" and bool(x["values"]) for x in evidence)
    counts["pcFeatureTrims"] = sum(bool(x.get("features")) for x in evidence)
    counts["pcFeatureFields"] = sum(len(x.get("features", {})) for x in evidence)
    counts["pcProfileTrims"] = sum(bool(x.get("profile")) for x in evidence)
    counts["pcProfileFields"] = sum(len(x.get("profile", {})) for x in evidence)
    return {"schema": 1, "records": [dict(x, observedOn=now) for x in evidence],
            "collection": dict(counts)}
