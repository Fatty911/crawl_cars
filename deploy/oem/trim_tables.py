"""Verify public trim tables. No model submitted by a visitor can select a URL."""
import argparse
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import json
from pathlib import Path
import re
import time
import unicodedata

from bs4 import BeautifulSoup
import requests

MG = "https://www.saicmg.com/"
DEEPAL = "https://deepal.com.cn/car/configuration?car={}&source=1&sort=1"
XPENG = "https://www.xiaopeng.com/{}/configuration.html"
HIMA = "https://hima.auto/"
HIMA_BRANDS = {"zhijie": "智界", "xiangjie": "享界", "shangjie": "尚界", "zunjie": "尊界", "wenjie": "问界"}
HOLD = {401, 402, 403, 451}
DAY = 86400


def compact(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value)))


def plain(value):
    return compact(re.sub(r"<sup>.*?</sup>|<[^>]*>", "", str(value))).rstrip("*")


def require(valid):
    if not valid:
        raise ValueError("layout or trim identity changed")


def price(value):
    text = compact(value).removeprefix("统一零售价")
    if re.fullmatch(r"\d{1,3}(?:,\d{3})+", text):
        text = text.replace(",", "")
    require(re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)?", text))
    number = Decimal(text.rstrip("万元"))
    if "万" not in text:
        number /= 10000
    require(1 <= number <= 2000)
    return format(number.normalize(), "f")


def extract(label, value):
    """Only take unambiguous values in known units. Do not expand a dash to 'no'."""
    name, text = re.sub(r"\*\d+$", "", plain(label)), plain(value)
    if text in {"", "-", "−", "—", "None", "待定"}:
        return {}
    if re.fullmatch(r"长[/×*]?宽[/×*]?高\(mm\)", name):
        match = re.fullmatch(r"(\d{4})[/×*](\d{4})[/×*](\d{4})", text)
        return dict(zip(("长(mm)", "宽(mm)", "高(mm)"), match.groups())) if match else {}
    if re.fullmatch(r"前/后轮距\(mm\)", name) and re.fullmatch(r"\d{4}/\d{4}", text):
        return dict(zip(("前轮距(mm)", "后轮距(mm)"), text.split("/")))
    # The manufacturer page establishes provenance, not a drive cycle.
    # Keep an unlabeled number unqualified even if the next row says CLTC.
    consumption = re.fullmatch(
        r"(?:(CLTC|WLTC|NEDC|WLTP|EPA))?(?:综合工况|综合|百公里)?(?:电耗|耗电量|电能消耗量)\(kWh/100km\)",
        name, re.I)
    if consumption and re.fullmatch(r"\d+(?:\.\d+)?(?:kWh/100km)?", text, re.I):
        value = re.sub("kWh/100km$", "", text, flags=re.I)
        if 0 < float(value) < 200:
            cycle = consumption[1]
            return {"百公里耗电量(kWh/100km)": (cycle.upper() + ":" if cycle else "") + value}
    if name.startswith("直流快充时间"):
        span = re.search(r"(\d{1,2})%[-~至充]+(\d{2,3})%", name)
        if span and 0 <= int(span[1]) < int(span[2]) <= 100:
            values = {"快充电量(%)": span[1] + "-" + span[2]}
            duration = re.fullmatch(r"(\d+(?:\.\d+)?)(?:分钟|min)?", text)
            if duration and ("分钟" in name + text or "min" in text):
                values["快充时间[min]"] = duration[1]
            return values
    if name in {"电池温度管理系统(低温加热、APP远程预加热)", "电池温度管理系统(低温加热)"} and text == "●":
        return {"电池温度管理": "低温加热"}
    if name == "动力电池冷却方式" and text in {"风冷", "液冷", "直冷"}:
        return {"电池冷却方式": text}
    if name == "电芯品牌" and re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9()]{2,30}", text):
        return {"电芯品牌": text}
    for pattern, field, units, low, high in [
        (r"长", "长(mm)", r"毫米|mm", 2000, 7000),
        (r"宽", "宽(mm)", r"毫米|mm", 1000, 3000),
        (r"高", "高(mm)", r"毫米|mm", 800, 4000),
        (r"轴距(?:\(mm\))?", "轴距(mm)", r"毫米|mm", 1200, 6000),
        (r"整备质量(?:\(kg\))?", "整备质量(kg)", r"公斤|kg", 400, 6000),
        (r"满载质量(?:\(kg\))?", "满载质量(kg)", r"公斤|kg", 500, 9000),
        (r"最小转弯半径(?:\(m\))?", "最小转弯半径(m)", r"米|m", 2, 15),
        (r"(?:动力)?电池(?:总电量|电量|能量)(?:\(kWh\))?", "电池能量(kWh)", r"千瓦时|kWh", 1, 300),
        (r"最高车速(?:\(km/h\)|km/h)?", "最高车速(km/h)", r"公里/小时|km/h", 60, 500),
        (r"(?:0[-~]100km/h加速时间|百公里加速时间)\(s\)", "百公里加速(s)", r"秒|s", 1, 60),
        (r"座位数(?:\(个\))?", "座位数(个)", "座|个", 1, 12),
    ]:
        if not re.fullmatch(pattern, name, re.I):
            continue
        match = re.fullmatch(r"(\d+(?:\.\d+)?)(?:" + units + r")?", text, re.I)
        if match and low <= float(match[1]) <= high:
            return {field: match[1]}
    return {}


