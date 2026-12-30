"""Manufacturer configuration parsing and bounded fallback, without network IO."""
import copy
import hashlib
import json
from pathlib import Path

import pytest

from deploy.oem import trim_tables as tables
from deploy.oem import radius_tables as radii
from deploy.oem import brand_tables, field_book, leapmotor


def test_whole_tables_keep_sparse_duplicate_labels_and_expire_with_the_trim():
    first = tables.catalogue_fields([("轴距(mm)", "2750"), ("灯光", "●"), ("灯光", "○"),
                                     ("坏链接", "https://example.invalid"), ("空格", " ")])
    second = tables.catalogue_fields([("轴距(mm)", "2750"), ("独有", "仅 B")])
    assert first == {"轴距(mm)": "2750"}
    doc = dict(id="test", sha256="a" * 64, trims=[dict(name="A", price="9", values=first),
                                                    dict(name="B", price="10", values=second)])
    feed = field_book.attach({"documents": [doc]}, {})
    prior = json.loads(json.dumps(feed))
    lines = field_book.unpack(prior)["test"][2]
    assert lines == [["轴距(mm)", "2750"], ["灯光", ["●", ""]], ["灯光", ["○", ""]], ["独有", ["", "仅 B"]]]
    assert field_book.attach({"documents": prior["documents"]}, prior)["fieldBook"] == feed["fieldBook"]
    prior["documents"][0]["trims"].reverse()
    assert "fieldBook" not in field_book.attach({"documents": prior["documents"]}, prior)
    prior["fieldBook"]["sha256"] = "0" * 64
    assert field_book.unpack(prior) == {}


def test_brand_queue_uses_sealed_counts_and_records_unavailable_sites(tmp_path):
    assert brand_tables.registry()
    items = [dict(brand="甲", single=40, sources=[["one", "https://example.org/a", "示例"]]),
             dict(brand="乙", single=1, sources=[["two", "https://example.org/b", "示例"]])]
    data = tmp_path / "data"
    data.mkdir()
    body = json.dumps({"brandPriority": [["乙", 19]]}).encode()
    (data / "field-coverage.json").write_bytes(body)
    asset = dict(path="data/field-coverage.json", size=len(body), sha256=hashlib.sha256(body).hexdigest())
    (data / "manifest.json").write_text(json.dumps({"files": {"additionalDataAssets": [asset]}}))
    ranked = brand_tables.ranked_sources(items, brand_tables.priority_counts(tmp_path))
    assert [v["brand"] for v in ranked] == ["乙", "甲"]
    (data / "field-coverage.json").write_bytes(body + b" ")
    with pytest.raises(ValueError):
        brand_tables.priority_counts(tmp_path)
    requested = []
    def fetch(url):
        requested.append(url)
        raise ValueError("http_403")
    docs, states, holds = brand_tables.scan(ranked, {}, fetch, tables.catalogue_fields, tables.price,
                                            tables.compact, float("inf"), 123, workers=1)
    assert requested == ["https://example.org/b"] and holds == ["example.org"]
    assert not docs and states == {"乙": {"two": "http_403"}, "甲": {"one": "access_on_hold"}}


def test_html_brand_columns_reject_drift_and_do_not_copy_a_sibling_option():
    body = """<table><tr><th>车型</th><td>A</td><td>B</td></tr>
    <tr><td>长×宽×高(mm)</td><td colspan="2">4400×1840×1550</td></tr>
    <tr><td>轴距(mm)</td><td colspan="2">2750</td></tr>
    <tr><td>整备质量(kg)</td><td>1680</td><td>1740</td></tr>
    <tr><td>最小转弯直径(m)</td><td>11.2</td><td>11.4</td></tr>
    <tr><td>热泵</td><td>○</td><td>●</td></tr>
    <tr><td>错列</td><td>●</td></tr></table>"""
    def parse(page):
        return brand_tables.parse("ghac", "https://example.org/spec", "测试", "示例", page.encode(),
                                  tables.catalogue_fields, tables.price, tables.compact)
    a, b = parse(body)["trims"]
    assert a["diameter"] == "11.2" and radii.RADIUS not in a["values"]
    assert ("热泵", "●") in b["values"].cells and ("热泵", "○") in a["values"].cells
    assert "错列" not in dict(a["values"].cells)
    assert parse(body.replace("<td>B</td>", "<td>A</td>")) is None
    paths = []
    def fetch(url):
        paths.append(url)
        return ("<title>示例</title>" + body.replace("<table>", "<table><tr><td>官方指导价</td>"
                "<td>20万</td><td>21万</td></tr>")).encode()
    menu = ('<a href="https://other.org/spec">配置参数</a><a href="/login">车型配置</a>'
            '<a href="/show?user=1">参数配置</a><a href="/spec/example">配置参数</a>').encode()
    docs, status = brand_tables.discover("menu", "https://example.org/", menu,
        dict(brand="测试", models=["示例"]), fetch, tables.catalogue_fields, tables.price, tables.compact,
        float("inf"), 123)
    assert paths == ["https://example.org/spec/example"]
    assert status == "table" and docs[0]["trims"][0]["price"] == "20"


def test_a_slow_car_selector_yields_the_browser_to_the_next_brand():
    attempted = []
    def render(key, url):
        attempted.append(key)
        if key.startswith("vw"):
            raise TimeoutError()
        return b""
    def fetch(_):
        raise ValueError("http_404")
    brands = [dict(brand="A", adapter="", sources=[[key, brand_tables.SVW, "Demo"]
                                                   for key in ("vwPassat", "vwTharu")]),
              dict(brand="B", adapter="", sources=[["aion", "https://www.aion.com.cn/", "Demo"]])]
    first = tables.refresh({}, fetch=fetch, brands=brands, brand_render=render)
    assert attempted == ["vwPassat", "aion"] and first["brandChecks"]["A"]["vwTharu"] == "budget"
    attempted.clear()
    tables.refresh(first, fetch=fetch, brands=brands, brand_render=render)
    assert attempted == ["vwTharu", "aion"]


def test_vw_retains_only_highlights_and_does_not_use_the_nested_offer():
    data = """<div class="landscape-popup">示例 Pro 2027款</div>
    <div class="modelline-item"><div class="modelline-modelname">示例 Pro 舒适版</div>
    <div class="modelline-modelprice">¥172,000<div>限时一口价 ¥139,900</div></div>
    <div class="modelline-light">● 暖风</div></div>"""
    doc = brand_tables.parse("vwPassat", brand_tables.SVW, "大众", "示例", data.encode(),
                             tables.catalogue_fields, tables.price, tables.compact)
    trim = doc["trims"][0]
    assert trim["highlights"] and trim["year"] == "2027" and trim["price"] == "17.2"
    assert not trim["values"] and trim["values"].cells == [("官网配置亮点", "暖风")]


def test_ford_catalogue_ignores_other_domains_and_binds_the_exact_heading():
    path = "/cross-model-compare-detail?keys=test%2BModel_2026"
    menu = ('<title>示例</title><a href="https://example.org' + path + '">跳过</a><a href="' + path + '">配置</a>')
    def fetch(url):
        assert url == "https://www.ford.com.cn" + path
        table = [{"vehicleName": 1, "features": 2, "key": 3, "nameplateKey": 4, "startingPrice": 5,
                  "nameplateTitle": 6, "derivativeStatus": 7}, "舒适版", [8], "test", "Model_2026",
                 "150,000", "福特示例", "Active", {"desc": 9, "value": 10, "categoryName": 11},
                 "电动天窗", "O", "内饰"]
        return ('<div class="vehicle-name">舒适版</div><div class="starting-price">官方指导价150,000元</div>'
                '<script id="__NUXT_DATA__" type="application/json">' + json.dumps(table) + '</script>').encode()
    columns = brand_tables.brand_specs.ford_columns(menu.encode(), "https://www.ford.com.cn/car/example",
                                                   "示例", fetch, tables.price, float("inf"))
    assert len(columns) == 1
    assert columns[0][:4] == ("舒适版", "15", [("电动天窗", "○")], "2026")


def test_leapmotor_selector_uses_powertrain_specific_distance_and_legend():
    def row(*values, spec=False):
        chunks = []
        for i, v in enumerate((*values, "")):
            extra = " row-item-sticky" if not i and spec else ""
            chunks.append(f'<span class="row-item{extra}">{v}</span>')
        return '<div class="row-wrap">' + "".join(chunks) + '</div>'
    legend = "".join(f'<div class="dec"><span class="{marker}"></span>{label}</div>'
                     for marker, (label, symbol) in leapmotor.ICONS.items())
    raw = ('<div class="parameter-pk-nav-web"><div class="title">零跑T88增程参数配置</div></div>'
           '<div class="container-top-left">全国指导价</div>' + legend +
           '<div class="container-top-right">' + row("T88增程 280标准版") + row("15.99万起") +
           '</div><div class="container-bottom-right-fix">' +
           row("长x宽x高(mm)", "4600x1890x1550", spec=True) + row("轴距(mm)", "2900", spec=True) +
           row("CLTC综合工况纯电续航里程(km)", "280", spec=True) +
           row("CLTC综合工况续航里程(km)", "1200", spec=True) +
           row("舒适套装") + row("方向盘加热", '<span class="empty-point-icon"></span>', spec=True) + '</div>')
    def parse(html):
        return leapmotor.parse("零跑T88增程", html.encode(), tables.catalogue_fields, tables.price, tables.compact)
    trim = parse(raw)["trims"][0]
    assert trim["values"]["CLTC纯电续航(km)"] == "280" and trim["price"] == "15.99"
    assert ("舒适套装 · 方向盘加热", "○") in trim["values"].cells
    with pytest.raises(ValueError):
        parse(raw.replace("T88增程 280", "T88 280"))
    with pytest.raises(ValueError):
        parse(raw.replace("标配", "含义未知"))


def test_lexus_radius_is_bound_to_model_and_wheel_measurement():
    values = {"车身全长(毫米)": "4,660", "车身全宽(毫米)": "1,865", "轴距(毫米)": "2,690",
              "最小转弯半径（车轮）（米）": "5.8", "最小转弯半径(车身)(米)": "6.2", "驱动系统": "前轮驱动"}
    car = {"carInfo": {"price": "￥359,800", "name": "NX 350h<br />JOY"},
           "carModelSpec": {"items": [{"child": [{"key": k, "value": v} for k, v in values.items()]}]}}
    props = {"modelKeyName": "nx", "data": {"retCode": 0, "data": [car]}}
    def read():
        page = {'props': {'pageProps': props}}
        body = ('<script id="__NEXT_DATA__">' + json.dumps(page) + '</script>').encode()
        return radii.lexus_sheet("nx", body, tables.catalogue_fields, tables.price, tables.plain)
    doc = read()
    assert doc["trims"][0]["values"][radii.RADIUS] == "5.8"
    assert doc["trims"][0]["price"] == "35.98"
    assert doc["trims"][0]["drive"] == "前轮驱动"
    props["modelKeyName"] = "rx"
    with pytest.raises(ValueError):
        read()
    props["modelKeyName"] = "nx"
    car["carModelSpec"]["items"][0]["child"].append({"key": "最小转弯半径(车轮)(米)", "value": "5.9"})
    with pytest.raises(ValueError):
        read()


def test_toyota_aligns_only_complete_powertrain_panels():
    def row(label, *numbers):
        cells = "".join(f'<li class="spec-val-cell">{v}</li>' for v in numbers)
        return f'<div class="spec-row-item"><span class="spec-label">{label}</span><ul class="spec-val-list">{cells}</ul></div>'
    html = ('<h1 class="selected-model-name">凯美瑞</h1><div class="tab-btn active"><span class="tab-label">汽油</span></div>'
            '<ul class="version-card-list">' +
            "".join(f'<li class="version-card-item"><h3 class="ver-name">{name}</h3><span class="price-val">¥{price}万起</span></li>'
                    for name, price in [("精英版", "17.18"), ("豪华版", "18.18")]) + "</ul>" +
            row("长×宽×高（mm）", "4915×1840×1450", "4915×1840×1450") + row("轴距(mm)", "2825", "2825"))
    def read(content, tab="汽油"):
        return radii.gac_sheet("凯美瑞", tab, content.encode(), tables.catalogue_fields, tables.price, tables.plain)
    full = html + row("最小转弯半径(m)", "5.7", "5.8")
    assert [v["values"][radii.RADIUS] for v in read(full)["trims"]] == ["5.7", "5.8"]
    for bad in (html + row("最小转弯半径(m)", "5.7"), full.replace("半径", "直径"),
                full.replace("5.7", "约5.7"), full.replace("凯美瑞", "汉兰达")):
        with pytest.raises(ValueError):
            read(bad)
    with pytest.raises(ValueError):
        read(full, "双擎")
    captured = [("凯美瑞", "汽油", 0, full.encode())]
    data = tables.refresh(fetch=lambda url: b"{}", gac_render=lambda _: (captured, "TimeoutError"))
    assert data["pending"]["gac:menu"] == "TimeoutError"
    assert next(d for d in data["documents"] if d["id"] == "gac:camry-0")["trims"] == read(full)["trims"]


def test_byd_menu_includes_tail_models_and_keeps_measured_radius_qualified():
    entries = [{"id": i, "name": f"系列{i}", "salesNetworkId": "3"} for i in range(1, 42)]
    assert len(tables.byd_menu(json.dumps({"code": 0, "data": entries}).encode())) == 41
    raw = {"code": 0, "data": {"configs": [{"value": [
        {"name": "车型信息", "value": ["旗舰型"]}, {"name": "上市指导价（元）", "value": ["149800"]},
        {"name": "长×宽×高(mm)", "value": ["4800×1860×1500"]}, {"name": "轴距(mm)", "value": ["2800"]},
        {"name": "最小转弯半径实测（m）", "value": ["5.25"]}]}]}}
    trim = tables.byd_table("101", "示例EV", json.dumps(raw).encode())["trims"][0]
    assert trim["measuredRadius"] == "5.25" and radii.RADIUS not in trim["values"]
    assert tables.xpeng_menu(b'{"text":"GX","link":"/gx.html","cover":""}') == ["gx"]


