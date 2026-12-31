#!/usr/bin/env python3
"""Overlay static frontend files onto an extracted verified release site."""
from __future__ import annotations

import argparse
import html as html_lib
import json
import re
import shutil
import subprocess
import time
import sys
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from prepare_cnb_pages import FRONTEND_FILTER_CONFIG, manifest_assets, require_current_exclusions, safe_path  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
FRONTEND_PATHS = ("docs/", "config/filter_conditions.json")
META_RE = re.compile(r'(<meta\s+name="frontend-updated"\s+content=")[^"]*("\s*/?>)')


def resolve_frontend_updated_at(repo: Path = ROOT) -> str:
    """Return ISO timestamp of the latest commit touching frontend files."""
    res = subprocess.run(
        ["git", "-C", str(repo), "log", "-1", "--format=%cI", "--", *FRONTEND_PATHS],
        capture_output=True, text=True, check=False,
    )
    value = res.stdout.strip() if res.returncode == 0 else ""
    if value:
        return value
    fallback = subprocess.run(
        ["git", "-C", str(repo), "log", "-1", "--format=%cI"],
        capture_output=True, text=True, check=False,
    )
    return fallback.stdout.strip() if fallback.returncode == 0 else ""


def stamp_frontend_updated(index_path: Path, timestamp: str) -> None:
    """Set <meta name="frontend-updated"> content in index.html without mutating data."""
    if not timestamp or not index_path.is_file():
        return
    safe_ts = html_lib.escape(timestamp, quote=True)
    doc_text = index_path.read_text(encoding="utf-8")
    if META_RE.search(doc_text):
        updated = META_RE.sub(lambda m: f"{m.group(1)}{safe_ts}{m.group(2)}", doc_text, count=1)
    else:
        updated = doc_text.replace("</head>", f'  <meta name="frontend-updated" content="{safe_ts}" />\n</head>', 1)
    index_path.write_text(updated, encoding="utf-8")


def _protected_manifest_paths(manifest_bytes: bytes | None) -> set[str]:
    if not manifest_bytes:
        return set()
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    files = manifest.get("files") if isinstance(manifest, dict) else None
    if not files:
        return set()
    return {safe_path(ref).as_posix() for ref, _ in manifest_assets(files)}


def restore_oem_feed(site: Path, repo: Path, *, now: int) -> bool:
    """Stage the last daily public document feed without refreshing or repacking it."""
    if "inventoryScope" in json.loads((site / "data/manifest.json").read_bytes()):
        return False
    name = "oem-verified.json"
    source = repo / ".oem-state" / "previous.json"
    target = site / name
    if (source.parent.is_symlink() or source.is_symlink() or not source.is_file()
            or source.stat().st_size > 256_000 or target.is_symlink() or target.exists()
            or name in _protected_manifest_paths((site / "data/manifest.json").read_bytes())):
        return False
    data = source.read_bytes()
    try:
        feed = json.loads(data)
    except (ValueError, RecursionError):
        return False
    if (not isinstance(feed, dict) or set(feed) != {"version", "checked", "documents", "pending"}
            or feed["version"] != 1 or type(feed["checked"]) is not int
            or not -300 <= now - feed["checked"] <= 7 * 86400
            or not isinstance(feed["pending"], dict)
            or not isinstance(feed["documents"], list) or len(feed["documents"]) > 5):
        return False
    seen = set()
    for doc in feed["documents"]:
        if (not isinstance(doc, dict) or set(doc) != {"id", "url", "sha256", "rules"}
                or not isinstance(doc["id"], str) or doc["id"] not in {"star", "starS", "benz", "toyota", "tesla"}
                or doc["id"] in seen or not isinstance(doc["url"], str) or not doc["url"].startswith("https://")
                or not isinstance(doc["sha256"], str) or not re.fullmatch("[0-9a-f]{64}", doc["sha256"])
                or not isinstance(doc["rules"], list) or len(doc["rules"]) > 32):
            return False
        seen.add(doc["id"])
    # The browser validates each document against its existing URL and field allowlist.
    # Preserve checked and pending verbatim. A cache hit cannot renew a result.
    with target.open("xb") as stream:
        stream.write(data)
    return True


def overlay_frontend(site: Path, manifest_path: Path | None = None, repo: Path = ROOT, frontend_updated: str = "") -> None:
    """Copy docs/** UI files without mutating data/ or manifest-checksummed assets."""
    docs_dir = repo / "docs"
    site_manifest = site / "data" / "manifest.json"
    before = site_manifest.read_bytes() if site_manifest.is_file() else None
    if manifest_path is not None and manifest_path.read_bytes() != before:
        raise ValueError("site manifest differs from verified release manifest")
    scoped = before and "inventoryScope" in json.loads(before)
    protected = _protected_manifest_paths(before)
    filter_config = repo / "config" / "filter_conditions.json"
    if scoped:
        require_current_exclusions(json.loads(before), json.loads(filter_config.read_bytes()))
    runtime_config = site / FRONTEND_FILTER_CONFIG
    if FRONTEND_FILTER_CONFIG in protected and runtime_config.read_bytes() != filter_config.read_bytes():
        raise ValueError("verified release binds a different frontend filter configuration")
    for source in docs_dir.rglob("*"):
        if source.is_symlink():
            continue
        relative = source.relative_to(docs_dir)
        rel_posix = relative.as_posix()
        if scoped and rel_posix not in {"index.html", "app.js", "styles.css", "config.js", "CNAME"}:
            continue
        if relative.parts[0] == "data" or rel_posix in {"manifest.json", FRONTEND_FILTER_CONFIG} or rel_posix in protected:
            continue
        if source.is_file():
            target = site / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
    if not scoped and "config/filter_conditions.json" not in protected:
        target_config = site / "config" / "filter_conditions.json"
        target_config.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(filter_config, target_config)
    if FRONTEND_FILTER_CONFIG not in protected:
        if scoped:
            current = json.loads(filter_config.read_bytes())
            current["reviewedEvidence"] = json.loads((site / "filter_conditions.json").read_bytes())["reviewedEvidence"]
            for field in ("verifiedCatalogSkuPairs", "verifiedEvSkuPairs"):
                current.pop(field, None)
            runtime_config.write_text(json.dumps(current, ensure_ascii=False), encoding="utf-8")
        else:
            shutil.copyfile(filter_config, runtime_config)
    # Keep the optional daily manufacturer's feed independent of the pinned seed.
    tables = repo / ".oem-state/trims.json"
    live = site / "oem-trims-live.json"
    if (not scoped and "oem-trims-live.json" not in protected and not live.is_symlink()
            and not tables.is_symlink() and tables.is_file() and tables.stat().st_size <= 2_000_000):
        raw = tables.read_bytes()
        obj = json.loads(raw)
        if obj.get("version") == 1 and isinstance(obj.get("documents"), list):
            live.write_bytes(raw)
    if "index.html" not in protected:
        timestamp = frontend_updated.strip() or resolve_frontend_updated_at(repo)
        stamp_frontend_updated(site / "index.html", timestamp)
    if before is not None and site_manifest.read_bytes() != before:
        raise RuntimeError("frontend overlay mutated verified data/manifest.json")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--site", required=True, type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--frontend-updated", default="")
    parser.add_argument("--restore-oem", action="store_true")
    args = parser.parse_args()
    overlay_frontend(args.site, manifest_path=args.manifest, frontend_updated=args.frontend_updated)
    if args.restore_oem:
        print("Restored daily manufacturer feed:", restore_oem_feed(args.site, ROOT, now=int(time.time())))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
