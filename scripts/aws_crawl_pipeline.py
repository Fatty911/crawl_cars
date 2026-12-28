#!/usr/bin/env python3
"""AWS source-only collection, immutable mirrors and provenance-bound processing."""

from __future__ import annotations

import argparse
import base64
import fcntl
import hashlib
import http.client
import ipaddress
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import urllib.request
import urllib.error
from urllib.parse import quote, urlencode, urlsplit
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts import aws_raw_bundle as raw
from scripts import aws_raw_platforms as platforms
from scripts import plan_aws_crawl_priority as priority
from scripts.prepare_cnb_pages import manifest_assets, safe_path


ROOT = Path(__file__).resolve().parents[1]
PLAN = Path("/etc/crawl-cars/aws-crawl-plan.json")
CNB_BUILD_CREDENTIAL = Path("/etc/crawl-cars/cnb-build-credential.json")
STATE_ROOT = Path("/var/lib/crawl-cars/aws-pipeline")
WORKFLOW = "remerge-and-publish.yml"
PAGE_MIRRORS = {
    "cloudflare": ("cnb-pages.yml", "cloudflare-pages", ("https://cars2.jiucai.eu.org/",)),
    "codeberg": ("codeberg-pages.yml", "codeberg-pages",
                 ("https://cars3.jiucai.eu.org/", "https://xuerui911.codeberg.page/crawl-cars/")),
}
GITLAB_PAGES_BASE = "https://crawl-cars-5b0684.gitlab.io/"
CNB_ACCEPTANCE_STAGES = ("验收AWS原始镜像（不爬取、不自驱修复）", "验收已处理 Pages 制品")
PROCESSED_RELEASE = r"cnb-data-[0-9]{8}-remerged-verified-r[1-9][0-9]*a[1-9][0-9]*"
MAX_PAGE_ASSET_BYTES = 512 * 1024 * 1024
MAX_PAGE_READBACK_BYTES = 2 * 1024 * 1024 * 1024
SKU_LINK_ASSET = "data/sku-link-gaps.json"
SOURCES = {
    "autohome": ("scripts.collect_aws_autohome", "autohome-source.json", "scripts/test_autohome.py"),
    "dongchedi": ("scripts.refresh_aws_dongchedi", "dongchedi-source.json", "scripts/crawl_dongchedi.py"),
    "yiche": ("scripts.collect_aws_yiche", "yiche-source.json", "scripts/crawl_yiche.py"),
}
REQUIRED_SOURCES = {
    "scripts/aws_crawl_pipeline.py", "scripts/aws_raw_platforms.py", "scripts/aws_raw_bundle.py",
    "scripts/aws_crawl_runtime.py", "scripts/plan_aws_crawl_priority.py",
    "scripts/refresh_aws_autohome_ranks.py", "scripts/normalize_autohome_priority_ranks.py",
    "scripts/collect_aws_autohome.py", "scripts/refresh_aws_dongchedi.py",
    "scripts/collect_aws_yiche.py", "scripts/test_autohome.py", "scripts/crawl_dongchedi.py",
    "scripts/crawl_yiche.py", "crawl_state/__init__.py", "crawl_state/registry.py",
    "requirements.txt", ".github/workflows/" + WORKFLOW,
    "scripts/verify_pages_rendered_data.js", "scripts/sku_link_gaps.js",
    "config/filter_conditions.json", "docs/filter_conditions.json", "docs/app.js",
    "config/source_identity_evidence.json",
}


class PipelineError(RuntimeError):
    pass


class Pending(PipelineError):
    pass


class ReadbackPermissionDenied(PipelineError):
    """An explicit readback authorization denial, never a visibility delay."""
    pass


class QuarantineBatch(Exception):
    """Raised when an exact processing run exhausted retries and should be quarantined."""

    def __init__(self, run_id, reason):
        super().__init__(reason)
        self.run_id = run_id
        self.reason = reason


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


_NO_DIGEST = object()


def private_json(path, expected=_NO_DIGEST):
    path = Path(path)
    if path.is_symlink() or path.absolute() != path.resolve() or not path.is_file():
        raise PipelineError("private reference must be a regular absolute file without symlinks")
    stat = path.stat()
    if stat.st_uid not in (0, os.geteuid()) or stat.st_mode & 0o077 or stat.st_size > 1024 * 1024:
        raise PipelineError("private plan/manifest ownership, mode or size is invalid")
    payload = path.read_bytes()
    if expected is not _NO_DIGEST:
        if not isinstance(expected, str) or not re.fullmatch(r"[0-9a-f]{64}", expected):
            raise PipelineError("approved private reference digest must be a 64-hex sha256")
        if hashlib.sha256(payload).hexdigest() != expected:
            raise PipelineError("approved private reference changed")
    return json.loads(payload)


def atomic_json(path, value):
    fd, temporary = tempfile.mkstemp(prefix=".pipeline-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, sort_keys=True, indent=2)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(temporary).unlink(missing_ok=True)


def git(repo, *args):
    result = subprocess.run(["git", *args], cwd=repo, capture_output=True, check=False)
    if result.returncode:
        raise PipelineError("frozen source Git verification failed")
    return result.stdout


def validate_plan(path, repo=ROOT):
    plan = private_json(path)
    if plan.get("schema") != 1 or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,47}", plan.get("plan_id", "")):
        raise PipelineError("invalid plan identity")
    producer = plan.get("producer_commit", "")
    if not re.fullmatch(r"[0-9a-f]{40}", producer) or git(repo, "rev-parse", "HEAD").decode().strip() != producer:
        raise PipelineError("checkout is not the frozen producer commit")
    python = plan.get("python", {})
    executable = Path(sys.executable).resolve()
    if python.get("path") != str(executable) or python.get("sha256") != digest(executable):
        raise PipelineError("the approved existing Python changed")
    reference = plan.get("source_manifest", {})
    if not isinstance(reference, dict) or not {"path", "sha256"} <= reference.keys():
        raise PipelineError("source manifest reference must specify path and sha256")
    manifest = private_json(reference["path"], reference["sha256"])
    files = manifest.get("files", {})
    source_paths = git(repo, "ls-tree", "-r", "--name-only", producer, "--", "scripts", "crawl_state")
    tracked_python = {name for name in source_paths.decode().splitlines() if name.endswith(".py")}
    if manifest.get("producer_commit") != producer or not (REQUIRED_SOURCES | tracked_python) <= files.keys():
        raise PipelineError("source manifest omits required executable/consumer dependencies")
    for name, sha in files.items():
        source = repo / name
        if (Path(name).is_absolute() or ".." in Path(name).parts or source.is_symlink()
                or not source.is_file() or not re.fullmatch(r"[0-9a-f]{64}", sha)
                or digest(source) != sha or hashlib.sha256(git(repo, "show", producer + ":" + name)).hexdigest() != sha):
            raise PipelineError("relevant source is dirty, untracked or differs from the approved commit")
    workflow_text = (repo / (".github/workflows/" + WORKFLOW)).read_text()
    if "--original-only" in workflow_text or "--pattern 'merged_*.json'" in workflow_text:
        raise PipelineError("AWS-only verified baseline follow-up is not installed; activation remains blocked")
    mode = plan.get("mode", "debug")
    if mode not in ("debug", "aws-production"):
        raise PipelineError("unsupported collection mode")
    targets = plan.get("targets", {})
    if not targets or not targets.keys() <= SOURCES.keys():
        raise PipelineError("plan must select known explicit sources")
    caps = []
    for source, entry in targets.items():
        limit = entry.get("row_limit", 30)
        runtime = entry.get("runtime_seconds", 240)
        max_limit = 30 if mode == "debug" else 120
        if type(limit) is not int or not 0 <= limit <= max_limit or type(runtime) is not int or not 60 <= runtime <= 3600:
            raise PipelineError("invalid collection cap")
        caps.append(limit)
        ranking = entry.get("priority")
        if ranking is not None:
            if (not isinstance(ranking, dict) or not {"catalog_path", "catalog_sha256"} <= ranking.keys()
                    or not ranking.keys() <= {"catalog_path", "catalog_sha256", "rankings_path", "refresh"}
                    or "path" in entry or "sha256" in entry or not limit
                    or type(ranking.get("refresh", False)) is not bool
                    or ranking.get("refresh") and (source != "autohome" or not ranking.get("rankings_path"))):
                raise PipelineError("priority targets require a pinned catalog and a positive row cap")
            catalog = private_json(ranking["catalog_path"], ranking["catalog_sha256"])
            if catalog.get("source") != source or not catalog.get("targets"):
                raise PipelineError("priority catalog source is not the configured collector")
            continue
        values = private_json(entry["path"], entry["sha256"])
        if Path(entry["path"]).stat().st_size > 65536:
            raise PipelineError("target manifest exceeds the collector's existing size bound")
        if not 1 <= len(values) <= 30:
            raise PipelineError("target manifest must contain 1 to 30 explicit targets")
        if source == "yiche":
            if not isinstance(values, dict):
                raise PipelineError("Yiche manifest must map explicit URLs to identities")
            for url, identity in values.items():
                if (not re.fullmatch(r"https://car\.yiche\.com/[a-z0-9-]+/peizhi/", url)
                        or not isinstance(identity, dict) or set(identity) != {"serial_id", "series", "brand"}
                        or not re.fullmatch(r"[1-9][0-9]{0,9}", identity.get("serial_id", ""))
                        or not all(isinstance(x, str) and x.strip() for x in identity.values())):
                    raise PipelineError("invalid Yiche target")
        else:
            if not isinstance(values, list):
                raise PipelineError("source target manifest must be an array")
            required = {"car_id", "series", "brand"} if source == "autohome" else {"id", "name", "brand"}
            seen = set()
            for identity in values:
                key = "car_id" if source == "autohome" else "id"
                if (not isinstance(identity, dict) or not required <= identity.keys()
                        or not identity.keys() <= (required | ({"spec_id"} if source == "autohome" else set()))
                        or not all(isinstance(x, str) and x.strip() for x in identity.values())
                        or not re.fullmatch(r"[1-9][0-9]{0,9}", identity.get(key, ""))
                        or (identity[key], identity.get("spec_id")) in seen):
                    raise PipelineError("invalid or duplicate source target")
                seen.add((identity[key], identity.get("spec_id")))
    if mode == "debug" and (0 in caps or sum(caps) > 30):
        raise PipelineError("debug collection requires a positive total row cap <=30")
    network = plan.get("network", {})
    address = ipaddress.ip_address(network.get("probe_ip", ""))
    if address.version != 4 or address.is_loopback or address.is_unspecified or not 1 <= network.get("probe_port", 22) <= 65535:
        raise PipelineError("invalid direct-denial control probe")
    remotes = plan.get("platforms", {})
    required_mirrors = {"github", "cnb", "gitlab"}
    if (not required_mirrors <= remotes.keys() <= required_mirrors | {"gitee"}
            or remotes["github"].get("repo") != "Fatty911/crawl_cars"):
        raise PipelineError("required raw mirrors or platform names differ from the approved configuration")
    if "gitee" in remotes and (
            set(remotes["gitee"]) != {"project", "storage"} or remotes["gitee"]["project"] != platforms.GITEE_PROJECT):
        raise PipelineError("Gitee project differs from the approved storage repository")
    if remotes["cnb"].get("repo") != "xuerui911-mirror/crawl_cars":
        raise PipelineError("CNB repository differs from the approved storage repository")
    for platform in remotes.keys() - {"github"}:
        storage = remotes[platform].get("storage", {})
        if not isinstance(storage, dict) or storage.get("ref") != "main":
            raise PipelineError("native storage ref must target main")
        if storage.get("follow_ref") is True:
            if not storage.keys() <= {"ref", "commit", "follow_ref"} or (
                    "commit" in storage and not re.fullmatch(r"[0-9a-f]{40}", storage.get("commit", ""))):
                raise PipelineError("native follow_ref storage configuration is invalid")
        elif not re.fullmatch(r"[0-9a-f]{40}", storage.get("commit", "")):
            raise PipelineError("native storage ref must have its own pinned commit")
    if remotes["gitlab"].get("project") != "xuerui911/crawl_cars":
        raise PipelineError("GitLab project differs from the approved storage repository")
    cnb_acceptance = remotes["cnb"].get("acceptance")
    follow_cnb = remotes["cnb"].get("storage", {}).get("follow_ref") is True
    if cnb_acceptance is not None and (
            not isinstance(cnb_acceptance, dict)
            or not (set() if follow_cnb else {"ci_sha256"}) <= cnb_acceptance.keys() <= {"ci_sha256", "credential"}
            or ("credential" in cnb_acceptance and cnb_acceptance["credential"] != "dedicated")
            or ("ci_sha256" in cnb_acceptance and not re.fullmatch(r"[0-9a-f]{64}", cnb_acceptance.get("ci_sha256", "")))):
        raise PipelineError("CNB acceptance requires a pinned data-only CI file and a supported credential source")
    native_pages = remotes["gitlab"].get("pages")
    follow_gitlab = remotes["gitlab"].get("storage", {}).get("follow_ref") is True
    if native_pages is not None and (
            not isinstance(native_pages, dict)
            or not ({"url"} if follow_gitlab else {"url", "ci_sha256"}) <= native_pages.keys() <= {"url", "ci_sha256"}
            or native_pages.get("url") != GITLAB_PAGES_BASE
            or ("ci_sha256" in native_pages and not re.fullmatch(r"[0-9a-f]{64}", native_pages.get("ci_sha256", "")))):
        raise PipelineError("GitLab Pages requires the verified project origin and a pinned data-only CI file")
    process = plan.get("processing", {})
    mirrors = process.get("page_mirrors", [])
    if (not isinstance(mirrors, list) or any(not isinstance(name, str) or name not in PAGE_MIRRORS for name in mirrors)
            or len(mirrors) != len(set(mirrors))
            or any(".github/workflows/" + PAGE_MIRRORS[name][0] not in files for name in mirrors)):
        raise PipelineError("Pages mirror workflows must be explicitly selected and pinned")
    follow_proc = process.get("follow_ref") is True
    if (process.get("ref") != "main" or process.get("workflow") != WORKFLOW
            or process.get("pages_base") != "https://cars.jiucai.eu.org/"):
        raise PipelineError("processing consumer/ref/Pages identity differs from approved source")
    if follow_proc:
        if (("commit" in process and not re.fullmatch(r"[0-9a-f]{40}", process.get("commit", "")))
                or ("workflow_sha256" in process
                    and not re.fullmatch(r"[0-9a-f]{64}", process.get("workflow_sha256", "")))):
            raise PipelineError("processing consumer/ref/Pages identity differs from approved source")
    elif (process.get("commit") != producer
            or process.get("workflow_sha256") != files[".github/workflows/" + WORKFLOW]):
        raise PipelineError("processing consumer/ref/Pages identity differs from approved source")
    max_retries = process.get("max_retries", 0)
    if type(max_retries) is not int or not 0 <= max_retries <= 3:
        raise PipelineError("processing max_retries must be an integer between 0 and 3")
    if max_retries > 0 and not follow_proc:
        raise PipelineError("processing max_retries requires follow_ref processing")
    quarantine_on_failure = process.get("quarantine_on_failure", False)
    if type(quarantine_on_failure) is not bool:
        raise PipelineError("processing quarantine_on_failure must be a boolean")
    if quarantine_on_failure and not follow_proc:
        raise PipelineError("processing quarantine_on_failure requires follow_ref processing")
    max_consecutive = process.get("max_consecutive_quarantines", 2)
    if type(max_consecutive) is not int or not 1 <= max_consecutive <= 5:
        raise PipelineError("processing max_consecutive_quarantines must be an integer between 1 and 5")
    schedule = plan.get("schedule")
    if schedule is not None:
        validate_schedule(schedule)
        if schedule.get("daily_gap") and (mode != "aws-production" or len(targets) < 2
                or not all(entry.get("priority") and entry.get("row_limit", 30) for entry in targets.values())):
            raise PipelineError("daily gap requires capped multi-source production catalogs")
    fingerprint = {"plan_sha256": digest(Path(path)), "sources": files,
                   "source_manifest_sha256": reference["sha256"],
                   "targets": {key: (value["priority"]["catalog_sha256"] if value.get("priority") is not None else value["sha256"])
                               for key, value in targets.items()}}
    return plan, fingerprint


