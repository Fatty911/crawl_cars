#!/usr/bin/env python3
"""Hand a staged cloud candidate to a managed reviewer without moving any logins.

This program never issues votes. The receiving checkout must pass the installed
authority and the normal commit hooks. A transport hash is not an approval.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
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


REPO = "Fatty911/crawl_cars"
GATEWAY = "https://aws.jiucai.eu.org/cloud-mesh/v1/"
PUBLIC_HEAD = "https://api.github.com/repos/" + REPO + "/commits/main"


ACTIONS_URL = "https://api.github.com/repos/" + REPO + "/actions/runs?event=push&branch=main&per_page=100&head_sha="


def exchange(url, credential=None, payload=None):
    import urllib.request

    class FixedOrigin(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            return None

    if credential:
        require(re.fullmatch(re.escape(GATEWAY) + r"(?:policy|review|jobs/[a-f0-9]{24}|publish)", url),
                "unexpected gateway URL")
    else:
        actions = re.fullmatch(re.escape(ACTIONS_URL) + "[0-9a-f]{40}", url)
        require((url == PUBLIC_HEAD or actions) and payload is None, "unexpected remote check")
    body = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=body, headers={"Accept": "application/json",
                                                           "Content-Type": "application/json"})
    if credential:
        request.add_unredirected_header("Authorization", "Bearer " + credential)
    try:
        with urllib.request.build_opener(FixedOrigin()).open(request, timeout=90) as reply:
            require(reply.geturl() == url, "unexpected response origin")
            raw = reply.read(2**20+1)
            require(len(raw) <= 2**20, "response too large")
            obj = json.loads(raw)
            require(isinstance(obj, dict), "unexpected response")
            return obj
    except (OSError, ValueError, RecursionError, http.client.HTTPException) as error:
        status = getattr(error, "code", None)
        raise MeshError("request failed or uncertain; check existing job before retrying"
                        + (f" (HTTP {status})" if type(status) is int else "")) from None


def cloud_policy(credential):
    require(credential, "configure the domain-restricted CLOUD_MESH_TOKEN network secret")
    obj = exchange(GATEWAY + "policy", credential)
    require(obj.get("service") == "cloud-mesh-gateway" and obj.get("harness") == "codex-cloud"
            and obj.get("allow_publish") is True and obj.get("allowed_tools") == ["codex"]
            and obj.get("allowed_families") == ["openai"], "wrong gateway role or permissions")
    return {"state": "GATEWAY_READY", "repository_admission": "not_yet_verified"}


def check_job(job, candidate, model, effort, expected_id=None):
    job_id = job.get("job_id")
    require(isinstance(job_id, str) and re.fullmatch(r"[0-9a-f]{24}", job_id)
            and (expected_id is None or expected_id == job_id), "unexpected job")
    expected = {**candidate, "diff_sha256": candidate["stage"], "repo_full_name": REPO,
                "branch": "main", "author_tool": "codex", "author_family": "openai",
                "author_model_key": model, "author_effort": effort}
    require(all(job.get(key) == value for key, value in expected.items()), "job identity or candidate drift")
    return job_id


def push_checks(revision):
    # A repeated read never submits a second job. A missing or truncated result
    # cannot establish success, even if the repository currently has a green badge.
    require(isinstance(revision, str) and re.fullmatch("[0-9a-f]{40}", revision), "invalid commit")
    try:
        data = exchange(ACTIONS_URL + revision)
    except MeshError:
        return "unavailable"
    rows = data.get("workflow_runs")
    if (not isinstance(rows, list) or type(data.get("total_count")) is not int
            or len(rows) != data["total_count"] or len(rows) > 100):
        return "unverified"
    seen = set()
    waiting = False
    for row in rows:
        if (not isinstance(row, dict) or row.get("head_sha") != revision
                or row.get("event") != "push" or row.get("head_branch") != "main"
                or not isinstance(row.get("path"), str)):
            return "unverified"
        seen.add(row["path"])
        if row.get("status") != "completed":
            waiting = True
        elif row.get("conclusion") != "success":
            return "not_successful"
    required = {".github/workflows/ci.yml", ".github/workflows/markdown-privacy.yml"}
    return "pending" if waiting or not required.issubset(seen) else "observed_success"


def confirm_cloud(revision, candidate):
    require(isinstance(revision, str) and re.fullmatch("[0-9a-f]{40}", revision), "invalid commit")
    remote = exchange(PUBLIC_HEAD)
    require(remote.get("sha") == revision and
            [row.get("sha") for row in remote.get("parents", [])] == [candidate["base"]] and
            remote.get("commit", {}).get("tree", {}).get("sha") == candidate["tree"],
            "independent GitHub readback failed; keep job for reconciliation")
    return {"state": "REMOTE_TREE_MATCH", "commit": revision, "ci": push_checks(revision),
            "actions": "https://github.com/" + REPO + "/actions"}


def reserve(path, data):
    require(not os.path.lexists(path), "previous intent exists; reconcile it, do not resubmit")
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as stream:
        stream.write(json.dumps(data, sort_keys=True).encode())
        stream.flush()
        os.fsync(stream.fileno())
    if os.name != "posix":
        return
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def cloud_tests(root):
    for cmd in ([sys.executable, "-m", "pytest", "tests"],
                ["node", "--test", "tests/pages_ui.test.js", "tests/oem_edge.test.mjs"]):
        require(subprocess.run(cmd, cwd=root, timeout=1800, check=False).returncode == 0,
                "cloud tests failed")


def private_job_dir(root, candidate):
    require(os.name == 'posix', 'Codex Cloud requires a private POSIX home')
    state = Path.home() / ".local/state/codex-mesh" / candidate["stage"]
    require(state.resolve() == state and not state.is_relative_to(root), "unsafe job directory")
    state.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = state.stat()
    require(info.st_uid == os.getuid() and not info.st_mode & 0o077, "private job directory required")
    return state


def deliver_cloud(root, options, credential):
    import base64
    import time

    require(setup(root)["mode"] == "handoff", "keep local managed review and hooks")
    require(re.fullmatch(r"openai/gpt-[a-zA-Z0-9.-]+", options.model)
            and re.fullmatch(r"[a-z]{2,15}", options.effort), "use the real native Codex identity")
    require(0 < len(options.goal.strip()) <= 4000 and 0 < len(options.message.strip()) <= 500,
            "a non-secret review goal and commit message are required")
    cloud_policy(credential)
    candidate = snapshot(root)
    require(candidate["stage"] == options.stage, "different handoff")
    state = private_job_dir(root, candidate)
    job_file = state / "job.json"
    expected = {**candidate, "model": options.model, "effort": options.effort,
                "purpose": hashlib.sha256(json.dumps([options.goal, options.message]).encode()).hexdigest()}

    def clean():
        require(not git(root, "diff", "--name-only")
                and not git(root, "ls-files", "--others", "--exclude-standard"),
                "unstaged or unknown files in candidate")
        require(snapshot(root) == candidate, "staged snapshot changed")

    def validate(job, job_id=None):
        return check_job(job, candidate, options.model, options.effort, job_id)

    if job_file.exists():
        require(job_file.resolve() == job_file and job_file.stat().st_size <= 2048,
                "invalid job record")
        saved = json.loads(job_file.read_bytes())
        job_id = saved.pop("job_id")
        require(saved == expected and re.fullmatch(r"[a-f0-9]{24}", job_id), "different pending intent")
    else:
        require(not os.path.lexists(state / "request.json"), "submission unacknowledged; reconcile first")
        clean()
        for path in git(root, "diff", "--cached", "--no-renames", "--name-only", "-z", "HEAD").split(b"\0"):
            require(not re.search(rb"(?i)(^|/)(\.env($|\.)|secrets?(/|$)|auth\.json$|.*\.(pem|pfx|key)$)", path),
                    "sensitive path requires separate private review")
        require(exchange(PUBLIC_HEAD).get("sha") == candidate["base"], "update to current GitHub main")
        cloud_tests(root)
        clean()
        with tempfile.TemporaryDirectory(dir=state) as private:
            path = Path(private) / "approved.patch"
            manifest = export(root, path)
            require(all(manifest[k] == v for k, v in candidate.items()), "handoff changed")
            require(0 < path.stat().st_size <= 5 * 1024 * 1024, "patch size outside gateway limit")
            patch = path.read_bytes()
        require(hashlib.sha256(patch).hexdigest() == manifest["sha256"], "private patch changed")
        reserve(state / "request.json", expected)
        job = exchange(GATEWAY + "review", credential, {
            **candidate, "repo": REPO, "goal": options.goal, "author_tool": "codex",
            "author_model": options.model, "author_effort": options.effort,
            "patch_b64": base64.b64encode(patch).decode("ascii"),
            "patch_sha256": manifest["sha256"], "wait_seconds": 0,
        })
        job_id = validate(job)
        reserve(job_file, {**expected, "job_id": job_id})
    print(json.dumps({"job_id": job_id, "stage": candidate["stage"]}), flush=True)
    deadline = time.monotonic() + 1800
    while True:
        job = exchange(GATEWAY + "jobs/" + job_id, credential)
        validate(job, job_id)
        status = job.get("status")
        if status == "PUBLISHED":
            publication = job.get("publish") or {}
            require(publication.get("tree_sha") == candidate["tree"] and
                    publication.get("branch") == "main", "gateway publication mismatch")
            return confirm_cloud(publication.get("commit_sha"), candidate)
        if status == "REVIEW_PASS" and not os.path.lexists(state / "publish.json"):
            clean()
            require(exchange(PUBLIC_HEAD).get("sha") == candidate["base"], "main advanced since review")
            clean()
            reserve(state / "publish.json", {"job_id": job_id, **expected})
            result = exchange(GATEWAY + "publish", credential, {
                "job_id": job_id, "diff_sha256": candidate["stage"], "commit_message": options.message})
            validate(result, job_id)
            continue
        require(status in ("RUNNING", "PUBLISHING", "REVIEW_PASS"),
                "gateway did not confirm completion; inspect the original job")
        require(time.monotonic() < deadline, "job pending; rerun the same command to check status")
        time.sleep(8)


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
    actions.add_parser("cloud-check")
    delivery = actions.add_parser("cloud-deliver")
    for field in ("model", "effort", "stage", "goal", "message"):
        delivery.add_argument("--" + field, required=True)
    args = p.parse_args()
    credential = os.environ.pop("CLOUD_MESH_TOKEN", None)
    root = Path(__file__).resolve().parents[1]
    try:
        require(Path(os.fsdecode(git(root, "rev-parse", "--show-toplevel").strip())).resolve() == root,
                "not the repository root")
        if args.action in ("setup", "status"):
            result = setup(root, install=args.action == "setup")
        elif args.action == "cloud-check":
            result = cloud_policy(credential)
        elif args.action == "cloud-deliver":
            result = deliver_cloud(root, args, credential)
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