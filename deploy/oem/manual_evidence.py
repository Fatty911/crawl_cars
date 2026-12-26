"""IM's public owner handbook and model declarations, independent of trim facts."""
import hashlib
import json
import re

from bs4 import BeautifulSoup


IM_MANUAL_URL = "https://www.immotors.com/website/manual?type=l7m2&articleBookId=25"
_BOOK = "https://www.immotors.com/website/api/portal/portal-handbook/v3/book/"
IM_INDEX = _BOOK + "info?vechicleType=l7m2&terminalType=1&source=PORTAL"
IM_ARTICLE = _BOOK + "article?articleId={}&source=PORTAL"
_SECTIONS = (
    ("前言", "用户手册介绍", "使用须知"),
    ("规格参数", "整车参数", "整车质量参数"),
    ("信息娱乐", "语音", "语音识别"),
)

# Shanghai Municipal Commission of Economy and Informatization, page 2.
# Complete identity columns for every 智己L7 row in this edition: 序号, 名称,
# 车型 (including year), 纯电续航, 电池容量. This is a fixed directory excerpt,
# not a live fetch. The handbook supplies all measurements and voice evidence.
IM_DECLARATION_URL = ("https://app.sheitc.sh.gov.cn/res_base/sheitc_gov_cn_www/upload/cars/"
                      "327133d66dd011f088c8fa163e8825cc.pdf#page=2")
IM_DECLARATIONS = (
    (140, "智己L7", "CSA7003DBEV1(2024)", "708", "90"),
    (141, "智己L7", "CSA7003DBEV3(2024)", "570", "71.2"),
    (142, "智己L7", "CSA7003DBEV4(2024)", "625", "90"),
)


def _check(ok):
    if not ok:
        raise ValueError("unrecognized IM handbook layout or ambiguous model evidence")


def _data(raw):
    obj = json.loads(raw)
    _check(isinstance(obj, dict) and obj.get("resultCode") == "200" and isinstance(obj.get("data"), dict))
    return obj["data"]


def _section_id(tree, path):
    for name in path:
        _check(isinstance(tree, list))
        matches = [n for n in tree if isinstance(n, dict) and n.get("label") == name]
        _check(len(matches) == 1)
        node = matches[0]
        tree = node.get("children")
    article = node.get("articleId")
    _check(type(article) is int and 0 < article < 10**10)
    return article


def _text(tag):
    return re.sub(r"\s+", "", tag.get_text())


def _weights(text):
    _check(re.fullmatch(r"[1-9]\d{2,4}(?:/[1-9]\d{2,4}){0,9}", text))
    return text.split("/")


def _mass_models(scope, sheet):
    applicable = re.findall(r"本手册适用于([A-Z0-9、]+)系列乘用车。", _text(scope))
    _check(len(applicable) == 1)
    codes = applicable[0].split("、")
    _check(len(set(codes)) == len(codes) and all(re.fullmatch(r"CSA[A-Z0-9]{6,16}", c) for c in codes))
    tables = sheet.find_all("table")
    _check(len(tables) == 1)
    rows = [row.find_all(["td", "th"], recursive=False) for row in tables[0].find_all("tr")]
    _check(len(rows) >= 4 and list(map(_text, rows[0])) == ["项目", "参数"])
    _check(rows[0][0].get("rowspan") == "2" and rows[0][0].get("colspan", "1") == "1")
    _check(rows[0][1].get("rowspan", "1") == "1" and rows[0][1].get("colspan") == str(len(codes)))
    _check(all(cell.get("colspan", "1") == cell.get("rowspan", "1") == "1"
               for row in rows[1:] for cell in row))
    header = list(map(_text, rows[1]))
    _check(len(header) == len(codes) and set(header) == set(codes))
    metrics = {}
    for row in rows[2:]:
        _check(len(row) == len(header) + 1)
        label = _text(row[0]).replace("，", ",")
        if re.fullmatch(r"(?:整备|满载)(?:质量|[前后]轴负荷),千克", label):
            _check(label not in metrics)
            metrics[label] = [_weights(_text(cell)) for cell in row[1:]]

    # Preserve the order of the slash-separated alternatives in each column.
    # The associated axle loads independently validate each complete reading.
    for state in ("整备", "满载"):
        keys = [state + field + ",千克" for field in ("质量", "前轴负荷", "后轴负荷")]
        _check(all(key in metrics for key in keys))
        for total, front, rear in zip(*(metrics[key] for key in keys), strict=True):
            _check(len(total) == len(front) == len(rear))
            _check(all(int(weight) == int(a) + int(b) for weight, a, b in zip(total, front, rear, strict=True)))
    models = []
    for code, curb, gross in zip(header, metrics["整备质量,千克"], metrics["满载质量,千克"], strict=True):
        _check(len(curb) == len(gross) and all(int(a) < int(b) for a, b in zip(curb, gross, strict=True)))
        models.append({"code": code, "massPairs": [[a, b] for a, b in zip(curb, gross, strict=True)]})
    return models


