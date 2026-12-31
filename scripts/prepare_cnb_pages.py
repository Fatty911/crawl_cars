"""Deploy the verified CNB archive without rebuilding or rewriting its payload."""
import argparse
import hashlib
import json
import re
from pathlib import Path, PurePosixPath
import shutil
import stat
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

try:
    from cars_data_core import file_digest as asset_digest, stream_digest
except ModuleNotFoundError:
    from scripts.cars_data_core import file_digest as asset_digest, stream_digest


FRONTEND_FILTER_CONFIG = "frontend-filter-conditions.json"
FRONTEND_REQUIRED_ASSETS = ("index.html", "app.js", "styles.css", "filter_conditions.json")
FRONTEND_OPTIONAL_ASSETS = ("yiche-sku-series.json", "yiche-sku-series-additions.json", "dealer-references.json", "equipment-snapshot.json", "oem-trims.json", "oem-radius.json", "oem-brands.json", "assist-options.json", "oem-verified.json", "energy-labels.json", "trim-observations.json", "catalogue-observations.json", "condition-observations.json", "condition-profiles.json")


def safe_path(value):
    if not isinstance(value, str) or not value or "\\" in value:
        raise ValueError(f"invalid relative path: {value!r}")
    parsed = urllib.parse.urlsplit(value)
    decoded = urllib.parse.unquote(parsed.path)
    path = PurePosixPath(decoded)
    if parsed.scheme or parsed.netloc or path.is_absolute() or ":" in decoded:
        raise ValueError(f"non-local path: {value!r}")
    if "\\" in decoded or ".." in path.parts or not path.parts:
        raise ValueError(f"path traversal: {value!r}")
    return path


def file_references(value):
    """收集 manifest.files 里的文件引用。

    10-21：`latestJsonChunks` 这类分片清单（[{"path","sha256","rowCount","size"}]）也在这里。
    带 path 的条目只按 path 计；纯标量（rowCount/size 等元数据）不再当错误——旧版对 int 直接
    抛 ValueError，带分片的 manifest 根本进不了部署链，而分片正是绕开 114MB 单文件的那版契约。
    """
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        path = value.get("path")
        if isinstance(path, str):
            yield path
        else:
            for child in value.values():
                yield from file_references(child)
    elif isinstance(value, list):
        for child in value:
            yield from file_references(child)


def reference_checksums(value, found=None):
    """(路径 -> sha256)：分片/清单条目自带 sha256 时收进来，除存在性外再做一次内容校验。"""
    found = {} if found is None else found
    if isinstance(value, dict):
        path, sha = value.get("path"), value.get("sha256")
        if isinstance(path, str) and isinstance(sha, str):
            found[path] = sha
        else:
            for child in value.values():
                reference_checksums(child, found)
    elif isinstance(value, list):
        for child in value:
            reference_checksums(child, found)
    return found


def manifest_assets(files):
    """Support both path-keyed inventories and named paths/chunk descriptors."""
    if isinstance(files, dict) and files and all(
        isinstance(item, dict) and "sha256" in item and "path" not in item
        for item in files.values()
    ):
        yield from files.items()
    elif isinstance(files, str):
        yield files, {}
    elif isinstance(files, dict):
        if "path" in files:
            yield files["path"], files
        else:
            for item in files.values():
                yield from manifest_assets(item)
    elif isinstance(files, list):
        for item in files:
            yield from manifest_assets(item)
    else:
        raise ValueError("invalid manifest file descriptor")


def checked_assets(site, manifest):
    assets = {}
    for reference, metadata in manifest_assets(manifest.get("files", {})):
        target = Path(site).joinpath(*safe_path(reference).parts)
        if not target.is_file():
            raise ValueError(f"manifest references missing file: {reference}")
        assets[reference] = asset_digest(target, metadata=metadata, reference=reference)
    if not assets:
        raise ValueError("manifest has no data files")
    return assets


def checked_publication_manifest(raw):
    manifest = json.loads(raw)
    if not isinstance(manifest, dict):
        raise ValueError("manifest must be a JSON object")
    if "publication_authorized" in manifest and manifest["publication_authorized"] is not True:
        raise ValueError("release manifest does not authorize publication")
    return manifest


