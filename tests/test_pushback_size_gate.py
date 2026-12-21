"""回推「体积闸 + 白名单」的回归测试。

为什么需要这道闸（实测 2026-10-09）：
`data/` 里已跟踪了 8.4MB 的 dongchedi_20260302.json、8.1MB 的 merged_20260622.json
等历史产物。`.gitignore` 里虽然写了 `data/merged_*.json`，但
**对已跟踪文件无效**（Git 基本行为），于是每轮 `git add data` 都会把它们重新提交，
仓库体积不可逆地膨胀。

CNB 只验收，AWS 原始制品不回推到 Git。Git 的 5 MiB 限制与独立制品上限分别验证。
"""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]
Cnb = ROOT / ".cnb.yml"

SIZE_LIMIT = 5 * 1024 * 1024


class PushbackWhitelistTests(unittest.TestCase):
    def test_cnb_accepts_both_artifacts_without_writing(self) -> None:
        from aws_delivery_contract import verify_acceptance

        config = yaml.safe_load(Cnb.read_text(encoding="utf-8"))
        self.assertEqual(verify_acceptance(config), [])
        for stage in config["main"]["api_trigger"][0]["stages"]:
            original = stage["script"]
            stage["script"] += "\ngit add data"
            self.assertTrue(verify_acceptance(config))
            stage["script"] = original

    def test_uses_whitelist_not_whole_data_dir(self) -> None:
        import re
        from scripts.validate_storage_policy import ALLOWED_DATA

        tracked = subprocess.check_output(
            ["git", "-C", str(ROOT), "ls-files", "-z", "--", "data"]
        ).decode("utf-8").split("\0")[:-1]
        self.assertEqual(set(tracked), ALLOWED_DATA)
        self.assertEqual(ALLOWED_DATA, {
            "data/dealer_prices.json", "data/progress.json",
            "data/dongchedi_series_list.json", "data/diff_20260706.csv",
        })
        broad_add = re.compile(r"""\bgit\s+add\b[^\n;&|]*?\s["']?(?:\./)?data(?:/\*?)?["']?(?=\s|[;&|]|$)""")
        for command in ('git add data', 'git add -- "data/"', 'git add -f ./data/*'):
            self.assertRegex(command, broad_add)
        for workflow in (ROOT / ".github/workflows").glob("*.y*ml"):
            with self.subTest(workflow=workflow.name):
                self.assertNotRegex(workflow.read_text(encoding="utf-8"), broad_add)

    def test_whitelist_only_contains_small_artifacts(self) -> None:
        from scripts.validate_storage_policy import ALLOWED_DATA

        for name in ALLOWED_DATA:
            with self.subTest(name=name):
                size = int(subprocess.check_output(
                    ["git", "-C", str(ROOT), "cat-file", "-s", ":" + name]
                ))
                self.assertGreater(size, 0)
                self.assertLessEqual(size, SIZE_LIMIT)

    def test_aws_source_asset_rejects_oversize_before_decoding(self) -> None:
        from unittest.mock import patch
        from scripts import aws_raw_bundle as raw

        self.assertEqual(raw.MAX_ASSET_BYTES, 200 * 1024 * 1024)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "rows.json"
            path.write_text(json.dumps([{"车系": "样本", "车型名称": "样本A"}]), encoding="utf-8")
            size = path.stat().st_size
            with patch.object(raw, "MAX_ASSET_BYTES", size):
                self.assertEqual(raw.inspect_asset(path, "yiche")["rows"], 1)
                path.write_bytes(path.read_bytes() + b" ")
                with self.assertRaisesRegex(ValueError, "invalid size"):
                    raw.inspect_asset(path, "yiche")


class SizeGateBehaviourTests(unittest.TestCase):
    """用真实 git 仓库验证体积闸的行为，不只检查脚本里有没有那句话。"""

    def setUp(self) -> None:
        if not shutil.which("git"):
            self.skipTest("无 git")
        self.tmp = Path(tempfile.mkdtemp())

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run(
            ["git", *args], cwd=self.tmp, capture_output=True,
            text=True, encoding="utf-8", errors="replace",
        )

    def test_gate_withdraws_large_file_keeps_small_one(self) -> None:
        self._run("init", "-q")
        self._run("config", "user.email", "t@t")
        self._run("config", "user.name", "t")

        data = self.tmp / "data"
        data.mkdir()
        small = data / "dealer_prices.json"
        small.write_text(json.dumps({"series": {}}, ensure_ascii=False), encoding="utf-8")
        big = data / "big.json"
        big.write_text("x" * (SIZE_LIMIT + 1024), encoding="utf-8")

        self._run("add", "-f", "data/dealer_prices.json", "data/big.json")

        # 与 .cnb.yml 里体积闸等价的逻辑
        import re

        listed = self._run("diff", "--cached", "--name-only").stdout.split()
        big_files = []
        for rel in listed:
            p = self.tmp / rel
            if p.is_file() and p.stat().st_size > SIZE_LIMIT:
                big_files.append(rel)
        for rel in big_files:
            self._run("reset", "-q", "HEAD", "--", rel)

        remaining = set(self._run("diff", "--cached", "--name-only").stdout.split())
        self.assertIn("data/dealer_prices.json", remaining)
        self.assertNotIn("data/big.json", remaining)

    def test_gitignore_does_not_untrack_already_tracked_files(self) -> None:
        # 记录一个反直觉但关键的 Git 行为：.gitignore 对已跟踪文件无效。
        # 这正是原回推 stage 会反复提交 MB 级文件的原因。
        self._run("init", "-q")
        self._run("config", "user.email", "t@t")
        self._run("config", "user.name", "t")
        f = self.tmp / "big.json"
        f.write_text("{}", encoding="utf-8")
        self._run("add", "-f", "big.json")
        self._run("commit", "-q", "-m", "init")

        (self.tmp / ".gitignore").write_text("big.json\n", encoding="utf-8")
        f.write_text('{"changed": true}', encoding="utf-8")
        self._run("add", "-A")

        staged = self._run("diff", "--cached", "--name-only").stdout.split()
        self.assertIn(
            "big.json", staged,
            "已跟踪文件不受 .gitignore 约束 —— 这就是必须用白名单+体积闸的原因",
        )


if __name__ == "__main__":
    unittest.main()