def assert_aws(mode):
    if os.geteuid() != 0 or Path("/sys/devices/virtual/dmi/id/sys_vendor").read_text().strip() != "Amazon EC2":
        raise PipelineError("collection application is restricted to the authorized AWS EC2 host")
    if mode == "aws-production":
        cgroup = Path("/proc/self/cgroup").read_text()
        if ("/crawl-cars-aws-pipeline.service" not in cgroup or not os.getenv("INVOCATION_ID")
                or os.getenv("AWS_CRAWL_PRODUCTION_AUTHORIZED") != "1"):
            raise PipelineError("unbounded production requires the approved AWS systemd service")


def collector_command(source, entry, target, output, network):
    command = [sys.executable, "-m", SOURCES[source][0], "--output", str(output),
               "--probe-ip", network["probe_ip"], "--probe-port", str(network.get("probe_port", 22)),
               "--runtime-seconds", str(entry.get("runtime_seconds", 240))]
    limit = entry.get("row_limit", 30)
    if source == "yiche":
        values = json.loads(target.read_bytes())
        command += ["--target-manifest", str(target), "--max-series", str(len(values)), "--max-rows", str(limit)]
        for url in values:
            command += ["--series", url]
    else:
        command += ["--targets", str(target), "--max-trims", str(limit)]
    return command


class Actions:
    def __init__(self, repo):
        self.base = "repos/" + repo

    def api(self, method, path, body=None):
        command = ["gh", "api", "--hostname", "github.com", "--method", method,
                   "-H", "X-GitHub-Api-Version: 2026-03-10", self.base + path]
        if body is not None:
            command += ["--input", "-"]
        result = subprocess.run(command, input=json.dumps(body) if body is not None else None,
                                capture_output=True, text=True, timeout=120, check=False)
        if result.returncode:
            raise Pending("GitHub API failed; durable dispatch state is retained")
        return json.loads(result.stdout) if result.stdout.strip() else None


class PageReader:
    """Keep small control documents as bytes, hash data assets incrementally."""

    def __init__(self, fetch):
        self.fetch = fetch

    def __call__(self, url, maximum):
        def document(response):
            payload = response.read(maximum + 1)
            if not payload or len(payload) > maximum:
                raise Pending("Pages document is empty or oversized")
            return payload

        return self.fetch(url, document)

    def asset_digest(self, url, size):
        def checksum(response):
            remaining = size
            result = hashlib.sha256()
            while remaining:
                block = response.read(min(1024 * 1024, remaining))
                if not block or len(block) > remaining:
                    return None
                result.update(block)
                remaining -= len(block)
            return None if response.read(1) else result.hexdigest()

        return self.fetch(url, checksum)


@PageReader
def page_get(url, consume):
    platforms.https_url(url)
    request = urllib.request.Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "aws-crawl-provenance"})
    try:
        with urllib.request.build_opener(platforms.NoRedirect()).open(request, timeout=60) as response:
            if response.status != 200:
                raise PipelineError("Pages health response is unsuccessful")
            return consume(response)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise ReadbackPermissionDenied("Pages readback authorization denied") from None
        raise Pending("Pages readback unavailable; cursor was not advanced") from None
    except (OSError, http.client.HTTPException):
        raise Pending("Pages readback unavailable; cursor was not advanced") from None


def verify_page_data(manifest, base, get_page, *, sku_feedback=None):
    """Read back what Pages actually serves, including the filtered snapshot."""
    files = manifest.get("files")
    if not isinstance(files, dict):
        raise Pending("Pages data asset inventory is unavailable")
    try:
        expected = {}
        for name, metadata in manifest_assets(files):
            if not metadata:
                continue
            entry = (metadata.get("sha256"), metadata.get("size"))
            if name in expected and (expected[name] != entry or name in
                                      (SKU_LINK_ASSET, "data/metric-coverage.json", "data/metric-observations.json",
                                       "data/field-coverage.json")):
                raise ValueError("conflicting asset descriptors")
            expected[name] = entry
        references = []
        # Older immutable releases predate the rendered-link measurement.
        if SKU_LINK_ASSET in expected:
            references.append(SKU_LINK_ASSET)
        for name in ("data/metric-observations.json", "data/metric-coverage.json", "data/field-coverage.json"):
            if name in expected:
                references.append(name)
        for field in ("latestJsonChunks", "filteredJsonChunks"):
            chunks = files.get(field)
            if chunks is None:
                continue
            if not isinstance(chunks, list):
                raise ValueError("invalid Pages chunk descriptors")
            paths = [entry["path"] for entry in chunks]
            if len(set(paths)) != len(paths):
                raise ValueError("duplicate Pages chunk references")
            references.extend(paths)
        if not files.get("latestJsonChunks") and "latestJson" not in files:
            raise ValueError("missing latest Pages data reference")
        references.append(files["filteredJson"])
        references.extend(files[field] for field in ("latestJson", "latestCsv", "filteredCsv") if field in files)
        references = list(dict.fromkeys(references))
        if len(references) > 128:
            raise ValueError("excessive Pages readback references")
        assets, total = {}, 0
        for name in references:
            path = safe_path(name).as_posix()
            if not path.startswith("data/"):
                raise ValueError("data reference escaped the data directory")
            digest, size = expected[name]
            if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                raise ValueError("missing exact asset digest")
            if type(size) is not int or not 0 < size <= MAX_PAGE_ASSET_BYTES:
                raise ValueError("invalid asset byte bound")
            if name in (SKU_LINK_ASSET, "data/metric-coverage.json", "data/field-coverage.json") and size > 8 * 1024 * 1024:
                raise ValueError("oversized SKU feedback")
            total += size
            if total > MAX_PAGE_READBACK_BYTES:
                raise ValueError("data readback exceeds total byte budget")
            assets[path] = {"sha256": digest, "size": size}
    except (ValueError, TypeError, KeyError, AttributeError) as error:
        raise Pending("Pages data asset inventory is invalid") from error
    for name, entry in assets.items():
        try:
            url = base + quote(name, safe="/")
            capture = name in (SKU_LINK_ASSET, "data/metric-coverage.json") and sku_feedback is not None
            if isinstance(get_page, PageReader) and not capture:
                actual = get_page.asset_digest(url, entry["size"])
            else:
                payload = get_page(url, entry["size"])
                actual = hashlib.sha256(payload).hexdigest() if len(payload) == entry["size"] else None
        except ReadbackPermissionDenied:
            raise
        except PipelineError as error:
            raise Pending("Pages data asset is not yet available") from error
        if actual != entry["sha256"]:
            raise Pending("Pages data asset bytes differ from the verified manifest: " + name)
        if capture:
            try:
                report = json.loads(payload)
                if name == "data/metric-coverage.json":
                    values = priority.metric_gap_summary(report)
                    if len(json.dumps([sku_feedback, values], ensure_ascii=False, indent=4).encode()) > 384 * 1024:
                        raise ValueError("combined parameter and link feedback exceeds budget")
                    sku_feedback["metric_gaps"] = values
                    continue
                summary = priority.sku_gap_summary(report)
                if len(json.dumps({"dispatch": {"sku_links": {"gaps": summary}}},
                                  ensure_ascii=False, indent=2).encode()) > 384 * 1024:
                    raise ValueError("SKU summary exceeds the private journal budget")
            except (KeyError, TypeError, ValueError, RecursionError) as error:
                raise Pending("invalid Pages SKU link feedback") from error
            sku_feedback.update(counts=report["counts"], selected_counts=report["selectedCounts"], gaps=summary)
    return assets