def prepare(archive, expected_manifest, site, *, minimum_baseline_rows=None):
    if minimum_baseline_rows is not None and (type(minimum_baseline_rows) is not int or minimum_baseline_rows < 1):
        raise ValueError("minimum baseline rows must be a positive integer")
    site = Path(site)
    if site.exists():
        raise ValueError(f"destination must not exist: {site}")
    expected = Path(expected_manifest).read_bytes()
    manifest = checked_publication_manifest(expected)
    if minimum_baseline_rows is not None and "inventoryScope" in manifest:
        # Validate the public archive as usual, then restore the separately
        # bound full input for reconciliation only. Never deploy that input.
        import tempfile
        if __package__:
            from .seal_pages_inventory import BASELINE, restore_baseline
        else:
            from seal_pages_inventory import BASELINE, restore_baseline
        with tempfile.TemporaryDirectory() as scratch:
            prepare(archive, expected_manifest, Path(scratch) / "public")
        restore_baseline(Path(archive).parent / BASELINE, manifest, site, minimum_baseline_rows)
        return
    with zipfile.ZipFile(archive) as bundle:
        members = bundle.infolist()
        seen = set()
        for entry in members:
            path = safe_path(entry.filename)
            mode = entry.external_attr >> 16
            kind = stat.S_IFMT(mode)
            if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError(f"non-regular ZIP member: {entry.filename}")
            if path in seen:
                raise ValueError(f"duplicate ZIP member: {entry.filename}")
            seen.add(path)
        site.mkdir(parents=True)
        for entry in members:
            target = site.joinpath(*safe_path(entry.filename).parts)
            if entry.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(entry) as source, target.open("xb") as destination:
                    shutil.copyfileobj(source, destination)
    staged = site / "data" / "manifest.json"
    if staged.read_bytes() != expected:
        raise ValueError("archive manifest differs from Release manifest asset")
    if not (site / "index.html").is_file():
        raise ValueError("site index.html is missing")
    assets = checked_assets(site, manifest)
    if "inventoryScope" in manifest:
        check_website_archive(site, manifest)
    if minimum_baseline_rows is not None:
        baseline = "data/latest.json"
        if baseline not in assets:
            raise ValueError("verified manifest does not bind the baseline payload")
        with (site / baseline).open(encoding="utf-8") as stream:
            rows = json.load(stream)
        if not isinstance(rows, list):
            raise ValueError("verified baseline must be an array")
        if len(rows) < minimum_baseline_rows:
            raise ValueError(f"verified baseline incomplete: {len(rows)} rows < {minimum_baseline_rows}")
    print(f"verified CNB site: {len(members)} archive members, {len(assets)} references")


