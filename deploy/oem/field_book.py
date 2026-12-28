"""Preserve aligned public configuration cells alongside typed China evidence."""
import base64
import gzip
import hashlib
import io
import json
import re
import unicodedata
import zlib
from collections import Counter


MAX_PLAIN = 16 * 1024 * 1024


def text(value, limit):
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return ""
    value = re.sub(r"<(?:br\s*/?|/p)>", " / ", str(value), flags=re.I)
    value = re.sub(r"<[^>]*>", "", value).replace("\u200b", "").replace("\u2060", "")
    value = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip()
    if (len(value) > limit or re.search(r"[<>\x00-\x1f]|://|(?:^|\s)www\.|[\w.-]+@[\w.-]+", value, re.I)
            or value in ("null", "None", "undefined", "NaN")):
        return ""
    return value


class Values(dict):
    """Keep source-only details separate from the small typed values dictionary."""

    def __init__(self, typed=None, cells=()):
        super().__init__(typed or {})
        self.cells = []
        for label, value in cells:
            self.add(label, value)

    def add(self, label, value):
        label, value = text(label, 160), text(value, 600)
        if label and value:
            self.cells.append((label, value))


def matrix(doc):
    """Keep repeated headings distinct and never shift sparse columns left."""
    shape, lines = [], {}
    for i, trim in enumerate(doc["trims"]):
        shape.append([trim["name"], trim.get("price", ""), trim.get("year", "")])
        seen = Counter()
        for label, value in getattr(trim.get("values"), "cells", ()):
            seen[label] += 1
            row = lines.setdefault((label, seen[label]), [""] * len(doc["trims"]))
            row[i] = value
    if not lines:
        return None
    if len(lines) > 1600:
        raise ValueError("unexpected number of manufacturer headings")
    return [doc["sha256"], shape, [[label, row[0] if len(set(row)) == 1 else row]
                                   for (label, _), row in lines.items()]]


def unpack(previous):
    packed = previous.get("fieldBook")
    if not packed:
        return {}
    try:
        compressed = base64.b64decode(packed["gzip"], validate=True)
        if len(compressed) > 1500000:
            return {}
        with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as f:
            body = f.read(MAX_PLAIN + 1)
        if len(body) > MAX_PLAIN or hashlib.sha256(body).hexdigest() != packed["sha256"]:
            return {}
        records = json.loads(body)
        return records if isinstance(records, dict) else {}
    except (KeyError, OSError, EOFError, ValueError, TypeError, RecursionError, zlib.error):
        return {}


def attach(feed, previous):
    old = unpack(previous)
    entries = {}
    for doc in feed["documents"]:
        if (not doc.get("trims") or not doc.get("sha256") or not doc.get("id") or
                not all(isinstance(t, dict) and t.get("name") for t in doc["trims"])):
            continue
        key = doc["id"]
        fresh = matrix(doc)
        if fresh:
            entries[key] = fresh
        elif key in old and isinstance(old[key], list) and len(old[key]) == 3:
            shape = [[t["name"], t.get("price", ""), t.get("year", "")] for t in doc["trims"]]
            if old[key][:2] == [doc["sha256"], shape]:
                entries[key] = old[key]
    if entries:
        body = json.dumps(entries, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode()
        if len(body) > MAX_PLAIN:
            raise ValueError("manufacturer field book exceeds decompression budget")
        feed["fieldBook"] = dict(sha256=hashlib.sha256(body).hexdigest(),
                                 gzip=base64.b64encode(gzip.compress(body, compresslevel=6, mtime=0)).decode())
    return feed
