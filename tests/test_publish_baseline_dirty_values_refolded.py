"""发布面**存量**脏值必须被清洗，不能只防"新增膨胀"。

监工读代码得到的机制（不是猜）：
  `.cnb.yml` 的发布段先跑 `scripts/preserve_publish_baseline.py`（L401 / L1084 两份链拷贝），
  之后才跑 `scripts/prepare_pages_payload.py`（L508 / L1191）。
  而 `preserve_rows()` 的形状是 `preserved = list(baseline_rows)` + `enrich_baseline_row()`
  **只往缺失字段里补值**（`missing_value(enriched.get(field)) and not missing_value(value)`），
  ⇒ baseline 里**已经存在**的脏值原样带出，永远不会被新写的合并逻辑重写。

现网脏值形状（filtered 面 13388 行，manifest 2026-10-14T04:16Z 实测）：
  同源前缀在一个值里出现 ≥2 段 = **39 条**；同一 token 在一个值里重复 ≥3 次 = **123 条**；
  单值 `|` 最多 448 个；`汽车之家:汽车之家:…` 这种叠前缀的形状在 main 上函数级复现过。

⇒ 只修 Issue #70（合并不再叠前缀、必须幂等）会让"下一轮不再变坏"，
   但**存量脏值仍在发布面上**，第 6 项读数不会收敛。
   这条用例量的是"清洗存量"这一格，与 #70 是两格，缺一不可。

这些用例当前为红。
"""

from __future__ import annotations

import importlib.util
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
# `preserve_publish_baseline.py` 里是 `from merge_data import (...)`，
# 所以必须先把 scripts/ 放进 sys.path；否则判据在收集阶段就**崩**而不是干净变红
# （崩掉的套件不能当红样下发——它会让人以为缺陷没被量到）。
sys.path.insert(0, str(ROOT / "scripts"))