def test_declared_counts_and_text_are_typed_without_combining_scopes():
    for label, text, field, value in [
        ("车内摄像头总数（颗）", "2颗", "车内摄像头数量", "2"),
        ("毫米波雷达数量", "●3个毫米波雷达", "毫米波雷达数量", "3"),
        ("扬声器数量", "12只", "扬声器数量", "12"),
        ("激光雷达数量", "0个", "激光雷达数量", "0"),
        ("电机类型", "永磁同步电机", "电机类型", "永磁同步"),
        ("动力电池类型", "磷酸铁锂", "电池类型", "磷酸铁锂电池"),
        ("车机芯片", "高通骁龙 8295P", "车载智能芯片", "高通骁龙8295P"),
        ("电动机总功率 (kW)", "138.5", "电动机总功率(kW)", "138.5"),
        ("最大扭矩(N*m/rpm)", "143.9/4500", "最大扭矩(N·m)", "143.9"),
    ]:
        assert tables.extract(label, text) == {field: value}
    for label, text in [("车内摄像头", "●"), ("车外摄像头", "○5个"),
                        ("摄像头", "前视1个+环视4个"), ("摄像头", "800万像素"),
                        ("激光雷达", "192线"), ("电机类型", "○永磁同步"),
                        ("车机芯片", "8295/8295P"), ("扬声器", "8/12"),
                        ("电动机总功率(kW)", "150+120"), ("发动机最大功率(Ps/rpm)", "200")]:
        assert not tables.extract(label, text)
    assert "车内摄像头数量" not in tables.catalogue_fields([("车内摄像头", "2"), ("车内摄像头", "3")])


def test_mazda_decodes_only_static_tables_and_binds_versions_to_their_column():
    sheet = ('let m={纯电:{carVersions:[{name:"纯电600 Pro",price:"¥145,900起"},'
             '{name:"纯电600 Max",price:"160,900起"}],sections:[{items:['
             '{label:"长×宽×高（mm）",values:["4850x1935x1620","4850x1935x1620"]},'
             '{label:"轴距（mm）",values:["2902","2902"]},'
             '{label:"19英寸低风阻轮毂+235/55 R19标准轮胎",values:["●","●"]},'
             '{label:"21英寸运动轮毂+255/40 R21运动轮胎",values:["—","○"]}'
             ']}]}},models={"MAZDA EZ-60":m}').encode()
    site = {
        tables.MAZDA_COMPARE+"MAZDA+EZ-6": b'<script type="module" src="/_nuxt/base.js"></script>',
        tables.MAZDA+"/_nuxt/base.js": b'path:"/compare",component:()=>import("./sheet.js")',
        tables.MAZDA+"/_nuxt/sheet.js": sheet,
    }
    raw = tables.mazda_sheet(site.__getitem__)
    assert tables.mazda_models(raw) == {"MAZDA EZ-60": "m"}
    doc = tables.mazda_table("MAZDA EZ-60", "m", raw)
    assert doc["series"] == "马自达EZ-60"
    first, second = doc["trims"]
    assert first["price"] == "14.59" and second["values"]["宽(mm)"] == "1935"
    assert first["tyres"]["前轮胎规格"] == {"235/55R19": "●"}
    assert second["tyres"]["后轮胎规格"]["255/40R21"] == "○"
    for invalid in (raw.replace(b'"2902","2902"', b'"2902"'), raw.replace(b'"2902"', b'read()'),
                    raw.replace(b'"2902"', b'`${read()}`')):
        with pytest.raises(ValueError):
            tables.mazda_table("MAZDA EZ-60", "m", invalid)
    with pytest.raises(ValueError):
        tables.mazda_sheet(lambda url: b'<script type="module" src="https://other.invalid/a.js"></script>')


def test_changan_guide_prices_and_colspan_do_not_infer_missing_wheel_options():
    page = """<title>CS85COUPE-配置参数</title>
    <table class="pzb-top pzb_title">
      <tr><td colspan="2">车型</td><td colspan="2">1.5T</td></tr>
      <tr><td>豪华型</td><td>尊贵型</td></tr>
      <tr><td colspan="2">官方指导价</td><td>11.99万元</td><td>13.79万元</td></tr></table>
    <table class="pzb-top">
      <tr><td colspan="2">长*宽*高（mm）</td><td colspan="2">4728*1845*1665</td></tr>
      <tr><td colspan="2">轴距（mm）</td><td colspan="2">2705</td></tr>
      <tr><td colspan="2">轮胎规格</td><td>225/60R18</td><td>225/55R19或225/60R18</td></tr></table>"""
    doc = tables.changan_table("cs85", page.encode())
    a, b = doc["trims"]
    assert a["name"] == "1.5T豪华型" and a["price"] == "11.99"
    assert b["values"]["轴距(mm)"] == "2705" and b["price"] == "13.79"
    assert a["tyres"]["后轮胎规格"] == {"225/60R18": "●"} and "tyres" not in b
    for token in ("官方指导价", "CS85COUPE", "轴距（mm）"):
        with pytest.raises(ValueError):
            tables.changan_table("cs85", page.replace(token, "其他").encode())


def test_consumption_requires_units_and_never_guesses_cycle_from_source():
    column = "百公里耗电量(kWh/100km)"
    for cycle in ("CLTC", "WLTC", "NEDC", "WLTP", "EPA"):
        assert tables.extract(cycle + "综合工况电能消耗量（kWh/100km）", "14.0") == {column: cycle + ":14.0"}
    assert tables.extract(column, "18.5kWh/100km") == {column: "18.5"}
    for key, value in (("百公里电耗", "12"), (column, "10/11"), (column, "-"), (column, "0"),
                       ("实测" + column, "14"), ("CLTC百公里耗电量(L/100km)", "15")):
        assert not tables.extract(key, value)


def mg_data():
    return json.dumps({
        "title": "2026款MG4",
        "tr": [{"val": "A\n官方指导价", "price": "6.88万元"},
               {"val": "B\n官方指导价", "price": "7.68万元"}],
        "th": [{"name": "基础参数", "val": [{"val": [
            {"name": "轴距", "val": [{"val": "2750毫米"}, {"val": "2750毫米"}]},
            {"name": "整备质量", "val": [{"val": "1415公斤"}, {"val": "1450公斤"}]},
            {"name": "直流快充时间（30%-80%）", "val": [{"val": "20分钟"}, {"val": "21分钟"}]},
            {"name": "满载质量", "val": [{"val": "4000公斤"}]},
        ]}]}]}).encode()


def test_navigation_rows_only_supply_their_own_explicit_scope_across_templates():
    future = json.loads(mg_data())
    future["title"] = "MG 99"
    cells = future["th"][0]["val"][0]["val"]
    for label, values in [
        ("城区导航辅助（City NOA）", ["●", "○"]),
        ("高速导航辅助（Highway NOA）", ["○", "●"]),
        ("高速NOA领航驾驶辅助<br/> （按导航路径行驶、智能调速、出入匝道）", ["●"]),
        ("高速领航辅助（City NCA）", ["●", "○"]),
        ("园区领航辅助（Campus NCA）", ["○", "○"]),
        ("高速爆胎稳定系统", ["●", "●"]),
    ]:
        cells.append(dict(name=label, val=[dict(val=x) for x in values]))
    a, b = tables.mg_table("mg99", "MG 99", json.dumps(future).encode())["trims"]
    assert a["roads"] == {"城市路段": "●", "高速路段": "○"}
    assert b["roads"] == {"城市路段": "○", "高速路段": "●"}

    lines = [("轴距(mm)", ["2800", "2800"]), ("整备质量(kg)", ["1750", "1750"]),
             ("城区领航辅助（City NCA）", ["选配", "—"]),
             ("高速领航辅助（Highway NCA）", ["●", "标配"]),
             ("城市漫游辅助(CPA-City)", ["●", "●"]), ("城市巡航", ["●", "●"])]
    a, b = tables.table("示例", "", b"", "", ["A", "B"], ["18万", "19万"], lines)["trims"]
    assert a["roads"] == {"城市路段": "○", "高速路段": "●"}
    assert b["roads"] == {"高速路段": "●"}
    assert tables.navigation_road("高速NOA领航驾驶辅助<br/>（按导航路径行驶、智能调速、出入匝道）") == "高速路段"
    with pytest.raises(ValueError):
        tables.table("示例", "", b"", "", ["A", "B"], ["18万", "19万"],
                     lines + [("高速NOA", ["○", "○"])])


def test_mg_menu_drives_future_models_without_allowing_urls():
    assert tables.mg_menu(b'[{"name":"MG8","modal":"mg8"}]') == {"mg8": "MG8"}
    for slug in ("../escape", "C:/a", "https://example.com", "vehicle?x=y"):
        with pytest.raises(ValueError):
            tables.mg_menu(json.dumps([{"name": "MG", "modal": slug}]))
    doc = tables.mg_table("2026mg4", "2026款MG4", mg_data())
    assert doc["trims"][0]["values"] == {
        "轴距(mm)": "2750", "整备质量(kg)": "1415", "快充电量(%)": "30-80", "快充时间[min]": "20"}
    assert doc["trims"][1]["name"] == "B"
    with pytest.raises(ValueError):
        tables.mg_table("mg7", "MG7", mg_data())


def _mg_answer(series, slug, text):
    return (f'<link rel="canonical" href="{tables.MG}faq/{slug}.html">'
            f'<div class="geo-hero__copy"><p class="geo-eyebrow">产品向 · {series}</p>'
            f'<h1>名爵{series}操控怎么样？</h1><div class="geo-meta">上汽MG 更新于 2026/08/10</div>'
            f'<div class="geo-direct-answer"><strong>直接回答</strong><p>{text}</p></div></div>'
            '<footer>最小转弯半径3米，风阻系数0.39Cd</footer>').encode()


def test_mg_optional_evidence_discovers_verified_models_and_preserves_claim_scope():
    cases = {"mg88": "MG 88", "mg88x": "MG 88X"}
    menu = json.dumps([dict(modal=k, name=v) for k, v in cases.items()]).encode()
    docs = {f"data/carconfig-{k}.json": json.dumps(dict(json.loads(mg_data()), title=v)).encode()
            for k, v in cases.items()}
    question = '<a href="/faq/handling.html">MG88是后驱吗？操控怎么样？</a>'
    index = (f'<div class="doc-index-group">{question}{question}'
             '<a href="/faq/drag.html">名爵MG 88风阻系数是多少？</a>'
             '<a href="/faq/other.html">MG8风阻系数是多少？</a>'
             '<a href="https://other.invalid/faq/bad.html">MG88风阻系数是多少？</a>'
             '<a href="/faq/../bad.html">MG88风阻系数是多少？</a></div>').encode()
    car = ('<link rel="canonical" href="/vehicles/sedan/mg88x.html"><title>名爵MG88X_配置</title>'
           '<div class="scene-table-x-label-desc-item">整车风阻系数低至0.213Cd</div>'
           '<div class="scene-table-x-label-desc-item">机盖降低风阻系数0.12Cd</div>').encode()
    site = {**docs, "data/carconfigmenu.json": menu, "faq/index.html": index,
            "faq/handling.html": _mg_answer("MG88", "handling", "MG88转向精准，最小转弯半径5.45m（开启小圈转向功能后的极限值）。"),
            "faq/drag.html": _mg_answer("MG88", "drag", "MG88风阻系数约0.24Cd，风阻每降低10%，续航可提高。"),
            "": b'<a href="/vehicles/sedan/mg88x.html?vehicle=mg88x"></a>'
                b'<a href="/vehicles/sedan/mg88.html?vehicle=mg88x"></a>',
            "vehicles/sedan/mg88x.html": car}
    calls = []

    def read(url):
        if not url.startswith(tables.MG):
            return b"{}"
        calls.append(url.removeprefix(tables.MG))
        return site[calls[-1]]

    data = tables.refresh(fetch=read)
    assert sorted(calls) == sorted(site)
    first, second = data["documents"]
    assert first["trims"] == tables.mg_table("mg88", cases["mg88"], docs["data/carconfig-mg88.json"])["trims"]
    assert first["seriesFacts"] == [
        dict(field="风阻系数(Cd)", value="0.24", qualifier="约", url=tables.MG+"faq/drag.html",
             date="2026-08-10", sha256=hashlib.sha256(site["faq/drag.html"]).hexdigest()),
        dict(field="最小转弯半径(m)", value="5.45", qualifier="开启小圈转向功能后的极限值",
             url=tables.MG+"faq/handling.html", date="2026-08-10",
             sha256=hashlib.sha256(site["faq/handling.html"]).hexdigest())]
    assert second["seriesFacts"] == [
        dict(field="风阻系数(Cd)", value="0.213", qualifier="低至", url=tables.MG+"vehicles/sedan/mg88x.html",
             date="", sha256=hashlib.sha256(car).hexdigest())]

    calls.clear()
    site["faq/handling.html"] = _mg_answer("MG88", "handling", "MG88风阻系数0.26Cd。")
    assert "seriesFacts" not in tables.refresh(fetch=read)["documents"][0]


