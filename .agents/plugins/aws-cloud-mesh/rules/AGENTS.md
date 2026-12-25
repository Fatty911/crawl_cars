# AWS Cloud-Mesh Delivery Rules (Cloud Sessions)

When running inside a cloud sandbox (such as Antigravity Remote Agents or Codex Cloud) without local managed Git hooks (`~/.git-hooks` / `~/.memgate/governance`), follow this delivery workflow for any owned non-fork repository under `Fatty911`:

1. **Scoped changes & verification**: Make only requested changes, run applicable syntax/unit checks, and explicitly stage approved files with `git add -- <paths>`. Confirm `git diff --cached --check` passes cleanly.
2. **Export exact binary staged patch from the repository root**: Always `cd "$(git rev-parse --show-toplevel)"` first so the diff covers the full staged index matching `git write-tree`:
   `git diff --cached --binary --full-index --no-renames --no-ext-diff --no-textconv --ignore-submodules=none HEAD -- .`
3. **Black-box review via AWS 24/7 gateway**:
   - **Antigravity cloud sessions**: Call the `aws-cloud-mesh` MCP tool `cloud_mesh_review` with the repository name, change goal, exact controller `provider/model` + `effort`, base commit SHA, tree SHA, `patch_b64`, and `patch_sha256` (SHA-256 of the raw staged patch bytes).
   - **CLI-only cloud sessions (such as Codex Cloud)**: Serialize the request JSON from the staged candidate and call the REST API directly with `curl -fsS` (`POST https://aws.jiucai.eu.org/cloud-mesh/v1/review` and `GET https://aws.jiucai.eu.org/cloud-mesh/v1/jobs/<job_id>`) using `Authorization: Bearer $CLOUD_MESH_TOKEN` — never pipe remote scripts into `python3` or `sh`.
   - Required reviewer votes are computed dynamically on AWS from the live synchronized leaderboard policy (0/1/2-vote tiers match local rules automatically).
4. **Iterate on review feedback**: If `cloud_mesh_job_status` returns `REVIEW_FAIL`, address the reviewer findings, re-test, re-stage, and submit again until `REVIEW_PASS`.
5. **Managed default-branch publish**: After `REVIEW_PASS`, read `job_id` and `diff_sha256` from the `REVIEW_PASS` gateway response and call `cloud_mesh_publish` (or `POST https://aws.jiucai.eu.org/cloud-mesh/v1/publish`) with `job_id`, `diff_sha256`, and `commit_message`. AWS performs managed `mark-review-passed`, `git commit`, `git push` to the default branch, and returns the commit SHA and GitHub Actions run links.
6. **Strict boundaries**: Never create feature branches or Pull Requests on owned non-fork repositories, never bypass hooks (`--no-verify`), and never copy personal credentials or API keys into cloud containers or repositories.
