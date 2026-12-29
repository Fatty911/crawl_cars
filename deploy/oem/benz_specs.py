"""Public China Mercedes-Benz desktop brochures. The publication date is not a model year."""
from collections import Counter, defaultdict
from io import BytesIO
import json
import re

from pypdf import PdfReader


MENU = "https://www.mercedes-benz.com.cn/api/global-data?fields=header"
MAX_PDF = 9_000_000
# Known public documents on the independent brochure host. These pins bind
# bytes, never prices or values. An active menu supersedes the saved links.
ARCHIVED_GUIDES = {
    "benzEL": ("20261209152939_051f57e81a", "fef381f4ed3da1408478a9e0f62fe6d26613d6eab43601f66606fc9cef72504d"),
    "benzCL": ("20260512113017_7dacbc5ed3", "3e52c965ef379dbc9373b7fe7657788ed96b3fc4ff369172182af1fa7e9005b8"),
    "benzGLB": ("20260902113000_420829e440", "a3cfe4d96742c04412dac5a7f2a59b0de2dacf9c496c54256f799857f67072be"),
    "benzMayS": ("20260928095818_db9ec97af7", "169f8c4db64e9ecdd2684294e40390813d73f95c7e7ef2316ceb9ef6827d0e5a"),
    "benzMayGLS": ("20260407174647_68f9edbc2f", "2e79d62a016ea28943735fe868f77f1d531e028cb11d65fb68b67420074226c0"),
    "benzGLS": ("20260421154401_2b38aa98aa", "fb925dca86118ae678f2c712ac36c3b1786f394c343370ca21e15bb2971d862c"),
    "benzGLEL": ("20260916212650_98f867b166", "6b7aad0b942784f622bab7c2d44e8844d260ac4ffd83fed33f05a2188eb42075"),
}
# The two C-Class body selectors share one table, including sport variants.
# Standard-wheelbase, performance and electric derivatives use other guides.
PROFILES = {
    "benzEL": ("轿车", "E级", "长轴距E级轿车", "奔驰E级", "长轴距E级车", "E"),
    "benzCL": ("轿车", "C级", "长轴距C级轿车", "奔驰C级", "长轴距C级车", "C"),
    "benzGLB": ("SUV", "GLB", "GLB SUV", "奔驰GLB", "GLBSUV", "GLB"),
    "benzMayS": ("轿车", "S级", "梅赛德斯-迈巴赫S级轿车", "迈巴赫S级", "迈巴赫S级轿车", "梅赛德斯-迈巴赫S"),
    "benzMayGLS": ("SUV", "GLS", "梅赛德斯-迈巴赫GLS SUV", "迈巴赫GLS", "迈巴赫GLSSUV", "梅赛德斯-迈巴赫GLS"),
    "benzGLS": ("SUV", "GLS", "GLS SUV", "奔驰GLS", "GLSSUV", "GLS"),
    "benzGLEL": ("SUV", "长轴距GLE", "全新梅赛德斯-奔驰长轴距GLE SUV", "奔驰GLE", "长轴距GLESUV", "GLE"),
}
_DESKTOP = re.compile(
    r"https://asset\.prod\.cms\.mercedes-benz\.com\.cn/dots-common/API(?:\+|%20)Uploads/"
    r"DOTS_VMD_Brochure_PDF_Desktop_[0-9]{14}_[0-9a-f]{10}\.pdf"
)


def trusted_url(url):
    return isinstance(url, str) and _DESKTOP.fullmatch(url) is not None


def known_guides():
    base = "https://asset.prod.cms.mercedes-benz.com.cn/dots-common/API+Uploads/DOTS_VMD_Brochure_PDF_Desktop_"
    for key, (edition, digest) in ARCHIVED_GUIDES.items():
        # The menu publishes both forms as literal URL paths.
        prefix = base.replace("+", "%20") if key in {"benzMayS", "benzMayGLS", "benzGLS", "benzGLEL"} else base
        url = prefix + edition + ".pdf"
        if not trusted_url(url) or not re.fullmatch("[0-9a-f]{64}", digest):
            raise ValueError("invalid saved brochure reference")
        yield [key, url, PROFILES[key][3]], digest


def handles(key):
    return key in PROFILES


def _items(obj, key):
    entries = obj.get(key) if isinstance(obj, dict) else None
    return [entry for entry in entries if isinstance(entry, dict)] if isinstance(entries, list) else []


