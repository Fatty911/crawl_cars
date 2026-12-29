import hashlib
import json

import pytest

from scripts.aws_raw_bundle import pack
from scripts.market_updates import ASSET, PRICE, equipment_groups, previous, update


def test_filter_readings_bind_each_native_provider_and_reject_ambiguous_editions(tmp_path):
    tag = "aws-raw-20261219T120000Z"
    base = {"品牌": "甲牌", "车系": "示例", "年款": "2026款", "车型名称": "示例 2026款 进阶版"}
    autohome = {**base, "车款ID": "11", "厂商指导价_元_": "15.80万", "自动头灯": "标配",
                "手机APP远程功能": "车门控制 / 车辆启动", "能源类型": "纯电动", "长(mm)": "4510"}
    dongchedi = {**base, "懂车帝车型ID": "11", "官方指导价": "15.8万|15.80万",
                 "遥控钥匙类型": "智能遥控钥匙|手机蓝牙钥匙", "热泵空调": "○"}
    yiche = {**base, "车款ID": "11", "价格": "15.8万", "胎压监测 - 胎压显示": "●",
             "感应雨刷功能 - 雨量感应式": "○", "大灯功能 - 自动开闭": "待查"}
    invalid = [
        dict(autohome, 车款ID="12", 官方指导价="16万"),
        dict(autohome, 车款ID="13", 车型名称="示例 2025款 进阶版"),
        dict(autohome, 车款ID="14", 厂商指导价_元_="15.8万起"),
        dict(autohome, 车款ID="15", 厂商指导价_元_="15.8万|16.8万"),
        dict(autohome, 车款ID="16", 厂商指导价_元_="-"),
        dict(autohome, 车款ID="17", 车型名称="示例 2026款 甲|乙"),
        dict(autohome, 车款ID="18", 车型名称="示例 2026款 <a>"),
        dict(autohome, 车款ID="19"), dict(autohome, 车款ID="19"),
        dict(autohome, 车款ID="20"), dict(autohome, 车款ID="20", 车系="其他车系"),
    ]
    inputs = {}
    for source, rows in (("autohome", [autohome, *invalid]), ("dongchedi", [dongchedi]), ("yiche", [yiche])):
        inputs[source] = tmp_path / (source + ".json")
        inputs[source].write_text(json.dumps(rows), "utf8")
    pack(tmp_path / tag, tag, "b" * 40, inputs)
    history = update({}, tmp_path / tag, tag)
    records = {k: v["filterReadings"] for k, v in history.items() if "filterReadings" in v}
    header = [tag, base["车型名称"], "15.8"]
    assert records == {
        "汽车之家|11|甲牌|示例|2026": [*header, {"自动大灯": "●", "手机App远程控制": "车门控制|车辆启动"}],
        "懂车帝|11|甲牌|示例|2026": [*header, {"蓝牙/数字钥匙": "手机蓝牙钥匙", "热泵空调": "○"}],
        "易车|11|甲牌|示例|2026": [*header, {"胎压监测系统": "●胎压显示", "感应雨刷方式": "○雨量感应式"}],
    }


def test_filter_readings_do_not_mix_days_or_overwrite_same_batch_conflicts(tmp_path):
    history = {}
    key = "懂车帝|321|测试|甲|2026"
    base = {"车系": "甲", "品牌": "测试", "年款": "2026", "车型名称": "2026款 标准版",
            "懂车帝车型ID": "321", "官方指导价": "18.8万"}

    def ingest(day, **values):
        tag = f"aws-raw-202612{day}T090000Z"
        source = tmp_path / "raw.json"
        source.write_text(json.dumps([{**base, **values}]), "utf8")
        pack(tmp_path / tag, tag, "a" * 40, {"dongchedi": source})
        update(history, tmp_path / tag, tag)
        return tag

    first = ingest(17, 远程启动="●", 热泵空调="标配")
    ingest(16, 热泵空调="不支持")
    ingest(18, 自动大灯="待查", 热泵空调="-")
    assert history[key]["filterReadings"] == [first, base["车型名称"], "18.8", {"远程启动": "●", "热泵空调": "●"}]
    last = ingest(19, 官方指导价="19.8万", 自动大灯="选装")
    update(history, tmp_path / last, last)
    assert history[key]["filterReadings"] == [last, base["车型名称"], "19.8", {"自动大灯": "○"}]
    history[key]["filterReadings"][3]["自动大灯"] = "●"
    with pytest.raises(ValueError, match="inconsistent filter readings"):
        update(history, tmp_path / last, last)
    assert history[key]["filterReadings"][3] == {"自动大灯": "●"}


