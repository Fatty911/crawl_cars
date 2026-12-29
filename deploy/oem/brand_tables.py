"""Ranked, fixed-origin China model catalogues. Public landing pages are not evidence."""
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from hashlib import sha256
import json
from pathlib import Path
import re
import time
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup

if __package__:
    from . import benz_specs, bmw_specs, brand_specs, other_specs, vw_specs
    from .field_book import text
else:
    import benz_specs
    import bmw_specs
    import brand_specs
    import other_specs
    import vw_specs
    from field_book import text


ROOT = Path(__file__).resolve().parents[2]
BLOCKED = {"http_401", "http_402", "http_403", "http_451", "access_on_hold"}
RADIUS = "最小转弯半径(m)"
SVW = "https://m.svw-volkswagen.com/carconfig/"
VW_MENU = {"vwPassat": ("轿车", "帕萨特 Pro"), "vwLamando": ("轿车", "全新凌渡L"),
           "vwLavida": ("轿车", "朗逸新锐"), "vwTiguan": ("SUV", "途观L Pro"),
           "vwTeramont": ("SUV", "途昂 Pro"), "vwTharu": ("SUV", "途岳新锐")}


def ranked_sources(entries, counts):
    """Include every listed brand, including those awaiting an official China site."""
    return sorted(entries, key=lambda item: (-counts.get(item["brand"], 0) if counts else -item["single"],
                                              item["brand"]))


def cell(node):
    if node is None:
        return ""
    value = node.get_text(" ", strip=True)
    if not value:
        value = " ".join(str(i.get("alt") or i.get("title") or "") for i in node.select("img"))
    return text(value, 600)


def span(values):
    result = []
    for node in values:
        width = node.get("colspan", "1")
        match = re.fullmatch(r"grid-column:\s*span\s+([0-9]+);?", node.get("style", "").strip())
        if match:
            width = match[1]
        if not re.fullmatch("[1-9][0-9]?", width) or node.get("rowspan", "1") != "1":
            return []
        result.extend([cell(node)] * int(width))
        if len(result) > 80:
            return []
    return result


def table_rows(table):
    for tr in table.select("tr"):
        if tr.find_parent("table") != table:
            continue
        cells = tr.find_all(["th", "td"], recursive=False)
        if not cells:
            continue
        if len(cells) > 2 and re.fullmatch(r"#|序号|[0-9]+(?:\.[0-9]+)?", cell(cells[0])):
            cells = cells[1:]
        if len(cells) >= 2 and cell(cells[0]):
            yield cell(cells[0]), span(cells[1:])


def named_panel(key, page):
    if key in {"ensCfg", "lingxi"}:
        for group in page.select("ul"):
            cells = group.find_all("li", recursive=False)
            if len(cells) > 1:
                yield cell(cells[0]), [cell(e) for e in cells[1:]]
    elif key in {"df", "df8", "df5", "dfn", "otherdf"}:
        headers = page.select(".article-header .header-top__cell--name, .article-header .header-row__cell")
        names = [cell(e) for e in headers]
        upper = span(page.select(".article-header .header-top__cell--power"))
        if upper and len(upper) == len(names):
            names = [a + " " + b for a, b in zip(upper, names)]
        yield "车型", names
        for row in page.select(".config-row"):
            label = row.select_one(".config-row__label")
            if label:
                yield cell(label), span(row.select(".config-cell"))
    elif key == "qijing":
        for viewport in page.select(".configure-col-viewport"):
            heading = viewport.parent.find(recursive=False)
            yield cell(heading), [cell(c) for c in viewport.select(":scope > div > div")]
    else:
        for table in page.select("table"):
            yield from table_rows(table)


def qq_panel(raw):
    script = re.search(r"\bvar\s+configJson\s*=\s*", raw)
    if not script:
        return
    data = json.JSONDecoder().raw_decode(raw[script.end():])[0]
    entries = data["config"]
    if not 0 < len(entries) <= 36 or not all(len(t) == 1 for t in entries):
        return
    names = [next(iter(t)) for t in entries]
    yield "车型", names
    matrix = {}
    for i, (key, row) in enumerate(zip(names, entries)):
        for section, items in row[key].items():
            for item in items:
                for label, value in item.items():
                    title = section + " · " + label if "升级包" in section else label
                    values = matrix.setdefault(title, [""] * len(entries))
                    if values[i]:
                        raise ValueError("conflicting trim heading")
                    values[i] = text(value, 600)
    yield from matrix.items()


