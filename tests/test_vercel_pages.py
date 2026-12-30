import hashlib
import json
import subprocess
from unittest.mock import patch

import pytest

from scripts import vercel_pages as vc
from scripts.prepare_cnb_pages import checked_assets

TAG = "cnb-data-20261220-remerged-verified-r123a1"
TEAM = "team_scope"
PROJECT = "prj_cars"


@pytest.fixture
def staged_input(tmp_path):
    site = tmp_path / "site"
    (site / "data").mkdir(parents=True)
    for asset in vc.FRONTEND:
        (site / asset).write_bytes(b"{}" if asset.endswith(".json") else b"app")
    (site / "data/latest.json").write_bytes(b'[{"name":"model"}]')
    (site / "CNAME").write_bytes(b"not-public")
    (site / ".env").write_bytes(b"not-public")
    (site / "api").mkdir()
    (site / "api/oem.py").write_bytes(b"untrusted")
    raw = json.dumps({
        "date": "20261220", "rowCount": 1, "filteredRowCount": 1,
        "provenance": {"workflowRunId": "123", "workflowRunAttempt": "1",
                       "awsRawRelease": "aws-raw-20261220T050000Z", "awsRawManifestSha256": "a" * 64},
        "files": {"latestJson": "data/latest.json", "additionalDataAssets": [
            {"path": "filter_conditions.json", "size": 2, "sha256": hashlib.sha256(b"{}").hexdigest()}]}
    }).encode()
    (site / vc.MANIFEST).write_bytes(raw)
    manifest = tmp_path / "manifest.json"
    manifest.write_bytes(raw)
    return site, tmp_path / "staged", manifest


def test_public_payload_and_reviewed_oem_function(staged_input):
    site, target, manifest = staged_input
    original = manifest.read_bytes()
    result = vc.stage(site, target, TAG, manifest)
    assert (site / vc.MANIFEST).read_bytes() == original
    assert (target / "public/data/latest.json").read_bytes() == (site / "data/latest.json").read_bytes()
    assert checked_assets(target / "public", result)
    assert result["publication"]["platform"] == "vercel"
    assert result["publication"]["sourceManifestSha256"] == hashlib.sha256(original).hexdigest()
    assert result["publication"]["sourceVerifiedRelease"] == TAG
    for name in ("CNAME", ".env", "api/oem.py", ".git", "vercel.json"):
        assert not (target / "public" / name).exists()
    for k in ("api/oem.py", "requirements.txt", "vercel.json"):
        assert (target / k).read_bytes() == (vc.ROOT / "deploy/oem" / k).read_bytes()
    with pytest.raises(ValueError):
        vc.stage(site, target, TAG, manifest)


@pytest.mark.parametrize("case", ["wrong-run", "unbound", "tamper", "symlink", "missing-frontend", "blocked"])
def test_stage_rejects_invalid_inputs_before_deploy(staged_input, case):
    site, target, manifest = staged_input
    tag = TAG
    if case == "wrong-run":
        tag = TAG.replace("r123", "r224")
    elif case == "unbound":
        (site / "untracked.json").write_text("{}")
    elif case == "tamper":
        (site / "filter_conditions.json").write_text("[]")
    elif case == "symlink":
        (site / "escape").symlink_to(manifest)
    elif case == "missing-frontend":
        (site / "app.js").unlink()
    elif case == "blocked":
        data = json.loads(manifest.read_bytes())
        data["publication_authorized"] = False
        manifest.write_text(json.dumps(data))
        (site / vc.MANIFEST).write_bytes(manifest.read_bytes())
    with pytest.raises(ValueError):
        vc.stage(site, target, tag, manifest)
    assert not target.exists()


def project_api(problem=""):
    def lookup(token, path, team):
        assert token == "fixture"
        if path == "/v2/teams?limit=100":
            return {"teams": [{"id": TEAM}]}
        if not team or problem == "denied":
            return None
        if path == "/v4/aliases/" + vc.DOMAINS[0]:
            return {"alias": vc.DOMAINS[0], "projectId": PROJECT}
        if path == "/v4/aliases/" + vc.DOMAINS[1]:
            return {"alias": vc.DOMAINS[1], "projectId": "prj_other" if problem == "alias" else PROJECT}
        if path == "/v9/projects/" + PROJECT:
            return {"id": PROJECT, "accountId": "team_other" if problem == "owner" else TEAM,
                    "rootDirectory": "external" if problem == "root" else None}
        assert path == f"/v9/projects/{PROJECT}/domains/{vc.DOMAINS[0]}"
        return {"projectId": PROJECT, "name": vc.DOMAINS[0], "verified": problem != "unverified"}
    return lookup


def test_identifies_existing_project_without_creating_or_transferring():
    assert vc.resolve_project("fixture", project_api()) == (TEAM, PROJECT)


@pytest.mark.parametrize("problem", ["alias", "owner", "unverified", "denied", "root"])
def test_mismatched_project_never_deploys(problem):
    with pytest.raises(ValueError):
        vc.resolve_project("fixture", project_api(problem))


def test_missing_authorization_and_cli_failure_are_never_success(staged_input, monkeypatch):
    site, target, manifest = staged_input
    vc.stage(site, target, TAG, manifest)
    monkeypatch.delenv("VERCEL_TOKEN", raising=False)
    with pytest.raises(ValueError, match="Missing"):
        vc.deploy(target)
    monkeypatch.setenv("VERCEL_TOKEN", "fixture")
    with patch.object(vc, "resolve_project", return_value=(TEAM, PROJECT)), \
         patch.object(vc.subprocess, "run", return_value=subprocess.CompletedProcess([], 1)) as call:
        with pytest.raises(RuntimeError, match="CLI failed"):
            vc.deploy(target)
    assert call.call_count == 1
    args = call.call_args.args[0]
    assert "--prod" in args and "--create-if-missing" not in args
    assert args[args.index("--project") + 1] == PROJECT
    assert call.call_args.kwargs["cwd"] == target


@pytest.mark.parametrize("failure", ["", "cars3.jiucai.eu.org", "crawl-cars-jiucai.vercel.app"])
def test_both_domains_must_match_all_assets_and_oem_schema(tmp_path, failure):
    from io import BytesIO
    calls = []

    def check(site, url, **kwargs):
        assert site == tmp_path / "public"
        assert kwargs["verify_data"] and kwargs["verify_frontend"]
        calls.append(url)
        if failure and failure in url:
            raise ValueError("different asset")

    def get(url, timeout):
        data = BytesIO(b'{"version":1,"documents":[]}')
        data.url = url
        return data

    with patch.object(vc, "verify", side_effect=check), patch.object(vc.urllib.request, "urlopen", side_effect=get):
        if failure:
            with pytest.raises(ValueError, match="incomplete"):
                vc.verify_domains(tmp_path)
        else:
            vc.verify_domains(tmp_path)
    assert calls == ["https://" + host + "/" for host in vc.DOMAINS]