def menu(raw):
    """Select exact advertised series from the Chinese navigation response."""
    if not raw or len(raw) > 3_000_000:
        return []
    payload = json.loads(raw)
    for field in ("data", "vehicleList"):
        if not isinstance(payload, dict):
            return []
        payload = payload.get(field)
    by_name = {profile[:3]: key for key, profile in PROFILES.items()}
    links = defaultdict(set)
    for body in _items(payload, "bodyStyles"):
        for family in _items(body, "classes"):
            if family.get("status") != "Published":
                continue
            for model in _items(family, "models"):
                if model.get("status") != "Published":
                    continue
                identity = tuple(str(item.get("cnName", "")).strip() for item in (body, family, model))
                key = by_name.get(identity)
                labels = model.get("brand")
                if labels != ["MB"] and not (key in {"benzMayS", "benzMayGLS"} and labels == ["MAYBACH"]):
                    continue
                pdf = model.get("brochurePdfDesktop")
                url = pdf.get("url") if isinstance(pdf, dict) else None
                if key and trusted_url(url):
                    links[key].add(url)
    # A conflicting selector or an identical guide for different series
    # cannot bind any trim, regardless of which entry arrived first.
    owners = Counter(url for urls in links.values() for url in urls)
    return [(key, url, profile[3]) for key, profile in PROFILES.items() if len(links[key]) == 1
            for url in links[key] if owners[url] == 1]


def _headers(page, model):
    # Read only the parameter block. No matching by a model mention in a footnote.
    match = re.search(r"车型参数(.{1,640}?)(?=额定功率\()", page)
    if not match:
        return []
    if model == "GLB":
        pattern = model + r"[0-9]{3}(?:4MATIC)?[\u4e00-\u9fff]{1,8}?(?:型|版)"
    elif model in ("梅赛德斯-迈巴赫S", "梅赛德斯-迈巴赫GLS"):
        pattern = model + r"[0-9]{3}(?:[\u4e00-\u9fff]{1,8}?版)?"
    elif model in ("GLE", "GLS"):
        prefix = "GLE[0-9]{3}L" if model == "GLE" else "GLS[0-9]{3}"
        pattern = prefix + r"4MATIC(?:[0-9]{2,3})?[\u4e00-\u9fff]{1,8}?[型版]"
    else:
        pattern = model + r"[0-9]{3}e?L(?:4MATIC)?[\u4e00-\u9fff]{0,12}?轿车(?:[\u4e00-\u9fff]{1,4}版)?"
    names = re.findall(pattern, match[1])
    if not 2 <= len(names) <= 12 or len(set(names)) != len(names) or "".join(names) != match[1]:
        return []
    return names


def _parameter(line, count, compact):
    tyres = re.fullmatch(r"([前后]轮胎/车轮)((?:[0-9]{3}/[0-9]{2}R[0-9]{2})+)", compact(line))
    if tyres:
        values = re.findall(r"[0-9]{3}/[0-9]{2}R[0-9]{2}", tyres[2])
        return (tyres[1], values) if len(values) == count else None
    # Keep every column, including dashes in the non-hybrid grades.
    line = re.sub(r"(?<=[0-9])\s+(?=\[)", "", line.strip())
    line = re.sub(r"\b([LV]\d{1,2}/)\s+(?=\d{3,5}\b)", r"\1", line)
    line = re.sub(r"(\b\d{2,4}/\d{3,5})\s+-\s+(?=\d{3,5}\b)", r"\1-", line)
    parts = line.rsplit(None, count)
    if len(parts) != count + 1:
        return None
    key, *values = parts
    key = compact(key)
    if (not key.endswith(")") or len(key) > 110 or not all(
            re.fullmatch(r"(?:L|V)?[0-9][0-9.,/\[\]-]*|-", v) for v in values)):
        return None
    normalized = {
        "车长/车宽/车高(毫米)": "长×宽×高(mm)",
        "轴距(毫米)": "轴距(mm)",
        "最高车速(公里/小时)": "最高车速(km/h)",
        "0-100km/h加速(秒)": "0-100km/h加速(s)",
    }
    return normalized.get(key, key), values


