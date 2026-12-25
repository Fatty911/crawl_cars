"""Temporary cloud and owner worktrees. No live review, network or deployment."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys

import pytest

from scripts import codex_mesh as mesh
from scripts import codex_delivery_gate as delivery

ROOT = Path(__file__).resolve().parents[1]


def git(repo, *args, ok=True):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, check=ok)


@pytest.fixture
def pair(tmp_path, monkeypatch):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    for name in ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"):
        monkeypatch.delenv(name, raising=False)
    remote = tmp_path / "remote.git"
    sender = tmp_path / "cloud"
    receiver = tmp_path / "managed"
    git(tmp_path, "init", "--bare", "--initial-branch=main", str(remote))
    git(tmp_path, "clone", str(remote), str(sender))
    git(sender, "config", "user.name", "Fixture")
    git(sender, "config", "user.email", "fixture@example.invalid")
    (sender / "scripts").mkdir()
    shutil.copyfile(ROOT / "scripts/codex_mesh.py", sender / "scripts/codex_mesh.py")
    shutil.copytree(ROOT / ".githooks", sender / ".githooks")
    for hook in (sender / ".githooks").iterdir():
        hook.chmod(0o755)
    (sender / "original.txt").write_bytes(b"first\n")
    git(sender, "add", "--", ".githooks", "scripts", "original.txt")
    git(sender, "commit", "-m", "initial")
    git(sender, "push", "-u", "origin", "main")
    git(tmp_path, "clone", str(remote), str(receiver))
    return sender, receiver


def stage(repo):
    (repo / "original.txt").write_bytes(b"second\n")
    (repo / "new.txt").write_bytes("新数据\n".encode())
    git(repo, "add", "--", "original.txt", "new.txt")


def test_hook_exports_private_candidate_and_refuses_commit(pair):
    sender, _ = pair
    assert mesh.setup(sender, install=True)["mode"] == "handoff"
    assert mesh.setup(sender)["direct_publish"] is False
    stage(sender)
    before = mesh.oid(sender, "HEAD")
    result = git(sender, "commit", "-m", "unreviewed", ok=False)
    assert result.returncode and b"MESH_REVIEW_REQUIRED" in result.stderr
    assert mesh.oid(sender, "HEAD") == before
    request = mesh.handoff(sender)
    path = Path(request["patch"])
    assert path.is_file() and not path.is_relative_to(sender)
    assert path.stat().st_mode & 0o077 == 0
    assert hashlib.sha256(path.read_bytes()).hexdigest() == request["sha256"]
    with pytest.raises(mesh.MeshError, match="managed"):
        mesh.authority(sender)


def test_custom_hook_is_preserved(pair):
    sender, _ = pair
    git(sender, "config", "core.hooksPath", "/other/reviewer")
    with pytest.raises(mesh.MeshError, match="custom"):
        mesh.setup(sender, install=True)
    assert git(sender, "config", "--get", "core.hooksPath").stdout.strip() == b"/other/reviewer"


def test_empty_or_partial_stage_is_not_a_request(pair):
    sender, _ = pair
    with pytest.raises(mesh.MeshError, match="stage each"):
        mesh.snapshot(sender)
    stage(sender)
    (sender / "intent").write_bytes(b"unreviewed\n")
    git(sender, "add", "-N", "intent")
    with pytest.raises(mesh.MeshError, match="intent"):
        mesh.snapshot(sender)


def test_receiver_requires_its_own_real_gate(pair):
    sender, receiver = pair
    mesh.setup(sender, install=True)
    stage(sender)
    fields = mesh.handoff(sender)
    with pytest.raises(mesh.MeshError, match="managed"):
        mesh.receive(receiver, Path(fields["patch"]), **{k: fields[k] for k in ("sha256","base","tree","stage")})
    assert not git(receiver, "status", "--porcelain").stdout


@pytest.mark.parametrize("field", ["sha256", "tree", "stage", "base", "dirty", "valid"])
def test_candidate_is_bound_before_checkout(pair, monkeypatch, field):
    sender, receiver = pair
    mesh.setup(sender, install=True)
    stage(sender)
    data = mesh.handoff(sender)
    # Only isolate the transport logic. This test never signs, commits or pushes the candidate.
    monkeypatch.setattr(mesh, "authority", lambda root: "fixture")
    fields = {k:data[k] for k in ("sha256","base","tree","stage")}
    if field in fields:
        fields[field] = "f"*len(fields[field])
    if field == "dirty":
        (receiver / "own.txt").write_bytes(b"unique")
    path = Path(data["patch"])
    if field == "valid":
        result = mesh.receive(receiver, path, **fields)
        assert result["state"] == "REVIEW_REQUIRED"
        assert mesh.snapshot(receiver) == mesh.snapshot(sender)
        assert (receiver/"new.txt").read_bytes() == "新数据\n".encode()
    else:
        with pytest.raises(mesh.MeshError):
            mesh.receive(receiver, path, **fields)
        assert not git(receiver, "diff", "--cached").stdout
        assert (receiver / "original.txt").read_bytes() == b"first\n"
        if field == "dirty":
            assert (receiver/"own.txt").read_bytes() == b"unique"


def test_remote_confirmation_checks_the_exact_tree(pair):
    sender, receiver = pair
    stage(sender)
    candidate = mesh.snapshot(sender)
    git(sender, "commit", "-m", "fixture publication")
    current = mesh.oid(sender, "HEAD")
    with pytest.raises(mesh.MeshError):
        mesh.confirm(receiver, current, candidate["base"], candidate["tree"])
    git(sender, "push", "origin", "main")
    assert mesh.confirm(receiver, current, candidate["base"], candidate["tree"])["state"] == "REMOTE_TREE_MATCH"
    with pytest.raises(mesh.MeshError):
        mesh.confirm(receiver, current, candidate["base"], "f"*40)


def test_full_checks_for_production(monkeypatch, pair):
    sender, _ = pair
    monkeypatch.setattr(delivery, "repository_root", lambda: sender)
    with pytest.raises(delivery.GateError, match="full validation"):
        delivery.deliver(sender, run_checks=False)
    assert [sys.executable, "-m", "pytest", "tests"] in delivery.validation_commands()


def test_declines_to_shadow_an_installed_hook(pair):
    sender, _ = pair
    hook = sender / ".git/hooks/pre-commit"
    hook.write_text("#!/bin/sh\nexit 1\n")
    hook.chmod(0o755)
    with pytest.raises(mesh.MeshError, match="existing"):
        mesh.setup(sender, install=True)
    assert mesh.hooks_path(sender) == sender / ".git/hooks"


def test_unmanaged_sender_cannot_dispatch_a_paid_request(pair, tmp_path):
    sender, _ = pair
    mesh.setup(sender, install=True)
    stage(sender)
    output = tmp_path / "result"
    with pytest.raises(mesh.MeshError, match="managed"):
        mesh.review(sender, tmp_path / "nothing", "review", output)
    assert not output.exists()


def test_refuses_an_in_tree_or_overwritten_patch(pair, tmp_path):
    sender, _ = pair
    mesh.setup(sender, install=True)
    stage(sender)
    with pytest.raises(mesh.MeshError, match="outside"):
        mesh.export(sender, sender / "candidate.patch")
    existing = tmp_path / "existing"
    existing.write_bytes(b"original")
    with pytest.raises(FileExistsError):
        mesh.export(sender, existing)
    assert existing.read_bytes() == b"original"


@pytest.mark.parametrize("code", [0, 2])
def test_router_diagnostics_survive_redirected_parent(tmp_path, code):
    """Run a real grandchild and capture the wrapper's output without a console."""
    snippet = (
        "import sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); "
        "from scripts.codex_mesh import run_router; "
        "run_router([sys.executable, '-I', '-c', sys.argv[2]], Path.cwd())"
    )
    child = (
        "import sys; sys.stdout.buffer.write(b'first'); sys.stdout.buffer.flush(); "
        "sys.stderr.buffer.write(b'second'); sys.exit(" + str(code) + ")"
    )
    with (tmp_path / "log").open("xb") as sink:
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", snippet, str(ROOT), child],
            cwd=tmp_path, stdout=sink, stderr=subprocess.STDOUT, timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    data = (tmp_path / "log").read_bytes()
    assert data.startswith(b"firstsecond")
    if code:
        assert result.returncode != 0 and b"independent review did not complete" in data
    else:
        assert result.returncode == 0 and data == b"firstsecond"