def table(series, url, raw, title, names, prices, lines, year="", chips=None):
    require(0 < len(names) == len(prices) <= 40)
    require(len(set(map(compact, names))) == len(names))
    trims = [dict(name=name.strip(), price=price(p), values={}) for name, p in zip(names, prices)]
    for label, values in lines:
        if len(values) != len(trims):
            continue
        for trim, value in zip(trims, values):
            for key, fact in extract(label, value).items():
                require(trim["values"].get(key, fact) == fact)
                trim["values"][key] = fact
    for index, trim in enumerate(trims):
        require(trim["name"] and len(trim["name"]) <= 96 and len(trim["values"]) >= 2)
        if chips and chips[index]:
            trim["chips"] = chips[index]
    return dict(series=series, url=url, sha256=hashlib.sha256(raw).hexdigest(), title=title, year=year, trims=trims)


def mg_menu(data):
    models = json.loads(data)
    require(isinstance(models, list) and 0 < len(models) <= 40)
    result = {}
    for model in models:
        key = model["modal"]
        require(re.fullmatch(r"[a-z0-9_-]{2,24}", key) and key not in result)
        result[key] = model["name"]
    return result


def mg_table(code, name, raw):
    document = json.loads(raw)
    title = document["title"]
    require(compact(title).casefold() == compact(name).casefold())
    names = [re.sub(r"\s*官方指导价$", "", x["val"]).strip() for x in document["tr"]]
    prices = [x["price"] for x in document["tr"]]
    lines = []
    for group in document["th"]:
        if "选装" in group["name"]:
            continue
        for block in group["val"]:
            for item in block["val"]:
                if isinstance(item, dict) and item.get("name") and isinstance(item.get("val"), list):
                    lines.append((item["name"], [cell.get("val") for cell in item["val"]]))
    year = re.search(r"(20\d\d)款", title)
    series = re.sub(r"20\d\d款|全新", "", title).strip()
    require(series.upper().startswith("MG"))
    return table(series, MG + "configure.html?vehicle=" + code, raw, title, names, prices, lines,
                 year[1] if year else "")


