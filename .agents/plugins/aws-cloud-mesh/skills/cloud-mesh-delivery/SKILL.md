---
name: cloud-mesh-delivery
description: Submit staged changes from a cloud session to the 24/7 AWS Cloud-Mesh Gateway for live black-box review and managed publishing to the default branch.
---

# Cloud-Mesh Delivery Procedure

Use this skill whenever you finish editing and testing an owned non-fork `Fatty911` repository inside a cloud sandbox (Antigravity Remote Agents, Codex Cloud, etc.).

## Option A: Via MCP (`aws-cloud-mesh`, Recommended for Antigravity Cloud)

1. Stage approved files explicitly (`git add -- path/to/file1 path/to/file2`) — never use `git add -N` (intent-to-add).
2. From the repository root (`cd "$(git rev-parse --show-toplevel)"`), verify there are no unresolved or intent-to-add index entries and print a single JSON object containing `repo`, `base`, `tree`, `patch_sha256`, and `patch_b64` so you can pass those exact values into the MCP tool arguments:
   ```sh
   set -euo pipefail
   cd "$(git rev-parse --show-toplevel)"
   test -z "$(git ls-files -u)"
   git diff --cached --check
   ! git diff --cached --quiet
   RAW_ARGS="--cached --raw --no-abbrev --no-renames --no-ext-diff --no-textconv --ignore-submodules=none -z HEAD -- ."
   # Reject intent-to-add (git add -N) entries so empty placeholder blobs cannot be submitted.
   cmp -s <(git diff --ita-invisible-in-index $RAW_ARGS) <(git diff --ita-visible-in-index $RAW_ARGS)
   REPO="$(basename -s .git "$(git remote get-url origin)")"
   BASE="$(git rev-parse HEAD)"
   TREE="$(git write-tree)"
   PATCH_FILE="$(mktemp)"
   trap 'rm -f "$PATCH_FILE"' EXIT
   git diff --cached --binary --full-index --no-renames --no-ext-diff --no-textconv --ignore-submodules=none HEAD -- . > "$PATCH_FILE"
   python3 -I -B - "$REPO" "$BASE" "$TREE" "$PATCH_FILE" <<'PY'
   import base64, hashlib, json, sys
   from pathlib import Path
   repo, base, tree, patch_p = sys.argv[1:]
   raw = Path(patch_p).read_bytes()
   print(json.dumps({
       "repo": repo,
       "base": base,
       "tree": tree,
       "patch_sha256": hashlib.sha256(raw).hexdigest(),
       "patch_b64": base64.b64encode(raw).decode("ascii"),
   }))
   PY
   ```
3. Optionally call `cloud_mesh_policy` to inspect the active leaderboard snapshot date and owned repository eligibility.
4. Call `cloud_mesh_review` with `repo`, `goal`, exact `author_tool`, exact `author_model` (`provider/model`), exact `author_effort`, `base`, `tree`, `patch_b64`, `patch_sha256`, and `wait_seconds: 15`. The gateway validates tool/family scope against the authenticated bearer token.
5. Poll `cloud_mesh_job_status` while `status` is `QUEUED`, `PENDING`, or `RUNNING`. If `REVIEW_FAIL`, inspect `feedback`, fix the issues, re-run tests, re-stage, and resubmit.
6. Once `status == "REVIEW_PASS"`, verify `tree` matches your staged `TREE`, then call `cloud_mesh_publish` with `job_id`, `diff_sha256`, and `commit_message`. Report the returned `commit_sha`, `tree_sha`, and GitHub Actions `runs` links.

## Option B: Self-Contained Direct REST API (CLI-Only Sessions Such As Codex Cloud)

Never pipe remote code into `python3` or `sh`, and always run `python3 -I -B` so repository files cannot shadow standard library modules. Stage approved files fully (`git add -- file1 file2`, no `git add -N`), then run this single self-contained flow with `CLOUD_MESH_TOKEN`, `AUTHOR_TOOL`, `MODEL`, `EFFORT`, `GOAL`, and `COMMIT_MSG` explicitly provided to match the real active cloud session (never hardcode fallback controller identities):

```sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
test -z "$(git ls-files -u)"
git diff --cached --check
! git diff --cached --quiet
RAW_ARGS="--cached --raw --no-abbrev --no-renames --no-ext-diff --no-textconv --ignore-submodules=none -z HEAD -- ."
cmp -s <(git diff --ita-invisible-in-index $RAW_ARGS) <(git diff --ita-visible-in-index $RAW_ARGS)

REPO="$(basename -s .git "$(git remote get-url origin)")"
BASE="$(git rev-parse HEAD)"
TREE="$(git write-tree)"
: "${AUTHOR_TOOL:?set AUTHOR_TOOL to the actual cloud harness (e.g. codex)}"
: "${MODEL:?set MODEL to the actual controller provider/model}"
: "${EFFORT:?set EFFORT to the actual controller reasoning effort}"
: "${GOAL:?set GOAL describing the change and acceptance criteria}"
: "${COMMIT_MSG:?set COMMIT_MSG for the managed commit}"
: "${CLOUD_MESH_TOKEN:?set CLOUD_MESH_TOKEN}"

PATCH_FILE="$(mktemp)"
PAYLOAD_FILE="$(mktemp)"
RESP_FILE="$(mktemp)"
PUB_FILE="$(mktemp)"
trap 'rm -f "$PATCH_FILE" "$PAYLOAD_FILE" "$RESP_FILE" "$PUB_FILE"' EXIT

git diff --cached --binary --full-index --no-renames --no-ext-diff --no-textconv --ignore-submodules=none HEAD -- . > "$PATCH_FILE"

python3 -I -B - "$REPO" "$GOAL" "$AUTHOR_TOOL" "$MODEL" "$EFFORT" "$BASE" "$TREE" "$PATCH_FILE" "$PAYLOAD_FILE" <<'PY'
import base64, hashlib, json, sys
from pathlib import Path
repo, goal, tool, model, effort, base, tree, patch_p, out_p = sys.argv[1:]
raw = Path(patch_p).read_bytes()
Path(out_p).write_text(json.dumps({
    "repo": repo, "goal": goal,
    "author_tool": tool, "author_model": model, "author_effort": effort,
    "base": base, "tree": tree,
    "patch_b64": base64.b64encode(raw).decode("ascii"),
    "patch_sha256": hashlib.sha256(raw).hexdigest(),
    "wait_seconds": 15,
}), encoding="utf-8")
PY

curl -fsS -X POST https://aws.jiucai.eu.org/cloud-mesh/v1/review \
  -H "Authorization: Bearer ${CLOUD_MESH_TOKEN}" \
  -H "Content-Type: application/json" \
  --data-binary "@${PAYLOAD_FILE}" > "$RESP_FILE"

JOB_ID="$(python3 -I -B -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["job_id"])' "$RESP_FILE")"

while true; do
  curl -fsS "https://aws.jiucai.eu.org/cloud-mesh/v1/jobs/${JOB_ID}" \
    -H "Authorization: Bearer ${CLOUD_MESH_TOKEN}" > "$RESP_FILE"
  STATUS="$(python3 -I -B -c 'import json,sys; print(json.load(open(sys.argv[1], encoding="utf-8"))["status"])' "$RESP_FILE")"
  case "$STATUS" in
    QUEUED|PENDING|RUNNING) sleep 10 ;;
    *) break ;;
  esac
done

if [ "$STATUS" != "REVIEW_PASS" ]; then
  cat "$RESP_FILE" >&2
  exit 1
fi

DIFF_SHA256="$(python3 -I -B - "$RESP_FILE" "$TREE" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
if data.get("tree") != sys.argv[2]:
    raise SystemExit("gateway reviewed tree does not match local staged tree")
diff_sha = str(data.get("diff_sha256") or "")
if len(diff_sha) != 64:
    raise SystemExit("gateway response missing valid diff_sha256")
print(diff_sha)
PY
)"

python3 -I -B - "$JOB_ID" "$DIFF_SHA256" "$COMMIT_MSG" "$PUB_FILE" <<'PY'
import json, sys
from pathlib import Path
job_id, diff_sha, msg, out_p = sys.argv[1:]
Path(out_p).write_text(json.dumps({
    "job_id": job_id, "diff_sha256": diff_sha, "commit_message": msg,
}), encoding="utf-8")
PY

curl -fsS -X POST https://aws.jiucai.eu.org/cloud-mesh/v1/publish \
  -H "Authorization: Bearer ${CLOUD_MESH_TOKEN}" \
  -H "Content-Type: application/json" \
  --data-binary "@${PUB_FILE}"
```

If the gateway returns `STALE_BASE` or `REMOTE_MOVED`, fetch/rebase onto the latest default branch, re-test, and re-submit review.
