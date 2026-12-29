"""BMW China specsheet component. Bind each column to its own model, price and production scope."""
from collections import Counter
import json
import re

from bs4 import BeautifulSoup

if __package__:
    from .field_book import text
else:
    from field_book import text


# Short and long wheelbase models often share an HTML page. Only the
# manufacturer model code selects the corresponding headings and versions.
MODELS = {
    "G68": ("宝马5系", "BMW5系长轴距版", "zh/all-models/5-series/sedan/2024"),
    "G60": ("宝马5系(进口)", "BMW5系标准轴距版", "zh/all-models/5-series/sedan/2024"),
    "G70": ("宝马7系", "BMW7系", "zh_CN/all-models/7-series/sedan/2022"),
    "G68BEV": ("宝马i5", "纯电动BMWi5长轴距版", "zh_CN/all-models/bmw-i/i5/2024"),
    "G18": ("宝马X5", "BMWX5", "zh/all-models/x-series/X5/2023"),
    "G22": ("宝马4系", "BMW4系双门轿跑车", "zh/all-models/4-series/coupe/2024"),
    "G23": ("宝马4系", "BMW4系敞篷轿跑车", "zh/all-models/4-series/convertible/2024"),
    "G26": ("宝马4系", "BMW4系四门轿跑车", "zh/all-models/4-series/gran-coupe/2024"),
    "G07": ("宝马X7", "BMWX7", "zh_CN/all-models/x-series/X7/2022"),
    "G70BEV": ("宝马i7", "纯电动BMWi7", "zh/all-models/bmw-i/i7/2022"),
    "G28": ("宝马3系", "BMW3系长轴距版", "zh_CN/all-models/3-series/sedan/2024"),
    "G20": ("宝马3系", "BMW3系标准轴距版", "zh_CN/all-models/3-series/sedan/2024"),
    "U12": ("宝马X1", "BMWX1", "zh/all-models/x-series/X1/2023"),
    "F78": ("宝马2系", "BMW2系四门轿跑车", "zh_CN/all-models/2-series/gran-coupe/2024"),
    "G06": ("宝马X6", "BMWX6", "zh_CN/all-models/x-series/X6/2023"),
    "G48": ("宝马X3", "BMWX3", "zh/all-models/x-series/X3/2024"),
    "U12BEV": ("宝马iX1", "纯电动BMWiX1", "zh_CN/all-models/bmw-i/ix1/2023"),
    "U10": ("宝马X2(进口)", "全新BMWX2", "zh_CN/all-models/x-series/X2/2023"),
    "G26BEV": ("宝马i4", "纯电动BMWi4", "zh/all-models/bmw-i/i4/2024"),
    "G82": ("宝马M4", "BMWM4双门轿跑车", "zh_CN/all-models/m-series/m4-coupe/2024"),
    "G83": ("宝马M4", "BMWM4敞篷轿跑车", "zh_CN/all-models/m-series/m4-convertible/2024"),
}
SITEMAP = "https://www.bmw.com.cn/sitemap.xml"
_SPECSHEET_URL = re.compile(
    r"https://www\.bmw\.com\.cn/(?:zh|zh_CN)/all-models/[A-Za-z0-9_-]{2,32}/[A-Za-z0-9_-]{1,40}/20\d\d/specsheet\.html")
_GRADES = {"Y": "●", "N": "×", "OPT": "○"}
_PERIOD = re.compile(
    r"(?:确认)?生产月为(20\d\d)年(1[0-2]|[1-9])月后\(含\2月\)的(?:(20\d\d)款)?"
    r"(?:全新|新)?(?:纯电动)?BMW([A-Za-z0-9]+系?)(长轴距版|标准轴距版|[双四]门轿跑车?(?!型)|敞篷轿跑车?(?!型)|旅行版)?(.*?)(?:车型)?$")


def routes():
    return [["bmwWeb" + code, "https://www.bmw.com.cn/" + path + "/specsheet.html", series]
            for code, (series, _, path) in MODELS.items()]


def sitemap_urls(raw):
    """Discover official BMW China specsheet URLs from the public sitemap."""
    if not isinstance(raw, bytes) or len(raw) > 5_000_000:
        return []
    text_body = raw.decode("utf8", errors="replace")
    return sorted(set(_SPECSHEET_URL.findall(text_body)))


