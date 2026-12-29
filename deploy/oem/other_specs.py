"""Chinese configuration tables in fixed-origin model selectors and SAIC Audi brochures."""
from collections import defaultdict
from io import BytesIO
import re
from urllib.parse import urlsplit

from bs4 import BeautifulSoup


# Check the selected model independently of the server's route.
HAVAL = {
    "haval": ("h9", "哈弗H9", "二代哈弗H9"),
    "havalmlplusphev": ("mlplusphev", "长城猛龙PLUS", "长城猛龙PLUS"),
    "havalmenglong": ("menglong", "哈弗猛龙新能源", "哈弗猛龙2026款"),
    "havaldg": ("dg", "长城大狗", "长城大狗"),
    "havalh5": ("h5", "哈弗H5", "新哈弗H5"),
    "havalnewh6": ("newh6", "哈弗H6", "新一代哈弗H6"),
    "havalh6l": ("h6l", "哈弗H6L", "长城H6L燃油版"),
    "havaldgpch": ("dgpch", "哈弗大狗 PLUS 新能源", "长城大狗PLUS插混版"),
    "havaldgp": ("dgp", "长城大狗PLUS", "长城大狗PLUS"),
}
DFPV = {
    "dfpvL8Y": ("东风风神L8Y", "东风风神L8Y"),
    "dfpvL7": ("东风风神L7", "东风风神L7"),
    "dfpvL8": ("东风风神L8", "东风风神L8"),
    "dfpvPlus": ("东风风神L8 PLUS", "东风风神L8 PLUS"),
    "dfpvSky": ("SKY EV01", "SKY EV01"),
    "dfpvYX": ("奕炫", "奕炫"),
    "dfpvHH": ("皓瀚", "皓瀚"),
}
DFPV_URL = "https://www.dfpv.com.cn/configTable.html?model_id=40"
HAVAL_SITEMAP = "https://www.haval.com.cn/sitemap.xml"
_HAVAL_URL = re.compile(r"https://www\.haval\.com\.cn/configure/([a-z0-9_-]{1,24})/")


def haval_slug(key):
    if key in HAVAL:
        return HAVAL[key][0]
    m = re.fullmatch(r"haval([a-z0-9_-]{1,24})", key)
    return m[1] if m else ""


def haval_sitemap(raw):
    """Discover official Haval /configure/<slug>/ pages from the public sitemap."""
    if not isinstance(raw, bytes) or len(raw) > 2_000_000:
        return []
    seen, result = set(), []
    for slug in sorted(set(_HAVAL_URL.findall(raw.decode("utf8", errors="replace")))):
        key = "haval" + slug
        if key in seen or any(v[0] == slug for v in HAVAL.values()):
            continue
        seen.add(key)
        result.append([key, "https://www.haval.com.cn/configure/" + slug + "/", ""])
    return result


def haval_series_name(caption):
    name = re.sub(r"^(?:新一代|二代|全新|新)", "", caption)
    name = re.sub(r"(?:20\d\d款|燃油版|插混版)$", "", name).strip()
    return name if len(name) >= 2 else caption


def dynamic(key):
    return key == "havalMap" or bool(haval_slug(key)) or key in DFPV


def handles(key):
    return dynamic(key) or key == "saicA5"


