from unittest import mock

import importlib.util
import hashlib
import json
import sys
from pathlib import Path


def listed(row):
    row = dict(row)
    row.setdefault("官方指导价", "12.98万")
    row.setdefault("上市时间", "2026-01-01")
    return row


ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

SCRIPT = ROOT / "scripts" / "prepare_pages_payload.py"
SPEC = importlib.util.spec_from_file_location("prepare_pages_payload", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(MODULE)


def test_safe_v2_policy_matches_authoritative_identity_manifest():
    policy_path = ROOT / "config" / "safe_v2_absorption_manifest.json"
    policy = json.loads(policy_path.read_text(encoding="utf-8"))
    identities = {
        (item["brand"], item["series"], item["model"], item["year"])
        for item in policy["allowed_identities"]
    }
    assert policy["schema"] == "safe-v2-absorption-policy-v1"
    assert len(identities) == policy["expected"]["existing_multi_unique_absorb_candidate"]
    assert len(policy.get("approved_components", [])) == policy["expected"].get("approved_components", 0)
    assert len(policy["permanent_negative_component_ids"]) == 6

    authoritative = Path("/work/target_user_single_manifest.json")
    if authoritative.exists():
        payload = authoritative.read_bytes()
        assert len(payload) == policy["source_manifest"]["bytes"]
        assert hashlib.sha256(payload).hexdigest() == policy["source_manifest"]["sha256"]
        manifest = json.loads(payload)
        expected = {
            (
                row["exact_identity_fields"]["brand"],
                row["exact_identity_fields"]["series"],
                row["exact_identity_fields"]["model"],
                row["exact_identity_fields"]["year"],
            )
            for row in manifest["vehicles"]
            if row.get("classification") == "existing_multi_unique_absorb_candidate"
        }
        assert identities == expected


def test_prepare_rows_keeps_recent_sparse_rows_and_meaningful_zeroes():
    rows = [
        listed({"品牌": "甲", "车型名称": "旧车 2021款", "年款": "2021", "远程启动": "标配"}),
        listed({"品牌": "甲", "车型名称": "新车 2024款", "年款": "", "远程启动": "-", "气囊数": 0}),
        listed({"品牌": "甲", "车型名称": "无年款", "年款": "-", "数据来源": "仅懂车帝"}),
        {"品牌": "乙", "车系": "乙车系", "车型名称": "易车无年款", "年款": "-", "数据来源": "仅易车", "配置A": "-"},
        listed({"品牌": "乙", "车系": "乙车系", "车型名称": "易车旧款", "年款": "2021", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"}),
        listed({"品牌": "乙", "车系": "乙车系", "车型名称": "易车新款 2026款", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001", "配置A": "有"}),
    ]

    assert MODULE.prepare_rows(rows, 2022) == [
        listed({"品牌": "乙", "车系": "乙车系", "车型名称": "易车新款 2026款", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001", "配置A": "有"}),
    ]


def test_main_supports_atomic_in_place_compaction(tmp_path, monkeypatch):
    payload = tmp_path / "latest.json"
    payload.write_text(
        json.dumps(
            [
                listed({"品牌": "甲", "车型名称": "甲 2022款", "年款": "2022", "配置A": "-", "配置B": "有"}),
                listed({"品牌": "乙", "车型名称": "乙 2021款", "年款": "2021", "配置B": "有"}),
            ],
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    before = payload.stat().st_size
    monkeypatch.setattr(
        "sys.argv",
        [str(SCRIPT), "--input", str(payload), "--output", str(payload), "--min-year", "2022"],
    )

    assert MODULE.main() == 0
    assert json.loads(payload.read_text(encoding="utf-8")) == [
        listed({"品牌": "甲", "车型名称": "甲 2022款", "年款": "2022", "配置B": "有"})
    ]
    assert payload.stat().st_size < before


def test_prepare_rows_rejects_blank_brand_and_model():
    rows = [
        listed({"品牌": " ", "车型名称": "A 2026款", "年款": "2026"}),
        listed({"品牌": "甲", "车型名称": "-", "年款": "2026"}),
        listed({"品牌": "甲", "车型名称": "A 2026款", "年款": "2026"}),
    ]
    assert MODULE.prepare_rows(rows, 2022) == [rows[2]]


def test_yiche_verified_latin_names_survive_merge_and_pages():
    from scripts import prepare_debug_merge_inputs as debug

    for brand, series, slug in (
        ("特斯拉", "Model Y", "modely-6224"), ("兰博基尼", "Urus", "urus"),
        ("MG", "MG7", "mingjue7"), ("smart", "精灵#1", "jingling1"),
        ("大众", "ID.4 X", "id4x"), ("MINI", "MINI", "mini"),
    ):
        row = listed({"品牌": brand, "车系": series, "车型名称": "26款 在售版",
                      "年款": "2026", "车款ID": "186270", "易车车型ID": "186270",
                      "数据来源": "仅易车", "易车上市状态": "approved",
                      "易车车型链接": f"https://car.yiche.com/{slug}/m186270/peizhi/"})
        assert debug.merge_identity_invalid_reason(row) == "", (brand, series)
        assert MODULE.prepare_rows([row], 2022) == [row], (brand, series)


def test_yiche_latin_exception_requires_strict_trim_evidence():
    from scripts import prepare_debug_merge_inputs as debug

    link = "https://car.yiche.com/modely-6224/m186270/peizhi/"
    row = listed({"品牌": "特斯拉", "车系": "Model Y", "车型名称": "26款 在售版",
                  "年款": "2026", "车款ID": "186270", "易车车型ID": "186270",
                  "数据来源": "仅易车", "易车上市状态": "approved", "易车车型链接": link})
    for changes in (
        {"车系": "modely-6224"}, {"车系": "modely"}, {"车系": "UNKNOWN"}, {"车系": "-"},
        {"品牌": "brand_6224"}, {"品牌": "Unknown"}, {"品牌": "tesila"}, {"品牌": "N/A"},
        {"易车上市状态": "unapproved"}, {"车款ID": "186271"}, {"易车车型ID": "186271"},
        {"易车车型链接": ""}, {"易车车型链接": link.replace("186270", "186271")},
        {"易车车型链接": link.replace("car.yiche.com", "car.yiche.com.example.org")},
        {"易车车型链接": link.replace("modely-6224", "serial-6224")},
        {"易车车型链接": link.replace("modely-6224", "article")},
        {"易车车型链接": link + "?bad"}, {"年款": ""}, {"上市时间": "2999-01-01"},
    ):
        assert not MODULE.prepare_rows([dict(row, **changes)], 2022), changes
    assert debug.merge_identity_invalid_reason(dict(row, 品牌="MG", 易车车型链接=""))
    assert debug.merge_identity_invalid_reason(dict(row, 品牌="MG", 数据来源="仅汽车之家"))
    merged = dict(row, 数据来源="易车+懂车帝", 车款ID="555")
    assert MODULE.yiche_latin_identity_verified(merged)
    assert not MODULE.yiche_latin_identity_verified(dict(merged, 易车车型ID="", 车款ID="186270"))
    assert not MODULE.yiche_latin_identity_verified(dict(merged, 车款ID_易车="555"))


def test_prepare_rows_rejects_dirty_yiche_identity_and_status():
    rows = [
        {"品牌": "特斯拉", "车系": "modely-6224", "车型名称": "Model Y 2026款", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"},
        {"品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y 2026款", "年款": "", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"},
        {"品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y 2026款", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "unapproved"},
        listed({"品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y 2026款", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"}),
    ]
    assert MODULE.prepare_rows(rows, 2022) == [rows[-1]]


def test_prepare_rows_rejects_dirty_yiche_rows():
    rows = [
        {"品牌": "凯迪拉克", "车系": "vistiq-11581", "车型名称": "2026款 豪华版", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"},
        {"品牌": "凯迪拉克", "车系": "凯威德", "车型名称": "2026款 基本型", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "unapproved"},
        listed({"品牌": "凯迪拉克", "车系": "凯威德", "车型名称": "2026款 豪华版", "年款": "2026", "数据来源": "仅易车", "易车上市状态": "approved", "车款ID": "1001"}),
    ]
    assert MODULE.prepare_rows(rows, 2022) == [rows[2]]


def test_prepare_rows_requires_autohome_numeric_car_id():
    valid = listed({
        "数据来源": "仅汽车之家",
        "品牌": "甲",
        "车系": "甲车系",
        "车系ID": "100",
        "车型名称": "甲 2026款 Pro",
        "年款": "2026",
        "车款ID": "54529",
    })
    missing_id = dict(valid)
    missing_id.pop("车款ID")
    dirty_id = dict(valid, 车款ID="abc")
    assert MODULE.prepare_rows([missing_id, dirty_id, valid], 2022) == [valid]


def test_prepare_rows_rejects_autohome_slug_series():
    rows = [
        listed({
            "数据来源": "仅汽车之家",
            "品牌": "甲",
            "车系": "modely-6224",
            "车型名称": "甲 2026款 Pro",
            "年款": "2026",
            "车款ID": "54529",
        })
    ]
    assert MODULE.prepare_rows(rows, 2022) == []


def test_prepare_rows_keeps_autohome_latin_commercial_series():
    model3 = listed({
        "数据来源": "仅汽车之家",
        "品牌": "特斯拉",
        "车系": "Model 3",
        "车系ID": "5346",
        "车型名称": "2022款 后轮驱动版",
        "年款": "2022",
        "车款ID": "54529",
    })
    ds9 = listed({
        "数据来源": "仅汽车之家",
        "品牌": "雪铁龙",
        "车系": "DS 9",
        "车系ID": "5001",
        "车型名称": "2024款 歌剧院版",
        "年款": "2024",
        "车款ID": "60001",
    })
    mini = listed({
        "数据来源": "仅汽车之家",
        "品牌": "宝马",
        "车系": "MINI",
        "车系ID": "5002",
        "车型名称": "2024款 Cooper",
        "年款": "2024",
        "车款ID": "60002",
    })
    invalid = [
        dict(model3, 车系="modely-6224", 车款ID="60003"),
        dict(model3, 车系="", 车款ID="60004"),
        dict(model3, 年款="", 车款ID="60005"),
        dict(model3, 车款ID=""),
        dict(model3, 车款ID="abc"),
    ]

    assert MODULE.prepare_rows(invalid + [model3, ds9, mini], 2022) == [model3, ds9, mini]


def test_prepare_rows_normalizes_official_price_by_source_priority():
    autohome = listed({"数据来源": "仅汽车之家", "品牌": "特斯拉", "车系": "Model 3", "车型名称": "2022款 后轮驱动版", "年款": "2022", "车款ID": "54529", "官方指导价": "", "厂商指导价_元_": "265900"})
    yiche = listed({"数据来源": "仅易车", "品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "2026款 后轮驱动版", "年款": "2026", "车款ID": "1901", "易车上市状态": "approved", "官方指导价": "-", "价格": "26.35万", "城市参考价": "25.00万"})
    dcd = listed({"数据来源": "仅懂车帝", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "官方指导价": "18.88万"})
    prepared = MODULE.prepare_rows([autohome, yiche, dcd], 2022)
    assert [row["官方指导价"] for row in prepared] == ["265900", "26.35万", "18.88万"]


def test_prepare_rows_rejects_missing_or_placeholder_price_without_dealer_fallback():
    base = listed({"数据来源": "仅易车", "品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "2026款 后轮驱动版", "年款": "2026", "车款ID": "1901", "易车上市状态": "approved", "官方指导价": "", "价格": "暂无报价", "城市参考价": "25.00万"})
    assert MODULE.prepare_rows([base, dict(base, 价格=""), dict(base, 价格="--")], 2022) == []


def test_prepare_rows_rejects_blank_listing_time_accepts_combined_past_and_rejects_future():
    base = {"数据来源": "仅懂车帝", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "官方指导价": "18.88万"}
    blank = dict(base, 上市时间="")
    combined = dict(base, 上市时间="汽车之家:2026-04-16|懂车帝:2026.04")
    future = dict(base, 上市时间="2099-01-01")
    assert MODULE.prepare_rows([blank, combined, future], 2022) == [
        dict(combined, 上市时间="懂车帝:2026.04")
    ]


def test_prepare_rows_normalizes_audited_headers_without_losing_conflicts_or_acceleration_scope():
    row = listed({
        "数据来源": "仅懂车帝",
        "品牌": "甲",
        "车系": "甲车系",
        "车型名称": "甲 2026款",
        "年款": "2026",
        " 能源类型 ": "纯电动",
        "燃料形式": "增程式",
        "轴距[mm]": "2800",
        "轴距_mm_": "2810",
        "电能当量燃料消耗量[L/100km]": "1.20",
        "电能当量燃料消耗量_L_100km_": "1.25",
        "官方0-100km/h加速[s]": "7.0",
        "官方0-50km_h加速_s_": "3.5",
        "官方0—50Km/h加速时间(s)": "3.6",
    })

    prepared = MODULE.prepare_rows([row], 2022)

    assert len(prepared) == 1
    normalized = prepared[0]
    assert normalized["能源类型"] == "纯电动|增程式"
    assert normalized["轴距(mm)"] == "2800|2810"
    assert normalized["电能当量燃料消耗量(L/100km)"] == "1.20|1.25"
    assert normalized["百公里加速(s)"] == "7.0"
    assert normalized["官方0-50km/h加速(s)"] == "3.5|3.6"
    assert not any(key != key.strip() for key in normalized)
    assert "官方0-50km/h加速(s)" != "百公里加速(s)"


def test_prepare_rows_reports_price_and_listing_drop_stats():
    base = {"数据来源": "仅懂车帝", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026"}
    rows = [
        dict(base, 官方指导价="暂无报价", 上市时间="2026-01-01"),
        dict(base, 官方指导价="12.98万", 上市时间=""),
        dict(base, 官方指导价="12.98万", 上市时间="2099-01-01"),
        dict(base, 车型名称="2.3T 1966标准版", 年款="2025|25", 官方指导价="38.66万", 上市时间="2025.09"),
        dict(base, 官方指导价="12.98万", 上市时间="汽车之家:2026-04-16|懂车帝:2026.04"),
    ]
    prepared, stats = MODULE.prepare_rows_with_stats(rows, 2022)
    assert prepared == [dict(rows[-1], 上市时间="懂车帝:2026.04")]
    assert {key: stats[key] for key in (
        "droppedMissingOfficialPrice",
        "droppedMissingListingTime",
        "droppedFutureListingTime",
        "droppedInvalidYear",
        "fieldSourceContradictions",
        "retiredFieldSegmentsRemoved",
    )} == {
        "droppedMissingOfficialPrice": 1,
        "droppedMissingListingTime": 1,
        "droppedFutureListingTime": 1,
        "droppedInvalidYear": 1,
        "fieldSourceContradictions": 1,
        "retiredFieldSegmentsRemoved": 1,
    }


def component_row(source, name, *, model_id="", **fields):
    row = listed({
        "数据来源": source,
        "品牌": "本田",
        "车系": "皓影",
        "车型名称": name,
        "年款": "2026",
        "能源类型": "油电混合",
        "级别": "紧凑型SUV",
        "座位数(个)": "5",
        "驱动形式": "前置四驱",
        **fields,
    })
    if "汽车之家" in source:
        row.update({"车系ID": "5393", "车款ID": model_id or "77904"})
    elif "易车" in source:
        row.update({"车款ID": model_id or "189503", "易车上市状态": "approved"})
    else:
        row.update({"车系ID": "4079"})
    return row


def absorption_scope(rows):
    return {
        (
            str(row.get("品牌", "")).strip(),
            str(row.get("车系", "")).strip(),
            str(row.get("车型名称", "")).strip(),
            str(row.get("年款", "")).strip(),
        )
        for row in rows
        if len(MODULE.atomic_source_names(row.get("数据来源"))) == 1
    }


def prepare_v2(rows):
    return MODULE.prepare_rows(
        rows,
        2022,
        absorption_scope=absorption_scope(rows),
    )


def prepare_v2_with_stats(rows):
    return MODULE.prepare_rows_with_stats(
        rows,
        2022,
        absorption_scope=absorption_scope(rows),
    )


def test_candidate_search_starts_from_single_series_then_uses_full_universe():
    common = {"品牌": "测试品牌", "车系": "测试车系", "年款": "2026"}
    autohome = listed({**common, "数据来源": "仅汽车之家", "车型名称": "2026款 云游版"})
    dongchedi = listed({**common, "数据来源": "仅懂车帝", "车型名称": "星河版"})
    unrelated = listed({
        "数据来源": "仅易车",
        "品牌": "测试品牌",
        "车系": "其它车系",
        "车型名称": "无关版本",
        "年款": "2026",
        "易车上市状态": "approved",
    })

    report = MODULE.discover_single_source_candidates(
        [autohome, dongchedi, unrelated],
        limit=10,
    )

    assert report["method"] == "single-series-to-full-universe-v1"
    assert report["target_brand_series"] == 2
    assert report["candidate_count"] == 1
    candidate = report["candidates"][0]
    assert {tuple(member["sources"]) for member in candidate["members"]} == {
        ("汽车之家",),
        ("懂车帝",),
    }
    assert all(member["series"] != "其它车系" for member in candidate["members"])


def test_approved_component_manifest_only_annotates_exact_two_source_pair():
    common = {"品牌": "测试品牌", "车系": "测试车系", "年款": "2026"}
    autohome = listed({**common, "数据来源": "仅汽车之家", "车型名称": "2026款 云游版"})
    dongchedi = listed({**common, "数据来源": "仅懂车帝", "车型名称": "星河版"})
    members = sorted(
        [
            MODULE._manifest_member({"row": autohome, "sources": {"汽车之家"}}),
            MODULE._manifest_member({"row": dongchedi, "sources": {"懂车帝"}}),
        ],
        key=lambda item: tuple(item["sources"]),
    )
    component = {"candidate_id": "1" * 24, "members": members}

    prepared, stats = MODULE.annotate_safe_visible_components(
        [autohome, dongchedi],
        absorption_scope=set(),
        approved_components=[component],
    )

    assert {row["跨源归并ID"] for row in prepared} == {"visible-f-v3:" + "1" * 24}
    assert stats["visibleFApprovedComponents"] == 1
    assert MODULE.visible_card_stats(prepared)["visible_rate"] == 100.0


def test_safe_three_source_chain_gets_one_auditable_visible_component_id():
    dongchedi = component_row("仅懂车帝", "锐·混动 2.0L 四驱尊耀版")
    yiche = component_row("仅易车", "26款 e:HEV 2.0L 四驱锐·尊耀版")
    autohome = component_row("仅汽车之家", "皓影 2026款 e:HEV 四驱尊耀版")

    prepared, stats = MODULE.prepare_rows_with_stats([dongchedi, yiche, autohome], 2022)

    component_ids = {row["跨源归并ID"] for row in prepared}
    assert len(component_ids) == 1
    evidence = json.loads(prepared[0]["跨源归并证据"])
    assert evidence["schema"] == "visible-f-v1"
    assert evidence["sources"] == ["汽车之家", "懂车帝", "易车"]
    assert all("sources" not in member for member in evidence["members"])
    # 三个样例的指导价相同，三对都应保留同价加分和可追溯的来源。
    edges = evidence["edges"]
    assert len(edges) == 3
    assert all(edge["reasons"].count("same_price") == 1 for edge in edges)
    assert {frozenset((edge["left"], edge["right"])): edge["score"] for edge in edges} == {
        frozenset(("懂车帝", "易车")): 0.7775,
        frozenset(("懂车帝", "汽车之家")): 0.70,
        frozenset(("易车", "汽车之家")): 0.74,
    }
    assert [row["车型名称"] for row in prepared] == [
        dongchedi["车型名称"],
        yiche["车型名称"],
        autohome["车型名称"],
    ]
    assert [row.get("车款ID") for row in prepared] == [None, "189503", "77904"]
    assert stats["visibleFResolvedComponents"] == 1
    assert stats["visibleFResolvedRows"] == 3
    assert stats["visibleFThreeSourceComponents"] == 1


def test_safe_two_source_component_is_annotated_without_deleting_payload_rows():
    autohome = component_row("仅汽车之家", "皓影 2026款 e:HEV 四驱尊耀版")
    yiche = component_row("仅易车", "26款 e:HEV 2.0L 四驱锐·尊耀版")

    prepared, stats = MODULE.prepare_rows_with_stats([autohome, yiche], 2022)

    assert len(prepared) == 2
    assert prepared[0]["跨源归并ID"] == prepared[1]["跨源归并ID"]
    assert stats["visibleFTwoSourceComponents"] == 1


def test_existing_multi_absorbs_one_unique_duplicate_without_source_regression():
    existing_multi = component_row(
        "汽车之家+懂车帝",
        "皓影 2026款 Pro 四驱尊耀版",
        model_id="77904",
    )
    duplicate = component_row(
        "仅懂车帝",
        "26款 Pro 四驱尊耀版",
    )

    prepared, stats = prepare_v2_with_stats([existing_multi, duplicate])

    assert len(prepared) == 2
    assert len({row["跨源归并ID"] for row in prepared}) == 1
    evidence = json.loads(prepared[0]["跨源归并证据"])
    assert evidence["sources"] == ["汽车之家", "懂车帝"]
    assert {member["ids"].get("车款ID") for member in evidence["members"]} == {
        "77904",
        None,
    }
    assert stats["visibleFAbsorbedSingles"] == 1
    assert MODULE.visible_card_stats(prepared) == {
        "payload_rows": 2,
        "visible_rows": 1,
        "visible_single": 0,
        "visible_multi": 1,
        "visible_rate": 100.0,
    }


def test_existing_multi_absorption_generalizes_l90_and_avatr_identity_shapes():
    l90_multi = component_row(
        "汽车之家+懂车帝",
        "示例L 2026款 Pro 六座版",
        model_id="76215",
        **{"座位数(个)": "6"},
    )
    l90_duplicate = component_row(
        "仅懂车帝",
        "六座版 Pro",
        **{"座位数(个)": "6"},
    )
    avatr_multi = component_row(
        "汽车之家+懂车帝",
        "示例A 2026款 Elite 后驱增程版 39.05kWh",
        model_id="74558",
        能源类型="增程式",
        驱动形式="后置后驱",
        **{"电池能量(kWh)": "39.05"},
    )
    avatr_autohome_duplicate = dict(
        avatr_multi,
        数据来源="仅汽车之家",
        车型名称="示例A 2026款 Elite 增程版",
    )
    avatr_dongchedi_duplicate = component_row(
        "仅懂车帝",
        "Elite 后驱增程版 39.05kWh",
        能源类型="增程式",
        驱动形式="后置后驱",
        **{"电池能量(kWh)": "39.05"},
    )

    l90 = prepare_v2([l90_multi, l90_duplicate])
    avatr = prepare_v2(
        [avatr_multi, avatr_autohome_duplicate, avatr_dongchedi_duplicate]
    )

    assert len({row["跨源归并ID"] for row in l90}) == 1
    assert len({row["跨源归并ID"] for row in avatr}) == 1
    assert {row.get("车款ID") for row in avatr} == {"74558", None}


def test_canonical_series_alias_is_generic_and_fail_closed():
    autohome = component_row(
        "汽车之家+懂车帝",
        "示例XC 2026款 四驱超长续航 Core",
        model_id="75022",
        车系="示例XC插电式混动",
        能源类型="插电式混合动力",
    )
    dongchedi = component_row(
        "仅懂车帝",
        "四驱超长续航 Core",
        车系="示例XC",
        能源类型="插电式混合动力",
    )

    prepared = prepare_v2([autohome, dongchedi])
    assert len({row["跨源归并ID"] for row in prepared}) == 1

    not_suffix = prepare_v2(
        [autohome, dict(dongchedi, 车系="示例PHEV特别版")]
    )
    assert all("跨源归并ID" not in row for row in not_suffix)


def test_l60_shape_uses_battery_and_range_to_resolve_duplicate_source_graph():
    existing_60 = component_row(
        "汽车之家+懂车帝",
        "示例L 2026款 60kWh Pro",
        model_id="78172",
        能源类型="纯电动",
        驱动形式="后置后驱",
        **{"电池能量(kWh)": "60", "纯电续航(km)": "560"},
    )
    duplicate_60 = component_row(
        "仅懂车帝",
        "26款 60kWh Pro",
        能源类型="纯电动",
        驱动形式="后置后驱",
        **{"电池容量(kWh)": "60", "纯电续航(km)": "560"},
    )
    separate_85 = component_row(
        "仅汽车之家",
        "示例L 2026款 85kWh Pro",
        model_id="78171",
        能源类型="纯电动",
        驱动形式="后置后驱",
        **{"电池能量(kWh)": "85", "纯电续航(km)": "740"},
    )

    prepared = prepare_v2([existing_60, duplicate_60, separate_85])

    assert prepared[0]["跨源归并ID"] == prepared[1]["跨源归并ID"]
    assert "跨源归并ID" not in prepared[2]


def test_existing_accepted_ultra_plus_component_remains_valid():
    dongchedi = component_row(
        "仅懂车帝",
        "四驱 Ultra+",
        能源类型="纯电动",
        **{
            "电池容量(kWh)": "60",
            "纯电续航(km)": "525",
            "85kWh电池_1": "选装85kWh电池，CLTC综合续航700km",
        },
    )
    autohome = component_row(
        "仅汽车之家",
        "示例L 2026款 85kWh Ultra+",
        model_id="77966",
        能源类型="纯电动",
        **{"电池能量(kWh)": "85", "纯电续航(km)": "700"},
    )

    prepared = prepare_v2([dongchedi, autohome])

    assert prepared[0]["跨源归并ID"] == prepared[1]["跨源归并ID"]


def test_visible_component_conflicts_and_true_many_to_many_stay_fail_closed():
    base_left = component_row("仅汽车之家", "皓影 2026款 Pro 四驱版")
    conflict_cases = [
        (dict(base_left, 年款="2025", 车型名称="皓影 2025款 Pro 四驱版"), component_row("仅懂车帝", "Pro 四驱版")),
        (dict(base_left, 车型名称="皓影 2026款 Ultra 四驱版"), component_row("仅懂车帝", "基本型 四驱版")),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版"), component_row("仅懂车帝", "Max 四驱版")),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版"), component_row("仅懂车帝", "Plus 四驱版")),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版 5座", **{"座位数(个)": "5"}), component_row("仅懂车帝", "Pro 四驱版 6座", **{"座位数(个)": "6"})),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版 5座", **{"座位数(个)": "5"}), component_row("仅懂车帝", "Pro 四驱版 7座", **{"座位数(个)": "7"})),
        (dict(base_left, 驱动形式="前置四驱"), component_row("仅懂车帝", "Pro 两驱版", 驱动形式="两驱")),
        # 激光雷达用显式否定“无”（“-”会被 keep_value 裁成未填占位符，prepare/audit 均不按冲突处理）
        (dict(base_left, 激光雷达="支持"), component_row("仅懂车帝", "Pro 四驱版", 激光雷达="无")),
        (dict(base_left, 能源类型="纯电动"), component_row("仅懂车帝", "Pro 四驱版", 能源类型="汽油")),
        (dict(base_left, 级别="紧凑型SUV"), component_row("仅懂车帝", "Pro 四驱版", 级别="中型轿车")),
        (dict(base_left, 车体结构="承载式"), component_row("仅懂车帝", "Pro 四驱版", 车体结构="非承载式")),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版 73kWh"), component_row("仅懂车帝", "Pro 四驱版 66kWh")),
        (dict(base_left, 车型名称="皓影 2026款 Pro 四驱版 700km"), component_row("仅懂车帝", "Pro 四驱版 600km")),
    ]
    from scripts.audit_pages_payload import _annotation_violations

    for left, right in conflict_cases:
        with_id = MODULE.prepare_rows([left, right], 2022)
        assert all("跨源归并ID" not in row for row in with_id)
        _exp, missing, unsafe, mismatch, _stats = _annotation_violations(with_id)
        assert missing == set() and unsafe == set() and mismatch == set()

    right_a = component_row("仅懂车帝", "Pro 四驱版 智享")
    right_b = component_row("仅懂车帝", "Pro 四驱版 智领")
    ambiguous = MODULE.prepare_rows([base_left, right_a, right_b], 2022)
    assert all("跨源归并ID" not in row for row in ambiguous)


def test_prepare_and_audit_agree_when_unfilled_lidar_placeholder_is_stripped():
    from scripts.audit_pages_payload import _annotation_violations

    autohome = component_row(
        "仅汽车之家",
        "海狮05 DM-i 2026款 DM-i 220启航版",
        车系="海狮05DM-i",
        品牌="比亚迪",
        能源类型="插电式混合动力",
        官方指导价="10.98万",
        激光雷达数量="-",
    )
    dongchedi = component_row(
        "仅懂车帝",
        "DM-i 220KM启航版",
        车系="海狮05DM",
        品牌="比亚迪",
        能源类型="插电式混合动力",
        官方指导价="10.98万",
        激光雷达数量="1个",
    )
    prepared = MODULE.prepare_rows([autohome, dongchedi], 2022)
    assert prepared[0].get("跨源归并ID")
    assert prepared[0]["跨源归并ID"] == prepared[1]["跨源归并ID"]
    _expected, missing, unsafe, mismatch, _stats = _annotation_violations(prepared)
    assert missing == set()
    assert unsafe == set()
    assert mismatch == set()


def test_strict_existing_multi_conflicts_stay_rejected():
    existing_multi = component_row(
        "汽车之家+懂车帝",
        "示例车 2026款 Max+ 四驱 7座 192线激光雷达 60kWh 600km",
        model_id="70001",
        能源类型="纯电动",
        驱动形式="四驱",
        **{
            "座位数(个)": "7",
            "电池能量(kWh)": "60",
            "纯电续航(km)": "600",
        },
    )
    conflicts = [
        dict(existing_multi, 数据来源="仅易车", 年款="2025", 车型名称="示例车 2025款 Max+ 四驱 7座 192线激光雷达 60kWh 600km", 车款ID="80001"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max 四驱 7座 192线激光雷达 60kWh 600km", 车款ID="80002"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Ultra 四驱 7座 192线激光雷达 60kWh 600km", 车款ID="80003"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 6座 192线激光雷达 60kWh 600km", 车款ID="80004", **{"座位数(个)": "6"}),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 7座 896线激光雷达 60kWh 600km", 车款ID="80005"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 7座 192线激光雷达 85kWh 600km", 车款ID="80006", **{"电池能量(kWh)": "85"}),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 7座 192线激光雷达 60kWh 700km", 车款ID="80007", **{"纯电续航(km)": "700"}),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 7座 192线激光雷达 60kWh 600km", 车款ID="80008", 能源类型="增程式"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 四驱 7座 192线激光雷达 60kWh 600km", 车款ID="80009", 能源类型="插电式混合动力"),
        dict(existing_multi, 数据来源="仅易车", 车型名称="示例车 2026款 Max+ 两驱 7座 192线激光雷达 60kWh 600km", 车款ID="80010", 驱动形式="两驱"),
    ]
    for conflict in conflicts:
        conflict["易车上市状态"] = "approved"
        prepared = prepare_v2([existing_multi, conflict])
        assert all("跨源归并ID" not in row for row in prepared)


def test_multiple_multi_competitors_duplicate_variants_and_id_competition_reject():
    duplicate = component_row("仅懂车帝", "Pro 四驱尊耀版")
    multi_a = component_row(
        "汽车之家+懂车帝",
        "皓影 2026款 Pro 四驱尊耀版",
        model_id="77904",
    )
    multi_b = component_row(
        "汽车之家+懂车帝",
        "皓影 2026款 Pro 四驱尊耀版 智享",
        model_id="77905",
    )
    ambiguous = prepare_v2([duplicate, multi_a, multi_b])
    assert all("跨源归并ID" not in row for row in ambiguous)

    duplicate_a = component_row("仅懂车帝", "Pro 四驱尊耀版")
    duplicate_b = component_row("仅懂车帝", "Max 四驱尊耀版")
    same_source = prepare_v2([multi_a, duplicate_a, duplicate_b])
    assert all("跨源归并ID" not in row for row in same_source)

    id_single = component_row(
        "仅汽车之家",
        "皓影 2026款 Pro 四驱尊耀版",
        model_id="77904",
    )
    id_multi_b = dict(multi_b, 车款ID="77904")
    id_competition = prepare_v2([id_single, multi_a, id_multi_b])
    assert all("跨源归并ID" not in row for row in id_competition)


def test_same_source_frontend_fold_and_existing_multi_id_competitor_are_not_stolen():
    autohome = component_row("仅汽车之家", "皓影 2026款 Pro 四驱版", model_id="77904")
    duplicate_autohome = dict(autohome, 官方指导价="13.98万")
    dongchedi = component_row("仅懂车帝", "Pro 四驱版")
    folded = MODULE.prepare_rows([autohome, duplicate_autohome, dongchedi], 2022)
    assert all("跨源归并ID" not in row for row in folded)

    existing_multi = component_row(
        "汽车之家+懂车帝",
        "皓影 2026款 已核验版",
        model_id="77904",
    )
    competed = MODULE.prepare_rows([autohome, dongchedi, existing_multi], 2022)
    assert all("跨源归并ID" not in row for row in competed)


def test_retirement_cleanup_removes_only_retired_qualified_values():
    row = component_row(
        "仅汽车之家",
        "皓影 2026款 Pro 四驱版",
        model_id="77904",
        驾驶辅助影像="汽车之家:360度全景影像|懂车帝:倒车影像|透明影像",
        座椅材质="汽车之家:真皮",
        未标记字段="保留",
        仅退休字段="懂车帝:旧值",
    )

    cleaned, stats = MODULE.reconcile_source_provenance([row], cleanup_retired=True)

    assert cleaned[0]["驾驶辅助影像"] == "汽车之家:360度全景影像"
    assert cleaned[0]["座椅材质"] == "汽车之家:真皮"
    assert cleaned[0]["未标记字段"] == "保留"
    assert "仅退休字段" not in cleaned[0]
    assert cleaned[0]["数据来源"] == "仅汽车之家"
    assert stats == {
        "fieldSourceContradictions": 2,
        "retiredFieldSegmentsRemoved": 2,
        "retiredFieldsRemoved": 1,
    }


def test_visible_card_formula_counts_annotated_components_without_payload_loss():
    autohome = component_row("仅汽车之家", "皓影 2026款 e:HEV 四驱尊耀版")
    yiche = component_row("仅易车", "26款 e:HEV 2.0L 四驱锐·尊耀版")
    untouched = listed({
        "数据来源": "仅懂车帝",
        "品牌": "甲",
        "车系": "甲车系",
        "车型名称": "甲 2026款 独立版",
        "年款": "2026",
        "官方指导价": "18.88万",
    })
    prepared = MODULE.prepare_rows([autohome, yiche, untouched], 2022)

    stats = MODULE.visible_card_stats(prepared)

    assert stats == {
        "payload_rows": 3,
        "visible_rows": 2,
        "visible_single": 1,
        "visible_multi": 1,
        "visible_rate": 50.0,
    }


def _ensure_dual_modules() -> None:
    """prepare_pages_payload imports merge_data either as ``merge_data`` or as
    ``scripts.merge_data`` depending on sys.path; both instances may exist in
    one process.  Load both so mocks target the right objects."""
    import sys
    from pathlib import Path

    scripts_dir = str(Path(__file__).resolve().parents[1] / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    if "merge_data" not in sys.modules:
        import merge_data  # noqa: F401
    if "scripts.merge_data" not in sys.modules:
        import scripts.merge_data  # noqa: F401


def test_normalize_publish_row_headers_injects_alias_value_when_row_proves_it() -> None:
    from scripts.prepare_pages_payload import normalize_publish_row_headers
    row = {
        "品牌": "甲",
        "车型名称": "M",
        "车载智能系统": "Banyan",
        "NOMI Mate 3.0": "标配",
    }
    _ensure_dual_modules()

    def lookup(key):
        return {"canonical": "车载智能系统", "value": "NOMI Mate 3.0"} if key == "NOMI Mate 3.0" else None

    with mock.patch("merge_data.header_alias_lookup", side_effect=lookup), mock.patch(
        "scripts.merge_data.header_alias_lookup",
        side_effect=lookup,
    ), mock.patch(
        "scripts.prepare_pages_payload.header_alias_lookup",
        side_effect=lookup,
    ):
        out = normalize_publish_row_headers(row)
    assert out["车载智能系统"] == "Banyan|NOMI Mate 3.0"
    assert "NOMI Mate 3.0" not in out


def test_normalize_publish_row_headers_skips_injection_when_row_value_is_negative() -> None:
    from scripts.prepare_pages_payload import normalize_publish_row_headers
    row = {
        "品牌": "甲",
        "车型名称": "M",
        "车载智能系统": "Banyan",
        "NOMI Mate 3.0": "",
    }
    _ensure_dual_modules()

    def lookup(key):
        return {"canonical": "车载智能系统", "value": "NOMI Mate 3.0"} if key == "NOMI Mate 3.0" else None

    with mock.patch("merge_data.header_alias_lookup", side_effect=lookup), mock.patch(
        "scripts.merge_data.header_alias_lookup",
        side_effect=lookup,
    ), mock.patch(
        "scripts.prepare_pages_payload.header_alias_lookup",
        side_effect=lookup,
    ):
        out = normalize_publish_row_headers(row)
    assert out["车载智能系统"] == "Banyan"
    assert "NOMI Mate 3.0" not in out


def test_normalize_keeps_ev_range_zero_when_standard_field_folds_in() -> None:
    """纯电续航(km)=0（不能充电权威标记）不被 NEDC/CLTC 等标准字段覆盖。

    回归：氢燃料/燃油车行在 merge 阶段 annotate_ev_range 写入 0，
    但 prepare_pages_payload normalize 时 NEDC纯电续航里程(km) 经 alias
    归一到同一 canonical，_merge_distinct_values("0", "605") 因 0 非正值
    被 605 覆盖（线上 605 事故）。
    """
    from scripts.prepare_pages_payload import normalize_publish_row_headers

    _ensure_dual_modules()

    def lookup(key):
        mapping = {
            "NEDC纯电续航里程(km)": {"canonical": "纯电续航(km)"},
            "纯电续航_km_": {"canonical": "纯电续航(km)"},
        }
        return mapping.get(key)

    row = {
        "品牌": "大通",
        "车型名称": "22款 605km 豪华版",
        "能源类型": "氢燃料",
        "纯电续航(km)": "0",
        "NEDC纯电续航(km)": "605",
        "NEDC纯电续航里程(km)": "605",
    }
    with mock.patch("merge_data.header_alias_lookup", side_effect=lookup), mock.patch(
        "scripts.merge_data.header_alias_lookup",
        side_effect=lookup,
    ), mock.patch(
        "scripts.prepare_pages_payload.header_alias_lookup",
        side_effect=lookup,
    ):
        out = normalize_publish_row_headers(row)
    assert out["纯电续航(km)"] == "0"
    assert "605" not in out.get("纯电续航(km)", "")


def test_normalize_still_merges_positive_ev_range_values() -> None:
    """非 0 场景不受影响：不同标准数值正常合并（保留原行为）。"""
    from scripts.prepare_pages_payload import normalize_publish_row_headers

    _ensure_dual_modules()

    def lookup(key):
        mapping = {
            "NEDC纯电续航里程(km)": {"canonical": "纯电续航(km)"},
        }
        return mapping.get(key)

    row = {
        "品牌": "甲",
        "车型名称": "M",
        "纯电续航(km)": "CLTC:750",
        "NEDC纯电续航里程(km)": "605",
    }
    with mock.patch("merge_data.header_alias_lookup", side_effect=lookup), mock.patch(
        "scripts.merge_data.header_alias_lookup",
        side_effect=lookup,
    ), mock.patch(
        "scripts.prepare_pages_payload.header_alias_lookup",
        side_effect=lookup,
    ):
        out = normalize_publish_row_headers(row)
    assert out["纯电续航(km)"] != "0"


def test_normalize_keeps_ev_zero_when_standard_field_arrives_first() -> None:
    """顺序回归：NEDC 字段先进入 normalized（生产真实字段顺序）时 0 仍锁定。

    上一版修复只在 canonical 已存在 0 时跳过覆盖，但 NEDC 先入时
    normalized["纯电续航(km)"]="605"，随后 0 到达被 _merge_distinct_values 丢弃。
    """
    from scripts.prepare_pages_payload import normalize_publish_row_headers

    _ensure_dual_modules()

    def lookup(key):
        mapping = {
            "NEDC纯电续航里程(km)": {"canonical": "纯电续航(km)"},
        }
        return mapping.get(key)

    # NEDC 字段排在 纯电续航(km) 之前（dict 保持插入序）
    row = {
        "品牌": "大通",
        "车型名称": "22款 605km 豪华版",
        "能源类型": "氢燃料",
        "NEDC纯电续航里程(km)": "605",
        "纯电续航(km)": "0",
    }
    with mock.patch("merge_data.header_alias_lookup", side_effect=lookup), mock.patch(
        "scripts.merge_data.header_alias_lookup",
        side_effect=lookup,
    ), mock.patch(
        "scripts.prepare_pages_payload.header_alias_lookup",
        side_effect=lookup,
    ):
        out = normalize_publish_row_headers(row)
    assert out["纯电续航(km)"] == "0"

def test_structured_option_packages_survive_display_column_hiding():
    from scripts import prepare_pages_payload as payload

    key = "选装包列表"
    packages = {"滑移智慧屏": {"状态": "选配", "描述": "包含：滑移智慧屏", "价格": "8000元"}}
    assert key in payload._load_hidden_columns()
    for value in (packages, json.dumps(packages, ensure_ascii=False)):
        result = payload.normalize_publish_row_headers({key: value, "车型名称": "2026款 A"})
        assert result[key] == value
        assert result["车型名称"] == "2026款 A"
    for value in ("选配", '["滑移智慧屏"]', {}, []):
        assert key not in payload.normalize_publish_row_headers({key: value})


def test_bsyp_links_unique_two_and_three_source_pairs_idempotently():
    a = component_row("仅懂车帝", "45 TFSI 典藏版", 官方指导价="45.49万", 能源类型="")
    b = component_row("仅易车", "26款 45 TFSI 典藏版", 官方指导价="45.49万", 能源类型="")
    m2 = component_row("汽车之家+易车", "皓影 2026款 185KM 理想版 5座", model_id="77905", 官方指导价="13.99万")
    s3 = component_row("仅懂车帝", "185KM 理想版", 官方指导价="13.99万")

    ann, stats = MODULE.annotate_safe_visible_components([a, b, m2, s3])
    ann2, _ = MODULE.annotate_safe_visible_components(ann)
    assert [r.get("跨源归并ID") for r in ann] == [r.get("跨源归并ID") for r in ann2]
    assert ann[0]["跨源归并ID"].startswith("visible-f-v4:")
    assert ann[0]["跨源归并ID"] == ann[1]["跨源归并ID"]
    assert ann[2]["跨源归并ID"].startswith("visible-f-v4:")
    assert ann[2]["跨源归并ID"] == ann[3]["跨源归并ID"]
    assert ann[0]["跨源归并ID"] != ann[2]["跨源归并ID"]
    assert stats["visibleFBsypThreeSourceComponents"] == 1
    assert MODULE.visible_card_stats(ann)["visible_rate"] == 100.0


def test_bsyp_multi_trim_same_price_links_mutual_best_and_blocks_conflicts():
    ah1 = component_row("仅汽车之家", "捷途旅行者 2025款 2.0TD DCT XWD穿越+", 官方指导价="17.99万")
    dc1 = component_row("仅懂车帝", "2.0TD XWD穿越+", 官方指导价="17.99万")
    ah2 = component_row("仅汽车之家", "捷途旅行者 2025款 2.0TD XWD 自动征服加长版 7座", model_id="77906", 官方指导价="17.99万", **{"座位数(个)": "7"})
    dc2 = component_row("仅懂车帝", "加长版 2.0TD XWD 7座征服", 官方指导价="17.99万", **{"座位数(个)": "7"})

    ann, _ = MODULE.annotate_safe_visible_components([ah1, ah2, dc1, dc2])
    assert ann[0]["跨源归并ID"] == ann[2]["跨源归并ID"]
    assert ann[1]["跨源归并ID"] == ann[3]["跨源归并ID"]
    assert ann[0]["跨源归并ID"] != ann[1]["跨源归并ID"]

    # Conflicting seat count blocks linkage
    c1 = component_row("仅懂车帝", "45 TFSI 典藏版", 官方指导价="45.49万", **{"座位数(个)": "5"})
    c2 = component_row("仅易车", "26款 45 TFSI 典藏版", 官方指导价="45.49万", **{"座位数(个)": "7"})
    blocked, _ = MODULE.annotate_safe_visible_components([c1, c2])
    assert all("跨源归并ID" not in r for r in blocked)


def test_complementary_bsyp_links_provider_id_enrichment_and_blocks_conflicts():
    legacy_multi = component_row(
        "汽车之家+懂车帝",
        "捷途旅行者 2025款 2.0TD DCT 四驱银龙之翼Air",
        model_id="77910",
        官方指导价="21.49万",
    )
    legacy_multi["车款ID_汽车之家"] = "77910"
    fresh_dcd = component_row(
        "仅懂车帝",
        "2.0TD 四驱 银龙之翼Air",
        官方指导价="21.49万",
    )
    fresh_dcd["懂车帝车型ID"] = "991234"
    fresh_dcd.pop("车款ID", None)

    ann, stats = MODULE.annotate_safe_visible_components([legacy_multi, fresh_dcd])
    ann2, _ = MODULE.annotate_safe_visible_components(ann)
    assert [r.get("跨源归并ID") for r in ann] == [r.get("跨源归并ID") for r in ann2]
    assert [r.get("跨源归并证据") for r in ann] == [r.get("跨源归并证据") for r in ann2]
    assert ann[0]["跨源归并ID"].startswith("visible-f-v5:")
    assert ann[0]["跨源归并ID"] == ann[1]["跨源归并ID"]
    assert stats["visibleFCompBsypTwoSourceComponents"] == 1

    # Conflicting DCD exact IDs on overlapping source must block Pass 5 linkage
    conflict_multi = dict(legacy_multi, 懂车帝车型ID="888888")
    blocked, _ = MODULE.annotate_safe_visible_components([conflict_multi, fresh_dcd])
    assert all("跨源归并ID" not in r for r in blocked)


def test_complementary_bsyp_absorbs_third_source_into_existing_component_idempotently():
    existing_a = component_row("仅汽车之家", "皓影 2026款 185KM 理想版", model_id="77911", 官方指导价="13.99万")
    existing_a["车款ID_汽车之家"] = "77911"
    existing_b = component_row("仅汽车之家", "皓影 2026款 185KM 理想版", model_id="77911", 官方指导价="13.99万")
    existing_b["车款ID_汽车之家"] = "77911"
    existing_b["备注"] = "duplicate-observation"
    third_yc = component_row("仅易车", "26款 185KM 理想版", model_id="189999", 官方指导价="13.99万")
    third_yc["车款ID_易车"] = "189999"

    ann, stats = MODULE.annotate_safe_visible_components([existing_a, existing_b, third_yc])
    ann2, _ = MODULE.annotate_safe_visible_components(ann)
    assert [r.get("跨源归并ID") for r in ann] == [r.get("跨源归并ID") for r in ann2]
    assert ann[0]["跨源归并ID"].startswith("visible-f-v5:")
    assert len({r.get("跨源归并ID") for r in ann}) == 1
    assert stats["visibleFCompBsypTwoSourceComponents"] == 1


def test_prepare_rows_drops_explicit_acceleration_over_10s_and_keeps_missing_or_fast():
    base = {"数据来源": "仅懂车帝", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "官方指导价": "15万", "上市时间": "2026-01-01"}
    rows = [
        dict(base, 车型名称="慢车 2026款", **{"百公里加速(s)": "10.5"}),
        dict(base, 车型名称="压线车 2026款", **{"百公里加速(s)": "10.0"}),
        dict(base, 车型名称="缺加速车 2026款"),
    ]
    prepared, stats = MODULE.prepare_rows_with_stats(rows, 2022)
    assert [r["车型名称"] for r in prepared] == ["压线车 2026款", "缺加速车 2026款"]
    assert stats["droppedAccelerationOver10s"] == 1
def test_confirmed_short_year_matches_spaced_grades_without_replacing_source_names():
    rows = []
    for n, (distance, grade) in enumerate([(560, "Max"), (640, "Max"), (630, "Ultra"), (560, "Pro")]):
        spec = dict(品牌="样本", 车系="样本S5", 年款="2027", 官方指导价="12.80万", 能源类型="纯电动")
        rows.extend([
            component_row("仅懂车帝", f"{distance} {grade}", 懂车帝车型ID=str(90100+n), **spec),
            component_row("仅汽车之家", f"样本S5 2027款 {distance} {grade}", model_id=str(80100+n), **spec),
            component_row("仅易车", f"27款 {distance}{grade}", model_id=str(70100+n), **spec),
        ])
    original = [dict(row) for row in rows]
    linked, stats = MODULE._annotate_strict_model_components(rows)
    assert rows == original
    assert stats["visibleFStrictModelThreeSourceComponents"] == 4
    assert len({row["跨源归并ID"] for row in linked}) == 4
    for i in range(0, len(linked), 3):
        group = linked[i:i+3]
        assert len({row["跨源归并ID"] for row in group}) == 1
        proof = json.loads(group[0]["跨源归并证据"])
        assert {v["model"] for v in proof["members"]} == {r["车型名称"] for r in original[i:i+3]}
        assert "confirmed_short_model_year" in group[0]["跨源归并证据"]
    reversed_rows, _ = MODULE._annotate_strict_model_components(list(reversed(rows)))
    assert [r["跨源归并ID"] for r in reversed(reversed_rows)] == [r["跨源归并ID"] for r in linked]


def test_short_year_conflicts_keep_an_existing_pair_and_reject_ambiguous_editions():
    spec = dict(品牌="样本", 车系="样本S5", 年款="2027", 能源类型="纯电动", 官方指导价="12万")
    ah = component_row("仅汽车之家", "样本S5 2027款 560 Max", model_id="80001", **spec)
    dcd = component_row("仅懂车帝", "560 Max", 懂车帝车型ID="90001", **spec)
    yc = component_row("仅易车", "27款 560Max", model_id="70001", **spec)
    first, _ = MODULE._annotate_strict_model_components([ah, dcd])
    keep = first[0]["跨源归并ID"]
    for extra in [
        [dict(yc, 年款="2026")], [dict(yc, 年款="")], [dict(yc, 车型名称="26款 560Max")],
        [dict(yc, 车型名称="27款 560Max+")], [dict(yc, 车型名称="27款 改款 560Max")],
        [dict(yc, 车型名称="27款 56 0Max")], [dict(yc, 车型名称="27款 56.0Max")],
        [dict(yc, 车型名称="127款 560Max")], [dict(yc, 官方指导价="12.01万")],
        [dict(yc, 座位数="7", **{"座位数(个)":"7"})], [dict(yc, 能源类型="汽油")],
        [dict(yc, 车款ID="")], [yc, dict(yc, 车款ID="70002")],
        [yc, dict(yc, 车型名称="27款 760Ultra")],
    ]:
        linked, _ = MODULE._annotate_strict_model_components([ah, dcd, *extra])
        assert [r.get("跨源归并ID") for r in linked] == [keep, keep] + [None] * len(extra), extra
    linked, _ = MODULE._annotate_strict_model_components([ah, dcd, dict(yc, 车型名称="样本S5 27款 560MAX")])
    assert len({r["跨源归并ID"] for r in linked}) == 1


def test_short_year_marker_is_not_a_numeric_series_prefix_or_a_range_digit():
    spec = {"品牌": "样本", "车系": "5", "年款": "2027"}
    assert MODULE._year_trim_key(dict(spec, 车型名称="560 Max")) == ("560max", False)
    assert MODULE._year_trim_key(dict(spec, 车型名称="5 27款 560Max")) == ("560max", True)
    assert MODULE._year_trim_key(dict(spec, 车型名称="27款 5 60 Max")) != ("560max", True)


def test_strict_model_links_exact_name_dead_zone_and_blocks_conflicts():
    ah = component_row("仅汽车之家", "银河TT 2026款 Ultra", 品牌="吉利银河", 车系="银河TT", model_id="77841", 官方指导价="19.59万", 能源类型="纯电动")
    ah["车款ID_汽车之家"] = "77841"
    dcd = component_row("仅懂车帝", "Ultra", 品牌="吉利银河", 车系="银河TT", 官方指导价="19.59万", 能源类型="纯电动")
    dcd["懂车帝车型ID"] = "258719"
    dcd.pop("车款ID", None)

    ann, stats = MODULE.annotate_safe_visible_components([ah, dcd])
    ann2, _ = MODULE.annotate_safe_visible_components(ann)
    assert [r.get("跨源归并ID") for r in ann] == [r.get("跨源归并ID") for r in ann2]
    assert ann[0]["跨源归并ID"].startswith("visible-f-v6:")
    assert ann[0]["跨源归并ID"] == ann[1]["跨源归并ID"]
    assert stats["visibleFStrictModelTwoSourceComponents"] == 1

    # Conflicting provider IDs on an overlapping source must refuse linkage.
    ah_dup_conflict = dict(ah, 车款ID="99999", 车款ID_汽车之家="99999")
    blocked_id, _ = MODULE.annotate_safe_visible_components([ah, ah_dup_conflict, dcd])
    assert all("跨源归并ID" not in r for r in blocked_id)

    # Sparse DCD row (empty 能源类型) still links cleanly via strict-model dead zone.
    dcd_sparse = dict(dcd, 能源类型="")
    ann_sparse, _ = MODULE.annotate_safe_visible_components([ah, dcd_sparse])
    assert ann_sparse[0]["跨源归并ID"].startswith("visible-f-v6:")
    assert ann_sparse[0]["跨源归并ID"] == ann_sparse[1]["跨源归并ID"]

    # Overlapping legacy multi-source + single-source exact-name pair without ID conflict links cleanly.
    legacy = component_row("汽车之家+易车", "海豹07 DM-i 2026款 DM-i 1.5L 135km 豪华型", 品牌="比亚迪", 车系="海豹07DM-i", model_id="183437", 官方指导价="14.98万", 能源类型="插电混合")
    legacy["易车车型ID"] = "183437"
    fresh_ah = component_row("仅汽车之家", "海豹07 DM-i 2026款 DM-i 1.5L 135km 豪华型", 品牌="比亚迪", 车系="海豹07DM-i", model_id="73552", 官方指导价="14.98万", 能源类型="插电式混合动力")
    fresh_ah["车款ID_汽车之家"] = "73552"
    ann_ov, _ = MODULE.annotate_safe_visible_components([legacy, fresh_ah])
    assert ann_ov[0]["跨源归并ID"].startswith("visible-f-v6:")
    assert ann_ov[0]["跨源归并ID"] == ann_ov[1]["跨源归并ID"]


def test_cross_brand_and_powertrain_suffix_aliases_never_cross_merge_energy():
    # MG / 名爵 + EV suffix
    mg_ah = component_row("仅汽车之家", "MG 07 2026款 纯电 650 舒享版", 品牌="名爵", 车系="MG 07", model_id="78694", 官方指导价="11.69万", 能源类型="纯电动")
    mg_ah["车款ID_汽车之家"] = "78694"
    mg_dcd = component_row("仅懂车帝", "650 舒享版", 品牌="MG", 车系="MG 07 EV", 官方指导价="11.69万", 能源类型="")
    mg_dcd["懂车帝车型ID"] = "261507"
    mg_dcd.pop("车款ID", None)
    mg_phev = component_row("仅汽车之家", "MG 07 2026款 混动 650 舒享版", 品牌="名爵", 车系="MG 07", model_id="78695", 官方指导价="11.69万", 能源类型="插电式混合动力")
    mg_phev["车款ID_汽车之家"] = "78695"
    ann_mg, _ = MODULE.annotate_safe_visible_components([mg_ah, mg_dcd, mg_phev])
    assert ann_mg[0]["跨源归并ID"] == ann_mg[1]["跨源归并ID"]
    assert "跨源归并ID" not in ann_mg[2]

    # BYD 海豹07DM-i vs 海豹07DM vs 海豹07EV (EV trims stay separate from DM-i trims)
    seal_dmi_ah = component_row("仅汽车之家", "海豹07 2027款 DM-i 1.5T 330KM尊享型", 品牌="比亚迪", 车系="海豹07DM-i", model_id="79724", 官方指导价="13.99万", 能源类型="插电式混合动力")
    seal_dmi_ah["车款ID_汽车之家"] = "79724"
    seal_dmi_dcd = component_row("仅懂车帝", "DM-i 1.5T 330KM尊享型", 品牌="比亚迪", 车系="海豹07DM", 官方指导价="13.99万", 能源类型="")
    seal_dmi_dcd["懂车帝车型ID"] = "264212"
    seal_dmi_dcd.pop("车款ID", None)
    seal_ev_ah = component_row("仅汽车之家", "海豹07 2027款 EV 775KM尊享型", 品牌="比亚迪", 车系="海豹07DM-i", model_id="79722", 官方指导价="14.99万", 能源类型="纯电动")
    seal_ev_ah["车款ID_汽车之家"] = "79722"
    seal_ev_dcd = component_row("仅懂车帝", "775KM尊享型", 品牌="比亚迪", 车系="海豹07EV", 官方指导价="14.99万", 能源类型="纯电动")
    seal_ev_dcd["懂车帝车型ID"] = "254466"
    seal_ev_dcd.pop("车款ID", None)
    ann_seal, _ = MODULE.annotate_safe_visible_components([seal_dmi_ah, seal_dmi_dcd, seal_ev_ah, seal_ev_dcd])
    assert ann_seal[0]["跨源归并ID"] == ann_seal[1]["跨源归并ID"]
    assert ann_seal[2]["跨源归并ID"] == ann_seal[3]["跨源归并ID"]
    assert ann_seal[0]["跨源归并ID"] != ann_seal[2]["跨源归并ID"]

    # 鸿蒙智行/智界 智界S7: 1-to-2 battery-chemistry split links DCD<->YC, leaving 1 AH unlinked
    s7_ah = component_row("仅汽车之家", "智界S7 2026款 Max (192线激光雷达）", 品牌="智界", 车系="智界S7", model_id="74143", 官方指导价="22.98万", 能源类型="纯电动")
    s7_ah["车款ID_汽车之家"] = "74143"
    s7_dcd_nmc = component_row("仅懂车帝", "Max 三元锂(192线激光雷达)", 品牌="智界", 车系="智界S7", 官方指导价="22.98万", 能源类型="纯电动")
    s7_dcd_nmc["懂车帝车型ID"] = "250552"
    s7_dcd_nmc.pop("车款ID", None)
    s7_dcd_mix = component_row("仅懂车帝", "Max 三元锂+磷酸铁锂(192线激光雷达)", 品牌="智界", 车系="智界S7", 官方指导价="22.98万", 能源类型="纯电动")
    s7_dcd_mix["懂车帝车型ID"] = "254765"
    s7_dcd_mix.pop("车款ID", None)
    s7_yc_nmc = component_row("仅易车", "26款 705km 后驱Max 三元锂(192线激光雷达)", 品牌="鸿蒙智行", 车系="智界S7", model_id="183019", 官方指导价="22.98万", 能源类型="纯电")
    s7_yc_nmc["车款ID_易车"] = "183019"
    s7_yc_mix = component_row("仅易车", "26款 705km 后驱Max 三元锂+磷酸铁锂(192线激光雷达)", 品牌="鸿蒙智行", 车系="智界S7", model_id="186063", 官方指导价="22.98万", 能源类型="纯电")
    s7_yc_mix["车款ID_易车"] = "186063"
    ann_s7, _ = MODULE.annotate_safe_visible_components([s7_ah, s7_dcd_nmc, s7_dcd_mix, s7_yc_nmc, s7_yc_mix])
    assert "跨源归并ID" not in ann_s7[0]
    assert ann_s7[1]["跨源归并ID"] == ann_s7[3]["跨源归并ID"]
    assert ann_s7[2]["跨源归并ID"] == ann_s7[4]["跨源归并ID"]
    assert ann_s7[1]["跨源归并ID"] != ann_s7[2]["跨源归并ID"]


def test_sparse_zero_range_sentinel_does_not_block_ev_linking():
    rows = [
        {
            "数据来源": "仅懂车帝",
            "品牌": "深蓝汽车",
            "车系": "深蓝L06",
            "年款": "2027",
            "官方指导价": "14.99万",
            "车型名称": "670Ultra+激光版",
            "纯电续航(km)": "0",
            "懂车帝车型ID": "263141",
            "车款ID_懂车帝": "263141",
        },
        {
            "数据来源": "仅易车",
            "品牌": "深蓝汽车",
            "车系": "深蓝L06",
            "年款": "2027",
            "官方指导价": "14.99万",
            "车型名称": "27款 纯电版 670Ultra激光版",
            "能源类型": "纯电",
            "纯电续航(km)": "CLTC:670",
            "易车车型ID": "192278",
            "车款ID_易车": "192278",
        },
    ]
    assert MODULE.visible_component_conflict_reason(rows[0], rows[1]) == ""
    fuel_row = {
        "数据来源": "仅汽车之家",
        "品牌": "测试",
        "车系": "测试车",
        "年款": "2026",
        "能源类型": "汽油",
        "车型名称": "2.0T 豪华版",
        "纯电续航(km)": "0",
    }
    phev_row = {
        "数据来源": "仅易车",
        "品牌": "测试",
        "车系": "测试车",
        "年款": "2026",
        "能源类型": "插电混合",
        "车型名称": "2.0T 豪华版",
        "纯电续航(km)": "120",
    }
    assert MODULE.visible_component_conflict_reason(fuel_row, phev_row) != ""


def test_pass5_coalesces_renamed_same_explicit_id_twins_in_bsyp_bucket():
    rows = [
        {
            "数据来源": "仅懂车帝",
            "品牌": "领克",
            "车系": "领克10",
            "年款": "2026",
            "官方指导价": "18.39万",
            "车型名称": "701 智充Max",
            "能源类型": "纯电动",
            "纯电续航(km)": "0",
            "懂车帝车型ID": "259438",
            "车款ID_懂车帝": "259438",
        },
        {
            "数据来源": "仅汽车之家",
            "品牌": "领克",
            "车系": "领克10",
            "年款": "2026",
            "官方指导价": "18.39万",
            "车型名称": "领克10 2026款 701 智充 Max",
            "能源类型": "纯电动",
            "纯电续航(km)": "CLTC:701",
            "车款ID": "78003",
            "车款ID_汽车之家": "78003",
        },
        {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "领克",
            "车系": "领克10",
            "年款": "2026",
            "官方指导价": "18.39万",
            "车型名称": "领克10 2026款 701 长续航 Max",
            "能源类型": "纯电动",
            "纯电续航(km)": "CLTC:701",
            "懂车帝车型ID": "259438",
            "车款ID_汽车之家": "78003",
        },
        {
            "数据来源": "仅易车",
            "品牌": "领克",
            "车系": "领克10",
            "年款": "2026",
            "官方指导价": "18.39万",
            "车型名称": "26款 纯电 701 后驱长续航Max",
            "能源类型": "纯电",
            "纯电续航(km)": "CLTC:701",
            "车款ID": "187638",
        },
        {
            "数据来源": "仅易车",
            "品牌": "领克",
            "车系": "领克10",
            "年款": "2026",
            "官方指导价": "18.39万",
            "车型名称": "26款 纯电 701 后驱智充Max",
            "能源类型": "纯电",
            "纯电续航(km)": "CLTC:701",
            "易车车型ID": "187638",
            "车款ID": "187638",
            "车款ID_易车": "187638",
        },
    ]
    annotated, _stats = MODULE.annotate_safe_visible_components(rows)
    assert len({r.get("跨源归并ID") for r in annotated}) == 1
    assert annotated[0].get("跨源归并ID")
    assert "bsyp_same_explicit_id" in str(annotated[0].get(MODULE.VISIBLE_COMPONENT_EVIDENCE, ""))

def test_canonical_brand_series_unifies_hima_kgm_and_juntian():
    assert MODULE.canonical_brand_series({"品牌": "鸿蒙智行", "车系": "问界M7"}) == (
        "问界",
        "m7",
    )
    assert MODULE.canonical_brand_series({"品牌": "AITO 问界", "车系": "问界M7"}) == (
        "问界",
        "m7",
    )
    assert MODULE.canonical_brand_series({"品牌": "鸿蒙智行", "车系": "享界S9"}) == (
        "享界",
        "s9",
    )
    assert MODULE.canonical_brand_series({"品牌": "鸿蒙智行", "车系": "尊界S800"}) == (
        "尊界",
        "s800",
    )
    assert MODULE.canonical_brand_series({"品牌": "鸿蒙智行", "车系": "尚界H5"}) == (
        "尚界",
        "h5",
    )
    assert MODULE.canonical_brand_series({"品牌": "KGM", "车系": "雷斯特"}) == (
        "双龙",
        "雷斯特",
    )
    assert MODULE.canonical_brand_series({"品牌": "钧天汽车", "车系": "钧天勇猛者"}) == (
        "钧天",
        "勇猛者",
    )
    assert MODULE.canonical_brand_series({"品牌": "道朗格", "车系": "TAHOE太浩"}) == (
        "雪佛兰",
        "tahoe太浩",
    )
    assert MODULE.canonical_brand_series({"品牌": "道朗格", "车系": "YUKON育空"}) == (
        "道朗格",
        "yukon育空",
    )
    assert MODULE.canonical_brand_series({"品牌": "捷途", "车系": "捷途旅行者C-DM"}) == MODULE.canonical_brand_series(
        {"品牌": "捷途山海", "车系": "捷途旅行者C-DM"}
    )
    assert MODULE.canonical_brand_series({"品牌": "捷途", "车系": "捷途X70 C-DM"})[0] == "捷途"
