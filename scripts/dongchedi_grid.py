"""Project public Dongchedi parameter columns, without using account or session data."""
from __future__ import annotations

from datetime import date, datetime, timezone
from hashlib import sha256
import json
import re
import unicodedata

from . import metric_evidence as me

PRICE = "官方指导价"
RADIUS = "最小转弯半径"
MODEL = re.compile(r"(?:https://www\.dongchedi\.com)?/auto/series/([1-9]\d{0,11})/model-([1-9]\d{0,11})")
PAGE = re.compile(re.escape(me.PAGE) + r"([1-9]\d{0,11}(?:-[1-9]\d{0,11}){0,19})")


def _text(value, maximum):
    if (not isinstance(value, str) or not 0 < len(value) <= maximum
            or re.search(r"[\x00-\x1f<>|]|://", value)):
        raise ValueError("invalid comparison text")
    return unicodedata.normalize("NFKC", value.strip())


def _headers(capture):
    if not isinstance(capture, dict) or set(capture) != {"url", "observedOn", "headers", "rows"}:
        raise ValueError("unexpected comparison envelope")
    if not isinstance(capture["url"], str) or not (page := PAGE.fullmatch(capture["url"])):
        raise ValueError("unexpected comparison URL")
    day = date.fromisoformat(_text(capture["observedOn"], 10))
    if day.isoformat() != capture["observedOn"] or day > datetime.now(timezone.utc).date():
        raise ValueError("invalid observation date")
    ids = page[1].split("-")
    headers = capture["headers"]
    if not isinstance(headers, list) or len(headers) != len(ids) or len(ids) != len(set(ids)):
        raise ValueError("ambiguous comparison columns")
    parsed = {}
    for column, header in enumerate(headers):
        if not isinstance(header, list) or len(header) != 2 or not isinstance(header[0], str):
            raise ValueError("invalid comparison header")
        link = MODEL.fullmatch(header[0])
        title = re.fullmatch(r"(.+?)\s+(20\d\d)款\s+(.+)", _text(header[1], 180))
        if not link or not title or link[2] not in ids or link[2] in parsed:
            raise ValueError("comparison car IDs or titles differ")
        parsed[link[2]] = (column, link[1], *title.groups())
    return parsed


def project(capture, cars=None):
    """Use displayed column order and car links, never the URL's ID order."""
    headers = _headers(capture)
    rows = capture["rows"]
    if not isinstance(rows, list) or not 1 <= len(rows) <= 2:
        raise ValueError("invalid comparison rows")
    labels = {}
    for row in rows:
        if (not isinstance(row, list) or len(row) != len(headers) + 1
                or row[0] not in (PRICE, RADIUS) or row[0] in labels):
            raise ValueError("duplicate, unknown or misaligned comparison row")
        if not all(isinstance(cell, str) and len(cell) <= 64 for cell in row[1:]):
            raise ValueError("invalid comparison cells")
        labels[row[0]] = row[1:]
    if PRICE not in labels or (cars is not None and set(headers) != set(cars)):
        raise ValueError("missing price or unexpected trim")
    digest = sha256(json.dumps(capture, ensure_ascii=False, sort_keys=True,
                               separators=(",", ":")).encode("utf-8")).hexdigest()
    result = []
    for native, (i, sid, series, year, name) in headers.items():
        price = _text(labels[PRICE][i], 24)
        key = me.edition(series, year, name, price)
        if not key or not re.fullmatch(r"[1-9]\d{0,3}(?:\.\d{1,5})?万(?:元)?", price):
            raise ValueError("missing or ambiguous MSRP")
        if cars is not None:
            car = cars[native]
            if (str(car.get("series_id")) != sid or str(car.get("car_id")) != native or
                    me.edition(car.get("series_name"), car.get("car_year"),
                               car.get("car_name"), car.get("official_price")) != key):
                raise ValueError("comparison edition differs")
        if RADIUS not in labels:
            continue
        value = labels[RADIUS][i].strip()
        if not re.fullmatch(r"\d+(?:\.\d+)?\s*(?:m|米)", value, re.I):
            continue
        reading = me._scalar(me.RADIUS, value)
        if reading is not None:
            result.append(dict(source="懂车帝", seriesId=sid, id=native, series=series, name=name,
                               year=year, price=key[3], observedOn=capture["observedOn"], url=capture["url"],
                               sha256=digest, dimensions={}, values={me.RADIUS: reading}))
    return result


def from_html(soup, cars):
    """Read the current div-based desktop layout when a public page renders it."""
    header, labels = [], []
    for row in soup.select('div[class*="table_row__"]'):
        cells = row.find_all("div", recursive=False)
        if not cells:
            continue
        if row.select_one("h1 a[href]"):
            if header:
                raise ValueError("multiple comparison headers")
            for cell in cells[1:]:
                links = cell.select("h1 a[href]")
                if len(links) != 1:
                    raise ValueError("missing comparison car link")
                header.append([links[0]["href"], links[0].get_text(" ", strip=True)])
        elif cells[0].get_text(strip=True) in (PRICE, RADIUS):
            labels.append([cell.get_text(strip=True) for cell in cells])
    if not header:
        return None
    capture = dict(url=me.PAGE + "-".join(cars), observedOn=datetime.now(timezone.utc).date().isoformat(),
                   headers=header, rows=labels)
    return {r["id"]: {RADIUS: r["values"][me.RADIUS] + "m"} for r in project(capture, cars)}
