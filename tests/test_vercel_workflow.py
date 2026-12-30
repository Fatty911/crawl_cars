"""Only verified public assets may reach the existing Vercel project."""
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


    stages = _workflow()["jobs"]
    for job in stages.values():
        for step in job["steps"]:
            assert "refs/heads/diag" not in step.get("run", "")
            if step.get("uses", "").startswith("actions/upload-artifact@"):
                assert step["with"]["path"] == "${{ runner.temp }}/vercel-site.tgz"
                assert step["with"]["retention-days"] == 3


def _workflow():
    return yaml.safe_load((ROOT / ".github/workflows/vercel-pages.yml").read_bytes())


def test_only_successful_trusted_upstreams_and_exact_receipts():
    doc = _workflow()
    assert doc["name"] == "Deploy verified Vercel Pages"
    assert not (ROOT / ".github/workflows/codeberg-pages.yml").exists()
    assert set(doc[True]["workflow_run"]["workflows"]) == {"重合并并发布（不爬取）", "部署前端展示"}
    assert doc[True]["workflow_dispatch"]["inputs"]["release_tag"]["required"] is True
    assert doc["permissions"] == {"contents": "read", "actions": "read"}
    prepare = doc["jobs"]["prepare"]
    condition = prepare["if"]
    assert "head_repository.full_name == github.repository" in condition
    assert "workflow_run.conclusion == 'success'" in condition
    assert "github.ref == 'refs/heads/main'" in condition
    run = next(step["run"] for step in prepare["steps"] if step.get("id") == "bundle")
    assert "--workflow-run-id" in run and "--workflow-run-attempt" in run
    assert 'metadata.get("immutable") is not True' in run
    assert 'verified release asset bytes mismatch' in run
    assert '--no-legacy --require-immutable --tag "$RELEASE_TAG"' in run
    assert run.index("prepare_cnb_pages.py") < run.index("overlay_pages_frontend.py") < run.index("scripts.vercel_pages stage")
    assert "|| true" not in run
    assert all("CODEBERG" not in str(job) for job in doc["jobs"].values())


def test_only_deploy_receives_token_and_neither_domain_verification_can_be_skipped():
    doc = _workflow()
    assert "NOT deployed" in str(doc["jobs"]["prepare"]["steps"])
    publish = doc["jobs"]["publish"]
    assert publish["needs"] == "prepare" and publish["if"] == "needs.prepare.outputs.authorized == 'true'"
    steps = publish["steps"]
    assert "sha256sum --check --strict" in steps[-4]["run"]
    assert "commits/main" in steps[-3]["run"] and "--require-immutable" in steps[-3]["run"]
    assert [s for s in steps if "VERCEL_TOKEN" in s.get("env", {})] == [steps[-2]]
    assert steps[-2]["env"] == {"VERCEL_TOKEN": "${{ secrets.VERCEL_TOKEN }}"}
    assert "scripts.vercel_pages deploy" in steps[-2]["run"]
    assert "scripts.vercel_pages verify" in steps[-1]["run"]
    for step in steps:
        assert "continue-on-error" not in step and "|| true" not in step.get("run", "")
        assert "VERCEL_TOKEN" not in step.get("run", "")
