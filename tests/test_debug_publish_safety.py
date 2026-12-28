from __future__ import annotations

import csv
import json
import zlib
import importlib.util
import os
import subprocess
from datetime import datetime, timezone
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "scripts"


def load_validator_module():
    path = SCRIPTS / "validate_workflow_expectations.py"
    spec = importlib.util.spec_from_file_location("workflow_expectations_regression", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_zero_to_whole_module():
    path = SCRIPTS / "crawl_zero_to_whole_ratio.py"
    spec = importlib.util.spec_from_file_location("zero_to_whole_regression", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_merge_module():
    path = SCRIPTS / "merge_data.py"
    spec = importlib.util.spec_from_file_location("merge_data_regression", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_prepare_debug_module():
    path = SCRIPTS / "prepare_debug_merge_inputs.py"
    spec = importlib.util.spec_from_file_location("prepare_debug_merge_inputs_regression", path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load {path}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module



def _apply_publish_boundary_defaults(row: dict) -> None:
    """带数据来源的行必须满足发布边界（官方指导价 + 上市时间）才可发布。

    夹具统一补齐这两项；各用例自身的非法性（缺品牌、缺车型名称、易车身份不全、
    重复身份）仍由用例自己表达，不因此被掩盖。
    """
    if str(row.get("数据来源") or "").strip():
        # 价格必须逐行确定性地不同：SKU 级去重键含 (车系, 年款, 官方指导价, ...)，
        # 统一注入同一价格会把本应不同的身份判成重复行而合并掉。
        # 不能用 hash()——跨子进程不稳定，这里要跨进程可复现。
        digest = zlib.crc32(str(row.get("车型名称") or "").encode("utf-8")) % 40
        row.setdefault("官方指导价", f"{20 + digest / 10:.2f}万")
        row.setdefault("上市时间", "2026-01")


class ZeroToWholeRatioDateTests(unittest.TestCase):
    def test_dated_artifact_uses_shanghai_date_when_utc_is_previous_day(self) -> None:
        module = load_zero_to_whole_module()
        self.assertEqual("20260714", module.shanghai_datestamp(datetime(2026, 7, 13, 16, 30, tzinfo=timezone.utc)))


class PrepareDebugMergeInputsTests(unittest.TestCase):
    def merge_row(self, **overrides: str) -> dict[str, str]:
        row = {
            "品牌": "甲",
            "车系": "甲车系",
            "车系ID": "100",
            "车型名称": "A",
            "年款": "2026",
            "车款ID": "54529",
        }
        row.update(overrides)
        return row

    def run_prepare(
        self,
        stable: list[dict],
        debug: list[dict],
        *,
        debug_mode: str | None = None,
        trigger_source: str | None = None,
        source: str | None = None,
        partial: bool = False,
    ) -> tuple[subprocess.CompletedProcess[str], list[dict]]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            stable_path = root / "stable.json"
            debug_path = root / "debug.json"
            output_path = root / "prepared.json"
            stable_path.write_text(json.dumps(stable, ensure_ascii=False), encoding="utf-8")
            debug_path.write_text(json.dumps(debug, ensure_ascii=False), encoding="utf-8")
            command = [
                    sys.executable,
                    str(SCRIPTS / "prepare_debug_merge_inputs.py"),
                    "--stable",
                    str(stable_path),
                    "--debug",
                    str(debug_path),
                    "--output",
                    str(output_path),
                ]
            if source is not None:
                command.extend(["--source", source])
            if partial:
                command.append("--partial")
            env = os.environ.copy()
            env.pop("DEBUG_MODE", None)
            env.pop("TRIGGER_SOURCE", None)
            if debug_mode is not None:
                env["DEBUG_MODE"] = debug_mode
            if trigger_source is not None:
                env["TRIGGER_SOURCE"] = trigger_source
            result = subprocess.run(
                command,
                capture_output=True,
                env=env,
                text=True,
                check=False,
            )
            rows = json.loads(output_path.read_text(encoding="utf-8")) if output_path.exists() else []
            return result, rows

    def test_stable_row_wins_and_debug_only_identity_is_appended(self) -> None:
        stable = [
            self.merge_row(车型名称="A Max", 价格="stable"),
            self.merge_row(车系ID="101", 车型名称="A Pro", 年款="2025", 价格="stable-fallback"),
        ]
        debug = [
            self.merge_row(车型名称="A Max", 价格="debug"),
            self.merge_row(车系ID="101", 车型名称="A Pro", 年款="2025", 价格="debug-fallback"),
            self.merge_row(车系ID="102", 车型名称="A Ultra", 价格="new"),
        ]

        result, rows = self.run_prepare(stable, debug)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable + [debug[-1]], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(
            {
                "stable_input": 2,
                "stable_raw_input": 2,
                "stable_invalid_dropped": 0,
                "debug_input": 3,
                "debug_raw_input": 3,
                "debug_invalid_dropped": 0,
                "debug_duplicates_dropped": 0,
                "overlap_kept_stable": 2,
                "debug_added": 1,
                "debug_invalid_identity_dropped": 0,
                "output_rows": 3,
            },
            stats,
        )

    def test_incomplete_identity_fails_closed(self) -> None:
        incomplete = [{"品牌": "甲", "车系": "A", "车型名称": "A"}]
        result, _ = self.run_prepare(incomplete, [])
        self.assertNotEqual(0, result.returncode)

    def test_invalid_stable_rows_are_audited_and_excluded_before_identity_merge(self) -> None:
        valid_stable = self.merge_row(价格="stable")
        valid_debug = self.merge_row(车系ID="101", 车型名称="B", 价格="debug")
        stable = [
            dict(valid_stable),
            self.merge_row(车系ID="102", 车型名称="", 价格="missing-model"),
            self.merge_row(车系ID="103", 年款="", 车型名称="缺少年款", 价格="missing-year"),
        ]
        debug = [dict(valid_stable, 价格="debug-overlap"), valid_debug]

        result, rows = self.run_prepare(stable, debug)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid_stable, valid_debug], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(3, stats["stable_raw_input"])
        self.assertEqual(2, stats["stable_invalid_dropped"])
        self.assertEqual(1, stats["stable_invalid_model_name_dropped"])
        self.assertEqual(1, stats["stable_invalid_year_dropped"])
        self.assertEqual(2, stats["output_rows"])

    def test_dongchedi_merge_filter_allows_series_identity_without_model_id(self) -> None:
        module = load_prepare_debug_module()
        row = self.merge_row(数据来源="仅懂车帝", 车款ID="")

        valid, stats = module.filter_merge_identity_rows([row])

        self.assertEqual([row], valid)
        self.assertEqual(1, stats["valid"])
        self.assertEqual(0, stats["invalid_dropped"])

    def test_dongchedi_partial_context_allows_raw_rows_without_model_id(self) -> None:
        module = load_prepare_debug_module()
        row = self.merge_row(数据来源="", 车款ID="")
        previous = os.environ.get("TRIGGER_SOURCE")
        os.environ["TRIGGER_SOURCE"] = "dongchedi-crawl"
        try:
            valid, stats = module.filter_merge_identity_rows([row])
        finally:
            if previous is None:
                os.environ.pop("TRIGGER_SOURCE", None)
            else:
                os.environ["TRIGGER_SOURCE"] = previous

        self.assertEqual([row], valid)
        self.assertEqual(1, stats["valid"])
        self.assertEqual(0, stats["invalid_dropped"])

    def test_explicit_dongchedi_context_allows_non_trigger_partial_without_model_id(self) -> None:
        stable = [self.merge_row(数据来源="仅懂车帝", 车款ID="")]
        incoming = self.merge_row(数据来源="", 车系ID="101", 车型名称="B", 车款ID="")

        result, rows = self.run_prepare(
            stable,
            [incoming, dict(incoming)],
            debug_mode="false",
            trigger_source="autohome-crawl",
            source="dongchedi",
            partial=True,
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable + [incoming], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["debug_duplicates_dropped"])

    def test_yiche_partial_keeps_every_stable_identity_and_adds_new_rows(self) -> None:
        stable = [
            self.merge_row(数据来源="仅易车", 易车上市状态="approved", 价格="stable"),
            self.merge_row(数据来源="仅易车", 易车上市状态="approved", 车系ID="101", 车款ID="54530", 车型名称="旧款", 价格="old-only"),
        ]
        overlap = self.merge_row(数据来源="仅易车", 易车上市状态="approved", 价格="partial-overlap")
        added = self.merge_row(数据来源="仅易车", 易车上市状态="approved", 车系ID="102", 车款ID="54531", 车型名称="新增款", 价格="new")

        result, rows = self.run_prepare(
            stable,
            [overlap, added, dict(added)],
            debug_mode="false",
            trigger_source="yiche-crawl",
            source="yiche",
            partial=True,
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable + [added], rows)
        module = load_prepare_debug_module()
        stable_keys = {module.identity_key(row) for row in stable}
        output_keys = {module.identity_key(row) for row in rows}
        self.assertTrue(stable_keys.issubset(output_keys))
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["debug_duplicates_dropped"])
        self.assertEqual(1, stats["debug_added"])

    def test_raw_rows_without_model_id_still_fail_without_dongchedi_context(self) -> None:
        module = load_prepare_debug_module()
        row = self.merge_row(数据来源="", 车款ID="")
        previous = os.environ.pop("TRIGGER_SOURCE", None)
        try:
            valid, stats = module.filter_merge_identity_rows([row])
        finally:
            if previous is not None:
                os.environ["TRIGGER_SOURCE"] = previous

        self.assertEqual([], valid)
        self.assertEqual(0, stats["valid"])
        self.assertEqual(1, stats["invalid_model_id_dropped"])
        self.assertEqual(1, stats["invalid_dropped"])

    def test_dongchedi_merge_filter_still_drops_missing_identity(self) -> None:
        module = load_prepare_debug_module()
        row = self.merge_row(数据来源="仅懂车帝", 车系="", 车系ID="", 车款ID="")

        valid, stats = module.filter_merge_identity_rows([row])

        self.assertEqual([], valid)
        self.assertEqual(0, stats["valid"])
        self.assertEqual(1, stats["invalid_dropped"])

    def test_publish_sources_still_require_model_id_in_merge_filter(self) -> None:
        module = load_prepare_debug_module()
        rows = [
            self.merge_row(数据来源="仅汽车之家", 车款ID=""),
            self.merge_row(数据来源="仅易车", 车款ID="", 易车上市状态="approved"),
        ]

        valid, stats = module.filter_merge_identity_rows(rows)

        self.assertEqual([], valid)
        self.assertEqual(0, stats["valid"])
        self.assertEqual(2, stats["invalid_model_id_dropped"])
        self.assertEqual(2, stats["invalid_dropped"])



    def test_autohome_partial_dedupes_incoming_rows_after_strict_filter(self) -> None:
        stable = [self.merge_row(车款ID="", 价格="old-invalid")]
        valid_debug = self.merge_row(车系ID="102", 车款ID="54531", 车型名称="C", 价格="first")
        duplicate_debug = dict(valid_debug, 价格="second")

        result, rows = self.run_prepare(
            stable,
            [valid_debug, duplicate_debug],
            debug_mode="false",
            trigger_source="autohome-crawl",
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid_debug], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["debug_duplicates_dropped"])
        self.assertEqual(1, stats["debug_added"])
        self.assertEqual(1, stats["output_rows"])

    def test_invalid_stable_rows_can_be_replaced_by_valid_partial_rows(self) -> None:
        stable = [
            self.merge_row(车款ID="", 价格="missing-id"),
            self.merge_row(车系ID="101", 车款ID="abc", 车型名称="B", 价格="dirty-id"),
        ]
        valid_debug = self.merge_row(车系ID="102", 车款ID="54531", 车型名称="C", 价格="debug")

        result, rows = self.run_prepare(stable, [valid_debug])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid_debug], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(2, stats["stable_raw_input"])
        self.assertEqual(2, stats["stable_invalid_dropped"])
        self.assertEqual(2, stats["stable_invalid_model_id_dropped"])
        self.assertEqual(1, stats["output_rows"])

    def test_latin_commercial_autohome_series_survives_strict_merge_filter(self) -> None:
        model3 = self.merge_row(
            数据来源="仅汽车之家",
            品牌="特斯拉",
            车系="Model 3",
            车系ID="5346",
            车型名称="2022款 后轮驱动版",
            年款="2022",
            车款ID="54529",
        )
        ds9 = self.merge_row(
            数据来源="仅汽车之家",
            品牌="雪铁龙",
            车系="DS 9",
            车系ID="5001",
            车型名称="2024款 歌剧院版",
            年款="2024",
            车款ID="60001",
        )
        mini = self.merge_row(
            数据来源="仅汽车之家",
            品牌="宝马",
            车系="MINI",
            车系ID="5002",
            车型名称="2024款 Cooper",
            年款="2024",
            车款ID="60002",
        )
        invalid_rows = [
            self.merge_row(数据来源="仅汽车之家", 品牌="特斯拉", 车系="modely-6224", 车型名称="2026款 Pro", 年款="2026", 车款ID="60003"),
            self.merge_row(数据来源="仅汽车之家", 品牌="特斯拉", 车系="", 车型名称="2026款 Pro", 年款="2026", 车款ID="60004"),
            self.merge_row(数据来源="仅汽车之家", 品牌="特斯拉", 车系="Model 3", 车型名称="2026款 Pro", 年款="2026", 车款ID=""),
            self.merge_row(数据来源="仅汽车之家", 品牌="特斯拉", 车系="Model 3", 车型名称="2026款 Pro", 年款="2026", 车款ID="abc"),
            self.merge_row(数据来源="仅汽车之家", 品牌="特斯拉", 车系="Model 3", 车型名称="2026款 Pro", 年款="", 车款ID="60005"),
        ]

        result, rows = self.run_prepare([model3, ds9], [mini] + invalid_rows)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([model3, ds9, mini], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(5, stats["debug_invalid_dropped"])
        self.assertEqual(2, stats["debug_invalid_series_dropped"])
        self.assertEqual(2, stats["debug_invalid_model_id_dropped"])
        self.assertEqual(1, stats["debug_invalid_year_dropped"])
        self.assertIn(model3, rows)

    def test_empty_or_duplicate_input_fails_closed(self) -> None:
        row = self.merge_row()
        for stable, debug in [([], [row]), ([row], []), ([row, row], [row]), ([row], [row, row])]:
            with self.subTest(stable=len(stable), debug=len(debug)):
                result, _ = self.run_prepare(stable, debug)
                self.assertNotEqual(0, result.returncode)

    def test_dongchedi_partial_dedupes_incoming_rows_but_stable_still_wins(self) -> None:
        stable = [self.merge_row(价格="stable")]
        first_new = self.merge_row(车系ID="101", 车型名称="B", 价格="first")
        debug = [
            self.merge_row(价格="debug"),
            self.merge_row(价格="debug-duplicate"),
            first_new,
            self.merge_row(车系ID="101", 车型名称="B", 价格="second"),
        ]

        result, rows = self.run_prepare(
            stable,
            debug,
            debug_mode="false",
            trigger_source="dongchedi-crawl",
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable + [first_new], rows)
        self.assertEqual(
            {
                "stable_input": 1,
                "stable_raw_input": 1,
                "stable_invalid_dropped": 0,
                "debug_input": 4,
                "debug_raw_input": 4,
                "debug_invalid_dropped": 0,
                "debug_duplicates_dropped": 2,
                "overlap_kept_stable": 1,
                "debug_added": 1,
                "debug_invalid_identity_dropped": 0,
                "output_rows": 2,
            },
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_dongchedi_partial_drops_invalid_debug_identity_without_expanding_output(self) -> None:
        stable = [{"车系ID": "100", "品牌": "甲", "车系": "甲车系", "车型名称": "A", "年款": "2026", "车款ID": "54529", "价格": "stable"}]
        valid_new = {"车系ID": "101", "品牌": "甲", "车系": "甲车系", "车型名称": "B", "年款": "2026", "车款ID": "54530", "价格": "new"}
        dirty = {"车系ID": "102", "品牌": "坏数据", "年款": "", "价格": "dirty"}

        result, rows = self.run_prepare(
            stable,
            [dirty, valid_new],
            debug_mode="false",
            trigger_source="dongchedi-crawl",
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable + [valid_new], rows)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["debug_invalid_identity_dropped"])
        self.assertEqual(1, stats["debug_added"])
        self.assertEqual(2, stats["output_rows"])

    def test_dongchedi_partial_dedupe_never_allows_duplicate_stable_input(self) -> None:
        row = self.merge_row()

        result, _ = self.run_prepare(
            [row, dict(row)],
            [row],
            debug_mode="false",
            trigger_source="dongchedi-crawl",
        )

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable input contains duplicate identities", result.stderr)

    def test_partial_dedupe_environment_fails_closed_outside_normal_dongchedi(self) -> None:
        row = self.merge_row()
        cases = [
            (None, "dongchedi-crawl"),
            ("", "dongchedi-crawl"),
            ("true", "dongchedi-crawl"),
            ("TRUE", "dongchedi-crawl"),
            (None, None),
        ]
        for debug_mode, trigger_source in cases:
            with self.subTest(debug_mode=debug_mode, trigger_source=trigger_source):
                result, _ = self.run_prepare(
                    [row],
                    [row, dict(row)],
                    debug_mode=debug_mode,
                    trigger_source=trigger_source,
                )
                self.assertNotEqual(0, result.returncode)
                self.assertIn("debug input contains duplicate identities", result.stderr)

    def test_missing_series_id_is_dropped_before_merge_identity(self) -> None:
        stable: list[dict[str, str]] = []
        debug = [
            self.merge_row(年款="2025"),
            self.merge_row(车型名称="A Pro", 年款="2025"),
            self.merge_row(年款="2026"),
        ]
        result, rows = self.run_prepare(stable, debug)
        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)

    def test_yiche_no_year_fails_closed(self) -> None:
        stable = [{"数据来源": "仅易车", "品牌": "甲", "车系": "A", "车型名称": "易车受限款", "年款": "", "价格": "stable"}]
        debug = [
            {"数据来源": "仅易车", "品牌": "甲", "车系": "A", "车型名称": "易车受限款", "年款": "-", "价格": "debug"},
            {"数据来源": "仅易车", "品牌": "甲", "车系": "A", "车型名称": "易车新增款", "年款": "", "价格": "new"},
        ]

        result, rows = self.run_prepare(stable, debug)

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)

    def test_yiche_no_year_without_brand_or_series_fails_closed(self) -> None:
        row = {"数据来源": "仅易车", "品牌": "甲", "车型名称": "易车受限款", "年款": ""}

        result, rows = self.run_prepare([row], [row])

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)

    def test_yiche_no_year_without_model_still_fails_closed(self) -> None:
        row = {"数据来源": "仅易车", "品牌": "甲", "车系": "A", "车型名称": "", "年款": ""}

        result, _ = self.run_prepare([row], [row])

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)

    def test_non_yiche_no_year_still_fails_closed(self) -> None:
        row = {"数据来源": "仅懂车帝", "品牌": "甲", "车系": "A", "车型名称": "未知年款", "年款": ""}

        result, _ = self.run_prepare([row], [row])

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)

    def test_yiche_explicit_year_uses_existing_year_identity(self) -> None:
        stable = [{"数据来源": "仅易车", "品牌": "甲", "车系": "甲车系", "车型名称": "易车旧款", "年款": "2021", "价格": "stable", "易车上市状态": "approved", "车款ID": "1001"}]
        debug = [{"数据来源": "仅易车", "品牌": "甲", "车系": "甲车系", "车型名称": "易车旧款", "年款": "2021", "价格": "debug", "易车上市状态": "approved", "车款ID": "1001"}]

        result, rows = self.run_prepare(stable, debug)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(stable, rows)

    def test_duplicate_yiche_no_year_minimal_identity_fails_closed(self) -> None:
        row = {"数据来源": "仅易车", "车型名称": "易车受限款", "年款": ""}

        result, _ = self.run_prepare([row, dict(row)], [row])

        self.assertNotEqual(0, result.returncode)
        self.assertIn("stable and debug inputs must both be non-empty", result.stderr)


class VerifyPublishSupersetTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.merge_data = load_merge_module()

    def run_verify(self, baseline: list[dict], candidate: list[dict]) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as tmp:
            for row in baseline + candidate:
                row.setdefault("品牌", "测试品牌")
                _apply_publish_boundary_defaults(row)
            root = Path(tmp)
            baseline_path = root / "baseline.json"
            candidate_path = root / "candidate.json"
            baseline_path.write_text(json.dumps(baseline, ensure_ascii=False), encoding="utf-8")
            candidate_path.write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
            return subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS / "verify_publish_superset.py"),
                    "--baseline",
                    str(baseline_path),
                    "--candidate",
                    str(candidate_path),
                ],
                capture_output=True,
                text=True,
                check=False,
            )

    def test_identity_superset_with_non_decreasing_rows_passes(self) -> None:
        baseline = [{"车系ID": "100", "车型名称": "A", "年款": "2026"}]
        candidate = baseline + [{"品牌": "乙", "车系": "B", "车型名称": "B Pro", "年款": "2025"}]

        result = self.run_verify(baseline, candidate)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(
            {"baseline_rows": 1, "candidate_rows": 2, "retained_rows": 1, "added_rows": 1, "missing_rows": 0,
             "evidenced_name_transitions": 0},
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_model_name_year_fallback_matches_explicit_baseline_year(self) -> None:
        # 假数据必须带齐发布身份必需字段（品牌/车系/车款ID）：
        # identity_key 要求 品牌+车系+车型名称+年款 且 车款ID 为数字，
        # 缺字段的行会被 publish_boundary_valid 整行过滤，
        # 于是「candidate 为空」而不是「身份缺失」——测的就不是要测的那条闸了。
        baseline = [{
            "品牌": "甲", "车系": "甲车系", "车系ID": "100",
            "车型名称": "A 2026款 Pro", "年款": "2026", "车款ID": "54529",
        }]
        candidate = [{
            "品牌": "甲", "车系": "甲车系", "车系ID": "100",
            "车型名称": "A 2026款 Pro", "年款": "", "车款ID": "54529",
        }]

        result = self.run_verify(baseline, candidate)

        self.assertEqual(0, result.returncode, result.stderr)

    def test_one_stable_and_twenty_five_debug_year_fallback_rows_verify(self) -> None:
        baseline = [{"品牌": "甲", "车系": "甲车系", "车系ID": "100", "车型名称": "A 2026款 Pro", "年款": "2026", "车款ID": "54529"}]
        debug_rows = [
            {
                "品牌": "甲",
                "车系": f"甲车系{index}",
                "车系ID": str(101 + index),
                "车型名称": f"{chr(66 + index)} 2026款 Pro",
                "年款": "",
                "车款ID": str(60000 + index),
            }
            for index in range(25)
        ]
        candidate = self.merge_data.norm_rows(baseline + debug_rows, "汽车之家")

        result = self.run_verify(baseline, candidate)

        self.assertEqual(26, len(candidate))
        self.assertTrue(all(row["年款"] == "2026" for row in candidate))
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(
            {"baseline_rows": 1, "candidate_rows": 26, "retained_rows": 1, "added_rows": 25, "missing_rows": 0,
             "evidenced_name_transitions": 0},
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_norm_rows_preserves_explicit_year_when_model_name_has_other_year(self) -> None:
        rows = [{"车系ID": "100", "车型名称": "A 2026款 Pro", "年款": "2025"}]

        normalized = self.merge_data.norm_rows(rows, "汽车之家")

        self.assertEqual("2025", normalized[0]["年款"])

    def test_norm_rows_keeps_unparseable_missing_year_fail_closed(self) -> None:
        rows = [{"车系ID": "100", "车型名称": "A Pro", "年款": ""}]

        normalized = self.merge_data.norm_rows(rows, "汽车之家")
        result = self.run_verify([{"车系ID": "100", "车型名称": "A Pro", "年款": "2026"}], normalized)

        self.assertEqual("", normalized[0]["年款"])
        self.assertNotEqual(0, result.returncode)

    def test_yiche_no_year_superset_fails_closed(self) -> None:
        baseline = [{"数据来源": "仅易车", "品牌": "甲", "车系": "A", "车型名称": "易车受限款", "年款": ""}]
        candidate = baseline + [{"车系ID": "100", "车型名称": "A", "年款": "2026"}]

        result = self.run_verify(baseline, candidate)

        self.assertNotEqual(0, result.returncode)

    def test_autohome_baseline_without_car_id_is_dropped_before_superset_check(self) -> None:
        baseline = [
            {
                "数据来源": "仅汽车之家",
                "品牌": "甲",
                "车系": "甲车系",
                "车系ID": "100",
                "车型名称": "甲 2026款 Pro",
                "年款": "2026",
            }
        ]
        candidate = [
            {
                "数据来源": "仅懂车帝",
                "品牌": "乙",
                "车系": "乙车系",
                "车系ID": "200",
                "车型名称": "乙 2026款 Pro",
                "年款": "2026",
                "易车上市状态": "approved",
                "车款ID": "1001",
            }
        ]

        result = self.run_verify(baseline, candidate)

        self.assertNotEqual(0, result.returncode)
        self.assertIn("2022+ baseline and candidate must both be non-empty", result.stderr)

    def test_merge_single_row_and_single_source_rows_backfill_model_name_year(self) -> None:
        merged = self.merge_data.merge_single_row(
            {"车系ID": "100", "车型名称": "A 2026款 Pro", "年款": "-"},
            {"车系ID": "100", "车型名称": "A 2026款 Pro", "年款": ""},
        )
        autohome_only = self.merge_data.norm_rows([{"车系ID": "101", "车型名称": "B 2026款 Pro", "年款": ""}], "汽车之家")
        dongchedi_only = self.merge_data.norm_rows([{"车系ID": "102", "车型名称": "C 2026款 Pro", "年款": "-"}], "懂车帝")

        self.assertEqual("2026", merged["年款"])
        self.assertEqual("2026", autohome_only[0]["年款"])
        self.assertEqual("2026", dongchedi_only[0]["年款"])

    def test_missing_identity_fails_even_when_candidate_has_more_rows(self) -> None:
        # 候选行数多于基线（3>2）也不能掩盖「基线身份丢失」——
        # 这正是 superset 校验存在的意义：行数变多不等于数据没丢。
        # 字段完整性要求见 test_model_name_year_fallback_matches_explicit_baseline_year。
        baseline = [
            {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
             "车型名称": "A", "年款": "2026", "车款ID": "54529"},
            {"品牌": "乙", "车系": "乙车系", "车系ID": "101",
             "车型名称": "B", "年款": "2026", "车款ID": "54530"},
        ]
        candidate = [
            {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
             "车型名称": "A", "年款": "2026", "车款ID": "54529"},
            {"品牌": "丙", "车系": "丙车系", "车系ID": "200",
             "车型名称": "C", "年款": "2026", "车款ID": "54531"},
            {"品牌": "丁", "车系": "丁车系", "车系ID": "201",
             "车型名称": "D", "年款": "2026", "车款ID": "54532"},
            {"品牌": "戊", "车系": "戊车系", "车系ID": "202",
             "车型名称": "E", "年款": "2026", "车款ID": "54533"},
        ]

        result = self.run_verify(baseline, candidate)

        self.assertNotEqual(0, result.returncode)
        self.assertIn("missing", result.stderr.lower())

    def test_row_count_decrease_fails_closed(self) -> None:
        # 基线两个**无法被 dedupe 合并**的 SKU，候选只剩一个 → 行数下降，必须 fail closed。
        #
        # 关键：dedupe 键在有车款ID 时是
        # 「("sku", 车款ID, 年款, 官方指导价, 配置签名, 核心 token)」，无车款ID 时
        # 才是「车系 + 年款 + 官方指导价 + 配置签名」。所以想造出「dedupe 后仍是
        # 2 行」的基线，必须让两行在**价格或配置（或车款ID）**上有差异——
        # 两行完全相同会被合并成 1 行，基线就塌成 1 行，
        # 测到的就不再是「候选行数少于基线」。
        baseline = [
            {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
             "车型名称": "A 2026款 标准版", "年款": "2026", "车款ID": "54529",
             "官方指导价": "10.00万"},
            {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
             "车型名称": "A 2026款 旗舰版", "年款": "2026", "车款ID": "54530",
             "官方指导价": "20.00万"},
        ]
        candidate = [
            {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
             "车型名称": "A 2026款 标准版", "年款": "2026", "车款ID": "54529",
             "官方指导价": "10.00万"},
        ]

        result = self.run_verify(baseline, candidate)

        self.assertNotEqual(0, result.returncode)
        self.assertIn("row count", result.stderr.lower())

    def test_dedupe_key_separates_distinct_car_ids(self) -> None:
        # 语义变更记录（2026-10-15）：dedupe 键**已含车款ID**。
        # 旧语义是"同价同配置的不同车款ID 会被合并成 1 行"（当时记为已知限制，
        # 见 tests/test_sku_dedupe_by_id.py 的线上实测：14097 行里 1095 个车款ID
        # 出现多行——同一个 SKU 跨源/异名/异车系ID 各成一行）。现在键为
        # ("sku", 车款ID, 年款, 价格, 配置签名, 核心 token)：
        #   - 同 车款ID + 同 年款 + 同 token => 合并（修的就是这个）；
        #   - 不同 车款ID => 不再被无脑合并（本用例锁住这条）；
        #   - 年款不同 => 不合并（用户裁定：年款不同 = 不同 SKU）。
        row_a = {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
                 "车型名称": "A 2026款 标准版", "年款": "2026", "车款ID": "54529",
                 "官方指导价": "10.00万"}
        row_b = dict(row_a, 车款ID="54530")
        row_c = dict(row_a)          # 同 ID 同配置：来自另一个源的同一 SKU

        deduped = self.merge_data.dedupe_merged_rows([row_a, row_b, row_c])

        self.assertEqual(2, len(deduped),
                         "dedupe 键不再按车款ID 分行了？请同步更新本记录与 tests/test_sku_dedupe_by_id.py")
        self.assertEqual({"54529", "54530"}, {str(r.get("车款ID")) for r in deduped})

    def test_pre_2022_baseline_rows_do_not_block_2022_plus_publication(self) -> None:
        baseline = [
            {"车系ID": "old", "车型名称": "旧款", "年款": "2021"},
            {"车系ID": "new", "车型名称": "新款", "年款": "2022"},
        ]
        candidate = [{"车系ID": "new", "车型名称": "新款", "年款": "2022"}]

        result = self.run_verify(baseline, candidate)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(
            {"baseline_rows": 1, "candidate_rows": 1, "retained_rows": 1, "added_rows": 0, "missing_rows": 0,
             "evidenced_name_transitions": 0},
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_invalid_published_baseline_identity_is_dropped_but_candidate_stays_strict(self) -> None:
        baseline = [
            {"车系ID": "100", "车型名称": "A", "年款": "2026"},
            {"数据来源": "仅易车", "车型名称": "", "年款": ""},
        ]
        candidate = [
            {"车系ID": "100", "车型名称": "A", "年款": "2026"},
            {"车系ID": "101", "车型名称": "B", "年款": "2026"},
        ]

        result = self.run_verify(baseline, candidate)

        self.assertEqual(0, result.returncode, result.stderr)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(0, stats.get("missing_rows", 0))
        self.assertEqual(1, stats["baseline_rows"])

        invalid_candidate = candidate + [{"车型名称": "", "年款": ""}]
        result = self.run_verify(baseline, invalid_candidate)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(1, json.loads(result.stdout.strip().splitlines()[-1])["candidate_invalid_model_name_dropped"])


class PreservePublishBaselineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.merge_data = load_merge_module()

    def run_preserve(self, baseline: list[dict], candidate: list[dict]) -> tuple[subprocess.CompletedProcess[str], dict]:
        with tempfile.TemporaryDirectory() as tmp:
            for row in baseline + candidate:
                row.setdefault("品牌", "测试品牌")
                _apply_publish_boundary_defaults(row)
            root = Path(tmp)
            paths = {
                "baseline": root / "baseline.json",
                "merged_json": root / "merged.json",
                "merged_csv": root / "merged.csv",
                "filtered_json": root / "filtered.json",
                "filtered_csv": root / "filtered.csv",
            }
            paths["baseline"].write_text(json.dumps(baseline, ensure_ascii=False), encoding="utf-8")
            paths["merged_json"].write_text(json.dumps(candidate, ensure_ascii=False), encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS / "preserve_publish_baseline.py"),
                    "--baseline",
                    str(paths["baseline"]),
                    "--merged-json",
                    str(paths["merged_json"]),
                    "--merged-csv",
                    str(paths["merged_csv"]),
                    "--filtered-json",
                    str(paths["filtered_json"]),
                    "--filtered-csv",
                    str(paths["filtered_csv"]),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            outputs = {
                "merged_json": json.loads(paths["merged_json"].read_text(encoding="utf-8")),
                "merged_csv": self.read_csv(paths["merged_csv"]),
                "filtered_json": self.read_json(paths["filtered_json"]),
                "filtered_csv": self.read_csv(paths["filtered_csv"]),
                "temp_files": sorted(path.name for path in root.iterdir() if path.name.startswith(".")),
            }
            return result, outputs

    @staticmethod
    def read_json(path: Path) -> list[dict] | None:
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

    @staticmethod
    def read_csv(path: Path) -> list[dict] | None:
        if not path.exists():
            return None
        with path.open("r", encoding="utf-8-sig", newline="") as file:
            return list(csv.DictReader(file))

    @staticmethod
    def csv_rows(rows: list[dict], fieldnames: list[str]) -> list[dict[str, str]]:
        return [{field: str(row.get(field, "-")) for field in fieldnames} for row in rows]

    def test_baseline_wins_and_all_publish_assets_share_one_final_row_set(self) -> None:
        baseline = [
            {"车系ID": "old", "车型名称": "旧款", "年款": "2021", "价格": "old"},
            {"车系ID": "100", "车型名称": "A", "年款": "2026", "价格": "published"},
            {"车系ID": "101", "车型名称": "B", "年款": "2025", "价格": "published"},
        ]
        candidate = [
            {"车系ID": "old-debug", "车型名称": "旧调试款", "年款": "2021", "价格": "old-debug"},
            {"车系ID": "100", "车型名称": "A", "年款": "2026", "价格": "candidate"},
            {"车系ID": "102", "车型名称": "C", "年款": "2026", "价格": "new"},
        ]

        result, outputs = self.run_preserve(baseline, candidate)

        expected = baseline[1:] + [candidate[2]]
        expected_filtered = [row for row in expected if self.merge_data.filter_car(row)]
        header = self.merge_data.collect_fields(expected)
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(expected, outputs["merged_json"])
        self.assertEqual(self.csv_rows(expected, header), outputs["merged_csv"])
        narrow_filtered = self.merge_data.narrow_pages_rows(expected_filtered)
        self.assertEqual(narrow_filtered, outputs["filtered_json"])
        self.assertEqual(self.csv_rows(narrow_filtered, self.merge_data.collect_fields(narrow_filtered)), outputs["filtered_csv"])
        self.assertEqual([], outputs["temp_files"])
        self.assertEqual(
            {
                "baseline_rows": 2,
                "candidate_input_rows": 2,
                "overlap_kept_baseline": 1,
                "candidate_added": 1,
                "candidate_enriched": 0,
                "candidate_output_rows": 3,
            },
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_overlap_enriches_missing_fields_and_sources_without_overwriting_baseline(self) -> None:
        baseline = {
            "数据来源": "仅汽车之家",
            "品牌": "测试品牌",
            "车系": "A车系",
            "车系ID": "100",
            "车型名称": "A",
            "年款": "2026",
            "车款ID": "900",
            "价格": "published",
            "纯电续航里程": "",
            "轴距": "-",
            "baseline_only": "keep",
        }
        candidate = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "候选品牌",
            "车系": "候选车系",
            "车系ID": "100",
            "车型名称": "A",
            "年款": "2026",
            "车款ID": "900",
            "价格": "candidate",
            "纯电续航里程": "500",
            "轴距": "2800",
            "candidate_only": "new",
        }

        result, outputs = self.run_preserve([baseline], [candidate])

        expected = dict(
            baseline,
            数据来源="汽车之家+懂车帝",
            纯电续航里程="500",
            轴距="2800",
            candidate_only="new",
        )
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([expected], outputs["merged_json"])
        self.assertEqual(1, len(outputs["merged_json"]))
        self.assertEqual(
            {
                "baseline_rows": 1,
                "candidate_input_rows": 1,
                "overlap_kept_baseline": 1,
                "candidate_added": 0,
                "candidate_enriched": 1,
                "candidate_output_rows": 1,
            },
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    @staticmethod
    def alias_row(source: str, series_id: str, model: str, **overrides: str) -> dict[str, str]:
        row = {
            "数据来源": source,
            "品牌": "大众",
            "车系": "途观L",
            "车系ID": series_id,
            "车型名称": model,
            "年款": "2024",
            "官方指导价": "20万",
            "上市时间": "2024.01",
            "能源类型": "汽油",
            "级别": "中型SUV",
        }
        row.update(overrides)
        return row

    def test_cross_identity_dongchedi_alias_upgrades_source_without_removing_identity(self) -> None:
        baseline = self.alias_row("仅懂车帝", "101", "330TSI 两驱智享版", 车型ID="9001")
        candidate = self.alias_row(
            "汽车之家+懂车帝",
            "201",
            "途观L 2024款 330TSI 两驱智享版",
            车款ID="9002",
            candidate_only="new",
        )

        result, outputs = self.run_preserve([baseline], [candidate])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(2, len(outputs["merged_json"]))
        self.assertEqual("懂车帝+汽车之家", outputs["merged_json"][0]["数据来源"])
        self.assertEqual("101", outputs["merged_json"][0]["车系ID"])
        self.assertEqual("9001", outputs["merged_json"][0]["车型ID"])
        self.assertEqual("new", outputs["merged_json"][0]["candidate_only"])
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["candidate_alias_enriched"])
        self.assertEqual(1, stats["candidate_added"])

    def test_cross_identity_autohome_alias_upgrades_source(self) -> None:
        model = "途观L 2024款 330TSI 两驱智享版"
        baseline = self.alias_row("仅汽车之家", "101", model, 车款ID="9001")
        candidate = self.alias_row("汽车之家+懂车帝", "201", model, 车款ID="9002")

        result, outputs = self.run_preserve([baseline], [candidate])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("汽车之家+懂车帝", outputs["merged_json"][0]["数据来源"])
        self.assertEqual("101", outputs["merged_json"][0]["车系ID"])
        self.assertEqual("9001", outputs["merged_json"][0]["车款ID"])
        self.assertEqual(1, json.loads(result.stdout.strip().splitlines()[-1])["candidate_alias_enriched"])

    def test_cross_identity_alias_requires_candidate_to_contain_original_source(self) -> None:
        model = "330TSI 两驱智享版"
        baseline = self.alias_row("仅懂车帝", "101", model, 车型ID="9001")
        candidate = self.alias_row(
            "汽车之家+易车",
            "201",
            "途观L 2024款 " + model,
            车款ID="9002",
            易车上市状态="approved",
        )

        result, outputs = self.run_preserve([baseline], [candidate])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual("仅懂车帝", outputs["merged_json"][0]["数据来源"])
        self.assertNotIn("candidate_alias_enriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_cross_identity_alias_rejects_ambiguous_candidate(self) -> None:
        model = "330TSI 两驱智享版"
        baselines = [
            self.alias_row("仅懂车帝", "101", model, 车型ID="9001"),
            self.alias_row("仅懂车帝", "102", model, 车型ID="9002"),
        ]
        candidate = self.alias_row("汽车之家+懂车帝", "201", "途观L 2024款 " + model, 车款ID="9003")

        result, outputs = self.run_preserve(baselines, [candidate])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(["仅懂车帝", "仅懂车帝"], [row["数据来源"] for row in outputs["merged_json"][:2]])
        self.assertNotIn("candidate_alias_enriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_cross_identity_alias_rejects_low_score_and_hard_conflict(self) -> None:
        baselines = [
            self.alias_row("仅懂车帝", "101", "330TSI 两驱智享版", 车型ID="9001"),
            self.alias_row("仅懂车帝", "102", "330TSI 两驱 Max 5座", 车型ID="9002"),
        ]
        candidates = [
            self.alias_row("汽车之家+懂车帝", "201", "途观L 2024款 380TSI 两驱豪华版", 车款ID="9003"),
            self.alias_row("汽车之家+懂车帝", "202", "途观L 2024款 330TSI 四驱 Ultra 7座", 车款ID="9004"),
        ]

        result, outputs = self.run_preserve(baselines, candidates)

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(["仅懂车帝", "仅懂车帝"], [row["数据来源"] for row in outputs["merged_json"][:2]])
        self.assertNotIn("candidate_alias_enriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_current_single_source_replaces_stale_multi_source_association(self) -> None:
        stale_autohome = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "100",
            "车型名称": "乐道L60 2026款 85kWh Pro",
            "年款": "2026",
            "车款ID": "900",
            "电池容量(kWh)": "60",
            "stale_dongchedi_field": "drop",
        }
        current_autohome = {
            "数据来源": "仅汽车之家",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "100",
            "车型名称": "乐道L60 2026款 85kWh Pro",
            "年款": "2026",
            "车款ID": "900",
            "电池能量_kWh_": "85",
        }
        dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "100",
            "车型名称": "后驱Pro",
            "年款": "2026",
            "车型ID": "901",
            "电池容量(kWh)": "60",
            "上市时间": "2026.01",
            "官方指导价": "20万",
        }

        result, outputs = self.run_preserve(
            [stale_autohome, dongchedi],
            [current_autohome, dongchedi],
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([current_autohome, dongchedi], outputs["merged_json"])
        self.assertEqual(
            {
                "baseline_rows": 2,
                "candidate_input_rows": 2,
                "overlap_kept_baseline": 2,
                "candidate_added": 0,
                "candidate_enriched": 0,
                "candidate_deenriched": 1,
                "candidate_output_rows": 2,
            },
            json.loads(result.stdout.strip().splitlines()[-1]),
        )

    def test_single_source_candidate_does_not_retire_unproven_previous_match(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "问界",
            "车系": "问界M7",
            "车系ID": "100",
            "车型名称": "问界M7 2026款 Max 五座版",
            "年款": "2026",
            "车款ID": "900",
            "published_only": "keep",
        }
        current_autohome = dict(published, 数据来源="仅汽车之家")
        current_autohome.pop("published_only")
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "AITO",
            "车系": "问界M7",
            "车系ID": "101",
            "车型名称": "Max五座版",
            "年款": "2026",
            "车型ID": "901",
        }

        result, outputs = self.run_preserve(
            [published, current_dongchedi],
            [current_autohome, current_dongchedi],
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([published, current_dongchedi], outputs["merged_json"])
        self.assertNotIn("candidate_deenriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_explicit_ultra_basic_conflict_retires_stale_source(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "理想",
            "车系": "理想L6",
            "车系ID": "100",
            "车型名称": "理想L6 2026款 Ultra",
            "年款": "2026",
            "车款ID": "900",
            "stale_dongchedi_field": "drop",
        }
        current_autohome = dict(published, 数据来源="仅汽车之家")
        current_autohome.pop("stale_dongchedi_field")
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "理想",
            "车系": "理想L6",
            "车系ID": "101",
            "车型名称": "基本型",
            "年款": "2026",
            "车型ID": "901",
            "上市时间": "2026.01",
            "官方指导价": "20万",
        }

        result, outputs = self.run_preserve(
            [published, current_dongchedi],
            [current_autohome, current_dongchedi],
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([current_autohome, current_dongchedi], outputs["merged_json"])
        self.assertEqual(1, json.loads(result.stdout.strip().splitlines()[-1])["candidate_deenriched"])

    def test_basic_conflict_retires_source_when_current_autohome_row_is_missing(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "理想",
            "车系": "理想L6",
            "车系ID": "100",
            "车型名称": "理想L6 2026款 Ultra",
            "年款": "2026",
            "车款ID": "900",
            "published_only": "keep",
        }
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "理想",
            "车系": "理想L6",
            "车系ID": "101",
            "车型名称": "基本型",
            "年款": "2026",
            "车型ID": "901",
            "上市时间": "2026.01",
            "官方指导价": "20万",
        }

        result, outputs = self.run_preserve(
            [published],
            [current_dongchedi],
        )

        expected = dict(published, 数据来源="仅汽车之家")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([expected, current_dongchedi], outputs["merged_json"])
        self.assertEqual(1, json.loads(result.stdout.strip().splitlines()[-1])["candidate_deenriched"])

    def test_non_publishable_basic_row_does_not_retire_source_without_identity_overlap(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "理想汽车",
            "车系": "理想L6",
            "车系ID": "6950",
            "车型名称": "理想L6 2026款 Ultra",
            "年款": "2026",
            "车款ID": "77775",
        }
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "理想汽车",
            "车系": "理想L6",
            "车系ID": "5845",
            "车型名称": "基本型",
            "年款": "2026",
            "上市时间": "2026.07",
            "官方指导价": "暂无报价",
        }

        result, outputs = self.run_preserve(
            [published],
            [current_dongchedi],
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([published, current_dongchedi], outputs["merged_json"])
        self.assertNotIn("candidate_deenriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_internal_battery_conflict_retires_source_without_identity_overlap(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "100",
            "车型名称": "乐道L60 2026款 85kWh Pro",
            "年款": "2026",
            "车款ID": "900",
            "电池能量(kWh)": "85",
            "电池容量(kWh)": "60",
        }
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "101",
            "车型名称": "后驱Pro",
            "年款": "2026",
            "车型ID": "901",
            "电池容量(kWh)": "60",
        }

        result, outputs = self.run_preserve(
            [published],
            [current_dongchedi],
        )

        expected = dict(published, 数据来源="仅汽车之家")
        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([expected, current_dongchedi], outputs["merged_json"])
        self.assertEqual(1, json.loads(result.stdout.strip().splitlines()[-1])["candidate_deenriched"])

    def test_matching_battery_name_and_fields_keep_previous_source(self) -> None:
        published = {
            "数据来源": "汽车之家+懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "100",
            "车型名称": "乐道L60 2026款 60kWh Pro",
            "年款": "2026",
            "车款ID": "900",
            "电池能量(kWh)": "60",
            "电池容量(kWh)": "60",
            "published_only": "keep",
        }
        current_autohome = dict(published, 数据来源="仅汽车之家")
        current_autohome.pop("published_only")
        current_dongchedi = {
            "数据来源": "仅懂车帝",
            "品牌": "乐道",
            "车系": "乐道L60",
            "车系ID": "101",
            "车型名称": "后驱Pro",
            "年款": "2026",
            "车型ID": "901",
            "电池容量(kWh)": "60",
        }

        result, outputs = self.run_preserve(
            [published, current_dongchedi],
            [current_autohome, current_dongchedi],
        )

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([published, current_dongchedi], outputs["merged_json"])
        self.assertNotIn("candidate_deenriched", json.loads(result.stdout.strip().splitlines()[-1]))

    def test_invalid_empty_or_duplicate_inputs_fail_closed_without_temp_files(self) -> None:
        # 行必须带齐发布身份字段（品牌/车系/车型名称/年款）：
        # identity_key 与 publish_boundary_valid 都要求 车系 非空且非 slug，
        # 缺 车系 的行会被整行过滤，于是「非法输入」退化成「空输入」，
        # 测到的不是「非法输入必须 fail closed」这条闸。
        row = {"品牌": "甲", "车系": "甲车系", "车系ID": "100", "车型名称": "A", "年款": "2026"}
        missing_year = {"品牌": "甲", "车系": "甲车系", "车系ID": "100", "车型名称": "A"}
        cases = [
            # 基线里全是缺年款的行 → 全部非法 → 空基线，必须 fail closed
            ([missing_year], [row]),
            # 候选为空 → 无从preserve，必须 fail closed
            ([row], []),
        ]
        for baseline, candidate in cases:
            with self.subTest(baseline=len(baseline), candidate=len(candidate)):
                result, outputs = self.run_preserve(baseline, candidate)
                self.assertNotEqual(0, result.returncode)
                self.assertEqual([], outputs["temp_files"])

    def test_baseline_duplicate_identities_are_deduped_not_rejected(self) -> None:
        # 基线里的重复身份是**旧管线的历史产物**，实现有意去重并继续（见
        # preserve_publish_baseline.py:360「旧管线重复行」），不是非法输入。
        # 这里把该语义钉死，避免以后有人误改成 fail closed 而卡死真实发布。
        row = {"品牌": "甲", "车系": "甲车系", "车系ID": "100",
               "车型名称": "A", "年款": "2026", "车款ID": "54529"}
        candidate = dict(row)

        result, outputs = self.run_preserve([row, dict(row)], [candidate])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual(1, len(outputs["merged_json"]))

    def test_yiche_no_year_baseline_is_dropped(self) -> None:
        baseline = [{"数据来源": "仅易车", "车型名称": "易车受限款", "年款": "", "价格": "published"}]
        candidate = [
            {"数据来源": "仅易车", "车型名称": "易车受限款", "年款": "-", "价格": "candidate"},
            {"数据来源": "仅易车", "车型名称": "易车新增款", "年款": "", "价格": "new"},
        ]

        result, outputs = self.run_preserve(baseline, candidate)

        self.assertNotEqual(0, result.returncode)
        self.assertNotEqual(0, result.returncode)

    def test_invalid_published_baseline_identity_is_dropped_without_expanding_output(self) -> None:
        valid = {"车系ID": "100", "车型名称": "A", "年款": "2026", "价格": "published"}
        dirty = {"数据来源": "仅易车", "品牌": "", "车型名称": "", "年款": "", "价格": "dirty"}
        added = {"车系ID": "101", "车型名称": "B", "年款": "2026", "价格": "new"}

        result, outputs = self.run_preserve([valid, dirty], [valid, added])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid, added], outputs["merged_json"])
        self.assertNotIn(dirty, outputs["merged_json"])
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats.get("candidate_added", 0))
        self.assertEqual(2, stats["candidate_output_rows"])

    def test_matching_invalid_identity_in_candidate_is_dropped_not_preserved(self) -> None:
        valid = {"车系ID": "100", "车型名称": "A", "年款": "2026"}
        dirty = {"车系ID": "3014", "品牌": "", "车型名称": "", "年款": "2024"}

        result, outputs = self.run_preserve([valid, dirty], [valid, dirty])

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid], outputs["merged_json"])
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["candidate_invalid_brand_dropped"])

    def test_all_invalid_published_baseline_identities_still_fail_closed(self) -> None:
        dirty = {"数据来源": "仅易车", "品牌": "", "车型名称": "", "年款": ""}
        candidate = {"车系ID": "101", "车型名称": "B", "年款": "2026"}

        result, _ = self.run_preserve([dirty], [candidate])

        self.assertNotEqual(0, result.returncode)


class WorkflowValidatorTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.validator = load_validator_module()

    def check_mutated_merge(self, text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "merge-and-filter.yml"
            path.write_text(text, encoding="utf-8")
            errors: list[str] = []
            self.validator.check_merge_workflow(path, errors)
            return errors

    def check_mutated_crawler(self, workflow_name: str, text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / workflow_name
            path.write_text(text, encoding="utf-8")
            errors: list[str] = []
            self.validator.check_crawler_workflow(path, errors)
            return errors

    def check_mutated_yiche(self, text: str) -> list[str]:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "crawl-yiche.yml"
            path.write_text(text, encoding="utf-8")
            errors: list[str] = []
            self.validator.check_yiche_workflow(path, errors)
            return errors

    def test_debug_self_heal_without_exclusion_is_rejected(self) -> None:
        path = ROOT / ".github/workflows/crawl-dongchedi.yml"
        text = path.read_text(encoding="utf-8")
        # 定位 Auto-fix step2 步骤本身，只在该步骤内移除 debug 排除；
        # 前面的 setup 步骤可能包含相同的 if 表达式，不能成为替换目标。
        marker = "      - name: Auto-fix step2 error"
        self.assertIn(marker, text)
        needle = "steps.classify_step2.outputs.should_fix == 'true' && github.event.inputs.debug_mode != 'true'"
        self.assertIn(needle, text)
        local = text.index(needle, text.index(marker))
        mutated = text[:local] + text[local:].replace(
            needle,
            "steps.classify_step2.outputs.should_fix == 'true'",
            1,
        )
        errors = self.check_mutated_crawler(path.name, mutated)
        self.assertTrue(any("自动修复/重试路径" in error for error in errors))

    def test_dongchedi_debug_incomplete_must_fail_closed(self) -> None:
        path = ROOT / ".github/workflows/crawl-dongchedi.yml"
        text = path.read_text(encoding="utf-8")
        mutated = text.replace(
            'echo "failed=true" >> "$GITHUB_OUTPUT"',
            'echo "failed=false" >> "$GITHUB_OUTPUT"',
            1,
        )
        errors = self.check_mutated_crawler(path.name, mutated)
        self.assertTrue(any("失败关闭" in error for error in errors))

    def test_actual_dongchedi_cache_and_progress_paths_are_guarded(self) -> None:
        ignore = (ROOT / ".gitignore").read_text(encoding="utf-8")
        sync = (SCRIPTS / "git_sync_progress.sh").read_text(encoding="utf-8")
        self.assertIn("/scripts/dongchedi/json/", ignore)
        self.assertIn('"scripts/dongchedi/progress.json"', sync)
        self.assertIn("python3 scripts/merge_progress_json.py", sync)
        self.assertIn("if finish_rebase; then", sync)
        self.assertNotIn("finish_rebase || true", sync)

    def test_partial_autohome_upload_must_trigger_merge(self) -> None:
        path = ROOT / ".github/workflows/crawl-autohome.yml"
        text = path.read_text(encoding="utf-8")
        mutated = text.replace(
            "if: steps.upload_autohome.outcome == 'success'",
            "if: steps.upload_autohome.outcome == 'success' && steps.step1.outputs.complete == 'true'",
            1,
        )
        errors = self.check_mutated_crawler(path.name, mutated)
        self.assertTrue(any("自动触发合并" in error for error in errors))

    def test_bounded_yiche_run_must_enter_debug_merge_path(self) -> None:
        path = ROOT / ".github/workflows/crawl-yiche.yml"
        text = path.read_text(encoding="utf-8")
        mutated = text.replace(
            "-f debug_mode=\"$MERGE_DEBUG_MODE\"",
            "-f debug_mode=${{ github.event.inputs.debug_mode || 'false' }}",
            1,
        )
        errors = self.check_mutated_yiche(mutated)
        self.assertTrue(any("merge debug stable-first" in error for error in errors))

    def test_yiche_zero_input_resume_authentication_cannot_be_removed(self) -> None:
        path = ROOT / ".github/workflows/crawl-yiche.yml"
        text = path.read_text(encoding="utf-8")
        mutations = (
            text.replace("actions/workflows/crawl-yiche.yml/runs?status=success&per_page=100", "actions/runs?per_page=100", 1),
            text.replace('payload.get("status") != "partial"', 'payload.get("status") != "completed"', 1),
            text.replace('run.get("conclusion") != "success"', 'run.get("conclusion") != "failure"', 1),
            text.replace("load_resume_checkpoint(", "dict(", 1),
        )
        for mutated in mutations:
            with self.subTest():
                errors = self.check_mutated_yiche(mutated)
                self.assertTrue(any("自动续跑" in error for error in errors))

    def test_yiche_partial_upload_must_bind_and_trigger_safe_merge(self) -> None:
        yiche_path = ROOT / ".github/workflows/crawl-yiche.yml"
        yiche_text = yiche_path.read_text(encoding="utf-8")
        yiche_errors = self.check_mutated_yiche(
            yiche_text.replace("yiche-partial-data-{name_match.group(1)}-", "yiche-data-unbound-", 1)
        )
        self.assertTrue(any("stable/partial artifact" in error for error in yiche_errors))

        merge_text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        merge_errors = self.check_mutated_merge(
            merge_text.replace("--source yiche --partial --output yiche_partial_prepared.json", "--source yiche --output yiche_partial_prepared.json", 1)
        )
        self.assertTrue(any("易车 partial" in error for error in merge_errors))

    def test_partial_autohome_artifact_must_enter_safe_incremental_merge(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        errors = self.check_mutated_merge(text.replace("autoHome_partial_prepared.json", "autoHome_stable.json"))
        self.assertTrue(any("partial artifact" in error for error in errors))

    def test_partial_dongchedi_artifact_must_enter_safe_incremental_merge(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        errors = self.check_mutated_merge(text.replace("dongchedi_partial_prepared.json", "dongchedi_stable.json"))
        self.assertTrue(any("partial artifact" in error for error in errors))

    def test_both_current_half_partials_must_be_discovered_and_prepared_independently(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        mutations = (
            text.replace("--artifact-prefix autohome-partial-data-", "--artifact-prefix removed-autohome-", 1),
            text.replace("--artifact-prefix dongchedi-partial-data-", "--artifact-prefix removed-dongchedi-", 1),
            text.replace("--source autohome --partial --output autoHome_partial_prepared.json", "--source autohome --output autoHome_partial_prepared.json", 1),
            text.replace("--source dongchedi --partial --output dongchedi_partial_prepared.json", "--source autohome --partial --output dongchedi_partial_prepared.json", 1),
        )
        for mutated in mutations:
            with self.subTest():
                errors = self.check_mutated_merge(mutated)
                self.assertTrue(any("两个主源的同半月 partial" in error for error in errors))

    def test_merge_requires_one_nonempty_final_input_per_main_source(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        mutated = text.replace('test -s "${FINAL_DONGCHEDI_INPUT[0]}"', "true", 1)
        errors = self.check_mutated_merge(mutated)
        self.assertTrue(any("双主源输入唯一且非空" in error for error in errors))

    def test_partial_dedupe_environment_must_stay_on_download_step(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        debug_line = "          DEBUG_MODE: ${{ github.event.inputs.debug_mode || 'false' }}\n"
        missing = self.check_mutated_merge(text.replace(debug_line, "", 1))
        self.assertTrue(any("partial 去重边界" in error for error in missing))

        source_line = "          TRIGGER_SOURCE: ${{ github.event.inputs.trigger_source }}\n"
        moved = text.replace(source_line, "", 1)
        moved = moved.replace(
            "      - name: 安装合并依赖\n        run: pip install requests beautifulsoup4 lxml pdfplumber pypdf\n",
            "      - name: 安装合并依赖\n        env:\n"
            + source_line
            + "        run: pip install requests beautifulsoup4 lxml pdfplumber pypdf\n",
            1,
        )
        moved_errors = self.check_mutated_merge(moved)
        self.assertTrue(any("partial 去重边界" in error for error in moved_errors))

    def test_dongchedi_full_marker_requires_step2_completion(self) -> None:
        path = ROOT / ".github/workflows/crawl-dongchedi.yml"
        text = path.read_text(encoding="utf-8")
        mutated = text.replace(" && (steps.step2.outputs.complete == 'true' || steps.retry_step2.outputs.complete == 'true')", "", 1)
        errors = self.check_mutated_crawler(path.name, mutated)
        self.assertTrue(any("完成标记" in error for error in errors))

    def test_missing_prepare_reports_errors_without_traceback(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        errors = self.check_mutated_merge(text.replace("scripts/prepare_debug_merge_inputs.py", "scripts/removed.py"))
        self.assertTrue(errors)

    def test_prepare_after_merge_is_rejected(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        marker = "scripts/prepare_debug_merge_inputs.py"
        first, remainder = text.split(marker, 1)
        middle, last = remainder.split(marker, 1)
        mutated = first + marker + middle + "scripts/removed.py" + last + f"\n# {marker}\n"
        errors = self.check_mutated_merge(mutated)
        self.assertTrue(any("先规范化" in error or "stable-first" in error for error in errors))

    def test_debug_publish_baseline_preservation_cannot_be_removed(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        errors = self.check_mutated_merge(text.replace("scripts/preserve_publish_baseline.py", "scripts/removed.py"))
        self.assertTrue(any("基线保留" in error for error in errors))

    def test_verified_pages_release_binds_tag_to_run_and_attempt(self) -> None:
        # 发布由 GitHub Actions 执行，CNB 只验收同一不可变制品。
        text = (ROOT / ".github/workflows/remerge-and-publish.yml").read_text(encoding="utf-8")
        tag = 'TAG="cnb-data-${DATE}-remerged-verified-r${{ github.run_id }}a${{ github.run_attempt }}"'
        self.assertIn(tag, text)
        self.assertIn('python scripts/publish_github_release.py --site-dir site --repo "$GITHUB_REPOSITORY" '
                      '--tag "$TAG" --ref "$GITHUB_SHA"', text.split(tag, 1)[1])
        publisher = (ROOT / 'scripts/publish_github_release.py').read_text(encoding='utf-8')
        self.assertIn('CNB_BUILD_ID', publisher)
        self.assertIn('version tag already exists', publisher)
        self.assertIn('cnb-data-', publisher)

    def test_aws_publish_chain_runs_superset_audit_before_manifest(self) -> None:
        text = (ROOT / ".github/workflows/remerge-and-publish.yml").read_text(encoding="utf-8")
        for step in (
            "python scripts/merge_data.py",
            "python scripts/preserve_publish_baseline.py --partial-input",
            "python scripts/verify_publish_superset.py",
            "python scripts/prepare_pages_payload.py --input site/data/latest.json",
            "python scripts/prepare_pages_payload.py --input site/data/filtered.json",
            "python scripts/verify_publish_superset.py",
            "python scripts/audit_pages_payload.py",
            "--candidate site/data/latest.json",
            "--full-validation",
            "python scripts/audit_pages_payload.py",
            "--candidate site/data/filtered.json",
            "--full-validation",
            'json.dump(manifest, open("site/data/manifest.json", "w"',
            "python scripts/publish_github_release.py",
        ):
            self.assertIn(step, text, f"发布链缺少步骤或顺序有误 {step}")
            text = text.split(step, 1)[1]

    def test_cnb_checks_immutable_release_and_raw_provenance(self) -> None:
        text = (ROOT / ".cnb.yml").read_text(encoding="utf-8")
        for step in (
            'binding.get("assets") != expected',
            'python scripts/download_verified_release.py',
            'python scripts/prepare_cnb_pages.py',
            '("awsRawRelease", "AWS_RAW_RELEASE",',
            '("awsRawProducerCommit", "AWS_RAW_PRODUCER_COMMIT",',
            '("awsRawManifestSha256", "AWS_RAW_MANIFEST_SHA256",',
            'provenance.get(field) != expected',
        ):
            self.assertIn(step, text)
            text = text.split(step, 1)[1]

    def test_normal_stable_baselines_keep_independent_current_half_month_limits(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        for source in ("AUTOHOME", "DONGCHEDI"):
            with self.subTest(source=source):
                mutated = text.replace(
                    f'{source}_STABLE_MIN_DATE_ARGS=(--min-date "$MIN_ARTIFACT_DATE")',
                    f"{source}_STABLE_MIN_DATE_ARGS=()",
                    1,
                )
                errors = self.check_mutated_merge(mutated)
                self.assertTrue(any("普通半月限制" in error for error in errors))

    def test_missing_stable_artifact_delegates_to_safety_validation(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        self.assertIn(
            'echo "爬虫 stable artifact 尚未齐备，交由完整性校验安全跳过"\n            exit 0',
            text,
        )

    def test_partial_missing_stable_uses_pages_source_baseline_before_skip(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        fallback = "当前半月 stable artifact 不齐备，改用 Pages 已发布精确单源行作为缺失 stable 基线"
        self.assertIn(fallback, text)
        self.assertIn("merge-inputs/current-pages-latest.json", text)
        self.assertIn("autoHome_pages_baseline.json", text)
        self.assertIn("dongchedi_pages_baseline.json", text)
        self.assertLess(text.find(fallback), text.find('echo "爬虫 stable artifact 尚未齐备，交由完整性校验安全跳过"'))

    def test_partial_history_fallback_requires_exact_fresh_successful_attempt(self) -> None:
        text = (ROOT / ".github/workflows/merge-and-filter.yml").read_text(encoding="utf-8")
        mutations = (
            (text.replace("/attempts/$CRAWLER_RUN_ATTEMPT", "", 1), "精确成功 attempt"),
            (text.replace('"$RUN_CONCLUSION" != "success"', '"$RUN_CONCLUSION" != "failure"', 1), "精确成功 attempt"),
            (text.replace('"$ARTIFACT_DATE" < "$MIN_ARTIFACT_DATE"', '"$ARTIFACT_DATE" > "$MIN_ARTIFACT_DATE"', 1), "精确成功 attempt"),
            (text.replace('"$ARTIFACT_CREATED_AT" < "$RUN_STARTED_AT"', '"$ARTIFACT_CREATED_AT" > "$RUN_STARTED_AT"', 1), "精确成功 attempt"),
            (text.replace('"$ARTIFACT_CREATED_AT" > "$RUN_UPDATED_AT"', '"$ARTIFACT_CREATED_AT" < "$RUN_UPDATED_AT"', 1), "精确成功 attempt"),
            (text.replace('if [ "${#PARTIAL_ARTIFACTS[@]}" -gt 1 ]; then', 'if [ "${#PARTIAL_ARTIFACTS[@]}" -gt 2 ]; then', 1), "精确成功 attempt"),
            (text.replace("DONGCHEDI_STABLE_MIN_DATE_ARGS=()\n                fi", "AUTOHOME_STABLE_MIN_DATE_ARGS=()\n                  DONGCHEDI_STABLE_MIN_DATE_ARGS=()\n                fi", 1), "精确成功 attempt"),
            (text.replace("actions/artifacts/$PARTIAL_ARTIFACT_ID/zip", "actions/artifacts/by-name/zip", 1), "partial artifact"),
        )
        for mutated, expected_error in mutations:
            with self.subTest(expected_error=expected_error):
                errors = self.check_mutated_merge(mutated)
                self.assertTrue(any(expected_error in error for error in errors))


class MergePagesYearTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.merge_data = load_merge_module()

    def test_pages_year_filter_keeps_only_2022_and_newer(self) -> None:
        rows = [
            {"年款": "2021", "车型名称": "旧款"},
            {"年款": "2022", "车型名称": "新款"},
            {"年款": "-", "车型名称": "测试 2023款 Pro"},
            {"年款": "", "车型名称": "未知年款"},
            {"年款": "", "车型名称": "易车无年款", "数据来源": "仅易车"},
            {"年款": "", "车型名称": "易车补充无年款", "数据来源": "汽车之家+易车"},
            {"年款": "2021", "车型名称": "易车旧款", "数据来源": "仅易车"},
            {"年款": "", "车型名称": "懂车帝无年款", "数据来源": "仅懂车帝"},
        ]

        kept = [row["车型名称"] for row in rows if self.merge_data.keep_pages_year(row)]

        self.assertEqual(["新款", "测试 2023款 Pro"], kept)


class PagesPaginationTests(unittest.TestCase):
    def test_pages_supports_direct_page_jump(self) -> None:
        html = (ROOT / "docs/index.html").read_text(encoding="utf-8")
        script = (ROOT / "docs/app.js").read_text(encoding="utf-8")

        self.assertIn('id="pageJump" type="number"', html)
        self.assertIn('id="goPage"', html)
        # The shared pager binds click and Enter through the same submit helper.
        self.assertIn("CarsCore.bindPager(els,", script)
        self.assertIn("submit(els.pageJump, els.goPage,", script)
        self.assertIn("button?.addEventListener('click', commit)", script)
        self.assertIn("input.addEventListener('keydown'", script)
        self.assertIn("if (event.key !== 'Enter') return", script)
        self.assertIn("go(Math.max(1, Math.min(Number(els.pageJump.max) || 1, page)))", script)


if __name__ == "__main__":
    unittest.main()


class YicheDirtyPublishRegressionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.merge_data = load_merge_module()

    def test_keep_pages_year_drops_dirty_yiche_rows(self) -> None:
        rows = [
            {"数据来源": "仅易车", "品牌": "特斯拉", "车系": "modely-6224", "车型名称": "Model Y 2026款", "年款": "2026", "易车上市状态": "approved", "车款ID": "1001"},
            {"数据来源": "仅易车", "品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y", "年款": "-", "易车上市状态": "approved", "车款ID": "1001"},
            {"数据来源": "仅易车", "品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y 2026款", "年款": "2026", "易车上市状态": "unapproved"},
            {"数据来源": "仅易车", "品牌": "特斯拉", "车系": "特斯拉Model Y", "车型名称": "Model Y 2026款", "年款": "2026", "易车上市状态": "approved", "车款ID": "1001"},
        ]
        self.assertEqual([False, False, False, True], [self.merge_data.keep_pages_year(row) for row in rows])

class FilterPagesSourceBaselineTests(unittest.TestCase):
    def run_filter(self, rows: list[dict], source: str) -> tuple[subprocess.CompletedProcess[str], list[dict]]:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            input_path = root / "latest.json"
            output_path = root / "baseline.json"
            input_path.write_text(json.dumps(rows, ensure_ascii=False), encoding="utf-8")
            result = subprocess.run(
                [
                    sys.executable,
                    str(SCRIPTS / "filter_pages_source_baseline.py"),
                    "--input",
                    str(input_path),
                    "--output",
                    str(output_path),
                    "--source",
                    source,
                    "--min-rows",
                    "1",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            return result, json.loads(output_path.read_text(encoding="utf-8")) if output_path.exists() else []

    def test_pages_fallback_keeps_only_exact_single_source_and_reports_cross_source(self) -> None:
        rows = [
            {"数据来源": "仅懂车帝", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "官方指导价": "12.98万", "上市时间": "2026-01-01"},
            {"数据来源": "汽车之家+懂车帝(车系级)", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "官方指导价": "12.98万", "上市时间": "2026-01-01"},
            {"数据来源": "仅汽车之家", "品牌": "乙", "车系": "乙车系", "车型名称": "乙 2026款", "年款": "2026", "车款ID": "60001", "厂商指导价_元_": "129800", "上市时间": "2026-01-01"},
        ]

        result, output = self.run_filter(rows, "dongchedi")

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([rows[0]], output)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["cross_source_dropped"])
        self.assertEqual(1, stats["single_source"])

    def test_pages_fallback_drops_invalid_identity_before_writing_baseline(self) -> None:
        valid = {"数据来源": "仅汽车之家", "品牌": "甲", "车系": "甲车系", "车型名称": "甲 2026款", "年款": "2026", "车款ID": "54529", "厂商指导价_元_": "129800", "上市时间": "2026-01-01", "官方指导价": "129800"}
        dirty = {"数据来源": "仅汽车之家", "品牌": "甲", "车系": "modely-6224", "车型名称": "甲 2026款", "年款": "2026", "厂商指导价_元_": "129800", "上市时间": "2026-01-01"}

        result, output = self.run_filter([valid, dirty], "autohome")

        self.assertEqual(0, result.returncode, result.stderr)
        self.assertEqual([valid], output)
        stats = json.loads(result.stdout.strip().splitlines()[-1])
        self.assertEqual(1, stats["invalid_identity_dropped"])
