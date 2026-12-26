"""Project complete saved MIIT vehicle-model searches to UTF-8 JSON on stdout."""
import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import re
import sys
from urllib.parse import quote_plus


# Source: https://yhgscx.miit.gov.cn/fuel-consumption-web/
# Save the unmodified responses to POST
# https://yhgscx.miit.gov.cn/fuel-consumption-center/fuel-consumption-center/fcSearchCtr/queryNewList
# with JSON {"vehicleModel":"<model code>","currentPage":1,"pageSize":10}.
# Increment currentPage through info.pages. Supply --model CODE=PATH once per
# page, and --observed-on YYYY-MM-DD. The digest identifies the supplied page,
# not its origin. This converter does not contact the service or publish files.
MAX_BYTES = 8 * 1024 * 1024


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _unique(pairs):
    result = {}
    for key, value in pairs:
        _require(key not in result, "duplicate JSON key")
        result[key] = value
    return result


def _invalid_number(_):
    raise ValueError("non-finite JSON number")


def _date(value):
    _require(isinstance(value, str) and date.fromisoformat(value).isoformat() == value, "expected YYYY-MM-DD")
    return value


def _page(model, raw):
    _require(isinstance(model, str) and re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{2,39}", model),
             "expected a vehicleModel code")
    _require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_BYTES, "invalid response size or type")
    data = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique, parse_constant=_invalid_number)
    _require(isinstance(data, dict) and type(data.get("result")) is int and data["result"] == 200,
             "unsuccessful MIIT response")
    info = data.get("info")
    keys = ("currentPage", "pageSize", "size", "totalSize", "pages")
    _require(isinstance(info, dict) and all(type(info.get(k)) is int and info[k] > 0 for k in keys),
             "missing or empty pagination")
    current, limit, size, total, pages = (info[k] for k in keys)
    rows = info.get("list")
    _require(current <= pages == (total + limit - 1) // limit and isinstance(rows, list)
             and size == len(rows) == min(limit, total - (current - 1) * limit), "inconsistent pagination")
    _require(all(isinstance(row, dict) and row.get("vehicleModel") == model for row in rows),
             "response does not match queried vehicleModel")
    return current, (limit, total, pages), rows, sha256(raw).hexdigest()


def _label(row, digest, observed_on):
    # Reject malformed published records: silently dropping one can turn an
    # ambiguous model or wheel configuration into a false unique match.
    def field(name, pattern):
        value = row.get(name)
        _require(isinstance(value, str) and value.isprintable() and value == value.strip()
                 and re.fullmatch(pattern, value), f"invalid label field {name}")
        return value

    _require(row.get("energyType") == "8" and row.get("synthesisFuelConsumption") in (None, ""),
             "conflicting fuel type")
    issued = _date(row.get("enableDate"))
    _require(issued <= observed_on, "enableDate after observation")
    brand = field("vehicleBrand", r"[^<>|]{1,63}牌")
    series = field("usualName", r"[^<>|]{1,128}")
    _require(series.lower() not in {"none", "null", "n/a", "未知", "待查", "暂无", "-", "—"}, "missing series")
    power = field("driveMotorPeakPower", r"[1-9][0-9]{0,3}(?:\.[0-9]+)?(?:/[1-9][0-9]{0,3}(?:\.[0-9]+)?)*")
    consumption = field("electricEnergyConsumption", r"[1-9][0-9]{0,2}(?:\.[0-9]+)?")
    curb = field("completeVehicleQuality", r"[1-9][0-9]{2,4}")
    gross = field("maximumTotalDesignMass", r"[1-9][0-9]{2,4}")
    _require(int(curb) < int(gross), "invalid mass pair")
    return dict(model=row["vehicleModel"], brand=brand, series=series,
                rangeKm=field("drivingRange", r"[1-9][0-9]{1,3}"), power=power, curb=curb, gross=gross,
                consumption=consumption, issued=issued, batch=field("announcementBatch", r"[1-9][0-9]{0,4}"),
                number=field("recordNumber", r"[A-Z]{1,5}[0-9]{5,32}"), sha256=digest)