def test_archived_sensor_columns_bind_to_exact_ids_without_selecting_headers(tmp_path):
    from scripts.build_equipment_snapshot import archived_sensor_counts

    root = tmp_path / "json"
    root.mkdir()
    manifest = {}

    def save(series_id, columns):
        fields = [dict(name=k, valueitems=[dict(value=v) for v in vs]) for k, vs in columns.items()]
        left = dict(returncode=0, result=dict(paramtypeitems=[dict(paramitems=fields)]))
        right = dict(returncode=0, result=dict(configtypeitems=[]))
        data = ("var config = " + json.dumps(left) + ";var option = " +
                json.dumps(right) + ";var bag = {};").encode()
        (root / series_id).write_bytes(data)
        manifest[series_id] = dict(target_type="current", cache_key=series_id, car_id=series_id,
                                   brand="测试", series="测试系列")
        (tmp_path / "target_manifest.json").write_text(json.dumps(manifest), "utf8")
        return hashlib.sha256(data).hexdigest()

    columns = {"车款ID": ["123", "456"], "车型名称": ["测试 2026款 A", "测试 2026款 B"],
               "年款": ["2026", "2026"], "厂商指导价(元)": ["17万", "18.1万"],
               "摄像头数量": ["11个", "待查|5|11"], "超声波雷达数量": ["3个", "○ 6个"],
               "车外摄像头数量": ["9个", "4个"], "毫米波雷达数量": ["待查", "3个"]}
    digest = save("999", columns)
    result = archived_sensor_counts(tmp_path, {"123", "456"})
    assert result["123"]["counts"] == {"摄像头数量": "11", "超声波雷达数量": "3"}
    assert result["123"]["sha256"] == digest
    assert result["456"]["counts"] == {"毫米波雷达数量": "3"}
    assert not archived_sensor_counts(tmp_path, {"789"})
    save("888", columns)
    assert not archived_sensor_counts(tmp_path, {"123"})
    save("888", {**columns, "车款ID": ["123"]})
    with pytest.raises(ValueError, match="lengths"):
        archived_sensor_counts(tmp_path, {"123"})


def test_unselected_numeric_labels_are_not_specs_and_mixed_selections_are_not_blankets():
    from scripts.market_updates import unknown_sensor_choices
    from scripts.merge_data import normalize_attribute_keys

    choices = {"摄像头数量": "待查", "摄像头数量 - 5": "待查",
               "摄像头数量 - 7": "待查", "摄像头数量 - 9": "-"}
    assert unknown_sensor_choices(choices) == {"摄像头数量": ["5", "7"]}
    for patch in ({"摄像头数量": "5"}, {"摄像头数量(个)": "7"}, {"摄像头数量 - 7": "●"},
                  {"摄像头数量 - 9": "○ 800元"}, {"摄像头数量 - 9": "未知"},
                  {"摄像头数量 - 100": "待查"}, {"摄像头数量 - 前视": "待查"}):
        assert not unknown_sensor_choices({**choices, **patch})
    for mark in ["待查", "—", "未标明", "暂无价格", "1", "旧记录", "待查|-", "未配备", "○|●"]:
        assert "摄像头数量" not in normalize_attribute_keys([{"摄像头数量 - 5": mark}])[0]
    typed = normalize_attribute_keys([{"毫米波雷达数量 - 3": "●", "毫米波雷达数量 - 5": "○ 800元"}])[0]
    assert typed["毫米波雷达数量"] == "3|○ 5"