def render(browser, key, url, hold):
    slug = haval_slug(key)
    if slug and url == "https://www.haval.com.cn/configure/" + slug + "/":
        hosts = {"www.haval.com.cn", "www.gwm.com.cn", "res.gwm.com.cn", "api.gwm.com.cn"}
        root, ready = ".all", ".all .cell-box-first"
    elif key in DFPV and url == DFPV_URL:
        hosts = {"www.dfpv.com.cn"}
        root, ready = ".hidden-xs .config_box", ".hidden-xs .car_config_table_body .head-attr-content"
    else:
        raise ValueError("unrecognized configuration page")
    page = browser.new_page(locale="zh-CN", viewport={"width": 1600, "height": 1000}, service_workers="block")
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
        response = page.goto(url, timeout=8000, wait_until="domcontentloaded")
        if not response or response.status != 200 or page.url != url:
            raise ValueError("configuration redirect")
        page.locator(ready).nth(5).wait_for(state="attached", timeout=5000)
        if key in DFPV:
            page.locator(".hidden-xs .car_name").filter(has_text="东风风神L8Y").first.wait_for(timeout=3400)
        if key in DFPV and key != "dfpvL8Y":
            name = DFPV[key][1]
            current = page.locator(".hidden-xs .car_name:visible").first
            before = page.locator(".hidden-xs .car_model_config > .head-attr-content").first.inner_text(timeout=1500)
            current.click(timeout=2000)
            option = page.locator(".provice_box_inner:visible").filter(has_text=re.compile(
                r"^\s*" + re.escape(name) + r"\s*$"))
            option.click(timeout=2000)
            page.wait_for_function("""old => {
                const table = document.querySelector('.hidden-xs .car_config_table_body');
                const heads = document.querySelector('.hidden-xs .car_model_config > .head-attr-content');
                return table && heads && heads.innerText !== old && table.innerText.includes('轴距')
                       && table.querySelectorAll('.head-attr-content').length > 5
            }""", arg=before, timeout=4000)
            if current.inner_text(timeout=1000).strip() != name:
                raise ValueError("model selector changed")
        if key in DFPV:
            page.wait_for_function("""() => {
                const box = document.querySelector('.hidden-xs .car_config_table_body');
                return box && /轴距[^0-9]{0,25}[0-9]{4}/.test(box.innerText)
            }""", timeout=3600)
        if page.url != url:
            raise ValueError("configuration redirect")
        return ("<title>" + page.title() + "</title>" + page.locator(root).first.evaluate(
            "el=>el.outerHTML", timeout=1800)).encode()
    finally:
        page.context.close()
        if refused:
            raise ValueError("http_" + str(refused[0]))


def _text(cell):
    return cell.get_text(" ", strip=True) if cell else ""


def _matrix(names, amounts, rows, price, compact, *, year="", unit=""):
    if (not names or len(names) != len(amounts) or len(names) > 40
            or not all(names) or len({compact(n) for n in names}) != len(names)):
        return [], {}
    cells = [[] for _ in names]
    for label, values in rows:
        if len(values) != len(names):
            return [], {}
        for target, value in zip(cells, values):
            target.append((label, value))
    if not all(len(row) > 5 for row in cells):
        return [], {}
    records = [(name, price(compact(amount) + unit), entries)
               for name, amount, entries in zip(names, amounts, cells)]
    metadata = {}
    for name, _, entries in records:
        def reading(pattern):
            values = {compact(v) for key, v in entries if re.fullmatch(pattern, compact(key), re.I)}
            return values.pop() if len(values) == 1 else ""

        drive = reading("四驱形式")
        distance = reading(r"CLTC(?:工况)?纯电续航(?:里程)?\(km\)")
        metadata[name] = dict(year=year, fuel=reading("能源类型"), engineL=reading(r"发动机排量\(L\)"),
                              drive=drive if "四驱" in drive else reading("驱动形式|驱动方式"),
                              battery=reading("电池类型"), distance=distance if distance.isdecimal() else "")
    return records, metadata


def _haval_table(page, price, compact, *, expected_caption="", expected_series="", series=""):
    left = compact(_text(page.select_one(".all .title-box .left-box")))
    title = compact(_text(page.title))
    if expected_caption:
        if expected_series != series or left != expected_caption + "车型配置" or not title.startswith(expected_caption):
            return "", [], {}
        inferred = expected_series
    else:
        if not left.endswith("车型配置"):
            return "", [], {}
        caption = left.removesuffix("车型配置")
        if len(caption) < 2 or not title.startswith(caption):
            return "", [], {}
        inferred = series or haval_series_name(caption)
    matrix = []
    for row in page.select(".all .table-box .cell"):
        cells = row.select(":scope > .cell-box")
        if len(cells) == 1:
            continue
        if len(cells) < 2 or "cell-box-first" not in cells[0].get("class", []):
            return "", [], {}
        matrix.append((_text(cells[0]), [_text(c) for c in cells[1:]]))
    if (len(matrix) < 3 or compact(matrix[0][0]) != "配置名称" or compact(matrix[1][0]) != "建议零售价(万元)"):
        return "", [], {}
    year = re.search(r"(20\d\d)款", title)
    records, metadata = _matrix(matrix[0][1], matrix[1][1], matrix[2:], price, compact, unit="万",
                                year=year[1] if year else "")
    return inferred, records, metadata


