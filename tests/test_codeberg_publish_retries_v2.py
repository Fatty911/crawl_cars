"""Rehearse Codeberg retries through the current GitHub Actions step."""

import os
from pathlib import Path
import subprocess

import pytest
import yaml


ROOT = Path(__file__).resolve().parents[1]
BASE = "a" * 40
EXPECTED = "b" * 40
MOVED = "c" * 40
FIXTURE = r"""
sleep() { printf 'sleep:%s\n' "$1" >> "$TRACE"; }
ssh-keygen() {
  test "$1" = -y && test "$4" = -f
  test "$(stat -c %a "$5")" = 600
  test -s "$5"
}
python() {
  test "$1 $2" = '-m scripts.stage_codeberg_pages'
  printf '%s\n' stage >> "$TRACE"
}
git() {
  if [[ "$1" = clone ]]; then
    test "$7" = ssh://git@codeberg.org/xuerui911/crawl-cars.git
    test -z "${CODEBERG_PAGES_DEPLOY_KEY:-}"
    [[ "$GIT_SSH_COMMAND" == *StrictHostKeyChecking=yes* ]]
    printf '%s\n' clone >> "$TRACE"
    local n
    n="$(grep -c '^clone$' "$TRACE")"
    if [[ "$SCENARIO" = clone-fails ]] || [[ "$SCENARIO" = clone-retries && "$n" -lt 3 ]]; then return 1; fi
    mkdir -p "$8/.git"
    return 0
  fi
  test "$1" = -C
  shift 2
  case "$1" in
    add) return 0 ;;
    diff) return 1 ;;
    commit) printf '%s\n' commit >> "$TRACE" ;;
    rev-parse)
      if grep -q '^commit$' "$TRACE"; then echo "$EXPECTED"; else echo "$BASE"; fi ;;
    ls-remote)
      test "$*" = 'ls-remote --exit-code origin refs/heads/pages'
      printf '%s\n' readback >> "$TRACE"
      if [[ "$SCENARIO" = missing-readback || "$SCENARIO" = quota-readback ]]; then return 1; fi
      if [[ "$SCENARIO" = readback-retries ]] && [[ "$(grep -c '^readback$' "$TRACE")" -lt 3 ]]; then return 1; fi
      printf '%s\trefs/heads/pages\n' "$(cat "$REMOTE")" ;;
    -c)
      test "$*" = '-c pack.window=0 -c pack.threads=1 -c pack.compression=1 push origin HEAD:refs/heads/pages'
      printf '%s\n' "push:$(git -C unused rev-parse HEAD)" >> "$TRACE"
      case "$SCENARIO" in
        quota|quota-*|wrong-quota)
          echo "remote: " >&2
          if [[ "$SCENARIO" = wrong-quota ]]; then
            echo 'remote: other service: Quota exceeded' >&2
          else
            echo 'remote: Forgejo: Quota exceeded        ' >&2
          fi
          echo "To ssh://codeberg.org/xuerui911/crawl-cars.git" >&2
          if [[ "$SCENARIO" != quota-incomplete ]]; then
            echo ' ! [remote rejected] HEAD -> pages (pre-receive hook declined)' >&2
          fi
          echo "error: failed to push some refs to 'ssh://git@codeberg.org/xuerui911/crawl-cars.git'" >&2
          case "$SCENARIO" in
            quota-mixed) echo 'fatal: authentication failed' >&2 ;;
            quota-changed) printf %s "$MOVED" > "$REMOTE" ;;
            quota-accepted) printf %s "$EXPECTED" > "$REMOTE" ;;
            quota-fatal) return 128 ;;
          esac
          return 1 ;;
        lost-ack) printf %s "$EXPECTED" > "$REMOTE"; return 1 ;;
        changed-branch) printf %s "$MOVED" > "$REMOTE"; return 1 ;;
        missing-readback|push-exhausted) return 1 ;;
        unchanged-after-failure)
          if [[ "$(grep -c '^push:' "$TRACE")" = 1 ]]; then return 1; fi ;;
      esac
      printf %s "$EXPECTED" > "$REMOTE" ;;
    *) return 98 ;;
  esac
}
"""


