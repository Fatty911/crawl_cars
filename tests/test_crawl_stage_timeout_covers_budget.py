"""Check the actual time and resource ceilings of all three AWS collector units."""
import configparser
import subprocess
from pathlib import Path
from unittest.mock import patch

import pytest
from scripts import aws_crawl_pipeline as pipeline, aws_crawl_runtime as runtime


@pytest.mark.parametrize("source", ["autohome", "dongchedi", "yiche"])
@pytest.mark.parametrize("seconds", [60, 240, 3600])
def test_stage_timeout_covers_allocated_budget(source, seconds):
    module = pipeline.SOURCES[source][0]
    with patch.object(runtime.socket, "create_connection") as probe, \
            patch.object(runtime.subprocess, "run") as run:
        runtime.run_unit(module, ["--runtime-seconds", str(seconds)], "192.0.2.1", 22, seconds)
    probe.assert_called_once_with(("192.0.2.1", 22), timeout=3)
    run.assert_called_once()
    cmd = run.call_args.args[0]
    assert cmd[0] == "systemd-run"
    assert cmd[cmd.index("-m")+1:] == [module, "--worker", "--runtime-seconds", str(seconds)]
    assert run.call_args.kwargs["check"] is True
    assert {f"--property=RuntimeMaxSec={seconds}", "--property=MemoryMax=2G",
            "--property=TasksMax=64", "--property=IPAddressDeny=any",
            "--property=IPAddressAllow=localhost", "--wait", "--collect"} <= set(cmd)


def test_parent_covers_all_source_budgets():
    cfg = configparser.ConfigParser()
    cfg.read(Path(__file__).resolve().parents[1] / "deploy/crawl-cars-aws-pipeline.service")
    svc = cfg["Service"]
    assert svc["TimeoutStartSec"] == "6h"
    assert svc["Type"] == "oneshot"
    assert "scripts.aws_crawl_pipeline --apply" in svc["ExecStart"]
    assert len(pipeline.SOURCES) == 3
    assert 3 * (3600 + 90) < 6 * 3600


def test_denied_control_probe_never_starts_collection():
    with patch.object(runtime.socket, "create_connection", side_effect=TimeoutError), \
            patch.object(subprocess, "run") as run, pytest.raises(TimeoutError):
        runtime.run_unit("scripts.collect_aws_yiche", [], "192.0.2.1", 22, 240)
    run.assert_not_called()
