"""Generate an independent static manufacturer feed for any Pages host."""
import json
import sys
import time
from pathlib import Path

from api.oem import public_status, refresh


class Batch(dict):
    def set(self, key, value, options):
        self[key] = value


def publish(site, previous=None):
    site = Path(site)
    if not (site / "data/manifest.json").is_file():
        raise ValueError("expected a prepared Pages site")
    cache = Batch()
    if previous:
        for name, status in previous.get("pending", {}).items():
            if status in {"http_401", "http_402", "http_403", "http_451", "access_on_hold"}:
                cache["oem-hold-" + name] = True
    result = public_status(refresh(cache, time.time()))
    # This file is independent of the immutable data and bundled seed.
    target = site / "oem-verified.json"
    if target.is_symlink() or target.exists():
        raise ValueError("refusing to replace a release asset")
    target.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print("OEM static verification:", [entry["id"] for entry in result["documents"]], result["pending"])
    return result


if __name__ == "__main__":
    prior = Path(sys.argv[2]) if len(sys.argv) > 2 else None
    publish(sys.argv[1], json.loads(prior.read_bytes()) if prior and prior.is_file() else None)
