"""Exercise failure recovery at the live immutable publication boundary."""
import json
import subprocess

import pytest
from scripts import aws_crawl_pipeline as pipeline, aws_raw_bundle as raw


@pytest.mark.parametrize("lost", ["tag", "draft"])
def test_failed_creation_preserves_journal_and_will_not_repeat(monkeypatch, tmp_path, lost):
    asset = tmp_path / "input.json"
    data = json.dumps([{"车系":"样本", "车型名称":"样本车型"}]).encode()
    asset.write_bytes(data)
    dest = tmp_path / "bundle"
    commit, tag = "a"*40, "aws-raw-20261221T123400Z"
    raw.pack(dest, tag, commit, {"yiche": asset})
    writes = []
    state_path = tmp_path / "publication.json"
    journal = {}

    def transport(*args, **options):
        if args[0] == "api" and "--method" not in args:
            return json.dumps({"object":{"type":"commit", "sha":commit}}) if lost == "draft" else None
        if args[:2] == ("release", "view"):
            return None
        writes.append(args)
        raise subprocess.TimeoutExpired("gh", 30)

    def publish(state):
        return raw.publish_github(dest, tag, "owner/repo", journal=state,
                                  save=lambda: pipeline.atomic_json(state_path, state))

    monkeypatch.setattr(raw, "gh", transport)
    with pytest.raises(subprocess.TimeoutExpired):
        publish(journal)
    recorded = pipeline.private_json(state_path)
    assert recorded["phase"] == "creating-" + lost
    assert recorded["binding"]["commit"] == commit
    assert len(writes) == 1
    assert not any("@" in arg or "--force" in arg for arg in writes[0])
    with pytest.raises(ValueError, match="pending"):
        publish(recorded)
    assert len(writes) == 1
    assert asset.read_bytes() == data
    assert raw.verify(dest, tag)["tag"] == tag
    assert not (tmp_path / "cursor.json").exists()


def test_interrupted_or_mismatched_upload_is_not_accepted():
    release = {"tagName":"batch","targetCommitish":"revision","isPrerelease":True,
               "isDraft":True, "assets":[]}
    manifest = {"tag":"batch","producer_commit":"revision"}
    expected = {"file": (3, "sha256:abc")}
    assert raw.release_missing_assets(release, manifest, expected) == ["file"]
    for state in ("starter", "uploaded"):
        release["assets"] = [{"name":"file", "state":state,"size":3,"digest":"sha256:bad"}]
        with pytest.raises(ValueError):
            raw.release_missing_assets(release, manifest, expected)


def test_pending_batch_never_advances_history():
    history = {"yiche":{"series":"pending"}}
    with pytest.raises(pipeline.PipelineError, match="verified publication"):
        pipeline.accepted_priority_history({"complete":False}, None, history)
    assert history == {"yiche":{"series":"pending"}}