def _haval(key, page, series, price, compact):
    _, expected, caption = HAVAL[key]
    _, records, metadata = _haval_table(page, price, compact, expected_caption=caption, expected_series=expected, series=series)
    return records, metadata


def discover_haval(key, raw, price, compact):
    """Parse a sitemap-discovered Haval /configure/<slug>/ page and infer its series."""
    if not haval_slug(key) or len(raw) > 3000000:
        return "", [], {}
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    if key in HAVAL:
        _, expected, caption = HAVAL[key]
        return _haval_table(page, price, compact, expected_caption=caption, expected_series=expected, series=expected)
    return _haval_table(page, price, compact)


def _dfpv(key, page, series, price, compact):
    expected, caption = DFPV[key]
    root = page.select_one(".hidden-xs .config_box") or page.select_one(".config_box")
    if not root or series != expected or compact(_text(root.select_one(".middle_select .car_name"))) != compact(caption):
        return [], {}
    matrix = []
    for line in root.select(".car_model_config > .head-attr-content"):
        heading = line.find_previous_sibling("div")
        label = _text(heading)
        if not label:
            return [], {}
        elements = line.find_all("div", recursive=False)
        count = len(matrix[0][1]) if matrix else len(elements)
        values = []
        for element in elements:
            width = re.fullmatch(r"width:\s*(\d{1,3}(?:\.\d+)?)%;?", element.get("style", "").strip())
            if not width:
                return [], {}
            size = float(width[1]) * count / 100
            if abs(round(size) - size) > 0.001 or not 1 <= round(size) <= count:
                return [], {}
            values.extend([_text(element)] * round(size))
        if len(values) != count:
            return [], {}
        if "car_head_name_tow" in heading.get("class", []):
            group = line.find_parent(class_="head-attr-content_one")
            parent = group.find_previous_sibling(class_="car_head_name_four") if group else None
            if parent:
                label = _text(parent) + " · " + label
        matrix.append((label, values))
    if len(matrix) < 3 or compact(matrix[0][0]) != "车型名称" or compact(matrix[1][0]) != "官方指导价":
        return [], {}
    return _matrix(matrix[0][1], matrix[1][1], matrix[2:], price, compact)


def _pdf_rows(page):
    """Read horizontal rules and text baselines in the 1920 by 1080 landscape guide."""
    if tuple(map(float, page.mediabox)) != (0, 0, 1920, 1080) or page.rotation:
        raise ValueError("unknown model guide layout")
    text, lines = [], defaultdict(list)

    def segment(op, args, matrix, _):
        if (op == b"l" and args[1] == 0 and tuple(matrix[:4]) == (1, 0, 0, 1)
                and matrix[4] > 535):
            start = matrix[4]
            lines[round(matrix[5])].append(tuple(sorted((round(start), round(start + args[0])))))

    def capture(value, matrix, tm, _font, _size):
        if value.strip():
            x, y = tm[4:6]
            text.append((round(matrix[0]*x + matrix[2]*y + matrix[4], 1),
                         round(matrix[1]*x + matrix[3]*y + matrix[5], 1), value.strip()))

    page.extract_text(visitor_operand_before=segment, visitor_text=capture)
    rows = []
    for x, y, value in sorted(text, key=lambda t: -t[1]):
        if not rows or rows[-1][0] - y > 4:
            rows.append((y, []))
        rows[-1][1].append((x, value))
    return [(y, sorted(cells, key=lambda t: t[0])) for y, cells in rows], lines


