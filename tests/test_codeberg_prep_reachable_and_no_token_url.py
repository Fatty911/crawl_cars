"""Codeberg retries stay reachable; push URLs contain no token; failure diagnostics stay local."""

from __future__ import annotations

import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
CFG = yaml.safe_load((ROOT / ".cnb.yml").read_text(encoding="utf-8")) or {}
MAIN = CFG.get("main") or {}
DOLLAR = CFG.get("$") or {}

TOKEN_URL = re.compile(r"[/@][^\s\"']*\$\{?[A-Z0-9_]*TOKEN[^\s\"']*\}@|:\$\{?[A-Z0-9_]*TOKEN\}?\@")


def _script(stage):
    b = stage.get("script")
    if isinstance(b, dict):
        b = b.get("run") or ""
    elif isinstance(b, list):
        b = "\n".join(str(x) for x in b)
    return str(b or "")


def _live(script):
    return [l for l in script.splitlines() if not l.strip().startswith("#")]


def _all_stages():
    out = []
    for root in (MAIN, DOLLAR):
        for key, val in root.items():
            for job in (val if isinstance(val, list) else [val]):
                if not isinstance(job, dict):
                    continue
                for bucket in ("stages", "failStages"):
                    for s in (job.get(bucket) or []):
                        if isinstance(s, dict):
                            out.append((str(key), s))
    return out


def test_codeberg_workflow_verifies_archive_before_branch_update_and_readback():
    doc = yaml.safe_load((ROOT / ".github/workflows/codeberg-pages.yml").read_bytes())
    steps = doc["jobs"]["publish"]["steps"]
    titles = [step.get("name") for step in steps]
    source = titles.index("Download and verify immutable Pages release")
    publish = titles.index("Update the existing Codeberg Pages branch")
    readback = titles.index("Verify both deployed Pages sites")
    assert source < publish < readback
    prepare = steps[source]["run"]
    assert "metadata.get(\"immutable\") is not True" in prepare
    assert "--no-legacy --tag \"$RELEASE_TAG\"" in prepare
    assert "verified release asset bytes mismatch" in prepare
    assert "scripts/prepare_cnb_pages.py" in prepare
    assert "|| true" not in prepare
    update = steps[publish]["run"]
    assert "push origin HEAD:refs/heads/pages" in update
    assert "ls-remote --exit-code origin refs/heads/pages" in update
    assert "--force" not in update


def test_no_token_in_any_push_url():
    """全文扫：任何链、任何段（含 failStages 与 diag 回推）都不许把 *TOKEN* 拼进 push/clone URL。"""
    offenders = []
    for key, stage in _all_stages():
        for l in _live(_script(stage)):
            if ("git push" in l or "git clone" in l or "git -c" in l or "remote add" in l) and TOKEN_URL.search(l):
                offenders.append("%s / %s：%s" % (key, stage.get("name"), l.strip()[:110]))
    assert not offenders, (
        "凭据面违规（令牌进 URL ⇒ 进进程表与公开构建日志）：%s" % offenders)


def test_failure_diagnostics_do_not_publish_branches_or_artifacts():
    for _, stage in _all_stages():
        assert "refs/heads/diag" not in _script(stage)

    workflow = yaml.safe_load((ROOT / ".github/workflows/codeberg-pages.yml").read_bytes())
    steps = workflow["jobs"]["publish"]["steps"]
    for step in steps:
        assert not str(step.get("uses", "")).startswith("actions/upload-artifact@")
        assert "refs/heads/diag" not in step.get("run", "")
    readback = next(s["run"] for s in steps if s.get("name") == "Verify both deployed Pages sites")
    assert "::error::Codeberg Pages verification failed" in readback
    assert "exit " in readback
    assert not re.search(r"\b(?:git|curl|wget|scp|rsync|upload-artifact)\b", readback)