def _equipment(line, count, legend, compact):
    parts = re.sub(r"¥\s+(?=\d)", "¥", line.strip().replace("－", "-")).rsplit(None, count)
    if len(parts) != count + 1:
        return None
    label, *values = parts
    label = compact(label)
    if not label or len(label) > 140 or re.search(r"[¥●○√]|-$", label):
        return None
    if not all(v in legend or re.fullmatch(r"¥[0-9]+(?:,[0-9]{3})*(?:※[1-9])?", v) for v in values):
        return None
    return label, [legend.get(v, v) for v in values]


def _equipment_rows(page, count, legend, compact):
    """Two-line captions may precede a whole, detached line of equipment marks."""
    lines = page.splitlines()
    footnotes = {m[1] for line in lines if (m := re.match(r"^([1-9])(?:不|包含|含|需|可|仅|适用)", line.strip()))}
    previous = -4
    for i, line in enumerate(lines):
        if (i - previous == 3 and len(line.split()) == count and all(compact(v) in legend for v in line.split())
                and all(s.strip() and not re.search(r"[●○√¥]|^\d|标准配备|未配备", s.strip())
                        for s in lines[i-2:i])):
            line = "".join(lines[i-2:i]) + " " + line
        # A superscript can collapse into a digit after a grouped price.
        # Only separate it if the same page defines that note.
        if footnotes:
            line = re.sub(r"(¥\s*(?:[1-9]\d{0,2}(?:,\d{3})+|0\s+))([1-9])(?=\s|$)",
                          lambda m: m[1].rstrip() + "※" + m[2] if m[2] in footnotes else m[0], line)
        row = _equipment(line, count, legend, compact)
        if row:
            previous = i
            yield row


def _columns(pages, key, price, compact):
    _, _, _, _, identity, model = PROFILES[key]
    badge = "梅赛德斯-" + (identity if identity.startswith("迈巴赫") else "奔驰" + identity)
    cover = compact(pages[0]) if pages else ""
    if not (cover.startswith(badge) or (key in {"benzMayS", "benzMayGLS", "benzGLEL", "benzGLS"}
                                         and cover.startswith("具体车型配置以经销商店内实车为准") and badge in cover)):
        return [], {}
    tables = [i for i, page in enumerate(pages) if "车型参数" in compact(page)]
    if len(tables) != 1:
        return [], {}
    main = tables[0]
    names = _headers(compact(pages[main]), model)
    if not names:
        return [], {}
    count = len(names)
    amounts, columns = [], [[] for _ in names]
    geometry = set()
    for i, page in enumerate(pages):
        if i < main:
            continue
        text = compact(page)
        legend = {"●": "●", "-": "×"}
        if i != main:
            if "●标准配备" not in text or "-未配备" not in text:
                continue
            if "".join(names) not in text or len(re.findall(model + r"[0-9]{3}", text)) != count:
                continue
            if "√该车型选装配备" in text:
                legend["√"] = "○"
            if "○选装配备" in text:
                legend["○"] = "○"
        pairs = ((_parameter(line, count, compact) for line in page.splitlines()) if i == main
                 else _equipment_rows(page, count, legend, compact))
        for pair in pairs:
            if not pair:
                continue
            name, values = pair
            if name == "厂商建议零售价格(人民币)":
                if amounts or not all(re.fullmatch(r"[0-9]{1,3}(?:,[0-9]{3}){1,2}", v) for v in values):
                    return [], {}
                amounts = [price(v) for v in values]
            if name in {"长×宽×高(mm)", "轴距(mm)"}:
                if name in geometry:
                    return [], {}
                geometry.add(name)
            for target, value in zip(columns, values, strict=True):
                target.append((name, value))
    if len(geometry) != 2 or not amounts:
        return [], {}
    # The Maybach badge is part of the repeated PDF headers, not a second
    # trim or a claim about the drive system.
    names = [name.removeprefix("梅赛德斯-迈巴赫") for name in names]
    return list(zip(names, amounts, columns, strict=True)), {n: {"year": ""} for n in names}


def columns(key, raw, series, price, compact):
    if (not handles(key) or series != PROFILES[key][3] or not raw.startswith(b"%PDF")
            or len(raw) > MAX_PDF):
        return [], {}
    reader = PdfReader(BytesIO(raw))
    if reader.is_encrypted or not 1 <= len(reader.pages) <= 28:
        return [], {}
    pages = [page.extract_text() for page in reader.pages]
    if sum(map(len, pages)) > 160000:
        return [], {}
    return _columns(pages, key, price, compact)