def deepal_table(code, raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    titles = doc.select('[class*="mainTitle___"]')
    require(len(titles) == 1)
    title = compact(titles[0].get_text())
    require("配置表" in title and "深蓝" in title and re.search(r"深蓝(?:20\d\d款)?" + re.escape(code) + r"(?![0-9])", title))
    lines = []
    for block in doc.select('[class*="configurationLite___"]'):
        cells = block.select('[class*="configurationLiteValue___"] > div > div')
        if cells:
            label = block.find(recursive=False).get_text(strip=True)
            lines.append((label, [v.get_text(strip=True) for v in cells]))
    require(len(lines) > 10 and "标配" in lines[0][0] and "指导价" in lines[1][0])
    year = re.search(r"(20\d\d)款", title)
    return table("深蓝" + code, DEEPAL.format(code), raw, title, lines[0][1], lines[1][1], lines[2:],
                 year[1] if year else "")


def xpeng_table(slug, raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    title = compact(doc.title.get_text())
    series = re.fullmatch(r"(?:全新)?(?:(20\d\d)款)?(?:小鹏)?(?:MONA)?([A-Z]\d+(?:\+|i)?)参数配置表", title)
    require(series and re.fullmatch(re.escape(series[2].lower().replace("+", "_plus")) + r"(?:n|_20\d\d)?", slug))
    records = []
    for script in doc.select("script"):
        body = script.get_text().strip().rstrip(";")
        if body.startswith("self.__next_f.push(") and "configdata" in body:
            # Parse data only. The manufacturer's scripts are never evaluated here.
            envelope = json.loads(body[len("self.__next_f.push("):-1])
            payload = json.loads(envelope[1].split(":", 1)[1])
            records.extend(payload[3]["configdata"])
    require(1 <= len(records) <= 4)
    name = ("小鹏MONA " if "MONA" in title else "小鹏") + series[2]
    tables = [xpeng_sheet(slug, raw, title, sheet, name, series[1] or "") for sheet in records]
    result = tables[0]
    result["trims"] = [car for sheet in tables for car in sheet["trims"]]
    require(len({car["name"] for car in result["trims"]}) == len(result["trims"]))
    return result


def xpeng_sheet(slug, raw, title, sheet, model, year):
    names = [plain(n) for n in sheet["carType"]["data"]]
    prices = sheet["priceConfig"]["data"]
    lines, chips = [], [[] for _ in names]
    for group in sheet["data"]:
        for item in group["data"]:
            values = item.get("data", [])
            name = plain(item["name"])
            if not isinstance(values, list) or not values:
                continue
            if not re.search("选装|升级包|主题", group["name"]):
                # A one-cell shared specification on this template spans every trim.
                lines.append((name, values * len(names) if len(values) == 1 else values))
            if len(values) != len(names) or "座舱" in name:
                continue
            match = re.fullmatch(r"(?:共)?(\d+)颗(.+?芯片)-有效算力(\d+)TOPS", name, re.I)
            explicit = re.fullmatch(r"辅助驾驶(.+?芯片)\*(\d+)颗?\(有效算力(\d+)TOPS\)", name, re.I)
            if not match and not explicit:
                continue
            count, chip, tops = match.groups() if match else (explicit[2], explicit[1], explicit[3])
            # Whole-car compute can include a cockpit processor. Unscoped figures
            # may corroborate readings, but must never add new ADAS capacities.
            for i, status in enumerate(values):
                if status in {"●", "○"}:
                    fact = [status, count + "颗" + chip, int(tops), "辅助驾驶" if explicit else "全车"]
                    if fact not in chips[i]:
                        chips[i].append(fact)
    return table(model, XPENG.format(slug), raw, title, names, prices, lines, year, chips)


def xpeng_menu(data):
    # Follow the public navigation names, not a guessed translation of the trim.
    html = data.decode("utf8").replace(r'\"', '"')
    pairs = re.findall(r'"text":"(?:20\d\d款)?([A-Z]\d+\+?)","link":"/([a-z0-9_]{2,24})\.html","cover":', html)
    return sorted({slug for name, slug in pairs if slug.startswith(name.lower().replace("+", "_plus"))})


def deepal_menu(raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    return sorted({m[1] for label in doc.select('[class*="carName___"]')
                   if (m := re.search(r"深蓝([A-Z]{1,3}\d{1,3})$", label.get_text(strip=True)))})


def deepal_render(code, browser):
    """Read the public visible table. No decoding of the private API protocol."""
    from urllib.parse import urlparse
    page = browser.new_page(service_workers="block")
    denied = []

    def allowed(route):
        req = route.request
        u = urlparse(req.url)
        same_site = u.netloc in ("deepal.com.cn", "www.deepal.com.cn", "app-api.deepal.com.cn")
        read = req.method in ("GET", "OPTIONS") or (
            req.method == "POST" and u.netloc == "app-api.deepal.com.cn"
            and u.path == "/cms/appapi/v1/cmsOwParams/owDetails")
        if same_site and u.scheme == "https" and read and req.resource_type not in ("media", "image", "font"):
            route.continue_()
        else:
            route.abort()

    def status(response):
        if response.status in HOLD | {429} and response.request.resource_type in ("xhr", "fetch", "document"):
            denied.append(response.status)

    try:
        page.route("**/*", allowed)
        page.on("response", status)
        url = DEEPAL.format(code)
        response = page.goto(url, timeout=18000, wait_until="domcontentloaded")
        if response.status != 200:
            raise ValueError("http_" + str(response.status))
        require(page.url == url)
        page.locator('[class*="configurationLite___"]').nth(5).wait_for(timeout=14000)
        return page.content().encode()
    finally:
        page.close()
        if denied:
            raise ValueError("http_" + str(denied[0]))


def download(url):
    with requests.get(url, stream=True, allow_redirects=False, timeout=(4, 9)) as response:
        if response.status_code != 200:
            raise ValueError("http_" + str(response.status_code))
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            require(len(data) <= 3000000)
        return bytes(data)


def hima_menu(brand, raw):
    """Read the manufacturer's own catalogue, never follow an arbitrary href."""
    require(brand in HIMA_BRANDS)
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title and HIMA_BRANDS[brand] in compact(doc.title.get_text()))
    prefix = HIMA + brand + "/"
    slugs = {}
    for link in doc.select("a[href]"):
        url = link["href"]
        if not url.startswith(prefix):
            continue
        match = re.fullmatch(r"([a-z]{1,3}\d{1,3}t?(?:-new)?)/", url[len(prefix):])
        if match:
            slugs[match[1]] = None
    require(slugs)
    return list(slugs)[:5]


def hima_table(brand, slug, raw):
    require(brand in HIMA_BRANDS and re.fullmatch(r"[a-z]{1,3}\d{1,3}t?(?:-new)?", slug))
    url = HIMA + brand + "/" + slug + "/configuration/"
    code = slug.removesuffix("-new").upper()
    make = HIMA_BRANDS[brand]
    series = make + code
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title)
    title = compact(doc.title.get_text())
    require(re.fullmatch(make + "新?" + code + r"(?:Ultra)?参数配置表?-(?:鸿蒙智行|华为)官网", title))
    for footnote in doc.select("sup"):
        footnote.decompose()

    def text(cell):
        return compact(cell.get_text()).replace("\u2060", "")

    # Divide on actual header rows. Merged cells do not establish positional
    # identity; only use complete one-cell-per-trim rows from the same sheet.
    sheets = []
    for line in doc.select(".line"):
        heading = line.find("div", recursive=False)
        if not heading:
            continue
        key = text(heading)
        if line.find_parent(class_="table-mob-show"):
            continue
        nodes = line.select(".list > div")
        cells = [text(cell) for cell in nodes]
        if "line-header" in line.get("class", []):
            if any("six-seat-title" in node.get("class", []) for node in nodes):
                cells = []
                for node in nodes:
                    classes = node.get("class", [])
                    if "five-seat-title" in classes or "six-seat-title" in classes:
                        continue
                    seats = [seat for seat in ("five", "six") if seat + "-seat-car" in classes]
                    require(len(seats) == 1)
                    cells.append(text(node) + ("五座" if seats == ["five"] else "六座"))
            require("配置名称" in key and 0 < len(cells) <= 40)
            sheets.append((cells, {}))
        elif sheets and cells and key:
            headers, entries = sheets[-1]
            if len(cells) != len(headers):
                # Some tables span the same exterior measurements across
                # powertrain/seat groups. Only a unanimous figure can be used.
                if (key not in {"轴距(mm)", "长×宽×高(mm)"} or len(cells) < 2 or len(set(cells)) != 1
                        or not all(re.search("[五六]座$", h) for h in headers)):
                    continue
                cells = cells[:1] * len(headers)
            if key in entries and entries[key] != cells:
                entries[key] = None  # conflicting duplicate label
            else:
                entries[key] = cells
    require(0 < len(sheets) <= 6)
    result = None
    seen = set()
    for labels, entries in sheets:
        prices = entries.get("建议零售价") or entries.get("全国建议零售价")
        require(prices)
        names = []
        for label in labels:
            name = re.sub("^" + make + "新?" + code, "", label)
            require(name and not re.match(r"^(?:问界|智界|享界|尊界|尚界|[A-Z]\d{1,3})", name))
            names.append(name)
        lines = []
        for key, cells in entries.items():
            if not cells:
                continue
            if key in {"电池容量(kWh)", "电池电量(kWh)"}:
                key = "电池能量(kWh)"
                cells = [v.removeprefix("●") for v in cells]
            lines.append((key, cells))
        sheet = table(series, url, raw, title, names, [v.removeprefix("¥") for v in prices], lines)
        for i, trim in enumerate(sheet["trims"]):
            def value(label):
                return entries[label][i] if entries.get(label) else ""

            seat = re.search("([五六])座$", trim["name"])
            if seat:
                count = "5" if seat[1] == "五" else "6"
                require(trim["values"].get("座位数(个)", count) == count)
                trim["values"]["座位数(个)"] = count
            energy = value("能源类型") or trim["name"]
            if "增程" in energy:
                trim["energy"] = "增程式"
            elif "纯电" in energy:
                trim["energy"] = "纯电动"
            require(not ("增程" in trim["name"] and trim.get("energy") != "增程式"))
            require(not ("纯电" in trim["name"] and trim.get("energy") != "纯电动"))
            for attr, label, pattern in (("drive", "驱动形式", r"前驱|后驱|四驱"),
                                         ("lidar", "激光雷达", r"\d{2,4}线")):
                tokens = set(re.findall(pattern, value(label)))
                if len(tokens) == 1 and "○" not in value(label):
                    trim[attr] = tokens.pop()
            key = (trim["name"], trim["price"])
            require(key not in seen)
            seen.add(key)
        if result is None:
            result = sheet
        else:
            result["trims"].extend(sheet["trims"])
    require(len(result["trims"]) <= 80)
    return result


def refresh(previous=None, fetch=download, render=None):
    now = int(time.time())
    previous = previous or {}
    pending = {}
    documents = []
    blocked = {f"http_{status}" for status in HOLD} | {"access_on_hold"}
    for key, reason in previous.get("pending", {}).items():
        if reason in blocked:
            pending[key] = "access_on_hold"
    paused = set()

    def collect(key, read):
        family = key.split(":")[0]
        if key in pending or family in paused:
            return None
        try:
            return read()
        except Exception as error:
            status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
            pending[key] = status
            if status in blocked or status == "http_429":
                paused.add(family)
            return None

    def add(key, read):
        record = collect(key, read)
        if record:
            documents.append(dict(record, checked=now, id=key))

    menu = collect("mg:menu", lambda: mg_menu(fetch(MG + "data/carconfigmenu.json")))
    for code, name in list((menu or {}).items())[:12]:
        add("mg:" + code, lambda: mg_table(code, name, fetch(MG + "data/carconfig-" + code + ".json")))
    menu = collect("xp:menu", lambda: xpeng_menu(fetch("https://www.xiaopeng.com/")))
    for slug in list(dict.fromkeys(["p7n", "g7_2026"] + (menu or [])))[:12]:
        add("xp:" + slug, lambda: xpeng_table(slug, fetch(XPENG.format(slug))))
    if render:
        codes = ["L06", "SL03", "L07"]
        for code in codes:
            body = collect("deep:" + code, lambda: render(code))
            if body:
                add("deep:" + code, lambda: deepal_table(code, body))
                if code == "L06":
                    for new in deepal_menu(body):
                        if new not in codes and len(codes) < 10:
                            codes.append(new)

    # One host-wide budget, including the brand menus. collect() pauses all
    # HIMA requests on refusal and retains the explicit hold across runs.
    deadline = time.monotonic() + 65
    for brand in HIMA_BRANDS:
        if time.monotonic() >= deadline or "hima" in paused:
            break
        prefix = "hima:" + brand + ":"
        menu = collect(prefix + "menu", lambda: hima_menu(brand, fetch(HIMA + brand + "/")))
        for slug in menu or []:
            key = prefix + slug
            if time.monotonic() >= deadline:
                pending.setdefault(key, "budget")
                continue
            url = HIMA + brand + "/" + slug + "/configuration/"
            add(key, lambda: hima_table(brand, slug, fetch(url)))

    # Retain a known good parse only for a temporary failure. Never renew its date.
    for doc in previous.get("documents", []):
        if (str(doc.get("id", "")).startswith("hima:") and doc["id"] not in pending
                and not any(x["id"] == doc["id"] for x in documents)
                and (time.monotonic() >= deadline or "hima" in paused or
                     doc["id"].rsplit(":", 1)[0] + ":menu" in pending)):
            pending[doc["id"]] = "menu_unavailable"
        if (doc.get("id") in pending and pending[doc["id"]] not in blocked
                and 0 <= now - doc.get("checked", 0) < 7 * DAY):
            documents.append(doc)
    return {"version": 1, "checked": now, "documents": documents, "pending": pending}


def main():
    from playwright.sync_api import sync_playwright
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    prev = json.loads(args.previous.read_bytes()) if args.previous and args.previous.is_file() else {}
    with sync_playwright() as driver:
        browser = driver.chromium.launch(channel="chrome", headless=True)
        try:
            feed = refresh(prev, render=lambda code: deepal_render(code, browser))
        finally:
            browser.close()
    print("Manufacturer tables", [(d["id"], len(d["trims"])) for d in feed["documents"]], feed["pending"])
    data = json.dumps(feed, ensure_ascii=False, separators=(",", ":")).encode()
    require(len(data) <= 2000000)
    if args.output.is_symlink() or args.output.exists():
        raise ValueError("refusing to overwrite a previous snapshot")
    args.output.write_bytes(data + b"\n")


if __name__ == "__main__":
    main()