def exeed_cards(page, price):
    trims = []
    for card in page.select(".swiper-slide > .custom-carflow9-ul"):
        heading = cell(card.parent.find(recursive=False)).split("万元")[0]
        title = re.fullmatch(r"(.{1,60}?)\s+(\d{1,3}\.\d{1,3})", heading)
        if not title:
            continue
        name = title[1]
        labels = list(dict.fromkeys(cell(e) for e in card.select(".choose-version-li-text, li span")
                                    if len(cell(e)) <= 120))
        details = [("配置说明", line) for line in labels if line]
        body = card.get_text(" ", strip=True)
        radii = set(a or b for a, b in re.findall(
            r"转弯半径\s*(\d\.\d+)m|(\d\.\d+)m最小转弯半径", body))
        distances = set(re.findall(r"(?:CLTC\s*(?:纯电续航)?\s*)?(\d{3})km\+?(?=后驱|两驱|四驱)|CLTC\s*(?:纯电续航)?\s*(\d{3})km", body))
        ranges = {a or b for a, b in distances}
        if len(ranges) == 1:
            details.append(("CLTC纯电续航(km)", next(iter(ranges))))
        if len(radii) == 1 and 2 <= float(next(iter(radii))) <= 15:
            details.append((RADIUS, next(iter(radii))))
        trims.append((name, price(title[2] + "万"), details))
    return trims


def columns(key, raw, series, price, compact):
    html = raw.decode("utf8")
    page = BeautifulSoup(html, "html.parser")
    if key in {"et", "etold"}:
        if not re.search(r"星(?:纪元|途)ET", compact(page.title.get_text())):
            return []
        return exeed_cards(page, price)
    if key in {"qrc", "qrc2"}:
        if "QQ3" not in compact(page.title.get_text()):
            return []
        lines = list(qq_panel(html))
    else:
        if key in {"civicCfg", "civicHEV"}:
            tables = page.select("table")
            if len(tables) != 4:
                return []
            selected = tables[:2] if key == "civicCfg" else tables[2:]
            lines = [pair for table in selected for pair in table_rows(table)]
        else:
            lines = list(named_panel(key, page))
    headers = {"配置命名", "车型", "版本", "车型名称", "车型配置", "版型", "配置名称", series}
    guide = {"官方指导价", "官方指导价(元)", "厂商指导价(元)", "建议零售价(元)", "上市指导价", "指导价(元)"}
    candidates = [v for name, v in lines if compact(name) in headers and v and all(v)]
    if not candidates or len({tuple(a) for a in candidates}) != 1:
        return []
    names = candidates[0]
    if not 0 < len(names) <= 48 or len(set(names)) != len(names):
        return []
    amounts = [v for label, v in lines if compact(label) in guide and len(v) == len(names)]
    if len(amounts) > 1:
        return []
    specs = [[] for _ in names]
    for label, values in lines:
        if not label or not values or compact(label) in headers:
            continue
        # Only the Dongfeng Honda single-value template defines whole-row spans.
        if key in {"ensCfg", "lingxi"} and len(values) == 1:
            values = values * len(names)
        if len(values) == len(names):
            for i, value in enumerate(values):
                specs[i].append((label, value))
    return [(n, price(compact(amounts[0][i]).lstrip("¥")) if amounts else "", specs[i])
            for i, n in enumerate(names)]


def vw_cards(series, raw, price, compact):
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    headers = [compact(cell(h)) for h in page.select(".landscape-popup") if series in cell(h)]
    if len(headers) != 1 or not re.fullmatch(r".+20\d\d款", headers[0]):
        return [], {}
    year = headers[0][-5:-1]
    rows, info = [], {}
    for card in page.select(".modelline-item"):
        name = cell(card.select_one(".modelline-modelname"))
        node = card.select_one(".modelline-modelprice")
        normal = node.find(string=True, recursive=False) if node else None
        if not normal or not compact(name).startswith(headers[0][:-5].removeprefix("全新")):
            return [], {}
        # The first text node is the regular price. Ignore nested promotions.
        amount = price(compact(normal).removeprefix("¥"))
        features = [("官网配置亮点", cell(e).lstrip("●").strip()) for e in card.select(".modelline-light")]
        rows.append((name, amount, features))
        info[name] = dict(year=year, highlights=True)
    return rows, info


