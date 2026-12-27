import json
from unittest.mock import Mock, patch

import pytest

from scripts import reconcile_aws_processing as recovery

CURRENT = "aws-raw-20261211T133943Z"
NEXT = "aws-raw-20261212T041804Z"
LATER = "aws-raw-20261212T051804Z"
PRODUCER = "a" * 40


def release(tag):
    return dict(tag_name=tag, draft=False, immutable=True, prerelease=True,
                target_commitish=PRODUCER, published_at="2020-01-01T00:00:00Z",
                assets=[dict(name=name, size=100, state="uploaded")
                        for name in (recovery.MANIFEST, "dongchedi_aws.json")])


def check(batches, runs=(), *, changed=False, ref=PRODUCER):
    actions = Mock()
    payload = json.dumps({"provenance": {"awsRawRelease": CURRENT}}).encode()
    read = Mock(side_effect=[payload, b"changed" if changed else payload])
    actions.api.side_effect = [batches, {"object": {"type": "commit", "sha": ref}},
                               {"workflow_runs": runs}, {"workflow_run_id": 42}]
    with patch.object(recovery, "verified_archive", return_value=("verified", "digest")):
        result = recovery.recover(actions, read)
    posts = [c.args for c in actions.api.call_args_list if c.args[0] == "POST"]
    return result, posts


def test_oldest_unprocessed_only_uses_main_and_verified_live_baseline():
    _, posts = check([release(LATER), release(NEXT), release(CURRENT)])
    assert posts == [("POST", "/actions/workflows/remerge-and-publish.yml/dispatches",
                      {"ref": "main", "inputs": {"aws_raw_release": NEXT, "release_tag": "verified"}})]


def test_metric_receipt_cannot_replace_the_dongchedi_source():
    batch = release(NEXT)
    batch["assets"].append(dict(name="metric_observations_aws.json", size=200, state="uploaded"))
    assert len(check([batch, release(CURRENT)])[1]) == 1
    batch["assets"][1]["name"] = "yiche_aws.json"
    with pytest.raises(ValueError, match="incomplete"):
        check([batch, release(CURRENT)])
    del batch["assets"][1]
    with pytest.raises(ValueError, match="incomplete"):
        check([batch, release(CURRENT)])


def test_no_duplicate_or_stale_processing():
    items = [release(NEXT), release(CURRENT)]
    assert not check(items[1:])[1]
    assert not check(items, changed=True)[1]
    assert not check(items, [{"status": "queued"}])[1]
    done = dict(status="completed", display_title="Process " + NEXT, conclusion="success", id=42)
    assert not check(items, [done])[1]
    with pytest.raises(RuntimeError, match="failed processing run"):
        check(items, [dict(done, conclusion="failure")])


def test_missing_anchor_incomplete_bundle_or_wrong_producer_fails_closed():
    with pytest.raises(RuntimeError, match="baseline"):
        check([release(NEXT)])
    for changes in ({"immutable": False}, {"prerelease": False}, {"assets": []}):
        with pytest.raises(ValueError, match="incomplete"):
            check([dict(release(NEXT), **changes), release(CURRENT)])
    with pytest.raises(ValueError, match="producer"):
        check([release(NEXT), release(CURRENT)], ref="b" * 40)
