"""China manufacturer model tables, scoped to public configuration pages."""
import hashlib
import json
import re
import time
from urllib.parse import urlsplit

from bs4 import BeautifulSoup

LEXUS = "https://www.lexus.com.cn/models/"
TOYOTA = "https://www.gac-toyota.com.cn/specs/3"
RADIUS = "最小转弯半径(m)"
GAC_MODELS = {"凯美瑞": "camry", "锋兰达": "frontlander", "威兰达": "wildlander",
              "汉兰达": "highlander", "赛那": "sienna", "铂智4X": "bz4x",
              "埃尔法": "alphard", "汉兰达380T": "highlander380t"}


def check(valid):
    if not valid:
        raise ValueError("inconsistent official radius table")


def lexus_data(raw):
    scripts = BeautifulSoup(raw.decode("utf8"), "html.parser").select("script#__NEXT_DATA__")
    check(len(scripts) == 1)
    return json.loads(scripts[0].string)["props"]["pageProps"]


def lexus_menu(raw):
    menu = lexus_data(raw)["resModelList"]
    check(menu["retCode"] == 0)
    return sorted({row["aliasName"] for row in menu["data"]
                   if re.fullmatch(r"[a-z]{2}(?:\d{3}h?)?", str(row.get("aliasName", "")))})[:16]


def lexus_sheet(slug, raw, fields, price, plain, *, complete=False):
    check(re.fullmatch(r"[a-z]{2}(?:\d{3}h?)?", slug))
    page = lexus_data(raw)
    check(page["modelKeyName"] == slug and page["data"]["retCode"] == 0)
    labels = {"车身全长(毫米)": "长(mm)", "车身全宽(毫米)": "宽(mm)", "轴距(毫米)": "轴距(mm)",
              "车身全高(毫米)": "高(mm)", "最小转弯半径(车轮)(米)": RADIUS}
    trims = []
    for model in page["data"]["data"]:
        info = model["carInfo"]
        name = plain(info["name"])
        check(name.lower().startswith(slug) and re.fullmatch(r"[￥¥]\d{1,3}(?:,\d{3})+", info["price"]))
        cells, drive = [], set()
        for group in model["carModelSpec"]["items"]:
            for item in group.get("child", []):
                key, value = plain(item["key"]), item.get("value")
                if isinstance(value, (str, int, float)):
                    cells.append((labels.get(key, key), str(value)))
                elif isinstance(value, list):
                    for option in value:
                        if isinstance(option, dict) and option.get("c_key") and option.get("c_val") is not None:
                            part = plain(option["c_key"])
                            full = key + " · " + part
                            if key == "轮胎尺寸" and part in {"前", "后"}:
                                full = part + "轮胎规格"
                            cells.append((full, str(option["c_val"])))
                if key == "驱动系统" and isinstance(value, str):
                    drive.add(plain(value))
        values = fields(cells)
        if (RADIUS in values or (complete and "轴距(mm)" in values)) and len(drive) <= 1:
            trims.append(dict(name=name, price=price(info["price"][1:]), values=values,
                              drive=next(iter(drive), "")))
    series = "雷克萨斯" + slug[:2].upper()
    check(0 < len(trims) <= 40 and len({(t["name"], t["price"]) for t in trims}) == len(trims))
    return dict(series=series, title=series, url=LEXUS + slug + "/spec",
                sha256=hashlib.sha256(raw).hexdigest(), year="", trims=trims)


def gac_value(cell):
    value = cell.get_text(" ", strip=True)
    if cell.select_one(".mark-hollow, .option-text"):
        return "○ " + value
    if cell.select_one(".mark-solid, .solid-dot"):
        return "● " + value
    if cell.select_one(".dash-line"):
        return "—"
    return value


def gac_sheet(model, tab, raw, fields, price, plain, *, complete=False):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    check(model in GAC_MODELS and [x.get_text(strip=True) for x in doc.select("h1.selected-model-name")] == [model])
    active = [x.get_text(strip=True) for x in doc.select(".tab-btn.active .tab-label")]
    check(active == ([tab] if tab else []))
    cards = doc.select(".version-card-list .version-card-item")
    check(1 <= len(cards) <= 36)
    rows, details = {}, []
    for row in doc.select(".spec-row-item"):
        label = row.select_one(".spec-label")
        name = plain(label.get_text()).replace("长*宽*高", "长×宽×高") if label else ""
        cells = [gac_value(x) for x in row.select(".spec-val-list > .spec-val-cell")]
        if name and len(cells) == len(cards):
            details.append((name, cells))
        if name not in ("长×宽×高(mm)", "轴距(mm)", "最小转弯半径(m)"):
            continue
        check(name not in rows and len(cells) == len(cards))
        rows[name] = cells
    check(complete or len(rows) == 3)
    trims = []
    for i, card in enumerate(cards):
        name = plain(card.select_one(".ver-name").get_text())
        msrp = re.fullmatch(r"[¥￥](\d+(?:\.\d+)?万)起?", plain(card.select_one(".price-val").get_text()))
        values = fields([(k, v[i]) for k, v in details])
        check(msrp and name and all(k in values for k in ("长(mm)", "宽(mm)", "轴距(mm)")))
        check(complete or RADIUS in values)
        trims.append(dict(name=name, price=price(msrp[1]), values=values))
    check(len({(t["name"], t["price"]) for t in trims}) == len(trims))
    return dict(series=model, title=model, url=TOYOTA, year="", trims=trims, tab=tab,
                sha256=hashlib.sha256(raw).hexdigest())


