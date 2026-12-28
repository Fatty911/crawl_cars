"""Build a bounded desktop comparison supplement from a verified Pages gap list.

Run python -m scripts.collect_dongchedi_grids --site DIR --output NEW_FILE
with Playwright and Edge installed. Only a new isolated browser context is used.
The output is a review candidate, never written into the live publication.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import re
import time

from . import dongchedi_grid as grid
from . import metric_evidence as me


def targets(site, existing):
    """Take links from the release under inspection, not from arbitrary input URLs."""
    manifest = json.loads((site / "data/manifest.json").read_bytes())
    name = "data/metric-coverage.json"
    [entry] = [e for e in manifest["files"]["additionalDataAssets"] if e["path"] == name]
    path = site / name
    if path.is_symlink() or path.stat().st_size != entry["size"] or entry["size"] > 8 * 1024 * 1024:
        raise ValueError("invalid gap inventory")
    raw = path.read_bytes()
    if sha256(raw).hexdigest() != entry["sha256"]:
        raise ValueError("unverified gap list")
    report = json.loads(raw)
    if report.get("schema") != 1 or not isinstance(report.get("gaps"), list):
        raise ValueError("invalid gap inventory")
    covered = {r["id"] for page in existing for r in grid.project(page)}
    groups = defaultdict(dict)
    owners = Counter(row["links"].get("dongchedi") for row in report["gaps"])
    for row in report["gaps"]:
        native = row["links"].get("dongchedi")
        if (not isinstance(native, str) or not re.fullmatch(me.NATIVE, native)
                or owners[native] != 1 or native in covered or me.RADIUS not in row["missing"]):
            continue
        key = me.edition(row["series"], row["year"], row["trim"], row["price"])
        if key:
            groups[key[:2]][native] = key
    batches = []
    for group in sorted(groups.values(), key=lambda g: (-len(g), min(map(int, g)))):
        ids = sorted(group, key=int)
        for offset in range(0, len(ids), 10):
            batches.append({i: group[i] for i in ids[offset:offset + 10]})
    return batches


# Only the car headings, official MSRP and labelled radius cells are read.
# No document HTML, account metadata, cookies or local storage are exported.
READ_TABLE = """() => {
  const headers = [], rows = [];
  for (const row of document.querySelectorAll('div[class*="table_row__"]')) {
    if (!row.getClientRects().length) continue;
    const cells = Array.from(row.children);
    if (row.querySelector('h1 a[href]')) {
      if (headers.length) throw Error('duplicate heading');
      for (const cell of cells.slice(1)) {
        const links = cell.querySelectorAll('h1 a[href]');
        if (links.length !== 1) throw Error('ambiguous heading');
        headers.push([links[0].getAttribute('href'), links[0].innerText.trim()]);
      }
    } else if (cells.length && ['官方指导价','最小转弯半径'].includes(cells[0].innerText.trim())) {
      rows.push(cells.map(c => c.innerText.trim()));
    }
  }
  return {headers,rows};
}"""


def collect_page(page, batch):
    url = me.PAGE + "-".join(batch)
    response = page.goto(url, wait_until="domcontentloaded", timeout=25000)
    if response is None or response.status != 200 or page.url != url:
        raise ValueError("unavailable or redirected comparison, stop")
    page.locator('div[class*="table_row__"] h1 a[href]').first.wait_for(state="visible", timeout=8000)
    page.get_by_text(grid.RADIUS, exact=True).first.wait_for(state="visible", timeout=8000)
    capture = page.evaluate(READ_TABLE)
    if page.url != url:
        raise ValueError("comparison changed during measurement")
    capture.update(url=url, observedOn=datetime.now(timezone.utc).date().isoformat())
    records = grid.project(capture)
    for record in records:
        edition = me.edition(record["series"], record["year"], record["name"], record["price"])
        if batch.get(record["id"]) != edition:
            raise ValueError("different trim or price in comparison")
    return capture if records else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--max-pages", type=int, default=1, choices=(1, 2, 3))
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()
    if args.offset < 0 or args.output.exists() or args.output.is_symlink():
        parser.error("expected a nonnegative offset and a new output path")
    existing = json.loads(Path("config/dongchedi-comparisons.json").read_bytes())
    batches = targets(args.site, existing)[args.offset:args.offset + args.max_pages]
    if not batches:
        raise SystemExit("No eligible radius gaps in this range")
    from playwright.sync_api import sync_playwright, Error
    observations = []
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel="msedge", headless=True, chromium_sandbox=True)
        try:
            context = browser.new_context(locale="zh-CN", timezone_id="Asia/Shanghai")
            page = context.new_page()
            for n, batch in enumerate(batches):
                if n:
                    time.sleep(3)
                capture = collect_page(page, batch)
                if capture:
                    observations.append(capture)
        except (ValueError, Error) as exc:
            raise SystemExit(f"Comparison unavailable or ambiguous ({type(exc).__name__}), no update") from None
        finally:
            browser.close()
    if not observations:
        raise SystemExit("No labelled radius readings, no update")
    with args.output.open("x", encoding="utf8", newline="\n") as output:
        json.dump(existing + observations, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print("Desktop tables added:", len(observations))


if __name__ == "__main__":
    main()
