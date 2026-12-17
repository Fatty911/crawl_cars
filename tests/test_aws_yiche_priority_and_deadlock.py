"""Dedicated tests for Yiche collector deadline, config API dedup, peer rank sharing, and BF-* deadlock recovery."""

import hashlib
import json
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import aws_crawl_pipeline as pipeline
from scripts import aws_raw_bundle as raw
from scripts import aws_raw_platforms as mirrors
from scripts import crawl_yiche as yiche


def _write_private(path: Path, value) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding="utf-8")
    path.chmod(0o600)
    return pipeline.digest(path)


def test_known_serial_id_does_not_call_config_api_twice_when_empty(monkeypatch):
    api_calls = []
    monkeypatch.setattr(yiche, "fetch_config_api", lambda session, serial_id: api_calls.append(serial_id) or {"data": []})
    monkeypatch.setattr(yiche, "fetch", lambda session, url: "<html><title>参数配置暂未公布</title></html>")

    rows = yiche.crawl(
        {"https://car.yiche.com/abtas6/peizhi/": yiche.make_target("5602", "进口ABT", "ABT S6")},
        delay=0,
    )
    assert rows == []
    assert api_calls == ["5602"]


class YichePriorityAndDeadlockTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name)
        self.repo = self.root / "repo"
        self.repo.mkdir()
        subprocess.run(["git", "init", "-q", str(self.repo)], check=True)
        sources = pipeline.REQUIRED_SOURCES
        for name in sources:
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("# fixture source\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=self.repo, check=True)
        subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                        "commit", "-qm", "fixture"], cwd=self.repo, check=True)
        sha = pipeline.git(self.repo, "rev-parse", "HEAD").decode().strip()
        files = {name: pipeline.digest(self.repo / name) for name in sources}
        manifest = self.root / "sources.json"
        source_sha = _write_private(manifest, {"producer_commit": sha, "files": files})
        ah_cat = self.root / "ah-cat.json"
        dcd_cat = self.root / "dcd-cat.json"
        ah_sha = _write_private(ah_cat, {
            "source": "autohome",
            "targets": [{"target": {"car_id": "1", "series": "系列甲", "brand": "品牌"}, "trim_cost": 1}],
        })
        dcd_sha = _write_private(dcd_cat, {
            "source": "dongchedi",
            "targets": [{"target": {"id": "2", "name": "系列甲", "brand": "品牌"}, "trim_cost": 1}],
        })
        self.plan = {
            "schema": 1, "plan_id": "fixture-gap", "producer_commit": sha, "mode": "aws-production",
            "python": {"path": str(Path(sys.executable).resolve()), "sha256": pipeline.digest(Path(sys.executable).resolve())},
            "source_manifest": {"path": str(manifest), "sha256": source_sha},
            "targets": {
                "autohome": {"row_limit": 10, "priority": {"catalog_path": str(ah_cat), "catalog_sha256": ah_sha}},
                "dongchedi": {"row_limit": 10, "priority": {"catalog_path": str(dcd_cat), "catalog_sha256": dcd_sha}},
            },
            "network": {"probe_ip": "192.0.2.1", "probe_port": 22},
            "platforms": {"github": {"repo": "Fatty911/crawl_cars"},
                          "cnb": {"repo": "xuerui911-mirror/crawl_cars", "storage": {"ref": "main", "follow_ref": True}},
                          "gitlab": {"project": "xuerui911/crawl_cars", "storage": {"ref": "main", "follow_ref": True}}},
            "processing": {"follow_ref": True, "ref": "main", "workflow": pipeline.WORKFLOW,
                           "pages_base": "https://cars.jiucai.eu.org/"},
            "schedule": {
                "cadence": "semi_monthly", "daily_gap": True, "timezone_offset_hours": 8,
                "window_start": "08:00", "window_end": "22:00",
                "gap_window_start": "08:30", "gap_window_end": "22:00",
                "start_days": [1, 16], "jitter_day_max": 0, "start_time": "08:00", "start_jitter_minutes": 0,
                "backfill_cooldown_minutes": 15,
            },
        }
        self.plan_path = self.root / "plan.json"
        _write_private(self.plan_path, self.plan)

    def test_yiche_collector_breaks_cleanly_on_deadline_with_zero_rows(self):
        from scripts import collect_aws_yiche as collect_yc

        urls = [f"https://car.yiche.com/s{i}/peizhi/" for i in range(1, 5)]
        manifest_payload = {
            url: {"serial_id": str(100 + i), "series": f"S{i}", "brand": "比亚迪"}
            for i, url in enumerate(urls, 1)
        }
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "yc-deadline"
            manifest = Path(tmp) / "targets.json"
            manifest.write_text(json.dumps(manifest_payload), encoding="utf-8")

            invoked = []
            clock = [100.0]

            def slow_fail(cmd, cwd=None, env=None, check=False):
                invoked.append(cmd[cmd.index("--url") + 1])
                self.assertIn("--item-timeout", cmd)
                clock[0] += 25.0
                return subprocess.CompletedProcess(cmd, 1)

            args = types.SimpleNamespace(
                series=urls, target_manifest=manifest, discover=False,
                resume_from=None, max_series=4, max_rows=30, runtime_seconds=60,
            )
            with patch.object(collect_yc.subprocess, "run", side_effect=slow_fail), \
                 patch.object(collect_yc.time, "monotonic", side_effect=lambda: clock[0]):
                with self.assertRaises(subprocess.CalledProcessError):
                    collect_yc.collect(args, out_dir)
            self.assertEqual(invoked, [urls[0]])

    def test_plan_run_targets_propagates_autohome_ranks_in_increment_mode(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ah_cat = root / "ah-cat.json"
            yc_cat = root / "yc-cat.json"
            dcd_cat = root / "dcd-cat.json"
            ah_rank = root / "ah-rank.json"
            today_str = pipeline.datetime.now(pipeline.timezone.utc).date().isoformat()
            period_str = today_str.replace("-", "")
            ah_sha = _write_private(ah_cat, {
                "source": "autohome",
                "targets": [{"target": {"car_id": "6298", "series": "元PLUS", "brand": "比亚迪"}, "trim_cost": 5}],
            })
            yc_sha = _write_private(yc_cat, {
                "source": "yiche",
                "targets": [
                    {"target": {"serial_id": "10", "series": "ABT R8", "brand": "进口ABT", "url": "https://car.yiche.com/abtr8/peizhi/"}, "trim_cost": 5},
                    {"target": {"serial_id": "7596", "series": "元PLUS", "brand": "比亚迪·新能源", "url": "https://car.yiche.com/yuanplus/peizhi/"}, "trim_cost": 5},
                ],
            })
            dcd_sha = _write_private(dcd_cat, {
                "source": "dongchedi",
                "targets": [
                    {"target": {"id": "1", "name": "冷门", "brand": "冷门"}, "trim_cost": 5},
                    {"target": {"id": "5248", "name": "元PLUS", "brand": "比亚迪"}, "trim_cost": 5},
                ],
            })
            _write_private(ah_rank, {"heat": {"observed_on": today_str, "ranks": {"6298": 1}}})
            plan = {
                "mode": "aws-production",
                "targets": {
                    "autohome": {"row_limit": 10, "priority": {"catalog_path": str(ah_cat), "catalog_sha256": ah_sha, "rankings_path": str(ah_rank)}},
                    "yiche": {"row_limit": 10, "priority": {"catalog_path": str(yc_cat), "catalog_sha256": yc_sha}},
                    "dongchedi": {"row_limit": 10, "priority": {"catalog_path": str(dcd_cat), "catalog_sha256": dcd_sha}},
                },
            }
            selected = pipeline.plan_run_targets(plan, period_str, {}, gap_stats=None)
            self.assertEqual(selected["yiche"]["rankings_used"], ["heat"])
            self.assertEqual(selected["dongchedi"]["rankings_used"], ["heat"])
            self.assertEqual(list(json.loads(selected["yiche"]["payload"]))[0], "https://car.yiche.com/yuanplus/peizhi/")
            self.assertEqual([t["id"] for t in json.loads(selected["dongchedi"]["payload"])][0], "5248")

    def test_stale_unpublished_gap_batch_is_abandoned_so_due_increment_runs(self):
        state_root = self.root / "state"
        state_root.mkdir(mode=0o700)
        directory = state_root / self.plan["plan_id"]
        directory.mkdir(mode=0o700)
        _, fingerprint = pipeline.validate_plan(self.plan_path, self.repo)
        stuck_tag = "aws-raw-20261215T112957Z"
        stuck_state = {
            "fingerprint": fingerprint,
            "period": "20261215",
            "cycle": "BF-20261215-03",
            "tag": stuck_tag,
            "targets": pipeline.plan_run_targets(self.plan, "20261215", {}, gap_stats={"prior_rows": 0}),
            "sources": {"autohome": {"sha256": "0" * 64, "size": 10, "rows": 5}},
            "mirrors": {},
        }
        _write_private(directory / "state.json", stuck_state)
        _write_private(directory / "daily-tasks.json", {"period": "20261215", "rows": 479, "increment": "202612-H1", "last_tag": "aws-raw-prev"})
        _write_private(directory / "priority-history.json", {"autohome": {"99": "2026-12-14"}})

        cst = pipeline.timezone(pipeline.timedelta(hours=8))
        now_utc = pipeline.datetime(2026, 12, 17, 10, 0, tzinfo=cst).astimezone(pipeline.timezone.utc)

        class FrozenDatetime(pipeline.datetime):
            @classmethod
            def now(cls, tz=None):
                return now_utc.astimezone(tz) if tz is not None else now_utc.replace(tzinfo=None)

        original_run = subprocess.run

        def run_collect(command, *args, **kwargs):
            if "scripts.collect_aws_autohome" in command:
                out = Path(command[command.index("--output") + 1])
                out.mkdir(parents=True, exist_ok=True)
                (out / "autohome-source.json").write_text('[{"品牌":"品牌","车系":"系列甲","车型名称":"款1","年款":"2026","车系ID":"1"}]', encoding="utf-8")
                return subprocess.CompletedProcess(command, 0)
            if "scripts.refresh_aws_dongchedi" in command:
                out = Path(command[command.index("--output") + 1])
                out.mkdir(parents=True, exist_ok=True)
                (out / "dongchedi-source.json").write_text('[{"品牌":"品牌","车系":"系列甲","车型名称":"款1","年款":"2026","车系ID":"2"}]', encoding="utf-8")
                return subprocess.CompletedProcess(command, 0)
            return original_run(command, *args, **kwargs)

        with patch.object(pipeline, "PLAN", self.plan_path), patch.object(pipeline, "assert_aws"), \
             patch.object(pipeline, "datetime", FrozenDatetime), \
             patch.object(pipeline.subprocess, "run", side_effect=run_collect), \
             patch.object(raw, "publish_github"), patch.object(mirrors, "credential", return_value="fixture"), \
             patch.object(mirrors, "Api"), patch.object(mirrors, "mirror_cnb", return_value={"verified": True}), \
             patch.object(mirrors, "mirror_gitlab", return_value={"verified": True}), \
             patch.object(pipeline, "advance_processing", side_effect=pipeline.Pending("dispatched")):
            with self.assertRaisesRegex(pipeline.Pending, "dispatched"):
                pipeline.execute(self.plan_path, apply=True, repo=self.repo, state_root=state_root)

        self.assertTrue((directory / f"{stuck_tag}.abandoned.json").is_file())
        new_state = json.loads((directory / "state.json").read_text(encoding="utf-8"))
        self.assertEqual(new_state["cycle"], "202612-H2")
        self.assertEqual(new_state["period"], "20261217")
        self.assertFalse((directory / "cursor.json").exists())
        self.assertEqual(json.loads((directory / "priority-history.json").read_text(encoding="utf-8")), {"autohome": {"99": "2026-12-14"}})

        published_like = dict(stuck_state, raw_manifest_sha256="a" * 64)
        self.assertFalse(pipeline._is_unpublished_gap_batch(published_like))

    def test_repeated_same_day_gap_collector_failures_abandon_after_three_attempts(self):
        state_root = self.root / "state-repeat-fail"
        state_root.mkdir(mode=0o700)
        directory = state_root / self.plan["plan_id"]
        directory.mkdir(mode=0o700)
        _write_private(directory / "daily-tasks.json", {"period": "20261217", "rows": 0, "increment": "202612-H2", "last_tag": "aws-raw-h2"})

        cst = pipeline.timezone(pipeline.timedelta(hours=8))
        now_utc = pipeline.datetime(2026, 12, 17, 10, 0, tzinfo=cst).astimezone(pipeline.timezone.utc)

        class FrozenDatetime(pipeline.datetime):
            @classmethod
            def now(cls, tz=None):
                return now_utc.astimezone(tz) if tz is not None else now_utc.replace(tzinfo=None)

        original_run = subprocess.run

        def fail_dcd(command, *args, **kwargs):
            if "scripts.collect_aws_autohome" in command:
                out = Path(command[command.index("--output") + 1])
                out.mkdir(parents=True, exist_ok=True)
                (out / "autohome-source.json").write_text('[{"品牌":"品牌","车系":"系列甲","车型名称":"款1","年款":"2026","车系ID":"1"}]', encoding="utf-8")
                return subprocess.CompletedProcess(command, 0)
            if "scripts.refresh_aws_dongchedi" in command:
                raise subprocess.CalledProcessError(1, command)
            return original_run(command, *args, **kwargs)

        with patch.object(pipeline, "PLAN", self.plan_path), patch.object(pipeline, "assert_aws"), \
             patch.object(pipeline, "datetime", FrozenDatetime), \
             patch.object(pipeline, "refresh_priority_rankings"), \
             patch.object(pipeline.subprocess, "run", side_effect=fail_dcd), \
             patch.object(mirrors, "credential", return_value="fixture"):
            for _ in range(2):
                with self.assertRaises(subprocess.CalledProcessError):
                    pipeline.execute(self.plan_path, apply=True, repo=self.repo, state_root=state_root)
            res = pipeline.execute(self.plan_path, apply=True, repo=self.repo, state_root=state_root)
            self.assertEqual(res["status"], "ABANDONED_GAP_COLLECTION")
            self.assertEqual(res["source"], "dongchedi")
            self.assertEqual(res["failures"], 3)
            final_state = json.loads((directory / "state.json").read_text(encoding="utf-8"))
            self.assertTrue(final_state["complete"])
            self.assertTrue(final_state["quarantined"])
