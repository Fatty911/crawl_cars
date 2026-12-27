"""Rebuild the reviewed China metric seed from a verified full Pages snapshot.

Run python -m scripts.collect_metric_gaps with --fetch on an approved collection
machine. Offline replay requires no credentials, network, or changes to raw rows.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
import gzip
import json
from pathlib import Path
import re
import time

import requests

from . import metric_evidence as me
from . import pcauto_specs as pc


def plan(rows):
    needs = me.gap_index(rows)
    years, native = defaultdict(set), defaultdict(set)
    for series, year, _, _ in needs:
        years[series].add(year)
    for row in rows:
        cid = str(row.get("懂车帝车型ID", ""))
        if (not re.fullmatch(me.NATIVE, cid) or str(row.get("车款ID_懂车帝", cid)) != cid
                or "(车系级)" in str(row.get("数据来源", ""))):
            continue
        key = me.edition(row.get("车系"), row.get("年款"), row.get("车型名称"), row.get("官方指导价"))
        if key:
            native[cid].add(key)
    owners = {k: next(iter(v)) for k, v in native.items() if len(v) == 1 and next(iter(v)) in needs}
    return needs, years, owners


class Cache:
    def __init__(self, root, online):
        self.root, self.online = root, online
        self.last = 0.0
        self.counts = Counter()
        self.stopped = set()

    def read(self, path, url):
        file = self.root / path
        if file.is_file():
            with gzip.open(file, "rb") as stream:
                data = stream.read(16 * 1024 * 1024 + 1)
            if len(data) > 16 * 1024 * 1024:
                raise ValueError("oversized cache")
            return data
        host = path.split("/")[0]
        if not self.online or host in self.stopped:
            self.counts[host + "Unavailable"] += 1
            return None
        time.sleep(max(0, self.last + 1 - time.monotonic()))
        self.last = time.monotonic()
        try:
            if host == "pc":
                data = me.fetch_public(url)
            else:
                with requests.get(url, timeout=(5, 16), stream=True, allow_redirects=False) as response:
                    if response.status_code in (403, 429):
                        raise PermissionError("rate limited")
                    if response.status_code != 200:
                        raise ValueError("entity HTTP status")
                    body = bytearray()
                    for part in response.iter_content(65536):
                        body.extend(part)
                        if len(body) > 8 * 1024 * 1024:
                            raise ValueError("oversized entity response")
                    data = bytes(body)
            if not data.strip():
                raise ValueError("empty response")
        except PermissionError:
            self.stopped.add(host)
            self.counts[host + "Limited"] += 1
            return None
        except (requests.RequestException, ValueError):
            self.counts[host + "Errors"] += 1
            return None
        file.parent.mkdir(parents=True, exist_ok=True)
        with file.open("xb") as dst:
            dst.write(gzip.compress(data, compresslevel=2))
        return data


def collect(rows, cache, observed, *, prior_batches=False):
    needs, years, owners = plan(rows)
    counts = cache.counts
    counts.update(rawRows=len(rows), gapEditions=len(needs), gapSeries=len(years), entityTargets=len(owners))
    output = []
    directory = me.catalogue_index(pc.catalog(lambda url: cache.read("pc/index.gz", url)))
    for series, allowed in sorted(years.items()):
        sid = directory.get(series)
        if not sid:
            counts["unmatchedSeries"] += 1
            continue
        counts["matchedSeries"] += 1
        data = cache.read(f"pc/sg{sid}.gz", f"{pc.ROOT}sg{sid}/config.html")
        if not data:
            continue
        try:
            current = pc.parse_series(data, sid, years=allowed)
            historical = pc.year_pages(data, sid)
        except ValueError:
            counts["pcInvalidTable"] += 1
            continue
        counts["pcTables"] += 1
        for year in sorted(allowed - {r["year"] for r in current}):
            if year not in historical:
                continue
            ref = historical[year]
            page = cache.read(f"pc/s{ref}.gz", f"{pc.ROOT}s{ref}/config.html")
            if page:
                try:
                    current.extend(pc.parse_series(page, sid, years=[year], year_id=ref))
                    counts["pcYearTables"] += 1
                except ValueError:
                    counts["pcInvalidYearTable"] += 1
        records = [r for r in current if me.clean(r["series"]) == series]
        counts["pcReadTrims"] += len(records)
        output.extend(me.restrict(records, needs))

    # The cache contains only public comparison responses, keyed by their
    # complete ordered request. A response ID is not sufficient to prove trim.
    requested = set()
    batches = []
    if prior_batches:
        for file in sorted((cache.root / "dcd").glob("*.gz")):
            if not re.fullmatch(r"[1-9]\d{0,11}(?:-[1-9]\d{0,11}){0,19}", file.stem):
                raise ValueError("invalid cached entity request")
            ids = file.stem.split("-")
            if len(set(ids)) != len(ids) or requested.intersection(ids):
                raise ValueError("duplicate cached entity request")
            batches.append(ids)
            requested.update(ids)
    ids = sorted(owners.keys() - requested, key=lambda cid: (owners[cid], cid))
    batches += [ids[i:i + 20] for i in range(0, len(ids), 20)]
    for ids in batches:
        data = cache.read("dcd/" + "-".join(ids) + ".gz", me.API + ",".join(ids))
        if not data:
            continue
        try:
            payload = json.loads(data)
            if payload.get("status") != "success":
                raise ValueError("failed entity")
            parsed = me.parse_entity(payload["data"], ids, sha256(data).hexdigest())
        except (ValueError, TypeError, KeyError, AttributeError):
            counts["entityInvalid"] += 1
            continue
        counts["entityResponses"] += 1
        for entry in parsed:
            key = me.edition(entry["series"], entry["year"], entry["name"], entry["price"])
            if owners.get(entry["id"]) != key or key not in needs:
                continue
            counts["entityMatched"] += 1
            counts["entityRadii"] += int(me.RADIUS in entry["values"])
            output.extend(me.restrict([entry], needs))
    for record in output:
        record["observedOn"] = observed
        counts["pcTrims" if record["source"] == "太平洋汽车" else "entityTrims"] += 1
    output.sort(key=lambda x: (x["source"], x["series"], x["year"], x["id"]))
    return dict(schema=1, records=output, collection=dict(counts))


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--input", type=Path, required=True)
    args.add_argument("--manifest", type=Path, required=True)
    args.add_argument("--cache", type=Path, required=True)
    args.add_argument("--output", type=Path, required=True)
    args.add_argument("--fetch", action="store_true")
    args.add_argument("--observed-on", required=True)
    a = args.parse_args()
    day = datetime.strptime(a.observed_on, "%Y-%m-%d").date()
    today = datetime.now(timezone.utc).date()
    if day > today or (a.fetch and day != today):
        args.error("invalid observation date")
    raw = a.input.read_bytes()
    manifest = json.loads(a.manifest.read_bytes())
    matches = [e for e in manifest["files"]["additionalDataAssets"] if e["path"] == "data/latest.json"]
    if len(matches) != 1 or matches[0]["size"] != len(raw) or matches[0]["sha256"] != sha256(raw).hexdigest():
        raise ValueError("unverified baseline")
    rows = json.loads(raw)
    if len(rows) != manifest["rowCount"]:
        raise ValueError("unverified row count")
    result = collect(rows, Cache(a.cache, a.fetch), a.observed_on, prior_batches=True)
    result["baselineSha256"] = matches[0]["sha256"]
    print(json.dumps(result["collection"], ensure_ascii=False))
    if not result["records"]:
        raise ValueError("refusing an empty evidence seed")
    with a.output.open("x", encoding="utf-8", newline="\n") as dest:
        encode = lambda value: json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        records = result.pop("records")
        dest.write(encode(result)[:-1] + ',"records":[\n')
        dest.write(",\n".join(map(encode, records)) + "\n]}\n")


if __name__ == "__main__":
    main()