def bind_im_declaration(evidence, rows=IM_DECLARATIONS):
    """Join on the series, year and full regulatory code, never table position."""
    by_code = {}
    by_spec = {}
    for number, name, model, distance, battery in rows:
        match = re.fullmatch(r"(CSA[A-Z0-9]{6,16})\((20\d\d)\)", model)
        _check(match and type(number) is int and number > 0)
        if name != evidence["series"] or match[2] != evidence["year"]:
            continue
        _check(re.fullmatch(r"[1-9]\d{1,3}", distance) and re.fullmatch(r"[1-9]\d{0,2}(?:\.\d+)?", battery))
        by_code.setdefault(match[1], []).append((number, distance, battery))
        by_spec.setdefault((distance, battery), set()).add(match[1])
    models = []
    for model in evidence["models"]:
        bound = {"code": model["code"], "massPairs": model["massPairs"]}
        matches = by_code.get(model["code"], [])
        if len(matches) == 1:
            number, distance, battery = matches[0]
            if len(by_spec[distance, battery]) == 1:
                bound.update(rangeKm=distance, batteryKWh=battery, bindingUrl=IM_DECLARATION_URL, bindingRow=number)
        models.append(bound)
    return {**evidence, "models": models}


def im_manual_evidence(fetch):
    """Fetch the fixed edition and its three named sections via the caller's bounded transport."""
    index = _data(fetch(IM_INDEX))
    title = index.get("handbookLable")
    _check(index.get("articleBookId") == 25 and title == "24款L7用户手册")
    ids = [_section_id(index.get("tree"), path) for path in _SECTIONS]
    _check(len(set(ids)) == len(ids))
    sections = []
    material = [IM_MANUAL_URL, title]
    for path, article in zip(_SECTIONS, ids, strict=True):
        payload = _data(fetch(IM_ARTICLE.format(article)))
        html = payload.get("contentHtml")
        _check(payload.get("id") == article and payload.get("label") == path[-1])
        _check(isinstance(html, str) and 0 < len(html) <= 200_000)
        sections.append(BeautifulSoup(html, "html.parser"))
        material.append([path, article, html])
    scope, sheet, voice = sections
    text = voice.get_text(" ", strip=True)
    words = re.findall(r'用户也?可以说唤醒词“([a-zA-Z\u4e00-\u9fff，, ]{2,30})”', text)
    _check(len(words) == text.count("唤醒词“") == 1 and "用户可以设置自定义唤醒词" in text)
    # Ignore per-request server times and transaction IDs in the JSON envelopes.
    raw = json.dumps(material, ensure_ascii=False, separators=(",", ":")).encode()
    return bind_im_declaration({
        "series": "智己L7", "year": "2024", "url": IM_MANUAL_URL,
        "sha256": hashlib.sha256(raw).hexdigest(), "models": _mass_models(scope, sheet),
        "wakeWord": words[0], "customizable": True,
    })
