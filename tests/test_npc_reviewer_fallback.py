"""CNB source PRs have a separate reviewer. Raw acceptance must not run agents."""

from __future__ import annotations

import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[1]
TEXT = (ROOT / ".cnb.yml").read_text(encoding="utf-8").replace("\r", "")


def test_implementer_and_cross_reviewer_are_different_families():
    assert "model: deepseek-v4.1-flash" in TEXT, "实现阶段模型已变更，请同步复核本守卫"
    assert "model: glm-5.3-flash" in TEXT, "独立家族评审阶段被移除（同族自审）"


def test_pr_review_is_not_same_family_self_review():
    """NPC-PR审查 目前与实现者同为 deepseek 家族，构成同族自审。
    负责人要求评审为 glm-5.3-flash，且额度耗尽时才降级到 deepseek 家族。"""
    start = TEXT.index("name: NPC-PR审查")
    block = TEXT[start:start + 1500]
    assert "model: glm-5.3-flash" in block, (
        "NPC-PR审查 仍是同族自审（当前模型："
        + (re.search(r"model: (\S+)", block).group(1) if re.search(r"model: (\S+)", block) else "无")
        + "）；负责人要求评审用 glm-5.3-flash，只有额度耗尽才降级到 deepseek 家族"
    )


def _pr():
    import yaml
    doc = yaml.safe_load(TEXT)
    review, = [s for s in doc["main"]["pull_request"][0]["stages"] if s.get("type") == "npc:go"]
    return review


def test_glm_cross_review_has_enough_turns():
    review = _pr()
    assert review["options"]["maxTurns"] >= 100
    assert review["timeout"] == "30m"


def test_quota_reserve_still_blocks_insufficient_and_paid_capacity():
    from scripts.check_npc_free_quota import evaluate_quota
    for used, reason in [(100000, "FREE_QUOTA_EXHAUSTED"), (50001, "FREE_BUDGET_INSUFFICIENT")]:
        state = evaluate_quota({"credit_in_milli": {"free": 100000, "total": 100000}},
                               {"credit_in_milli": used, "freeze_credit_in_milli": 0}, {},
                               reserve_milli=50000, unpaid_budget_confirmed=True)
        assert state["reason"] == reason and not state["npc_allowed"]


def test_pr_review_cannot_publish_or_be_its_own_approval():
    prompt = _pr()["options"]["systemPrompt"]
    assert "PASS" in prompt and "FAIL" in prompt
    assert "只读" in prompt and "不得修改" in prompt
    assert "不能替代" in prompt


def test_reviewer_cannot_be_satisfied_by_editing_assertions():
    import yaml
    from scripts.finalize_npc_repair import allowed_path
    guard = yaml.safe_load(TEXT)["main"]["push"][0]["failStages"][1]
    assert "禁止修改 tests/" in guard["options"]["systemPrompt"]
    for path in ("tests/test_safety.py", "scripts/test_guard.py", "AGENTS.md"):
        assert not allowed_path(path)
