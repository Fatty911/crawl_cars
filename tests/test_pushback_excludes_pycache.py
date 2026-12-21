"""Check the AWS release allowlist and the tracked checkpoint tree independently."""
import json
import pathlib
import subprocess

import pytest

from scripts import aws_raw_bundle as raw

ROOT = pathlib.Path(__file__).resolve().parents[1]
def _tracked_pyc():
    """git 索引里 crawl_state 下的 .pyc（测量面=跟踪状态，不是磁盘存在性）。"""
    return _tracked_under("crawl_state/", "*.pyc")


def _tracked_under(prefix, pattern=""):
    cmd = ["git", "-C", str(ROOT), "ls-files", "-z"]
    if pattern:
        cmd.append("%s/%s" % (prefix.rstrip("/"), pattern))
    else:
        cmd.append(prefix)
    try:
        out = subprocess.run(cmd, capture_output=True, timeout=60)
    except Exception:  # noqa: BLE001 - 读不到就判『读不到』
        return None
    if out.returncode != 0:
        return None
    raw = out.stdout.decode("utf-8", "replace")
    return [x for x in raw.split("\0") if x.strip()]

def test_only_source_payload_and_manifest_are_published(tmp_path):
    asset = tmp_path / "rows.json"
    asset.write_text(json.dumps([{"车系": "样本", "车型名称": "样本A"}]))
    (tmp_path / "__pycache__").mkdir()
    (tmp_path / "__pycache__/probe.pyc").write_bytes(b"ignored")
    dest = tmp_path / "bundle"
    tag = "aws-raw-20261221T000000Z"
    manifest = raw.pack(dest, tag, "a" * 40, {"yiche": asset})
    assert raw.verify(dest, tag) == manifest
    assert {p.name for p in dest.iterdir()} == {raw.MANIFEST, "yiche_aws.json"}
    assert (dest / "yiche_aws.json").read_bytes() == asset.read_bytes()


@pytest.mark.parametrize("unexpected", ["unrelated.pyc", "checkpoint.json", "__pycache__"])
def test_bundle_rejects_extra_files_even_after_pack(tmp_path, unexpected):
    asset = tmp_path / "rows.json"
    asset.write_text(json.dumps([{"车系": "样本", "车型名称": "样本A"}]))
    dest = tmp_path / "bundle"
    tag = "aws-raw-20261221T000000Z"
    raw.pack(dest, tag, "a" * 40, {"yiche": asset})
    (dest / unexpected).write_bytes(b"unexpected")
    with pytest.raises(ValueError, match="unexpected files"):
        raw.verify(dest, tag)
def test_repo_does_not_track_pyc_files():
    """效果级断言：**git 索引里**不该有 `crawl_state/**/*.pyc`。

    测量面必须选对（10-14 的教训）：早先这一条用 `Path.rglob("*.pyc")` 查**工作区**，
    而工作区里 pyc 本来就会重生（`tests/test_dcd_provider_identity.py` 等会 import
    `crawl_state.registry`），于是"磁盘上有 pyc"与"仓库跟踪着 pyc"被混成一件事 ⇒
    这条判据在全量 pytest 里**必红**（实测 #64 工作树：`11 failed` vs main `10 failed`，
    新增的那一条就是它），合进去只会把 push CI 弄红，不是修好。
    ⇒ 正确测量面是 git 索引：`git ls-files`（CI 克隆里出现的正是被跟踪的文件）。
    """
    tracked = _tracked_pyc()
    assert tracked is not None, "读不到 git 索引 ⇒ 判『读不到』，不许当通过"
    assert not tracked, (
        "仓库仍跟踪着 pyc：%s ⇒ 修复链每次都会被 finalize 门禁判 PROTECTED_OR_UNAPPROVED_CHANGE，"
        "连带跳过额度复查/GLM 评审/最终门禁（实测 cnb-k02：修复 success(72.7m) 仍被这两个文件废掉）"
        % tracked[:4])


def test_the_sieve_can_actually_see_tracked_files():
    """自校两条，防"空集是因为筛子坏了"和"测量面又滑回工作区"：

    1. 同一个 `git ls-files` 查询必须能筛到 `crawl_state/` 下的**其他**被跟踪文件
       （读不到任何跟踪文件 ⇒ 索引查询本身失效，判红而不是判绿）；
    2. 在 `crawl_state/__pycache__/` 里造一个 dummy `.pyc` 后，
       **索引**读数必须不变（证明我们量的是跟踪状态，不是磁盘存在性）。
    """
    others = _tracked_under("crawl_state/")
    assert others is not None and len(others) > 0, (
        "`git ls-files crawl_state/` 一个文件都没返回 ⇒ 索引查询坏了，"
        "此时第一条的『空集』不代表没有 pyc 被跟踪（存在性≠状态，筛子坏了也算读不到）")
    before = _tracked_pyc()
    probe = ROOT / "crawl_state" / "__pycache__" / "_oracle_probe_dummy.pyc"
    probe.parent.mkdir(parents=True, exist_ok=True)
    existed = probe.exists()
    try:
        probe.write_bytes(b"\x00dummy")
        after = _tracked_pyc()
        assert after == before, (
            "写入磁盘上的 dummy pyc 后索引读数从 %s 变成 %s ⇒ 测量面又滑回工作区了" % (before, after))
        assert any("crawl_state" in o for o in others), "跟踪文件读数与 crawl_state 无关 ⇒ 筛子选错了面"
    finally:
        if not existed:
            try:
                probe.unlink()
            except OSError:
                pass
