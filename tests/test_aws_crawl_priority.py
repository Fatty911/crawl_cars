from datetime import date
from scripts.plan_aws_crawl_priority import plan


TODAY = date(2026, 11, 6)


def target(key, *, cost=1, last=None, first=None, missing=False):
    return {
        "target": {"car_id": str(key), "series": "车系" + str(key), "brand": "品牌"},
        "trim_cost": cost, "last_success": last, "first_seen": first, "missing_source": missing,
    }


def rankings(sales=None, heat=None):
    return {
        "sales": {"observed_on": "2026-11-06", "metric": "monthly_retail", "period": "2026-09",
                  "ranks": sales or {}},
        "heat": {"observed_on": "2026-11-06", "ranks": heat or {}},
    }


def test_hot_oldest_and_gap_are_interleaved_without_repeating_targets():
    rows = [target(1, cost=2), target(2, cost=3), target(3, cost=3),
            target(4, cost=2, missing=True), target(5, last="2026-11-05")]
    targets, result = plan({
        "source": "autohome", "targets": rows, "rankings": rankings({"1": 1, "5": 2}, {"2": 4, "1": 3}),
    }, TODAY, 10)
    assert [item["car_id"] for item in targets] == ["1", "3", "4", "2"]
    assert result["selected_estimated_trims"] == {"hot": 5, "oldest": 3, "new_gap": 2}
    assert result["estimated_trims_unused"] == 0


def test_stale_heat_and_non_retail_sales_fall_back_to_oldest():
    signals = rankings({"9": 1}, {"8": 1})
    signals["sales"]["metric"] = "wholesale"
    signals["heat"]["observed_on"] = "2026-10-20"
    _, result = plan({
        "source": "autohome", "targets": [target(9, last="2026-11-02"), target(8)], "rankings": signals,
    }, TODAY, 2)
    assert result["rankings_used"] == []
    assert [(row["id"], row["lane"]) for row in result["selected"]] == [("8", "oldest"), ("9", "oldest")]


def test_old_month_is_ignored_even_if_downloaded_today():
    signals = rankings({"1": 1})
    signals["sales"]["period"] = "2026-06"
    _, result = plan({"source": "autohome", "targets": [target(1)], "rankings": signals}, TODAY, 2)
    assert "sales" not in result["rankings_used"]


def test_yiche_manifest_preserves_source_url_and_refuses_oversized_target():
    targets, report = plan({
        "source": "yiche",
        "targets": [
            {"target": {"serial_id": "81", "brand": "品牌", "series": "车系",
                        "url": "https://car.yiche.com/series-a/peizhi/"}, "trim_cost": 2},
            {"target": {"serial_id": "82", "brand": "品牌", "series": "车系B",
                        "url": "https://car.yiche.com/series-b/peizhi/"}, "trim_cost": 11},
        ],
    }, TODAY, 10)
    assert list(targets) == ["https://car.yiche.com/series-a/peizhi/"]
    assert targets[next(iter(targets))]["serial_id"] == "81"
    assert report["estimated_trims_unused"] == 8


def test_production_budget_allows_up_to_120_trims_and_caps_series_at_30():
    import pytest

    doc = {"source": "autohome", "targets": [target(i, cost=1) for i in range(1, 41)]}
    with pytest.raises(ValueError, match="debug trim budget must be 1 to 30"):
        plan(doc, TODAY, 31)

    targets, report = plan(doc, TODAY, 50, max_budget=120)
    assert len(targets) == 30
    assert sum(report["selected_estimated_trims"].values()) == 30
    assert report["budget"] == 50

    big_doc = {"source": "dongchedi", "targets": [
        {"target": {"id": str(i), "name": f"车系{i}", "brand": "品牌"}, "trim_cost": 15}
        for i in range(1, 5)
    ]}
    t2, r2 = plan(big_doc, TODAY, 50, max_budget=120)
    assert len(t2) == 3
    assert sum(r2["selected_estimated_trims"].values()) == 45


