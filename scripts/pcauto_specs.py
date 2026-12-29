"""Read PCauto's public catalogue and server-rendered comparison tables.

The caller owns the network budget and supplies fetch(url) -> bytes.  A
series request makes no implicit follow-up requests for historical editions.
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import defaultdict
from decimal import Decimal

from lxml import etree, html

ROOT = "https://price.pcauto.com.cn/"
_ID = r"[1-9][0-9]{0,9}"
_ENTRY = re.compile(r'\{id:(\w+),name:("(?:[^"\\]|\\.)*"|\w+),pcUrl:\w+,photoNodeId:')
_FIELDS = {
    "最小转弯半径(m)": ("最小转弯半径(m)", 2, 15),
    "前备厢容积(L)": ("前备厢容积(L)", 0, 2000),
    "风阻系数": ("风阻系数(Cd)", Decimal("0.1"), Decimal("1.5")),
    "风阻系数(Cd)": ("风阻系数(Cd)", Decimal("0.1"), Decimal("1.5")),
    "6万公里保养总成本预估(元)": ("6万公里保养总成本预估(元)", 0, 1000000),
}
_DIMENSIONS = {"长(mm)": (1500, 10000), "宽(mm)": (800, 3500),
               "高(mm)": (800, 4500), "轴距(mm)": (1000, 7000)}


def _require(ok, reason):
    if not ok:
        raise ValueError("PCauto: " + reason)


def _decode(data):
    _require(isinstance(data, bytes) and 0 < len(data) <= 16 * 1024 * 1024, "invalid response size")
    return data.decode("utf-8-sig")


def catalog(fetch):
    """Return exact, unambiguous series names and their sg IDs."""
    page = _decode(fetch(ROOT))
    # Nuxt interns common values as named parameters of an IIFE. Only
    # deserialize its literal JSON argument list. Never run the script.
    marker = "window.__NUXT__=(function("
    _require(page.count(marker) == 1, "missing or ambiguous catalogue")
    block = page.split(marker, 1)[1].split("</script>", 1)[0].strip().rstrip(";")
    body, sep, arguments = block.rpartition("}(")
    _require(sep and arguments.endswith("))"), "invalid catalogue arguments")
    keys = body.split(")", 1)[0].split(",")
    try:
        values = json.loads("[" + arguments[:-2] + "]")
    except RecursionError as exc:
        raise ValueError("PCauto: invalid catalogue literals") from exc
    _require(len(set(keys)) == len(keys) == len(values)
             and all(re.fullmatch(r"[a-zA-Z_$][a-zA-Z0-9_$]*", key) for key in keys),
             "invalid catalogue references")
    refs = dict(zip(keys, values))
    names = defaultdict(set)
    ids = defaultdict(set)
    for key, label in _ENTRY.findall(body):
        number = key if key.isdigit() else str(refs.get(key))
        name = json.loads(label) if label.startswith('"') else refs.get(label)
        if re.fullmatch(_ID, number) and isinstance(name, str) and name.strip():
            names[name.strip()].add(number)
            ids[number].add(name.strip())
    _require(names, "no series names")
    return {name: number for name, group in names.items() if len(group) == 1
            for number in group if len(ids[number]) == 1}


def _url(prefix, number):
    _require(re.fullmatch(_ID, str(number)), "invalid series or edition ID")
    return f"{ROOT}{prefix}{number}/config.html"


def _text(node):
    return " ".join(node.text_content().split())


def _page(data, series_id, url):
    _url("sg", series_id)
    try:
        tree = html.fromstring(_decode(data), parser=html.HTMLParser(remove_comments=True, no_network=True))
    except etree.ParserError as exc:
        raise ValueError("PCauto: invalid HTML response") from exc
    _require(tree.xpath('//link[@rel="canonical"]/@href') == [url], "unexpected canonical URL")
    series = {_text(a) for a in tree.xpath('//a[starts-with(@href,"/sg")]')
              if a.get("href").split("#", 1)[0] == f"/sg{series_id}/"}
    _require(len(series) == 1 and "" not in series, "ambiguous series breadcrumb")
    return tree, series.pop()


def year_pages(data, series_id):
    """Map 20xx -> edition ID from the already fetched sg page."""
    tree, _ = _page(data, series_id, _url("sg", series_id))
    editions, labels = defaultdict(set), defaultdict(set)
    for a in tree.xpath('//a[starts-with(@href,"/s")]'):
        year = re.fullmatch(r"(?:20)?([0-9]{2})款", _text(a))
        ref = re.fullmatch(rf"/s({_ID})/config\.html", a.get("href"))
        if year and ref:
            editions["20" + year[1]].add(ref[1])
            labels[ref[1]].add(year[1])
    return {y: k for y, group in editions.items() if len(group) == 1 for k in group if len(labels[k]) == 1}


def _number(value, low, high):
    if re.fullmatch(r"[0-9]{1,7}(?:\.[0-9]{1,6})?", value):
        n = Decimal(value)
        if low <= n <= high:
            return format(n.normalize(), "f")
    return None


def _msrp(cell):
    box = cell.xpath('.//div[@class="official-price"]')
    if len(box) == 1:
        prices = box[0].xpath('./span[@class="price"]')
        labels = box[0].xpath('./span[@class="prefix"]')
        if (len(prices) == len(labels) == 1 and _text(labels[0]).rstrip(":：") == "指导价"
                and _text(prices[0]).endswith("万")):
            return _number(_text(prices[0])[:-1], Decimal("0.01"), 10000)
    return None


def _single_text(cell):
    # Do not concatenate separate values, optional equipment or footnotes.
    parts = [s.strip() for s in cell.itertext() if s.strip()]
    if len(parts) != 1 or cell.xpath(".//img|.//i|.//sup"):
        return ""
    return parts[0]


def _read_dimensions(record, label, text):
    if label == "长×宽×高(mm)":
        parts = re.split(r"\s*[×xX*]\s*", text)
        axes = ("长(mm)", "宽(mm)", "高(mm)")
        if len(parts) != 3:
            return
    else:
        parts, axes = [text], [label]
    for key, value in zip(axes, parts):
        if value in ("", "-", "—", "暂无"):
            continue
        mm = _number(value, *_DIMENSIONS[key]) if re.fullmatch(r"[0-9]+", value) else None
        # PCauto often repeats the wheelbase in the summary and body groups.
        # Conflicting or ranged dimensions cannot identify a unique trim.
        record["dimensions"].setdefault(key, set()).add(mm)


def parse_series(data, series_id, *, years=None, year_id=None, read_cell=None):
    url = _url("sg", series_id) if year_id is None else _url("s", year_id)
    tree, series = _page(data, series_id, url)
    tables = tree.xpath('//div[contains(concat(" ",normalize-space(@class)," ")," table-wrapper ")]')
    _require(len(tables) == 1, "expected one comparison table")
    headers = tables[0].xpath('.//div[contains(@class,"js-sticky-header")]'
                              '/div[contains(@class,"table-row") and .//a[@class="car-model-name"]]')
    _require(len(headers) == 1, "missing or ambiguous column header")
    header = headers[0]
    _require(2 <= len(header) <= 101 and "table-is-label" in header[0].classes
             and all("table-cell" in c.classes for c in header), "invalid model count")
    digest = hashlib.sha256(data).hexdigest()
    records, seen = [], set()
    for cell in header[1:]:
        anchors = cell.xpath('.//a[@class="car-model-name"]')
        _require(len(anchors) == 1, "missing or ambiguous model identity")
        anchor = anchors[0]
        model = re.fullmatch(rf"{re.escape(ROOT)}m({_ID})/(?:\?ad=[0-9]+)?", anchor.get("href", ""))
        _require(model and model[1] not in seen, "invalid or duplicate car ID")
        seen.add(model[1])
        title = _text(anchor)
        _require(all(" ".join(t.split()) == title for t in anchor.xpath('./span/@title')),
                 "inconsistent model label")
        trim = re.fullmatch(re.escape(series) + r"\s+(20[0-9]{2})款\s+(.+)", title)
        price = _msrp(cell)
        # Even an unpriced or undated car occupies a column.
        if not trim or not price:
            records.append(None)
            continue
        records.append(dict(source="太平洋汽车", id=model[1], seriesId=str(series_id), series=series,
                            year=trim[1], name=trim[2], price=price, url=url, sha256=digest,
                            values={}, dimensions={}))
    observed = set()
    for line in tables[0].xpath('./div[@data-key]'):
        if not len(line) or "table-is-label" not in line[0].classes:
            continue
        label = _text(line[0])
        if (read_cell and len(line) == len(header) and
                all("table-cell" in c.classes and "table-is-label" not in c.classes for c in line[1:])):
            for record, cell in zip(records, line[1:]):
                if record:
                    read_cell(record, label, cell)
        field = _FIELDS.get(label)
        if not field and label not in _DIMENSIONS and label != "长×宽×高(mm)":
            continue
        _require(len(line) == len(header) and all("table-cell" in c.classes for c in line)
                 and all("table-is-label" not in c.classes for c in line[1:]),
                 "measurement row width differs from model header")
        if not field:
            for record, cell in zip(records, line[1:]):
                if record:
                    _read_dimensions(record, label, _single_text(cell))
            continue
        name, low, high = field
        _require(name not in observed, "duplicate measurement row")
        observed.add(name)
        for record, cell in zip(records, line[1:]):
            value = _number(_single_text(cell), low, high)
            if record and value is not None:
                record["values"][name] = value
    _require(observed or (read_cell and any(r and r.get("features") for r in records)),
             "no supported measurement rows")
    if isinstance(years, (int, str)):
        years = [years]
    allowed = None if years is None else {str(y) for y in years}
    output = [item for item in records if item and (allowed is None or item["year"] in allowed)]
    for item in output:
        item["dimensions"] = {k: next(iter(v)) for k, v in item["dimensions"].items()
                              if len(v) == 1 and None not in v}
    return output


def fetch_series(fetch, series_id, *, years=None, read_cell=None):
    return parse_series(fetch(_url("sg", series_id)), series_id, years=years, read_cell=read_cell)


def fetch_year(fetch, series_id, year_id, year, *, read_cell=None):
    _url("sg", series_id)
    _require(re.fullmatch(r"20[0-9]{2}", str(year)), "invalid model year")
    return parse_series(fetch(_url("s", year_id)), series_id, year_id=year_id,
                        years=[year], read_cell=read_cell)
