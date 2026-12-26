"""Extract reviewable readings from saved public configuration JSON, without fetching it."""
import argparse
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import re
import sys


AUTOHOME = "https://car-web-api.autohome.com.cn/car/param/getParamConf?mode=1&site=1&seriesid="
DONGCHEDI = "https://www.dongchedi.com/motor/car_page/v4/get_entity_json/?car_id_list="
RADAR = "毫米波雷达数量"
INTERIOR = "车内摄像头数量"
ASSIST = "辅助驾驶系统"
KEYLESS = "无钥匙进入功能"
FIELDS = (RADAR, INTERIOR, ASSIST)
MAX_BYTES = 8 * 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "duplicate JSON key or identifier")
        result[key] = value
    return result


def invalid_constant(_):
    raise ValueError("non-finite JSON constant")


def decode(raw):
    require(isinstance(raw, bytes) and 0 < len(raw) <= MAX_BYTES, "invalid response size or type")
    value = json.loads(raw.decode("utf-8"), object_pairs_hook=unique, parse_constant=invalid_constant)
    require(isinstance(value, dict), "expected response object")
    return value


def objects(items):
    require(isinstance(items, list) and all(isinstance(i, dict) for i in items), "expected object list")
    return items


def identifier(value):
    require(re.fullmatch(r"[1-9][0-9]{0,11}", str(value)), "invalid native identifier")
    return str(value)


def text(value):
    require(isinstance(value, str) and value.strip() == value and 0 < len(value) <= 128
            and value.isprintable() and not re.search(r"[|<>]", value)
            and value.casefold() not in {"待查", "未知", "暂无", "无", "未公布", "未提供", "null", "none", "n/a"},
            "invalid identity or label")
    return value


def price(value):
    require(re.fullmatch(r"[1-9][0-9]{0,3}(?:\.[0-9]{1,4})?万", text(value)), "invalid MSRP")
    return value[:-1]


def year(value):
    require(re.fullmatch(r"20[0-9]{2}", str(value)), "invalid model year")
    return str(value)


def reading_value(field, value):
    if field == KEYLESS:
        require(value in ("驾驶位", "主驾驶位", "主驾", "前排", "全车"), "unknown keyless entry scope")
        return value
    if field == ASSIST:
        require(re.fullmatch(r"\w[\w .+()（）-]*", text(value)) and any(c.isalpha() for c in value),
                "invalid assist name")
        return value
    match = re.fullmatch(r"([1-9]|[1-7][0-9])个?", str(value))
    require(match, "invalid sensor count")
    return match[1]


def graded_reading(label, item):
    parts = objects(item["sublist"])
    if not parts:
        return None
    require(not item.get("itemname"), "mixed scalar and subitem readings")
    values, raw = {"●": [], "○": []}, []
    for part in parts:
        mark, name = part["value"], text(part["name"])
        if mark in ("-", "—", "－"):
            continue
        require(mark in values, "unknown configuration grade")
        values[mark].append(reading_value(label, name))
        raw.append(dict(field=label, titleId=identifier(item["titleid"]), name=name, value=mark))
    if not raw:
        return None
    standard, optional = values["●"], values["○"]
    require(len(standard) == 1 and len(set(standard + optional)) == len(raw), "ambiguous configuration grades")
    return dict(standard=standard[0], optional=optional, graded=True, raw=raw)


def autohome_records(payload, series_id, selected, *, keyless_only=False):
    response = decode(payload)
    require(type(response["returncode"]) is int and response["returncode"] == 0, "Autohome response failed")
    data = response["result"]
    bread = data["bread"]
    require(identifier(bread["seriesid"]) == series_id, "Autohome query mismatch")
    series = text(bread["seriesname"])
    labels = unique((identifier(t["titleid"]), t["itemname"])
                    for g in objects(data["titlelist"]) for t in objects(g["items"]))
    requested = (KEYLESS,) if keyless_only else FIELDS
    relevant = unique((label, key) for key, label in labels.items()
                      if label in (*requested, "车型名称", "厂商指导价(元)"))
    targets = unique((identifier(car["specid"]), car) for car in objects(data["datalist"]))
    require(targets and (selected is None or selected <= targets.keys()), "missing selected spec")
    # A selection must not hide a second spec with the same edition and price.
    unique(((car["specname"], car["minprice"]), native) for native, car in targets.items())
    digest = sha256(payload).hexdigest()
    records = []
    for native, car in targets.items():
        if selected is not None and native not in selected:
            continue
        items = unique((identifier(item["titleid"]), item) for item in objects(car["paramconflist"])
                       if not keyless_only or str(item.get("titleid")) in relevant.values())
        if not keyless_only:
            require(items.keys() == labels.keys(), "Autohome table shape changed")
        fields = {label: items[key] for label, key in relevant.items()}
        spec_name = text(car["specname"])
        match = re.fullmatch(r"(20[0-9]{2})款 (.+)", spec_name)
        require(match, "missing annual spec name")
        annual, name = match[1], text(match[2])
        require(str(car.get("year", 0)) in ("0", annual) and not re.search(r"20[0-9]{2}款", name),
                "conflicting spec year")
        # Some tables put zero in year and supply the real year in the filter list.
        conditions = car.get("condition", [])
        require(isinstance(conditions, list), "invalid spec conditions")
        for tag in conditions:
            if re.fullmatch(r"20[0-9]{2}", str(tag)):
                require(str(tag) == annual, "conflicting spec year condition")
        title, msrp = fields["车型名称"], fields["厂商指导价(元)"]
        require(not title.get("sublist") and not msrp.get("sublist")
                and title["itemname"] == series + " " + spec_name
                and msrp["itemname"] == car["minprice"], "conflicting spec name or price")
        readings = {}
        for field in requested:
            if field in fields:
                reading = graded_reading(field, fields[field])
                if reading:
                    readings[field] = reading
        require(readings, "no graded Autohome readings")
        records.append(dict(source="汽车之家", id=native, seriesId=series_id, series=series,
                            year=annual, name=name, rawName=spec_name, fullName=title["itemname"],
                            price=price(car["minprice"]), rawPrice=car["minprice"],
                            url=AUTOHOME + series_id, sha256=digest, readings=readings))
    return records