def test_mg_series_evidence_rejects_unbound_pages_comparisons_and_deltas():
    url = tables.MG + "faq/turning.html"
    for name, link in (("MG88X", url), ("MG88", url.replace("www.", "evil.")),
                       ("MG88", url + "?other"), ("MG88", url.replace("turning", "other"))):
        with pytest.raises(ValueError):
            tables.mg_series_facts("MG88", link, _mg_answer(name, "turning", f"{name}风阻系数0.23Cd。"))
    for text in ("MG88机盖降低风阻系数0.22Cd", "MG88风阻系数下降0.21Cd", "MG88风阻系数低至0.03Cd",
                 "MG88最小转弯半径降低3m", "MG88风阻系数约0.22m", "MG88风阻系数0.22Cd/0.24Cd",
                 "MG88最小转弯半径5.2m（选装）", "MG88旗舰版，风阻系数0.22Cd",
                 "MG88运动模式下，最小转弯半径5.20m", "MG88开启小圈转向功能。最小转弯半径5.45m",
                 "MG88优于Model 3，风阻系数0.20Cd", "MG88高配版本，风阻系数0.20Cd",
                 "MG88舒适模式，转向精准，最小转弯半径5.2m（开启小圈转向功能后的极限值）",
                 "MG88运动状态下，转向精准，最小转弯半径5.2m（开启小圈转向功能后的极限值）",
                 "MG88装19英寸轮胎，转向精准，最小转弯半径5.2m（开启小圈转向功能后的极限值）",
                 "MG88与Model 3同场测试，转向精准，最小转弯半径5.2m（开启小圈转向功能后的极限值）",
                 "MG88搭配另一组轮胎，风阻系数0.20Cd",
                 "MG88最小转弯半径5.2m，需开启小圈转向功能", "MG88风阻系数0.20Cd，仅运动模式下",
                 "MG88风阻系数0.21Cd。仅顶配车型适用", "MG88风阻系数0.23Cd，另购轮胎套件时",
                 "MG88风阻系数0.22Cd，这在同级别轿车中处于领先水平。选装套件时适用",
                 "MG88与MG88X相比，最小转弯半径5.2m", "MG88与竞品测试，风阻系数0.22Cd"):
        assert not tables.mg_series_facts("MG88", url, _mg_answer("MG88", "turning", text))
    body = _mg_answer("MG88", "turning", "MG88开启特殊转向功能后，最小转弯半径5.42米。")
    assert tables.mg_series_facts("MG88", url, body)[0]["qualifier"] == "开启特殊转向功能后"


@pytest.mark.parametrize("status", ["http_403", "http_429"])
def test_mg_optional_refusal_stops_probes_without_evicting_tables_or_refreshing_old_facts(status):
    import time
    calls = []

    def read(url):
        if not url.startswith(tables.MG):
            return b"{}"
        calls.append(url)
        if url.endswith("carconfigmenu.json"):
            return json.dumps([dict(modal="current", name="2026款MG4"), dict(modal="old", name="MG8")]).encode()
        if url.endswith("carconfig-current.json"):
            return mg_data()
        if url.endswith("carconfig-old.json"):
            raise TimeoutError()
        raise ValueError(status)

    old = dict(id="mg:old", checked=int(time.time()) - 60, series="MG8", trims=[{"name": "cached"}],
               seriesFacts=[{"value": "0.21"}])
    data = tables.refresh(previous={"documents": [old]}, fetch=read)
    assert [doc["id"] for doc in data["documents"]] == ["mg:current", "mg:old"]
    assert all("seriesFacts" not in doc for doc in data["documents"]) and old["seriesFacts"]
    assert data["pending"]["mgfacts:index"] == status
    assert len(calls) == 4 and calls[-1] == tables.MG + "faq/index.html"
    if status == "http_403":
        calls.clear()
        tables.refresh(previous=data, fetch=read)
        assert tables.MG + "faq/index.html" not in calls


def test_mg_menu_timeout_still_refreshes_live_series_facts_for_carried_over_mg_docs():
    import time
    drag_page = _mg_answer("MG07", "mg-mg07-coupe-design-02", "MG07风阻系数约0.23Cd。")
    faq_index = (
        '<div class="doc-index-group">'
        '<a href="/faq/mg-mg07-coupe-design-02.html">名爵MG07的风阻系数是多少?</a>'
        '</div>'
    ).encode()

    def read(url):
        if not url.startswith(tables.MG):
            return b"{}"
        if url.endswith("carconfigmenu.json"):
            raise TimeoutError("transient menu timeout")
        if url == tables.MG + "faq/index.html":
            return faq_index
        if url == tables.MG + "faq/mg-mg07-coupe-design-02.html":
            return drag_page
        return b"<html></html>"

    cached_mg07 = dict(
        id="mg:mg07", checked=int(time.time()) - 60, series="MG 07",
        url=tables.MG + "configure.html?vehicle=mg07",
        trims=[{"name": "纯电 845 旗舰版", "price": "14.99", "values": {}}],
        seriesFacts=[{"field": "风阻系数(Cd)", "value": "0.99", "qualifier": "旧"}],
    )
    data = tables.refresh(previous={"documents": [cached_mg07]}, fetch=read)
    mg_doc = next(d for d in data["documents"] if d["id"] == "mg:mg07")
    assert mg_doc["seriesFacts"] == [dict(
        field="风阻系数(Cd)", value="0.23", qualifier="约",
        url=tables.MG + "faq/mg-mg07-coupe-design-02.html",
        date="2026-08-10", sha256=hashlib.sha256(drag_page).hexdigest(),
    )]


def _mg_series_site():
    return {"data/carconfigmenu.json": b'[{"modal":"mg88","name":"MG88"}]',
            "data/carconfig-mg88.json": json.dumps(dict(json.loads(mg_data()), title="MG88")).encode(),
            "faq/index.html": ('<div class="doc-index-group"><a href="/faq/mg-mg88-aero.html">'
                               'MG88风阻系数是多少？</a></div>').encode(),
            "faq/mg-mg88-aero.html": _mg_answer("MG88", "mg-mg88-aero", "MG88风阻系数约0.24Cd。"),
            "": b"<html></html>"}


def test_mg_checks_answers_before_unrelated_tasks_use_the_rest_of_the_budget(monkeypatch):
    clock = [0]
    monkeypatch.setattr(tables.time, "monotonic", lambda: clock[0])
    site = _mg_series_site()

    def fetch(url):
        if url.startswith(tables.MG):
            return site[url.removeprefix(tables.MG)]
        clock[0] += 211
        raise TimeoutError()

    result = tables.refresh(fetch=fetch, total_budget=210, max_workers=1)
    assert clock[0] >= 210
    assert result["documents"][0]["seriesFacts"][0]["value"] == "0.24"
    assert result["documents"][0]["seriesFactChecks"] == {"风阻系数(Cd)": result["checked"]}


@pytest.mark.parametrize("source", ["faq/index.html", "faq/mg-mg88-aero.html"])
def test_mg_series_outage_keeps_original_timestamp_and_never_renews_stale_evidence(monkeypatch, source):
    now = [1800000000]
    monkeypatch.setattr(tables.time, "time", lambda: now[0])
    site = _mg_series_site()

    def fetch(url):
        result = site.get(url.removeprefix(tables.MG), b"{}")
        if isinstance(result, Exception):
            raise result
        return result

    original = tables.refresh(fetch=fetch)
    first = original["documents"][0]
    site[source] = TimeoutError()
    prior = original
    for days in (1, 6, 7):
        now[0] = original["checked"] + days * tables.DAY
        prior = tables.refresh(previous=prior, fetch=fetch)
        doc = prior["documents"][0]
        key = "mgfacts:index" if source == "faq/index.html" else "mgfacts:" + source
        assert doc["checked"] == now[0] and prior["pending"][key] == "TimeoutError"
        if days < 7:
            assert doc["seriesFacts"] == first["seriesFacts"]
            assert doc["seriesFactChecks"] == first["seriesFactChecks"]
        else:
            assert "seriesFacts" not in doc and "seriesFactChecks" not in doc

    now[0] = original["checked"] + tables.DAY
    deferred = tables.refresh(previous=original, fetch=fetch, total_budget=0)
    assert deferred["pending"]["mgfacts:index"] == "budget"
    assert deferred["documents"][0]["seriesFactChecks"] == first["seriesFactChecks"]
    site["data/carconfig-mg88.json"] += b" "
    assert "seriesFacts" not in tables.refresh(previous=original, fetch=fetch)["documents"][0]


@pytest.mark.parametrize("change", ["http_403", "http_429", "http_404", "removed", "changed", "conflict"])
def test_mg_never_restores_a_withdrawn_refused_or_contradicted_claim(change):
    site = _mg_series_site()

    def fetch(url):
        data = site.get(url.removeprefix(tables.MG), b"{}")
        if isinstance(data, Exception):
            raise data
        return data

    original = tables.refresh(fetch=fetch)
    assert original["documents"][0]["seriesFacts"]
    if change == "removed":
        site["faq/index.html"] = b"<html></html>"
    elif change == "changed":
        site["faq/mg-mg88-aero.html"] = _mg_answer("MG88", "mg-mg88-aero", "MG88风阻系数仅限特定版本。")
    elif change == "conflict":
        site["faq/index.html"] += site["faq/index.html"].replace(b"-aero", b"-other")
        site["faq/mg-mg88-other.html"] = _mg_answer("MG88", "mg-mg88-other", "MG88风阻系数约0.26Cd。")
    else:
        site["faq/mg-mg88-aero.html"] = ValueError(change)
    result = tables.refresh(previous=original, fetch=fetch)
    assert "seriesFacts" not in result["documents"][0]


def test_mg_optional_probes_are_bounded_and_only_use_remaining_budget(monkeypatch):
    clock = [0]
    monkeypatch.setattr(tables.time, "monotonic", lambda: clock[0])
    names = {f"mg{i}": f"MG{i}" for i in range(81, 88)}
    probes = []

    def read(url):
        if not url.startswith(tables.MG):
            return b"{}"
        if url.endswith("carconfigmenu.json"):
            return json.dumps([dict(modal=k, name=v) for k, v in names.items()]).encode()
        if url.endswith(".json"):
            code = url.split("carconfig-")[1].split(".")[0]
            return json.dumps(dict(json.loads(mg_data()), title=names[code])).encode()
        probes.append(url)
        clock[0] += 1
        if url.endswith("faq/index.html"):
            links = "".join(f'<a href="/faq/{k}.html">{v}风阻系数是多少？</a>' for k, v in names.items())
            return f'<div class="doc-index-group">{links}</div>'.encode()
        if url == tables.MG:
            return "".join(f'<a href="/vehicles/sedan/{k}.html"></a>' for k in names).encode()
        return b"changed layout"

    result = tables.refresh(fetch=read)
    assert len(probes) == 8 and len(result["documents"]) == len(names)
    probes.clear()
    result = tables.refresh(fetch=read, total_budget=1)
    assert probes == [tables.MG + "faq/index.html"] and len(result["documents"]) == len(names)


def test_deepal_requires_exact_series_and_row_width():
    def line(name, *values):
        cells = "".join(f"<div>{n}</div>" for n in values)
        return (f'<div class="configurationLite___abc"><div>{name}</div>'
                f'<div class="configurationLiteValue___abc"><div>{cells}</div></div></div>')
    raw = ('<div class="carName___k2">全新深蓝S07</div><div class="mainTitle___xyz">2027款深蓝L06配置表</div>' +
           line("标配选配", "甲", "乙") + line("市场指导价", "12万元", "13万元") +
           line("轴距（mm）", "2900", "2920") + line("动力电池电量(kWh)", "75", "80") +
           line("最高车速", "200") + line("其他", "普通", "普通")*7).encode()
    assert tables.deepal_menu(raw) == ["S07"]
    doc = tables.deepal_table("L06", raw)
    assert doc["year"] == "2027" and doc["trims"][1]["values"] == {"轴距(mm)": "2920", "电池能量(kWh)": "80"}
    std = '<i class="iconfont icon-biaopei"></i>'
    opt = '<i class="iconfont icon-xuanpei"></i>'
    none = '<i class="iconfont icon-wu"></i>'
    more = (line("高速领航辅助(NCA-Highway)", std, opt) +
            line("城市领航辅助(NCA-City)", none, std) +
            line("城市漫游辅助(CPA-City)", std, opt) +
            line("高感知摄像头", std + "前视x2个侧视x4个环视x4个后视x1个", "11个") +
            line("毫米波雷达", "3个", "5个") + line("高品质8扬声器", std, none)).encode()
    a, b = tables.deepal_table("L06", raw + more)["trims"]
    assert a["roads"] == {"城市路段": "×", "高速路段": "●"}
    assert b["roads"] == {"城市路段": "●", "高速路段": "○"}
    assert a["values"]["车外摄像头数量"] == "11" and "摄像头数量" not in a["values"]
    assert "车外摄像头数量" not in b["values"]
    assert a["values"]["毫米波雷达数量"] == "3" and b["values"]["毫米波雷达数量"] == "5"
    assert a["values"]["扬声器数量"] == "8" and "扬声器数量" not in b["values"]
    with pytest.raises(ValueError):
        tables.deepal_table("SL03", raw)


def test_xpeng_excludes_cockpit_and_requires_valid_table():
    sheet = {"carType": {"data": ["A", "B"]}, "priceConfig": {"data": [200000, 250000]},
             "data": [{"name": "基础信息", "data": [
                 {"name": "长/宽/高（mm）", "data": ["4500/1900/1500"]},
                 {"name": "智能座舱图灵AI芯片*1颗（有效算力 750TOPS）", "data": ["○", "○"]},
                 {"name": "高通骁龙SA8295P高性能座舱芯片", "data": ["●", "○"]},
                 {"name": "辅助驾驶图灵AI芯片*1（有效算力 750TOPS）", "data": ["●", "-"]},
                 {"name": "辅助驾驶图灵AI芯片*2颗（有效算力 1500TOPS）", "data": ["○", "●"]},
             ]}]}
    payload = json.dumps([1, "5:"+json.dumps(["$", "x", None, {"configdata": [sheet]}])])
    html = f"<title>2026款小鹏G7参数配置表</title><script>self.__next_f.push({payload})</script>".encode()
    parsed = tables.xpeng_table("g7_2026", html)
    assert parsed["trims"][0]["values"]["车载智能芯片"] == "高通骁龙SA8295P"
    assert "车载智能芯片" not in parsed["trims"][1]["values"]
    for mark in ("●", "○", "-"):
        sheet["data"][0]["data"][2]["data"] = [mark]
        packet = json.dumps([1, "5:" + json.dumps(["$", "x", None, {"configdata": [sheet]}])])
        updated = tables.xpeng_table("g7_2026", html.replace(payload.encode(), packet.encode()))
        assert [t["values"].get("车载智能芯片") for t in updated["trims"]] == [
            "高通骁龙SA8295P" if mark == "●" else None] * 2
    assert parsed["trims"][0]["chips"] == [["●", "1颗图灵AI芯片", 750, "辅助驾驶"],
                                            ["○", "2颗图灵AI芯片", 1500, "辅助驾驶"]]
    assert parsed["trims"][1]["chips"] == [["●", "2颗图灵AI芯片", 1500, "辅助驾驶"]]
    with pytest.raises(ValueError):
        tables.xpeng_table("g6_2026", html)