def aion_columns(key, series, raw, price, compact):
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    model = cell(page.select_one(".top_title_text"))
    expected = {"aion": "AION V Home", "aionFc1": "AION Y Plus"}.get(key, series)
    if compact(model) != compact(expected) or len(page.select(".deTable tr")) != 1:
        return []
    heads = page.select(".deTable tr td")
    if not 2 <= len(heads) <= 30 or cell(heads[0].select_one(".model-name-price")) not in {
            "建议零售价", "统一指导价", "官方指导价"}:
        return []
    rows = [(cell(td.select_one(".model-name")), price(cell(td.select_one(".model-name-price"))), [])
            for td in heads[1:]]
    for table in page.select(".scrollTable .bottom-table table"):
        for label, values in table_rows(table):
            if len(values) == len(rows):
                for i, value in enumerate(values):
                    rows[i][2].append((label, value))
    return rows


def dynamic(key):
    return key in VW_MENU or key.startswith("aion") or other_specs.dynamic(key)


def render(browser, key, url, hold):
    """Read the public model chooser, never persist its per-visit navigation token."""
    if other_specs.dynamic(key):
        return other_specs.render(browser, key, url, hold)
    page = browser.new_page(locale="zh-CN", viewport={"width": 1920, "height": 1080}, service_workers="block")
    hosts = {"m.svw-volkswagen.com", "static.svw-volkswagen.com", "www.svw-volkswagen.com"} if url == SVW else {
        "www.aion.com.cn"}
    refused = []
    def guard(route):
        req = route.request
        u = urlsplit(req.url)
        if (not refused and u.scheme == "https" and u.netloc in hosts
                and req.resource_type not in ("media", "image", "font")):
            route.continue_()
        else:
            route.abort()

    def observe(response):
        if response.status in hold and response.request.resource_type in ("xhr", "fetch", "document"):
            refused.append(response.status)

    try:
        page.context.route("**/*", guard)
        page.context.on("response", observe)
        response = page.goto(url, timeout=8500, wait_until="domcontentloaded")
        if not response or response.status != 200 or page.url != url:
            raise ValueError("unavailable configuration menu")
        if url == SVW:
            category, model = VW_MENU[key]
            page.get_by_text(category, exact=True).first.click(timeout=3800)
            page.wait_for_timeout(700)
            choices = page.locator(".item-contain:visible").filter(has_text=model).locator(".once-config")
            targets = [item for item in choices.all() if (box := item.bounding_box()) and 0 <= box["x"] < 1900]
            if len(targets) != 1:
                raise ValueError("ambiguous model menu")
            targets[0].click(timeout=3000)
            page.wait_for_timeout(1100)
            detail = page.context.pages[-1]
            node = detail.locator(".modelline-main").first
            node.locator(".modelline-item").first.wait_for(timeout=4800)
            if not detail.url.startswith(SVW + "newconfigurator?"):
                raise ValueError("unrecognized configuration location")
            return node.evaluate("el=>el.outerHTML").encode()
        page.locator(".scrollTable .bottom-table tr").first.wait_for(timeout=5100)
        if page.url != url:
            raise ValueError("configuration redirect")
        return page.content().encode()
    finally:
        page.context.close()
        if refused:
            raise ValueError("http_" + str(refused[0]))


