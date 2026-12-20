"""Rebuild dated equipment markers for archives predating per-item status retention."""
import argparse
from datetime import datetime
import hashlib
import json
from pathlib import Path

from .market_updates import equipment_groups, update


def include_entity(data, manifests, path, observed):
    """Add only native, named subitems from a dated public Dongchedi response."""
    datetime.strptime(observed, "%Y%m%dT%H%M%SZ")
    raw = path.read_bytes()
    response = json.loads(raw)
    if response.get("status") != "success":
        raise ValueError("invalid entity response")
    payload = response["data"]
    tag = "dcd-web-" + observed
    manifests[tag] = hashlib.sha256(raw).hexdigest()
    seen = set()
    for car in payload["car_info"]:
        native = str(car["car_id"])
        info = car["info"]
        brand = info.get("sub_brand_name", {}).get("value", "")
        if brand == "特斯拉中国":
            brand = "特斯拉"
        parts = ["懂车帝", native, brand, car["series_name"], str(car["car_year"])]
        if (not all(p and "|" not in p for p in parts) or not native.isdecimal()
                or native in seen or not parts[-1].isdecimal()):
            raise ValueError("missing or ambiguous native trim")
        seen.add(native)
        row = {}
        for prop in payload["properties"]:
            if prop.get("type") != 3 or not prop.get("text"):
                continue
            for sub in prop.get("sub_list") or []:
                if not sub.get("text"):
                    continue
                name = str(prop["text"]).strip() + " - " + str(sub["text"]).strip()
                status = info.get(sub["key"], {}).get("value")
                if status:
                    row[name] = status
        groups = data.setdefault("|".join(parts), {}).setdefault("equipment", {})
        for name, items in equipment_groups(row).items():
            if name not in groups or groups[name][0][-16:] < observed:
                groups[name] = [tag, *items]



def autohome_compute(data):
    """Keep the two independently marked hardware rows, keyed by native trim."""
    import re

    result = json.loads(data)["result"]
    series = result["bread"]["seriesname"]
    labels = {t["titleid"]: t["itemname"] for group in result["titlelist"] for t in group["items"]
              if t["itemname"] in ("辅助驾驶芯片", "芯片总算力")}
    records = {}
    for car in result["datalist"]:
        native = str(car["specid"])
        year = re.match(r"^(20\d\d)款", car["specname"])
        if not year or not re.fullmatch(r"[1-9]\d{0,11}", native):
            continue
        parts = {}
        for field in car["paramconflist"]:
            key = labels.get(field.get("titleid"))
            if not key:
                continue
            values = []
            for choice in field.get("sublist") or []:
                mark, term = choice.get("value"), str(choice.get("name") or "").strip()
                if mark not in ("●", "○") or not term or len(term) > 72 or "|" in term:
                    continue
                if key == "芯片总算力" and not re.fullmatch(r"\d+(?:\.\d+)?\s*TOPS", term, re.I):
                    continue
                values.append(mark + " " + term)
            parts[key] = "|".join(values)
        tops = parts.get("芯片总算力", "")
        if "●" in tops and "○" in tops:
            if native in records:
                raise ValueError("duplicate native trim")
            records[native] = {"series": series, "year": year[1], "price": car["minprice"],
                               "name": car["specname"], "chip": parts.get("辅助驾驶芯片", ""), "tops": tops}
    return records

def selected_readings(bundles, selected):
    """Replay raw bundles for the provider keys and disputed fields in a Pages audit."""
    data, digests = {}, {}
    for bundle in sorted(bundles):
        tag = bundle.name
        if tag in digests:
            raise ValueError("duplicate batch")
        update(data, bundle, tag)
        digests[tag] = hashlib.sha256((bundle / "aws-raw-manifest.json").read_bytes()).hexdigest()
    records, used, unselected = {}, set(), {}
    for key, fields in sorted(selected.items()):
        readings = data.get(key, {}).get("trimReadings", {})
        missing = data.get(key, {}).get("unselected")
        if missing:
            tag, title, price, choices = missing
            matched = {k: v for k, v in choices.items() if k in fields and k not in readings}
            if matched:
                unselected[key] = [tag, title, price, matched]
                used.add(tag)
        for field in sorted(fields):
            if field in readings:
                records.setdefault(key, {})[field] = readings[field]
                used.add(readings[field][0])
    output = {"manifests": {tag: digests[tag] for tag in sorted(used)}, "records": records}
    if unselected:
        output["unselected"] = unselected
    return output


def build(bundles, entity=None, observed=None):
    data = {}
    manifests = {}
    for bundle in sorted(bundles):
        update(data, bundle, bundle.name)
        manifests[bundle.name] = hashlib.sha256((bundle / "aws-raw-manifest.json").read_bytes()).hexdigest()
    if entity:
        include_entity(data, manifests, entity, observed)
    # The snapshot is a supplement to names already present in the archive.
    records = {}
    for key, facts in data.items():
        entries = {field: values for field, values in facts.get("equipment", {}).items()
                   if values[2] or len(values[1]) > 1}
        if entries:
            records[key] = entries
    # Intern identical sets across trims to keep the frontend asset small.
    indexes = {}
    compact_records = {}
    for key, fields in sorted(records.items()):
        groups = {}
        for field, (tag, standard, optional) in sorted(fields.items()):
            pattern = field, tuple(standard), tuple(optional)
            groups.setdefault(tag, []).append(indexes.setdefault(pattern, len(indexes)))
        compact_records[key] = groups
    return {"manifests": manifests, "patterns": list(indexes), "records": compact_records}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--reading-fields", type=Path,
                        help="emit only the trimReadings supplement for a JSON object of provider keys to fields")
    parser.add_argument("--entity", type=Path)
    parser.add_argument("--observed", help="UTC observation timestamp of the public entity response")
    args = parser.parse_args()
    if args.reading_fields:
        selected = json.loads(args.reading_fields.read_bytes())
        readings = selected_readings(args.root.glob("aws-raw-*"), selected)
        if not readings["records"] and not readings.get("unselected"):
            raise ValueError("no verified readings for selected fields")
        args.output.write_text(json.dumps(readings, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        raise SystemExit(0)
    if bool(args.entity) != bool(args.observed):
        parser.error("--entity and --observed must be supplied together")
    snapshot = build(args.root.glob("aws-raw-*"), args.entity, args.observed)
    if not snapshot["records"]:
        raise ValueError("empty equipment snapshot")

    def compact(obj):
        return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    patterns = ",\n".join(map(compact, snapshot["patterns"]))
    rows = [compact(key) + ":" + compact(value) for key, value in snapshot["records"].items()]
    args.output.write_bytes(('{"manifests":' + compact(snapshot["manifests"]) +
                             ',"patterns":[\n' + patterns + '],\n"records":{\n' +
                             ",\n".join(rows) + "\n}}\n").encode())
    print(len(snapshot["manifests"]), "batches,", len(rows), "trims,", args.output.stat().st_size, "bytes")