def build_energy_labels(responses, *, observed_on):
    """Consume (query model, original response bytes) pairs, including every page."""
    _date(observed_on)
    models = {}
    pagination = {}
    for model, raw in responses:
        current, spec, rows, digest = _page(model, raw)
        _require(pagination.setdefault(model, spec) == spec, "pagination changed between pages")
        pages = models.setdefault(model, {})
        _require(current not in pages, "duplicate page")
        pages[current] = (rows, digest)
    _require(models and all(len(pages) == pagination[model][2] for model, pages in models.items()),
             "incomplete vehicleModel search")
    records = []
    numbers = set()
    for model, pages in sorted(models.items()):
        before = len(records)
        for _, (rows, digest) in sorted(pages.items()):
            for row in rows:
                _require(all(isinstance(row.get(k), str) and re.fullmatch(r"[0-9]+", row[k])
                             for k in ("reportType", "reportStatus")), "invalid report type or status")
                if row["reportType"] != "3" or row["reportStatus"] != "2" or row.get("abandonTime"):
                    continue
                record = _label(row, digest, observed_on)
                _require(record["number"] not in numbers, "duplicate recordNumber")
                numbers.add(record["number"])
                records.append(record)
        _require(len(records) > before, "no published battery-electric labels for query")
    return {"version": 1, "observedOn": observed_on, "records": records}


def _local_input(argument):
    model, separator, name = argument.partition("=")
    _require(separator and name and not name.replace("\\", "/").startswith("//") and "://" not in name,
             "expected CODE=LOCAL_PATH")
    path = Path(name)
    _require(path.is_file() and not path.is_symlink(), "invalid local response file")
    with path.open("rb") as stream:
        return model, stream.read(MAX_BYTES + 1)


def sales_references(payload, observed_on):
    """Keep exact-name CPP search evidence separate from the regulatory records.

    Publicity/CDataPassAndComm form fields: start=0, size=2, extData=sales name.
    Project only the exact name, curb mass, identifier and update date; retain
    the digest of the original public response and the public search URL.
    """
    _require(payload.get("version") == 1 and payload.get("observedOn") == observed_on,
             "sales survey date mismatch")
    result = []
    for row in payload["records"]:
        name = row["name"]
        _require(isinstance(name, str) and name.isprintable() and 0 < len(name) <= 96
                 and row["url"] == "https://www.auto-cpp.com/Publicity/Index?search=" + quote_plus(name)
                 and re.fullmatch(r"88\.186\.1/CPP\.V\.[A-Z0-9]+\.[A-Z0-9]+", row["number"])
                 and re.fullmatch("[a-f0-9]{64}", row["sha256"])
                 and re.fullmatch("[1-9][0-9]{2,3}", row["curb"])
                 and _date(row["date"]) <= observed_on, "invalid sales record")
        result.append({key: row[key] for key in ("name", "curb", "number", "date", "url", "sha256")})
    _require(len(set(r["name"] for r in result)) == len(result), "duplicate sales record")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, action="append", metavar="CODE=PATH")
    parser.add_argument("--sales", type=Path, help="optional, separately checked sales-name observations")
    parser.add_argument("--observed-on", required=True, metavar="YYYY-MM-DD")
    args = parser.parse_args()
    try:
        output = build_energy_labels(map(_local_input, args.model), observed_on=args.observed_on)
        if args.sales:
            _, raw = _local_input("CPP=" + str(args.sales))
            _require(len(raw) <= MAX_BYTES, "oversized sales observations")
            output["sales"] = sales_references(json.loads(raw, object_pairs_hook=_unique), args.observed_on)
    except (OSError, ValueError, RecursionError, KeyError, TypeError, AttributeError) as error:
        parser.error(str(error))
    sys.stdout.buffer.write((json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n").encode())


if __name__ == "__main__":
    main()