def _load(name):
    spec = importlib.util.spec_from_file_location(name, ROOT / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules.setdefault(name, module)
    try:
        spec.loader.exec_module(module)
    except SystemExit:  # pragma: no cover - module-level CLI guard
        pass
    return module


PB = _load("preserve_publish_baseline")
MD = _load("merge_data")

SOURCES = ("汽车之家", "懂车帝", "易车")
KEYS = ("车系", "年款", "车型名称", "品牌", "数据来源")


def _row(**over):
    row = {"品牌": "测试牌", "车系": "测试S", "年款": "2026",
           "车型名称": "测试S 2026款 Pro", "数据来源": "汽车之家+懂车帝",
           "官方指导价": "10万"}
    row.update(over)
    return row


def test_partial_dcd_pair_keeps_verified_yiche_fallback_key_without_retiring_ids():
    base = _row(数据来源="仅易车", 易车上市状态="approved", 车款ID="7001",
                易车车型ID="7001", 车款ID_易车="7001", 能源类型="纯电动")
    fresh = dict(base, 数据来源="懂车帝+易车", 车系ID="228", 懂车帝车型ID="8601",
                 车款ID_懂车帝="8601", 最小转弯半径="5.6m")
    rows, stats = PB.preserve_partial_rows([base], [fresh])
    assert stats["candidate_added"] == 0
    assert len(rows) == 1 and PB.identity_key(rows[0]) == PB.identity_key(base)
    assert (rows[0]["易车车型ID"], rows[0]["懂车帝车型ID"], rows[0]["最小转弯半径"]) == ("7001", "8601", "5.6m")
    assert "车系ID" not in rows[0] and fresh["车系ID"] == "228"
    assert PB.preserve_partial_rows(rows, [fresh])[0] == rows
    for change in (dict(官方指导价="11万"), dict(品牌="另一品牌"), dict(车型名称="另一版"),
                   dict(车款ID_易车="7002"), dict(车款ID_懂车帝="8602"),
                   dict(能源类型="汽油"), dict(车款ID_汽车之家="7001")):
        assert PB._keep_yiche_identity(base, dict(fresh, **change))["车系ID"] == "228"
    other = dict(base, 车型名称="另一个旧名称")
    assert len(PB.preserve_partial_rows([base, other], [fresh])[0]) == 3
    assert len(PB.preserve_partial_rows([dict(base, 懂车帝车型ID="8602")], [fresh])[0]) == 2


def _counts(text):
    return {s: len(re.findall(re.escape(s) + r"\s*[:：]", str(text))) for s in SOURCES}


def test_series_fallback_keeps_the_published_provider_name_and_id_together():
    home = _row(数据来源="仅汽车之家", 车系ID="8283", 车款ID="79183", 车款ID_汽车之家="79183",
                车型名称="测试S 2026款 200km 悦享 六座")
    peer = _row(数据来源="仅懂车帝", 车系ID="25695", 懂车帝车型ID="262970",
                车型名称="200km 悦享 六座版")
    observed = MD.merge_single_row(home, peer)
    observed["数据来源"] = "汽车之家+懂车帝(车系级)"
    assert PB.identity_key(observed) == PB.identity_key(home)
    kept, stats = PB.preserve_partial_rows([home, peer], [observed])
    assert stats["candidate_added"] == 0
    assert kept[0]["数据来源"] == observed["数据来源"]
    assert [PB.identity_key(row) for row in kept] == [PB.identity_key(home), PB.identity_key(peer)]
    assert PB.preserve_partial_rows(kept, [observed])[0] == kept
    longer_peer = dict(peer, 车型名称="测试S 2026款 200km 乾崑悦享鸿蒙+ 六座版", 车系ID="321")
    assert PB.identity_key(MD.merge_single_row(home, longer_peer)) == PB.identity_key(longer_peer)
    assert MD.merge_single_row(dict(home, 车系ID="-"), peer)["车系ID"] == peer["车系ID"]


def test_partial_pair_reuses_unique_dongchedi_identity_and_is_repeatable():
    base = _row(数据来源="仅懂车帝", 车系ID="4363", 车型名称="长续航后轮驱动版", 懂车帝车型ID="263433")
    pair = dict(base, 数据来源="汽车之家+懂车帝(车系级)", 车型名称="测试S 2026款 长续航后轮驱动版",
                车系ID="5769", 车款ID="79401", 车款ID_汽车之家="79401")
    result, stats = PB.preserve_partial_rows([base], [pair])
    assert stats["candidate_added"] == 0
    assert PB.identity_key(result[0]) == PB.identity_key(base)
    assert result[0]["车款ID_汽车之家"] == "79401"
    assert PB.preserve_partial_rows(result, [pair])[0] == result
    for mismatch in (dict(pair, 年款="2027"), dict(pair, 官方指导价="11万"),
                     dict(pair, 懂车帝车型ID="12345"), dict(pair, 车型名称="测试S 2026款 四驱版")):
        assert PB.preserve_partial_rows([base], [mismatch])[1]["candidate_added"] == 1


def test_mixed_catalogue_preserves_explicit_ev_name_only_for_matching_powertrain():
    base = _row(数据来源="仅汽车之家", 车系="测试EV", 车型名称="测试 EV 2026款 540版",
                车系ID="7982", 车款ID="77372", 车款ID_汽车之家="77372", 能源类型="纯电动")
    fresh = dict(base, 车系="测试 DM-i", 车系ID="7807", 车型名称="测试 EV 2026款 EV 540版")
    assert PB.preserve_partial_rows([base], [fresh])[1]["candidate_added"] == 0
    assert PB.preserve_partial_rows([base], [dict(fresh, 能源类型="插电混动")])[1]["candidate_added"] == 1


def test_baseline_dirty_value_is_refolded_not_carried_through():
    """baseline 里的叠前缀/重复段必须被重折成"每源一段"，不许原样搬进发布面。"""
    dirty = "汽车之家:电动调节 / 电动折叠|懂车帝:电动调节|电动折叠|汽车之家:电动调节 / 电动折叠"
    out, _changed = PB.enrich_baseline_row(_row(外后视镜记忆=dirty), _row())
    got = str(out.get("外后视镜记忆", ""))
    assert "汽车之家:汽车之家:" not in got, "叠前缀形状被原样带出：%r" % got
    c = _counts(got)
    assert all(n <= 1 for n in c.values()), (
        "同一源仍有多个代码段（每源应 ≤1）：%s ← %r" % (c, got))


def test_cleaning_is_idempotent_on_already_clean_values():
    """清洗必须是幂等的：已经规范的值不许被改出第二形状（否则每轮都在动存量）。"""
    clean = "汽车之家:加热 / 通风|懂车帝:加热|通风"
    a, _ = PB.enrich_baseline_row(_row(前排座椅功能=clean), _row())
    b, _ = PB.enrich_baseline_row(a, _row())
    assert a.get("前排座椅功能") == clean, "规范值被改动：%r -> %r" % (clean, a.get("前排座椅功能"))
    assert b.get("前排座椅功能") == a.get("前排座椅功能"), "清洗不幂等"


def test_genuine_cross_source_conflict_survives_cleaning():
    """红线：清洗只消"同源代码多段/叠前缀/自我重复"，**不许**把真冲突折成一个源。"""
    real = "汽车之家:五连杆式独立悬架|懂车帝:多连杆式独立悬架"
    out, _ = PB.enrich_baseline_row(_row(后悬挂形式=real), _row())
    got = str(out.get("后悬挂形式", ""))
    assert "五连杆" in got and "多连杆" in got, "真冲突被折叠：%r" % got
    c = _counts(got)
    assert c["汽车之家"] >= 1 and c["懂车帝"] >= 1, "两源留痕被抹掉：%s" % c


def test_row_count_and_identity_fields_are_not_reduced():
    """红线：清洗**只改值**，不许丢身份/来源字段，也不许把行折叠掉。

    口径说明（监工自校过）：我第一版在这里直接调 `preserve_rows`，
    但它要求一整套真实行结构（`unique_keys`/身份字段/年款口径），
    用夹具硬造会让判据"因夹具错而红"——那会派着 agent 去修我的测试。
    所以这一条只量能确定性复现的那一层（`enrich_baseline_row` 是清洗的必经点），
    "整轮不丢行"由现网重量的**行数守恒**（`live_pages_meter.py` 的行数字节守恒自检）来兜。
    """
    dirty = _row(外后视镜记忆="汽车之家:A|懂车帝:A|汽车之家:A",
                 官方指导价="汽车之家:10万|懂车帝:10.00万")
    out, _changed = PB.enrich_baseline_row(dirty, _row())
    for k in KEYS:
        assert k in out, "清洗把身份/来源字段弄没了：%s" % k
    assert str(out.get("车系")) == "测试S" and str(out.get("车型名称")).startswith("测试S"), (
        "身份字段被改写：%r" % out)
    got = str(out.get("外后视镜记忆", ""))
    assert "汽车之家:汽车之家:" not in got, "叠前缀没被清洗：%r" % got
    assert "懂车帝" in str(out.get("数据来源", "")), "来源留痕被抹掉：%r" % out.get("数据来源")


def test_cleaner_is_reused_not_reimplemented():
    """接线：清洗必须复用 #70 落在 merge_data 的同一个解析/折叠器，
    避免"两套尺子"——发布面与合并面各折各的会再次分叉（本仓反复栽在这上面）。"""
    fold = [n for n in dir(MD) if re.search(r"(fold_source|_preserved_value_parts|source_segments)", n)]
    assert fold, "merge_data 里没有可复用的源段折叠器（#70 落地后应有）"
    src = (ROOT / "scripts" / "preserve_publish_baseline.py").read_text(encoding="utf-8")
    assert any(f in src for f in fold), (
        "preserve_publish_baseline.py 没引用 merge_data 的折叠器 %s ⇒ 它在自己那套逻辑里搬旧值" % fold)


def test_partial_aws_input_preserves_baseline_row_multiplicity():
    first = _row(车款ID="185651", 座椅记忆="标配")
    second = _row(车款ID="185651", 座椅记忆="选装")
    observation = _row(车款ID="185651", 远程启动="●")

    out, stats = PB.preserve_partial_rows([first, second], [observation])

    assert out == [first, second]
    assert stats["ambiguous_baseline_matches"] == 1
    assert stats["candidate_output_rows"] == 2


def test_partial_aws_input_adds_facts_without_retiring_or_rewriting_existing_sources():
    existing = _row(车款ID="185652", 懂车帝车型ID="256585", 官方指导价="汽车之家:10万|懂车帝:11万")
    latest = _row(数据来源="仅懂车帝", 懂车帝车型ID="256585", 官方指导价="13万",
                  远程启动="●", 无效样本="-")
    new = _row(车款ID="185653", 车型名称="测试S 2026款 Ultra", 懂车帝车型ID="262903")

    out, stats = PB.preserve_partial_rows([existing], [latest, new])

    assert out == [{**existing, "远程启动": "●"}, new]
    assert stats["candidate_enriched"] == stats["candidate_added"] == 1
    assert "远程启动" not in existing


def test_partial_aws_input_does_not_enrich_an_explicitly_different_trim():
    published = _row(车款ID="185654", 懂车帝车型ID="256585")
    observation = _row(数据来源="仅懂车帝", 懂车帝车型ID="256586", 远程启动="●")

    out, stats = PB.preserve_partial_rows([published], [observation])

    assert out == [published]
    assert stats["ambiguous_baseline_matches"] == 1

def test_partial_aws_exact_autohome_status_refines_unmarked_city_scope():
    legacy = _row(车系ID="10213", 车款ID="78600", 车款ID_汽车之家="78600",
                  辅助驾驶路段="城市路段 / 高速路段", 远程启动="标配")
    fresh = _row(车系ID="7740", 车款ID="78600", 数据来源="仅汽车之家",
                 官方指导价="10.00万", 辅助驾驶路段="○城市路段 / 高速路段")

    out, stats = PB.preserve_partial_rows([legacy], [fresh])

    assert out == [{**legacy, "辅助驾驶路段": "○城市路段 / 高速路段"}, fresh]
    assert legacy["辅助驾驶路段"] == "城市路段 / 高速路段"
    assert stats["candidate_city_status_refined"] == 1


def test_partial_aws_city_refinement_preserves_conflicting_or_ambiguous_evidence():
    base = _row(车系ID="10213", 车款ID="78600", 车款ID_汽车之家="78600",
                辅助驾驶路段="城市路段 / 高速路段")
    fresh = _row(车系ID="7740", 车款ID="78600", 数据来源="仅汽车之家",
                 辅助驾驶路段="○城市路段 / 高速路段")
    scenarios = [
        [dict(base, 辅助驾驶路段="懂车帝:●城市路段 / 高速路段")],
        [dict(base, 官方指导价="11万")],
        [base, dict(base, 车系ID="7306")],
    ]
    for old in scenarios:
        out, stats = PB.preserve_partial_rows(old, [fresh])
        assert out[:len(old)] == old
        assert "candidate_city_status_refined" not in stats


def test_partial_aws_can_fill_legacy_zero_range_with_exact_sku_evidence():
    field = "纯电续航(km)"
    base = _row(车款ID="185655", 懂车帝车型ID="263532", **{field: "0"})
    fresh = dict(base, 能源类型="纯电动", **{field: "CLTC:670"})

    out, stats = PB.preserve_partial_rows([base], [fresh])

    assert out == [fresh]
    assert stats["candidate_enriched"] == 1
    assert base[field] == "0"
    repeated, stats = PB.preserve_partial_rows(out, [fresh])
    assert repeated == out and stats["candidate_enriched"] == 0
    for existing in ("WLTC:552", "CLTC:650", "0|CLTC:670"):
        original = dict(base, **{field: existing})
        rows, _ = PB.preserve_partial_rows([original], [fresh])
        assert rows[0][field] == existing
    gas = dict(base, 能源类型="汽油")
    out, _ = PB.preserve_partial_rows([gas], [fresh])
    assert out == [gas]
    for invalid in ("未公布", "0", "999", "CLTC:0", "CLTC:999"):
        observed = dict(fresh, **{field: invalid})
        out, _ = PB.preserve_partial_rows([base], [observed])
        assert out[0][field] == "0"
    out, _ = PB.preserve_partial_rows([base], [dict(fresh, 懂车帝车型ID="263533")])
    assert out == [base]


def test_partial_aws_rebinds_exact_legacy_p7_without_appending():
    legacy = _row(品牌="小鹏汽车", 车系="小鹏P7", 车系ID="3352", 年款="2025",
                  车型名称="小鹏P7 2025款 750 四驱鹏翼 Ultra", 车款ID="74221",
                  懂车帝车型ID="250722", 官方指导价="30.18万", 辅助驾驶路段="城市路段 / 高速路段")
    fresh = dict(legacy, 车系ID="5213", 数据来源="仅汽车之家", 车款ID_汽车之家="74221",
                 辅助驾驶路段="●城市路段 / 高速路段")
    fresh.pop("懂车帝车型ID")
    rows, stats = PB.preserve_partial_rows([legacy], [fresh])
    assert rows == [dict(legacy, 车款ID_汽车之家="74221", 辅助驾驶路段="●城市路段 / 高速路段")]
    assert stats["candidate_added"] == 0
    assert stats["candidate_city_status_refined"] == 1
    repeated, stats = PB.preserve_partial_rows(rows, [fresh])
    assert repeated == rows and stats["candidate_enriched"] == 0
    for conflict in (dict(legacy, 官方指导价="31万"), dict(legacy, 车款ID_易车="74221"),
                     dict(legacy, 车款ID_汽车之家="99999")):
        rows, _ = PB.preserve_partial_rows([conflict], [fresh])
        assert rows[0] == conflict
    rows, _ = PB.preserve_partial_rows([legacy, dict(legacy, 车系ID="3353")], [fresh])
    assert rows[:2] == [legacy, dict(legacy, 车系ID="3353")]


def test_native_series_move_is_brand_independent_but_never_inferred_from_label():
    old = _row(品牌="示例汽车", 车系="示例A", 年款="2026", 车型名称="示例A 2026款 长续航",
               车系ID="975", 车款ID="80001", 懂车帝车型ID="10009", 官方指导价="16.88万",
               辅助驾驶路段="城市路段 / 高速路段")
    observation = dict(old, 车系ID="1409", 数据来源="仅汽车之家", 车款ID_汽车之家="80001",
                       辅助驾驶路段="●城市路段 / 高速路段")
    observation.pop("懂车帝车型ID")
    rows, stats = PB.preserve_partial_rows([old], [observation])
    assert len(rows) == 1 and rows[0]["车系ID"] == "975"
    assert stats["candidate_city_status_refined"] == 1
    for change in ({"车系ID": "0"}, {"车款ID_汽车之家": ""}, {"车款ID_懂车帝": "10009"},
                   {"车系": "示例B"}, {"年款": "2024", "车型名称": "示例A 2024款 长续航"},
                   {"车款ID_易车": "20000"}, {"官方指导价": "16.89万"}):
        assert not PB._same_trim_moved_series(old, {**observation, **change}, "80001")


def test_partial_aws_city_marker_survives_price_drift_with_matching_native_specs():
    specs = {
        "纯电续航(CLTC)": "670",
        "轴距(mm)": "3000",
        "座位数(个)": "5",
        "电动机总功率(kW)": "257",
        "辅助驾驶系统": "视觉司南智驾",
    }
    base = _row(品牌="红旗", 车系="红旗天工08", 车系ID="6913", 车款ID="78394",
                车型名称="红旗天工08 2026款 670 Max", 车款ID_汽车之家="78394",
                能源类型="纯电动", 官方指导价="19.98万",
                辅助驾驶路段="城市路段 / 高速路段", **specs)
    fresh = dict(base, 数据来源="仅汽车之家", 官方指导价="19.79万",
                 辅助驾驶路段="●城市路段 / 高速路段")

    out, stats = PB.preserve_partial_rows([base], [fresh])
    assert out == [dict(base, 辅助驾驶路段=fresh["辅助驾驶路段"])]
    assert stats["candidate_city_status_refined"] == 1
    repeated, _ = PB.preserve_partial_rows(out, [fresh])
    assert repeated == out

    for field, value in {
        "车系ID": "9999",
        "品牌": "其他品牌",
        "官方指导价": "-",
        "能源类型": "增程式",
        "纯电续航(CLTC)": "550",
        "轴距(mm)": "",
        "座位数(个)": "6",
        "电动机总功率(kW)": "220",
        "辅助驾驶系统": "其他系统",
    }.items():
        rejected, stats = PB.preserve_partial_rows([base], [dict(fresh, **{field: value})])
        assert rejected[0]["辅助驾驶路段"] == base["辅助驾驶路段"], field
        assert "candidate_city_status_refined" not in stats


def test_road_status_refines_optional_city_and_highway_without_overwriting_marked_values():
    legacy = "城市路段 / 高速路段"
    observed = "○城市路段 / ○高速路段"
    assert PB.city_road_status_refines(legacy, observed)
    assert PB.city_road_status_refines("○城市路段 / 高速路段", observed)
    assert not PB.city_road_status_refines("●城市路段 / 高速路段", observed)
    assert not PB.city_road_status_refines(legacy, "○城市路段 / ●其他路段")


def test_partial_aws_exact_autohome_observation_retires_stale_on_sale_status():
    base = _row(车系ID="7822", 车款ID="75935", 车款ID_汽车之家="75935",
                上市状态_汽车之家="在售", 上市状态="在售", 上市状态_懂车帝="在售")
    fresh = _row(车系ID="7822", 车款ID="75935", 车款ID_汽车之家="75935",
                 数据来源="仅汽车之家", 上市状态_汽车之家="停产在售")
    rows, stats = PB.preserve_partial_rows([base], [fresh])
    expected = dict(base, 上市状态_汽车之家="停产在售")
    del expected["上市状态"]
    assert rows == [expected]
    assert stats["candidate_autohome_sale_status_refined"] == 1
    assert PB.preserve_partial_rows(rows, [fresh])[0] == rows
    for altered in (dict(fresh, 车系ID="9999"), dict(fresh, 车款ID_汽车之家="75936"),
                    dict(fresh, 官方指导价="11万"), dict(fresh, 上市状态_汽车之家="-")):
        rows, stats = PB.preserve_partial_rows([base], [altered])
        assert rows[0] == base
        assert "candidate_autohome_sale_status_refined" not in stats


def test_partial_aws_reuses_published_name_when_autohome_inserts_or_drops_qualifier(monkeypatch):
    RP = _load("remerge_published_data")
    VPS = _load("verify_publish_superset")
    monkeypatch.setattr(RP, "MIN_ROWS", 1)

    base = _row(
        品牌="吉利汽车",
        车系="星越L",
        车系ID="6004",
        年款="2026",
        车型名称="星越L 2026款 i-HEV智擎混动 凌云版",
        数据来源="汽车之家+懂车帝(车系级)",
        车款ID="77300",
        车款ID_汽车之家="77300",
        官方指导价="14.57万",
    )
    fresh_with_qualifier = dict(
        base,
        数据来源="仅汽车之家",
        车型名称="星越L 2026款 i-HEV智擎混动 1.5TD 凌云版",
        发动机="1.5T L4",
    )

    out, stats = PB.preserve_partial_rows([base], [fresh_with_qualifier])
    assert len(out) == 1
    assert stats["candidate_added"] == 0
    assert stats["candidate_enriched"] == 1
    assert out[0]["车型名称"] == base["车型名称"]
    assert out[0]["发动机"] == "1.5T L4"

    repeated, repeat_stats = PB.preserve_partial_rows(out, [fresh_with_qualifier])
    assert repeated == out
    assert repeat_stats["candidate_added"] == 0
    assert repeat_stats["candidate_enriched"] == 0

    remerged = RP.remerge(out)
    superset_stats = VPS.verify_superset([base], remerged, strict_identities=True)
    assert superset_stats["missing_rows"] == 0

    # Symmetric qualifier removal on the same native ID also preserves published name
    qualified_base = dict(base, 车型名称="星越L 2026款 i-HEV智擎混动 1.5TD 凌云版")
    fresh_short = dict(qualified_base, 数据来源="仅汽车之家", 车型名称="星越L 2026款 i-HEV智擎混动 凌云版", 变速箱="DHT")
    short_out, short_stats = PB.preserve_partial_rows([qualified_base], [fresh_short])
    assert len(short_out) == 1
    assert short_stats["candidate_added"] == 0
    assert short_out[0]["车型名称"] == qualified_base["车型名称"]
    assert short_out[0]["变速箱"] == "DHT"

    # Negative guards: spec conflict (_declared_pair_conflict), brand, series ID, year, price, or drive conflict must not rewrite
    for mutated in (
        dict(fresh_with_qualifier, 车型名称="星越L 2026款 i-HEV智擎混动 2.0T 星汉版", 发动机="2.0T L4"),
        dict(fresh_with_qualifier, 品牌="其他品牌"),
        dict(fresh_with_qualifier, 车系ID="4857"),
        dict(fresh_with_qualifier, 年款="2025"),
        dict(fresh_with_qualifier, 官方指导价="15.37万"),
        dict(fresh_with_qualifier, 车型名称="星越L 2026款 i-HEV智擎混动 四驱 凌云版", 驱动方式="四驱"),
    ):
        alt_base = dict(base, 驱动方式="前驱") if "驱动方式" in mutated else (
            dict(base, 发动机="1.5T L4") if "2.0T L4" == mutated.get("发动机") else base
        )
        guard_out, guard_stats = PB.preserve_partial_rows([alt_base], [mutated])
        assert guard_stats["candidate_added"] == 1
        assert guard_out[-1]["车型名称"] == mutated["车型名称"]


def test_partial_aws_reuses_published_name_for_non_subsequence_autohome_rename(monkeypatch):
    RP = _load("remerge_published_data")
    VPS = _load("verify_publish_superset")
    monkeypatch.setattr(RP, "MIN_ROWS", 1)

    base = _row(
        品牌="丰田",
        车系="雷凌",
        车系ID="3462",
        年款="2026",
        车型名称="雷凌 2026款 185T CVT豪华版",
        数据来源="仅汽车之家",
        车款ID="76050",
        官方指导价="12.98万",
        发动机="1.2T L4",
    )
    fresh = dict(
        base,
        车型名称="雷凌 2026款 雷凌L 185T 豪华版",
        车款ID_汽车之家="76050",
        最大功率_kW="85",
    )

    out, stats = PB.preserve_partial_rows([base], [fresh])
    assert len(out) == 1
    assert stats["candidate_added"] == 0
    assert stats["candidate_enriched"] == 1
    assert out[0]["车型名称"] == "雷凌 2026款 185T CVT豪华版"
    assert out[0]["最大功率_kW"] == "85"

    remerged = RP.remerge(out)
    superset = VPS.verify_superset([base], remerged, strict_identities=True)
    assert superset["missing_rows"] == 0

    for conflicting_yiche_id in ("76050", "99999"):
        ambiguous_base = dict(base, 数据来源="汽车之家+易车", 易车车型ID=conflicting_yiche_id, 易车上市状态="approved")
        amb_out, amb_stats = PB.preserve_partial_rows([ambiguous_base], [fresh])
        assert amb_stats["candidate_added"] == 1
        assert amb_out[-1]["车型名称"] == fresh["车型名称"]


def test_partial_aws_replaces_legacy_polluted_scalar_sensor_counts_with_clean_single_values():
    base = _row(
        数据来源="仅懂车帝",
        品牌="北京越野",
        车系="北京越野BJ30",
        车系ID="4567",
        年款="2026",
        车型名称="旅行家 1.5T DHT混动两驱版",
        官方指导价="12.19万",
        懂车帝车型ID="251175",
        毫米波雷达数量="待查|2|3|5",
        超声波雷达数量="待查|4|8|10",
        扬声器数量="8|23",
        **{"毫米波雷达数量(个)": "3|5", "超声波雷达数量(个)": "4"},
    )
    fresh = _row(
        数据来源="仅懂车帝",
        品牌="北京越野",
        车系="北京越野BJ30",
        车系ID="4567",
        年款="2026",
        车型名称="旅行家 1.5T DHT混动两驱版",
        官方指导价="12.19万",
        懂车帝车型ID="251175",
        毫米波雷达数量="2",
        超声波雷达数量="4",
        扬声器数量="23",
        **{"毫米波雷达数量(个)": "2"},
    )

    out, stats = PB.preserve_partial_rows([base], [fresh])
    assert len(out) == 1
    assert stats["candidate_added"] == 0
    assert stats["candidate_enriched"] == 1
    assert out[0]["毫米波雷达数量"] == "2"
    assert out[0]["毫米波雷达数量(个)"] == "2"
    assert out[0]["超声波雷达数量"] == "4"
    assert out[0]["超声波雷达数量(个)"] == "4"
    assert out[0]["扬声器数量"] == "23"

    # Idempotency on repeat
    repeated, repeat_stats = PB.preserve_partial_rows(out, [fresh])
    assert repeated == out
    assert repeat_stats["candidate_enriched"] == 0

    # Paired (个) -> raw cleanup even when fresh only supplies 懂车帝 (个) or unrelated field
    paired_base = _row(
        数据来源="仅懂车帝",
        懂车帝车型ID="251176",
        毫米波雷达数量="待查|2|3|5",
        **{"毫米波雷达数量(个)": "2"},
    )
    paired_fresh = _row(数据来源="仅懂车帝", 懂车帝车型ID="251176")
    paired_out, paired_stats = PB.preserve_partial_rows([paired_base], [paired_fresh])
    assert paired_out[0]["毫米波雷达数量"] == "2"
    assert paired_stats["candidate_enriched"] == 1

    # Negative guards: source-prefixed cross-source conflict, optional counts, or existing clean single values are preserved
    prefixed_base = _row(
        数据来源="汽车之家+懂车帝",
        车款ID="260001",
        懂车帝车型ID="260001",
        毫米波雷达数量="汽车之家:1|懂车帝:3",
        超声波雷达数量="1个|○ 3个",
        扬声器数量="8",
    )
    prefixed_fresh = _row(
        数据来源="仅懂车帝",
        懂车帝车型ID="260001",
        毫米波雷达数量="3",
        超声波雷达数量="3",
        扬声器数量="12",
    )
    preserved_out, _ = PB.preserve_partial_rows([prefixed_base], [prefixed_fresh])
    assert preserved_out[0]["毫米波雷达数量"] == "汽车之家:1|懂车帝:3"
    assert preserved_out[0]["超声波雷达数量"] == "1个|○ 3个"
    assert preserved_out[0]["扬声器数量"] == "8"




def test_series_move_keeps_published_identity_only_with_exact_trim_and_spec_evidence():
    base = {"品牌": "捷途", "车系": "捷途自由者7 PLUS", "车系ID": "8613", "车款ID": "77964",
            "车型名称": "捷途自由者7 PLUS 2026款 2.0TD XWD穿越", "年款": "2026",
            "上市时间": "2026-06-26", "长x宽x高(mm)": "4796*1967*1840", "轴距(mm)": "2810",
            "能源类型": "汽油", "座位数(个)": "5", "官方指导价": "14.49万",
            "数据来源": "汽车之家+懂车帝、汽车之家+懂车帝(车系级)"}
    fresh = {**base, "车系": "捷途自由者", "车系ID": "7828", "车款ID_汽车之家": "77964",
             "车型名称": "捷途自由者 2026款 自由者7 PLUS 2.0TD XWD穿越", "数据来源": "仅汽车之家"}
    projected = PB._reparented_trim(base, fresh, "77964")
    for key in ("车系","车系ID","车型名称"):
        assert projected[key] == base[key]
    result, stats = PB.preserve_partial_rows([base], [fresh])
    assert stats["candidate_added"] == 0
    assert PB.identity_key(result[0]) == PB.identity_key(base)
    for change in ({"车型名称": "捷途自由者 2026款 自由者7 PLUS 2.0TD XWD征服"},
                   {"车款ID_汽车之家": "91722"}, {"品牌": "另一品牌"}, {"上市时间": "2026-06-24"},
                   {"官方指导价": "15.99万"}, {"车系": "自由者7"}, {"轴距(mm)": "2760"},
                   {"能源类型": "增程式"}, {"易车车型ID": "77964"}, {"座位数(个)": "7"}):
        assert PB._reparented_trim(base, {**fresh, **change}, "77964") is None
    assert fresh["车系ID"] == "7828"
