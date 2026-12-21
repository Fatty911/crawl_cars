"""Dealer collection stays isolated and disabled on Actions after the AWS cutover."""
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
Cnb = ROOT / ".cnb.yml"
DEALER = ROOT / ".github/workflows/dealer-price-crawler.yml"


class DealerIsolationTests(unittest.TestCase):
    def setUp(self):
        self.workflow = yaml.safe_load(DEALER.read_text(encoding="utf-8"))
        self.job = self.workflow["jobs"]["crawl"]
        self.steps = self.job["steps"]
        self.commands = [step.get("run", "") for step in self.steps]
        self.script = "\n".join(self.commands)

    def test_base_attribute_jobs_exist(self):
        from scripts.aws_crawl_pipeline import SOURCES
        self.assertEqual(set(SOURCES), {"yiche", "autohome", "dongchedi"})
        for module, _, _ in SOURCES.values():
            self.assertTrue((ROOT / (module.replace(".", "/") + ".py")).is_file())

    def test_dealer_not_in_base_attribute_chain(self):
        from scripts.aws_crawl_pipeline import REQUIRED_SOURCES
        self.assertNotIn("scripts/crawl_dealer_prices.py", REQUIRED_SOURCES)
        self.assertNotIn("crawl_dealer_prices.py", Cnb.read_text(encoding="utf-8"))
        self.assertNotIn("crawl_dealer_prices.py", (ROOT / "scripts/aws_crawl_pipeline.py").read_text(encoding="utf-8"))

    def test_dealer_runs_in_its_own_job(self):
        self.assertIs(self.job["if"], False)
        self.assertEqual(self.workflow["concurrency"], {"group": "dealer-price-crawler", "cancel-in-progress": False})
        self.assertEqual(self.script.count("scripts/crawl_dealer_prices.py"), 1)
        for script in ("crawl_yiche.py", "crawl_dongchedi.py", "test_autohome.py", "aws_crawl_pipeline"):
            self.assertNotIn(script, self.script)

    def test_dealer_job_has_independent_timeout(self):
        self.assertEqual(self.job["timeout-minutes"], 60)
        self.assertNotIn("needs", self.job)

    def test_dealer_reads_live_baseline_not_repo_docs(self):
        self.assertIn("$PAGES_URL/data/latest.json", self.script)
        self.assertIn("test -s /tmp/latest.json", self.script)
        self.assertNotIn("docs/data", self.script)
        self.assertLess(self.script.index("test -s"), self.script.index("--series-input /tmp/latest.json"))

    def test_dealer_aborts_when_min_rows_not_met(self):
        command, = [x for x in self.commands if "scripts/crawl_dealer_prices.py" in x]
        self.assertIn("--min-rows 300", command)
        self.assertNotIn("||", command)

    def test_dealer_never_auto_retries(self):
        self.assertNotIn("retry", self.script)
        self.assertNotIn("failStages", self.job)
        self.assertNotIn("npc:go", self.script)

    def test_publish_enables_dealer_refresh(self):
        workflow = yaml.safe_load((ROOT / ".github/workflows/remerge-and-publish.yml").read_text(encoding="utf-8"))
        scripts = [step["run"] for job in workflow["jobs"].values() for step in job["steps"]
                   if "prepare_pages_payload.py" in step.get("run", "")]
        self.assertTrue(scripts)
        for script in scripts:
            self.assertIn("--refresh-dealer-prices", script)

class DealerScriptCapabilityTests(unittest.TestCase):
    """报价脚本自身必须真的支持限量与到点收尾，否则独立链路的边界是假的。"""

    def test_script_flags_exist(self) -> None:
        text = (ROOT / "scripts" / "crawl_dealer_prices.py").read_text(encoding="utf-8")
        self.assertIn("--time-limit", text)
        self.assertIn("--max-series", text)

    def test_timeout_keeps_partial_result(self) -> None:
        text = (ROOT / "scripts" / "crawl_dealer_prices.py").read_text(encoding="utf-8")
        self.assertIn("keeping partial result", text)


class CnbStrictYamlTests(unittest.TestCase):
    """CNB 的 YAML 解析比 PyYAML 严格，本地能过的配置在 CNB 会被拒。

    实测踩过的坑：插入报价 job 时重复写入了同名 job 键，
    PyYAML `safe_load` 静默接受（后者覆盖前者），而 CNB 直接返回
    `422 [CONFIG_ERROR] ... duplicated mapping key`，整个仓库无法触发构建。
    这类问题必须在本地拦住，否则只能靠线上报错发现。
    """

    def _load_strict(self, text: str):
        class StrictLoader(yaml.SafeLoader):
            pass

        duplicates: list[str] = []

        def _mapping(loader, node, deep=False):
            loader.flatten_mapping(node)
            seen: dict = {}
            for key_node, _value_node in node.value:
                key = loader.construct_object(key_node, deep=deep)
                if key in seen:
                    duplicates.append(f"{key!r} @ line {key_node.start_mark.line + 1}")
                seen[key] = True
            return yaml.SafeLoader.construct_mapping(loader, node, deep)

        StrictLoader.construct_mapping = _mapping
        try:
            yaml.load(text, Loader=StrictLoader)
        finally:
            pass
        return duplicates

    def test_no_duplicate_keys(self) -> None:
        text = Cnb.read_text(encoding="utf-8")
        duplicates = self._load_strict(text)
        self.assertEqual(duplicates, [], f".cnb.yml 存在重复 key（CNB 会拒）: {duplicates}")

    def test_dealer_job_appears_exactly_once(self) -> None:
        text = DEALER.read_text(encoding="utf-8")
        self.assertEqual(self._load_strict(text), [])
        self.assertEqual(list(yaml.safe_load(text)["jobs"]), ["crawl"])

    def test_dealer_job_indentation_is_valid(self) -> None:
        job = yaml.safe_load(DEALER.read_text(encoding="utf-8"))["jobs"]["crawl"]
        self.assertIsInstance(job["steps"], list)
        self.assertTrue(job["steps"])
        for step in job["steps"]:
            self.assertEqual(len(set(step) & {"uses", "run"}), 1)

if __name__ == "__main__":
    unittest.main()