def infer_series(code, raw_title, compact):
    """Derive a canonical Chinese BMW series name from the page's own title."""
    if code in MODELS:
        return MODELS[code][0]
    title = compact(raw_title)
    m = re.fullmatch(r"(?:全新|新)?(?:纯电动)?BMW(.+)", title)
    if not m:
        return ""
    body = m[1]
    if hit := re.match(r"^([2-8]系)(标准轴距版)?", body):
        return "宝马5系(进口)" if hit[1] == "5系" and hit[2] else "宝马" + hit[1]
    if hit := re.match(r"^(iX[1-3]?|i[3457])(?:M\d+L?)?", body):
        return "宝马i5(进口)" if hit[1] == "i5" and code == "G60BEV" else "宝马" + hit[1]
    if hit := re.match(r"^(X[1-7])M(?![0-9])", body):
        return "宝马" + hit[1] + " M"
    if hit := re.match(r"^(X[1-7])(?:M\d+[A-Za-z]*)?", body):
        return "宝马" + hit[1]
    if hit := re.match(r"^(XM|Z4|M[2-8])", body):
        return "宝马" + hit[1]
    return ""


def _object(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate BMW specification key")
    return dict(pairs)


def _component(page):
    roots = page.select('.ds2-specsheet-container [ng-app="specApp"]')
    if len(roots) != 1:
        raise ValueError("missing BMW specification component")
    root = roots[0]
    panel = root.select_one(".specsheet-page")
    if (not panel or not re.fullmatch(r"hidePrice\s*=\s*'(?:false)?'\s*===\s*'true';\s*init\(\);",
                                      panel.get("ng-init", "").strip())):
        raise ValueError("BMW list price not displayed")
    labels = set(panel.stripped_strings)
    if not {"标准装备", "选择装备", "恕无法供应", "建议零售价"} <= labels:
        raise ValueError("unrecognised BMW specification headings")
    for code, icon in (("Y", "■"), ("N", "—"), ("OPT", "□")):
        symbols = {node.get_text(strip=True) for node in panel.select(f'[ng-switch-when="{code}"]')}
        if symbols != {icon}:
            raise ValueError("unrecognised BMW options legend")
    # Read the literal supplied to the public component; never evaluate scripts.
    scripts = [s.get_text().strip() for s in root.select("script") if "var jsonData" in s.get_text()]
    match = re.fullmatch(r"var\s+jsonData\s*=\s*JSON\.parse\('([^']+)'\);", scripts[0]) if len(scripts) == 1 else None
    if not match:
        raise ValueError("ambiguous BMW specification payload")
    return json.loads(match[1].replace(r"\x22", '"'), object_pairs_hook=_object)


def _periods(page, model, compact, *, code="", single_series=False):
    # Individual equipment footnotes may give a much earlier production
    # month. Use only the scope statement for the configuration table.
    prefix = "以上配置信息和数据适用于"
    lines = [compact(t).split(prefix, 1)[1].split("。", 1)[0] for t in page.stripped_strings if prefix in compact(t)]
    if len(lines) != 1:
        return {}
    result = {}
    title = re.sub(r"^(?:全新|新)?(?:纯电动)?BMW", "", model)
    family = re.sub(r"(长轴距版|标准轴距版|[双四]门轿跑车|敞篷轿跑车|旅行版)$", "", title)
    for part in lines[0].split("及"):
        match = _PERIOD.fullmatch(part)
        if not match:
            return {}
        same_family = (family == match[4])
        if not same_family and single_series and code.endswith(("_M", "_CS")):
            same_family = (
                match[4].startswith(family)
                or (family.endswith("系") and re.fullmatch(r"M" + re.escape(family[0]) + r"\d{2}[A-Za-z]*", match[4]) is not None)
            )
        if not same_family:
            return {}
        body = match[5] or ""
        if body and body.endswith("轿跑"):
            body += "车"
        if body and match[4] + body != title and (title != family or not match[6]) and not (single_series and code.endswith(("_M", "_CS"))):
            continue
        if match[6] in result or (match[6] and not match[6].endswith("版")):
            return {}
        result[match[6]] = (match[1] + "-" + match[2].zfill(2), match[3] or "")
    return result


def _append(pairs, name, raw):
    label, value = text(name, 160), text(raw, 600)
    if not label or not value:
        return
    amount = re.fullmatch(r"□\s*¥\s*([0-9]{1,3}(?:,[0-9]{3})*)", value)
    if amount:
        pairs.extend([(label, "○"), (label + " · 选装价格(元)", amount[1].replace(",", ""))])
    else:
        pairs.append((label, _GRADES.get(value, value)))


def _entries(groups, table):
    pairs = []
    for group in groups:
        items = table.get(group["id"], {})
        for key, name in group["spec_child_title"].items():
            raw = items.get(key)
            if isinstance(name, str):
                _append(pairs, name, raw)
            elif isinstance(name, dict) and isinstance(raw, dict):
                # A child may be included in an optional package. Keep it
                # qualified even if its parent is currently not offered.
                label = text(name.get("value"), 120)
                if not label:
                    continue
                _append(pairs, label, raw.get("value"))
                for part, title in name.get("child", {}).items():
                    _append(pairs, "套装 · " + label + " · " + title, raw.get("child", {}).get(part))
    return pairs


def _extract_code(page, data, code, model, price, compact, *, single_series=False):
    if compact(data["series"].get(code, "")) != model:
        return [], {}
    periods = _periods(page, model, compact, code=code, single_series=single_series)
    groups = data.get("spec_sheet_title", {}).get(code) or []
    versions = data.get("spec_sheet", {}).get(code) or []
    if (not periods or not 1 <= len(versions) <= 48 or len({g["id"] for g in groups}) != len(groups)
            or not any(g["id"] == "tec" for g in groups)):
        return [], {}
    names = Counter(compact(v["name_cn"]).casefold() for v in versions)
    ids = Counter(v["vg_code"] for v in versions)
    output, metadata = [], {}
    for car in versions:
        name = text(car["name_cn"], 96)
        uid = car["vg_code"]
        tag = compact(car["price"])
        if (not name or names[compact(name).casefold()] != 1 or ids[uid] != 1
                or not re.fullmatch(r"[A-Za-z0-9_]{3,36}", uid) or not re.fullmatch(r"¥\d{1,3}(?:,\d{3}){1,2}", tag)):
            continue
        special = [edition for edition in periods if edition and compact(name).endswith(edition)]
        if len(special) > 1:
            continue
        scope = special[0] if special else ""
        if scope not in periods:
            continue
        valid_from, year = periods[scope]
        pairs = _entries(groups, car["specs"])
        if seats := re.search(r"\(([2-9])座\)$", compact(name)):
            pairs.append(("座位数(个)", seats[1]))
        output.append((name, price(tag[1:]), pairs))
        metadata[name] = dict(year=year, validFrom=valid_from, modelCode=code, variantCode=uid)
    return output, metadata


def columns(key, url, series, raw, price, compact):
    if [key, url, series] not in routes():
        return [], {}
    code = key.removeprefix("bmwWeb")
    model = MODELS[code][1]
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    data = _component(page)
    return _extract_code(page, data, code, model, price, compact, single_series=(len(data.get("series", {})) == 1))


def discover_page(url, raw, price, compact, *, skip_codes=()):
    """Auto-parse all dated BMW model codes embedded in a sitemap specsheet page."""
    if not _SPECSHEET_URL.fullmatch(url):
        return []
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    data = _component(page)
    series_map = data.get("series") if isinstance(data, dict) else None
    if not isinstance(series_map, dict) or not 1 <= len(series_map) <= 8:
        return []
    single_series = len(series_map) == 1
    found = []
    for code, raw_title in series_map.items():
        if code in skip_codes or not re.fullmatch(r"[A-Za-z0-9_]{2,20}", str(code)):
            continue
        series = infer_series(code, raw_title, compact)
        if not series:
            continue
        output, metadata = _extract_code(page, data, code, compact(raw_title), price, compact, single_series=single_series)
        if output:
            found.append(("bmwWeb" + code, series, output, metadata))
    return found
