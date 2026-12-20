from pathlib import Path
import hashlib
import json
import subprocess
import sys

import yaml


ROOT = Path(__file__).resolve().parents[1]


def workflow_steps():
    workflow = yaml.safe_load((ROOT / ".github/workflows/deploy-frontend.yml").read_text(encoding="utf-8"))
    return workflow["jobs"]["deploy-frontend"]["steps"]


def test_frontend_and_verified_cnb_deployments_share_serial_pages_group():
    workflows = [yaml.safe_load((ROOT / ".github/workflows" / name).read_text(encoding="utf-8"))
                 for name in ("deploy-frontend.yml", "cnb-pages.yml")]
    frontend, verified = workflows
    canonical = {"group": "pages", "cancel-in-progress": False}
    assert frontend["jobs"]["deploy-frontend"].get("concurrency", frontend.get("concurrency")) == canonical
    assert verified["jobs"]["deploy"]["concurrency"] == canonical
    assert "concurrency" not in verified
    mirror = verified["jobs"]["deploy_cloudflare"]
    assert mirror["concurrency"] == {"group": "cloudflare-pages-crawl-cars-production", "cancel-in-progress": False}
    assert mirror["needs"] == verified["jobs"]["deploy"]["needs"] == "resolve_release"


def test_redeploy_restores_daily_manufacturer_status_before_github_upload():
    config = yaml.safe_load((ROOT / ".github/workflows/cnb-pages.yml").read_text(encoding="utf8"))
    steps = config["jobs"]["deploy"]["steps"]
    recover = next(i for i, s in enumerate(steps) if s.get("with", {}).get("path") == ".oem-state/previous.json")
    assert steps[recover]["uses"].startswith("actions/cache/restore@")
    assert steps[recover]["with"]["restore-keys"] == "oem-status-v1-"
    overlay = next(i for i, s in enumerate(steps) if "--restore-oem" in s.get("run", ""))
    upload = next(i for i, s in enumerate(steps) if "upload-pages-artifact@" in s.get("uses", ""))
    assert recover < overlay < upload
    assert not any("--restore-oem" in s.get("run", "") for s in workflow_steps())


def test_optional_feed_is_never_refetched_retimestamped_or_overwritten(tmp_path):
    from scripts.overlay_pages_frontend import restore_oem_feed
    from scripts.prepare_cnb_pages import FRONTEND_OPTIONAL_ASSETS

    site = tmp_path / "site"
    (site / "data").mkdir(parents=True)
    manifest = site / "data/manifest.json"
    manifest.write_bytes(b"{}")
    source = tmp_path / ".oem-state/previous.json"
    source.parent.mkdir()
    target = site / "oem-verified.json"
    assert target.name in FRONTEND_OPTIONAL_ASSETS
    now = 1797730792
    feed = {"version": 1, "checked": now, "pending": {"tesla": "access_on_hold"},
            "documents": [{"id": "star", "url": "https://www.sgmw.com.cn/carDetail?id=289",
                           "sha256": "a" * 64, "rules": []}]}
    assert not restore_oem_feed(site, tmp_path, now=now)
    for invalid in (b"{}", b"bad", json.dumps(dict(feed, checked=now+301)).encode(),
                    json.dumps(dict(feed, checked=now-7*86400-1)).encode(), b"a" * 256001):
        source.write_bytes(invalid)
        assert not restore_oem_feed(site, tmp_path, now=now)
        assert not target.exists()
    source.write_text(json.dumps(feed), encoding="utf8")
    assert restore_oem_feed(site, tmp_path, now=now+3600)
    assert source.read_bytes() == target.read_bytes()
    target.write_bytes(b"existing")
    assert not restore_oem_feed(site, tmp_path, now=now)
    assert target.read_bytes() == b"existing"
    assert manifest.read_bytes() == b"{}"


def test_frontend_requires_verified_release_before_overlay_and_deploy():
    steps = workflow_steps()
    prepare = next(step for step in steps if step["name"] == "准备静态站点")["run"]
    assert 'python scripts/download_verified_release.py --repo "$GITHUB_REPOSITORY" --dir release-files' in prepare
    assert "data-latest" not in prepare
    assert "python scripts/prepare_cnb_pages.py --archive release-files/verified-site.zip --manifest release-files/manifest.json --site site" in prepare
    assert prepare.index("prepare_cnb_pages.py") < prepare.index("overlay_pages_frontend.py")
    assert "set -euo pipefail" in prepare
    assert "|| true" not in prepare
    assert "prepare_pages_payload.py" not in prepare
    assert "cmp release-files/manifest.json site/data/manifest.json" in prepare
    render = next(step for step in steps if step["name"] == "验证渲染数据（解析前端JS逻辑）")["run"]
    assert "test -s site/data/latest.json" in render
    assert "跳过" not in render
    deployment_index = next(i for i, step in enumerate(steps) if step.get("id") == "deployment")
    verify_index = next(i for i, step in enumerate(steps) if "--verify-url" in step.get("run", ""))
    assert deployment_index < verify_index
    assert '--verify-url "$PAGE_URL" --verify-data --verify-frontend' in steps[verify_index]["run"]


