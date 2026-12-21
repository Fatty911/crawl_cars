"""The remerge workflow now owns the baseline; CNB only accepts the resulting artifacts."""
import hashlib
import json
from pathlib import Path
import zipfile

import pytest
import yaml

from scripts import download_verified_release as download, prepare_cnb_pages as pages


def fetch_step():
    path = Path(__file__).resolve().parents[1] / ".github/workflows/remerge-and-publish.yml"
    steps = yaml.safe_load(path.read_text(encoding="utf-8"))["jobs"]["remerge-and-publish"]["steps"]
    fetch, = (step for step in steps if step.get("id") == "fetch")
    return fetch["run"]


def test_all_baseline_entrypoints_require_latest_complete_immutable_release():
    script = fetch_step()
    assert script.startswith("set -euo pipefail")
    assert script.count("download_verified_release.py") == 2
    assert script.count("--no-legacy") == script.count("--require-immutable") == 2
    assert 'TAG="$BASELINE_RELEASE"' in script
    assert '--tag "$TAG"' in script
    assert script.index("--print-tag") < script.index('--tag "$TAG"') < script.index("prepare_cnb_pages.py")
    assert "--manifest src-data/verified-release/manifest.json" in script
    assert script.index("--minimum-baseline-rows 10000") < script.index("cp src-data/published-site/data/latest.json")
    assert "curl " not in script and "docs/data" not in script and "|| true" not in script


@pytest.mark.parametrize("bad", ["mutable", "duplicate", "no_digest", "wrong_tag"])
def test_corrupt_or_mutable_release_is_rejected(bad):
    release = {"immutable": True, "tag_name": "cnb-data-20261221",
               "assets": [{"name": n, "digest": "sha256:" + "a" * 64, "size": 100, "state": "uploaded"}
                          for n in ("manifest.json", "verified-site.zip")]}
    assert download.require_immutable(release) is release
    if bad == "mutable":
        release["immutable"] = False
    elif bad == "duplicate":
        release["assets"].append(release["assets"][0])
    elif bad == "wrong_tag":
        release["tag_name"] = "data-latest"
    else:
        release["assets"][0].pop("digest")
    with pytest.raises(ValueError):
        download.require_immutable(release)


def build_site(tmp_path, count):
    data = json.dumps([{"identity": i, "source_id": str(i), "车型": "原始字段"}
                       for i in range(count)], ensure_ascii=False).encode("utf-8")
    manifest = tmp_path / "manifest.json"
    archive = tmp_path / "verified-site.zip"
    manifest.write_text(json.dumps({"files": {"latestJson": {
        "path": "data/latest.json", "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}}}))
    with zipfile.ZipFile(archive, "w") as site:
        site.writestr("index.html", "site")
        site.writestr("data/manifest.json", manifest.read_bytes())
        site.writestr("data/latest.json", data)
    return archive, manifest, data


def test_verified_baseline_preserves_full_payload_bytes_identity_and_history_priority(tmp_path):
    archive, manifest, data = build_site(tmp_path, 10000)
    pages.prepare(archive, manifest, tmp_path / "site", minimum_baseline_rows=10000)
    assert (tmp_path / "site/data/latest.json").read_bytes() == data


@pytest.mark.parametrize("size", [0, 9999])
def test_empty_or_undersized_verified_baseline_fails_instead_of_using_old_data(tmp_path, size):
    archive, manifest, _ = build_site(tmp_path, size)
    with pytest.raises(ValueError, match="verified baseline incomplete"):
        pages.prepare(archive, manifest, tmp_path / "site", minimum_baseline_rows=10000)
