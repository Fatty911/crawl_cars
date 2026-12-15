"""Manufacturer configuration parsing and bounded fallback, without network IO."""
import json
from pathlib import Path

import pytest

from deploy.oem import trim_tables as tables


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