def verified_archive(actions, manifest, payload):
    provenance = manifest.get("provenance", {})
    date = manifest.get("date", "")
    run_id = str(provenance.get("workflowRunId", ""))
    attempt = str(provenance.get("workflowRunAttempt", ""))
    if (not isinstance(date, str) or not re.fullmatch(r"[0-9]{8}", date)
            or not re.fullmatch(r"[1-9][0-9]{0,17}", run_id)
            or not re.fullmatch(r"[1-9][0-9]{0,5}", attempt)):
        raise Pending("live Pages has no exact verified archive identity")
    tag = f"cnb-data-{date}-remerged-verified-r{run_id}a{attempt}"
    release = actions.api("GET", "/releases/tags/" + tag)
    if (release.get("tag_name") != tag or release.get("immutable") is not True
            or release.get("draft") is not False or release.get("prerelease") is not False):
        raise Pending("the exact Pages archive is not an immutable published release")
    required = {"manifest.json", "verified-site.zip"}
    assets = [item for item in release.get("assets", []) if item.get("name") in required]
    if (len(assets) != len(required) or {item["name"] for item in assets} != required
            or any(item.get("state") != "uploaded" or type(item.get("size")) is not int
                   or item["size"] <= 0 or not re.fullmatch(r"sha256:[0-9a-f]{64}", item.get("digest") or "")
                   for item in assets)):
        raise Pending("the exact Pages archive lacks completed immutable assets")
    live_sha = hashlib.sha256(payload).hexdigest()
    entry = next(item for item in assets if item["name"] == "manifest.json")
    if entry["size"] != len(payload) or entry["digest"] != "sha256:" + live_sha:
        raise Pending("live Pages manifest bytes differ from the exact verified archive")
    return tag, live_sha


