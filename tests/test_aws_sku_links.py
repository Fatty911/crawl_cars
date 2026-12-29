"""From the expanded Pages parameter anchors to an approved AWS target."""
from datetime import date
from hashlib import sha256
import json
from pathlib import Path
import subprocess

import pytest

from scripts import aws_crawl_pipeline as pipeline
from scripts import plan_aws_crawl_priority as priority


def gap(brand="特斯拉", series="Model 3", **extra):
    return dict(brand=brand, series=series, energy="纯电动", year="2027", trim="后轮驱动版",
                links={"dongchedi": "263426"}, selected=True) | extra


def report(*rows):
    counts = [0, 0, 0, 0]
    selected = counts.copy()
    for row in rows:
        index = len(row["links"])
        counts[index] += 1
        selected[index] += row["selected"]
    return dict(schema=1, counts=counts, selectedCounts=selected, gaps=list(rows))


def readback(document, *, corrupt=False, duplicate=False):
    bodies = {"data/latest.json": b"[{}]", "data/filtered.json": b"[{}]"}
    if document is not None:
        bodies[pipeline.SKU_LINK_ASSET] = json.dumps(document).encode()
    assets = [dict(path=k, size=len(v), sha256=sha256(v).hexdigest()) for k, v in bodies.items()]
    if duplicate:
        assets.append(assets[-1])
    if corrupt:
        bodies[pipeline.SKU_LINK_ASSET] = b"x" * len(bodies[pipeline.SKU_LINK_ASSET])
    files = dict(latestJson="data/latest.json", filteredJson="data/filtered.json", additionalDataAssets=assets)
    feedback = {}
    verified = pipeline.verify_page_data({"files": files}, "https://example.test/",
        lambda url, size: bodies[url.removeprefix("https://example.test/")], sku_feedback=feedback)
    assert set(verified) == set(bodies)
    return feedback


def test_readback_before_scheduling_and_legacy_compatibility():
    assert readback(None) == {}
    feedback = readback(report(gap(), gap("名爵", "MG 07", links={"autohome": "78606"})))
    assert feedback["selected_counts"] == [0, 2, 0, 0]
    assert ["autohome", "特斯拉", "model3", 1, 1] in feedback["gaps"]
    assert ["dongchedi", "名爵", "mg07ev", 1, 1] in feedback["gaps"]
    assert not any("263426" in str(row) for row in feedback["gaps"])
    for options in (dict(corrupt=True), dict(duplicate=True)):
        with pytest.raises(pipeline.Pending):
            readback(report(gap()), **options)
    for doc in (report(gap(links={"untrusted": "1"})), report(gap(links={"autohome": "url"})),
                report(gap()) | {"schema": 2}, report(gap()) | {"counts": [0, 0, 1, 0]}):
        with pytest.raises(pipeline.Pending):
            readback(doc)


def test_incomplete_default_sku_beats_recent_series_coverage_within_budget(tmp_path):
    summary = readback(report(gap(), gap("其他", "其他车", selected=False)))["gaps"]
    targets = [dict(target=dict(brand=b, series=s, car_id=str(i + 1)), trim_cost=4)
               for i, (b, s) in enumerate([("其他", "其他车"), ("特斯拉中国", "Model3")])]
    path = tmp_path / "approved.json"
    pipeline.atomic_json(path, {"source": "autohome", "targets": targets})
    entry = dict(priority=dict(catalog_path=str(path), catalog_sha256=pipeline.digest(path)), row_limit=4)
    plan = dict(targets={"autohome": entry})
    history = {"autohome": {"2": "2026-12-19"}}
    stats = {"prior_rows": 500}
    batch = pipeline.plan_run_targets(plan, "20261221", history, gap_stats=stats, sku_summary=summary)
    assert json.loads(pipeline.frozen_target_payload(batch["autohome"])) == [targets[1]["target"]]
    assert stats["sku_gap_targets"] == {"autohome": {"2": (1, 1)}}
    stats.update(hot=10, shared=10, covered=10, shared_covered=10)
    assert not pipeline.maintenance_only(stats)
    for day in ("20261219", "20261220"):
        batch = pipeline.plan_run_targets(plan, day, history, gap_stats={}, sku_summary=summary)
        assert json.loads(pipeline.frozen_target_payload(batch["autohome"])) == [targets[0]["target"]]
    # No pending SKU signal in an ordinary incremental run.
    batch = pipeline.plan_run_targets(plan, "20261221", history, sku_summary=summary)
    assert json.loads(pipeline.frozen_target_payload(batch["autohome"])) == [targets[0]["target"]]