def _finalize_doc(key, url, brand, series, raw, parsed, metadata, fields, compact):
    if not series or len({n for n, _, _ in parsed}) != len(parsed):
        return None
    trims = []
    for name, msrp, pairs in parsed:
        if not name or len(name) > 96 or len(pairs) < (1 if url == SVW else 5):
            continue
        def label(k):
            k = compact(k)
            if key == "dfpvYX" and k == "外形尺寸(mm)":
                return "长×宽×高(mm)"
            if re.fullmatch(r"长\(mm\)[×*x]宽\(mm\)[×*x]高\(mm\)", k, re.I):
                return "长×宽×高(mm)"
            if key.startswith(("bmw", "benz")):
                k = k.replace("毫米", "mm").replace("公里/小时", "km/h")
                k = {"车长/车宽/车高(mm)": "长×宽×高(mm)", "车长(mm)": "长(mm)", "车宽(mm)": "宽(mm)",
                     "车高(mm)": "高(mm)", "电池容量(千瓦时)": "电池能量(kWh)",
                     "0-100km/h加速(秒)": "0-100km/h加速(s)"}.get(k, k)
            return {"整车整备质量(kg)": "整备质量(kg)", "最大满载质量(kg)": "满载质量(kg)"}.get(k, k)
        facts = fields([(label(k), str(v).replace(" X ", " x ")) for k, v in pairs])
        if key not in {"et", "etold"} and url != SVW and not all(k in facts for k in ("长(mm)", "宽(mm)", "轴距(mm)")):
            continue
        trim = dict(name=name, price=msrp, values=facts, year="")
        trim.update(metadata.get(name, {}))
        if key in other_specs.DFPV:
            years = set(re.findall(r"(20\d\d)款", name))
            if len(years) == 1:
                trim["year"] = years.pop()
            engines = set(re.findall(r"(\d\.\d[TtLl])", " ".join(
                v for k, v in pairs if compact(k) in {"发动机类型", "发动机型号", "发动机"})))
            if len(engines) == 1:
                trim["engine"] = engines.pop()
            distances = {compact(v) for k, v in pairs if re.fullmatch(
                r"CLTC(?:综合工况|工况)?(?:纯电)?续航(?:里程)?\(km\)", label(k), re.I)
                and re.fullmatch(r"\d{2,4}", compact(v)) and ("纯电" in k or trim.get("fuel") == "纯电动")}
            if len(distances) == 1:
                facts["CLTC纯电续航(km)"] = distances.pop()
        if key in {"ensCfg", "civicCfg", "civicHEV", "ghac", "lingxi"}:
            diameter = set()
            for field, v in pairs:
                unit = re.fullmatch(r"最小转弯直径\((m|mm)\)", compact(field))
                if unit and re.fullmatch(r"\d{1,5}(?:\.\d{1,3})?", v):
                    diameter.add(Decimal(v) / (1000 if unit[1] == "mm" else 1))
            if len(diameter) == 1 and 4 < next(iter(diameter)) < 30:
                trim["diameter"] = format(next(iter(diameter)), "f")
        if key == "huajing":
            qualified = {re.fullmatch(r"(\d\.\d{1,3})\(开启转向辅助\)", compact(v))[1]
                         for k, v in pairs if label(k) == RADIUS and
                         re.fullmatch(r"(\d\.\d{1,3})\(开启转向辅助\)", compact(v))}
            if len(qualified) == 1:
                trim["assistedRadius"] = next(iter(qualified))
        if key in {"ensCfg", "df8", "df5", "dfn", "qijing", "df", "lingxi", "qrc", "qrc2", "et", "etold"}:
            distances = {compact(v) for k, v in pairs if re.fullmatch(
                r"CLTC(?:综合工况|工况)?(?:纯电)?续(?:航|驶)(?:里程)?\d?\(km\)", label(k), re.I)
                and re.fullmatch(r"\d{2,4}", compact(v))}
            if len(distances) == 1:
                facts["CLTC纯电续航(km)"] = distances.pop()
        if key == "civicCfg":
            marker = re.match(r"^(20\d{2})智趣", name)
            if marker:
                trim["year"] = marker[1]
        if key == "df":
            marker = re.search(r"(20\d\d)款", text(BeautifulSoup(raw, "html.parser").title.get_text(), 160))
            if marker:
                trim["year"] = marker[1]
        trims.append(trim)
    if not trims:
        return None
    return dict(id="cn:" + key, url=url, series=series, brand=brand, title=series,
                sha256=sha256(raw).hexdigest(), year="", trims=trims)