def _parse_hhmm(value):
    if not isinstance(value, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", value):
        raise PipelineError("invalid schedule time format")
    hour, minute = value.split(":", 1)
    return int(hour), int(minute)


def _gap_window(schedule):
    return (_parse_hhmm(schedule.get("gap_window_start", "08:30")),
            _parse_hhmm(schedule.get("gap_window_end", "22:00")))


def validate_schedule(schedule):
    allowed = {
        "cadence", "timezone_offset_hours", "window_start", "window_end",
        "start_days", "jitter_day_max", "start_time", "start_jitter_minutes",
        "backfill_until", "backfill_cooldown_minutes", "daily_gap",
        "gap_window_start", "gap_window_end",
    }
    if not isinstance(schedule, dict) or not schedule.keys() <= allowed or schedule.get("cadence") != "semi_monthly":
        raise PipelineError("invalid crawl schedule configuration")
    if type(schedule.get("daily_gap", False)) is not bool:
        raise PipelineError("daily_gap must be boolean")
    if schedule.get("daily_gap") and (schedule.get("timezone_offset_hours", 8) != 8
                                      or schedule.get("backfill_until") is not None):
        raise PipelineError("daily gap requires Beijing time and replaces legacy backfill")
    offset = schedule.get("timezone_offset_hours", 8)
    if type(offset) is not int or not -12 <= offset <= 14:
        raise PipelineError("invalid schedule timezone offset")
    ws = _parse_hhmm(schedule.get("window_start", "08:00"))
    we = _parse_hhmm(schedule.get("window_end", "23:00"))
    if "gap_window_start" in schedule or "gap_window_end" in schedule:
        gap_start, gap_end = _gap_window(schedule)
        if not schedule.get("daily_gap") or not ws <= gap_start < gap_end <= we:
            raise PipelineError("daily gap window must fit within the approved collection window")
    st = _parse_hhmm(schedule.get("start_time", "08:30"))
    if not ws <= st < we:
        raise PipelineError("schedule start time must fall within the human-hours window")
    start_days = schedule.get("start_days", [1, 16])
    if (not isinstance(start_days, list) or len(start_days) != 2
            or any(type(day) is not int or not 1 <= day <= 28 for day in start_days)
            or start_days[0] >= start_days[1]):
        raise PipelineError("schedule start_days must contain two strictly increasing days 1..28")
    day_jitter = schedule.get("jitter_day_max", 1)
    if (type(day_jitter) is not int or not 0 <= day_jitter <= 3
            or start_days[0] + day_jitter >= start_days[1] or start_days[1] + day_jitter > 28):
        raise PipelineError("invalid schedule day jitter")
    minute_jitter = schedule.get("start_jitter_minutes", 45)
    if type(minute_jitter) is not int or not 0 <= minute_jitter <= 180:
        raise PipelineError("invalid schedule minute jitter")
    backfill_until = schedule.get("backfill_until")
    if backfill_until is not None:
        if not isinstance(backfill_until, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", backfill_until):
            raise PipelineError("invalid backfill_until date format")
        try:
            datetime.strptime(backfill_until, "%Y-%m-%d")
        except ValueError as error:
            raise PipelineError("invalid backfill_until calendar date") from error
    cooldown = schedule.get("backfill_cooldown_minutes")
    if cooldown is not None and (type(cooldown) is not int or not 15 <= cooldown <= 720):
        raise PipelineError("invalid backfill cooldown minutes")


def _schedule_context(schedule, now_utc):
    tz = timezone(timedelta(hours=schedule.get("timezone_offset_hours", 8)))
    now_local = now_utc.astimezone(tz)
    d0, d1 = schedule.get("start_days", [1, 16])
    if now_local.day < d1:
        cycle = f"{now_local.year:04d}{now_local.month:02d}-H1"
        base_day = d0
    else:
        cycle = f"{now_local.year:04d}{now_local.month:02d}-H2"
        base_day = d1
    ws = _parse_hhmm(schedule.get("window_start", "08:00"))
    we = _parse_hhmm(schedule.get("window_end", "23:00"))
    backfill_until = schedule.get("backfill_until")
    backfill_active = bool(backfill_until and now_local.strftime("%Y-%m-%d") <= backfill_until)
    minute = now_local.hour, now_local.minute
    gap_start, gap_end = _gap_window(schedule)
    return {
        "now_local": now_local,
        "cycle": cycle,
        "period": now_local.strftime("%Y%m%d"),
        "base_day": base_day,
        "in_window": ws <= minute < we,
        "in_gap_window": ws <= minute < we and gap_start <= minute < gap_end,
        "backfill_active": backfill_active,
    }


def _ensure_cycle_start(directory, schedule, ctx):
    schedule_path = directory / "schedule.json"
    record = private_json(schedule_path) if schedule_path.exists() else {}
    if not isinstance(record, dict):
        raise PipelineError("schedule state file is invalid")
    existing = record.get(ctx["cycle"])
    if isinstance(existing, str):
        try:
            parsed = datetime.fromisoformat(existing)
        except ValueError as error:
            raise PipelineError("schedule state timestamp is invalid") from error
        if parsed.tzinfo is not None and parsed.utcoffset() == ctx["now_local"].utcoffset():
            return parsed
    day_offset = secrets.randbelow(schedule.get("jitter_day_max", 1) + 1)
    minute_offset = secrets.randbelow(schedule.get("start_jitter_minutes", 45) + 1)
    sh, sm = _parse_hhmm(schedule.get("start_time", "08:30"))
    start_dt = datetime(
        ctx["now_local"].year, ctx["now_local"].month, ctx["base_day"] + day_offset,
        sh, sm, tzinfo=ctx["now_local"].tzinfo,
    ) + timedelta(minutes=minute_offset)
    record[ctx["cycle"]] = start_dt.isoformat()
    atomic_json(schedule_path, record)
    return start_dt


def maintenance_only(stats):
    # A short top-sellers list can be exhausted in a single batch even when
    # most unambiguously shared series have never been observed twice.
    return bool(stats and not stats.get("sku_gap_targets") and stats["prior_rows"] and stats["hot"] >= 10
                and stats["covered"] * 5 >= stats["hot"] * 4
                and stats.get("shared", 0) >= stats["hot"]
                and stats.get("shared_covered", 0) * 5 >= stats["shared"] * 4)


def daily_task(directory, schedule, ctx, prior):
    """Two independent cursors; the original pipeline lock still serializes all work."""
    path = directory / "daily-tasks.json"
    ledger = private_json(path) if path.exists() else {}
    if ledger.get("period") != ctx["period"]:
        ledger = {"period": ctx["period"], "rows": 0, "increment": ledger.get("increment")}
    if prior.get("complete") and prior.get("tag") != ledger.get("last_tag"):
        if str(prior.get("cycle", "")).startswith("BF-"):
            if not prior.get("quarantined") and prior["period"] == ctx["period"]:
                ledger["rows"] += sum(asset["rows"] for asset in prior["sources"].values())
        elif not prior.get("quarantined"):
            ledger["increment"] = prior["cycle"]
        ledger["last_tag"] = prior["tag"]
        atomic_json(path, ledger)
    if ledger.get("increment") != ctx["cycle"]:
        start = _ensure_cycle_start(directory, schedule, ctx)
        if ctx["now_local"] >= start:
            return "increment", ledger["rows"]
    if not ctx["in_gap_window"] or ledger["rows"] >= 2500:
        return "idle", ledger["rows"]
    return "gap", ledger["rows"]


def collection_window_open(schedule, cycle, now_utc):
    """Check the frozen task on each source start, including after a restart."""
    ctx = _schedule_context(schedule, now_utc)
    if schedule.get("daily_gap") and str(cycle).startswith("BF-"):
        return ctx["in_gap_window"]
    return ctx["in_window"]


def _ensure_backfill_cooldown_and_cycle(directory, schedule, ctx, prior_state):
    schedule_path = directory / "schedule.json"
    record = private_json(schedule_path) if schedule_path.exists() else {}
    if not isinstance(record, dict):
        raise PipelineError("schedule state file is invalid")
    # A reviewed cutover may copy the schedule but cannot reuse a journal
    # bound to another producer. Honor the existing cooldown on first entry.
    inherited = schedule.get("daily_gap") and not prior_state.get("tag") and record.get("backfill_after_tag")
    if inherited or (prior_state.get("complete") and str(prior_state.get("cycle", "")).startswith("BF-")):
        prior_tag = inherited or prior_state.get("tag")
        if record.get("backfill_after_tag") != prior_tag:
            completed_raw = prior_state.get("completed_at")
            base_dt = ctx["now_local"]
            if isinstance(completed_raw, str):
                try:
                    parsed_done = datetime.fromisoformat(completed_raw)
                    if parsed_done.tzinfo is not None:
                        base_dt = parsed_done.astimezone(ctx["now_local"].tzinfo)
                except ValueError:
                    pass
            cooldown_mins = schedule.get("backfill_cooldown_minutes", 45)
            jitter = secrets.randbelow(16)
            next_at = base_dt + timedelta(minutes=cooldown_mins + jitter)
            record["backfill_after_tag"] = prior_tag
            record["backfill_next_at"] = next_at.isoformat()
            atomic_json(schedule_path, record)
        else:
            try:
                next_at = datetime.fromisoformat(record["backfill_next_at"])
            except (KeyError, TypeError, ValueError) as error:
                raise PipelineError("schedule backfill timestamp is invalid") from error
            if next_at.tzinfo is None:
                next_at = next_at.replace(tzinfo=ctx["now_local"].tzinfo)
            else:
                next_at = next_at.astimezone(ctx["now_local"].tzinfo)
        if ctx["now_local"] < next_at:
            return None, {"status": "WAITING_FOR_BACKFILL_COOLDOWN", "cycle": prior_state.get("cycle"), "next_at": next_at.isoformat()}
    seq_key = f"bf_seq_{ctx['period']}"
    seq = int(record.get(seq_key, 0)) + 1
    record[seq_key] = seq
    atomic_json(schedule_path, record)
    return f"BF-{ctx['period']}-{seq:02d}", None


def _dispatch_processing_run(state, plan, actions, save, get_page, *, retry_count=0, failed_run_ids=()):
    process = plan["processing"]
    follow_proc = process.get("follow_ref") is True
    tag, producer = state["tag"], plan["producer_commit"]
    dispatch = state.setdefault("dispatch", {})
    main_sha = actions.api("GET", "/git/ref/heads/main")["object"]["sha"]
    if follow_proc:
        if not isinstance(main_sha, str) or not re.fullmatch(r"[0-9a-f]{40}", main_sha):
            raise PipelineError("processing main ref has an invalid commit")
    elif main_sha != process["commit"]:
        raise PipelineError("processing main advanced; the frozen plan cannot dispatch")
    if actions.api("GET", "/git/ref/tags/" + tag)["object"]["sha"] != producer:
        raise PipelineError("raw tag moved away from the producer")
    manifest_url = process["pages_base"] + "data/manifest.json"
    baseline_payload = get_page(manifest_url, 1024 * 1024)
    baseline_manifest = json.loads(baseline_payload)
    provenance = baseline_manifest.get("provenance", {})
    if provenance.get("awsRawRelease") == tag:
        # Recover the run ID only. All acceptance checks below still apply.
        run_id = str(provenance.get("workflowRunId", ""))
        if (not retry_count and not dispatch and re.fullmatch(r"[1-9][0-9]{0,17}", run_id)
                and provenance.get("awsRawProducerCommit") == producer
                and provenance.get("awsRawManifestSha256") == state["raw_manifest_sha256"]):
            verified_archive(actions, baseline_manifest, baseline_payload)
            dispatch.update(status="pending", run_id=int(run_id), raw_tag=tag,
                            head_sha=provenance.get("codeCommit"), ref="main",
                            reconciled_from_pages_provenance=True)
            save()
            return
        raise Pending("live Pages already includes this raw tag; reconcile its existing dispatch")
    baseline_tag, baseline_sha = verified_archive(actions, baseline_manifest, baseline_payload)
    runs = actions.api("GET", "/actions/workflows/" + WORKFLOW + "/runs?event=workflow_dispatch&per_page=100")
    if get_page(manifest_url, 1024 * 1024) != baseline_payload:
        raise Pending("live Pages advanced during dispatch preflight")
    if any(run.get("display_title") == "Process " + tag and run.get("head_branch") == "main"
           and run.get("status") != "completed" for run in runs["workflow_runs"]):
        raise Pending("processing already active for this raw release")
    dispatch.clear()
    dispatch.update(status="pending", before_ids=[x["id"] for x in runs["workflow_runs"]],
                    ref="main", head_sha=main_sha if follow_proc else process["commit"], raw_tag=tag,
                    baseline_tag=baseline_tag, baseline_manifest_sha256=baseline_sha)
    if retry_count:
        dispatch["retry_count"] = retry_count
    if failed_run_ids:
        dispatch["failed_run_ids"] = list(failed_run_ids)
    save()  # Commit intent before POST; retries never blindly send it again.
    response = actions.api("POST", "/actions/workflows/" + WORKFLOW + "/dispatches",
                           {"ref": "main", "inputs": {"aws_raw_release": tag, "release_tag": baseline_tag}})
    if not response or type(response.get("workflow_run_id")) is not int:
        raise Pending("dispatch response has no run ID; reconcile recorded before/after IDs without redispatch")
    dispatch["run_id"] = response["workflow_run_id"]
    save()


def advance_processing(state, plan, actions, save, get_page=page_get, *, readback_only=False):
    process = plan["processing"]
    follow_proc = process.get("follow_ref") is True
    tag, producer = state["tag"], plan["producer_commit"]
    dispatch = state.setdefault("dispatch", {})
    remotes = plan.get("platforms", {})
    native_followup = (
        any(name != "github" for name in remotes)
        or bool(process.get("page_mirrors"))
    )
    if native_followup and dispatch.get("status") == "accepted":
        return
    if readback_only and not dispatch.get("run_id"):
        raise PipelineError("readback requires an existing dispatch")
    if not dispatch:
        _dispatch_processing_run(state, plan, actions, save, get_page)
    if "run_id" not in dispatch:
        runs = actions.api("GET", "/actions/workflows/" + WORKFLOW + "/runs?event=workflow_dispatch&per_page=100")
        dispatch["after_ids"] = [x["id"] for x in runs["workflow_runs"]]
        if follow_proc:
            candidates = [x for x in runs["workflow_runs"] if x["id"] not in dispatch["before_ids"]
                          and re.fullmatch(r"[0-9a-f]{40}", str(x.get("head_sha") or ""))
                          and x.get("head_branch") == "main"]
        else:
            candidates = [x for x in runs["workflow_runs"] if x["id"] not in dispatch["before_ids"]
                          and x.get("head_sha") == process["commit"] and x.get("head_branch") == "main"]
        dispatch["candidate_ids"] = [x["id"] for x in candidates]
        save()
        evidence = json.loads(get_page(process["pages_base"] + "data/manifest.json", 1024 * 1024)).get("provenance", {})
        proven = [x for x in candidates if str(x["id"]) == str(evidence.get("workflowRunId", ""))
                  and x.get("status") == "completed" and x.get("conclusion") == "success"
                  and str(x.get("run_attempt")) == str(evidence.get("workflowRunAttempt", ""))
                  and (not follow_proc or evidence.get("codeCommit") == x.get("head_sha"))]
        if (len(proven) != 1 or evidence.get("awsRawRelease") != tag
                or evidence.get("awsRawManifestSha256") != state["raw_manifest_sha256"]
                or evidence.get("awsRawProducerCommit") != producer
                or (not follow_proc and evidence.get("codeCommit") != process["commit"])):
            raise Pending("dispatch identity uncertain; candidate IDs recorded, automatic redispatch forbidden")
        dispatch["run_id"] = proven[0]["id"]
        dispatch["reconciled_from_pages_provenance"] = True
        save()
    run = actions.api("GET", "/actions/runs/" + str(dispatch["run_id"]))
    run_head_ok = (re.fullmatch(r"[0-9a-f]{40}", str(run.get("head_sha") or "")) is not None
                   if follow_proc else run.get("head_sha") == process["commit"])
    if (run.get("id") != dispatch["run_id"] or run.get("event") != "workflow_dispatch"
            or not run_head_ok or run.get("head_branch") != "main"
            or str(run.get("path", "")).split("@", 1)[0] != ".github/workflows/" + WORKFLOW):
        raise PipelineError("processing run identity differs from the exact dispatch")
    if run.get("status") != "completed":
        raise Pending("exact processing run is still pending")
    if run.get("conclusion") != "success":
        if readback_only:
            raise Pending("readback cannot retry or replace a failed processing run")
        reconciled_run = None
        if follow_proc:
            try:
                rec_payload = get_page(process["pages_base"] + "data/manifest.json", 1024 * 1024)
                rec_manifest = json.loads(rec_payload)
            except Exception:
                rec_manifest = None
            rec_prov = rec_manifest.get("provenance", {}) if isinstance(rec_manifest, dict) else {}
            rec_run_id_str = str(rec_prov.get("workflowRunId", "") or "").strip() if isinstance(rec_prov, dict) else ""
            rec_attempt_str = str(rec_prov.get("workflowRunAttempt", "") or "").strip() if isinstance(rec_prov, dict) else ""
            if (
                isinstance(rec_prov, dict)
                and rec_prov.get("awsRawRelease") == tag
                and rec_prov.get("awsRawManifestSha256") == state["raw_manifest_sha256"]
                and rec_prov.get("awsRawProducerCommit") == producer
                and re.fullmatch(r"[1-9][0-9]*", rec_run_id_str)
                and int(rec_run_id_str) != dispatch["run_id"]
                and rec_attempt_str
            ):
                rec_run = actions.api("GET", "/actions/runs/" + rec_run_id_str)
                if (
                    isinstance(rec_run, dict)
                    and rec_run.get("id") == int(rec_run_id_str)
                    and rec_run.get("event") == "workflow_dispatch"
                    and rec_run.get("head_branch") == "main"
                    and re.fullmatch(r"[0-9a-f]{40}", str(rec_run.get("head_sha") or "")) is not None
                    and str(rec_run.get("path", "")).split("@", 1)[0] == ".github/workflows/" + WORKFLOW
                    and rec_run.get("status") == "completed"
                    and rec_run.get("conclusion") == "success"
                    and str(rec_run.get("run_attempt")) == rec_attempt_str
                    and rec_prov.get("codeCommit") == rec_run.get("head_sha")
                ):
                    reconciled_run = rec_run
        if reconciled_run is None:
            failed_run_id = dispatch["run_id"]
            retry_count = int(dispatch.get("retry_count", 0))
            max_retries = int(process.get("max_retries", 0))
            if follow_proc and retry_count < max_retries:
                failed_run_ids = list(dispatch.get("failed_run_ids") or []) + [failed_run_id]
                _dispatch_processing_run(
                    state, plan, actions, save, get_page,
                    retry_count=retry_count + 1, failed_run_ids=failed_run_ids,
                )
                raise Pending("re-dispatched processing run after failure")
            if follow_proc and process.get("quarantine_on_failure") is True:
                raise QuarantineBatch(failed_run_id, "exact processing run failed after retries")
            raise PipelineError("exact processing run failed; cursor was not advanced")
        dispatch["superseded_failed_run_id"] = dispatch["run_id"]
        dispatch["run_id"] = reconciled_run["id"]
        dispatch["head_sha"] = reconciled_run["head_sha"]
        dispatch["reconciled_from_pages_provenance"] = True
        dispatch["reconciled_after_failed_run"] = True
        save()
        run = reconciled_run
    payload = get_page(process["pages_base"] + "data/manifest.json", 1024 * 1024)
    manifest = json.loads(payload)
    provenance = manifest.get("provenance", {})
    expected_code_commit = run.get("head_sha") if follow_proc else process["commit"]
    if (provenance.get("awsRawRelease") != tag or provenance.get("awsRawManifestSha256") != state["raw_manifest_sha256"]
            or provenance.get("codeCommit") != expected_code_commit
            or provenance.get("awsRawProducerCommit") != producer
            or str(provenance.get("workflowRunId", "")) != str(dispatch["run_id"])
            or str(provenance.get("workflowRunAttempt", "")) != str(run.get("run_attempt"))
            or type(manifest.get("rowCount")) is not int or manifest["rowCount"] <= 0
            or type(manifest.get("filteredRowCount")) is not int or manifest["filteredRowCount"] <= 0):
        raise Pending("Pages provenance does not yet bind this raw tag/manifest/processing commit")
    if (
        dispatch.get("baseline_tag")
        and not dispatch.get("reconciled_after_failed_run")
        and provenance.get("inputRelease") != dispatch["baseline_tag"]
    ):
        raise Pending("Pages input baseline differs from the durable dispatch")
    processed_tag, processed_sha = verified_archive(actions, manifest, payload)
    feedback = {}
    assets = verify_page_data(manifest, process["pages_base"], get_page, sku_feedback=feedback)
    health = get_page(process["pages_base"] + "index.html", 1024 * 1024)
    if feedback:
        dispatch["sku_links"] = feedback
    dispatch.update(status="accepted", conclusion="success", pages_manifest_sha256=processed_sha,
                    processed_release=processed_tag, row_count=manifest["rowCount"],
                    filtered_row_count=manifest["filteredRowCount"],
                    pages_health_sha256=hashlib.sha256(health).hexdigest(), verified_data_assets=assets,
                    run_attempt=run.get("run_attempt"))
    if not native_followup:
        state["completed_at"] = datetime.now(timezone.utc).isoformat()
        state["complete"] = True
    save()


def advance_public_page_mirrors(state, mirrors, producer, save, get_page=page_get):
    if not mirrors:
        return
    primary = state["dispatch"]
    if primary.get("status") != "accepted":
        raise PipelineError("Pages mirror readback requires the accepted primary release")
    journal = state.setdefault("public_page_mirrors", {})
    for name in mirrors:
        _, platform, sites = PAGE_MIRRORS[name]
        for site in sites:
            if site in journal:
                continue
            payload = get_page(site + "data/manifest.json", 1024 * 1024)
            manifest = json.loads(payload)
            publication = manifest.get("publication", {})
            provenance = manifest.get("provenance", {})
            if (publication.get("platform") != platform
                    or publication.get("sourceVerifiedRelease") != primary["processed_release"]
                    or publication.get("sourceManifestSha256") != primary["pages_manifest_sha256"]
                    or provenance.get("awsRawRelease") != state["tag"]
                    or provenance.get("awsRawProducerCommit") != producer
                    or provenance.get("awsRawManifestSha256") != state["raw_manifest_sha256"]
                    or manifest.get("rowCount") != primary["row_count"]
                    or manifest.get("filteredRowCount") != primary["filtered_row_count"]):
                raise Pending("Pages mirror has not served the exact processed batch: " + name)
            assets = verify_page_data(manifest, site, get_page)
            expected_assets = primary.get("verified_data_assets")
            if expected_assets is not None and assets != expected_assets:
                raise Pending("Pages mirror data assets differ from the accepted primary release: " + name)
            health = get_page(site, 1024 * 1024)
            journal[site] = {"manifest_sha256": hashlib.sha256(payload).hexdigest(),
                             "health_sha256": hashlib.sha256(health).hexdigest(), "assets": assets}
            save()


def private_gitlab_page_reader(base, token):
    if base != GITLAB_PAGES_BASE:
        raise PipelineError("GitLab Pages readback origin is not pinned")
    target = urlsplit(base)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), platforms.NoRedirect())

    @PageReader
    def get(url, consume):
        supplied = urlsplit(url)
        if (supplied.scheme != target.scheme or supplied.netloc != target.netloc
                or not supplied.path.startswith(target.path) or supplied.query or supplied.fragment):
            raise PipelineError("GitLab Pages readback cannot leave the verified origin")
        request = urllib.request.Request(url, headers={"Authorization": "Bearer " + token,
                    "Cache-Control": "no-cache", "User-Agent": "aws-crawl-provenance"})
        try:
            with opener.open(request, timeout=60) as response:
                if response.status != 200:
                    raise Pending("GitLab Pages returned an unsuccessful response")
                return consume(response)
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise ReadbackPermissionDenied("GitLab Pages readback authorization denied") from None
            raise Pending("authenticated GitLab Pages readback unavailable") from None
        except (OSError, http.client.HTTPException):
            raise Pending("authenticated GitLab Pages readback unavailable") from None

    return get


