"""Preserve aligned public configuration cells alongside typed China evidence."""
import re
import unicodedata

if __package__:
    from scripts import cars_data_core as core
else:
    # The scheduled script is invoked by path from deploy/oem.
    import sys
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
    try:
        import cars_data_core as core
    finally:
        sys.path.pop(0)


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


def identity(trim):
    return [trim["name"], trim.get("price", ""), trim.get("year", "")]


def matrix(doc):
    return core.specification_matrix(doc["trims"], doc["sha256"], identity=identity,
                                     cells=lambda t: getattr(t.get("values"), "cells", ()))


def unpack(previous):
    return core.unpack_sheets(previous.get("fieldBook"), max_bytes=MAX_PLAIN, max_compressed=1500000)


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
            shape = [identity(t) for t in doc["trims"]]
            if old[key][:2] == [doc["sha256"], shape]:
                entries[key] = old[key]
    if entries:
        feed["fieldBook"] = core.pack_sheets(entries, max_bytes=MAX_PLAIN, max_compressed=1500000)
    return feed
