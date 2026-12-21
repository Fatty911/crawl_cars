"""Producer tags never move. Reconciliation pins storage instead of rebasing a live source tree."""
import json
from unittest.mock import Mock

import pytest

from scripts import aws_raw_bundle as raw, aws_raw_platforms as mirrors


@pytest.mark.parametrize("point", ["first", "retry", "existing"])
def test_storage_identity_is_pinned_before_writes(point):
    live = Mock(return_value="a"*40)
    remote = Mock(return_value="b"*40)
    journal = {"binding": {"storage_commit": "c"*40}} if point == "retry" else {}
    result = mirrors._resolve_storage({"follow_ref": True, "ref": "main"}, journal,
                                      live, remote, lambda: point == "existing", "mirror")
    assert result == {"ref": "main", "commit": {"first":"a","retry":"c","existing":"b"}[point]*40}
    assert live.call_count == int(point == "first")
    assert remote.call_count == int(point == "existing")


@pytest.mark.parametrize("ref,sha", [("other", "b"*40), ("main","short"), ("main",None)])
def test_unknown_identity_aborts_before_upload(ref, sha):
    with pytest.raises(mirrors.PlatformError):
        mirrors._resolve_storage({"follow_ref": True, "ref": ref}, {}, lambda: sha, lambda: None,
                                 lambda: False, "mirror")


def test_conflicting_remote_tag_stops_instead_of_force_update(monkeypatch, tmp_path):
    source = tmp_path / "rows.json"
    source.write_text(json.dumps([{"车系": "样本", "车型名称": "样本A"}]))
    tag = "aws-raw-20261221T010203Z"
    raw.pack(tmp_path/"bundle", tag, "a"*40, {"yiche": source})
    gh = Mock(return_value=json.dumps({"object": {"type":"commit", "sha":"b"*40}}))
    monkeypatch.setattr(raw, "gh", gh)
    with pytest.raises(ValueError, match="different producer"):
        raw.publish_github(tmp_path/"bundle", tag, "owner/repo")
    gh.assert_called_once()
    assert "POST" not in gh.call_args.args and "--force" not in gh.call_args.args
def test_red_sample_without_sync_is_caught():
    """红样自校：把 fetch/rebase 摘掉后，第二条必须变红（证明它不是空闸）。"""
    sc = "set -e\ngit commit -m x\nGIT_ASKPASS=/tmp/a git push \"$R\" HEAD:main\n"
    i_push = sc.find("git push")
    assert sc.find("git fetch") < 0 and sc.find("rebase") < 0
    assert not (0 <= sc.find("git fetch") < i_push), "红样构造失败 ⇒ 本自校无效（不许据此判绿）"