def dongchedi_record(payload, expected_id):
    response = decode(payload)
    require(response["status"] == "success", "Dongchedi response failed")
    data = response["data"]
    cars = objects(data["car_info"])
    require(len(cars) == 1 and identifier(cars[0]["car_id"]) == expected_id, "expected one queried trim")
    car = cars[0]
    series, name, annual = text(car["series_name"]), text(car["car_name"]), year(car["car_year"])
    info, msrp = car["info"], car["official_price"]
    require(info["official_price"]["value"] == msrp, "conflicting Dongchedi price")
    readings = {}
    # The entity API can also carry a bare placeholder key. Only a named scalar
    # property whose key agrees with its value is evidence. Total cameras are not cabin cameras.
    for prop in objects(data["properties"]):
        label = prop.get("text")
        if label not in (RADAR, "辅助驾驶操作系统"):
            continue
        key = text(prop["key"])
        field = RADAR if label == RADAR else ASSIST
        require(field not in readings and type(prop["type"]) is int and prop["type"] == 1,
                "ambiguous Dongchedi property")
        value = info[key]["value"]
        standard = reading_value(field, value)
        prefix = "millimeter_wave_radar" if field == RADAR else "driving_assist_op_system"
        require(re.fullmatch(prefix + r"_v[0-9]+_" + re.escape(standard), key), "property key/value mismatch")
        readings[field] = dict(standard=standard, optional=[], graded=False,
                               raw=[dict(field=label, key=key, value=value)])
    require(readings, "no supported Dongchedi readings")
    return dict(source="懂车帝", id=expected_id, seriesId=identifier(car["series_id"]), series=series,
                year=annual, name=name, rawName=name, price=price(msrp), rawPrice=msrp,
                url=DONGCHEDI + expected_id, sha256=sha256(payload).hexdigest(), readings=readings)


def edition(record):
    return tuple(record[k] for k in ("series", "year", "name", "price"))


def build_trim_observations(autohome: bytes, dongchedi: dict[str, bytes] | None = None, *, series_id: str,
                            observed_on: str, select_spec=None, keyless_only=False) -> dict:
    """Project saved responses to a candidate. An input digest does not prove origin."""
    try:
        require(date.fromisoformat(observed_on).isoformat() == observed_on, "expected YYYY-MM-DD")
        if dongchedi is None:
            dongchedi = {}
        require(isinstance(dongchedi, dict), "expected ID to response map")
        if keyless_only:
            require(not dongchedi and select_spec, "keyless extraction needs selected Autohome specs only")
        selected = None
        if select_spec is not None:
            require(isinstance(select_spec, (list, tuple)) and select_spec, "expected selected spec IDs")
            selected = {identifier(i) for i in select_spec}
            require(len(selected) == len(select_spec), "duplicate selected spec")
        primary = autohome_records(autohome, identifier(series_id), selected, keyless_only=keyless_only)
        index = unique((edition(r), r["id"]) for r in primary)
        peers = [dongchedi_record(payload, identifier(k)) for k, payload in dongchedi.items()]
        require(len({r["seriesId"] for r in peers}) <= 1, "multiple Dongchedi series")
        require(len({r["id"] for r in peers}) == len(peers), "duplicate Dongchedi ID")
        require(len({edition(r) for r in peers}) == len(peers)
                and all(edition(r) in index for r in peers), "ambiguous or conflicting edition")
        return dict(version=1, observedOn=observed_on, records=primary + peers)
    except (KeyError, TypeError, RecursionError) as error:
        raise ValueError("invalid response schema or identity") from error


def local_bytes(path):
    require(not str(path).replace("\\", "/").startswith("//") and "://" not in str(path),
            "expected a local response file")
    file = Path(path)
    require(not file.is_symlink() and file.is_file() and file.stat().st_size <= MAX_BYTES, "invalid input file")
    return file.read_bytes()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--autohome", required=True)
    parser.add_argument("--series-id", required=True)
    parser.add_argument("--select-spec", action="append", metavar="SPEC_ID", required=True)
    parser.add_argument("--keyless-only", action="store_true", help="only explicitly graded Autohome entry scopes")
    parser.add_argument("--dongchedi", action="append", default=[], metavar="CAR_ID=PATH")
    parser.add_argument("--observed-on", required=True, help="UTC date of public responses (YYYY-MM-DD)")
    args = parser.parse_args()
    if args.keyless_only and args.dongchedi:
        parser.error("--keyless-only accepts Autohome specs only")
    try:
        paths = unique(pair.split("=", 1) for pair in args.dongchedi)
        result = build_trim_observations(local_bytes(args.autohome),
                                         {identifier(i): local_bytes(path) for i, path in paths.items()},
                                         series_id=args.series_id, observed_on=args.observed_on,
                                         select_spec=args.select_spec, keyless_only=args.keyless_only)
    except (ValueError, OSError) as error:
        parser.error(str(error))
    sys.stdout.buffer.write((json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


if __name__ == "__main__":
    main()
