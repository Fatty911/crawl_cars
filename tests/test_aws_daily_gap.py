"""Deterministic tests for the two tasks sharing one AWS pipeline lock."""
import json
from pathlib import Path
from datetime import date, datetime, timezone, timedelta

import pytest

from scripts import aws_crawl_pipeline as pipeline
from scripts import plan_aws_crawl_priority as priority


def context(day, hour, minute=0, schedule=None):
    now = datetime(2026, 12, day, hour, minute, tzinfo=timezone(timedelta(hours=8)))
    return pipeline._schedule_context(schedule or SCHEDULE, now)


SCHEDULE = dict(cadence="semi_monthly", daily_gap=True, jitter_day_max=0,
                start_time="08:00", start_jitter_minutes=0, backfill_cooldown_minutes=15)


def test_separate_cursors_resume_midday_and_next_period(tmp_path):
    pipeline.validate_schedule(SCHEDULE)
    task = lambda day, hour, state: pipeline.daily_task(tmp_path, SCHEDULE, context(day, hour), state)
    assert task(1, 8, {}) == ("increment", 0)
    inc = dict(tag="a", complete=True, period="20261201", cycle="202612-H1")
    assert task(1, 8, inc) == ("idle", 0)
    assert task(1, 9, inc) == ("gap", 0)
    assert task(1, 10, inc) == ("gap", 0)
    batch = dict(complete=True, period="20261201", cycle="BF-20261201-01",
                 sources={key: {"rows": 100} for key in ("yiche", "autohome", "dongchedi")})
    for i in range(9):
        batch["tag"] = f"batch-{i}"
        assert task(1, 11, batch)[1] == (i + 1) * 300
        assert task(1, 11, batch)[1] == (i + 1) * 300
    assert task(1, 18, batch) == ("idle", 2700)
    assert task(2, 10, batch) == ("gap", 0)
    assert task(2, 20, batch) == ("gap", 0)
    assert task(2, 22, batch) == ("idle", 0)
    assert task(16, 8, batch) == ("increment", 0)
    for change in ({"daily_gap": "yes"}, {"timezone_offset_hours": 0}, {"backfill_until": "2026-12-31"}):
        with pytest.raises(pipeline.PipelineError):
            pipeline.validate_schedule({**SCHEDULE, **change})


def test_beijing_gap_window_guards_new_and_resumed_collection(tmp_path):
    config = json.loads((Path(__file__).resolve().parents[1] / "config/aws_daily_gap_schedule.json").read_bytes())
    pipeline.validate_schedule(config)
    increment = dict(tag="accepted", complete=True, period="20261201", cycle="202612-H1")
    for hour, minute, allowed in ((8, 0, False), (8, 29, False), (8, 30, True), (20, 1, True),
                                  (21, 59, True), (22, 0, False), (23, 59, False)):
        ctx = context(13, hour, minute, config)
        assert pipeline.daily_task(tmp_path, config, ctx, increment) == ("gap" if allowed else "idle", 0)
        utc = ctx["now_local"].astimezone(timezone.utc)
        assert pipeline.collection_window_open(config, "BF-20261212-01", utc) == allowed
    assert pipeline.collection_window_open(config, "202612-H1", context(1, 8)["now_local"])
    for invalid in ({"gap_window_start": "08:60"}, {"gap_window_start": "07:59"},
                    {"gap_window_end": "22:01"}, {"gap_window_end": "08:30"}, {"daily_gap": False}):
        with pytest.raises(pipeline.PipelineError):
            pipeline.validate_schedule({**config, **invalid})


def test_gap_honors_a_narrower_private_window_and_old_backfill_semantics():
    limited = {**SCHEDULE, "window_end": "20:00"}
    now = context(13, 20, 30)["now_local"]
    assert not pipeline.collection_window_open(limited, "BF-20261213-01", now)
    old = {**SCHEDULE, "daily_gap": False, "backfill_until": "2026-12-14"}
    assert pipeline.collection_window_open(old, "BF-20261213-01", context(13, 8, 15)["now_local"])