def test_automatic_refresh_holds_refusals_and_isolates_changed_layout():
    calls = []
    def read(url):
        calls.append(url)
        if "carconfigmenu" in url:
            return json.dumps([dict(name="2026款MG4", modal="2026mg4"), dict(name="changed", modal="mg7")]).encode()
        if "2026mg4" in url:
            return mg_data()
        if "xiaopeng" in url:
            raise ValueError("http_403")
        return b"{}"
    rec = tables.refresh(fetch=read)
    assert [d["id"] for d in rec["documents"]] == ["mg:2026mg4"]
    assert "mg:mg7" in rec["pending"] and "xp:menu" in rec["pending"]
    assert len([url for url in calls if "xiaopeng" in url]) == 1


def test_xpeng_uses_explicit_dsm_and_oms_marks_but_never_counts_a_bullet():
    sheet = {"carType": {"data": ["Max", "Ultra"]}, "priceConfig": {"data": [210000, 240000]},
             "data": [{"name": "基础信息", "data": [
                 {"name": "长/宽/高（mm）", "data": ["4500/1900/1500"]},
                 {"name": "毫米波雷达", "data": ["●", "●"]},
                 {"name": "DSM摄像头", "data": ["●"]},
                 {"name": "小鹏图灵AI智驾（NGP）", "data": ["●", "-"]}]},
                 {"name": "升级包", "data": [
                     {"name": "OMS舱内摄像头<br/>-舱内影像", "data": ["○", "●"]}]}]}
    a, b = tables.xpeng_sheet("p7n", b"template", "title", sheet, "P7", "")["trims"]
    assert a["driverFeatures"] == {"DSM": "●", "OMS": "○", "NGP": "●"}
    assert b["driverFeatures"] == {"DSM": "●", "OMS": "●"}
    assert not any("数量" in field for field in a["values"])


def test_avatr_binds_selected_level_by_column_and_keeps_marketing_generation_separate():
    fields = {"全国建议零售价": "￥229,900", "长*宽*高(mm)": "4855*1960*1467",
              "轴距(mm)": "2940", "能源类型": "增程式混动", "驱动形式": "单电机后驱",
              "CLTC纯电续航里程(km)": "250", "辅助驾驶系统": None}
    params, cells = [], {}
    for i, (name, val) in enumerate(fields.items()):
        key = str(i)
        params.append(dict(paramId=key, paramName=name, configId="cfg"))
        cells[key] = dict(paramId=key, paramValueText=val, configId="cfg", carSubTypeId="trim")
    choices = [{"value": "4", "label": "华为乾崑ADS SE"}, {"value": "1", "label": "华为乾崑ADS Max"}]
    cells["6"]["paramValueEnum"] = choices
    cfg = dict(configName="阿维塔 06 配置表CN_20260101", carTypeCode="06", languageType="1", configId="cfg")
    trim = dict(subCarTypeId="trim", carSubTypeName="Max 增程版", configId="cfg", paramValueVOMap=cells)
    init = dict(carConfigVO=cfg, paramGroupVOList=[dict(configId="cfg", paramVOList=params)], subCarVOList=[trim])
    page = dict(page="/configuration", query={"car": "06"},
                props={"pageProps": dict(carTypeCode="06", language="zh", initData=init)})

    def parse():
        raw = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(page)}</script>'.encode()
        return tables.avatr_table("06", raw)["trims"][0]

    assert parse()["values"]["辅助驾驶系统"] == "华为乾崑ADSMax"
    assert parse()["price"] == "22.99"
    choices[0]["value"] = "1"
    with pytest.raises(ValueError):
        parse()
    choices[0]["value"] = "4"
    cells["6"]["carSubTypeId"] = "other"
    with pytest.raises(ValueError):
        parse()
    raw = '<script id="__NEXT_DATA__">{"page":"/06"}</script><p>华为乾崑 ADS 5</p>'.encode()
    assert tables.avatr_generation("06", raw)["value"] == "华为乾崑ADS5"
    with pytest.raises(ValueError):
        tables.avatr_generation("07", raw)


def test_seed_covers_requested_tables_and_trims_have_identity():
    data = json.loads((Path(__file__).resolve().parents[1] / "docs/oem-trims.json").read_bytes())
    docs = {doc["id"]: doc for doc in data["documents"]}
    assert {"mg:mg07", "mg:2026mg4", "mg:mg4x", "mg:cyberster", "mg:mg7",
            "deep:L06", "deep:SL03", "deep:L07", "xp:p7n"} <= docs.keys()
    for doc in docs.values():
        assert len(doc["sha256"]) == 64 and doc["url"].startswith("https://")
        assert all(x["name"] and x["price"] and x["values"] for x in doc["trims"])


def _hima_page(names=("尚界H5 纯电 Pro", "尚界H5 纯电 Pro长续航版")):
    def row(key, *cells, header=False):
        body = "".join('<div class="mc-col-1">' + cell + "</div>" for cell in cells)
        kind = "line line-header" if header else "line"
        return (f'<div class="{kind}"><div class="line-head">{key}</div>'
                f'<div class="list">{body}</div></div>')

    return ("<title>尚界H5参数配置-鸿蒙智行官网</title>" +
            row("配置项/配置名称", *names, header=True) +
            row("建议零售价", "￥165,800", "¥179,800") +
            row("长×宽×高（mm）<sup>1</sup>", "4780×1910×1657", "4780×1910×1657") +
            row("轴距（mm）", "2840", "2840") +
            row("能源类型", "纯电动", "纯电动") +
            row("整备质量（kg）", "1985") +
            row("驱动形式", "●单电机后驱", "●后驱○四驱") +
            row("电池容量<sup>2</sup>（kWh）", "●64.6", "●64.6/○80")).encode()


def test_hima_discovers_official_slugs_only_and_rejects_ambiguous_versions():
    menu = b"<title>" + "尚界官网".encode() + b"</title>" + b"".join(
        ('<a href="' + url + '"></a>').encode() for url in [
            "https://hima.auto/shangjie/h5/", "https://hima.auto/shangjie/h5/",
            "https://hima.auto/shangjie/z7t/", "https://hima.auto/shangjie/h5/?next=https://other",
            "https://hima.auto/shangjie/h5/../", "https://hima.auto.attacker.invalid/shangjie/z8/",
            "https://hima.auto/wenjie/m7-new/", "https://hima.auto/shangjie/service/"])
    assert tables.hima_menu("shangjie", menu) == ["h5", "z7t"]
    with pytest.raises(ValueError):
        tables.hima_table("shangjie", "h6", _hima_page())
    with pytest.raises(ValueError):
        tables.hima_table("shangjie", "h5", _hima_page(("尚界H5纯电Pro", "尚界H5纯电Pro")))
    with pytest.raises(ValueError):
        tables.hima_table("shangjie", "h5", _hima_page(("尚界H5纯电Pro", "尚界H6纯电Max")))
    with pytest.raises(ValueError):
        tables.hima_table("shangjie", "h5", _hima_page().replace("¥179,800".encode(), b""))
    with pytest.raises(ValueError):
        tables.hima_table("shangjie", "h5", _hima_page().replace("纯电动".encode(), "增程式".encode()))


def test_hima_unaligned_rows_and_option_bundles_do_not_become_default_specs():
    doc = tables.hima_table("shangjie", "h5", _hima_page())
    assert doc["series"] == "尚界H5" and not doc["year"]
    assert doc["url"] == "https://hima.auto/shangjie/h5/configuration/"
    a, b = doc["trims"]
    assert a["price"] == "16.58" and b["price"] == "17.98"
    assert a["values"]["电池能量(kWh)"] == "64.6" and "电池能量(kWh)" not in b["values"]
    assert a["drive"] == "后驱" and "drive" not in b
    for item in (a, b):
        assert "整备质量(kg)" not in item["values"]
        assert item["values"]["轴距(mm)"] == "2840"
        assert item["values"]["高(mm)"] == "1657"


def test_aito_discovery_axle_specific_options_and_scoped_cameras():
    doc = _hima_page(("问界新M8纯电Pro", "问界新M8纯电Max")).decode().replace(
        "尚界H5参数配置-鸿蒙智行官网", "问界新M8参数配置表-赛力斯华为联合设计-AITO").replace("line-header", "first-line")
    doc += '<a href="https://aito.auto/model/m8"></a><a href="https://other.invalid/model/m9/"></a>'

    def line(label, a, b):
        return (f'<div class="line"><div>{label}</div><div class="list">'
                f'<div>{a}</div><div>{b}</div></div></div>')

    doc += line("毫米波雷达", "● 5 个 4D 毫米波雷达（含 1 套分布式毫米波雷达）", "●")
    doc += line("高感知摄像头", "●前视 × 2 个，后视 × 1 个，侧视 ×4 个", "●前视×2个")
    doc += line("全景摄像头", "● 4 个", "● 4 个")
    doc += line("20英寸轮毂（前255/50 R20，后275/50 R20）", "●", "—")
    doc += line("20英寸造型轮毂（前255/50 R20，后275/50 R20）", "○", "—")
    doc += line("轮胎轮毂", "○ 21英寸轮毂（配 265/45/R21 静音轮胎）", "未公布")
    assert tables.aito_menu(doc.encode()) == ["m8"]
    result = tables.hima_table("wenjie", "m8", doc.encode(), aito=True)
    assert result["url"] == "https://aito.auto/model/m8/configuration/"
    a, b = result["trims"]
    assert a["values"]["毫米波雷达数量"] == "5" and a["values"]["车外摄像头数量"] == "11"
    assert "摄像头数量" not in a["values"] and "车外摄像头数量" not in b["values"]
    assert "毫米波雷达数量" not in b["values"] and "tyres" not in b
    assert a["tyres"]["前轮胎规格"] == {"255/50R20": "●", "265/45R21": "○"}
    assert a["tyres"]["后轮胎规格"] == {"275/50R20": "●", "265/45R21": "○"}
    with pytest.raises(ValueError):
        tables.hima_table("wenjie", "m7", doc.encode(), aito=True)


def test_aito_ultra_checks_spacer_alignment_and_keeps_the_version_qualifier():
    doc = _hima_page(("问界新M5纯电Ultra后驱", "问界新M5纯电Ultra四驱")).decode().replace(
        "尚界H5参数配置-鸿蒙智行官网", "问界新M5Ultra参数配置表-赛力斯华为联合设计").replace("line-header", "first-line")
    doc = doc.replace('<div class="list">', '<div class="list"><div></div>')
    doc += ('<div class="line"><div>毫米波雷达</div><div class="list"><div></div>'
            '<div>●3个（4D毫米波雷达）</div><div>●5个（4D毫米波雷达）</div></div></div>')
    parsed = tables.hima_table("wenjie", "m5-new", doc.encode(), aito=True)
    assert [t["values"]["毫米波雷达数量"] for t in parsed["trims"]] == ["3", "5"]
    shifted = doc.replace("<div></div><div>●3个", "<div>●3个")
    parsed = tables.hima_table("wenjie", "m5-new", shifted.encode(), aito=True)
    assert all("毫米波雷达数量" not in t["values"] for t in parsed["trims"])
    with pytest.raises(ValueError):
        tables.hima_table("wenjie", "m5-new", doc.replace("Ultra后驱", "后驱").encode(), aito=True)


def test_hima_refusal_pauses_the_host_and_holds_the_refused_page_next_time():
    calls = []

    def fetch(url):
        if not url.startswith(tables.HIMA):
            return b"{}"
        calls.append(url)
        if url == "https://hima.auto/zhijie/":
            return '<title>智界官网</title><a href="https://hima.auto/zhijie/r7/"></a>'.encode()
        raise ValueError("http_403")

    first = tables.refresh(fetch=fetch)
    key = "hima:zhijie:r7"
    assert first["pending"][key] == "http_403"
    assert calls == [tables.HIMA + "zhijie/", tables.HIMA + "zhijie/r7/configuration/"]
    calls.clear()
    second = tables.refresh(first, fetch)
    assert second["pending"][key] == "access_on_hold"
    assert tables.HIMA + "zhijie/r7/configuration/" not in calls


@pytest.mark.parametrize("failure", ["timeout", "http_503", "http_429", "http_403", "http_404", "bad_menu"])
def test_temporary_menu_failure_retains_only_unexpired_tables_and_never_relabels_their_date(monkeypatch, failure):
    now = 1800000000
    monkeypatch.setattr(tables.time, "time", lambda: now)
    calls = []

    def fetch(url):
        if url.startswith(tables.CHERY):
            calls.append(url)
            if failure == "timeout":
                raise tables.requests.exceptions.ReadTimeout()
            if failure == "bad_menu":
                return b"<html/>"
            raise ValueError(failure)
        return b"{}"

    def entry(slug, age):
        return dict(id="chery:" + slug, checked=now-age, series="test", title="test",
                    url=tables.CHERY + slug + "/carconfig/", sha256="a"*64, trims=[{"name": "test"}])

    valid = entry("arrizo8", 1000)
    prev = dict(version=1, pending={"chery:tiggo7l": "http_403"},
                documents=[valid, entry("tiggo7l", 2000), entry("tiggo9", 7*tables.DAY), entry("tiggo9x", -1),
                           entry("tiggo8", 100), dict(entry("tiggo8", 100), sha256="b"*64)])
    result = tables.refresh(prev, fetch)
    keep = failure in {"timeout", "http_503", "http_429"}
    assert calls == [tables.CHERY + "arrizo8/carconfig/"]
    assert result["documents"] == ([valid] if keep else [])
    assert result["pending"]["chery:tiggo7l"] == "access_on_hold"
    if keep:
        assert result["pending"][valid["id"]] == "menu_unavailable"
        assert result["documents"][0]["checked"] == now - 1000
        again = tables.refresh(result, fetch)
        assert again["documents"] == [valid]
    if failure == "http_403":
        tables.refresh(result, fetch)
        assert len(calls) == 1