def parse(key, url, brand, series, raw, fields, price, compact, *, fetch=None, deadline=0):
    if not series:
        return None
    metadata = {}
    if benz_specs.handles(key):
        if not benz_specs.trusted_url(url) or brand != "奔驰":
            return None
        parsed, metadata = benz_specs.columns(key, raw, series, price, compact)
    elif key.startswith("bmwWeb"):
        if brand != "宝马":
            return None
        parsed, metadata = bmw_specs.columns(key, url, series, raw, price, compact)
    elif key.startswith("fawSpec"):
        parsed, metadata = vw_specs.faw_columns(key, url, series, raw, price, compact, allow_dynamic=True)
    elif other_specs.handles(key):
        parsed, metadata = other_specs.columns(key, raw, series, price, compact)
    elif key in {"bmw6", "bmwi", "bmwg", "benznew"}:
        data = brand_specs.brochure(key, raw, series, price, compact)
        parsed = [(n, amount, lines) for n, amount, lines, _, _ in data]
        metadata = {n: dict(year=y, validFrom=start) for n, _, _, y, start in data}
    elif key.startswith("ford") and fetch:
        data = brand_specs.ford_columns(raw, url, series, fetch, price, deadline)
        parsed = [(n, amount, lines) for n, amount, lines, _, _, _ in data]
        metadata = {n: dict(year=y, sourceUrl=link, sourceHash=h) for n, _, _, y, link, h in data}
        raw += b"".join(bytes.fromhex(v[-1]) for v in data)
    elif key.startswith("aion"):
        parsed = aion_columns(key, series, raw, price, compact)
        metadata = {n: dict(year=m[1]) for n, _, _ in parsed if (m := re.match(r"^(20\d\d)款", n))}
    elif key.startswith("vw") and url == SVW:
        parsed, metadata = vw_cards(series, raw, price, compact)
    else:
        parsed = columns(key, raw, series, price, compact)
    return _finalize_doc(key, url, brand, series, raw, parsed, metadata, fields, compact)


def priority_counts(site):
    """Only counts from a sealed catalogue affect priority. Never take a URL from it."""
    manifest = site / "data/manifest.json"
    if not manifest.is_file():
        return {}
    name = "data/field-coverage.json"
    files = json.loads(manifest.read_bytes())["files"]
    entries = [entry for entry in files.get("additionalDataAssets", []) if entry["path"] == name]
    if not entries:
        return {}
    raw = (site / name).read_bytes()
    if (len(entries) != 1 or len(raw) > 8388608 or entries[0]["size"] != len(raw)
            or sha256(raw).hexdigest() != entries[0]["sha256"]):
        raise ValueError("invalid coverage inventory")
    coverage = json.loads(raw)
    def totals(ranking):
        return {brand: n for brand, n in ranking if isinstance(brand, str) and type(n) is int and 0 <= n <= 100000}
    remaining = totals(coverage.get("brandPriority", []))
    tiers = coverage.get("filterBrands")
    if not isinstance(tiers, list) or len(tiers) != 2:
        return remaining
    core, common = map(totals, tiers)
    # First all brands with a core condition gap, then common, then the long tail.
    # Zero-count brands still take their turn. Counts are bounded above.
    return {brand: (200002 + core[brand] if core.get(brand) else
                    100001 + common[brand] if common.get(brand) else remaining.get(brand, 0))
            for brand in remaining.keys() | core.keys() | common.keys()}


def registry():
    obj = json.loads((ROOT / "docs/oem-brands.json").read_bytes())
    entries = obj["brands"]
    if obj["version"] != 1 or not 1 <= len(entries) <= 240 or len({e["brand"] for e in entries}) != len(entries):
        raise ValueError("invalid manufacturer list")
    ids = [key for e in entries for key, _, _ in e["sources"]]
    if len(set(ids)) != len(ids):
        raise ValueError("duplicate manufacturer route")
    for item in entries:
        if not item["brand"] or len(item["sources"]) > 30 or type(item["single"]) is not int:
            raise ValueError("invalid manufacturer")
        for key, url, series in item["sources"]:
            u = urlsplit(url)
            if (not re.fullmatch("[A-Za-z0-9_-]{1,36}", key) or not isinstance(series, str) or
                    u.scheme != "https" or not re.fullmatch(r"([a-z0-9-]+\.)+[a-z]{2,}", u.netloc)
                    or len(url) > 512 or u.fragment or re.search(r"[\s\\<>]", url)):
                raise ValueError("invalid public catalogue origin")
    return entries