def test_equal_msrp_encodings_bind_one_observation_but_distinct_prices_do_not(tmp_path):
    from scripts.market_updates import unambiguous_guide_price, update

    assert unambiguous_guide_price("186.8万|186.80万") == "186.8万"
    assert unambiguous_guide_price("10.000万|10万") == "10万"
    for malformed in ["0万", "01万", "10万起", "10万|10.0001万", "10万|", "10万|待查", "10万|20万",
                      "1.2万|12万", "请咨询", 12]:
        assert unambiguous_guide_price(malformed) is None
    tag = "aws-raw-20261214T081921Z"
    raw = tmp_path / "dcd.json"
    car = {"品牌": "示例", "车系": "测试", "年款": "2024", "车型名称": "GT",
           "摄像头数量": "待查", "摄像头数量 - 2": "待查", "摄像头数量 - 5": "待查"}
    raw.write_text(json.dumps([{**car, "懂车帝车型ID": "111", "官方指导价": "199.8万|199.80万"},
                               {**car, "懂车帝车型ID": "222", "官方指导价": "199.8万|199.81万"}]), "utf8")
    pack(tmp_path / tag, tag, "b"*40, {"dongchedi": raw})
    history = {}
    update(history, tmp_path / tag, tag)
    key = "懂车帝|111|示例|测试|2024"
    assert history[key]["unselected"] == [tag, "GT", "199.8万", {"摄像头数量": ["2", "5"]}]
    assert not history.get("懂车帝|222|示例|测试|2024", {}).get("unselected")
    history[key]["unselected"][2] = "199.80万"
    update(history, tmp_path / tag, tag)
    history[key]["unselected"][2] = "199.81万"
    with pytest.raises(ValueError, match="inconsistent unselected"):
        update(history, tmp_path / tag, tag)


def test_range_cycle_proof_requires_explicit_units_distinct_cycles_and_one_trim(tmp_path):
    from scripts.market_updates import declared_range_cycles, update

    raw = {"CLTC纯电续航里程_km_": "302.00", "WLTC纯电续航(km)": "210km", "纯电续航(km)": "302|210",
           "CLTC综合续航(km)": "1339", "实测纯电续航(km)": "192"}
    assert declared_range_cycles(raw) == {"CLTC": "302", "WLTC": "210"}
    for delta in [{"CLTC纯电续航[km]": "301"}, {"WLTC纯电续航(km)": "210|211"},
                  {"WLTC纯电续航(km)": "302"}, {"CLTC纯电续航里程_km_": "999.0"},
                  {"WLTC纯电续航(km)": "待查"}]:
        assert not declared_range_cycles({**raw, **delta})
    tag = "aws-raw-20261215T103247Z"
    row = {**raw, "品牌": "甲", "车系": "系列乙", "年款": "2025", "车系ID": "8800", "车款ID": "71101",
           "车型名称": "系列乙 2025款 增程 智享版", "厂商指导价_元_": "20.00万", "能源类型": "增程式"}
    source = tmp_path / "data.json"
    source.write_text(json.dumps([row, {**row, "车款ID": "71102", "官方指导价": "22万"}]), "utf8")
    pack(tmp_path / tag, tag, "a"*40, {"autohome": source})
    result = update({}, tmp_path / tag, tag)
    entry = result["汽车之家|71101|甲|系列乙|2025"]
    assert entry["rangeCycles"] == [entry["trimIdentity"], "增程式", {"CLTC": "302", "WLTC": "210"}]
    assert "rangeCycles" not in result.get("汽车之家|71102|甲|系列乙|2025", {})
    entry["rangeCycles"][2]["CLTC"] = "300"
    with pytest.raises(ValueError, match="inconsistent range cycles"):
        update(result, tmp_path / tag, tag)


