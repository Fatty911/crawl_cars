"""Offline structural fixtures for the FAW-Volkswagen public selector."""
import json

import pytest

from deploy.oem import trim_tables, vw_specs


def encode(data):
    return json.dumps({"code": 200, "data": data}, ensure_ascii=False).encode()


def fixture():
    grades = ["迈腾 / 示例A", "迈腾 / 示例B"]
    models = ["VX01", "VX01-B"]

    def group(label, entries):
        rows = [{"titleName": name, "keyVal": key, "cxName": list(grades), "value": values}
                for key, name, values in entries]
        return {
            "name": label, "vList": rows, "mList": list(models),
            "tList": [{"name": v["titleName"], "key": v["keyVal"]} for v in rows],
            "pList": [{"price": amount, "modelCode": code, "introPri": "限时价：9万"}
                      for code, amount in zip(models, [112000, 123000])],
        }

    return {"vs": [{"name": "迈腾"}], "size": 2, "data": [
        group("技术参数", [
            ("size", "长×宽×高(mm)", ["4,100 * 1,800 * 1,410", "4,100 * 1,800 * 1,420"]),
            ("base", "轴距(mm)", ["2,600", "2,600"]),
            ("gear", "变速箱型式", ["5档手动", "7速DSG®双离合"]),
            ("turn", "最小转弯直径(m)", ["11.3", "10.8（限定条件）"]),
            ("range", "CLTC纯电续航(km)", ["—", "200"]),
        ]),
        group("功能", [("", "ETC", ["●", "O₁/O₂"]), ("heat", "加热", ["O", "-"])]),
        group("特别版外饰包", [("roof", "天窗", ["-", "●"])]),
        group("限时价", [("sale", "优惠", ["9万", "10万"])]),
    ]}


def parse(obj, *, url=vw_specs.FAW_TABLE + "901", series="迈腾"):
    return vw_specs.faw_columns("fawSpec901", url, series, encode(obj),
                                trim_tables.price, trim_tables.compact)


def test_fixed_origin_and_menu_selection():
    menu = [{"seriesName": "迈腾", "id": 901, "link": "https://example.invalid/no"},
            {"seriesName": "新车", "id": 903}, {"seriesName": "迈腾PHEV", "id": 905}]
    assert vw_specs.faw_sources(encode(menu)) == [
        ["fawSpec901", vw_specs.FAW_TABLE + "901", "迈腾"],
        ["fawSpec905", vw_specs.FAW_TABLE + "905", "迈腾PHEV"],
    ]
    with pytest.raises(ValueError):
        vw_specs.faw_sources(encode(menu + [menu[0]]))
    with pytest.raises(ValueError):
        parse(fixture(), url=vw_specs.FAW_TABLE + "905")
    with pytest.raises(ValueError):
        parse(fixture(), series="迈腾PHEV")


def test_version_columns_never_use_promotions_or_treat_packages_as_standard():
    result, meta = parse(fixture())
    (a, pa, rows_a), (b, pb, rows_b) = result
    assert (pa, pb) == ("11.2", "12.3")
    assert meta[a]["sourceUrl"] == vw_specs.FAW_PAGE + "901"
    assert meta[a]["gear"] == "manual" and meta[b]["gear"] == "dsg"
    assert meta[a]["diameter"] == "11.3" and "diameter" not in meta[b]
    assert "electricKm" not in meta[a] and meta[b]["electricKm"] == "200"
    assert ("ETC", "●") in rows_a and ("ETC", "○ 选装包 O1/O2") in rows_b
    assert ("加热", "○") in rows_a and ("加热", "-") in rows_b
    assert ("选装包 · 特别版外饰包 · 天窗", "●") in rows_b and "天窗" not in dict(rows_b)
    assert "优惠" not in dict(rows_a)
    typed = trim_tables.catalogue_fields(rows_a)
    assert typed["高(mm)"] == "1410" and "最小转弯半径(m)" not in typed


def test_repeated_technical_attributes_do_not_assign_an_arbitrary_reading():
    obj = fixture()
    group = obj["data"][0]
    group["tList"].append(dict(group["tList"][3]))
    group["vList"].append(dict(group["vList"][3], value=["11.8", "11.5"]))
    result, meta = parse(obj)
    for grade, _, rows in result:
        assert "diameter" not in meta[grade]
        assert len([value for label, value in rows if label == "最小转弯直径(m)"]) == 2


@pytest.mark.parametrize("mismatch", ["versions", "prices", "model_id", "label", "cells", "duplicate", "size"])
def test_any_unbound_column_rejects_the_entire_sheet(mismatch):
    obj = fixture()
    group = obj["data"][1]
    if mismatch == "versions":
        group["vList"][0]["cxName"].reverse()
    elif mismatch == "prices":
        group["pList"][0]["price"] += 100
    elif mismatch == "model_id":
        group["mList"].reverse()
    elif mismatch == "label":
        group["tList"][1]["name"] = "其他"
    elif mismatch == "cells":
        group["vList"][0]["value"].pop()
    elif mismatch == "duplicate":
        group["vList"][0]["cxName"][1] = group["vList"][0]["cxName"][0]
    else:
        obj["size"] = 3
    with pytest.raises(ValueError):
        parse(obj)


def test_faw_dynamic_menu_auto_discovers_new_series_without_hardcoding():
    menu = [{"seriesName": "迈腾", "id": 20}, {"seriesName": "ID. AURA T6", "id": 29},
            {"seriesName": "全新迈腾B9", "id": 35}]
    assert vw_specs.faw_sources(encode(menu), allow_dynamic=True) == [
        ["fawSpec20", vw_specs.FAW_TABLE + "20", "迈腾"],
        ["fawSpec29", vw_specs.FAW_TABLE + "29", "ID. AURA T6"],
        ["fawSpec35", vw_specs.FAW_TABLE + "35", "迈腾B9"],
    ]
    obj = fixture()
    obj["vs"] = [{"name": "ID. AURA T6"}]
    for g in obj["data"]:
        for row in g["vList"]:
            row["cxName"] = ["ID. AURA T6 / 示例A", "ID. AURA T6 / 示例B"]
    parsed, _ = vw_specs.faw_columns("fawSpec29", vw_specs.FAW_TABLE + "29", "ID. AURA T6",
                                     encode(obj), trim_tables.price, trim_tables.compact, allow_dynamic=True)
    assert [name for name, _, _ in parsed] == ["ID. AURA T6 / 示例A", "ID. AURA T6 / 示例B"]
