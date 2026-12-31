"""Seal the full reconciliation input separately from the strictly scoped website."""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

if __package__:
    from .prepare_cnb_pages import asset_digest, checked_assets, check_website_archive, prepare
    from .prepare_cloudflare_payload import write_chunks
    from .publish_github_release import bundle_site
else:
    from prepare_cnb_pages import asset_digest, checked_assets, check_website_archive, prepare
    from prepare_cloudflare_payload import write_chunks
    from publish_github_release import bundle_site

BASELINE = "processing-baseline.zip"
STATIC = ("index.html", "styles.css", "app.js", "config.js", "CNAME", ".nojekyll")
REPORTS = ("sku-link-gaps.json", "metric-coverage.json", "field-coverage.json")


def binding(path):
    digest, size = asset_digest(path)
    return {"sha256": digest, "size": size}


def restore_baseline(archive, manifest, target, minimum):
    """Only used for reprocessing. The website never needs the private archive."""
    archive = Path(archive)
    if archive.name != BASELINE or archive.is_symlink() or binding(archive) != manifest["processingBaseline"]:
        raise ValueError("processing baseline differs from the sealed release")
    with tempfile.TemporaryDirectory() as work:
        source = Path(work) / "manifest.json"
        with zipfile.ZipFile(archive) as bundle:
            source.write_bytes(bundle.read("data/manifest.json"))
        original = json.loads(source.read_bytes())
        if (original["provenance"] != manifest["provenance"] or "inventoryScope" in original
                or original["rowCount"] != manifest["inventoryScope"]["inputRows"]):
            raise ValueError("wrong processing baseline lineage")
        prepare(archive, source, target, minimum_baseline_rows=minimum)


def seal(site, projected, archive):
    if __package__:
        from .merge_data import collect_fields, write_csv
    else:
        from merge_data import collect_fields, write_csv

    original = json.loads((site / "data/manifest.json").read_bytes())
    checked_assets(site, original)
    projection = json.loads((projected / "scope.json").read_bytes())
    scope = projection["inventoryScope"]
    if (scope["version"] != 1 or scope["inputRows"] != original["rowCount"]
            or not 0 < projection["filteredRowCount"] <= projection["rowCount"] <= scope["reviewed"] <= scope["inputRows"]):
        raise ValueError("invalid inventory counts")
    original_site = site.parent / "processing-source"
    if original_site.exists() or archive.exists() or site.parent != projected.parent or archive.parent != site.parent:
        raise ValueError("expected separate fresh publisher paths")
    # Only files created here can be uploaded. The working archive, old
    # aliases, per-source data, historic reports and unselected OEM trims stay out.
    with tempfile.TemporaryDirectory(dir=site.parent) as work:
        public = Path(work) / "site"
        data = public / "data"
        data.mkdir(parents=True)
        for name in STATIC:
            if (site / name).is_file():
                shutil.copyfile(site / name, public / name)
        # Only display labels and references whose participants all survived
        # admission are needed in a precomputed catalogue.
        config = json.loads((site / "filter_conditions.json").read_bytes())
        names = {r["车型名称"] for r in json.loads((projected / "data/latest.json").read_bytes())}
        rules = config.get("reviewedEvidence", {})
        config["reviewedEvidence"] = {
            "seriesLabels": rules.get("seriesLabels", []),
            "batteryVariantReferences": [
                item for item in rules.get("batteryVariantReferences", [])
                if item["name"] in names and all(set(v["names"]) <= names for v in item["variants"])
            ],
        }
        for field in ("verifiedCatalogSkuPairs", "verifiedEvSkuPairs"):
            config.pop(field, None)
        for filename in ("filter_conditions.json", "frontend-filter-conditions.json"):
            (public / filename).write_text(json.dumps(config, ensure_ascii=False), encoding="utf-8")
        books = projection["files"]["inventoryEvidence"]
        if not books:
            raise ValueError("missing SKU evidence")
        for item in books:
            if not re.fullmatch(r"data/inventory-\d+-[0-9a-f]{16}\.json", item["path"]):
                raise ValueError("invalid published evidence path")
            shutil.copyfile(projected / item["path"], public / item["path"])
        for name in REPORTS:
            shutil.copyfile(projected / "data" / name, data / name)
        # Mirror health tracks the actual per-SKU manufacturer evidence, not a
        # mutable full table containing grades outside the approved inventory.
        (public / "oem-trims-live.json").write_text(json.dumps({
            "version": 1, "inventoryEvidence": [entry["sha256"] for entry in books]
        }), encoding="utf-8")
        files = {"inventoryEvidence": books}
        for kind, prefix, count in (("latest", "merged", "rowCount"), ("filtered", "filtered_cars", "filteredRowCount")):
            name = f"data/{kind}.json"
            rows = json.loads((projected / name).read_bytes())
            if not isinstance(rows, list) or len(rows) != projection[count]:
                raise ValueError(f"invalid projected {kind} row count")
            shutil.copyfile(projected / name, public / name)
            files[kind+"Json"] = name
            files[kind+"Csv"] = f"data/{prefix}_{original['date']}.csv"
            write_csv(public / files[kind+"Csv"], rows, collect_fields(rows))
            if kind == "latest":
                files["latestJsonChunks"] = write_chunks(rows, public, kind, 12*1024*1024)
            del rows
        files["additionalDataAssets"] = [
            {"path": p.relative_to(public).as_posix(), **binding(p)}
            for p in sorted(public.rglob("*")) if p.suffix in (".json", ".csv") and p.name != "frontend-filter-conditions.json"
        ]
        bundle_site(site, archive)
        result = {**original, **projection, "processingBaseline": binding(archive), "files": files}
        checked_assets(public, result)
        check_website_archive(public, result)
        (data / "manifest.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        subprocess.run(["node", "--max-old-space-size=6000", "scripts/verify_pages_rendered_data.js",
                        str(data/"latest.json"), "1", "--check-inventory"], check=True)
        # No site is uploaded if either verification or either rename fails.
        site.rename(original_site)
        public.rename(site)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, required=True)
    parser.add_argument("--projected", type=Path, required=True)
    args = parser.parse_args()
    seal(args.site.resolve(), args.projected.resolve(), (args.site.parent / BASELINE).resolve())