def advance_gitlab_pages(state, config, producer_commit, api, save, get_page):
    primary = state.get("dispatch", {})
    if (primary.get("status") != "accepted"
            or not re.fullmatch(PROCESSED_RELEASE, primary.get("processed_release", ""))
            or not re.fullmatch(r"[0-9a-f]{64}", primary.get("pages_manifest_sha256", ""))):
        raise PipelineError("GitLab Pages requires the immutable verified primary archive")
    base = "/api/v4/projects/" + quote(config["project"], safe="")
    follow = config.get("storage", {}).get("follow_ref") is True
    pages = config["pages"]
    variables = {
        "CARS_PROCESSED_RELEASE": primary["processed_release"],
        "CARS_AWS_RAW_RELEASE": state["tag"],
        "CARS_AWS_PRODUCER_COMMIT": producer_commit,
        "CARS_AWS_RAW_MANIFEST_SHA256": state["raw_manifest_sha256"],
    }
    settings = api.request("GET", base + "/pages")
    if settings.get("url", "").rstrip("/") + "/" != pages["url"]:
        raise PipelineError("GitLab Pages settings differ from the pinned project origin")
    journal = state.setdefault("gitlab_pages", {})
    ref = None
    if follow:
        pinned = journal.get("commit", "")
        if isinstance(pinned, str) and re.fullmatch(r"[0-9a-f]{40}", pinned):
            commit = pinned
        else:
            ref = api.request("GET", base + "/repository/branches/main")
            commit = ref.get("commit", {}).get("id", "")
            if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit):
                raise PipelineError("GitLab native branch commit is invalid")
    else:
        commit = config["storage"]["commit"]
    runs_path = base + "/pipelines?ref=main&sha=" + commit + "&source=api&per_page=100"
    if not journal:
        if ref is None:
            ref = api.request("GET", base + "/repository/branches/main")
        ci = api.request("GET", base + "/repository/files/.gitlab-ci.yml?ref=main")
        ci_ok = (ref["commit"]["id"] == commit and ci.get("commit_id") == commit
                 and ("ci_sha256" not in pages or ci.get("content_sha256") == pages["ci_sha256"]))
        if not ci_ok:
            raise PipelineError("GitLab CI and main must match the approved data-only deployment")
        runs = api.request("GET", runs_path)
        if (not isinstance(runs, list) or any(not isinstance(run, dict)
                or type(run.get("id")) is not int or run["id"] <= 0 for run in runs)):
            raise PipelineError("GitLab pipeline list has an invalid response shape")
        journal.update(status="pending", before_ids=[run["id"] for run in runs], variables=variables)
        if follow:
            journal["commit"] = commit
        save()
        try:
            response = api.request("POST", base + "/pipeline?ref=main",
                                   {"variables": [{"key": key, "value": value} for key, value in variables.items()]})
        except platforms.PlatformError:
            raise Pending("GitLab dispatch response unavailable; reconcile the saved intent") from None
        if not isinstance(response, dict) or type(response.get("id")) is not int or response["id"] <= 0:
            raise Pending("GitLab dispatch response has no pipeline ID; reconcile without redispatch")
        journal["pipeline_id"] = response["id"]
        save()
    if journal.get("variables") != variables:
        raise PipelineError("GitLab dispatch journal differs from the verified archive inputs")
    if "pipeline_id" not in journal:
        runs = api.request("GET", runs_path)
        if (not isinstance(runs, list) or any(not isinstance(run, dict)
                or type(run.get("id")) is not int or run["id"] <= 0 for run in runs)):
            raise PipelineError("GitLab pipeline list has an invalid response shape")
        new_ids = [run["id"] for run in runs if run["id"] not in journal["before_ids"]]
        if len(new_ids) > 5:
            raise Pending("too many new GitLab pipelines to reconcile safely")
        matching = []
        for pipeline_id in new_ids:
            observed = api.request("GET", base + "/pipelines/" + str(pipeline_id) + "/variables")
            if (not isinstance(observed, list) or any(not isinstance(item, dict)
                    or not isinstance(item.get("key"), str)
                    or not isinstance(item.get("value"), str) for item in observed)):
                raise PipelineError("GitLab pipeline variables have an invalid response shape")
            selected = [(item["key"], item["value"]) for item in observed if item.get("key") in variables]
            if len(selected) == len(variables) and dict(selected) == variables:
                matching.append(pipeline_id)
        if len(matching) != 1:
            raise Pending("GitLab pipeline identity remains uncertain; dispatch will not be repeated")
        journal.update(pipeline_id=matching[0], reconciled=True)
        save()
    run = api.request("GET", base + "/pipelines/" + str(journal["pipeline_id"]))
    if (run.get("id") != journal["pipeline_id"] or run.get("ref") != "main"
            or run.get("sha") != commit or run.get("source") != "api"):
        raise PipelineError("GitLab pipeline identity differs from the exact native dispatch")
    if run.get("status") in {"failed", "canceled", "skipped", "manual"}:
        raise PipelineError("GitLab deployment did not succeed")
    if run.get("status") != "success":
        raise Pending("GitLab deployment is still pending")
    manifest = get_page(pages["url"] + "data/manifest.json", 1024 * 1024)
    if hashlib.sha256(manifest).hexdigest() != primary["pages_manifest_sha256"]:
        raise Pending("GitLab Pages manifest differs from the exact verified primary archive")
    assets = verify_page_data(json.loads(manifest), pages["url"], get_page)
    health = get_page(pages["url"] + "index.html", 1024 * 1024)
    journal.update(status="accepted", verified_data_assets=assets,
                   pages_manifest_sha256=primary["pages_manifest_sha256"],
                   pages_health_sha256=hashlib.sha256(health).hexdigest())
    save()


def cnb_acceptance_credential(config):
    if config["acceptance"].get("credential") != "dedicated":
        return platforms.credential("cnb.cool", config["repo"])
    record = private_json(CNB_BUILD_CREDENTIAL)
    token = record.get("token") if isinstance(record, dict) and set(record) == {"token"} else None
    if (not isinstance(token, str) or not 0 < len(token) <= 4096
            or any(not 33 <= ord(char) <= 126 for char in token)):
        raise PipelineError("CNB dedicated build credential is invalid")
    return token