def _span_values(points, segments, bounds):
    """A merged value covers only columns delimited by the printed rule."""
    result = []
    assigned = 0
    for left, right in sorted(segments):
        indices = [i for i, (x, z) in enumerate(bounds) if left <= x and z <= right]
        if (not indices or indices[0] != len(result) or left != bounds[indices[0]][0]
                or right != bounds[indices[-1]][1]):
            return []
        values = [v for x, v in points if left <= x <= right]
        if not values:
            return []
        assigned += len(values)
        result.extend(["".join(values)] * len(indices))
    return result if assigned == len(points) and len(result) == len(bounds) else []


def _audi(raw, series, price, compact):
    from pypdf import PdfReader
    if not raw.startswith(b"%PDF") or len(raw) > 9000000 or series != "奥迪A5L Sportback":
        return [], {}
    pdf = PdfReader(BytesIO(raw))
    if pdf.is_encrypted or not 7 <= len(pdf.pages) <= 18:
        return [], {}
    cover = compact(pdf.pages[0].extract_text())
    if "上汽奥迪A5LSportback2026焕新款装备表" not in cover:
        return [], {}
    rows, prices, names = [], [], []
    for i in range(2, 7):
        headings, segments = _pdf_rows(pdf.pages[i])
        bounds = sorted(segments.get(948, []))
        if len(bounds) != 6 or any(not 210 <= z-x <= 220 for x, z in bounds):
            return [], {}
        titles, labels = [], []
        package = None
        for y, line in headings:
            points = [(x, v) for x, v in line if x > 535]
            label = "".join(s for x, s in line if x <= 535)
            if abs(y-975) < 2:
                titles = _span_values(points, bounds, bounds)
            elif abs(y-962) < 2:
                labels = _span_values(points, bounds, bounds)
            elif label.startswith("市场指导价格") and i == 2:
                amounts = "".join(s for _, s in points).replace(" ", "")
                if not re.fullmatch(r"(?:¥\d{3},\d{3}){6}", amounts) or prices:
                    return [], {}
                prices = amounts.split("¥")[1:]
            elif label == "选装包" and not points:
                package = ""
            elif package is not None:
                # The final package's markers are vertically centred across
                # multiple sub-items and do not offer each item separately.
                if label.endswith("套装") and not points:
                    package = label
                elif package and len(points) == 1:
                    marks = points[0][1].split()
                    if len(marks) == len(bounds) and set(marks) <= {"●", "○", "—"}:
                        rows.append(("选装包 · " + package, marks))
                        package = ""
            elif 47 < y < 900 and label and points and not label.startswith("限时"):
                end = max((k for k in segments if k < y), default=0)
                values = _span_values(points, segments.get(end, []), bounds) if y-end < 22 else []
                if values:
                    rows.append((label.replace("[", "(").replace("]", ")"), values))
        if (len(titles) != 6 or any(compact(t) != "A5LSportback2026焕新款" for t in titles)
                or len(labels) != 6 or not all(v.startswith("TFSI") and v.endswith("型") for v in labels)):
            return [], {}
        versions = ["焕新款 " + label for label in labels]
        if names and names != versions:
            return [], {}
        names = versions
    data, metadata = _matrix(names, prices, rows, price, compact, year="2026")
    for name, _, entries in data:
        diameter = [s for k, s in entries if k == "最小转弯直径(m)"]
        if len(diameter) == 1 and re.fullmatch(r"1\d\.\d{1,2}", diameter[0]):
            metadata[name]["diameter"] = diameter[0]
    return data, metadata


def columns(key, raw, series, price, compact):
    if key == "saicA5":
        return _audi(raw, series, price, compact)
    if not dynamic(key) or key == "havalMap" or len(raw) > 3000000:
        return [], {}
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    if key in HAVAL:
        return _haval(key, page, series, price, compact)
    if haval_slug(key):
        _, records, metadata = _haval_table(page, price, compact, series=series)
        return records, metadata
    return _dfpv(key, page, series, price, compact)