def discover(index, base, raw, item, fetch, fields, price, compact, deadline, now):
    """Accept explicit same-site specification links, never menu text as a trim fact."""
    if not item.get("models") or raw.startswith(b"%PDF"):
        return [], "entry_only"
    root = urlsplit(base)
    page = BeautifulSoup(raw.decode("utf8", errors="replace"), "html.parser")
    links = []
    for a in page.select("a[href]"):
        if not re.search("参数配置|配置参数|配置表|规格表|技术参数|车型配置|参数对比", cell(a)):
            continue
        target = urljoin(base, a["href"])
        u = urlsplit(target)
        if (u.scheme == "https" and u.netloc == root.netloc and not u.fragment and
                re.fullmatch(r"/[a-zA-Z0-9_/-]{1,120}(?:\.html?)?", u.path) and
                (not u.query or re.fullmatch(r"(?:vehicle|model|series|cid)=[a-zA-Z0-9_-]{1,36}", u.query))
                and not re.search(r"login|logout|oauth|user|account|order|apply|register|sign|booking|delete", u.path, re.I)
                and target != base and target not in links):
            links.append(target)
    if not links:
        return [], "entry_only"
    offset = (now // 86400 * 2) % len(links)
    docs = []
    for target in (links[offset:] + links[:offset])[:2]:
        if time.monotonic() >= deadline:
            return docs, "budget"
        body = fetch(target)
        if not body or body.startswith(b"%PDF"):
            continue
        detail = BeautifulSoup(body.decode("utf8", errors="replace"), "html.parser")
        heading = "".join(compact(cell(n)) for n in detail.select("title,h1")).casefold()
        matches = [m for m in item["models"] if compact(m).casefold() in heading]
        if len(matches) != 1 or not detail.select_one("table tr"):
            continue
        subkey = index + "-" + sha256(target.encode()).hexdigest()[:12]
        doc = parse(subkey, target, item["brand"], matches[0], body, fields, price, compact)
        if doc and all(t["price"] for t in doc["trims"]):
            docs.append(dict(doc, menu=index, checked=now))
    return docs, "table" if docs else "no_verified_columns"


def scan(entries, previous, fetch, fields, price, compact, deadline, now, *, workers=3, renderer=None):
    """Submit in descending gap order, serializing requests to the same host."""
    from threading import Lock
    pauses = set(previous.get("brandHolds", []))
    throttled, slow = set(), set()
    menu_host = urlsplit(benz_specs.MENU).netloc
    menu_status = {}
    pinned = {}
    entries = list(entries)
    for i, item in enumerate(entries):
        if item["brand"] != "奔驰" or not any(s[0] == "benznew" for s in item["sources"]):
            continue
        if menu_host in pauses or time.monotonic() >= deadline:
            menu_status["benzMenu"] = "access_on_hold" if menu_host in pauses else "budget"
            if menu_host in pauses:
                available = []
                for ref, digest in benz_specs.known_guides():
                    if urlsplit(ref[1]).netloc in pauses:
                        menu_status[ref[0]] = "access_on_hold"
                        continue
                    available.append(ref)
                    pinned[ref[0]] = digest
                entries[i] = dict(item, sources=item["sources"] + available)
            break
        try:
            guides = benz_specs.menu(fetch(benz_specs.MENU))
            sources = [list(ref) for ref in guides if benz_specs.handles(ref[0]) and benz_specs.trusted_url(ref[1])]
            if len(sources) > len(benz_specs.PROFILES) or len({s[0] for s in sources}) != len(sources):
                raise ValueError("ambiguous brochure links")
            entries[i] = dict(item, sources=item["sources"] + sources)
            menu_status["benzMenu"] = "catalogue" if sources else "no_verified_columns"
        except Exception as error:
            status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
            menu_status["benzMenu"] = status
            if status in BLOCKED:
                pauses.add(menu_host)
        break
    brand_menu_status = defaultdict(dict)
    dynamic_brands = set()
    for i, item in enumerate(entries):
        brand = item["brand"]
        src_list = list(item["sources"])
        if brand == "大众" and any(s[0] == "fawMenu" and s[1] == vw_specs.FAW_MENU for s in src_list):
            dynamic_brands.add(("大众", "fawSpec"))
            src_list = [s for s in src_list if s[0] != "fawMenu"]
            faw_host = urlsplit(vw_specs.FAW_MENU).netloc
            if faw_host in pauses or time.monotonic() >= deadline:
                brand_menu_status[brand]["fawMenu"] = "access_on_hold" if faw_host in pauses else "budget"
            else:
                try:
                    existing_keys = {s[0] for s in src_list}
                    extra = [s for s in vw_specs.faw_sources(fetch(vw_specs.FAW_MENU), allow_dynamic=True)
                             if s[0] not in existing_keys]
                    src_list.extend(extra)
                    brand_menu_status[brand]["fawMenu"] = "catalogue" if extra else "current"
                except Exception as error:
                    status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
                    brand_menu_status[brand]["fawMenu"] = status
                    if status in BLOCKED:
                        pauses.add(faw_host)
            entries[i] = dict(item, sources=src_list)
        elif brand == "宝马" and any(s[0] == "bmwMap" and s[1] == bmw_specs.SITEMAP for s in src_list):
            dynamic_brands.add(("宝马", "bmwWeb"))
            src_list = [s for s in src_list if s[0] != "bmwMap"]
            bmw_host = urlsplit(bmw_specs.SITEMAP).netloc
            if bmw_host in pauses or time.monotonic() >= deadline:
                brand_menu_status[brand]["bmwMap"] = "access_on_hold" if bmw_host in pauses else "budget"
            else:
                try:
                    known_paths = {s[1].split("all-models/", 1)[1] for s in src_list
                                   if s[0].startswith("bmwWeb") and "all-models/" in s[1]}
                    extra = [
                        ["bmwAuto" + sha256(u.encode()).hexdigest()[:10], u, ""]
                        for u in bmw_specs.sitemap_urls(fetch(bmw_specs.SITEMAP))
                        if u.split("all-models/", 1)[1] not in known_paths
                    ][:32]
                    src_list.extend(extra)
                    brand_menu_status[brand]["bmwMap"] = "catalogue" if extra else "current"
                except Exception as error:
                    status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
                    brand_menu_status[brand]["bmwMap"] = status
                    if status in BLOCKED:
                        pauses.add(bmw_host)
            entries[i] = dict(item, sources=src_list)
        elif brand == "哈弗" and any(s[0] == "havalMap" and s[1] == other_specs.HAVAL_SITEMAP for s in src_list):
            dynamic_brands.add(("哈弗", "haval"))
            src_list = [s for s in src_list if s[0] != "havalMap"]
            haval_host = urlsplit(other_specs.HAVAL_SITEMAP).netloc
            if haval_host in pauses or time.monotonic() >= deadline:
                brand_menu_status[brand]["havalMap"] = "access_on_hold" if haval_host in pauses else "budget"
            else:
                try:
                    existing_urls = {s[1] for e in entries if e["brand"] == "哈弗" for s in e["sources"]}
                    extra = [s for s in other_specs.haval_sitemap(fetch(other_specs.HAVAL_SITEMAP))
                             if s[1] not in existing_urls]
                    if renderer:
                        src_list.extend(extra)
                    brand_menu_status[brand]["havalMap"] = "catalogue" if extra else "current"
                except Exception as error:
                    status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
                    brand_menu_status[brand]["havalMap"] = status
                    if status in BLOCKED:
                        pauses.add(haval_host)
            entries[i] = dict(item, sources=src_list)
    gates = {urlsplit(url).netloc: Lock() for e in entries for _, url, _ in e["sources"]}
    def scan_brand(item):
        docs, logs = [], {}
        bmw_pages = {}
        bmw_seen_codes = {s[0].removeprefix("bmwWeb") for s in item["sources"] if s[0].startswith("bmwWeb")}
        for key, url, series in item["sources"]:
            host = urlsplit(url).netloc
            with gates[host]:
                if host in pauses:
                    logs[key] = "access_on_hold"
                    continue
                if host in throttled:
                    logs[key] = "http_429"
                    continue
                if host in slow or time.monotonic() >= deadline:
                    logs[key] = "budget"
                    continue
                try:
                    if key.startswith(("bmwWeb", "bmwAuto")):
                        if url not in bmw_pages:
                            bmw_pages[url] = fetch(url)
                        data = bmw_pages[url]
                    else:
                        data = renderer(key, url) if renderer and dynamic(key) else fetch(url)
                    if key in pinned and (not data or sha256(data).hexdigest() != pinned[key]):
                        logs[key] = "document_changed"
                        continue
                    if not data:
                        logs[key] = "empty"
                        continue
                    if key.startswith("bmwAuto"):
                        discovered = bmw_specs.discover_page(url, data, price, compact, skip_codes=bmw_seen_codes)
                        added = 0
                        for subkey, subseries, parsed, meta in discovered:
                            doc = _finalize_doc(subkey, url, item["brand"], subseries, data, parsed, meta, fields, compact)
                            if doc:
                                docs.append(dict(doc, checked=now))
                                bmw_seen_codes.add(subkey.removeprefix("bmwWeb"))
                                logs[subkey] = "table"
                                added += 1
                        logs[key] = "table" if added else "no_verified_columns"
                        continue
                    if not series and other_specs.haval_slug(key):
                        inferred, parsed, meta = other_specs.discover_haval(key, data, price, compact)
                        doc = _finalize_doc(key, url, item["brand"], inferred, data, parsed, meta, fields, compact) if inferred else None
                        if doc:
                            docs.append(dict(doc, checked=now))
                            logs[key] = "table"
                        else:
                            logs[key] = "no_verified_columns"
                        continue
                    if not series:
                        expanded, logs[key] = discover(key, url, data, item, fetch, fields, price, compact, deadline, now)
                        docs.extend(expanded)
                        continue
                    doc = parse(key, url, item["brand"], series, data, fields, price, compact,
                                fetch=fetch, deadline=deadline)
                    if time.monotonic() >= deadline and not doc:
                        logs[key] = "budget"
                        continue
                    if not doc:
                        logs[key] = "no_verified_columns" if series else "entry_only"
                        continue
                    docs.append(dict(doc, checked=now))
                    logs[key] = "highlights" if url == SVW else "table"
                except Exception as error:
                    status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
                    if status in BLOCKED:
                        pauses.add(host)
                    elif status == "http_429":
                        throttled.add(host)
                    elif renderer and status in {"TimeoutError", "ReadTimeout", "ConnectTimeout"}:
                        # One slow interactive selector must not consume every
                        # other manufacturer's browser budget.
                        slow.add(host)
                    logs[key] = status
        return docs, logs
    docs, results = [], {}
    # Sync Playwright must stay on the browser's owning thread.
    with ThreadPoolExecutor(max_workers=workers) as executor:
        scans = map(scan_brand, entries) if renderer else executor.map(scan_brand, entries)
        for item, (found, state) in zip(entries, scans, strict=True):
            docs.extend(found)
            results.setdefault(item["brand"], {}).update(state)
    if menu_status:
        results["奔驰"].update(menu_status)
    for brand, state in brand_menu_status.items():
        results.setdefault(brand, {}).update(state)
    # Use only a previously measured table for the exact same origin, without
    # renewing its observation date. Do not fall back on an access refusal.
    outages = {"budget", "TimeoutError", "ReadTimeout", "ConnectTimeout", "ConnectionError",
               "http_429", "http_502", "http_503", "http_504"}
    menu_for_prefix = {"bmwWeb": "bmwMap", "fawSpec": "fawMenu", "haval": "havalMap"}
    emitted_ids = {doc["id"] for doc in docs}
    for doc in previous.get("documents", []):
        group = doc.get("brand")
        key = doc.get("id", "").removeprefix("cn:")
        if doc.get("id") in emitted_ids:
            continue
        current = results.get(group, {}).get(key)
        if current is None and group == "宝马" and key.startswith("bmwWeb") and isinstance(doc.get("url"), str):
            current = results.get(group, {}).get("bmwAuto" + sha256(doc["url"].encode()).hexdigest()[:10])
        if key in pinned and doc.get("sha256") != pinned[key]:
            continue
        matched_dyn = next(((db, dp) for db, dp in dynamic_brands if group == db and key.startswith(dp)), None)
        menu_state = brand_menu_status.get(group, {}).get(menu_for_prefix.get(matched_dyn[1], "")) if matched_dyn else None
        transient = (current in outages) if current is not None else (menu_state in outages)
        if not transient or type(doc.get("checked")) is not int or not 0 <= now - doc["checked"] < 7 * 86400:
            continue
        if (any(group == e["brand"] and [key, doc.get("url"), doc.get("series")] in e["sources"] for e in entries)
                or matched_dyn):
            docs.append(doc)
            emitted_ids.add(doc.get("id"))
    return docs, results, sorted(pauses)