def test_successful_catalogue_does_not_restore_removed_models_or_duplicate_new_results(monkeypatch):
    now = 1800000000
    monkeypatch.setattr(tables.time, "time", lambda: now)
    old = dict(id="mg:2026mg4", checked=now - 1000, sha256="e"*64, trims=[{"name": "older"}])
    prev = dict(version=1, documents=[old, dict(old, id="mg:obsolete")])

    def fetch(url):
        if "carconfigmenu" in url:
            return json.dumps([dict(name="2026款MG4", modal="2026mg4")]).encode()
        if "2026mg4" in url:
            return mg_data()
        return b"{}"

    data = tables.refresh(prev, fetch)
    assert [v["id"] for v in data["documents"]] == ["mg:2026mg4"]
    assert data["documents"][0]["checked"] == now
    assert data["documents"][0]["sha256"] != old["sha256"]


def test_hima_pause_does_not_restore_a_model_removed_from_a_loaded_menu(monkeypatch):
    now = 1800000000
    monkeypatch.setattr(tables.time, "time", lambda: now)

    def fetch(url):
        if url == tables.HIMA + "zhijie/":
            return '<title>智界官网</title><a href="https://hima.auto/zhijie/r7/"></a>'.encode()
        if url.startswith(tables.HIMA):
            raise ValueError("http_429")
        return b"{}"

    previous = dict(version=1, documents=[dict(id="hima:zhijie:" + key, checked=now-10)
                                         for key in ["r7", "s7"]])
    data = tables.refresh(previous, fetch)
    assert [d["id"] for d in data["documents"]] == ["hima:zhijie:r7"]
    assert "hima:zhijie:s7" not in data["pending"]


def test_vehicle_menu_restricts_dynamic_model_pages_and_chery_uses_guide_not_promo():
    menu = b'<a href="/m/vehicles/arrizo8/"></a><a href="//evil.invalid/m/vehicles/leak/"></a><a href="/m/vehicles/../x/"></a>'
    assert tables.vehicle_menu(menu, "/m/vehicles/") == ["arrizo8"]
    fields = {"车型参数": [{"官方指导价（元）": "105,900"}, {"限时优惠价": "82,900"}, {"动力总成": "1.6TGDI-7DCT"}],
              "基本信息": [{"长×宽×高(mm)": "4780×1843×1469"}, {"轴距(mm)": "2790"}],
              "动力": [{"发动机最大功率（kW/rpm）": "147/5500"}, {"发动机最大扭矩(N.m/rpm)": "310/2000-4000"}],
              "音响": [{"8扬声器": "●"}, {"12扬声器": "○"}]}
    html = ("<title>艾瑞泽8 配置表</title><script>var configJson = " +
            json.dumps({"config": [{"2026款 尚": fields}]}) + ";</script>").encode()
    result = tables.chery_table("arrizo8", html)
    assert result["series"] == "艾瑞泽8" and result["trims"][0]["price"] == "10.59"
    assert result["trims"][0]["values"]["最大扭矩(N·m)"] == "310"
    assert result["trims"][0]["values"]["扬声器数量"] == "8"
    with pytest.raises(ValueError):
        tables.chery_table("tiggo9", html)
    for product in ("瑞虎5x", "瑞虎7L", "瑞虎9X"):
        sample = html.replace("艾瑞泽8".encode(), product.encode())
        assert tables.chery_table("tiggo" + product[2:].lower(), sample)["series"] == product
        with pytest.raises(ValueError):
            tables.chery_table("tiggo" + product[2], sample)
    assert not tables.catalogue_fields([("轴距(mm)", "2900"), ("轴距(mm)", "2800")])


def test_kia_joins_declared_version_ids_and_rejects_ambiguous_mappings():
    page = b"<title>K3</title><script>$Mson['CarSeriesID']='25';</script>/vehicles/thenewk3/"
    version = dict(CarModelID="109", CMSID="1263", Name="1.5L 舒适版", Price="69900.00", OriginalPrice=97300, IsFixedPrice=True)
    data = dict(success=True, data=dict(CarSeriesName="2027款 K3", CarSeriesCMSID="261", Lists=[version]))
    model = dict(CarModelID="1263", Sections=[dict(Fields=[
        {"Name":"长*宽*高 (mm)","Value":"4,666x1,780x1,450"}, {"Name":"轴距(mm)","Value":"2,700"},
        {"Name":"发动机最大扭矩 (N･m/rpm)","Value":"143.9/4,500"}])])

    def parse(models):
        return tables.kia_table("thenewk3", page, json.dumps(data).encode(),
                                json.dumps([dict(CarSeriesID="261",CarModels=models)]).encode())

    document = parse([model])
    assert document["url"].endswith("/thenewk3/specs/109/")
    assert document["trims"][0]["price"] == "9.73"
    assert document["trims"][0]["values"]["最大扭矩(N·m)"] == "143.9"
    for models in ([], [model, model]):
        with pytest.raises(ValueError):
            parse(models)
    version["OriginalPrice"] = None
    with pytest.raises(ValueError):
        parse([model])
def test_extract_dimensions_doors_drag_accel_and_combined_outputs():
    assert tables.extract("长（mm）", "4886") == {"长(mm)": "4886"}
    assert tables.extract("宽度 (mm)", "1900") == {"宽(mm)": "1900"}
    assert tables.extract("高度 (mm)", "1450") == {"高(mm)": "1450"}
    assert tables.extract("车身结构", "5门5座掀背车") == {"车门数(个)": "5", "座位数(个)": "5"}
    assert tables.extract("风阻系数(Cd)", "0.21") == {"风阻系数(Cd)": "0.21"}
    assert tables.extract("零百加速(s)", "5.9") == {"百公里加速(s)": "5.9"}
    assert tables.extract("轴距(mm)/虚拟轴距(mm)", "3100/2580～3250") == {"轴距(mm)": "3100"}
    assert tables.extract("最大输出总功率(kW)/总扭矩(Nm)", "250/475") == {
        "电动机总功率(kW)": "250", "电动机总扭矩(N·m)": "475"
    }
    assert tables.extract("直流快充时间（分钟）（SOC10%-80%）", "11.8") == {
        "快充电量(%)": "10-80", "快充时间[min]": "11.8"
    }


def test_hima_broadcasts_list_list_two_without_broadcasting_unaligned_mc_col():
    page = _hima_page(("智界新S7Max", "智界新S7Ultra")).decode().replace(
        "尚界H5参数配置-鸿蒙智行官网", "智界新S7参数配置表-鸿蒙智行官网"
    ).replace(
        '<div class="line"><div class="line-head">轴距（mm）</div><div class="list"><div class="mc-col-1">2840</div><div class="mc-col-1">2840</div></div></div>',
        '<div class="line"><div class="line-head">轴距（mm）</div><div class="list"><div class="list-list-two">2950</div></div></div>',
    )
    doc = tables.hima_table("zhijie", "s7", page.encode())
    assert [t["values"]["轴距(mm)"] for t in doc["trims"]] == ["2950", "2950"]
    assert all("整备质量(kg)" not in t["values"] for t in doc["trims"])


def test_im_galaxy_byd_and_zeekr_adapters_parse_valid_and_reject_promo_or_bad():
    # IM Motors
    tiptap = {
        "type": "doc",
        "content": [{"type": "table", "content": [
            {"type": "tableRow", "content": [
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "只看差异配置"}]},
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "L7 MAX 超长续航版"}]},
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "L7 MAX 旗舰版"}]},
            ]},
            {"type": "tableRow", "content": [
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "全国统一零售价（元）"}]},
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "299,900"}]},
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "389,900"}]},
            ]},
            {"type": "tableRow", "content": [
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "长*宽*高(mm)"}]},
                {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "5108*1960*1485"}]},
            ]},
            {"type": "tableRow", "content": [
                {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "风阻系数(Cd)"}]},
                {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "0.21"}]},
            ]},
        ]}],
    }
    im_raw = json.dumps({"data": {"blocks": {"value": json.dumps(tiptap)}}}).encode()
    im_doc = tables.im_table("l7", im_raw)
    assert im_doc["series"] == "智己L7" and im_doc["trims"][0]["price"] == "29.99"
    assert im_doc["trims"][1]["values"]["风阻系数(Cd)"] == "0.21"
    with pytest.raises(ValueError):
        tables.im_table("evil", im_raw)

    # Geely Galaxy: requires official 上市指导价, refuses promo-only 限时先享指导价
    gal_cfg = {
        "fixedHeader": [
            {"key": "model", "name": "车型版本", "data": ["150km 悦享版", "150km 启航版"]},
            {"name": "上市指导价", "data": ["97,800", "103,800"]},
            {"key": "price", "name": "限时先享指导价", "data": ["89,800", "95,800"]},
        ],
        "configuration": [{"name": "基本参数", "data": [
            {"name": "长*宽*高（mm）", "data": ["4918*1905*1495", ""]},
            {"name": "整备质量（kg）", "data": ["1720", "1740"]},
        ]}],
    }
    gal_html = f"<title>吉利银河A7 EM</title><script>window.configJson = {json.dumps(gal_cfg, ensure_ascii=False)};</script>".encode()
    gal_doc = tables.galaxy_table("A7", gal_html)
    assert gal_doc["series"] == "银河A7" and gal_doc["trims"][0]["price"] == "9.78"
    assert gal_doc["trims"][1]["values"]["长(mm)"] == "4918"
    # Header unit (万元) must scale bare wan cells cleanly
    gal_wan_cfg = copy.deepcopy(gal_cfg)
    gal_wan_cfg["fixedHeader"][1] = {"name": "上市指导价(万元)", "data": ["9.78", "10.38"]}
    gal_wan_html = f"<title>吉利银河A7 EM</title><script>window.configJson = {json.dumps(gal_wan_cfg, ensure_ascii=False)};</script>".encode()
    assert tables.galaxy_table("A7", gal_wan_html)["trims"][0]["price"] == "9.78"
    promo_only = gal_html.replace("上市指导价".encode(), "限时指导价".encode())
    with pytest.raises(ValueError):
        tables.galaxy_table("A7", promo_only)
    assert tables.galaxy_menu(b'<a href="https://www.galaxy-geely.com/YHTT"></a><a href="https://www.galaxy-geely.com/policy"></a>') == ["YHTT"]

    # BYD
    byd_menu_raw = json.dumps({"code": 0, "data": [
        {"id": "10056", "name": "2027款海豹06EV", "salesNetworkId": "3"},
        {"id": "bad", "name": "无效", "salesNetworkId": "3"},
    ]}).encode()
    assert tables.byd_menu(byd_menu_raw) == [("10056", "2027款海豹06EV", "3")]
    byd_raw = json.dumps({"code": 0, "data": {"configs": [{"name": "基本", "value": [
        {"name": "车型", "value": ["630智享型", "630旗舰型"]},
        {"name": "建议零售价（元）", "value": ["132,900", "155,900"]},
        {"name": "长×宽×高(mm)", "value": ["4870*1890*1495", "4870*1890*1495"]},
        {"name": "轴距(mm)", "value": ["2820", "2820"]},
        {"name": "整备质量（kg）", "value": ["1795", "1795"]},
    ]}]}}).encode()
    byd_doc = tables.byd_table("10056", "2027款海豹06EV", byd_raw)
    assert byd_doc["series"] == "海豹06EV" and byd_doc["trims"][1]["price"] == "15.59"
    assert byd_doc["trims"][1]["year"] == "2027" and byd_doc["trims"][1]["values"]["长(mm)"] == "4870"

    # Zeekr
    zk_raw = json.dumps({
        "trims": [{"title": "75度后驱 Max版", "price": "¥203,900起"}],
        "rows": [
            {"name": "长度 (mm)", "vals": ["4858"]},
            {"name": "宽度 (mm)", "vals": ["1900"]},
            {"name": "高度 (mm)", "vals": ["1450"]},
            {"name": "轴距 (mm)", "vals": ["2928"]},
        ],
    }).encode()
    zk_doc = tables.zeekr_table("GMY_007__03", "5", "焕新极氪007", "2026焕新款", zk_raw)
    assert zk_doc["series"] == "极氪007" and zk_doc["trims"][0]["price"] == "20.39"
    assert zk_doc["trims"][0]["year"] == "2026" and zk_doc["trims"][0]["values"]["高(mm)"] == "1450"


def _im_fixture(slug, rows):
    content = []
    for row in rows:
        cells = []
        for item in row:
            value, span = item if isinstance(item, tuple) else (item, 1)
            node = ({"type": "vehicleOption", "attrs": {"option": value}}
                    if value in {"selected", "unselect"} else {"type": "text", "text": value})
            cells.append({"type": "tableCell", "attrs": {"colspan": span}, "content": [node]})
        content.append({"type": "tableRow", "content": cells})
    value = json.dumps({"type": "doc", "content": [{"type": "table", "content": content}]})
    return json.dumps({"data": {"blocks": {"key": f"OfficialWebsiteVehicleKv_{slug}ConfigTable",
                                          "value": value}}}).encode()