def test_daily_counts_preserve_the_matching_version_timestamp_and_source_digest(tmp_path):
    from scripts.market_updates import update

    key = "汽车之家|12347|甲牌|车系甲|2025"
    raw = tmp_path / "source.json"
    base = {"品牌": "甲牌", "车系": "车系甲", "车系ID": "2345", "车款ID": "12347", "年款": 2025,
            "车型名称": "车系甲 2025款 纪念版", "厂商指导价_元_": "21.8万|21.80万", "摄像头数量": "5个"}
    tag = "aws-raw-20261209T051500Z"
    raw.write_text(json.dumps([base]), "utf8")
    pack(tmp_path / tag, tag, "b"*40, {"autohome": raw})
    result = update({}, tmp_path / tag, tag)
    digest = hashlib.sha256((tmp_path / tag / "autoHome_aws.json").read_bytes()).hexdigest()
    assert result[key]["trimIdentity"] == [tag, "2345", "2025款 纪念版", "21.8万", digest]
    assert result[key]["trimReadings"]["摄像头数量"] == [tag, "5", []]
    result[key]["trimIdentity"][2] = "2025款 纪念版+"
    with pytest.raises(ValueError, match="trim identity"):
        update(result, tmp_path / tag, tag)


def test_incomplete_provider_metadata_cannot_lend_an_identity_to_a_different_trim():
    from scripts.market_updates import autohome_trim_identity

    base = {"车系": "车系甲", "车系ID": "2345", "车型名称": "车系甲 2025款 纪念版", "厂商指导价_元_": "20万"}
    for wrong in [{"车型名称": "2024款 纪念版"}, {"车型名称": "2025款 两驱|四驱"},
                  {"车系ID": "-"}, {"官方指导价": "21万"}, {"厂商指导价_元_": "20万元起"}]:
        assert autohome_trim_identity({**base, **wrong}, "2025", "aws-raw-20261209T041500Z", "a"*64) is None


def test_dimensions_in_year_evidence_are_specific_and_nonconflicting():
    from scripts.build_equipment_snapshot import trim_anchors

    fields = [["能源类型", "纯电动", []], ["轴距(mm)", "2830", []], ["长*宽*高(mm)", "4890*1810*1660", []],
              ["整备质量(kg)", "1720", []], ["整备质量(kg)", "1760", []], ["后轮距(mm)", "1680", []]]
    assert trim_anchors(fields) == {"长(mm)": "4890", "轴距(mm)": "2830", "能源类型": "纯电动"}


def test_year_tables_bind_complete_responses_and_preserve_grades_and_sensor_scopes():
    from scripts.build_equipment_snapshot import historical_trim_tables

    index = {"900": dict(brand="测试", series="甲", car_id="900", target_type="current")}
    record = dict(id="900", series="甲", actual="甲", year="2024", sha256="a"*64,
                  at=1797716210, status=200, found=1,
                  trims=[["345", "2024款 Max", "21.30万", [
                      ["摄像头数量", None, [["5个", "●"], ["7个", "○"]]],
                      ["车外摄像头数量", None, [["4个", "●"]]],
                      ["车内摄像头数量", None, []],
                      ["毫米波雷达数量", None, [["3个", "○"]]],
                      ["扬声器数量", None, [["14喇叭", "○"], ["8喇叭", "●"]]],
                      ["超声波雷达数量", None, [["12个", "●"], ["6个", "●"]]],
                  ]]])
    table, = historical_trim_tables([record], index)
    assert table["trims"][0]["counts"] == {"摄像头数量": ["5", "7"], "车外摄像头数量": ["4"],
                                         "扬声器数量": ["8", "14"]}
    for changes in [dict(found=2), dict(actual="乙"), dict(status=403), dict(sha256="invalid"), dict(year="2025")]:
        with pytest.raises(ValueError):
            historical_trim_tables([{**record, **changes}], index)
    with pytest.raises(ValueError):
        historical_trim_tables([record, record], index)


