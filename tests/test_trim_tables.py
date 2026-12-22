"""Manufacturer configuration parsing and bounded fallback, without network IO."""
import json
from pathlib import Path

import pytest

from deploy.oem import trim_tables as tables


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
                 {"name": "辅助驾驶图灵AI芯片*1（有效算力 750TOPS）", "data": ["●", "-"]},
                 {"name": "辅助驾驶图灵AI芯片*2颗（有效算力 1500TOPS）", "data": ["○", "●"]},
             ]}]}
    payload = json.dumps([1, "5:"+json.dumps(["$", "x", None, {"configdata": [sheet]}])])
    html = f"<title>2026款小鹏G7参数配置表</title><script>self.__next_f.push({payload})</script>".encode()
    parsed = tables.xpeng_table("g7_2026", html)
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