@pytest.mark.parametrize(("scenario", "clone_attempts", "push_attempts", "result"), [
    ("clone-retries", 3, 1, 0),
    ("clone-fails", 3, 0, 1),
    ("no-key", 0, 0, 1),
    ("occupied", 0, 0, 1),
    ("lost-ack", 1, 1, 0),
    ("unchanged-after-failure", 1, 2, 0),
    ("changed-branch", 1, 1, 1),
    ("missing-readback", 1, 1, 1),
    ("push-exhausted", 1, 3, 1),
    ("quota", 1, 1, 0),
    ("quota-mixed", 1, 3, 1),
    ("quota-incomplete", 1, 3, 1),
    ("quota-fatal", 1, 3, 1),
    ("wrong-quota", 1, 3, 1),
    ("quota-changed", 1, 1, 1),
    ("quota-accepted", 1, 1, 0),
    ("quota-readback", 1, 1, 1),
    ("readback-retries", 1, 1, 0),
])
def test_codeberg_retries_only_exact_updates_and_checks_authoritative_readback(
        tmp_path, scenario, clone_attempts, push_attempts, result):
    workflow = yaml.safe_load((ROOT / ".github/workflows/codeberg-pages.yml").read_bytes())
    step = next(s for s in workflow["jobs"]["publish"]["steps"]
                if s.get("name") == "Update the existing Codeberg Pages branch")
    trace = tmp_path / "trace.txt"
    trace.touch()
    runner = tmp_path / "runner"
    runner.mkdir()
    if scenario == "occupied":
        (runner / "codeberg-pages/.git").mkdir(parents=True)
    (tmp_path / "release").mkdir()
    (tmp_path / "release/selected-release.txt").write_text(
        "cnb-data-20261201-remerged-verified-r123a1\n", encoding="utf-8")
    remote = tmp_path / "remote.txt"
    remote.write_text(BASE, encoding="ascii")
    output, summary = tmp_path / "output", tmp_path / "summary"
    env = dict(os.environ, GITHUB_OUTPUT=str(output), GITHUB_STEP_SUMMARY=str(summary),
               SCENARIO=scenario, TRACE=str(trace), REMOTE=str(remote),
               RUNNER_TEMP=str(runner), GITHUB_WORKSPACE=str(ROOT),
               CODEBERG_PAGES_DEPLOY_KEY="fixture-only" if scenario != "no-key" else "",
               CODEBERG_COMMIT_EMAIL="fixture@example.invalid",
               BASE=BASE, EXPECTED=EXPECTED, MOVED=MOVED)
    run = subprocess.run(["bash", "-c", FIXTURE + step["run"]], cwd=tmp_path,
                         env=env, capture_output=True, text=True, timeout=15)
    events = trace.read_text().splitlines()
    assert run.returncode == result, (events, run.stderr)
    verify = next(s for s in workflow["jobs"]["publish"]["steps"]
                  if s.get("name") == "Verify both deployed Pages sites")
    assert verify["if"] == f"steps.{step['id']}.outputs.quota_blocked != 'true'"
    if scenario == "quota":
        assert output.read_text().strip() == "quota_blocked=true"
        assert BASE in summary.read_text() and remote.read_text() == BASE
        assert "::notice::" in run.stdout and "::error::" not in run.stdout
        assert events.count("readback") == 1
    else:
        assert not output.exists()
    assert events.count("clone") == clone_attempts
    assert [entry for entry in events if entry.startswith("push:")] == [f"push:{EXPECTED}"] * push_attempts
    if scenario == "unchanged-after-failure":
        first = events.index(f"push:{EXPECTED}")
        second = events.index(f"push:{EXPECTED}", first + 1)
        assert "readback" in events[first + 1:second]
    if scenario in {"readback-retries", "missing-readback"}:
        assert events.count("readback") == 3
    if scenario == "push-exhausted":
        assert remote.read_text() == BASE
        assert "does not match the verified checkout" in run.stdout
    if scenario == "changed-branch":
        assert remote.read_text() == MOVED and "branch changed" in run.stdout
    assert not list(runner.glob("codeberg-deploy-key.*"))
    assert not list(runner.glob("codeberg-pages-clone.*"))