def test_unknown_list_manifest_requires_verified_unique_dongchedi_identity(tmp_path):
    from scripts.build_equipment_snapshot import selected_readings
    from scripts.market_updates import update

    key = "懂车帝|88442|示例|甲|2026"
    source = tmp_path / "source.json"
    data = {"懂车帝车型ID": "88442", "品牌": "示例", "车系": "甲", "车型名称": "高配",
            "年款": "2026款", "价格": "19.99万", "毫米波雷达数量": "待查",
            "毫米波雷达数量 - 5": "待查", "毫米波雷达数量 - 3": "待查"}
    history, paths = {}, []
    for stamp, rows in [("20261208", [data]), ("20261209", [data, data])]:
        source.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf8")
        path = tmp_path / ("aws-raw-" + stamp + "T090000Z")
        pack(path, path.name, "b" * 40, {"dongchedi": source})
        update(history, path, path.name)
        paths.append(path)
    assert "trimReadings" not in history[key]
    proof = [paths[0].name, "高配", "19.99万", {"毫米波雷达数量": ["3", "5"]}]
    assert history[key]["unselected"] == proof
    assert selected_readings(paths, {key: ["毫米波雷达数量"]})["unselected"][key] == proof
    assert "unselected" not in selected_readings(paths, {key: ["摄像头数量"]})
    (paths[0] / "dongchedi_aws.json").write_bytes(b"[]")
    with pytest.raises(ValueError):
        selected_readings(paths, {key: ["毫米波雷达数量"]})


def test_trim_readings_preserve_scopes_and_only_complete_graded_counts():
    from scripts.market_updates import trim_readings
    row = {"摄像头数量": "待查|6", "摄像头数量 - 1": "待查",
           "超声波雷达": "前4个/后4个|○ 前6个/后6个",
           "超声波雷达 - 前4个/后4个": "●", "超声波雷达 - 前6个/后6个": "○",
           "毫米波雷达数量(个)": "● 3个 / ○ 5个", "扬声器数量": "12喇叭",
           "车内摄像头": "1个", "环境感知摄像头": "3个", "环视摄像头": "4个",
           "备胎": "无备胎|○ 非全尺寸", "备胎 - 无备胎": "●", "备胎 - 非全尺寸": "○"}
    assert trim_readings(row) == {
        "摄像头数量": ["6", []], "超声波雷达数量": ["8", ["12"]],
        "毫米波雷达数量": ["3", ["5"]], "扬声器数量": ["12", []],
        "车内摄像头数量": ["1", []], "备胎": ["无备胎", ["非全尺寸"]],
    }
    for reading in ("后4个", "前4个/4个", "前2个/后4个/侧2个", "6|12", "○ 5", "●", "待查",
                    "前4个/后4个|12", "12个|○ 12个", "3个 / 5个", "○ 暂无价格", "5元"):
        assert not trim_readings({"超声波雷达": reading}), reading
    assert not trim_readings({"毫米波雷达数量": "3", "毫米波雷达数量(个)": "5"})
    assert not trim_readings({"激光雷达": "192线", "摄像头数量 - 5": "待查", "备胎": "●"})
    assert trim_readings({"备胎规格": "无", "车内摄像头数量": 0}) == {
        "备胎": ["无备胎", []], "车内摄像头数量": ["0", []]}


