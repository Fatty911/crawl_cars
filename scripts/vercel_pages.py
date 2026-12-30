"""Stage a verified public site and publish it only to its existing Vercel project."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from urllib.parse import urlencode
import urllib.request
from urllib.error import HTTPError

from scripts.prepare_cnb_pages import (FRONTEND_REQUIRED_ASSETS, FRONTEND_FILTER_CONFIG, checked_assets,
                                       checked_publication_manifest, safe_path, verify)
from scripts.prepare_cloudflare_payload import CLOUDFLARE_MAX_BYTES, prepare_payload


ROOT = Path(__file__).resolve().parents[1]
DOMAINS = ("cars3.jiucai.eu.org", "crawl-cars-jiucai.vercel.app")
MANIFEST = "data/manifest.json"
FRONTEND = (*FRONTEND_REQUIRED_ASSETS, "config.js", FRONTEND_FILTER_CONFIG)
TAG = re.compile(r"cnb-data-(\d{8})-remerged-verified-r([1-9]\d*)a([1-9]\d*)")


def stage(site: Path, target: Path, tag: str, manifest_path: Path):
    """Keep the complete sealed dataset, but ship only approved public assets and API code."""
    match = TAG.fullmatch(tag)
    raw = manifest_path.read_bytes()
    original = checked_publication_manifest(raw)
    provenance = original["provenance"]
    if (not match or match.groups() != (original["date"], str(provenance["workflowRunId"]),
                                         str(provenance["workflowRunAttempt"]))
            or not re.fullmatch(r"aws-raw-\d{8}T\d{6}Z", provenance.get("awsRawRelease", ""))
            or not re.fullmatch("[a-f0-9]{64}", provenance.get("awsRawManifestSha256", ""))
            or original["rowCount"] <= 0 or (site / MANIFEST).read_bytes() != raw):
        raise ValueError("Site must match the exact immutable processed release")
    if (target.exists() or target.is_symlink() or site.is_symlink()
            or target.resolve().is_relative_to(site.resolve())
            or any(f.is_symlink() for f in site.rglob("*"))):
        raise ValueError("Expected an isolated new directory and regular site files")
    if any(not (site / name).is_file() for name in FRONTEND):
        raise ValueError("Missing frontend asset")
    originals = checked_assets(site, original)
    live = {"oem-trims-live.json", "oem-verified.json", FRONTEND_FILTER_CONFIG}
    for entry in site.rglob("*"):
        if entry.is_file() and entry.suffix.lower() in {".json", ".csv", ".gz"}:
            rel = entry.relative_to(site).as_posix()
            if rel not in originals and rel != MANIFEST and rel not in live:
                raise ValueError("Unexpected data outside the verified release inventory")
    # The existing sharder keeps large downloads byte-exact and verifies every chunk.
    with tempfile.TemporaryDirectory(dir=target.parent) as scratch:
        bundle = Path(scratch) / "bundle"
        data = prepare_payload(site, bundle, max_bytes=CLOUDFLARE_MAX_BYTES)
        if (data["provenance"] != provenance or data["rowCount"] != original["rowCount"]
                or data["filteredRowCount"] != original["filteredRowCount"]):
            raise ValueError("Data provenance or coverage changed during packaging")
        checks = checked_assets(bundle, data)
        paths = set(checks) | set(FRONTEND)
        for key in ("oem-trims-live.json", "oem-verified.json"):
            if (bundle / key).is_file():
                paths.add(key)
        public = target / "public"
        for name in sorted(paths):
            rel = safe_path(name)
            if (any(s.startswith(".") for s in rel.parts) or rel.parts[0] == "api"
                    or (name not in FRONTEND and rel.suffix not in (".csv", ".json", ".gz"))
                    or rel.name in {"vercel.json", "package.json", "requirements.txt"}):
                raise ValueError("Unapproved Vercel public asset")
            dest = public.joinpath(*rel.parts)
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(bundle / name, dest)
        data["publication"] = {
            "platform": "vercel",
            "sourceVerifiedRelease": tag,
            "sourceManifestSha256": hashlib.sha256(raw).hexdigest(),
            "frontendAppSha256": hashlib.sha256((public / "app.js").read_bytes()).hexdigest(),
        }
        (public / MANIFEST).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        if checked_assets(public, data) != checks:
            raise ValueError("Invalid final asset inventory")

    # Only source-controlled function code may execute in the deployment.
    oem = ROOT / "deploy/oem"
    (target / "api").mkdir()
    for rel in ("api/oem.py", "requirements.txt", "vercel.json"):
        if (oem / rel).is_symlink() or not (oem / rel).is_file():
            raise ValueError("Missing reviewed Vercel OEM code")
        shutil.copyfile(oem / rel, target / rel)
    print("Validated Vercel public payload", tag, data["rowCount"], len(checks))
    return data


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get_api(token, path, team=None):
    suffix = "?" + urlencode({"teamId": team}) if team else ""
    request = urllib.request.Request("https://api.vercel.com" + path + suffix, headers={
        "Authorization": "Bearer " + token, "User-Agent": "cars-pages-release/1.0"})
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=30) as response:
            return json.loads(response.read(2_000_000))
    except HTTPError as err:
        if err.code in (403, 404):
            return None
        raise RuntimeError(f"Vercel project lookup failed (HTTP {err.code})") from None


def resolve_project(token, fetch=get_api):
    """Find the current owner by the existing aliases. Never provision a project or edit DNS."""
    def lookup(team):
        custom = fetch(token, "/v4/aliases/" + DOMAINS[0], team)
        if not custom:
            return None
        project = custom.get("projectId")
        if custom.get("alias") != DOMAINS[0] or not re.fullmatch(r"prj_[A-Za-z0-9_-]+", project or ""):
            raise ValueError("Unverified Vercel domain binding")
        info = fetch(token, "/v9/projects/" + project, team) or {}
        owner = info.get("accountId", "")
        if (info.get("id") != project or not re.fullmatch(r"team_[A-Za-z0-9_-]+", owner)
                or (team and owner != team)):
            raise ValueError("Vercel project owner mismatch")
        primary = fetch(token, "/v4/aliases/" + DOMAINS[1], owner) or {}
        domain = fetch(token, f"/v9/projects/{project}/domains/{DOMAINS[0]}", owner) or {}
        if (primary.get("alias") != DOMAINS[1] or primary.get("projectId") != project
                or domain.get("name") != DOMAINS[0] or domain.get("projectId") != project
                or domain.get("verified") is not True):
            raise ValueError("Both production domains must belong to the same verified Vercel project")
        if info.get("rootDirectory") not in (None, "", ".", "./"):
            raise ValueError("Vercel project has a non-root build directory. Check deployment layout")
        return owner, project

    target = lookup(None)
    if target:
        return target
    teams = fetch(token, "/v2/teams?limit=100", None) or {}
    for team in teams.get("teams", []):
        if re.fullmatch(r"team_[A-Za-z0-9_-]+", team.get("id", "")):
            target = lookup(team["id"])
            if target:
                return target
    raise ValueError("Vercel token cannot access the existing cars3 project")


def deploy(target: Path):
    token = os.environ.get("VERCEL_TOKEN")
    if not token:
        raise ValueError("Missing VERCEL_TOKEN repository secret")
    team, project = resolve_project(token)
    if not (target / "public" / MANIFEST).is_file() or not (target / "api/oem.py").is_file():
        raise ValueError("Missing verified deployment inputs")
    env = dict(os.environ, VERCEL_ORG_ID=team, VERCEL_PROJECT_ID=project, VERCEL_TELEMETRY_DISABLED="1")
    # No temporary Git checkout, deploy keys or repository files are sent.
    # Never auto-create a project, and never replay an ambiguous production POST.
    result = subprocess.run(["vercel", "deploy", "--prod", "--yes", "--archive=tgz",
                             "--scope", team, "--project", project, "--token", token],
                            cwd=target, env=env, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError(f"Vercel CLI failed (exit {result.returncode}). Inspect the existing project's deployment log")
    print("Vercel production deployment completed. Public domain verification follows.")


def verify_domains(target: Path):
    failures = []
    for host in DOMAINS:
        try:
            verify(target / "public", "https://" + host + "/", attempts=6, interval=10,
                   verify_data=True, verify_frontend=True)
            with urllib.request.urlopen("https://" + host + "/api/oem", timeout=100) as response:
                fact = json.loads(response.read(2_000_000))
                if (response.url != "https://" + host + "/api/oem" or fact.get("version") != 1
                        or not isinstance(fact.get("documents"), list)):
                    raise ValueError("Invalid OEM response")
        except (OSError, ValueError, RuntimeError) as error:
            failures.append(host)
            print("::error::Vercel verification failed for", host, type(error).__name__)
    if failures:
        raise ValueError("Vercel verification incomplete: " + ", ".join(failures))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["stage", "deploy", "verify"])
    parser.add_argument("--target", type=Path, required=True)
    parser.add_argument("--site", type=Path)
    parser.add_argument("--release")
    parser.add_argument("--manifest", type=Path)
    args = parser.parse_args()
    if args.action == "stage":
        if not all((args.site, args.release, args.manifest)):
            parser.error("stage requires --site --release --manifest")
        stage(args.site, args.target, args.release, args.manifest)
    elif args.action == "deploy":
        deploy(args.target)
    else:
        verify_domains(args.target)