def test_metric_feedback_carries_only_local_catalog_names_across_release_cutover(tmp_path):
    cols = ["最小转弯半径(m)", "风阻系数(Cd)", "前备厢容积(L)", "6万公里保养总成本预估(元)"]
    example = dict(brand="测试汽车", series="e:One", missing=cols[:1], links={"dongchedi": "9999"})
    doc = dict(schema=1, columns=cols, gaps=[example, dict(example, missing=cols[2:])])
    summary = priority.metric_gap_summary(doc)
    assert len(summary) == 1 and summary[0][-2:] == [0, 1] and "9999" not in str(summary)
    cat = dict(source="dongchedi", targets=[dict(target=dict(brand="测试汽车", name="e:One", id="123"), trim_cost=4)])
    assert priority.sku_gap_order(cat, summary) == {"123": (0, 1)}
    named = priority.metric_gap_summary(dict(doc,fieldPriorities=[["dongchedi","测试汽车","e:One",3]]))
    assert priority.sku_gap_order(cat, named) == {"123": (0, 4)}
    for extra in [[["unknown","测试汽车","e:One",3]], [["yiche","甲","https://example.invalid",1]],
                  [["dongchedi","甲","车系",True]], [["autohome","甲","车系",1]]*193]:
        with pytest.raises(ValueError):
            priority.metric_gap_summary(dict(doc,fieldPriorities=extra))
    with pytest.raises(ValueError):
        priority.metric_gap_summary(dict(doc, gaps=[dict(example, series="https://example.invalid")]))
    cursor = dict(run_id=12, tag="aws-raw-20261227T041837Z", raw_manifest_sha256="e" * 64)
    pipeline.atomic_json(tmp_path / "cursor.json", cursor)
    receipt = dict(cursor, complete=True, dispatch=dict(status="accepted", run_id=12, sku_links=dict(metric_gaps=summary)))
    path = tmp_path / (cursor["tag"] + ".receipt.json")
    pipeline.atomic_json(path, receipt)
    assert pipeline._previous_gaps(tmp_path, {}) == summary
    pipeline.atomic_json(path, dict(receipt, raw_manifest_sha256="a" * 64))
    with pytest.raises(pipeline.PipelineError):
        pipeline._previous_gaps(tmp_path, {})


def test_approved_catalog_only_no_mg7_guess_and_no_duplicate_series():
    def dcd(*names):
        return dict(source="dongchedi", targets=[dict(target=dict(brand="MG", name=n, id=str(i + 1)), trim_cost=2)
                                                for i, n in enumerate(names)])
    summary = priority.sku_gap_summary(report(gap("名爵", "MG 07", links={"autohome": "78606"})))
    assert not priority.sku_gap_order(dcd("MG7", "MG 07 PHEV"), summary)
    assert not priority.sku_gap_order(dcd("MG 07 EV", "MG07EV"), summary)
    assert priority.sku_gap_order(dcd("MG7", "MG 07 EV"), summary) == {"2": (1, 1)}
    assert priority.sku_gap_order(dcd("MG 07 EV"), priority.sku_gap_summary(report())) == {}
    catalog = dcd("MG 07 EV", "MG7", "MG 07 PHEV")
    targets, audit = priority.plan(catalog, date(2026, 12, 21), 4, gap_order={"2": (False, 1, 0)},
                                  sku_gaps={"1": (1, 1), "3": (0, 10)})
    assert [r["id"] for r in targets] == ["1", "2"]
    assert sum(audit["selected_estimated_trims"].values()) == 4
    assert sum(audit["reserved_estimated_trims"].values()) == 4