def verify(site, page_url, attempts=30, interval=10, verify_data=False, *, verify_frontend=False):
    site = Path(site)
    expected = (site / "data" / "manifest.json").read_bytes()
    manifest = checked_publication_manifest(expected)
    assets = checked_assets(site, manifest) if verify_data else {}
    if verify_frontend:
        for name in FRONTEND_REQUIRED_ASSETS:
            path = site / name
            if not path.is_file():
                raise ValueError(f"staged frontend file missing: {name}")
            if name not in assets:
                assets[name] = asset_digest(path)
        for name in FRONTEND_OPTIONAL_ASSETS:
            path = site / name
            if name not in assets and path.is_file():
                assets[name] = asset_digest(path)
    runtime_config = site / FRONTEND_FILTER_CONFIG
    if runtime_config.is_file():
        assets[FRONTEND_FILTER_CONFIG] = asset_digest(runtime_config)
    url = urllib.parse.urljoin(page_url.rstrip("/") + "/", "data/manifest.json")
    for attempt in range(1, attempts + 1):
        separator = "&" if "?" in url else "?"
        request = urllib.request.Request(
            url + separator + urllib.parse.urlencode({"cnb_verify": time.time_ns()}),
            headers={"User-Agent": "Mozilla/5.0 CNB-Pages-Verification",
                     "Cache-Control": "no-cache", "Pragma": "no-cache"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                actual = response.read()
            if actual == expected:
                for reference, (digest, size) in assets.items():
                    asset_url = urllib.parse.urljoin(page_url.rstrip("/") + "/", reference)
                    asset_request = urllib.request.Request(
                        asset_url + "?" + urllib.parse.urlencode({"cnb_verify": time.time_ns()}),
                        headers={"User-Agent": "Mozilla/5.0 CNB-Pages-Verification", "Cache-Control": "no-cache"},
                    )
                    with urllib.request.urlopen(asset_request, timeout=30) as response:
                        actual_hash, actual_size = stream_digest(response, max_bytes=size)
                    if actual_size != size or actual_hash != digest:
                        raise ValueError(f"deployed asset mismatch: {reference}")
                    print(f"verified deployed asset: {reference} sha256={digest} bytes={size}")
                if assets:
                    print(f"all {len(assets)} deployed assets match local SHA-256 and size")
                print("deployed manifest matches verified CNB payload byte-for-byte")
                return
            print(f"manifest mismatch on attempt {attempt}/{attempts}")
        except Exception as exc:
            if isinstance(exc, urllib.error.HTTPError) and exc.code in (401, 403):
                raise
            print(f"manifest readback attempt {attempt}/{attempts}: {exc}")
        if attempt < attempts:
            time.sleep(interval)
    raise ValueError("deployed manifest or assets did not match verified CNB payload")


def check_website_archive(site, manifest):
    """An upload copies the directory, not just manifest references."""
    require_website_scope(manifest)
    files = manifest["files"]
    fixed = {"index.html", "app.js", "config.js", "styles.css", ".nojekyll", "CNAME",
             "filter_conditions.json", FRONTEND_FILTER_CONFIG, "oem-trims-live.json",
             "data/manifest.json", "data/latest.json", "data/filtered.json",
             "data/field-coverage.json", "data/metric-coverage.json", "data/sku-link-gaps.json",
             f"data/merged_{manifest['date']}.csv", f"data/filtered_cars_{manifest['date']}.csv"}
    for group, pattern in (("inventoryEvidence", r"data/inventory-\d+-[0-9a-f]{16}\.json"),
                           ("latestJsonChunks", r"data/latest_chunks/latest-\d+-[0-9a-f]{16}\.json")):
        for item in files[group]:
            if not re.fullmatch(pattern, item["path"]):
                raise ValueError("invalid website chunk name")
            fixed.add(item["path"])
    if any(path.is_symlink() or (path.is_file() and path.relative_to(site).as_posix() not in fixed)
           for path in site.rglob("*")):
        raise ValueError("unexpected file in public inventory archive")


def require_current_exclusions(manifest, config):
    """Only processing may read an older inventory or an older list revision."""
    lists = [config.get(key) for key in ("defaultHiddenBrandPatterns", "defaultHiddenSeriesPatterns")]
    if any(not isinstance(items, list) or not items or
           any(not isinstance(item, str) or not item.strip() for item in items) for items in lists):
        raise ValueError("missing or invalid brand/series exclusions")
    expected = hashlib.sha256(json.dumps(lists, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    if manifest["inventoryScope"].get("exclusionsSha256") != expected:
        raise ValueError("reprocess before publishing: missing or changed brand/series exclusions")


def require_website_scope(manifest):
    # Old archives are valid reconciliation inputs, never website inputs.
    scope = manifest.get("inventoryScope")
    if (not isinstance(scope, dict) or scope.get("version") != 1
            or not manifest.get("files", {}).get("inventoryEvidence")
            or not manifest.get("processingBaseline")):
        raise ValueError("unscoped archive: reprocess before publishing this release")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", required=True)
    parser.add_argument("--archive")
    parser.add_argument("--manifest")
    parser.add_argument("--verify-url")
    parser.add_argument("--verify-data", action="store_true")
    parser.add_argument("--verify-frontend", action="store_true")
    parser.add_argument("--minimum-baseline-rows", type=int, help="minimum parsed wide-table rows for an extracted baseline")
    args = parser.parse_args()
    if args.verify_url:
        if args.minimum_baseline_rows is not None:
            parser.error("--minimum-baseline-rows applies only to archive preparation")
        verify(args.site, args.verify_url, verify_data=args.verify_data, verify_frontend=args.verify_frontend)
    elif args.archive and args.manifest:
        if args.minimum_baseline_rows is None:
            manifest = checked_publication_manifest(Path(args.manifest).read_bytes())
            require_website_scope(manifest)
            config = Path(__file__).resolve().parents[1] / "config/filter_conditions.json"
            require_current_exclusions(manifest, json.loads(config.read_bytes()))
        prepare(args.archive, args.manifest, args.site, minimum_baseline_rows=args.minimum_baseline_rows)
    else:
        parser.error("provide --archive and --manifest, or --verify-url")


if __name__ == "__main__":
    main()
