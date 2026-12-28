"""Extract only named columns in Chinese manufacturer handbooks and selectors."""
from hashlib import sha256
import io
import json
import re
from time import monotonic

from bs4 import BeautifulSoup


def ford_columns(raw, origin, series, fetch, price, deadline):
    """The compare links belong to this exact series menu, with one Nuxt vehicle per URL."""
    site = "https://www.ford.com.cn"
    if not origin.startswith(site + "/"):
        raise ValueError("unexpected car menu")
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    if not page.title or series not in page.title.get_text():
        return []
    links = list(dict.fromkeys(a["href"] for a in page.select("a[href]") if re.fullmatch(
        r"/cross-model-compare-detail\?keys=[A-Za-z0-9_.-]{2,90}%2B[A-Za-z0-9_.-]{2,70}", a["href"])))
    result = []
    for path in links[:12]:
        if monotonic() >= deadline:
            break
        body = fetch(site + path)
        page = BeautifulSoup(body.decode("utf8"), "html.parser")
        source = page.select_one('script#__NUXT_DATA__[type="application/json"]')
        if not source:
            continue
        items = json.loads(source.get_text())
        if not isinstance(items, list) or len(items) > 20000:
            continue

        def at(i):
            if type(i) is not int or not 0 <= i < len(items):
                raise ValueError("invalid vehicle data")
            return items[i]

        cars = [v for v in items if isinstance(v, dict) and "features" in v and "nameplateKey" in v
                and at(v["key"]) + "%2B" + at(v["nameplateKey"]) == path.split("=")[1]]
        if len(cars) != 1:
            continue
        car = cars[0]
        name = at(car["vehicleName"])
        amount = at(car["startingPrice"])
        if (series not in at(car["nameplateTitle"]) or at(car["derivativeStatus"]) != "Active"
                or [e.get_text(strip=True) for e in page.select(".vehicle-name")] != [name]
                or [e.get_text(strip=True) for e in page.select(".starting-price")] != ["官方指导价" + amount + "元"]):
            continue
        lines = []
        for index in at(car["features"]):
            row = at(index)
            label, value = at(row["desc"]), at(row["value"])
            if isinstance(label, str) and isinstance(value, str):
                if "套装" in at(row["categoryName"]):
                    label = at(row["categoryName"]) + " · " + label
                lines.append((label, {"S": "●", "O": "○"}.get(value, value)))
        year = re.search(r"_(20\d\d)$", at(car["nameplateKey"]))
        result.append((name, price(amount), lines, year[1] if year else "", site + path, sha256(body).hexdigest()))
    return result


def brochure(key, raw, series, price, compact):
    """Reject partial columns, reordered headers and legends from other brochures."""
    from pypdf import PdfReader
    if not raw.startswith(b"%PDF") or len(raw) > 9000000:
        return []
    pdf = PdfReader(io.BytesIO(raw))
    if pdf.is_encrypted or not 1 <= len(pdf.pages) <= 20:
        return []
    pages = [page.extract_text() for page in pdf.pages]
    text = compact("\n".join(pages))
    if len(text) > 120000:
        return []
    year, effective = "", ""
    if key.startswith("bmw"):
        model = series.removeprefix("宝马")
        if "BMW" + model not in compact(pages[0]) or "■标准装备" not in text or "□选择装备" not in text:
            return []
        valid = re.search(r"生产月为(20\d\d)年(1[0-2]|[1-9])月", text)
        if not valid:
            return []
        effective = valid[1] + "-" + valid[2].zfill(2)
        if model.startswith("i"):
            header = r"BMW" + re.escape(model) + r"(\d{2}L(?:xDrive)?)"
        else:
            header = r"(xDrive\d{2}L(?:领先型|尊享型)?M运动曜夜套装)"
            marker = re.search(r"(20\d\d)款BMW" + re.escape(model), compact(pages[0]))
            if not marker:
                return []
            year = marker[1]
        legend = {"■": "●", "□": "○", "–": "×", "—": "×"}
        marker = "技术数据"
    else:
        model = series.removeprefix("奔驰")
        if model not in compact(pages[0]) or "●标准配备" not in text or "√该车型选装配备" not in text:
            return []
        header = "(" + re.escape(model) + r"\d{3}L4MATIC[\u4e00-\u9fff]{2}版)"
        legend = {"√": "○", "-": "×"}
        marker = "车型参数"
    tables = [(re.findall(header, compact(page)), page) for page in pages]
    names = [labels for labels, page in tables if marker in compact(page) and labels]
    if len(names) != 1:
        return []
    names = names[0]
    count = len(names)
    if not 2 <= count <= 12 or len(set(names)) != count:
        return []
    specs, amounts = [[] for _ in names], [""] * count
    for labels, page in tables:
        if labels != names:
            continue
        for line in page.splitlines():
            parts = re.sub(r"¥\s+(?=\d)", "¥", line).strip().rsplit(None, count)
            if len(parts) != count + 1:
                continue
            label, *values = parts
            label = compact(label)
            if not label or len(label) > 140:
                continue
            if all(re.fullmatch(r"[■□–—●√-]|¥[\d,]+", v) for v in values):
                values = [legend.get(v, v) for v in values]
            elif marker not in compact(page) or not all(re.fullmatch(
                    r"[0-9][0-9.,/\[\]-]*|三元锂|磷酸铁锂", v) for v in values):
                tires = re.fullmatch(r"([前后]轮胎/车轮)\s+((?:\d{3}/\d{2}\s+R\d{2}\s*)+)", line.strip())
                if not tires:
                    continue
                label, values = tires[1], re.findall(r"\d{3}/\d{2}\s+R\d{2}", tires[2])
                if len(values) != count:
                    continue
            if label == "厂商建议零售价格(人民币)":
                amounts = [price(v) for v in values]
            for target, value in zip(specs, values, strict=True):
                target.append((label, value))
    if not key.startswith("bmw") and not all(amounts):
        return []
    return [(n, amount, lines, year, effective) for n, amount, lines in zip(names, amounts, specs, strict=True)]