def test_verified_trim_readings_keep_latest_native_owner_and_backfill_only_selected(tmp_path):
    from scripts.build_equipment_snapshot import selected_readings
    from scripts.market_updates import update

    key = "汽车之家|81536|甲|车系|2026"
    base = {"品牌": "甲", "车系": "车系", "年款": "2026", "车型名称": "2026款 Max",
            "车款ID": "81536", "毫米波雷达数量": "3个", "超声波雷达数量": "8个"}
    store = {}
    paths = []
    for stamp, rows in [
        ("20261216", [dict(base, 毫米波雷达数量="● 5个|○ 7个")]),
        ("20261215", [base]), ("20261217", [base, base]),
    ]:
        source = tmp_path / (stamp + ".json")
        source.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf8")
        path = tmp_path / ("aws-raw-" + stamp + "T090000Z")
        pack(path, path.name, "b" * 40, {"autohome": source})
        update(store, path, path.name)
        paths.append(path)
    record = [paths[0].name, "5", ["7"]]
    assert store[key]["trimReadings"]["毫米波雷达数量"] == record
    evidence = selected_readings(paths, {key: ["毫米波雷达数量"]})
    assert evidence["records"] == {key: {"毫米波雷达数量": record}}
    assert evidence["manifests"] == {paths[0].name: hashlib.sha256(
        (paths[0] / "aws-raw-manifest.json").read_bytes()).hexdigest()}
    with pytest.raises(ValueError, match="duplicate batch"):
        selected_readings([paths[0], paths[0]], {key: ["毫米波雷达数量"]})


def test_option_marks_survive_wide_row_fold_and_sparse_observation_update(tmp_path):
    from scripts.merge_data import normalize_attribute_keys, norm_rows

    sample = {"品牌": "示例", "车系": "一号", "懂车帝车型ID": "77660", "车型名称": "科技版", "年款": "2026",
              "辅助驾驶级别": "L1|L2", "辅助驾驶级别 - L1级": "●", "辅助驾驶级别 - L2级": "○",
              "电池温度管理": "●", "电池温度管理 - 液态冷却": "●", "电池温度管理 - 低温加热": "选装"}
    raw = tmp_path / "sample.json"
    raw.write_text(json.dumps([sample]), encoding="utf8")
    root = tmp_path / "source"
    tag = "aws-raw-20261214T010101Z"
    pack(root, tag, "a"*40, {"dongchedi": raw})
    history = {}
    update(history, root, tag)
    evidence = history["懂车帝|77660|示例|一号|2026"]["equipment"]
    assert evidence["辅助驾驶级别"] == [tag, ["L1级"], ["L2级"]]
    assert evidence["电池温度管理"] == [tag, ["液态冷却"], ["低温加热"]]
    folded = norm_rows(normalize_attribute_keys([dict(sample)]), "懂车帝")[0]
    assert folded["辅助驾驶级别"] == "● L1|○ L2"
    assert folded["电池温度管理"] == "● 液态冷却|○ 低温加热"
    assert equipment_groups(folded)["电池温度管理"] == [["液态冷却"], ["低温加热"]]
    assert equipment_groups({"电池温度管理": "液冷 / ○ 低温加热"}) == {"电池温度管理": [[], ["低温加热"]]}
    assert not equipment_groups({"辅助驾驶级别": "L1/L2", "电池温度管理": "●"})


def test_one_field_option_lists_require_named_explicit_status_for_every_value():
    assert equipment_groups({"前轮胎规格": "● 225/50 R18|○ 245/45 R19",
                             "后轮胎规格": "225/50 R18 / 245/45 R19",
                             "摄像头数量": "● 5个 / ○ 11个", "毫米波雷达数量": "3|5",
                             "车内摄像头数量": "○ 1个|● 1个"}) == {
        "前轮胎规格": [["225/50 R18"], ["245/45 R19"]],
        "摄像头数量": [["5个"], ["11个"]],
    }



