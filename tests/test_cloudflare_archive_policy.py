"""Cloudflare fallback archive is separate from deployment and source releases."""
from pathlib import Path

import yaml


def test_cloudflare_archive_requires_incomplete_verification_or_explicit_snapshot():
    flow = yaml.safe_load(
        (Path(__file__).resolve().parents[1] / ".github/workflows/cnb-pages.yml")
        .read_text(encoding="utf-8")
    )
    dispatch = flow.get("on", flow.get(True))["workflow_dispatch"]
    flag = dispatch["inputs"]["keep_cloudflare_snapshot"]
    assert flag["type"] == "boolean" and flag["default"] is False
    uploads = [
        (job["steps"], index)
        for job in flow["jobs"].values()
        for index, step in enumerate(job.get("steps", []))
        if step.get("with", {}).get("path") == "cf-site/"
        and step.get("uses", "").startswith("actions/upload-artifact@")
    ]
    assert len(uploads) == 1
    steps, index = uploads[0]
    assert index > 0
    verify, upload = steps[index - 1], steps[index]
    assert verify["id"] == "verify_cloudflare"
    assert "set -euo pipefail" in verify["run"]
    assert "verify" in verify["run"] and not verify.get("continue-on-error")
    assert " ".join(upload["if"].split()) == (
        "${{ always() && (steps.verify_cloudflare.outcome != 'success' || "
        "(github.event_name == 'workflow_dispatch' && inputs.keep_cloudflare_snapshot)) }}"
    )
    assert upload["with"]["retention-days"] == 3
    assert upload["with"]["if-no-files-found"] == "error"