def test_im_versioned_catalogues_bind_series_and_standard_cockpit_scope():
    rows = [
        ["全新一代 智己L6", "Max", "Ultra"],
        ["官方指导价(元)", "209,900", "269,900"],
        [("基本参数", 3)],
        ["长*宽*高(mm)", ("4924*1960*1474", 2)],
        ["最小转弯半径(m)*1", "4.69", "4.39"],
        [("整车性能", 3)],
        ["CLTC综合工况续航里程(km)*2", "725", "840*3"],
        [("音响及座椅系统", 3)],
        ["16声学单元音响系统", "selected", "selected"],
        [("超炫智能驾舱", 3)],
        ["主驾27.1英寸MiniLED臻彩驾舱屏(4884*1002)", "selected", "unselect"],
        ["副驾16.2英寸MiniLED沉浸娱乐屏(2880*1080)", "unselect", "selected"],
        ["高通骁龙®SA8295P", "selected", "unselect"],
        [("IMAD智能硬件系统", 3)],
        ["高通骁龙8295芯片", ("selected", 2)],
    ]
    doc = tables.im_table("l6m2", _im_fixture("l6m2", rows))
    first, second = [trim["values"] for trim in doc["trims"]]
    assert first["车载智能芯片"] == "高通骁龙SA8295P" and "车载智能芯片" not in second
    assert first["主驾驾舱屏尺寸(in)"] == "27.1" and "主驾驾舱屏尺寸(in)" not in second
    assert [v["最小转弯半径(m)"] for v in [first, second]] == ["4.69", "4.39"]
    assert [v["CLTC纯电续航(km)"] for v in [first, second]] == ["725", "840"]
    assert not any("扬声器" in k or "中控" in k for v in [first, second] for k in v)
    with pytest.raises(ValueError):
        tables.im_table("l6m1", _im_fixture("l6m2", rows))
    for bad in [["全新智己LS6", "Max", "Ultra"], ["版本", "L6Max", "LS6Ultra"],
                ["版本", "L60Max", "L60Ultra"], ["版本", "Max", "Ultra"]]:
        with pytest.raises(ValueError):
            tables.im_table("l6m2", _im_fixture("l6m2", [bad, *rows[1:]]))

    rows[10] = ["主驾26.3英寸全画幅数字驾舱屏(4320*720)", ("selected", 2)]
    rows[12] = ["高通骁龙8295芯片", ("selected", 2)]
    for slug, code in [("l6m1", "L6"), ("ls6m1", "LS6")]:
        rows[0] = ["版本", code + " Max", code + " Ultra"]
        second = tables.im_table(slug, _im_fixture(slug, rows))["trims"][1]["values"]
        assert second["车载智能芯片"] == "高通骁龙8295" and second["主驾驾舱屏尺寸(in)"] == "26.3"


def test_im_range_extender_uses_only_explicit_electric_range_for_matching():
    rows = [["智己LS8 超级增程", "52Max+"], ["官方指导价(元)", "261,800"],
            [("基本参数", 2)], ["长*宽*高(mm)", "5085*2000*1807"],
            [("整车性能", 2)], ["CLTC综合工况续航里程(km)*2", "1573"]]
    def values():
        return tables.im_table("ls8", _im_fixture("ls8", rows))["trims"][0]["values"]
    assert "CLTC纯电续航(km)" not in values()
    rows.append(["CLTC综合工况纯电续航里程(km)*2", "355"])
    assert values()["CLTC纯电续航(km)"] == "355"
    rows.append(["CLTC综合工况纯电续航里程(km)*2", "430"])
    assert "CLTC纯电续航(km)" not in values()


def test_im_table_variants_and_byd_price_label_fallbacks():
    # IM L6 style: 版本 + 全国统一零售价(元) + 限时权益价(元)*1 (ignored)
    l6_doc = {"type": "doc", "content": [{"type": "table", "content": [
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "版本"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "L6 Max 标准版"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "L6 Max 长续航版"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "全国统一零售价(元)"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "219,900"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "259,900"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "限时权益价(元)*1"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "209,900"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "249,900"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "长*宽*高(mm)"}]},
            {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "4937*1960*1474"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "轴距(mm)"}]},
            {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "2950"}]},
        ]},
    ]}]}
    parsed_l6 = tables.im_table("l6", json.dumps({"data": {"blocks": {"value": json.dumps(l6_doc)}}}).encode())
    assert [t["price"] for t in parsed_l6["trims"]] == ["21.99", "25.99"]
    assert parsed_l6["trims"][0]["values"]["长(mm)"] == "4937"

    # IM LS8 style: title banner row + blank first cell in header row + 官方指导价(元)
    ls8_doc = {"type": "doc", "content": [{"type": "table", "content": [
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "智己LS8 超级增程"}]},
            {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "科技旗舰大五座"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": ""}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "52 Max+"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "66 Ultra"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "官方指导价(元)"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "261,800"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "291,800"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "整备质量(kg)"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "2500"}]},
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "2620"}]},
        ]},
        {"type": "tableRow", "content": [
            {"type": "tableCell", "attrs": {"colspan": 1}, "content": [{"type": "text", "text": "轴距(mm)"}]},
            {"type": "tableCell", "attrs": {"colspan": 2}, "content": [{"type": "text", "text": "3060"}]},
        ]},
    ]}]}
    parsed_ls8 = tables.im_table("ls8", json.dumps({"data": {"blocks": {"value": json.dumps(ls8_doc)}}}).encode())
    assert [t["name"] for t in parsed_ls8["trims"]] == ["52Max+", "66Ultra"]
    assert [t["price"] for t in parsed_ls8["trims"]] == ["26.18", "29.18"]

    # IM promo-only price must be rejected
    promo_im = json.dumps({"data": {"blocks": {"value": json.dumps(l6_doc, ensure_ascii=False)}}}, ensure_ascii=False).replace("全国统一零售价(元)", "限时权益价(元)").encode()
    with pytest.raises(ValueError):
        tables.im_table("l6", promo_im)

    # BYD 10061/10062 style: 指导价(元)
    byd_guide = json.dumps({"code": 0, "data": {"configs": [{"name": "基本", "value": [
        {"name": "车型", "value": ["775KM尊享型", "775KM旗舰型"]},
        {"name": "指导价(元)", "value": ["149,900", "172,900"]},
        {"name": "长×宽×高(mm)", "value": ["5080×1960×1495", "5080×1960×1495"]},
        {"name": "整备质量(kg)", "value": ["1975", "1975"]},
    ]}]}}, ensure_ascii=False).encode()
    d_guide = tables.byd_table("10061", "第二代海豹07EV", byd_guide)
    assert [t["price"] for t in d_guide["trims"]] == ["14.99", "17.29"]

    # BYD 10038 style: fallback 价格
    byd_fb = json.dumps({"code": 0, "data": {"configs": [{"name": "基本", "value": [
        {"name": "车型", "value": ["1.5L 135KM豪华型"]},
        {"name": "价格", "value": ["149800"]},
        {"name": "长×宽×高(mm)", "value": ["4995×1900×1495"]},
        {"name": "轴距(mm)", "value": ["2900"]},
    ]}]}}).encode()
    d_fb = tables.byd_table("10038", "2026款海豹07DM-i", byd_fb)
    assert d_fb["trims"][0]["price"] == "14.98"

    # BYD promotional price label must be rejected
    byd_promo = byd_guide.replace("指导价(元)".encode(), "限时补贴价(元)".encode())
    with pytest.raises(ValueError):
        tables.byd_table("10061", "第二代海豹07EV", byd_promo)


def test_zeekr_and_byd_provenance_and_refusal_hold():
    # Exact dot-boundary host check for Zeekr
    assert tables._is_zeekr_host("zeekrlife.com") is True
    assert tables._is_zeekr_host("www.zeekrlife.com") is True
    assert tables._is_zeekr_host("api-gw-toc.zeekrlife.com") is True
    assert tables._is_zeekr_host("evilzeekrlife.com") is False
    assert tables._is_zeekr_host("xzeekrlife.com") is False
    assert tables._is_zeekr_host("zeekrlife.com.evil.invalid") is False

    # Exact goodsParams URL/goodsId binding for BYD
    assert tables._byd_params_matches("https://site-api.byd.com/domestic-official-api/goods/goodsParams?goodsId=10056", "10056") is True
    assert tables._byd_params_matches("https://site-api.byd.com/domestic-official-api/goods/goodsParams?goodsId=10057", "10056") is False
    assert tables._byd_params_matches("https://evil.byd.com/domestic-official-api/goods/goodsParams?goodsId=10056", "10056") is False
    assert tables._byd_params_matches("http://site-api.byd.com/domestic-official-api/goods/goodsParams?goodsId=10056", "10056") is False

    # BYD payload title binding: accept matching series, reject mismatched model body
    base_configs = [{"name": "基本", "value": [
        {"name": "车型", "value": ["630旗舰型"]},
        {"name": "建议零售价(元)", "value": ["155,900"]},
        {"name": "长×宽×高(mm)", "value": ["4870×1890×1495"]},
        {"name": "轴距(mm)", "value": ["2820"]},
    ]}]
    ok_raw = json.dumps({"code": 0, "data": {"title": "2027款海豹06EV参数配置", "configs": base_configs}}, ensure_ascii=False).encode()
    bad_raw = json.dumps({"code": 0, "data": {"title": "2027款汉EV参数配置", "configs": base_configs}}, ensure_ascii=False).encode()
    assert tables.byd_table("10056", "2027款海豹06EV", ok_raw)["series"] == "海豹06EV"
    with pytest.raises(ValueError):
        tables.byd_table("10056", "2027款海豹06EV", bad_raw)

    # Refresh refusal-hold vs outage-cache semantics for Zeekr
    now = int(tables.time.time())
    cached_doc = {"id": "zeekr:GMY_007__03", "checked": now - 60, "series": "极氪007", "title": "焕新极氪007", "url": "https://www.zeekrlife.com/config?modelYearCode=GMY_007__03&modelInfoId=5", "sha256": "a" * 64, "trims": []}
    prev = {"version": 1, "checked": now - 60, "documents": [cached_doc], "pending": {}}

    def empty_fetch(_url):
        raise ValueError("http_404")

    def refuse_403(_dl):
        raise ValueError("http_403")

    def outage_429(_dl):
        raise ValueError("http_429")

    rec_403 = tables.refresh(prev, fetch=empty_fetch, zeekr_render=refuse_403)
    assert rec_403["pending"]["zeekr:menu"] == "http_403"
    assert not any(d["id"].startswith("zeekr:") for d in rec_403["documents"])

    rec_429 = tables.refresh(prev, fetch=empty_fetch, zeekr_render=outage_429)
    assert rec_429["pending"]["zeekr:menu"] == "http_429"
    assert [d["id"] for d in rec_429["documents"] if d["id"].startswith("zeekr:")] == ["zeekr:GMY_007__03"]


def test_expanded_extractors_and_chery_galaxy_hima_upgrades():
    # Expanded extract() cases
    for label, text, expected in [
        ("长x宽x高（mm）", "4785x1905x1700", {"长(mm)": "4785", "宽(mm)": "1905", "高(mm)": "1700"}),
        ("前轮距(mm)", "1629", {"前轮距(mm)": "1629"}),
        ("后轮距(mm)", "1634", {"后轮距(mm)": "1634"}),
        ("轮距(前/后)(mm)", "1644/1644", {"前轮距(mm)": "1644", "后轮距(mm)": "1644"}),
        ("接近角/离去角（°）", "18/21", {"接近角(°)": "18", "离去角(°)": "21"}),
        ("接近角(o)", "28", {"接近角(°)": "28"}),
        ("离去角(o)", "23", {"离去角(°)": "23"}),
        ("最大满载质量(kg)", "2700", {"满载质量(kg)": "2700"}),
        ("动力电池容量*(kWh)", "18.4", {"电池能量(kWh)": "18.4"}),
        ("10%-80%快充充电时间(min)*2", "25.5", {"快充电量(%)": "10-80", "快充时间[min]": "25.5"}),
        ("电池快充电量范围(%)", "10-80", {"快充电量(%)": "10-80"}),
        ("发动机最大净功率(kW)", "118", {"最大净功率(kW)": "118"}),
        ("电动机最大功率(kW)", "前:160后:230", {"前电动机最大功率(kW)": "160", "后电动机最大功率(kW)": "230"}),
        ("电机功率(kW)", "后216", {"后电动机最大功率(kW)": "216"}),
        ("电动机最大扭矩(N·m)", "前:277后:396", {"前电动机最大扭矩(N·m)": "277", "后电动机最大扭矩(N·m)": "396"}),
        ("系统最大功率(kW)", "300", {"系统综合功率(kW)": "300"}),
        ("系统最大扭矩(N·m)", "605", {"系统综合扭矩(N·m)": "605"}),
        ("电机最大功率/最大扭矩(kW/N·m)", "218/450", {"电动机总功率(kW)": "218", "电动机总扭矩(N·m)": "450"}),
        ("六合一驱动电机总功率", "120千瓦", {"电动机总功率(kW)": "120"}),
        ("六合一驱动电机总扭矩", "250牛·米", {"电动机总扭矩(N·m)": "250"}),
        ("最小离地间隙(mm)", "145", {"最小离地间隙(mm)": "145"}),
        ("超声波雷达", "●(12个)", {"超声波雷达数量": "12"}),
        ("毫米波雷达", "●(5个4D毫米波雷达,含1套分布式雷达)", {"毫米波雷达数量": "5"}),
        ("车机芯片", "高通8155P", {"车载智能芯片": "高通8155P"}),
        ("前悬架", "双叉臂式前独立悬\u2060架", {"前悬挂形式": "双叉臂式前独立悬架"}),
        ("悬架系统", "前:麦弗逊式独立悬架/后:多连杆独立悬架", {"前悬挂形式": "麦弗逊式独立悬架", "后悬挂形式": "多连杆独立悬架"}),
        ("油箱容积(L)", "60L,高压油箱", {"油箱容积(L)": "60"}),
    ]:
        assert tables.extract(label, text) == expected

    # Guard rails: never extract empty-load clearance into 最小离地间隙(mm) or optional battery ranges
    assert not tables.extract("空载最小离地间隙(mm)", "200")
    assert not tables.extract("电池容量(kWh)", "●64.6/○80")

    # Chery 全新 / 2027款 title prefixes + title-year inheritance
    fields = {"车型参数": [{"官方指导价(元)": "129,900"}, {"动力总成": "1.6TGDI-7DCT"}],
              "基本信息": [{"长×宽×高(mm)": "4730×1860×1745"}, {"轴距(mm)": "2710"}]}
    chery_html = ("<title>2027款艾瑞泽8PRO配置</title><script>var configJson = " +
                  json.dumps({"config": [{"1.6T豪华型": fields}]}) + ";</script>").encode()
    c_doc = tables.chery_table("arrizo8pro", chery_html)
    assert c_doc["series"] == "艾瑞泽8 PRO" and c_doc["trims"][0]["year"] == "2027"
    chery_new = chery_html.replace("2027款艾瑞泽8PRO配置".encode(), "全新瑞虎8PLUS配置".encode())
    assert tables.chery_table("tiggo8plusnew", chery_new)["series"] == "瑞虎8 PLUS"

    # Galaxy unit-qualified MSRP header 上市指导价(元)
    gal_cfg = {
        "fixedHeader": [
            {"key": "model", "name": "配置名称", "data": ["570km卓越版"]},
            {"key": "price", "name": "上市指导价（元）", "data": ["299,900"]},
        ],
        "configuration": [{"name": "基本参数", "data": [
            {"name": "长*宽*高（mm）", "data": ["5316*1998*1940"]},
            {"name": "轴距（mm）", "data": ["3185"]},
        ]}],
    }
    gal_doc = tables.galaxy_table("L380", f"<title>银河翼真L380</title><script>window.configJson={json.dumps(gal_cfg, ensure_ascii=False)};</script>".encode())
    assert gal_doc["trims"][0]["price"] == "29.99"

    # HIMA parenthesized exterior cameras & disjoint standard lidar sum
    s800 = _hima_page(("尊界S800纯电星辉", "尊界S800纯电星耀")).decode().replace(
        "尚界H5参数配置-鸿蒙智行官网", "尊界S800参数配置-鸿蒙智行官网"
    )
    s800 += (
        '<div class="line"><div>高感知摄像头</div><div class="list">'
        '<div>●(前视2个,后视1个,侧视4个)</div><div>●(前视2个,后视1个,侧视4个)</div></div></div>'
        '<div class="line"><div>全景摄像头</div><div class="list"><div>●(4个)</div><div>●(4个)</div></div></div>'
        '<div class="line"><div>激光雷达</div><div class="list">'
        '<div>●1个896线双光路图像级激光雷达,3个高精度固态激光雷达</div>'
        '<div>●1个192线激光雷达○1个固态激光雷达</div></div></div>'
    )
    h_doc = tables.hima_table("zunjie", "s800", s800.encode())
    assert h_doc["trims"][0]["values"]["车外摄像头数量"] == "11"
    assert h_doc["trims"][0]["values"]["激光雷达数量"] == "4"
    assert "激光雷达数量" not in h_doc["trims"][1]["values"]