def test_filter_feedback_respects_core_then_common_and_existing_limits():
    catalog = dict(source="dongchedi", targets=[
        dict(target=dict(brand="Example", name="Series" + str(i), id=str(i)), trim_cost=1)
        for i in range(1, 5)])
    targets, audit = priority.plan(catalog, date(2026, 12, 21), 2, gap_order={},
                                  sku_gaps={"1": (0, 710), "2": (0, 698005), "3": (0, 900001)})
    assert [item["id"] for item in targets] == ["3", "2"]
    assert sum(audit["selected_estimated_trims"].values()) == 2


def test_rendered_sidecar_rechecks_the_same_id_not_disappearing_rows(tmp_path):
    root = Path(__file__).resolve().parents[1]
    data = tmp_path / "data"
    data.mkdir()
    src = data / "latest.json"
    report_path = data / "sku-link-gaps.json"
    sku = {"车系": "测试车系", "品牌": "测试", "年款": "2026", "车型名称": "测试版", "上市状态": "在售",
           "官方指导价": "18.99万", "车款ID_汽车之家": "77573", "数据来源": "汽车之家+懂车帝"}
    unknown = {**sku, "车型名称": "待核", "车款ID_汽车之家": "-"}
    def run(rows, prior=False):
        src.write_text(json.dumps(rows), encoding="utf-8")
        args = ["node", "scripts/verify_pages_rendered_data.js", str(src), "1", "--sku-links"]
        if prior:
            args.append(str(tmp_path))
        subprocess.run(args, check=True, cwd=root, capture_output=True)
        return json.loads(report_path.read_bytes())

    before = run([sku, unknown, {**sku, "车型名称": "停售版", "上市状态": "停售", "车款ID_汽车之家": "101"}])
    assert before["counts"] == [1, 1, 0, 0]
    payload = report_path.read_bytes()
    asset = dict(path=pipeline.SKU_LINK_ASSET, size=len(payload), sha256=sha256(payload).hexdigest())
    (data / "manifest.json").write_text(json.dumps({"files": {"additionalDataAssets": [asset]}}))
    after = run([{**sku, "懂车帝车型ID": "260070"}], True)
    assert after["counts"] == [0, 0, 1, 0]
    assert after["previous"] == {"recoveredAnchors": 1, "recoveredSkus": 1, "single": 0, "unconfirmed": 1}
    assert priority.sku_gap_summary(after) == []
    with pytest.raises(subprocess.CalledProcessError):
        run([sku], True)  # old manifest no longer matches the sidecar
def test_yiche_parent_brand_and_base_series_gap_resolution():
    catalog = {
        "source": "yiche",
        "targets": [
            {"target": {"serial_id": "12256", "brand": "上汽集团·新能源", "series": "MG 07", "url": "https://car.yiche.com/mg07/peizhi/"}, "trim_cost": 4},
            {"target": {"serial_id": "12371", "brand": "吉利汽车", "series": "银河TT", "url": "https://car.yiche.com/yinhett/peizhi/"}, "trim_cost": 4},
            {"target": {"serial_id": "11097", "brand": "比亚迪·新能源", "series": "海豹07", "url": "https://car.yiche.com/haibao07/peizhi/"}, "trim_cost": 4},
            {"target": {"serial_id": "10403", "brand": "LUXEED智界", "series": "智界S7", "url": "https://car.yiche.com/wenjieeh3/peizhi/"}, "trim_cost": 4},
            {"target": {"serial_id": "1752", "brand": "上汽集团", "series": "MG7", "url": "https://car.yiche.com/mingjue7xi/peizhi/"}, "trim_cost": 4},
        ],
    }
    summary = priority.sku_gap_summary(report(
        gap("名爵", "MG 07", links={"autohome": "78606"}),
        gap("吉利银河", "银河TT", links={"autohome": "77841"}),
        gap("比亚迪", "海豹07DM-i", links={"autohome": "73552"}, energy="插电式混合动力"),
        gap("比亚迪", "海豹07EV", links={"autohome": "79722"}),
        gap("智界", "智界S7", links={"autohome": "74093"}),
    ))
    resolved = priority.sku_gap_order(catalog, summary)
    assert resolved == {
        "12256": (1, 1),
        "12371": (1, 1),
        "11097": (2, 2),
        "10403": (1, 1),
    }
    assert "1752" not in resolved
