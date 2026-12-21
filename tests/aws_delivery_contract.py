"""Live replacement for the retired CNB git checkpoint writers."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]


def verify_acceptance(config):
    issues = []
    entries = config.get("main", {}).get("api_trigger", [])
    if len(entries) != 1 or not isinstance(entries[0], dict):
        return ["expected one CNB artifact acceptance job"]
    task = entries[0]
    stages = task.get("stages", [])
    if len(stages) != 2 or task.get("failStages"):
        return ["acceptance requires exactly two read-only checks"]
    raw, processed = [s.get("script", "") for s in stages]
    if any(not term in raw for term in ("AWS_RAW_PRODUCER_COMMIT", "sha256", "native raw mirror binding mismatch")):
        issues.append("missing raw tag, producer or asset validation")
    if any(not term in processed for term in ("--require-immutable", "AWS_RAW_MANIFEST_SHA256", "processed Pages provenance mismatch")):
        issues.append("missing publication identity verification")
    for stage in stages:
        if stage.get("type") == "npc:go" or re.search(
            r"\bgit\s+(?:push|commit|rebase|reset|add)\b|\bcrawl_state/|--force\b|/dispatches",
            stage.get("script", ""),
        ):
            issues.append("acceptance must never mutate source or trigger collection")
    return issues