def test_hongqi_jetour_and_exeed_adapters_parse_valid_and_reject_presale_or_expressions():
    # Hongqi
    hq_menu_raw = json.dumps({"data": [{"seriesCode": "HS5"}, {"seriesCode": "UNKNOWN"}]}).encode()
    assert tables.hongqi_menu(hq_menu_raw) == ["HS5"]
    hq_param = {
        "seriesInfo": [
            [{"t": "所有车系"}, {"t": "两驱旗韵Pro版"}, {"t": "四驱旗享Pro版"}],
            [{"t": "指导价格"}, {"t": "17.68万元"}, {"t": "20.38万元"}],
        ],
        "configInfo": [{"t": "基本参数", "l": [
            [{"t": "长x宽x高（mm）"}, {"t": "4785x1905x1700", "s": {"gridColumn": "span 2"}}],
            [{"t": "轴距（mm）"}, {"t": 2870, "s": {"gridColumn": "span 2"}}],
            [{"t": "接近角/离去角（°）"}, {"t": "18/21", "s": {"gridColumn": "span 2"}}],
            [{"t": "整备质量（kg）"}, {"t": 1710}, {"t": 1805}],
        ]}],
    }
    hq_raw = json.dumps({"data": [{"type": "5", "parameter": json.dumps(hq_param, ensure_ascii=False)}]}).encode()
    hq_doc = tables.hongqi_table("HS5", hq_raw)
    assert hq_doc["series"] == "红旗HS5" and hq_doc["url"] == "https://hongqi.faw.cn/ParameterConfig/HS5"
    assert [t["price"] for t in hq_doc["trims"]] == ["17.68", "20.38"]
    assert hq_doc["trims"][1]["values"]["整备质量(kg)"] == "1805"
    assert hq_doc["trims"][0]["values"]["离去角(°)"] == "21"
    # Reject presale-only Hongqi sheet
    presale_param = json.loads(json.dumps(hq_param))
    presale_param["seriesInfo"][1][0]["t"] = "预售价格"
    presale_raw = json.dumps({"data": [{"type": "5", "parameter": json.dumps(presale_param, ensure_ascii=False)}]}).encode()
    with pytest.raises(ValueError):
        tables.hongqi_table("HS5", presale_raw)

    # Jetour
    jt_menu_html = b'<a href="/vehicles/X70PLUS2024/"></a><a href="/vehicles/x70plus2024/"></a>'
    assert tables.jetour_menu(jt_menu_html) == ["X70PLUS2024"]
    jt_raw = json.dumps({
        "success": True,
        "data": [{
            "seriesName": "全新一代捷途X70PLUS",
            "modelName": "精英版",
            "carPrice": "111900",
            "powerAssembly": "1.5TCI-6DCT",
            "config": [{"name": "■基本参数", "children": [
                {"name": "长*宽*高(mm)", "value": "4749*1900*1720"},
                {"name": "轴距（mm）", "value": "2745"},
                {"name": "最大满载质量(kg)", "value": "2190"},
                {"name": "接近角(o)", "value": "20"},
            ]}],
        }],
    }, ensure_ascii=False).encode()
    jt_doc = tables.jetour_table("X70PLUS2024", jt_raw)
    assert jt_doc["series"] == "捷途X70 PLUS" and jt_doc["trims"][0]["price"] == "11.19"
    assert jt_doc["trims"][0]["values"]["满载质量(kg)"] == "2190"
    assert jt_doc["trims"][0]["values"]["接近角(°)"] == "20"

    # Exeed
    ex_home = ('<script type="application/json">' + json.dumps([
        {"name": "星途揽月C-DM", "link": "/xt/lanyue_c_dm/"},
        {"name": "其他品牌", "link": "https://evil.invalid/a/"},
    ], ensure_ascii=False) + "</script>").encode()
    assert tables.exeed_menu(ex_home) == [("lanyue_c_dm", "/xt/lanyue_c_dm", "星途揽月C-DM")]
    ex_html = """<script>
      var carList = [
        // comment line with "quotes"
        { 'name': '星途揽月C-DM', 'type': 'Max四驱-6座', "price": "20.99",
          "size": "5010×1940×1800", "wheelbase": "2900", "wheeltread": "1644/1644", "quality": "2320", },
      ]
      var config = [
        { value: 'size', label: '长×宽×高(mm)' },
        { value: 'wheelbase', label: '轴距(mm)' },
        { value: 'wheeltread', label: '轮距(前/后)(mm)' },
        { value: 'quality', label: '整备质量(kg)' },
        { value: 'a1', label: 'a1' }, { value: 'a2', label: 'a2' }, { value: 'a3', label: 'a3' },
        { value: 'a4', label: 'a4' }, { value: 'a5', label: 'a5' }, { value: 'a6', label: 'a6' },
      ];
    </script>""".encode()
    ex_doc = tables.exeed_table("lanyue_c_dm", "/xt/lanyue_c_dm", "星途揽月C-DM", ex_html)
    assert ex_doc["series"] == "星途揽月C-DM" and ex_doc["trims"][0]["price"] == "20.99"
    assert ex_doc["trims"][0]["values"]["前轮距(mm)"] == "1644"
    # Yuan-suffixed price string must parse cleanly without ValueError
    ex_yuan_doc = tables.exeed_table("lanyue_c_dm", "/xt/lanyue_c_dm", "星途揽月C-DM", ex_html.replace(b'"20.99"', '"209900元"'.encode()))
    assert ex_yuan_doc["trims"][0]["price"] == "20.99"
    # Static JS parser must reject expressions/calls
    with pytest.raises(ValueError):
        tables.exeed_table("lanyue_c_dm", "/xt/lanyue_c_dm", "星途揽月C-DM", ex_html.replace(b'"2900"', b'eval("1")'))


def test_arcfox_adapter_and_front_seat_flat_extraction():
    # General extractor: accepts standard/optional front-row flat folding, rejects rear-row & single-seat-only
    assert tables.extract("前排座椅放倒（成床）", "●") == {"前排座椅放平": "●"}
    assert tables.extract("前排座椅放平（成床）", "标配") == {"前排座椅放平": "●"}
    assert tables.extract("前排座椅放平", "○") == {"前排座椅放平": "○"}
    assert tables.extract("第一排座椅向后放平", "●") == {"前排座椅放平": "●"}
    assert tables.extract("第一排座椅向后放平", "●仅副驾") == {}
    assert tables.extract("前排座椅放倒（成床）", "-") == {}
    assert tables.extract("后排座椅放倒及4/6折叠", "●") == {}

    page_html = """<script>
      this.S5 = [
        {carname:'535PLUS换电版（电池租用）',carprices1:'¥6.48万',carprices3:'¥5.83万',car_version_id:2004},
        {carname:'535PLUS换电版（整车购买）',carprices1:'¥10.48万',carprices3:'¥8.83万',car_version_id:2416},
        {carname:'560MAX+',carprices1:'¥9.98万',carprices3:'¥9.38万',car_version_id:2001},
        {carname:'535PLUS换电版（电池租用）',carprices1:'¥6.48万',carprices3:'¥5.83万',car_version_id:2004}
      ];
    </script>""".encode()
    assert tables.arcfox_page_trims(page_html) == [
        (2004, "535PLUS换电版(电池租用)", "6.48"),
        (2416, "535PLUS换电版(整车购买)", "10.48"),
        (2001, "560MAX+", "9.98"),
    ]
    # Must reject promotional-only carprices3 without official carprices1/carprices
    promo_only = b"{carname:'560MAX+',carprices3:'\xc2\xa59.38\xe4\xb8\x87',car_version_id:2001}"
    with pytest.raises(ValueError):
        tables.arcfox_page_trims(promo_only)

    api_json = json.dumps({
        "status": 1,
        "data": [{
            "specifications_name": "整车参数",
            "specifications": [{
                "label": "基本参数",
                "information": [
                    {"label": "长×宽×高（mm）", "parameters": [
                        {"car_version_id": 2004, "car": "4916×1900×1480"},
                        {"car_version_id": 2416, "car": "4916×1900×1480"},
                        {"car_version_id": 2001, "car": "4916×1900×1480"},
                    ]},
                    {"label": "轴距（mm）", "parameters": [
                        {"car_version_id": 2004, "car": "2876"},
                        {"car_version_id": 2416, "car": "2876"},
                        {"car_version_id": 2001, "car": "2876"},
                    ]},
                    {"label": "前排座椅放倒（成床）", "parameters": [
                        {"car_version_id": 2004, "car": "●"},
                        {"car_version_id": 2416, "car": "●"},
                        {"car_version_id": 2001, "car": "●"},
                    ]},
                ],
            }],
        }],
    }, ensure_ascii=False).encode()
    doc = tables.arcfox_table("s3", page_html, api_json)
    assert doc["series"] == "极狐贝塔S3"
    assert doc["url"] == "https://www.arcfox.com.cn/deployment-ARCFOXS3.html"
    assert [t["price"] for t in doc["trims"]] == ["6.48", "10.48", "9.98"]
    assert all(t["values"]["前排座椅放平"] == "●" for t in doc["trims"])
    assert doc["trims"][2]["values"]["轴距(mm)"] == "2876"


def test_refresh_enforces_overall_budget_and_preserves_cached_docs():
    import time
    now = int(time.time())
    calls = []
    def unexpected_fetch(url):
        calls.append(url)
        return b"{}"
    prev = {
        "version": 1,
        "checked": now - 60,
        "documents": [
            {"id": "hongqi:hs5", "checked": now - 60, "series": "红旗HS5", "trims": []},
            {"id": "arcfox:s3", "checked": now - 60, "series": "极狐贝塔S3", "trims": []},
            {"id": "deep:S07", "checked": now - 60, "series": "深蓝S07", "trims": []},
        ],
    }
    res = tables.refresh(prev, fetch=unexpected_fetch, render=lambda c: b"", total_budget=0)
    assert calls == []
    assert res["pending"]["hongqi:menu"] == "budget"
    assert res["pending"]["arcfox:s3"] == "budget"
    assert res["pending"]["deep:menu"] == "budget"
    assert {d["id"] for d in res["documents"]} == {"hongqi:hs5", "arcfox:s3", "deep:S07"}

    # Access refusal (http_403) on Changan pauses without labeling later trims as budget or retaining cache.
    changan_keys = ["changan:" + s for s in list(tables.CHANGAN_MODELS)[:2]]
    prev_ch = {"version": 1, "checked": now - 60, "documents": [{"id": k, "checked": now - 60} for k in changan_keys]}
    def deny_changan(url):
        if "changan" in url:
            raise ValueError("http_403")
        return b"{}"
    res_ch = tables.refresh(prev_ch, fetch=deny_changan)
    assert res_ch["pending"][changan_keys[0]] == "http_403"
    assert res_ch["pending"].get(changan_keys[1]) != "budget"
    assert not any(d["id"].startswith("changan:") for d in res_ch["documents"])

    # Transient rate limit (http_429) on Changan pauses while retaining remaining cached trims.
    def throttle_changan(url):
        if "changan" in url:
            raise ValueError("http_429")
        return b"{}"
    res_ch429 = tables.refresh(prev_ch, fetch=throttle_changan)
    assert res_ch429["pending"][changan_keys[0]] == "http_429"
    assert res_ch429["pending"][changan_keys[1]] == "http_429"
    assert {d["id"] for d in res_ch429["documents"] if d["id"].startswith("changan:")} == set(changan_keys)

    # Zeekr budget exhaustion (ValueError or partial return at deadline) preserves cached Zeekr docs.
    prev_zk = {"version": 1, "checked": now - 60, "documents": [{"id": "zeekr:007", "checked": now - 60}]}
    def zeekr_hits_deadline(deadline):
        while time.monotonic() < deadline:
            time.sleep(0.005)
        raise ValueError("no_zeekr_models")
    res_zk = tables.refresh(prev_zk, fetch=lambda u: b"{}", zeekr_render=zeekr_hits_deadline, total_budget=0.05)
    assert res_zk["pending"]["zeekr:menu"] == "budget"
    assert [d["id"] for d in res_zk["documents"] if d["id"].startswith("zeekr:")] == ["zeekr:007"]

    def zeekr_partial_at_deadline(deadline):
        while time.monotonic() < deadline:
            time.sleep(0.005)
        return []
    res_zk2 = tables.refresh(prev_zk, fetch=lambda u: b"{}", zeekr_render=zeekr_partial_at_deadline, total_budget=0.05)
    assert res_zk2["pending"]["zeekr:menu"] == "budget"
    assert [d["id"] for d in res_zk2["documents"] if d["id"].startswith("zeekr:")] == ["zeekr:007"]


