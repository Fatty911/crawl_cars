"""Rebuild dated equipment markers for archives predating per-item status retention."""
import argparse
from datetime import datetime
import hashlib
import json
import re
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

SENSOR_FIELDS = ("摄像头数量", "毫米波雷达数量", "超声波雷达数量")


def trim_anchors(entries):
    """Keep only single-valued identity checks; no inference from model names."""
    values = {}
    for name, raw, _ in entries:
        if not isinstance(raw, str):
            continue
        if name == "长*宽*高(mm)" and re.fullmatch(r"[1-9]\d{3}\*[1-9]\d{3}\*[1-9]\d{3}", raw):
            values.setdefault("长(mm)", set()).add(raw.split("*")[0])
        elif name in ("轴距(mm)", "整备质量(kg)") and re.fullmatch(r"[1-9]\d{2,3}", raw):
            values.setdefault(name, set()).add(raw)
        elif name == "能源类型" and raw in {"汽油", "柴油", "油电混合", "纯电动", "增程式", "插电式混合动力"}:
            values.setdefault(name, set()).add(raw)
    return {k: next(iter(v)) for k, v in values.items() if len(v) == 1}


def historical_trim_tables(samples, targets):
    """Project only named, explicitly selected numeric subitems from a year response."""
    fields = {"摄像头数量": "个", "车内摄像头数量": "个", "车外摄像头数量": "个",
              "毫米波雷达数量": "个", "超声波雷达数量": "个", "激光雷达数量": "个", "扬声器数量": "喇叭"}
    seen, output = set(), []
    for sample in samples:
        series_id, year = sample["id"], sample["year"]
        target = targets[series_id]
        if (sample.get("status") != 200 or sample.get("error") or not re.fullmatch("20[0-9]{2}", year)
                or not re.fullmatch(r"[1-9][0-9]{0,9}", series_id)
                or sample["actual"] != target["series"] or sample["series"] != target["series"]
                or str(target["car_id"]) != series_id or target["target_type"] != "current"
                or not re.fullmatch("[0-9a-f]{64}", sample["sha256"])
                or not 0 < sample["found"] == len(sample["trims"]) <= 30):
            raise ValueError("incomplete or inconsistent historical response")
        table = dict(brand=target["brand"], series=target["series"], seriesId=series_id, year=year,
                     checked=sample["at"], sha256=sample["sha256"], trims=[])
        for uid, name, price, entries in sample["trims"]:
            if (not re.fullmatch("[1-9][0-9]{0,11}", uid) or uid in seen
                    or not name.startswith(year + "款 ") or not 1 < len(name) < 120
                    or not re.fullmatch(r"[1-9][0-9]{0,3}(?:\.[0-9]+)?万", price)):
                raise ValueError("ambiguous trim identity")
            seen.add(uid)
            counts, present = {}, set()
            for field, _, parts in entries:
                if field not in fields or not parts:
                    continue
                if field in present:
                    raise ValueError("repeated historical count")
                present.add(field)
                grades = [[], []]
                for label, mark in parts:
                    if mark in {"-", "—", "－"}:
                        continue
                    number = re.fullmatch(r"([1-9]|[1-7]\d)" + fields[field], str(label))
                    if not number or mark not in {"●", "○"}:
                        break
                    grades[int(mark == "○")].append(number[1])
                else:
                    primary, optional = grades
                    if len(primary) == 1 and len(set(primary + optional)) == 1 + len(optional):
                        counts[field] = primary + optional
            trim = dict(id=uid, name=name, price=price, counts=counts)
            anchors = trim_anchors(entries)
            if anchors:
                trim["anchors"] = anchors
            table["trims"].append(trim)
        output.append(table)
    return output


def archived_sensor_counts(root, wanted):
    """Read the tracked AutoHome table columns as JSON, never as executable JS."""
    manifest = json.loads((root / "target_manifest.json").read_bytes())
    readings, seen = {}, set()
    for path in sorted((root / "json").iterdir()):
        series_id = path.name
        if not re.fullmatch(r"[1-9]\d{0,9}", series_id):
            continue
        target = manifest.get(series_id, {})
        if (target.get("target_type") != "current" or str(target.get("car_id")) != series_id
                or target.get("cache_key") != series_id or not target.get("brand") or not target.get("series")):
            continue
        raw = path.read_bytes()
        match = re.fullmatch(r"var config = (.+?);var option = (.+?);var bag = \{\};", raw.decode("utf8").strip())
        if not match:
            continue
        columns = {}
        for encoded, group, key in zip(match.groups(), ("param", "config"), ("paramitems", "configitems")):
            obj = json.loads(encoded)
            if obj["returncode"] != 0:
                raise ValueError("unsuccessful configuration response")
            for block in obj["result"][group + "typeitems"]:
                for item in block[key]:
                    field = item["name"]
                    if field in ("车款ID", "车型名称", "年款", "厂商指导价(元)", *SENSOR_FIELDS):
                        if field in columns:
                            raise ValueError("ambiguous AutoHome columns")
                        columns[field] = [v["value"] for v in item["valueitems"]]
        ids = columns.get("车款ID", [])
        if not all(len(c) == len(ids) for c in columns.values()):
            raise ValueError("inconsistent AutoHome column lengths")
        for index, uid in enumerate(ids):
            if uid not in wanted:
                continue
            if uid in seen:
                readings.pop(uid, None)
                continue
            seen.add(uid)
            if not all(k in columns for k in ("车型名称", "年款", "厂商指导价(元)")):
                continue
            name, year, price = (columns[k][index] for k in ("车型名称", "年款", "厂商指导价(元)"))
            if not (re.fullmatch(r"[1-9]\d{0,11}", uid) and re.fullmatch("20[0-9]{2}", year)
                    and year + "款" in name and re.fullmatch(r"[1-9]\d{0,3}(?:\.\d+)?万", price)):
                continue
            counts = {}
            for field in SENSOR_FIELDS:
                if field not in columns:
                    continue
                value = re.fullmatch(r"([1-9]|[1-7]\d)个", str(columns[field][index]))
                if value:
                    counts[field] = value[1]
            if counts:
                readings[uid] = dict(sha256=hashlib.sha256(raw).hexdigest(), seriesId=series_id,
                                     brand=target["brand"], series=target["series"],
                                     year=year, name=name, price=price, counts=counts)
    return readings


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
    parser.add_argument("--autohome-ids", type=Path, help="extract only archived counts for these AutoHome trim IDs")
    parser.add_argument("--historical-tables", type=Path, help="project verified per-year AutoHome subitems")
    args = parser.parse_args()
    if args.historical_tables:
        if args.autohome_ids or args.entity or args.observed or args.reading_fields:
            parser.error("use a single evidence source")
        data = historical_trim_tables(json.loads(args.historical_tables.read_bytes()),
                                      json.loads((args.root / "target_manifest.json").read_bytes()))
        args.output.write_text(json.dumps(data, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        raise SystemExit(0)
    if args.autohome_ids:
        if args.entity or args.observed or args.reading_fields:
            parser.error("use a single evidence source")
        selected = json.loads(args.autohome_ids.read_bytes())
        result = archived_sensor_counts(args.root, set(selected))
        if not result:
            raise ValueError("empty AutoHome evidence")
        entries = [dict(id=uid, **item) for uid, item in sorted(result.items())]
        args.output.write_text(json.dumps(entries, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        raise SystemExit(0)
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