def test_canonical_brand_shares_gap_and_increment_ranks_across_sources():
    from scripts.plan_aws_crawl_priority import canonical_brand, gap_catalogs, share_peer_ranks

    assert canonical_brand("比亚迪·新能源") == "比亚迪"
    assert canonical_brand("一汽丰田") == "丰田"
    assert canonical_brand("华晨宝马") == "宝马"
    assert canonical_brand("北京奔驰") == "奔驰"
    assert canonical_brand("上汽通用五菱·新能源") == "五菱汽车"
    assert canonical_brand("特斯拉中国") == "特斯拉"
    assert canonical_brand("岚图汽车") == "岚图"
    assert canonical_brand("进口大众(进口)") == "大众"

    ah = {
        "source": "autohome",
        "targets": [
            {"target": {"car_id": "6298", "brand": "比亚迪", "series": "元PLUS"}, "trim_cost": 5},
            {"target": {"car_id": "770", "brand": "丰田", "series": "RAV4荣放"}, "trim_cost": 5},
        ],
        "rankings": {"heat": {"observed_on": TODAY.isoformat(), "ranks": {"6298": 1, "770": 2}}},
    }
    yc = {
        "source": "yiche",
        "targets": [
            {"target": {"serial_id": "10", "brand": "进口ABT", "series": "ABT R8", "url": "https://car.yiche.com/abtr8/peizhi/"}, "trim_cost": 5},
            {"target": {"serial_id": "7596", "brand": "比亚迪·新能源", "series": "元PLUS", "url": "https://car.yiche.com/yuanplus/peizhi/"}, "trim_cost": 5},
            {"target": {"serial_id": "2701", "brand": "一汽丰田", "series": "RAV4荣放", "url": "https://car.yiche.com/rav4/peizhi/"}, "trim_cost": 5},
        ],
    }
    dcd = {
        "source": "dongchedi",
        "targets": [
            {"target": {"id": "1", "brand": "冷门", "name": "冷门车"}, "trim_cost": 5},
            {"target": {"id": "5248", "brand": "比亚迪", "name": "元PLUS"}, "trim_cost": 5},
        ],
    }
    catalogs = {"autohome": ah, "yiche": yc, "dongchedi": dcd}
    history = {"autohome": {"6298": TODAY.isoformat(), "770": TODAY.isoformat()}, "yiche": {}, "dongchedi": {}}

    orders, hot, covered = gap_catalogs(catalogs, TODAY, history)
    assert (hot, covered) == (2, 0)
    assert "7596" in orders["yiche"] and "2701" in orders["yiche"]
    shared = share_peer_ranks(catalogs, TODAY)
    assert shared["yiche"]["heat"] == {"7596": 1, "2701": 2}
    assert shared["dongchedi"]["heat"] == {"5248": 1}

    # In gap mode, ranked peers are selected before low-ID obscure models.
    yc_gap, _ = plan(yc, TODAY, 10, max_budget=120, gap_order=orders["yiche"], peer_ranks=shared["yiche"])
    assert list(yc_gap) == [
        "https://car.yiche.com/yuanplus/peizhi/",
        "https://car.yiche.com/rav4/peizhi/",
    ]

    # Even in increment mode (gap_order=None), propagated peer ranks drive Yiche's hot lane & rankings_used.
    yc_inc, report_inc = plan(yc, TODAY, 10, max_budget=120, peer_ranks=shared["yiche"])
    assert report_inc["rankings_used"] == ["heat"]
    assert list(yc_inc)[:1] == ["https://car.yiche.com/yuanplus/peizhi/"]

    # When gap_order has no unvisited gap left for a hot series, overflow prefers hot over oldest.
    ah_overflow_order = {"6298": (True, 1, 0), "770": (True, 2, 0)}
    ah_with_cold = {
        "source": "autohome",
        "targets": [
            {"target": {"car_id": "10", "brand": "冷门", "series": "冷门"}, "trim_cost": 5},
            {"target": {"car_id": "6298", "brand": "比亚迪", "series": "元PLUS"}, "trim_cost": 5},
        ],
        "rankings": {"heat": {"observed_on": TODAY.isoformat(), "ranks": {"6298": 1}}},
    }
    picked_overflow, _ = plan(ah_with_cold, TODAY, 5, gap_order=ah_overflow_order)
    assert [t["car_id"] for t in picked_overflow] == ["6298"]