def test_failed_verified_download_stops_before_extraction_or_overlay(tmp_path):
    prepare = next(step for step in workflow_steps() if step["name"] == "准备静态站点")["run"]
    commands = tmp_path / "commands.txt"
    mock = '''
    GITHUB_REPOSITORY=Fatty911/crawl_cars
    python() {
      case "$*" in
        *download_verified_release.py*) echo download >> commands.txt; return 7 ;;
        *prepare_cnb_pages.py*) echo extract >> commands.txt; return 0 ;;
        *) echo overlay >> commands.txt; return 0 ;;
      esac
    }
    '''
    result = subprocess.run(["sh", "-c", mock + prepare], cwd=tmp_path,
                            capture_output=True, text=True, encoding="utf-8")
    assert result.returncode == 7, result.stderr
    assert commands.read_text().splitlines() == ["download"]


def test_reviewed_sensor_evidence_is_available_on_a_frontend_only_release():
    from scripts.build_equipment_snapshot import archived_sensor_counts

    config = json.loads((ROOT / "config/filter_conditions.json").read_bytes())
    tables = config["reviewedEvidence"]["archivedSensorCounts"]
    ids = [item["id"] for item in tables]
    assert ids and len(ids) == len(set(ids))
    assert "autohomeCounts" not in json.loads((ROOT / "docs/equipment-snapshot.json").read_bytes())
    regenerated = archived_sensor_counts(ROOT / "crawl_state/autohome", set(ids))
    assert tables == [dict(id=uid, **entry) for uid, entry in sorted(regenerated.items())]


def test_frontend_overlay_keeps_verified_data_and_manifest_byte_identical(tmp_path):
    data = b'[{"evidence":"published"}]'
    old_filter = b'{"conditions":[],"archived":true}'
    assets = {"data/latest.json": data, "filter_conditions.json": old_filter,
              "config/filter_conditions.json": old_filter, "equipment-snapshot.json": b'{"pinned":true}'}
    manifest = json.dumps({"files": {key: {"sha256": hashlib.sha256(value).hexdigest(), "size": len(value)}
                                    for key, value in assets.items()}}).encode("utf-8")
    originals = {f"site/{key}": value for key, value in assets.items()}
    originals.update({"site/data/manifest.json": manifest, "site/manifest.json": b'{"root":"verified"}'})
    files = dict(originals, **{
        "site/index.html": b"old frontend",
        "docs/index.html": b"new frontend",
        "docs/assets/style.css": b"new styles",
        "docs/equipment-snapshot.json": b'{"pinned":false}',
        "docs/data/latest.json": b"unverified replacement",
        "docs/data/manifest.json": b"timestamp replacement",
        "docs/manifest.json": b"root replacement",
        "docs/filter_conditions.json": b'{"conditions":[]}',
        "config/filter_conditions.json": b'{"conditions":[]}',
    })
    for name, data in files.items():
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    script = ROOT / "scripts" / "overlay_pages_frontend.py"
    fixture_script = tmp_path / "scripts" / script.name
    fixture_script.parent.mkdir()
    fixture_script.write_bytes(script.read_bytes())
    for dependency in ("prepare_cnb_pages.py", "cars_data_core.py"):
        fixture_script.with_name(dependency).write_bytes(script.with_name(dependency).read_bytes())
    reference = tmp_path / "release.json"
    reference.write_bytes(manifest)
    result = subprocess.run([sys.executable, str(fixture_script), "--site", "site", "--manifest", str(reference)],
                            cwd=tmp_path, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    for name, data in originals.items():
        assert (tmp_path / name).read_bytes() == data
    assert (tmp_path / "site/index.html").read_bytes() == b"new frontend"
    assert (tmp_path / "site/assets/style.css").read_bytes() == b"new styles"
    assert (tmp_path / "site/frontend-filter-conditions.json").read_bytes() == b'{"conditions":[]}'
