"""Condition evidence must refer to one model and a specific capability."""
import json
from scripts import condition_observations as obs
from scripts.cars_data_core import pack_sheets, unpack_sheets


def test_a_mirror_group_is_not_a_memory_switch():
    from scripts import merge_data

    assert merge_data.norm("外后视镜功能") == "外后视镜功能"
    assert merge_data.normalize_audited_publish_header("外后视镜功能") == "外后视镜功能"
    assert not merge_data.header_alias_lookup("外后视镜功能")
    assert merge_data.norm("后视镜记忆") == "外后视镜记忆"
    assert not obs.capture_wide({"外后视镜功能": "●|加热|电动调节"})
    assert obs.capture_wide({"外后视镜功能 - 后视镜记忆": "○"}) == {"外后视镜功能": "○后视镜记忆"}


def test_precise_actions_and_grades_only():
    result = obs.capture_wide({
        "手机APP远程功能": "●",
        "远程控制功能 - 车辆启动": "○ 800元",
        "远程控制功能 - 车门控制": "标配",
        "感应雨刷功能 - 雨量感应式": "○ 暂无价格",
        "遥控钥匙类型": "遥控钥匙|○ UWB数字钥匙|手表蓝牙",
        "自动头灯": "待开通", "热泵空调": "-", "后视镜记忆": "支持",
        "前排座椅功能 - 记忆": "●",
        "转向类型": "电动助力", "整备质量(kg)": "1530", "其他": "车辆启动",
        "销售说明": "赠送远程启动", "胎压显示": "●", "手机蓝牙钥匙": "○",
    })
    assert result == {
        "手机App远程控制": "○车辆启动|●车门控制", "感应雨刷方式": "○雨量感应式",
        "蓝牙/数字钥匙": "○UWB数字钥匙", "前排座椅功能": "●记忆",
        "外后视镜记忆": "支持", "胎压显示": "●", "手机蓝牙钥匙": "○",
    }
    assert obs.capture_wide({"远程启动": "○", "发动机远程启动": "未配备"}) == {"远程启动": "○|×"}
    assert not obs.capture_wide({"手机App远程控制": "●", "钥匙类型": "●", "感应雨刷方式": "●",
                                 "自动大灯": "●升级包", "远程启动": "●|https://example.com" * 50})


def test_independent_source_record_and_prior_day_are_both_preserved():
    newer = {"version": 1, "observedOn": "2026-05-03", "records": [{"source": "汽车之家", "id": "1"}]}
    prior = {"observedOn": "2026-05-01", "records": [
        {"source": "汽车之家", "id": "1", "values": {"远程启动": "×"}},
        {"source": "太平洋汽车", "id": "1", "values": {"远程启动": "○"}},
        {"source": "太平洋汽车", "id": "2"},
    ]}
    merged = obs.combine(newer, prior, {("太平洋汽车", "2")})
    assert len(merged["records"]) == 2
    assert merged["records"][0] == newer["records"][0]
    assert merged["records"][1]["day"] == "2026-05-01"
    assert "day" not in prior["records"][1]
    options = dict(max_bytes=obs.SIZE, max_compressed=1500000)
    assert unpack_sheets(pack_sheets(merged, **options), **options) == merged


def test_dcd_public_snapshot_only_for_requested_trim():
    data = dict(car_id=11, series_id=4, series_name="测试", car_year="2026", car_name="标准", official_price="15万",
                info={"remote": {"value": "●"}, "lock": {"value": "● 车门控制"},
                      "app": {"value": "○ 车辆启动"}, "other": {"value": "○ 广告"}})
    properties = [dict(text="远程启动", key="remote"),
                  dict(text="远程控制", key="ctrl", sub_list=[
                      dict(key="app", text="车辆启动"), dict(key="lock", text="车门控制"), dict(key="other", text="广告")])]
    body = json.dumps(dict(status="success", data=dict(car_info=[data], properties=properties))).encode()
    assert not list(obs._entries("dc", "83", None, body, {}, set()))
    [rec] = obs._entries("dc", "11", None, body, {}, set())
    assert rec[1] == "11"
    assert rec[6] == {"远程启动": "●", "手机App远程控制": "○车辆启动|●车门控制"}
