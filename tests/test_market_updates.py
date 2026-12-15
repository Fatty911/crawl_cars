import hashlib
import json

import pytest

from scripts.aws_raw_bundle import pack
from scripts.market_updates import ASSET, PRICE, equipment_groups, previous, update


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
