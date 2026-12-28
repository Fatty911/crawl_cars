"""Zero-login Leapmotor configuration selector. Only the visible table is read."""
from hashlib import sha256
import re
import time
from urllib.parse import urlsplit

from bs4 import BeautifulSoup

if __package__:
    from .field_book import text
else:
    from field_book import text

URL = "https://cn.leapmotor.com/parameter-pk-web.html?platform=web&carTypeId=18"
TITLE = ".parameter-pk-nav-web .title"
MENU = ".van-popover .popover-item"
ROWS = ".container-bottom-right-fix .row-wrap"
MODEL = re.compile(r"零跑([A-Za-z]{1,6}[0-9]{1,3})(增程)?")
ICONS = {"point-icon": ("标配", "●"), "empty-point-icon": ("选配", "○"), "none-icon": ("无", "×")}


def cell(node):
    for marker, (_, symbol) in ICONS.items():
        for icon in node.select("." + marker):
            icon.replace_with(symbol)
    return text(node.get_text(" ", strip=True), 600)


def values(row):
    cells = [cell(node) for node in row.select(":scope > .row-item")]
    # The final scrolling spacer must be empty, even if the last trim is also empty.
    if not cells or cells[-1]:
        raise ValueError("missing table spacer")
    return cells[:-1]


def parse(name, raw, fields, price, compact):
    match = MODEL.fullmatch(name)
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    if not match or cell(page.select_one(TITLE)) != name + "参数配置":
        raise ValueError("wrong model")
    for marker, (label, _) in ICONS.items():
        icon = page.select_one(".dec ." + marker)
        if not icon or icon.parent.get_text(strip=True) != label:
            raise ValueError("unknown equipment legend")
    heads = page.select(".container-top-right .row-wrap")
    if len(heads) != 2 or not page.select_one(".container-top-left").find(string=re.compile(r"^\s*全国指导价\s*$")):
        raise ValueError("missing list price")
    names, prices = map(values, heads)
    if (not 0 < len(names) == len(prices) <= 32 or len(set(names)) != len(names)
            or not all(n.split(" ")[0] == name[2:] for n in names)):
        raise ValueError("trim header mismatch")
    specs = [[] for _ in names]
    group = ""
    for row in page.select(ROWS):
        if not row.select_one(".row-item-sticky"):
            group = cell(row)
            continue
        label, *items = values(row)
        if not label or len(items) != len(names):
            raise ValueError("trim width mismatch")
        if "套装" in group or "选装" in group:
            label = group + " · " + label
        for i, value in enumerate(items):
            specs[i].append((label, value))
    trims = []
    distance = {"CLTC综合工况纯电续航里程(km)"}
    if not match[2]:
        distance.add("CLTC综合工况续航里程(km)")
    for n, amount, entries in zip(names, prices, specs, strict=True):
        facts = fields(entries)
        ranges = {v for k, v in entries if compact(k) in distance and re.fullmatch(r"\d{2,4}", v)}
        if len(ranges) != 1 or not all(facts.get(k) for k in ("长(mm)", "宽(mm)", "轴距(mm)")):
            raise ValueError("incomplete specifications")
        facts["CLTC纯电续航(km)"] = ranges.pop()
        trims.append(dict(name=n, price=price(amount.removesuffix("起")), values=facts, year=""))
    return dict(id="lp:" + name[2:], brand="零跑汽车", series="零跑" + match[1], title=name, year="",
                url=URL, sha256=sha256(raw).hexdigest(), trims=trims)


def render(browser, deadline, previous, hold):
    """Use one public tab and the manufacturer's own model menu. No API replay."""
    page = browser.new_page(locale="zh-CN", service_workers="block")
    page.set_default_timeout(6500)
    denied, result = [], []

    def guard(route):
        req = route.request
        u = urlsplit(req.url)
        if (not denied and u.scheme == "https" and u.netloc in {
                "cn.leapmotor.com", "car-support.leapmotor.cn", "lp-resource-pool.leapmotor.cn",
                "ueapp-oss-static.leapmotor.com", "lp-website-oss-static.leapmotor.com",
                "carod-center.leapmotor.cn"} and req.resource_type not in ("media", "image", "font")):
            route.continue_()
        else:
            route.abort()

    def observe(response):
        if response.status in hold and response.request.resource_type in ("xhr", "fetch", "document"):
            denied.append(response.status)

    try:
        page.route("**/*", guard)
        page.on("response", observe)
        response = page.goto(URL, timeout=12500, wait_until="domcontentloaded")
        if not response or response.status != 200 or page.url != URL:
            raise ValueError("unavailable configuration page")
        page.locator(ROWS + " .row-item-sticky").first.wait_for()
        title = page.locator(TITLE).first
        start = title.inner_text().removesuffix("参数配置")
        title.click()
        choices = page.locator(MENU)
        choices.first.wait_for()
        names = choices.all_text_contents()
        if (not 0 < len(names) <= 32 or start not in names or len(set(names)) != len(names)
                or not all(MODEL.fullmatch(n) for n in names)):
            raise ValueError("unrecognized model selector")
        result.append((start, page.locator(".parameter-pk").first.evaluate("e=>e.outerHTML").encode()))
        for name in sorted(names, key=lambda n: previous.get("lp:" + n[2:], 0)):
            if name == start:
                continue
            if denied or time.monotonic() >= deadline:
                break
            if len(result) > 1:
                title.click()
            with page.expect_request_finished(lambda r: r.url.split("?")[0] ==
                                              "https://car-support.leapmotor.cn/queryCarVersionParams") as loaded:
                page.locator(".van-popover").get_by_text(name, exact=True).first.click()
            status = loaded.value.response()
            if not status or status.status != 200 or denied:
                break
            page.wait_for_timeout(300)
            if page.url != URL or title.inner_text() != name + "参数配置":
                raise ValueError("model change did not settle")
            result.append((name, page.locator(".parameter-pk").first.evaluate("e=>e.outerHTML").encode()))
        return names, result
    finally:
        page.close()
        if denied:
            raise ValueError("http_" + str(denied[0]))
