"""Deterministic tests for the two tasks sharing one AWS pipeline lock."""
import json
from pathlib import Path
from datetime import date, datetime, timezone, timedelta

import pytest

from scripts import aws_crawl_pipeline as pipeline
from scripts import plan_aws_crawl_priority as priority


def context(day, hour):
    return pipeline._schedule_context(SCHEDULE, datetime(2026, 12, day, hour, tzinfo=timezone(timedelta(hours=8))))


SCHEDULE = dict(cadence="semi_monthly", daily_gap=True, jitter_day_max=0,
                start_time="08:00", start_jitter_minutes=0, backfill_cooldown_minutes=15)


def test_separate_cursors_resume_midday_and_next_period(tmp_path):
    pipeline.validate_schedule(SCHEDULE)
    task = lambda day, hour, state: pipeline.daily_task(tmp_path, SCHEDULE, context(day, hour), state)
    assert task(1, 8, {}) == ("increment", 0)
    inc = dict(tag="a", complete=True, period="20261201", cycle="202612-H1")
    assert task(1, 9, inc) == ("idle", 0)
    assert task(1, 10, inc) == ("gap", 0)
    batch = dict(complete=True, period="20261201", cycle="BF-20261201-01",
                 sources={key: {"rows": 100} for key in ("yiche", "autohome", "dongchedi")})
    for i in range(9):
        batch["tag"] = f"batch-{i}"
        assert task(1, 11, batch)[1] == (i + 1) * 300
        assert task(1, 11, batch)[1] == (i + 1) * 300
    assert task(1, 18, batch) == ("idle", 2700)
    assert task(2, 10, batch) == ("gap", 0)
    assert task(2, 20, batch) == ("idle", 0)
    assert task(16, 8, batch) == ("increment", 0)
    for change in ({"daily_gap": "yes"}, {"timezone_offset_hours": 0}, {"backfill_until": "2026-12-31"}):
        with pytest.raises(pipeline.PipelineError):
            pipeline.validate_schedule({**SCHEDULE, **change})


def test_fresh_rank_shared_only_across_unique_peers_and_missing_first():
    today = date(2026, 12, 12)
    home = {"targets": [], "source": "autohome", "rankings": {
        "heat": {"observed_on": "2026-12-11", "ranks": {"1": 3, "2": 3, "3": 1}}}}
    dcd = {"targets": [], "source": "dongchedi"}
    for number, name in enumerate(["A", "B", "C"], 1):
        home["targets"].append(dict(target=dict(brand="X", series=name, car_id=str(number)), trim_cost=5))
        dcd["targets"].append(dict(target=dict(brand="X", name=name, id=str(10+number)), trim_cost=5))
    home["targets"][1]["last_success"] = "2026-12-11"
    dcd["targets"][2]["last_success"] = "2026-12-11"
    home["targets"][2]["last_success"] = "2026-12-11"
    catalogs = {"autohome": home, "dongchedi": dcd}
    history = {"autohome": {"2": "2026-12-11", "3": "2026-12-11"}, "dongchedi": {"13": "2026-12-11"}}
    orders, hot, covered = priority.gap_catalogs(catalogs, today, history)
    assert (hot, covered) == (3, 1)
    rows, _ = priority.plan(dcd, today, 5, gap_order=orders["dongchedi"])
    assert [t["id"] for t in rows] == ["12"]
    home["targets"].append(dict(target=dict(brand="X", series="B", car_id="4"), trim_cost=5))
    assert "12" not in priority.gap_catalogs(catalogs, today, history)[0]["dongchedi"]
    home["rankings"]["heat"]["observed_on"] = "2026-10-01"
    assert priority.gap_catalogs(catalogs, today, history)[1:] == (0, 0)

def test_production_schedule_and_pacing():
    config = json.loads((Path(__file__).resolve().parents[1] / "config/aws_daily_gap_schedule.json").read_bytes())
    pipeline.validate_schedule(config)
    assert config["daily_gap"] and config["start_days"] == [1, 16]
    assert config["start_time"] == "08:00" and config["start_jitter_minutes"] == 119
    assert not pipeline.maintenance_only(None)
    assert not pipeline.maintenance_only(dict(hot=9, covered=9, prior_rows=200))
    assert not pipeline.maintenance_only(dict(hot=10, covered=7, prior_rows=200))
    assert not pipeline.maintenance_only(dict(hot=10, covered=8, prior_rows=0))
    assert pipeline.maintenance_only(dict(hot=10, covered=8, prior_rows=200))
