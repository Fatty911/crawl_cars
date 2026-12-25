#!/usr/bin/env python3
"""Hand a staged cloud candidate to a managed reviewer without moving any logins.

This program never issues votes. The receiving checkout must pass the installed
authority and the normal commit hooks. A transport hash is not an approval.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile


class MeshError(RuntimeError):
    pass


def require(ok, reason):
    if not ok:
        raise MeshError(reason)


def git(root, *args, env=None, data=None):
    result = subprocess.run(
        ["git", "-C", str(root), *args], input=data, env=env,
        timeout=90, capture_output=True, check=False,
    )
    require(result.returncode == 0, f"git {args[0]} failed; check the candidate and repository")
    return result.stdout


def oid(root, ref):
    value = git(root, "rev-parse", "--verify", ref).decode("ascii").strip()
    require(re.fullmatch("[0-9a-f]{40}", value), "expected a full Git object identifier")
    return value


def hooks_path(root):
    raw = git(root, "rev-parse", "--path-format=absolute", "--git-path", "hooks")
    return Path(os.fsdecode(raw.rstrip(b"\r\n"))).resolve()


def real_managed_path(rel_parts, *, expect_dir):
    home = Path.home().resolve(strict=True)
    cur = home
    for part in rel_parts:
        cur = cur / part
        require(os.path.lexists(cur) and not cur.is_symlink(), f"indirect managed path: {cur}")
        require(cur.resolve(strict=True) == cur, f"indirect managed path: {cur}")
    require(cur.is_dir() if expect_dir else cur.is_file(), f"missing managed path: {cur}")
    return cur


def authority(root):
    """Only the owner's installed verifier can attest the current policy bundle."""
    home = Path.home().resolve(strict=True)
    directory = home / ".git-hooks"
    require(hooks_path(root) == directory, "no active managed hooks")
    driver = real_managed_path((".memgate", "bin", "mesh_review_authority.py"), expect_dir=False)
    require(os.access(directory / "pre-commit", os.X_OK), "missing executable review hook")
    check = subprocess.run([sys.executable, "-I", "-B", str(driver), str(root), "prepare"],
                           cwd=root, capture_output=True, timeout=40)
    require(check.returncode == 0 and re.fullmatch(rb"[0-9a-f]{64}", check.stdout.strip()),
            "managed policy validation failed")
    return check.stdout.strip().decode("ascii")


def setup(root, *, install=False):
    current = hooks_path(root)
    if current == Path.home() / ".git-hooks":
        return {"mode": "managed", "authority": authority(root)}
    local = root / ".githooks"
    for name in ("pre-commit", "post-commit", "pre-push"):
        item = local / name
        require(item.is_file() and item.resolve() == item and os.access(item, os.X_OK),
                f"missing or indirect repository hook: {name}")
    if current != local:
        require(install, "run setup in the cloud checkout before editing")
        common = Path(os.fsdecode(git(root, "rev-parse", "--path-format=absolute",
                                      "--git-common-dir").strip()))
        require(common == root / ".git" and current == common / "hooks",
                "preserve custom hooks or linked worktrees; use a separate checkout")
        require(not any(p.is_file() and not p.name.endswith(".sample") and os.access(p, os.X_OK)
                        for p in current.glob("*")), "preserve existing local hook chain")
        git(root, "config", "--local", "core.hooksPath", ".githooks")
        require(hooks_path(root) == local, "repository hook installation did not take effect")
    return {"mode": "handoff", "direct_publish": False}


def snapshot(root, env=None):
    require(not git(root, "ls-files", "-u", "-z", env=env), "unresolved index")
    args = ("--cached", "--raw", "--no-abbrev", "--no-renames", "--no-ext-diff",
            "--no-textconv", "--ignore-submodules=none", "-z", "HEAD", "--", ".")
    changes = git(root, "diff", "--ita-invisible-in-index", *args, env=env)
    require(changes and changes == git(root, "diff", "--ita-visible-in-index", *args, env=env),
            "stage each intended file fully; empty or intent-to-add index")
    base = oid(root, "HEAD")
    tree = git(root, "write-tree", env=env).decode("ascii").strip()
    return {"base": base, "tree": tree,
            "stage": hashlib.sha256(b"agent-staged-v3\0" + changes).hexdigest()}