def test_refresh_prioritizes_starved_uncached_families_and_supports_concurrent_hosts():
    import time
    now = int(time.time())
    order = []

    def tracking_fetch(url):
        order.append(url)
        return b"{}"

    prev = {
        "version": 1,
        "checked": now - 60,
        "documents": [
            {"id": "mg:mg7", "checked": now - 60, "series": "MG7", "trims": []},
            {"id": "xp:p7n", "checked": now - 60, "series": "小鹏P7", "trims": []},
            {"id": "hima:zhijie:s7", "checked": now - 60, "series": "智界S7", "trims": []},
            {"id": "aito:wenjie:m8", "checked": now - 60, "series": "问界M8", "trims": []},
            {"id": "chery:arrizo8", "checked": now - 60, "series": "艾瑞泽8", "trims": []},
            {"id": "mazda:ez-6", "checked": now - 60, "series": "马自达EZ-6", "trims": []},
            {"id": "changan:cs85", "checked": now - 60, "series": "长安CS85", "trims": []},
            {"id": "im:l7", "checked": now - 60, "series": "智己L7", "trims": []},
            {"id": "galaxy:A7", "checked": now - 60, "series": "银河A7", "trims": []},
            {"id": "hongqi:hs5", "checked": now - 60, "series": "红旗HS5", "trims": []},
            {"id": "jetour:X70PLUS2024", "checked": now - 60, "series": "捷途X70 PLUS", "trims": []},
        ],
        "pending": {
            "arcfox:s3": "budget",
            "exeed:menu": "budget",
        },
    }
    tables.refresh(prev, fetch=tracking_fetch, total_budget=30, max_workers=1)
    arcfox_idx = next(i for i, u in enumerate(order) if "arcfox.com.cn" in u)
    exeed_idx = next(i for i, u in enumerate(order) if "exeedcars.com" in u)
    mg_idx = next(i for i, u in enumerate(order) if "saicmg.com" in u)
    assert arcfox_idx < mg_idx and exeed_idx < mg_idx, "uncached/budget-starved families must run before freshly cached families"
    assert "deployment-ARCFOXS3.html" in order[arcfox_idx], "budget-pending arcfox:s3 must be attempted first within arcfox"

    # Concurrent execution across distinct hosts must overlap wall time without racing.
    started = []
    def slow_fetch(url):
        started.append(url)
        time.sleep(0.05)
        return b"{}"
    t0 = time.monotonic()
    res_par = tables.refresh({}, fetch=slow_fetch, total_budget=10, max_workers=6)
    elapsed = time.monotonic() - t0
    assert "arcfox:s3" in res_par["pending"]
    assert elapsed < 2.0, f"concurrent per-host refresh should overlap independent hosts (took {elapsed:.2f}s)"


def test_refresh_refusal_after_timeout_stops_retry_and_drops_cached_family_docs(monkeypatch):
    import requests
    import time

    now = int(time.time())
    calls = []

    def flaky_then_403(url):
        calls.append(url)
        if "deployment-ARCFOXS3.html" in url:
            raise requests.exceptions.ConnectTimeout("timeout")
        if "arcfox.com.cn" in url:
            raise ValueError("http_403")
        return b"{}"

    prev = {
        "version": 1,
        "checked": now - 60,
        "documents": [
            {"id": "arcfox:s3", "checked": now - 60, "series": "极狐贝塔S3", "trims": []},
            {"id": "arcfox:news5", "checked": now - 60, "series": "极狐 阿尔法S5", "trims": []},
        ],
        "pending": {"arcfox:s3": "budget"},
    }
    res = tables.refresh(prev, fetch=flaky_then_403, total_budget=30, max_workers=1)
    s3_calls = [u for u in calls if "deployment-ARCFOXS3.html" in u]
    assert len(s3_calls) == 1, "arcfox retry pass must stop once family hits http_403"
    assert not any(d["id"].startswith("arcfox:") for d in res["documents"]), \
        "http_403 refusal on family must drop all cached docs for that family even if an earlier trim timed out"

    created_sessions = []

    class DummySession:
        def __init__(self):
            self.closed = False
            self.urls = []
            created_sessions.append(self)

        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            self.closed = True
            return False

        def get(self, url, **_kwargs):
            self.urls.append(url)
            raise ValueError("http_404")

    monkeypatch.setattr(tables.requests, "Session", DummySession)
    tables.refresh({}, total_budget=10, max_workers=1)
    assert len(created_sessions) >= 14
    assert all(s.closed for s in created_sessions), "every per-family requests.Session must be closed on exit"


def test_table_omits_ambiguous_multi_window_fast_charge_but_rejects_physical_conflicts():
    doc = tables.table(
        "小鹏L03",
        "https://www.xiaopeng.com/l03/configuration.html",
        b"raw",
        "小鹏L03",
        ["550Plus"],
        ["12.38万"],
        [
            ("长×宽×高(mm)", ["4780×1896×1445"]),
            ("轴距(mm)", ["2815"]),
            ("10%至80%直流快充时间(min)", ["≥19.1"]),
            ("30%至80%直流快充时间(min)", ["≥15.8"]),
        ],
    )
    vals = doc["trims"][0]["values"]
    assert vals["轴距(mm)"] == "2815"
    assert "快充电量(%)" not in vals and "快充时间[min]" not in vals

    with pytest.raises(ValueError):
        tables.table(
            "小鹏L03",
            "https://www.xiaopeng.com/l03/configuration.html",
            b"raw",
            "小鹏L03",
            ["550Plus"],
            ["12.38万"],
            [("轴距(mm)", ["2815"]), ("轴距(mm)", ["2820"])],
        )


def test_chery_5seat_msrp_byd_single_char_and_price_label_exeed_stem_and_galaxy_cards():
    # 1. Chery 5-seat base official MSRP fallback
    chery_cfg = json.dumps({
        "config": [{
            "290TGDI 舒适版": {
                "基本参数": [
                    {"官方指导价(元)-5座": "119,900"},
                    {"长×宽×高(mm)": "4745×1860×1745"},
                    {"轴距(mm)": "2710"},
                ]
            }
        }]
    }, ensure_ascii=False)
    chery_html = f"<title>瑞虎8 PRO配置</title><script>var configJson = {chery_cfg};</script>".encode("utf8")
    chery_doc = tables.chery_table("tiggo8prochampion", chery_html)
    assert chery_doc["trims"][0]["price"] == "11.99"

    # 2. BYD 车型价格 (大汉EV) and single-char Chinese series (2026款夏 -> 比亚迪夏)
    byd_dahan = json.dumps({
        "code": 0,
        "data": {
            "title": "大汉EV",
            "configs": [{"value": [
                {"name": "车型", "value": ["1008KM后驱激光雷达尊享型"]},
                {"name": "车型价格", "value": ["235900 "]},
                {"name": "轴距(mm)", "value": ["2950"]},
                {"name": "长×宽×高(mm)", "value": ["5050×1960×1505"]},
            ]}],
        },
    }, ensure_ascii=False).encode("utf8")
    assert tables.byd_table("163", "大汉EV", byd_dahan)["trims"][0]["price"] == "23.59"

    byd_xia = json.dumps({
        "code": 0,
        "data": {
            "title": "2026款夏参数配置",
            "configs": [{"value": [
                {"name": "车型", "value": ["100KM进取型"]},
                {"name": "官方指导价(元)", "value": ["206800"]},
                {"name": "轴距(mm)", "value": ["3045"]},
                {"name": "长×宽×高(mm)", "value": ["5145×1970×1805"]},
            ]}],
        },
    }, ensure_ascii=False).encode("utf8")
    xia_doc = tables.byd_table("151", "2026款夏", byd_xia)
    assert xia_doc["series"] == "比亚迪夏" and xia_doc["trims"][0]["price"] == "20.68"

    # 3. Exeed powertrain-suffix stem accepted when <title> confirms expected_name, bare brand still rejected
    labels_js = ",".join(
        f"{{value:'f{i}',label:'{lbl}'}}"
        for i, lbl in enumerate([
            "轴距(mm)", "长(mm)", "宽(mm)", "高(mm)", "风阻系数",
            "电池能量(kWh)", "座位数(个)", "车门数(个)", "最大功率(kW)", "最大扭矩(N·m)",
        ])
    )
    exeed_html = (
        "<title>星途瑶光C-DM参数配置表</title><script>"
        "var carList = [{name:'星途瑶光',type:'寰球版120长续航两驱',price:'13.79',f0:'2815',f1:'4781',f2:'1920',f3:'1671'}];"
        f"var cols = [{labels_js}];</script>"
    ).encode("utf8")
    ex_doc = tables.exeed_table("yaoguang_c_dm", "/xt/yaoguang_c_dm", "星途瑶光C-DM", exeed_html)
    assert ex_doc["series"] == "星途瑶光C-DM" and ex_doc["trims"][0]["price"] == "13.79"
    with pytest.raises(ValueError):
        tables.exeed_table(
            "et",
            "/xt/et",
            "星途ET",
            exeed_html.replace("星途瑶光C-DM".encode(), "星途ET".encode()).replace("星途瑶光".encode(), "星途".encode()),
        )

    # 4. Galaxy excludes zh-CN, combines multi-row fixedHeader names, reads verified HTML MSRP cards, and rejects promo cards
    assert tables.galaxy_menu(b'<a href="https://www.galaxy-geely.com/zh-CN"></a><a href="https://www.galaxy-geely.com/E8"></a>') == ["E8"]
    gal_cfg = json.dumps({
        "fixedHeader": [
            {"key": "model", "name": "续航", "data": ["310km", "310km"]},
            {"name": "版型", "data": ["向往版", "乘风版"]},
        ],
        "configuration": [{"data": [
            {"name": "轴距(mm)", "data": ["2650", "2650"]},
            {"name": "长×宽×高(mm)", "data": ["4135×1805×1570", "4135×1805×1570"]},
        ]}],
    }, ensure_ascii=False)
    gal_official = (
        "<title>吉利星愿-吉利银河官网</title>"
        "<div class='config-list'>"
        "<div class='list-item swiper-slide'><div>310km向往版</div><div class='guidance'>上市指导价<span class='prize'>6.48万元</span></div></div>"
        "<div class='list-item swiper-slide'><div>310km乘风版</div><div class='guidance'>上市指导价<span class='prize'>7.18万元</span></div></div>"
        f"</div><script>window.configJson = {gal_cfg};</script>"
    ).encode("utf8")
    gal_doc = tables.galaxy_table("xingyuan", gal_official)
    assert [(t["name"], t["price"]) for t in gal_doc["trims"]] == [("310km向往版", "6.48"), ("310km乘风版", "7.18")]

    gal_promo = gal_official.replace("上市指导价".encode(), "上市限时指导价".encode())
    with pytest.raises(ValueError):
        tables.galaxy_table("xingyuan", gal_promo)


def test_refresh_skips_hima_wenjie_passes_zeekr_ages_and_keeps_starvation_sort_with_brands():
    import time
    now = int(time.time())
    seen_urls = []
    seen_zeekr_ages = {}

    def track_fetch(url):
        seen_urls.append(url)
        return b"{}"

    def zeekr_two_arg(_dl, ages):
        seen_zeekr_ages.update(ages)
        return []

    prev = {
        "version": 1,
        "checked": now - 100,
        "documents": [
            {"id": "mg:mg7", "checked": now - 60, "series": "MG7", "trims": []},
            {"id": "zeekr:GMY_7X_03", "checked": now - 360000, "series": "极氪7X", "trims": []},
        ],
        "pending": {"arcfox:s3": "budget"},
    }
    brands = [{"adapter": "mg", "brand": "MG", "sources": []}]
    res = tables.refresh(prev, fetch=track_fetch, zeekr_render=zeekr_two_arg, brands=brands, total_budget=30, max_workers=1)
    assert not any("hima.auto/wenjie/" in u for u in seen_urls), "run_hima must skip permanently redirected wenjie"
    assert "hima:wenjie:menu" not in res["pending"]
    assert seen_zeekr_ages.get("zeekr:GMY_7X_03") == now - 360000
    arcfox_idx = next(i for i, u in enumerate(seen_urls) if "arcfox.com.cn" in u)
    mg_idx = next(i for i, u in enumerate(seen_urls) if "saicmg.com" in u)
    assert arcfox_idx < mg_idx, "brands priority must not override starvation-free ordering for pending/uncached families"
