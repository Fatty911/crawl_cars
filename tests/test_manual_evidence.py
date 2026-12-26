"""Synthetic IM handbook responses. No live endpoints or archived vehicle data."""
import json

import pytest

from deploy.oem import manual_evidence as manual


def _fixture():
    # Deliberately different order in the scope paragraph and header. The
    # declaration index must not infer identity from position in either list.
    table = ('<table><tr><th rowspan="2">项目</th><th colspan="2">参数</th></tr>'
             '<tr><th>CSA123456B</th><th>CSA123456A</th></tr>')
    for label, first, second in [
        ("整备质量", "1800/1820", "1990"),
        ("整备前轴负荷", "800/810", "900"),
        ("整备后轴负荷", "1000/1010", "1090"),
        ("满载质量", "2200/2220", "2390"),
        ("满载前轴负荷", "900/910", "1000"),
        ("满载后轴负荷", "1300/1310", "1390"),
    ]:
        table += f"<tr><td>{label}，千克</td><td>{first}</td><td>{second}</td></tr>"
    sections = [
        ("前言", "用户手册介绍", "使用须知", "<p>本手册适用于<span>CSA123456A、CSA123456B</span>系列乘用车。</p>"),
        ("规格参数", "整车参数", "整车质量参数", table + "</table>"),
        ("信息娱乐", "语音", "语音识别", "<p>用户也可以说唤醒词“Hello，测试”。</p><p>用户可以设置自定义唤醒词。</p>"),
    ]
    tree = [{"label": "其他", "children": [{"label": "使用须知", "articleId": 42}]}]
    data = {manual.IM_INDEX: {"articleBookId": 25, "handbookLable": "24款L7用户手册", "tree": tree}}
    for number, (group, sub, label, html) in enumerate(sections, 101):
        leaf = {"label": label, "articleId": number}
        tree.append({"label": group, "children": [{"label": sub, "children": [leaf]}]})
        data[manual.IM_ARTICLE.format(number)] = {"id": number, "label": label, "contentHtml": html}
    return data


def _collect(data, clock=0):
    def fetch(url):
        return json.dumps({"resultCode": "200", "data": data[url], "serverTime": clock}).encode()
    return manual.im_manual_evidence(fetch)


def test_manual_binds_only_matching_codes_and_keeps_paired_alternatives():
    source = _fixture()
    result = _collect(source)
    assert result == _collect(source, 99)
    assert result["year"] == "2024" and result["series"] == "智己L7"
    assert result["wakeWord"] == "Hello，测试" and result["customizable"] is True
    assert result["models"] == [
        {"code": "CSA123456B", "massPairs": [["1800", "2200"], ["1820", "2220"]]},
        {"code": "CSA123456A", "massPairs": [["1990", "2390"]]},
    ]
    declaration = (9, "智己L7", "CSA123456B(2024)", "650", "88.2")
    bound = manual.bind_im_declaration(result, [
        (7, "智己L7", "CSA123456A(2023)", "650", "88.2"),
        (8, "智己L6", "CSA123456A(2024)", "650", "88.2"),
        declaration,
    ])
    first, second = bound["models"]
    assert first == {**result["models"][0], "rangeKm": "650", "batteryKWh": "88.2",
                     "bindingRow": 9, "bindingUrl": manual.IM_DECLARATION_URL}
    assert second == result["models"][1]
    for other in [(10, "智己L7", "CSA123456A(2024)", "650", "88.2"),
                  (10, "智己L7", "CSA123456B(2024)", "640", "88.2")]:
        assert manual.bind_im_declaration(bound, [declaration, other]) == result
    voice = source[manual.IM_ARTICLE.format(103)]
    voice["contentHtml"] = voice["contentHtml"].replace("测试", "样例")
    assert _collect(source)["sha256"] != result["sha256"]


@pytest.mark.parametrize(("section", "old", "new"), [
    (101, "CSA123456A", "CSA123456C"),
    (102, "CSA123456A", "CSA123456B"),
    (102, "1800/1820", "1820/1800"),
    (102, "2200/2220", "2200"),
    (102, "2390", "2390（选装）"),
    (102, "整备质量，千克", "整备质量，吨"),
    (102, "<td>2390", '<td colspan="2">2390'),
    (102, 'rowspan="2"', 'rowspan="2" colspan="2"'),
    (102, "满载质量", "整备质量"),
    (103, "说唤醒词", "可用别称"),
    (103, "用户也可以说", "用户不可以说"),
    (103, "测试”", "测试”，也可说唤醒词“另一项”"),
])
def test_manual_rejects_scope_or_assignment_ambiguity(section, old, new):
    data = _fixture()
    article = data[manual.IM_ARTICLE.format(section)]
    article["contentHtml"] = article["contentHtml"].replace(old, new)
    with pytest.raises(ValueError):
        _collect(data)


def test_manual_checks_index_section_identity_and_stops_at_first_refusal():
    for key, value in [("articleBookId", 26), ("handbookLable", "23款L7用户手册")]:
        data = _fixture()
        data[manual.IM_INDEX][key] = value
        with pytest.raises(ValueError):
            _collect(data)
    data = _fixture()
    data[manual.IM_ARTICLE.format(102)]["id"] = 103
    with pytest.raises(ValueError):
        _collect(data)
    tree = data[manual.IM_INDEX]["tree"]
    tree.append(tree[1])
    with pytest.raises(ValueError):
        _collect(data)

    data = _fixture()
    calls = []

    def deny(url):
        calls.append(url)
        if len(calls) > 1:
            raise ValueError("http_403")
        return json.dumps({"resultCode": "200", "data": data[url]}).encode()

    with pytest.raises(ValueError, match="http_403"):
        manual.im_manual_evidence(deny)
    assert calls == [manual.IM_INDEX, manual.IM_ARTICLE.format(101)]