def gac_render(browser, deadline, blocked):
    """Only follow model and powertrain controls actually listed on the official page."""
    from playwright.sync_api import TimeoutError as PageTimeout
    page = browser.new_page(service_workers="block")
    page.set_default_timeout(10000)
    denied = []
    output = []
    def route(req):
        resource = req.request
        u = urlsplit(resource.url)
        if (u.scheme == "https" and u.hostname and
                (u.hostname == "gac-toyota.com.cn" or u.hostname.endswith(".gac-toyota.com.cn")) and
                resource.resource_type not in ("media", "image", "font")):
            req.continue_()
        else:
            req.abort()
    def observe(response):
        if response.request.resource_type in ("document", "xhr", "fetch") and response.status in blocked:
            denied.append(response.status)
    def ready():
        if denied:
            raise ValueError("http_" + str(denied[0]))
        return time.monotonic() < deadline
    try:
        page.route("**/*", route)
        page.on("response", observe)
        response = page.goto(TOYOTA, wait_until="domcontentloaded", timeout=20000)
        check(response.status == 200 and page.url == TOYOTA)
        page.locator(".version-card-item .ver-name").first.wait_for()
        if page.locator(".cookie-close-btn").count():
            page.locator(".cookie-close-btn").first.click()
        choose = page.locator(".model-select-wrapper").first
        choose.click()
        names = page.locator(".menu-item .car-name-text").all_text_contents()
        choose.click()
        first = page.locator("h1.selected-model-name").inner_text().strip()
        for model in dict.fromkeys([first] + names):
            if model not in GAC_MODELS or not ready():
                continue
            if page.locator("h1.selected-model-name").inner_text().strip() != model:
                old = page.locator(".version-card-item .ver-name").all_inner_texts()
                choose.click()
                page.locator(".menu-item .car-name-text").filter(has_text=re.compile(
                    "^" + re.escape(model) + "$")).click()
                page.wait_for_function("""([model, old])=>{
                  const a=[...document.querySelectorAll('.version-card-item .ver-name')].map(x=>x.innerText);
                  return a.length && JSON.stringify(a)!==JSON.stringify(old) &&
                    document.querySelector('h1.selected-model-name')?.innerText.trim()===model;
                }""", arg=[model, old])
            labels = page.locator(".tab-btn .tab-label").all_inner_texts()
            for index, tab in enumerate(labels or [""]):
                if not ready():
                    break
                if tab and page.locator(".tab-btn.active .tab-label").inner_text() != tab:
                    old = page.locator(".version-card-item .ver-name").all_inner_texts()
                    page.locator(".tab-btn").nth(index).click()
                    page.wait_for_function("""([tab,old])=>{
                      const a=[...document.querySelectorAll('.version-card-item .ver-name')].map(x=>x.innerText);
                      return a.length && JSON.stringify(a)!==JSON.stringify(old) &&
                        document.querySelector('.tab-btn.active .tab-label')?.innerText.trim()===tab;
                    }""", arg=[tab,old])
                check(page.url == TOYOTA)
                # Analytics can stay active after the table has finished. Only
                # consider the selected model once headings and cells align.
                page.wait_for_function("""model=>{
                  const n=document.querySelectorAll('.version-card-list .version-card-item').length;
                  const rows=[...document.querySelectorAll('.spec-row-item')].filter(
                    r=>/^(?:长[×*]宽[×*]高|轴距|最小转弯半径)/.test(r.querySelector('.spec-label')?.innerText.trim()||''));
                  return n>0 && rows.length>=2 && rows.every(r=>r.querySelectorAll('.spec-val-cell').length===n) &&
                    document.querySelector('h1.selected-model-name')?.innerText.trim()===model;
                }""", arg=model)
                if ready():
                    output.append((model, tab, index, page.content().encode('utf8')))
        return output, None if ready() else "budget"
    except PageTimeout:
        # No unverified panel can enter output. Keep earlier complete panels
        # and signal the outage for bounded carry-over of the remaining ones.
        return output, "TimeoutError"
    finally:
        page.close()
        if denied:
            raise ValueError("http_" + str(denied[0]))