def test_refresh_is_verified_sparse_ordered_and_excludes_hardware(tmp_path):
    key = "汽车之家|73111|测试|甲|2027"
    base = {"车款ID": "73111", "品牌": "测试", "车系": "甲", "车型名称": "2027款 Max", "年款": "2027款"}
    data = {}

    def ingest(stamp, **facts):
        tag = "aws-raw-" + stamp + "Z"
        raw = tmp_path / "input.json"
        raw.write_text(json.dumps([{**base, **facts}]), encoding="utf8")
        root = tmp_path / stamp
        pack(root, tag, "a" * 40, {"autohome": raw})
        update(data, root, tag)
        return root

    ingest("20261210T201500", 经销商报价="20万", 辅助驾驶芯片="X", 哨兵模式_千里眼="○")
    assert data[key][PRICE][0] == "2026-12-11"
    assert "辅助驾驶芯片" not in data[key]
    ingest("20261212T010000", 经销商报价="0.0万", 哨兵模式_千里眼="●")
    ingest("20261209T010000", 经销商报价="11万", 哨兵模式_千里眼="不支持")
    assert data[key][PRICE][-1] == "20万"
    assert data[key]["哨兵模式/千里眼"][-1] == "●"
    last = ingest("20261213T010000", 经销商报价="18万起", 哨兵模式_千里眼="-", 辅助驾驶路段="○城市路段", 高速辅助驾驶="●")
    assert data[key][PRICE][-1] == "18万起"
    assert data[key]["哨兵模式/千里眼"][0] == "2026-12-12"
    assert data[key]["辅助驾驶路段"][-1] == "○城市路段"
    assert data[key]["高速辅助驾驶"][-1] == "●"
    (last / "autoHome_aws.json").write_bytes(b"[]")
    with pytest.raises(ValueError):
        update(data, last, "aws-raw-20261213T010000Z")


def test_equipment_snapshot_and_later_verified_batch_preserve_markers(tmp_path):
    from scripts.build_equipment_snapshot import build
    from scripts.market_updates import equipment_groups

    data = {}
    key = "懂车帝|321|测试|甲|2026"
    row = {"车系": "甲", "品牌": "测试", "年款": "2026", "车型名称": "测试款", "懂车帝车型ID": "321",
           "巡航系统 - 定速巡航": "●", "巡航系统 - 全速自适应巡航": "○ 暂无价格",
           "巡航系统 - 自适应巡航": "○ 2500元", "巡航系统 - 车道居中": "待查",
           "座椅功能 - 通风": "● 通风", "座椅功能 - 按摩": "○ 2000元 按摩"}
    assert equipment_groups(row)["座椅功能"] == [["通风"], ["按摩"]]
    tags = ["aws-raw-20261211T000000Z", "aws-raw-20261212T000000Z"]
    for tag in tags:
        source = tmp_path / "source.json"
        source.write_text(json.dumps([row]), encoding="utf8")
        pack(tmp_path / tag, tag, "a" * 40, {"dongchedi": source})
        update(data, tmp_path / tag, tag)
        row["巡航系统 - 自适应巡航"] = "●"
    snapshot = build([tmp_path / tags[0]])
    indexes = snapshot["records"][key][tags[0]]
    assert ("巡航系统", ("定速巡航",), ("全速自适应巡航", "自适应巡航")) in [
        snapshot["patterns"][i] for i in indexes]
    update(data, tmp_path / tags[0], tags[0])
    assert data[key]["equipment"]["巡航系统"] == [tags[1], ["定速巡航", "自适应巡航"], ["全速自适应巡航"]]


def test_market_history_requires_manifest_binding(tmp_path):
    target = tmp_path / ASSET
    target.parent.mkdir()
    manifest = target.with_name("manifest.json")
    payload = b'[{"a": {}}]'
    target.write_bytes(payload)
    asset = {"path": ASSET, "sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload)}
    manifest.write_text(json.dumps({"files": {"additionalDataAssets": [asset]}}), encoding="utf8")
    assert previous(tmp_path) == {"a": {}}
    target.write_bytes(payload.replace(b"a", b"b"))
    with pytest.raises(ValueError, match="manifest"):
        previous(tmp_path)
