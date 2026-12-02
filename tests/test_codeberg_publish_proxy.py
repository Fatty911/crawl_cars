"""Codeberg CI authenticates the configured SSH origin without ambient trust."""

from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]


def codeberg_steps():
    data = yaml.safe_load((ROOT / ".github/workflows/codeberg-pages.yml").read_bytes())
    return {step.get("name"): step for step in data["jobs"]["publish"]["steps"]}


def test_codeberg_push_uses_pinned_host_and_scoped_key():
    script = codeberg_steps()["Update the existing Codeberg Pages branch"]["run"]
    ssh = next(line for line in script.splitlines() if line.startswith("export GIT_SSH_COMMAND="))
    assert "ssh -F /dev/null" in ssh
    assert "StrictHostKeyChecking=yes" in ssh and "IdentitiesOnly=yes" in ssh and "BatchMode=yes" in ssh
    assert "GlobalKnownHostsFile=/dev/null" in ssh and ".github/codeberg-pages-known-hosts" in ssh
    assert "HostKeyAlgorithms=ssh-ed25519" in ssh
    assert "ProxyCommand" not in ssh and "ProxyJump" not in ssh
    entries = (ROOT / ".github/codeberg-pages-known-hosts").read_text().splitlines()
    assert any(line.startswith("codeberg.org ssh-ed25519 ") for line in entries)
    assert script.index('chmod 600 "$ssh_key"') < script.index('ssh-keygen -y') < script.index("git clone")
    assert script.index("unset CODEBERG_PAGES_DEPLOY_KEY") < script.index("git clone")
    assert 'rm -f -- "$ssh_key"' in script


def test_codeberg_requires_both_credentials_and_has_no_alternate_push_host():
    steps = codeberg_steps()
    check = steps["Check Codeberg publishing credentials"]
    assert check["run"].strip().endswith('test -n "$CODEBERG_PAGES_DEPLOY_KEY" && test -n "$CODEBERG_COMMIT_EMAIL"')
    publish = steps["Update the existing Codeberg Pages branch"]
    assert "if" not in publish and publish.get("continue-on-error") is not True
    assert "ssh://git@codeberg.org/xuerui911/crawl-cars.git" in publish["run"]
    assert "push origin HEAD:refs/heads/pages" in publish["run"]
    assert "--force" not in publish["run"]
