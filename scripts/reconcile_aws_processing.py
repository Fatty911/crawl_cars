"""Recover missed AWS dispatches from immutable GitHub raw releases, on main only."""
import json
import os
import re
from datetime import datetime, timezone

from scripts.aws_crawl_pipeline import Actions, WORKFLOW, page_get, verified_archive
from scripts.cars_data_core import pending_batches
from scripts.aws_raw_bundle import MANIFEST, SOURCES, has_source_files, validate_identity

LIVE = "https://cars.jiucai.eu.org/data/manifest.json"
RAW = re.compile(r"aws-raw-[0-9]{8}T[0-9]{6}Z")


def backlog(actions, current):
    # Never silently truncate an outage backlog or use release creation order
    # as collection order. The current immutable raw tag anchors the scan.
    batches = {}
    for page in range(1, 11):
        releases = actions.api("GET", f"/releases?per_page=100&page={page}")
        for item in releases:
            tag = item["tag_name"]
            if not item["draft"] and RAW.fullmatch(tag) and tag >= current:
                batches[tag] = item
        if current in batches:
            return [batches[tag] for tag in pending_batches(batches, current)]
        if len(releases) < 100:
            break
    raise RuntimeError("cannot locate the published raw baseline; refusing to skip batches")


def recover(actions, read=page_get):
    payload = read(LIVE, 1024 * 1024)
    manifest = json.loads(payload)
    baseline, _ = verified_archive(actions, manifest, payload)
    current = manifest["provenance"]["awsRawRelease"]
    if not RAW.fullmatch(current):
        raise ValueError("invalid live raw tag")
    todo = backlog(actions, current)
    if not todo:
        return "Already processed " + current
    item = todo[0]
    tag = item["tag_name"]
    producer = item["target_commitish"]
    validate_identity(tag, producer)
    assets = item["assets"]
    names = {a["name"] for a in assets}
    if (item["immutable"] is not True or item["prerelease"] is not True
            or len(names) != len(assets) or MANIFEST not in names or not has_source_files(names)
            or not names <= {MANIFEST, *(entry[0] for entry in SOURCES.values())}
            or any(a["state"] != "uploaded" or a["size"] <= 0 for a in assets)):
        raise ValueError("incomplete raw release " + tag)
    # Let the normal, journalled AWS path take precedence.
    if (datetime.now(timezone.utc) - datetime.fromisoformat(item["published_at"])).total_seconds() < 180:
        return "Waiting for AWS dispatch " + tag
    ref = actions.api("GET", "/git/ref/tags/" + tag)["object"]
    if ref["type"] != "commit" or ref["sha"] != producer:
        raise ValueError("raw producer mismatch")
    runs = actions.api("GET", f"/actions/workflows/{WORKFLOW}/runs?branch=main&event=workflow_dispatch&per_page=100")
    for run in runs["workflow_runs"]:
        if run["status"] != "completed":
            return "Processing busy"
        if run["display_title"] == "Process " + tag:
            if run["conclusion"] != "success":
                raise RuntimeError(f"inspect failed processing run {run['id']} for {tag}")
            return "Waiting for published manifest " + tag
    if read(LIVE, 1024 * 1024) != payload:
        return "Baseline advanced; recheck next cycle"
    # The existing workflow independently verifies all raw digests and tag,
    # then enforces the preservation and deployment gates.
    actions.api("POST", f"/actions/workflows/{WORKFLOW}/dispatches",
                {"ref": "main", "inputs": {"aws_raw_release": tag, "release_tag": baseline}})
    return "Dispatched " + tag


if __name__ == "__main__":
    print(recover(Actions(os.environ["GITHUB_REPOSITORY"])))
