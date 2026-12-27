"""No network or real credentials. Exercise the Codex Cloud client contract."""
import hashlib
import types
import urllib.request

import pytest

from scripts import codex_mesh as mesh


@pytest.fixture
def scene(tmp_path, monkeypatch):
    home = tmp_path / "controller"
    home.mkdir()
    root = tmp_path / "project"
    root.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    candidate = dict(stage="e" * 64, base="a" * 40, tree="b" * 40)
    flags = dict(model="openai/gpt-test", effort="high", stage=candidate["stage"],
                 goal="unit test", message="tested candidate")
    job = dict(**candidate, diff_sha256=candidate["stage"], job_id="7" * 24,
               repo_full_name=mesh.REPO, author_tool="codex", author_family="openai",
               author_model_key=flags["model"], author_effort="high", branch="main",
               status="REVIEW_PASS")
    policy = dict(service="cloud-mesh-gateway", harness="codex-cloud", allow_publish=True,
                  allowed_tools=["codex"], allowed_families=["openai"])
    posts = []
    commits = {"sha": candidate["base"]}

    def export(folder, path):
        path.write_bytes(b"fixture")
        return {**candidate, "sha256": hashlib.sha256(b"fixture").hexdigest()}

    def api(url, credential=None, payload=None):
        if url == mesh.ACTIONS_URL + "c" * 40:
            assert credential is None and payload is None
            return {"workflow_runs": [], "total_count": 0}
        if url == mesh.PUBLIC_HEAD:
            assert credential is None
            return dict(commits)
        assert credential == "placeholder"
        if url.endswith("/policy"):
            return dict(policy)
        if payload is not None:
            posts.append(url)
        if url.endswith("/publish"):
            assert payload["diff_sha256"] == candidate["stage"]
            commits.update(sha="c"*40, parents=[{"sha": candidate["base"]}],
                           commit={"tree": {"sha": candidate["tree"]}})
            job.update(status="PUBLISHED", publish={"commit_sha": "c"*40,
                       "branch": "main", "tree_sha": candidate["tree"]})
        return dict(job)

    monkeypatch.setattr(mesh, "setup", lambda *_: {"mode": "handoff"})
    monkeypatch.setattr(mesh, "snapshot", lambda *_: dict(candidate))
    monkeypatch.setattr(mesh, "export", export)
    monkeypatch.setattr(mesh, "git", lambda *a: b"")
    monkeypatch.setattr(mesh, "cloud_tests", lambda *_: None)
    monkeypatch.setattr(mesh, "exchange", api)
    state = home / "unit"
    state.mkdir()
    monkeypatch.setattr(mesh, "private_job_dir", lambda *args: state)
    return types.SimpleNamespace(job=job, root=root, policy=policy, posts=posts, remote=commits,
                                 run=lambda: mesh.deliver_cloud(root, types.SimpleNamespace(**flags),
                                                               "placeholder"))


def test_only_acknowledge_confirmed_commit(scene):
    assert scene.run()["state"] == "REMOTE_TREE_MATCH"
    assert scene.run()["ci"] == "pending"
    assert scene.posts == [mesh.GATEWAY + "review", mesh.GATEWAY + "publish"]
    scene.remote.update(sha="d"*40)
    with pytest.raises(mesh.MeshError):
        scene.run()
    assert len(scene.posts) == 2


@pytest.mark.parametrize("field", ["stage", "tree", "base", "author_model_key",
                                   "author_effort", "author_family", "branch", "repo_full_name"])
def test_job_binding(scene, field):
    scene.job[field] = "wrong"
    with pytest.raises(mesh.MeshError):
        scene.run()
    assert not any(url.endswith("publish") for url in scene.posts)


def test_wrong_role_and_rejected_candidate(scene):
    scene.policy["allow_publish"] = False
    with pytest.raises(mesh.MeshError):
        scene.run()
    assert scene.posts == []
    scene.policy["allow_publish"] = True
    scene.job["status"] = "REVIEW_FAIL"
    with pytest.raises(mesh.MeshError):
        scene.run()
    assert scene.posts == [mesh.GATEWAY + "review"]


def test_unknown_submission_no_replay(scene, monkeypatch):
    api = mesh.exchange

    def lost(url, *args):
        result = api(url, *args)
        if url.endswith("/review"):
            raise mesh.MeshError("ambiguous")
        return result

    monkeypatch.setattr(mesh, "exchange", lost)
    with pytest.raises(mesh.MeshError):
        scene.run()
    with pytest.raises(mesh.MeshError, match="unacknowledged"):
        scene.run()
    assert scene.posts == [mesh.GATEWAY + "review"]


def test_redirect_never_forwards_credentials(monkeypatch):
    def factory(handler):
        assert handler.redirect_request(None, None, 302, "", {}, "https://elsewhere.invalid") is None
        raise OSError("not reachable")

    monkeypatch.setattr(urllib.request, "build_opener", factory)
    with pytest.raises(mesh.MeshError, match="request failed"):
        mesh.exchange(mesh.GATEWAY + "policy", "fixture")
    with pytest.raises(mesh.MeshError, match="unexpected"):
        mesh.exchange("https://elsewhere.invalid", "fixture")


def test_push_results_are_complete_and_bound(monkeypatch):
    head = "c" * 40
    rows = [dict(event="push", head_branch="main", head_sha=head,
                 status="completed", conclusion="success", path=".github/workflows/" + path)
            for path in ("ci.yml", "markdown-privacy.yml")]
    result = {"workflow_runs": rows, "total_count": 2}
    monkeypatch.setattr(mesh, "exchange", lambda url: result)
    assert mesh.push_checks(head) == "observed_success"
    result["total_count"] = 3
    assert mesh.push_checks(head) == "unverified"
    result["total_count"] = 2
    rows[0]["status"] = "in_progress"
    assert mesh.push_checks(head) == "pending"
    rows[0].update(status="completed", conclusion="failure")
    assert mesh.push_checks(head) == "not_successful"
    rows[0].update(conclusion="success", head_sha="b" * 40)
    assert mesh.push_checks(head) == "unverified"
    rows[0].update(head_sha=head, event="pull_request")
    assert mesh.push_checks(head) == "unverified"
    rows.pop(0)
    result["total_count"] = 1
    assert mesh.push_checks(head) == "pending"
    with pytest.raises(mesh.MeshError):
        mesh.push_checks(head + "&branch=other")


def test_unavailable_ci_preserves_published_job(scene, monkeypatch):
    api = mesh.exchange

    def unavailable(url, *args):
        if url.startswith(mesh.ACTIONS_URL):
            raise mesh.MeshError("offline")
        return api(url, *args)

    monkeypatch.setattr(mesh, "exchange", unavailable)
    assert scene.run()["ci"] == "unavailable"
    assert scene.run()["state"] == "REMOTE_TREE_MATCH"
    assert len(scene.posts) == 2
