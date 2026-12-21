import json
import os
import shutil
from pathlib import Path
import subprocess

import pytest
import yaml

from scripts import finalize_npc_repair as repair


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    files = {
        ".cnb.yml": "main:\n  api_trigger:\n    - stages: [{name: normal, script: echo original}]\n      failStages: [{name: guard, script: echo protected}]\n  'crontab: 5 8 1,16 * *':\n    - failStages: [{name: guard, script: echo protected}]\n",
        "scripts/task.py": "VALUE = 1\n",
        "scripts/finalize_npc_repair.py": "# safety\n",
        "scripts/check_npc_free_quota.py": "# safety\n",
        "tests/test_original.py": "def test_original():\n    assert True\n",
        "AGENTS.md": "protected rules\n",
        "ai_tools/config.json": "{}\n",
        "docs/app.js": "const x = 1;\n",
    }
    for name, text in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
    subprocess.run(["git", "init", "-q"], cwd=root, check=True)
    subprocess.run(["git", "add", "."], cwd=root, check=True)
    subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                    "-c", "core.hooksPath=", "commit", "-qm", "fixture"], cwd=root, check=True)
    state = tmp_path / "state"
    repair.snapshot(root, state)
    return root, state


def mock_checks(command, **kwargs):
    return subprocess.CompletedProcess(command, 0, stdout="actual mocked executor success\n")


def proposal(root, state):
    (root / "scripts/task.py").write_text("VALUE = 2\n", encoding="utf-8")
    (root / "_fix_report_.md").write_text("Root cause and minimal fix\n", encoding="utf-8")
    repair.validate(root, state, runner=mock_checks)
    (root / "_review_result_.md").write_text("VERDICT: PASS\nIndependent evidence\n", encoding="utf-8")


def test_machine_allows_verified_reviewed_real_code_change(repo):
    root, state = repo
    proposal(root, state)
    assert repair.approved_changes(root, state) == ["scripts/task.py"]
    assert (state / "protected/tests/test_original.py").read_bytes() == (root / "tests/test_original.py").read_bytes()


@pytest.mark.parametrize("name", ["tests/test_original.py", "tests/test_new.py", "AGENTS.md",
    "ai_tools/config.json", "scripts/finalize_npc_repair.py", "scripts/check_npc_free_quota.py",
    "scripts/task.test.js", "scripts/test_hidden.py", "config/opencode.json"])
def test_rejects_protected_tracked_or_untracked_changes(repo, name):
    root, state = repo
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("tampered\n", encoding="utf-8")
    with pytest.raises(ValueError, match="PROTECTED_OR_UNAPPROVED"):
        repair.changed_files(root, json.loads((state / "baseline.json").read_text()))


def test_rejects_no_repair_and_cannot_claim_success(repo):
    root, state = repo
    with pytest.raises(ValueError, match="NO_REPAIR_CHANGES"):
        repair.validate(root, state, runner=mock_checks)


def test_allows_normal_workflow_fix_but_protects_fail_chain(repo):
    root, state = repo
    config = root / ".cnb.yml"
    config.write_text(config.read_text().replace("echo original", "echo repaired"), encoding="utf-8")
    baseline = json.loads((state / "baseline.json").read_text())
    assert repair.changed_files(root, baseline)[0] == [".cnb.yml"]
    config.write_text(config.read_text().replace("echo protected", "echo bypassed"), encoding="utf-8")
    with pytest.raises(ValueError, match="safety chains"):
        repair.changed_files(root, baseline)


def test_actual_test_exit_code_blocks_validation(repo):
    root, state = repo
    (root / "scripts/task.py").write_text("VALUE = 2\n")
    def failed(command, **kwargs):
        return subprocess.CompletedProcess(command, 7, stdout="failed pytest\n")
    with pytest.raises(subprocess.CalledProcessError) as failure:
        repair.validate(root, state, runner=failed)
    assert failure.value.returncode == 7
    assert not (state / "validated.json").exists()


@pytest.mark.parametrize("first", ["VERDICT: FAIL", " PASS", "VERDICT: PASSING", "Evidence: PASS"])
def test_exact_review_verdict_required(repo, first):
    root, state = repo
    proposal(root, state)
    (root / "_review_result_.md").write_text(first + "\n")
    with pytest.raises(ValueError, match="exactly"):
        repair.approved_changes(root, state)


def test_reviewer_cannot_change_source_or_repair_report(repo):
    root, state = repo
    proposal(root, state)
    (root / "scripts/task.py").write_text("VALUE = 3\n")
    with pytest.raises(ValueError, match="reviewer changed source"):
        repair.approved_changes(root, state)
    (root / "scripts/task.py").write_text("VALUE = 2\n")
    (root / "_fix_report_.md").write_text("reviewer tampered\n")
    with pytest.raises(ValueError, match="repair report"):
        repair.approved_changes(root, state)


@pytest.mark.parametrize("value", ["2", "3", "-1", "x", ""])
def test_bounded_retry_rejects_exhausted_or_invalid_counter(value):
    with pytest.raises(ValueError):
        repair.next_retry(value)


def test_finalize_retry_cap_blocks_before_any_git_mutation(repo, monkeypatch):
    root, state = repo
    monkeypatch.setenv("NPC_BUDGET_STATE", "RUN")
    monkeypatch.setenv("RETRY_COUNT", "2")
    def forbidden_git(*args):
        raise AssertionError("must not invoke git after retry cap")
    monkeypatch.setattr(repair, "git", forbidden_git)
    with pytest.raises(ValueError, match="RETRY_CAP_REACHED"):
        repair.finalize(root, state)


