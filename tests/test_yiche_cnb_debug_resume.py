"""Yiche debug limits and resumption at the AWS collector boundary."""
import hashlib
import json
import os
from types import SimpleNamespace

import pytest

from scripts import collect_aws_yiche as yiche


def args(limit):
    return SimpleNamespace(series=["https://car.yiche.com/example/peizhi/"], discover=False,
                           max_series=limit, max_rows=limit, target_manifest=None,
                           runtime_seconds=120, resume_from=None)


def capture_collection(tmp_path, monkeypatch, options):
    runs = []

    def run(command, **kwargs):
        runs.append((command, kwargs))
        raise RuntimeError("captured before network")

    monkeypatch.setattr(yiche.subprocess, "run", run)
    before = os.umask(0o077)
    try:
        with pytest.raises(RuntimeError, match="captured before network"):
            yiche.collect(options, tmp_path)
    finally:
        os.umask(before)
    (command, kwargs), = runs
    if len(options.series) > 1 and not options.resume_from:
        assert kwargs["check"] is False
        assert 20 <= int(command[command.index("--time-limit")+1]) <= 100
    else:
        assert kwargs["check"] is True
        assert command[command.index("--time-limit")+1] == "100"
    return command


@pytest.mark.parametrize("limit", [1, 20, 30, 120])
@pytest.mark.parametrize("resume", [False, True])
def test_actual_main_args_obey_resume_and_debug_limits(tmp_path, monkeypatch, limit, resume):
    options = args(limit)
    first = capture_collection(tmp_path / "before", monkeypatch, options)
    assert first[first.index("--max-series")+1] == str(limit)
    assert "--resume-checkpoint" not in first
    assert first[first.index("--url")+1] == options.series[0]
    if resume:
        checkpoint = next((tmp_path / "before").glob("attempt-*")) / "checkpoint.json"
        checkpoint.write_text(json.dumps({"resume_state": {"pending": options.series}}))
        options.resume_from = checkpoint
        resumed = capture_collection(tmp_path / "after", monkeypatch, options)
        assert resumed[resumed.index("--resume-checkpoint")+1] == str(checkpoint)
        assert resumed[resumed.index("--resume-source-checkpoint-sha256")+1] == hashlib.sha256(checkpoint.read_bytes()).hexdigest()
        assert resumed[resumed.index("--resume-smoke-targets")+1] == str(limit)
        assert "--max-series" not in resumed and "--url" not in resumed


@pytest.mark.parametrize("limit", [1, 20, 30, 120])
def test_actual_fallback_keeps_debug_cap_without_resume(tmp_path, monkeypatch, limit):
    options = args(limit)
    options.series.append("https://car.yiche.com/second/peizhi/")
    cmd = capture_collection(tmp_path, monkeypatch, options)
    assert cmd[cmd.index("--max-series")+1] == "1"
    assert "--resume-checkpoint" not in cmd
    assert int(cmd[cmd.index("--item-timeout")+1]) <= 45