def test_real_managed_path_accepts_real_and_rejects_symlinks(tmp_path, monkeypatch):
    home = tmp_path / "home"
    real_dir = home / ".memgate" / "bin"
    real_dir.mkdir(parents=True)
    real_file = real_dir / "authority.py"
    real_file.write_text("# ok\n", encoding="utf-8")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))

    assert mesh.real_managed_path((".memgate", "bin"), expect_dir=True) == real_dir.resolve()
    assert mesh.real_managed_path((".memgate", "bin", "authority.py"), expect_dir=False) == real_file.resolve()

    outside = tmp_path / "outside"
    outside.mkdir()
    outside_file = outside / "authority.py"
    outside_file.write_text("# outside\n", encoding="utf-8")

    try:
        (real_dir / "link.py").symlink_to(outside_file)
        (home / ".memgate" / "link_bin").symlink_to(outside, target_is_directory=True)
    except OSError as exc:
        pytest.skip(f"symlinks unavailable: {exc}")

    with pytest.raises(mesh.MeshError, match="indirect managed path"):
        mesh.real_managed_path((".memgate", "bin", "link.py"), expect_dir=False)
    with pytest.raises(mesh.MeshError, match="indirect managed path"):
        mesh.real_managed_path((".memgate", "link_bin", "authority.py"), expect_dir=False)
    with pytest.raises(mesh.MeshError, match="indirect managed path"):
        mesh.real_managed_path((".memgate", "link_bin"), expect_dir=True)
