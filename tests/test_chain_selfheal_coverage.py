"""Exercise all active CNB jobs, including the data-only AWS acceptance route."""
from pathlib import Path

import pytest
import yaml

from scripts.aws_crawl_pipeline import CNB_ACCEPTANCE_STAGES

ROOT = Path(__file__).resolve().parents[1]
CONFIG = yaml.safe_load((ROOT / ".cnb.yml").read_text(encoding="utf-8"))


def check_jobs(config):
    jobs = {(group, key): entries for group in ("main", "$")
            for key, entries in config[group].items()}
    assert set(jobs) == {("main", "push"), ("main", "pull_request"),
                         ("main", "api_trigger"), ("$", "issue.open")}
    for (_, name), entries in jobs.items():
        assert isinstance(entries, list) and len(entries) == 1
        job, = entries
        assert job["stages"]
        if name == "api_trigger":
            assert tuple(stage["name"] for stage in job["stages"]) == CNB_ACCEPTANCE_STAGES
            assert not job.get("failStages") and not job.get("fail_stages")
            for stage in job["stages"]:
                assert not stage.get("type")
                assert "AWS_" in stage["script"]
                assert not any(cmd in stage["script"] for cmd in (
                    "git push", "crawl_yiche.py", "crawl_dealer_prices.py", "npc:go"))
        else:
            chain = job["failStages"]
            assert len(chain) == 3
            assert chain == jobs["main", "push"][0]["failStages"]
            assert chain[1]["type"] == "npc:go"
            assert chain[0]["name"].startswith("诊断-")
            assert "check_delivery_artifacts.py" in chain[-1]["script"]


def test_all_active_jobs_and_failure_routes():
    check_jobs(CONFIG)


@pytest.mark.parametrize("key", ["push", "pull_request", "api_trigger", "issue.open"])
def test_removed_guard_or_active_crawler_cannot_pass(key):
    import copy
    bad = copy.deepcopy(CONFIG)
    job = bad["$" if key == "issue.open" else "main"][key][0]
    if key == "api_trigger":
        job["failStages"] = [{"type": "npc:go"}]
    else:
        job["failStages"] = []
    with pytest.raises(AssertionError):
        check_jobs(bad)