def export(root, output, *, reuse=False):
    status = setup(root)
    require(status["mode"] == "handoff", "use the active managed review router")
    before = snapshot(root)
    require(before["base"] == oid(root, "refs/remotes/origin/main"), "refresh main before handoff")
    git(root, "diff", "--cached", "--check")
    content = git(root, "diff", "--cached", "--binary", "--full-index", "--no-renames",
                  "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "HEAD", "--", ".")
    require(snapshot(root) == before, "index changed during export")
    require(not output.resolve().is_relative_to(root), "save the private patch outside the checkout")
    if reuse and output.exists():
        require(output.is_file() and not output.is_symlink() and output.read_bytes() == content,
                "previous handoff changed; preserve and inspect it")
    else:
        with os.fdopen(os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
            stream.write(content)
    return {**before, "sha256": hashlib.sha256(content).hexdigest(), "bytes": len(content),
            "state": "REVIEW_REQUIRED"}


def handoff(root):
    """Block direct commits and leave a private, repeatable handoff on this machine."""
    request = snapshot(root)
    cache = Path.home() / ".cache" / "crawl-cars-handoff"
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    require(cache.resolve() == cache and cache.stat().st_uid == os.getuid()
            and not cache.stat().st_mode & 0o077, "unsafe cloud handoff directory")
    target = cache / (request["base"] + "-" + request["stage"] + ".patch")
    result = export(root, target, reuse=True)
    require(request == {k: result[k] for k in request}, "handoff changed; inspect before transfer")
    return {**result, "patch": str(target)}


def receive(root, path, sha256, base, tree, stage):
    binding = authority(root)
    require(oid(root, "HEAD") == base == oid(root, "refs/remotes/origin/main")
            and git(root, "ls-remote", "--exit-code", "origin", "refs/heads/main").split()[0].decode() == base,
            "stale handoff; rebase at the source and export again")
    require(not git(root, "status", "--porcelain", "--untracked-files=all"),
            "use a clean, isolated managed checkout")
    require(path.is_file() and not path.is_symlink(), "expected a regular private patch")
    content = path.read_bytes()
    require(content and hashlib.sha256(content).hexdigest() == sha256, "wrong patch digest")
    # Validate against a disposable index before touching the live worktree.
    with tempfile.TemporaryDirectory(prefix="cars-index-") as tmp:
        env = {**os.environ, "GIT_INDEX_FILE": str(Path(tmp) / "index")}
        git(root, "read-tree", base, env=env)
        git(root, "apply", "--cached", "--binary", "--whitespace=error", "-", env=env, data=content)
        require(snapshot(root, env=env) == {"base": base, "tree": tree, "stage": stage},
                "result tree or staged digest differs from the sender")
        require(not git(root, "diff", "--cached", "--check", env=env), "whitespace error")
    require(oid(root, "HEAD") == base and not git(root, "status", "--porcelain"),
            "checkout changed during receipt")
    git(root, "apply", "--index", "--binary", "--whitespace=error", "-", data=content)
    result = snapshot(root)
    require(result == {"base":base, "tree":tree, "stage":stage},
            "staging differs; preserve the index and stop without approval")
    require(authority(root) == binding, "review authority changed")
    return {**result, "authority": binding, "state": "REVIEW_REQUIRED"}


def run_router(command, root):
    """Explicitly relay both streams even when the parent has no Windows console."""
    result = subprocess.run(command, cwd=root, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, check=False)
    if result.stdout:
        sys.stdout.buffer.write(result.stdout)
        sys.stdout.buffer.flush()
    require(result.returncode == 0, "independent review did not complete")


def review(root, evidence, goal, output):
    """Submit from a managed Codex session; the installed router authenticates the actor."""
    binding = authority(root)
    prior = snapshot(root)
    require(prior["base"] == oid(root, "refs/remotes/origin/main"), "candidate needs rebase")
    require(evidence.is_file() and not evidence.resolve().is_relative_to(root),
            "use the managed session evidence outside this repository")
    require(not output.resolve().is_relative_to(root) and not os.path.lexists(output),
            "choose a fresh private result file outside this repository")
    require(goal.strip(), "provide the task and acceptance criteria")
    scripts = real_managed_path((".memgate", "governance", "scripts"), expect_dir=True)
    real_managed_path((".memgate", "governance", "scripts", "review_gate.py"), expect_dir=False)
    real_managed_path((".memgate", "governance", "scripts", "review_router.py"), expect_dir=False)
    # Use an isolated interpreter. Never import a gate or package from the submitted checkout.
    identity = subprocess.run(
        [sys.executable, "-I", "-B", "-c",
         "import json,sys; from pathlib import Path; sys.path.insert(0,sys.argv[1]); "
         "import review_gate as g; "
         "m=g.main_evidence_identity(json.loads(Path(sys.argv[2]).read_bytes()),Path(sys.argv[3])); "
         "print(json.dumps([m['tool'],m['provider_id'],m['model_id'],m['native_effort']]))",
         str(scripts), str(evidence.resolve()), str(root)], cwd=root,
        capture_output=True, timeout=150, check=True)
    tool, provider, model, effort = json.loads(identity.stdout)
    # This handoff originated in Codex. Never count another OpenAI reviewer
    # by moving the submission to a different controller family.
    require(tool == "codex" and provider in ("openai", "openai-codex") and model and effort,
            "use a verified Codex controller for this Codex handoff")
    require(snapshot(root) == prior and authority(root) == binding, "candidate or authority changed")
    run_router(
        [sys.executable, "-B", str(scripts / "review_router.py"),
         "--diff-repo", str(root), "--main-family", "openai",
         "--main-model", f"{provider}/{model}", "--main-effort", effort,
         "--main-evidence", str(evidence.resolve()), "--goal", goal,
         "--max-tokens", "32000", "--output", str(output.resolve())],
        root)
    require(snapshot(root) == prior and authority(root) == binding,
            "candidate or authority changed during review")
    return {**prior, "state": "ROUTER_RETURNED", "commit_hook_required": True}


def confirm(root, revision, base, tree):
    require(re.fullmatch("[0-9a-f]{40}", revision), "expected exact published revision")
    git(root, "fetch", "--no-tags", "origin", "refs/heads/main")
    require(oid(root, "FETCH_HEAD") == revision == git(
        root, "ls-remote", "--exit-code", "origin", "refs/heads/main").decode().split()[0],
        "remote main moved or candidate is not published")
    require(git(root, "show", "-s", "--format=%P", revision).decode().strip() == base
            and oid(root, revision + "^{tree}") == tree, "published parent or tree differs")
    return {"state": "REMOTE_TREE_MATCH", "commit": revision, "tree": tree}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    actions = p.add_subparsers(dest="action", required=True)
    for name in ("setup", "status", "require-managed", "handoff"):
        actions.add_parser(name)
    actions.add_parser("export").add_argument("path", type=Path)
    take = actions.add_parser("receive")
    take.add_argument("path", type=Path)
    take.add_argument("--sha256", required=True)
    take.add_argument("--stage", required=True)
    submit = actions.add_parser("review")
    submit.add_argument("--main-evidence", required=True, type=Path)
    submit.add_argument("--goal", required=True)
    submit.add_argument("--output", required=True, type=Path)
    verify = actions.add_parser("confirm")
    verify.add_argument("--commit", required=True)
    for child in (take, verify):
        child.add_argument("--base", required=True)
        child.add_argument("--tree", required=True)
    args = p.parse_args()
    root = Path(__file__).resolve().parents[1]
    try:
        require(Path(os.fsdecode(git(root, "rev-parse", "--show-toplevel").strip())).resolve() == root,
                "not the repository root")
        if args.action in ("setup", "status"):
            result = setup(root, install=args.action == "setup")
        elif args.action == "handoff":
            result = handoff(root)
        elif args.action == "require-managed":
            result = {"authority": authority(root)}
        elif args.action == "export":
            result = export(root, args.path)
        elif args.action == "review":
            result = review(root, args.main_evidence, args.goal, args.output)
        elif args.action == "receive":
            result = receive(root, args.path, args.sha256, args.base, args.tree, args.stage)
        else:
            result = confirm(root, args.commit, args.base, args.tree)
        print(json.dumps(result, sort_keys=True))
    except (MeshError, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f"MESH_REVIEW_BLOCKED: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())