def test_timer_and_production_schedule_reach_daily_target_after_restart(tmp_path, monkeypatch):
    root = Path(__file__).resolve().parents[1]
    config = json.loads((root / "config/aws_daily_gap_schedule.json").read_bytes())
    timer = (root / "deploy/crawl-cars-aws-pipeline.timer").read_text(encoding="utf-8")
    assert f'OnCalendar=*-*-* {config["gap_window_start"]}:00 Asia/Shanghai' in timer
    assert "Persistent=true" in timer and "OnUnitInactiveSec=15min" in timer
    assert "Unit=crawl-cars-aws-pipeline.service" in timer
    monkeypatch.setattr(pipeline.secrets, "randbelow", lambda n: n - 1)
    prior = dict(tag="inc", cycle="202612-H1", complete=True, period="20261201")
    started = []
    # A 10-minute batch followed by a 15-minute timer. Model a restart after
    # each tick by resuming only from the on-disk journal and last receipt.
    minute = 8 * 60 + 30
    while minute < 22 * 60:
        ctx = context(13, minute // 60, minute % 60, config)
        action, total = pipeline.daily_task(tmp_path, config, ctx, prior)
        if action == "idle":
            break
        assert action == "gap"
        cycle, wait = pipeline._ensure_backfill_cooldown_and_cycle(tmp_path, config, ctx, prior)
        if wait:
            assert wait["status"] == "WAITING_FOR_BACKFILL_COOLDOWN"
            minute += 15
            continue
        started.append(minute)
        done = ctx["now_local"] + timedelta(minutes=10)
        prior = dict(tag=cycle, cycle=cycle, complete=True, completed_at=done.isoformat(),
                     period=ctx["period"], sources={s: {"rows": 88} for s in ("autohome", "dongchedi", "yiche")})
        minute += 25
    assert started[0] == 510 and len(started) == 10
    assert all(b - a >= 40 for a, b in zip(started, started[1:]))
    assert action == "idle" and total == 2640
    assert pipeline.daily_task(tmp_path, config, context(14, 8, 29, config), prior) == ("idle", 0)
    assert pipeline.daily_task(tmp_path, config, context(14, 8, 30, config), prior) == ("gap", 0)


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
    overall = dict(shared=100, shared_covered=80)
    assert not pipeline.maintenance_only(dict(hot=9, covered=9, prior_rows=200, **overall))
    assert not pipeline.maintenance_only(dict(hot=10, covered=7, prior_rows=200, **overall))
    assert not pipeline.maintenance_only(dict(hot=10, covered=8, prior_rows=0, **overall))
    assert not pipeline.maintenance_only(dict(hot=11, covered=11, prior_rows=353))
    assert not pipeline.maintenance_only(dict(hot=11, covered=11, prior_rows=353, shared=518, shared_covered=77))
    assert pipeline.maintenance_only(dict(hot=10, covered=8, prior_rows=200, **overall))


def test_unranked_shared_series_prevent_premature_maintenance():
    today = date(2026, 12, 13)
    day = today.isoformat()
    home = dict(source="autohome", targets=[], rankings={"heat": {"observed_on": day, "ranks": {}}})
    dcd = dict(source="dongchedi", targets=[])
    history = {"autohome": {}, "dongchedi": {}}
    for i in range(1, 21):
        name = f"model-{i}"
        home["targets"].append(dict(target=dict(brand="X", series=name, car_id=str(i))))
        dcd["targets"].append(dict(target=dict(brand="X", name=name, id=str(30+i))))
        if i <= 11:
            home["rankings"]["heat"]["ranks"][str(i)] = i
        history["autohome"][str(i)] = day
        history["dongchedi"][str(30+i)] = day if i <= 15 else "2026-11-01"
    home["targets"].append(dict(target=dict(brand="X", series="only-one", car_id="91")))
    def measure():
        stats = dict(prior_rows=353)
        _, hot, covered = priority.gap_catalogs({"autohome": home, "dongchedi": dcd}, today, history, coverage=stats)
        return dict(stats, hot=hot, covered=covered)
    assert measure() == dict(prior_rows=353, hot=11, covered=11, shared=20, shared_covered=15)
    assert not pipeline.maintenance_only(measure())
    history["dongchedi"]["46"] = day
    assert pipeline.maintenance_only(measure())


def test_cutover_preserves_cooldown_without_reusing_a_prior_producer_journal(tmp_path):
    record = {"backfill_after_tag": "previous", "backfill_next_at": "2026-12-13T12:10:00+08:00",
              "bf_seq_20261213": 1}
    pipeline.atomic_json(tmp_path / "schedule.json", record)
    for _ in range(2):
        cycle, wait = pipeline._ensure_backfill_cooldown_and_cycle(tmp_path, SCHEDULE, context(13, 12, 3), {})
        assert cycle is None and wait["status"] == "WAITING_FOR_BACKFILL_COOLDOWN"
        assert pipeline.private_json(tmp_path / "schedule.json") == record
    assert pipeline._ensure_backfill_cooldown_and_cycle(tmp_path, SCHEDULE, context(13, 12, 10), {}) == (
        "BF-20261213-02", None)