def test_retry_pins_sha_and_nested_env_and_checks_acceptance():
    captured = {}
    class Response:
        status = 201
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def read(self):
            return b'{"success":true,"sn":"cnb-fixture"}'
    def open_request(request, timeout):
        captured["body"] = json.loads(request.data)
        captured["request"] = request
        return Response()
    repair.start_retry("a" * 40, 2, "secret", "main", "true", opener=open_request)
    assert captured["body"] == {"branch": "main", "event": "api_trigger", "sha": "a" * 40,
        "env": {"RETRY_COUNT": "2", "DEBUG_MODE": "true"}}
    assert "secret" not in captured["request"].full_url


@pytest.mark.parametrize("status,body", [(500, b'{}'), (200, b'not-json'), (200, b'{"success":false}'),
                                        (200, b'{"success":true}')])
def test_retry_rejects_bad_http_json_or_unaccepted_build(status, body):
    class Response:
        def __init__(self):
            self.status = status
        def __enter__(self):
            return self
        def __exit__(self, *args):
            pass
        def read(self):
            return body
    with pytest.raises((ValueError, json.JSONDecodeError)):
        repair.start_retry("a" * 40, 1, "secret", "main", "false", opener=lambda *args, **kwargs: Response())


def test_finalize_uses_special_token_clean_push_url_and_only_validated_paths(repo, monkeypatch):
    root, state = repo
    proposal(root, state)
    monkeypatch.setenv("NPC_BUDGET_STATE", "RUN")
    monkeypatch.setenv("RETRY_COUNT", "1")
    monkeypatch.setenv("CNB_BRANCH", "main")
    monkeypatch.setenv("CNB_TOKEN", "limited-platform-token")
    monkeypatch.setenv("CNB_AUTOFIX_TOKEN", "special-secret")
    original_git = repair.git
    fixture_sha = original_git(root, "rev-parse", "HEAD")
    calls = []
    def git_mock(root, *args):
        calls.append(args)
        if args[:1] == ("commit",):
            return "committed"
        if args[:1] == ("diff-tree",):
            return "scripts/task.py"
        if args[:1] == ("rev-parse",):
            return fixture_sha
        return ""
    monkeypatch.setattr(repair, "git", git_mock)
    monkeypatch.setattr(repair, "approved_changes", lambda *args: ["scripts/task.py"])
    pushes = []
    def push(command, **kwargs):
        pushes.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0)
    monkeypatch.setattr(repair.subprocess, "run", push)
    retries = []
    monkeypatch.setattr(repair, "start_retry", lambda *args: retries.append(args) or {"success": True, "sn": "cnb-test"})
    repair.finalize(root, state)
    assert retries[0][1:4] == (2, "special-secret", "main")
    assert pushes[0][0] == ["git", "push", "https://cnb.cool/xuerui911-mirror/crawl_cars.git", "HEAD:refs/heads/main"]
    assert pushes[0][1]["env"]["CNB_TOKEN"] == "special-secret"
    commit = next(args for args in calls if args[0] == "commit")
    assert "--only" in commit and commit[-1] == "scripts/task.py"


def test_current_source_failures_keep_diagnostics_and_independent_review():
    root = Path(__file__).resolve().parents[1]
    config = yaml.safe_load((root / ".cnb.yml").read_text(encoding="utf-8"))
    main = config["main"]
    assert "failStages" not in main["api_trigger"][0]
    chain = main["push"][0]["failStages"]
    assert chain == main["pull_request"][0]["failStages"] == config["$"]["issue.open"][0]["failStages"]
    diagnose, fix, proof = chain
    assert "_fail_context_.md" in diagnose["script"]
    assert fix["type"] == "npc:go" and fix["options"]["maxTurns"] == 120
    assert "check_delivery_artifacts.py" in proof["script"]
    reviewer, = [s for s in main["pull_request"][0]["stages"] if s.get("type") == "npc:go"]
    assert reviewer["options"]["model"].split("-")[0] != fix["options"]["model"].split("-")[0]
    assert "不得 git commit" in fix["options"]["systemPrompt"]


@pytest.mark.parametrize("code,reason", [
    (0, "READY_FREE_ONLY"), (20, "FREE_QUOTA_EXHAUSTED"),
    (21, "FREE_BUDGET_INSUFFICIENT"), (30, "AUTHENTICATION_FAILED"),
])
def test_quota_cli_preserves_distinct_exit_states(tmp_path, monkeypatch, capsys, code, reason):
    from scripts import check_npc_free_quota as quota
    report = tmp_path / "quota.json"
    monkeypatch.delenv("NPC_PAID_BUDGET_BOUND", raising=False)
    monkeypatch.setenv("CNB_TOKEN", "no-credential-fixture")

    def offline(org, reserve, **kwargs):
        assert org == "fixture" and reserve == 50000
        assert kwargs["unpaid_budget_confirmed"] is True
        return quota.report(reason, npc_allowed=code == 0)

    monkeypatch.setattr(quota, "check_quota", offline)
    result = quota.main(["--root-org", "fixture", "--unpaid-budget-confirmed",
                         "--reserve-milli", "50000", "--report-json", str(report)])
    assert result == code
    state = json.loads(report.read_text(encoding="utf-8"))
    assert state["npc_allowed"] is (code == 0)
    assert state["reason"] == reason and not state["generation_attempted"]
    assert "no-credential-fixture" not in capsys.readouterr().out + report.read_text(encoding="utf-8")


@pytest.mark.parametrize("missing", [True, False])
def test_unknown_and_missing_verdict_cannot_be_consumed(repo, missing):
    root, state = repo
    proposal(root, state)
    report = root / "_review_result_.md"
    if missing:
        report.unlink()
        with pytest.raises(FileNotFoundError):
            repair.approved_changes(root, state)
    else:
        report.write_text("VERDICT: UNKNOWN\n")
        with pytest.raises(ValueError, match="exactly"):
            repair.approved_changes(root, state)