def advance_cnb_acceptance(state, config, producer, api, save):
    primary = state.get("dispatch", {})
    processed = primary.get("processed_release", "")
    if primary.get("status") != "accepted" or not re.fullmatch(PROCESSED_RELEASE, processed):
        raise PipelineError("CNB acceptance requires the immutable verified primary archive")
    repo = config["repo"]
    follow = config.get("storage", {}).get("follow_ref") is True
    base = "/" + repo + "/-/"
    event = "api_trigger"
    title = "aws-accept " + state["tag"] + " " + state["raw_manifest_sha256"]
    journal = state.setdefault("cnb_acceptance", {})
    branch = None
    if follow:
        pinned = journal.get("request", {}).get("sha", "") if journal else ""
        if isinstance(pinned, str) and re.fullmatch(r"[0-9a-f]{40}", pinned):
            commit = pinned
        else:
            branch = api.request("GET", base + "git/branches/main")
            commit = branch.get("commit", {}).get("sha", "")
            if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-f]{40}", commit):
                raise PipelineError("CNB native branch commit is invalid")
    else:
        commit = config["storage"]["commit"]
    request = {"branch": "main", "sha": commit, "event": event, "title": title,
               "sync": "false", "env": {"AWS_RAW_RELEASE": state["tag"], "AWS_RAW_PRODUCER_COMMIT": producer,
                                        "AWS_PROCESSED_RELEASE": processed,
                                        "AWS_RAW_MANIFEST_SHA256": state["raw_manifest_sha256"]}}
    history = base + "build/logs?" + urlencode({"sha": commit, "event": event, "title": title, "page_size": 20})
    if journal and journal.get("request") != request:
        raise PipelineError("CNB acceptance journal differs from the verified archive inputs")
    if journal.get("status") == "accepted":
        return

    def matching_builds():
        response = api.request("GET", history)
        rows = response.get("data") if isinstance(response, dict) else None
        total = response.get("total") if isinstance(response, dict) else None
        if (type(total) is not int or not isinstance(rows, list) or not 0 <= total == len(rows) < 20
                or any(not isinstance(row, dict) for row in rows)):
            raise Pending("CNB build history is incomplete; dispatch identity cannot be reconciled")
        return {row["sn"] for row in rows if row.get("title") == title and row.get("sha") == commit
                and row.get("slug") == repo and row.get("event") == event
                and row.get("sourceRef") in ("main", "refs/heads/main")
                and isinstance(row.get("sn"), str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", row["sn"])}

    if not journal:
        if branch is None:
            branch = api.request("GET", base + "git/branches/main")
        ci = api.request("GET", base + "git/contents/.cnb.yml?ref=" + commit)
        try:
            content = base64.b64decode(ci["content"], validate=True)
        except (KeyError, TypeError, ValueError):
            raise PipelineError("CNB returned invalid pipeline configuration bytes") from None
        ci_sha_ok = ("ci_sha256" not in config["acceptance"]
                     or hashlib.sha256(content).hexdigest() == config["acceptance"]["ci_sha256"])
        if branch["commit"]["sha"] != commit or ci.get("encoding") != "base64" or not ci_sha_ok:
            raise PipelineError("CNB CI and main must match the approved data-only acceptance")
        prior = matching_builds()
        if prior:
            raise Pending("CNB already has matching builds without a dispatch journal")
        journal.update(status="pending", request=request)
        save()
        try:
            response = api.request("POST", base + "build/start", request)
        except (platforms.PlatformError, ValueError):
            raise Pending("CNB dispatch response unavailable; reconcile the saved intent") from None
        sn = response.get("sn") if isinstance(response, dict) and response.get("success") is True else None
        if not isinstance(sn, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", sn):
            raise Pending("CNB dispatch has no confirmed build number; reconcile without redispatch")
        journal["sn"] = sn
        save()

    matches = matching_builds()
    if len(matches) != 1 or ("sn" in journal and journal["sn"] not in matches):
        raise Pending("CNB build identity remains uncertain; dispatch will not be repeated")
    if "sn" not in journal:
        journal.update(sn=next(iter(matches)), reconciled=True)
        save()
    result = api.request("GET", base + "build/status/" + journal["sn"])
    if not isinstance(result, dict):
        raise Pending("CNB did not return a build status")
    if result.get("status") in {"error", "cancel", "failed", "canceled"}:
        raise PipelineError("CNB data acceptance failed")
    if result.get("status") != "success":
        raise Pending("CNB data acceptance is still pending")
    pipelines = result.get("pipelinesStatus")
    runs = list(pipelines.values()) if isinstance(pipelines, dict) else []
    successful = len(runs) == 1 and isinstance(runs[0], dict) and runs[0].get("status") == "success"
    stages = runs[0].get("stages") if successful else None
    if (not isinstance(stages, list) or any(not isinstance(stage, dict) for stage in stages)
            or [(stage.get("name"), stage.get("status")) for stage in stages] != [
                (name, "success") for name in CNB_ACCEPTANCE_STAGES]):
        raise PipelineError("CNB success does not attest both approved data acceptance stages")
    journal.update(status="accepted", stages=list(CNB_ACCEPTANCE_STAGES))
    save()


def refresh_priority_rankings(plan, directory, period, repo):
    ranking = plan["targets"].get("autohome", {}).get("priority") or {}
    if not ranking.get("refresh"):
        return
    receipt = directory / "autohome-ranking-attempt.json"
    if receipt.exists() and private_json(receipt).get("period") == period:
        return
    atomic_json(receipt, {"period": period, "status": "started"})
    network = plan["network"]
    command = [sys.executable, "-m", "scripts.refresh_aws_autohome_ranks",
               "--rankings", ranking["rankings_path"], "--probe-ip", network["probe_ip"],
               "--probe-port", str(network.get("probe_port", 22))]
    try:
        result = subprocess.run(command, cwd=repo, check=False, timeout=100)
        status = "attempted" if result.returncode == 0 else "failed"
    except (OSError, subprocess.SubprocessError):
        status = "failed"
    atomic_json(receipt, {"period": period, "status": status})
    if status == "failed":
        print("Autohome ranking refresh failed; keep any verified saved signals", file=sys.stderr)


def plan_run_targets(plan, period, history, *, gap_stats=None, sku_summary=()):
    observed_on = datetime.strptime(period, "%Y%m%d").date()
    selected = {}
    catalogs = {}
    for source, entry in plan["targets"].items():
        rank_plan = entry.get("priority")
        if rank_plan is None:
            selected[source] = {"sha256": entry["sha256"]}
            continue
        catalog = private_json(rank_plan["catalog_path"], rank_plan["catalog_sha256"])
        if catalog.get("source") != source:
            raise PipelineError("priority catalog source differs from the collector")
        rank_file = rank_plan.get("rankings_path")
        if rank_file and (not rank_plan.get("refresh") or Path(rank_file).exists() or Path(rank_file).is_symlink()):
            rankings = private_json(rank_file)
            if not isinstance(rankings, dict) or not rankings.keys() <= {"heat", "sales"}:
                raise PipelineError("priority rankings may not change the approved targets")
            catalog["rankings"] = rankings
        accepted = history.get(source, {})
        for item in catalog["targets"]:
            series_id = priority.target_identity(source, item["target"])
            seen = accepted.get(series_id)
            if seen:
                item["last_success"] = max(seen, item.get("last_success") or "")
        catalogs[source] = catalog
    orders = {}
    if gap_stats is not None:
        orders, hot, covered = priority.gap_catalogs(catalogs, observed_on, history, coverage=gap_stats)
        gap_stats.update(hot=hot, covered=covered)
    shared_ranks = priority.share_peer_ranks(catalogs, observed_on) if len(catalogs) >= 2 else {}
    for source, catalog in catalogs.items():
        entry = plan["targets"][source]
        max_budget = 30 if plan.get("mode", "debug") == "debug" else 120
        sku_gaps = priority.sku_gap_order(catalog, sku_summary) if gap_stats is not None and sku_summary else {}
        targets, decision = priority.plan(catalog, observed_on, entry.get("row_limit", 30),
                                          max_budget=max_budget, gap_order=orders.get(source),
                                          peer_ranks=shared_ranks.get(source), sku_gaps=sku_gaps)
        if not targets:
            continue
        due = {r["id"]: sku_gaps[r["id"]] for r in decision["selected"] if r["id"] in sku_gaps}
        if due:
            gap_stats.setdefault("sku_gap_targets", {})[source] = due
        # The payload string preserves Yiche's queue order when the journal sorts its keys.
        payload = json.dumps(targets, ensure_ascii=False, indent=2) + "\n"
        encoded = payload.encode()
        if len(encoded) > 65536:
            raise PipelineError("selected priority targets exceed the collector manifest size")
        selected[source] = {"payload": payload, "sha256": hashlib.sha256(encoded).hexdigest(),
                            "rankings_used": decision["rankings_used"],
                            "evidence_sha256": hashlib.sha256(json.dumps(catalog, ensure_ascii=False,
                                                                        sort_keys=True).encode()).hexdigest()}
    return selected


def frozen_target_payload(selection):
    payload = selection["payload"].encode()
    if not 0 < len(payload) <= 65536 or hashlib.sha256(payload).hexdigest() != selection["sha256"]:
        raise PipelineError("frozen target payload does not match its recorded digest")
    return payload


def write_target_snapshot(path, payload):
    fd, temporary = tempfile.mkstemp(prefix=".target-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        Path(temporary).unlink(missing_ok=True)


def accepted_priority_history(state, run_dir, history):
    if not state.get("complete"):
        raise PipelineError("priority history requires a verified publication")
    updated = {source: dict(values) for source, values in history.items()}
    observed_on = datetime.strptime(state["period"], "%Y%m%d").date().isoformat()
    for source, selection in state.get("targets", {}).items():
        if "payload" not in selection:
            continue
        planned = json.loads(frozen_target_payload(selection))
        path = run_dir / source / SOURCES[source][1]
        if raw.inspect_asset(path, source) != state["sources"][source]:
            raise PipelineError("completed source differs from its priority history receipt")
        rows = json.loads(path.read_bytes())
        if source == "yiche":
            exact_groups = {}
            by_series = {}
            for target in planned.values():
                serial_id = str(target.get("serial_id") or "")
                series_name = str(target.get("series") or "").strip()
                brand_name = str(target.get("brand") or "").strip()
                if not serial_id or not series_name:
                    continue
                exact_groups.setdefault((brand_name, series_name), set()).add(serial_id)
                by_series.setdefault(series_name, []).append((brand_name, serial_id))

            observed = set()
            for row in rows:
                r_brand = str(row.get("品牌") or "").strip()
                r_series = str(row.get("车系") or "").strip()
                if not r_series:
                    continue
                exact_ids = exact_groups.get((r_brand, r_series), set())
                if len(exact_ids) == 1:
                    observed.update(exact_ids)
                    continue
                candidates = by_series.get(r_series, [])
                if r_brand:
                    sub_ids = {
                        sid for b_name, sid in candidates
                        if b_name and (r_brand in b_name or b_name in r_brand)
                    }
                    if len(sub_ids) == 1:
                        observed.update(sub_ids)
                        continue
                all_ids = {sid for _, sid in candidates}
                if len(all_ids) == 1:
                    observed.update(all_ids)
        else:
            field = "car_id" if source == "autohome" else "id"
            requested = {target[field] for target in planned}
            observed = requested & {str(row.get("车系ID") or "") for row in rows}
        if observed:
            source_history = updated.setdefault(source, {})
            for key in observed:
                source_history[key] = max(observed_on, source_history.get(key, ""))
    return updated


def _ensure_quarantine_circuit_open(directory, plan):
    """Fail closed before starting a new batch if consecutive quarantines hit limit."""
    schedule_path = directory / "schedule.json"
    record = private_json(schedule_path) if schedule_path.exists() else {}
    if not isinstance(record, dict):
        raise PipelineError("schedule state file is invalid")
    consecutive = int(record.get("consecutive_quarantines", 0))
    max_consecutive = int(plan["processing"].get("max_consecutive_quarantines", 2))
    if consecutive >= max_consecutive:
        raise PipelineError(
            f"consecutive processing failures reached circuit-breaker limit ({max_consecutive}); cursor was not advanced"
        )
    return schedule_path, record, consecutive


def _quarantine_batch_and_schedule(state, directory, history_path, history, schedule, ctx, error, max_consecutive):
    schedule_path, record, consecutive = _ensure_quarantine_circuit_open(directory, {"processing": {"max_consecutive_quarantines": max_consecutive}})
    state["quarantined"] = True
    state["quarantined_at"] = datetime.now(timezone.utc).isoformat()
    state["quarantine_reason"] = error.reason
    state["quarantined_run_id"] = error.run_id
    state["complete"] = True
    atomic_json(directory / "state.json", state)
    atomic_json(directory / (state["tag"] + ".quarantined.json"), state)
    if not schedule.get("daily_gap"):
        finalize_priority_history(state, directory, history_path, history)
    cooldown_mins = schedule.get("backfill_cooldown_minutes", 45)
    next_at = ctx["now_local"] + timedelta(minutes=cooldown_mins)
    record["consecutive_quarantines"] = consecutive + 1
    record["backfill_after_tag"] = state["tag"]
    record["backfill_next_at"] = next_at.isoformat()
    atomic_json(schedule_path, record)
    return {
        "status": "QUARANTINED",
        "tag": state["tag"],
        "failed_run_id": error.run_id,
        "consecutive_quarantines": consecutive + 1,
    }


def _reset_consecutive_quarantines(directory):
    schedule_path = directory / "schedule.json"
    if not schedule_path.exists():
        return
    record = private_json(schedule_path)
    if isinstance(record, dict) and record.get("consecutive_quarantines"):
        record["consecutive_quarantines"] = 0
        atomic_json(schedule_path, record)


def _is_unpublished_gap_batch(state):
    return (
        bool(state.get("tag"))
        and not state.get("complete")
        and str(state.get("cycle", "")).startswith("BF-")
        and not state.get("raw_manifest_sha256")
        and not state.get("mirrors")
        and not state.get("dispatch")
    )


def _abandon_unpublished_gap_batch(state, directory, schedule, ctx, reason):
    if not _is_unpublished_gap_batch(state):
        raise PipelineError("only an unpublished gap collection batch may be abandoned")
    state["quarantined"] = True
    state["abandoned_at"] = datetime.now(timezone.utc).isoformat()
    state["quarantine_reason"] = reason
    state["complete"] = True
    atomic_json(directory / "state.json", state)
    atomic_json(directory / (state["tag"] + ".abandoned.json"), state)
    schedule_path = directory / "schedule.json"
    record = private_json(schedule_path) if schedule_path.exists() else {}
    if not isinstance(record, dict):
        raise PipelineError("schedule state file is invalid")
    cooldown_mins = schedule.get("backfill_cooldown_minutes", 45)
    next_at = ctx["now_local"] + timedelta(minutes=cooldown_mins)
    record["backfill_after_tag"] = state["tag"]
    record["backfill_next_at"] = next_at.isoformat()
    atomic_json(schedule_path, record)
    return {
        "status": "ABANDONED_GAP_COLLECTION",
        "tag": state["tag"],
        "reason": reason,
    }


def finalize_priority_history(state, directory, history_path, history):
    if state.get("priority_history_committed") or not any("payload" in item for item in state.get("targets", {}).values()):
        return history
    updated = accepted_priority_history(state, directory / state["tag"], history)
    if updated != history:
        atomic_json(history_path, updated)
    state["priority_history_committed"] = True
    atomic_json(directory / "state.json", state)
    return updated


def raw_mirror_routes():
    return (
        ("cnb", platforms.mirror_cnb, platforms.CNB, "cnb.cool", "CNB"),
        ("gitlab", platforms.mirror_gitlab, platforms.GITLAB, "gitlab.com", "GitLab"),
        ("gitee", platforms.mirror_gitee, platforms.GITEE, "gitee.com", "Gitee"),
    )


def native_release_credentials(remotes):
    tokens = {}
    for name, _, _, host, label in raw_mirror_routes():
        if name not in remotes:
            continue
        config = remotes[name]
        project = config["repo"] if name == "cnb" else config["project"]
        try:
            tokens[name] = platforms.credential(host, project)
        except (platforms.PlatformError, OSError, subprocess.SubprocessError):
            raise PipelineError(f"{label} raw mirror credential unavailable") from None

    cnb = remotes["cnb"]
    if (cnb.get("acceptance") or {}).get("credential") == "dedicated":
        try:
            tokens["cnb_build"] = cnb_acceptance_credential(cnb)
        except (PipelineError, OSError, ValueError):
            raise PipelineError("CNB build credential unavailable") from None
    return tokens


def require_published_batch(state, plan, tag):
    """A newer reader may finish only a fully published, immutable predecessor."""
    dispatch = state.get("dispatch") or {}
    if (not tag or tag != state.get("tag") or state.get("complete") or state.get("quarantined")
            or dispatch.get("raw_tag") != tag or dispatch.get("status") not in {"pending", "accepted"}
            or type(dispatch.get("run_id")) is not int or dispatch["run_id"] <= 0
            or not re.fullmatch(r"[a-f0-9]{64}", state.get("raw_manifest_sha256", ""))
            or not state.get("targets") or state["targets"].keys() != state.get("sources", {}).keys()
            or not all(state.get("mirrors", {}).get(k, {}).get("verified") is True for k in plan["platforms"])
            or plan["platforms"]["gitlab"].get("pages") or plan["platforms"]["cnb"].get("acceptance")):
        raise PipelineError("readback requires the exact pending run and all verified raw mirrors")


def _previous_gaps(directory, state):
    """A version cutover preserves the last accepted receipt, not its mutable journal."""
    if not state.get("tag") and (directory / "cursor.json").is_file():
        cursor = private_json(directory / "cursor.json")
        tag = cursor.get("tag", "")
        if not isinstance(tag, str) or not re.fullmatch(r"aws-raw-\d{8}T\d{6}Z", tag):
            return ()
        receipt = directory / (tag + ".receipt.json")
        if not receipt.exists():
            return ()
        state = private_json(receipt)
        if (state.get("tag") != tag or not cursor.get("run_id") or
                cursor["run_id"] != state.get("dispatch", {}).get("run_id")
                or not cursor.get("raw_manifest_sha256")
                or cursor["raw_manifest_sha256"] != state.get("raw_manifest_sha256")):
            raise PipelineError("inherited gap receipt does not match the cursor")
    prior = state.get("dispatch", {})
    if not state.get("complete") or state.get("quarantined") or prior.get("status") != "accepted":
        return ()
    info = prior.get("sku_links", {})
    return [*info.get("gaps", ()), *info.get("metric_gaps", ())]


def _metric_receipt(path):
    """Absence is allowed only when the original Dongchedi run had no sidecar."""
    if path.parent.is_symlink():
        raise PipelineError("metric output directory is a symlink")
    try:
        path.lstat()
    except FileNotFoundError:
        return None
    return raw.inspect_asset(path, "metrics")


def execute(plan_path, *, apply=False, repo=ROOT, state_root=STATE_ROOT, finish_published=None, reader_plan=None):
    if (finish_published is None) != (reader_plan is None):
        raise PipelineError("readback requires both an exact tag and a pinned reader plan")
    if finish_published is not None:
        if not apply or Path(plan_path) != PLAN or repo != ROOT:
            raise PipelineError("readback requires the installed production plan")
        reader, reader_pin = validate_plan(reader_plan, ROOT)
        producer = private_json(PLAN)["producer_commit"]
        raw.validate_identity(finish_published, producer)
        repo = Path("/opt") / ("crawl-cars-release-" + producer[:12])
    plan, fingerprint = validate_plan(plan_path, repo)
    if finish_published is not None:
        if (plan["mode"] != "aws-production" or reader["plan_id"] == plan["plan_id"]
                or any(plan.get(k) != reader.get(k) for k in
                       ("mode", "python", "network", "platforms", "processing", "schedule"))):
            raise PipelineError("reader cannot change the installed production contract")
    if not apply:
        return {"status": "DRY_RUN_VALIDATED", "fingerprint": fingerprint, "remote_writes": 0, "collector_calls": 0}
    if Path(plan_path) != PLAN:
        raise PipelineError("application requires the installed private plan reference")
    assert_aws(plan.get("mode", "debug"))
    os.umask(0o077)
    state_root.mkdir(parents=True, exist_ok=True, mode=0o700)
    if state_root.is_symlink() or state_root.stat().st_uid != os.geteuid() or state_root.stat().st_mode & 0o077:
        raise PipelineError("pipeline state root is not private and owned")
    lock_fd = os.open(state_root / ".lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        directory = state_root / plan["plan_id"]
        directory.mkdir(mode=0o700, exist_ok=True)
        if directory.is_symlink() or directory.stat().st_uid != os.geteuid() or directory.stat().st_mode & 0o077:
            raise PipelineError("pipeline state directory is not private and owned")
        path = directory / "state.json"
        state = private_json(path) if path.exists() else {"fingerprint": fingerprint}
        if state.get("fingerprint") != fingerprint:
            raise PipelineError("durable state belongs to a different plan/source; preserve it")
        if finish_published is not None:
            require_published_batch(state, plan, finish_published)
            if validate_plan(reader_plan, ROOT)[1] != reader_pin:
                raise PipelineError("reader drift before published batch verification")
        schedule = plan.get("schedule")
        ctx = _schedule_context(schedule, datetime.now(timezone.utc)) if schedule is not None else None
        today = ctx["period"] if ctx is not None else datetime.now(timezone.utc).strftime("%Y%m%d")
        cycle = ctx["cycle"] if ctx is not None else None
        history_path = directory / "priority-history.json"
        history = private_json(history_path) if history_path.exists() else {}
        if state.get("complete") and not state.get("quarantined"):
            history = finalize_priority_history(state, directory, history_path, history)
        backfill_active = bool(ctx is not None and ctx["backfill_active"])
        daily = bool(schedule and schedule.get("daily_gap"))
        gap_stats = None
        if daily:
            if _is_unpublished_gap_batch(state) and state.get("period") != today:
                _abandon_unpublished_gap_batch(
                    state, directory, schedule, ctx, "stale_prior_day_unpublished_gap_collection"
                )
            if "tag" not in state or state.get("complete"):
                task, count = daily_task(directory, schedule, ctx, state)
                if task == "idle":
                    return {"status": "DAILY_GAP_IDLE", "period": today, "rows": count}
                backfill_active = task == "gap"
                if backfill_active:
                    gap_stats = {"prior_rows": count}
            else:
                backfill_active = str(state.get("cycle", "")).startswith("BF-")
            ctx["backfill_active"] = backfill_active
        already_done = (not backfill_active and state.get("complete") and (state.get("cycle") == cycle if cycle is not None else state.get("period") == today))
        if already_done:
            atomic_json(directory / "cursor.json", {"tag": state["tag"], "run_id": state["dispatch"]["run_id"],
                        "producer_commit": plan["producer_commit"], "raw_manifest_sha256": state["raw_manifest_sha256"]})
            result = {"status": "ALREADY_ACCEPTED", "tag": state["tag"], "run_id": state["dispatch"]["run_id"]}
            if cycle is not None:
                result["cycle"] = cycle
            return result
        tokens = native_release_credentials(plan["platforms"])
        if "tag" not in state or state.get("complete"):
            if schedule is not None:
                if not ctx["in_window"]:
                    return {"status": "OUTSIDE_CRAWL_WINDOW", "cycle": cycle, "local_time": ctx["now_local"].isoformat()}
                if ctx["backfill_active"]:
                    if plan["processing"].get("quarantine_on_failure") is True:
                        _ensure_quarantine_circuit_open(directory, plan)
                    cycle, wait_result = _ensure_backfill_cooldown_and_cycle(directory, schedule, ctx, state)
                    if wait_result is not None:
                        return wait_result
                else:
                    scheduled_start = _ensure_cycle_start(directory, schedule, ctx)
                    if ctx["now_local"] < scheduled_start:
                        return {"status": "WAITING_FOR_CYCLE_START", "cycle": cycle, "scheduled_start": scheduled_start.isoformat()}
            if state.get("complete") and not state.get("quarantined"):
                atomic_json(directory / (state["tag"] + ".receipt.json"), state)
            refresh_priority_rankings(plan, directory, today, repo)
            summary = _previous_gaps(directory, state) if gap_stats is not None else ()
            targets = plan_run_targets(plan, today, history, gap_stats=gap_stats, sku_summary=summary)
            if maintenance_only(gap_stats):
                # Slow down only after both ranked and overall shared-series
                # coverage reach the target from recent accepted observations.
                return {"status": "DAILY_GAP_MAINTENANCE", **gap_stats}
            if not targets:
                return {"status": "NO_DUE_TARGETS", "period": today}
            state = {"fingerprint": fingerprint, "period": today, "targets": targets,
                     "tag": "aws-raw-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"), "sources": {}, "mirrors": {}}
            if gap_stats is not None:
                state["daily_gap"] = gap_stats
            if cycle is not None:
                state["cycle"] = cycle
        raw.validate_identity(state["tag"], plan["producer_commit"])
        save = lambda: atomic_json(path, state)
        save()
        run_dir = directory / state["tag"]
        run_dir.mkdir(mode=0o700, exist_ok=True)
        if run_dir.is_symlink() or run_dir.stat().st_uid != os.geteuid() or run_dir.stat().st_mode & 0o077:
            raise PipelineError("run directory is not private and owned")
        selections = state.get("targets")
        if selections is None:
            # Existing pending journals used only fixed, pinned target manifests.
            selections = {source: {"sha256": entry["sha256"]} for source, entry in plan["targets"].items()}
        if not selections or not selections.keys() <= plan["targets"].keys():
            raise PipelineError("frozen journal contains an unexpected source selection")
        metric_path = run_dir / "dongchedi" / "metric-observations.json"
        for source, selection in selections.items():
            entry = plan["targets"][source]
            if validate_plan(plan_path, repo)[1] != fingerprint:
                raise PipelineError("plan/source drift during collection")
            output = run_dir / source
            result = output / SOURCES[source][1]
            if source not in state["sources"]:
                if schedule is not None and not collection_window_open(
                        schedule, state.get("cycle"), datetime.now(timezone.utc)):
                    return {"status": "OUTSIDE_CRAWL_WINDOW", "cycle": state.get("cycle"), "tag": state["tag"]}
                target = run_dir / (source + "-targets.json")
                if "payload" in selection:
                    target_bytes = frozen_target_payload(selection)
                else:
                    target_bytes = Path(entry["path"]).read_bytes()
                    if hashlib.sha256(target_bytes).hexdigest() != selection["sha256"]:
                        raise PipelineError("approved target changed while freezing the run")
                if target.exists() or target.is_symlink():
                    if target.is_symlink() or digest(target) != selection["sha256"]:
                        raise PipelineError("frozen target snapshot changed")
                else:
                    write_target_snapshot(target, target_bytes)
                environment = dict(os.environ, AWS_CRAWL_UNIT_NAME="crawl-cars-aws-collector")
                try:
                    subprocess.run(collector_command(source, entry, target, output, plan["network"]), cwd=repo,
                                   env=environment, check=True, timeout=entry.get("runtime_seconds", 240) + 90)
                except subprocess.SubprocessError:
                    if daily and _is_unpublished_gap_batch(state):
                        failures = state.setdefault("collector_failures", {})
                        failures[source] = int(failures.get(source, 0)) + 1
                        save()
                        if failures[source] >= 3:
                            result_payload = _abandon_unpublished_gap_batch(
                                state, directory, schedule, ctx, f"collector_failed_repeatedly:{source}"
                            )
                            result_payload.update(source=source, failures=failures[source])
                            return result_payload
                    raise
                info = raw.inspect_asset(result, source)
                if entry.get("row_limit", 30) and info["rows"] > entry.get("row_limit", 30):
                    raise PipelineError("collector output exceeds approved row cap")
                if source == "dongchedi":
                    # Persist both receipts in one update. Only vehicle rows count
                    # against the schedule, priority history and collection limits.
                    state["metrics"] = _metric_receipt(metric_path)
                state["sources"][source] = info
                save()
            if raw.inspect_asset(result, source) != state["sources"][source]:
                raise PipelineError("completed source bytes changed")
        inputs = {source: run_dir / source / SOURCES[source][1] for source in selections}
        receipts = dict(state["sources"])
        metrics = _metric_receipt(metric_path)
        if metrics != state.get("metrics") or (metrics is not None and "dongchedi" not in selections):
            raise PipelineError("metric observations changed after collection")
        if metrics is not None:
            inputs["metrics"] = metric_path
            receipts["metrics"] = metrics
        bundle = run_dir / "bundle"
        if not bundle.exists():
            raw.pack(bundle, state["tag"], plan["producer_commit"], inputs)
        manifest = raw.verify(bundle, state["tag"])
        if (manifest["producer_commit"] != plan["producer_commit"] or set(manifest["assets"]) != set(receipts)
                or any({key: item[key] for key in ("sha256", "size", "rows")} != receipts[source]
                       for source, item in manifest["assets"].items())):
            raise PipelineError("frozen bundle differs from the completed source receipts")
        manifest_sha = digest(bundle / raw.MANIFEST)
        if state.get("raw_manifest_sha256", manifest_sha) != manifest_sha:
            raise PipelineError("frozen raw manifest changed")
        state["raw_manifest_sha256"] = manifest_sha
        save()
        if validate_plan(plan_path, repo)[1] != fingerprint:
            raise PipelineError("plan/source drift before raw publication")
        github_journal = state.setdefault("transactions", {}).setdefault("github", {})
        raw.publish_github(bundle, state["tag"], plan["platforms"]["github"]["repo"],
                           check_only="github" in state["mirrors"], journal=github_journal, save=save)
        state["mirrors"]["github"] = {"verified": True, "producer_commit": plan["producer_commit"]}
        save()
        if validate_plan(plan_path, repo)[1] != fingerprint:
            raise PipelineError("source drift before processing dispatch")
        pending = None
        try:
            actions = Actions(plan["platforms"]["github"]["repo"])
            if finish_published is not None:
                advance_processing(state, plan, actions, save, readback_only=True)
            else:
                advance_processing(state, plan, actions, save)
        except (Pending, QuarantineBatch) as error:
            # Replicate during processing without advancing the cursor early.
            pending = error
        for name, function, origin, _, _ in raw_mirror_routes():
            if name not in plan["platforms"]:
                continue
            config = plan["platforms"][name]
            project = config["repo"] if name == "cnb" else config["project"]
            api = platforms.Api(origin, tokens[name], gitlab=name == "gitlab")
            journal = state.setdefault("transactions", {}).setdefault(name, {})
            state["mirrors"][name] = function(api, project, bundle, state["tag"], plan["producer_commit"],
                                             config["storage"], journal, save, check_only=name in state["mirrors"])
            save()
        if not all(state["mirrors"].get(name, {}).get("verified") is True for name in plan["platforms"]):
            raise PipelineError("not all configured raw mirrors verified")
        if validate_plan(plan_path, repo)[1] != fingerprint:
            raise PipelineError("source drift during raw replication")
        if pending is not None and not isinstance(pending, QuarantineBatch):
            raise pending
        if isinstance(pending, QuarantineBatch):
            error = pending
            if schedule is None or not backfill_active:
                raise PipelineError(f"{error.reason}; cursor was not advanced") from None
            max_consecutive = int(plan["processing"].get("max_consecutive_quarantines", 2))
            return _quarantine_batch_and_schedule(
                state, directory, history_path, history, schedule, ctx, error, max_consecutive
            )
        gitlab = plan["platforms"]["gitlab"]
        if gitlab.get("pages") is not None:
            token = tokens["gitlab"]
            api = platforms.Api(platforms.GITLAB, token, gitlab=True)
            reader = private_gitlab_page_reader(gitlab["pages"]["url"], token)
            advance_gitlab_pages(state, gitlab, plan["producer_commit"], api, save, reader)
        cnb = plan["platforms"]["cnb"]
        if cnb.get("acceptance") is not None:
            api = platforms.Api(platforms.CNB, tokens.get("cnb_build", tokens["cnb"]))
            advance_cnb_acceptance(state, cnb, plan["producer_commit"], api, save)
        advance_public_page_mirrors(state, plan["processing"].get("page_mirrors", []), plan["producer_commit"], save)
        if finish_published is not None:
            if validate_plan(reader_plan, ROOT)[1] != reader_pin:
                raise PipelineError("reader drift during published batch verification")
            state["readback_consumer_commit"] = reader["producer_commit"]
        state["completed_at"] = datetime.now(timezone.utc).isoformat()
        state["complete"] = True
        save()
        finalize_priority_history(state, directory, history_path, history)
        _reset_consecutive_quarantines(directory)
        atomic_json(directory / "cursor.json", {"tag": state["tag"], "run_id": state["dispatch"]["run_id"],
                    "producer_commit": plan["producer_commit"], "raw_manifest_sha256": state["raw_manifest_sha256"]})
        return {"status": "ACCEPTED", "tag": state["tag"], "run_id": state["dispatch"]["run_id"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan", type=Path, default=PLAN)
    parser.add_argument("--apply", action="store_true", help="requires installed AWS-only private plan; default is zero-write dry-run")
    parser.add_argument("--finish-published", help="verify this already dispatched predecessor without recollecting")
    parser.add_argument("--reader-plan", type=Path, help="separately validated plan for the new consumer checkout")
    args = parser.parse_args()
    try:
        print(json.dumps(execute(args.plan, apply=args.apply, finish_published=args.finish_published,
                                 reader_plan=args.reader_plan), ensure_ascii=False, sort_keys=True))
    except Pending as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(75) from None
    except (PipelineError, platforms.PlatformError, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        detail = str(error) if isinstance(error, (PipelineError, platforms.PlatformError)) else type(error).__name__
        print(f"AWS pipeline stopped: {detail}; private state retained", file=sys.stderr)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
