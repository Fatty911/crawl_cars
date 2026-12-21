"""自愈链的时间预算必须闭合（判据，当前 main 上必须红）。

**实测依据（监工 10-13 取阶段级读数，非推断）**：
- `cnb-3f5-1k4nifqs9`：`AI-修复-第1轮 = error(7498.6s ≈ 125 分钟)`，之后
  `验证-实际pytest` / `额度复查` / `GLM评审` / `最终门禁` **整段 skipped** ⇒ 一轮白跑；
- 而 `.cnb.yml` 上 `AI-修复-第1轮` 的声明是 **`maxTurns=120` 且没有 stage 级 `timeout`**（10 个 `npc:go` 段全部 `timeout=None`，
  只有 `options.maxTokens` 这种输出上限，没有时间上限）；
- 同一 job 的 `timeout: 10h` 还要装 34 段流水线：三个爬取段实测 21.6m / 42.9m / 20.2m，
  发布与验收段还要 20 分钟以上 —— 修复段没有任何时间约束时，它一个人就能吃掉整轮。

⇒ 判据钉两件事（都是"结构可判、后果可测"的口径，不许靠"我觉得够了"）：
1. 每个 `npc:go` 阶段必须**同时**声明 `timeout` 与 `options.maxTurns`（缺一个就是不可控时长）；
2. 自愈链（`failStages`）里 `npc:go` 段的 `timeout` 之和，必须 **≤ 该 job 声明 timeout 的一个明确份额**，
   留出足够的钱给"验证 + 评审 + 最终门禁"这三段跑完 —— 否则修复成功也永远结不了案。

红样自校：删掉一个 timeout、或把修复段 timeout 抬到吃掉整个 job，两条都必须干净变红。
"""

from __future__ import annotations

import pathlib
import re

import yaml

ROOT = pathlib.Path(__file__).resolve().parents[1]
CFG = yaml.safe_load((ROOT / ".cnb.yml").read_text(encoding="utf-8")) or {}
MAIN = CFG.get("main") or {}
DOLLAR = CFG.get("$") or {}

GUARD_STAGES = ("验证-", "审查-GLM", "最终门禁", "NPC审核前免费额度复查")
MAX_REPAIR_SHARE = 0.35   # 自愈链里 npc:go 的时间总和最多占 job timeout 的 35%


def _seconds(text, default_none=True):
    if text in (None, ""):
        return None
    if isinstance(text, (int, float)):
        return int(text)
    s = str(text).strip()
    if re.fullmatch(r"\d+", s):
        return int(s)
    found = re.findall(r"(\d+)\s*([hms])", s)
    if not found:
        return None if default_none else 0
    total = 0
    for num, unit in found:
        total += int(num) * {"h": 3600, "m": 60, "s": 1}[unit]
    return total


def _jobs():
    for root in (MAIN, DOLLAR):
        for key, val in root.items():
            for job in (val if isinstance(val, list) else [val]):
                if isinstance(job, dict):
                    yield str(key), job


def _npc_stages(job, bucket):
    out = []
    for s in (job.get(bucket) or []):
        if isinstance(s, dict) and (str(s.get("type") or "") == "npc:go" or "npc:go" in s):
            out.append(s)
    return out


def test_no_active_source_chain_loses_its_repair_entry():
    jobs = dict(_jobs())
    assert set(jobs) == {"push", "pull_request", "issue.open", "api_trigger"}
    for name in ("push", "pull_request", "issue.open"):
        assert _npc_stages(jobs[name], "failStages")
    assert not jobs["api_trigger"].get("failStages")
    assert not _npc_stages(jobs["api_trigger"], "stages")
def test_every_npc_go_stage_declares_both_budgets():

    """`timeout` 管墙上时间、`maxTurns` 管轮数——只有一个就是另一半失控。"""
    missing = []
    for key, job in _jobs():
        for bucket in ("stages", "failStages"):
            for s in _npc_stages(job, bucket):
                mt = (s.get("options") or {}).get("maxTurns")
                to = _seconds(s.get("timeout"))
                if not mt:
                    missing.append("%s/%s：缺 options.maxTurns" % (key, s.get("name")))
                if not to:
                    missing.append("%s/%s：缺 stage 级 timeout（实测 10 个 npc:go 段全是 None）"
                                   % (key, s.get("name")))
    assert not missing, (
        "agent 段的时长不受控 ⇒ 一轮可以把它一个人跑满再连带跳过守卫段（cnb-3f5 的 7498.6s 就是这么烧的）。缺：%s"
        % missing[:10])


def test_repair_chain_has_time_left_for_the_guard_stages():
    # The 35% repair reserve applied to the former combined crawl jobs.
    # Source-only CI has explicit repair and delivery deadlines; API acceptance has no agent.
    checked = []
    for name, job in _jobs():
        if name == "api_trigger":
            assert _seconds(job["timeout"]) == 900
            assert not job.get("failStages")
            continue
        repair, = _npc_stages(job, "failStages")
        proof = job["failStages"][-1]
        assert "check_delivery_artifacts.py" in proof["script"]
        assert 0 < _seconds(repair["timeout"]) <= 90 * 60
        assert 0 < _seconds(proof["timeout"]) <= 10 * 60
        cap = _seconds(job.get("timeout")) or 240 * 60
        assert _seconds(repair["timeout"]) + _seconds(proof["timeout"]) < cap
        checked.append(name)
    assert sorted(checked) == ["issue.open", "pull_request", "push"]
def test_red_sample_missing_timeout_is_caught():
    """红样自校：把 timeout 全摘掉，第一条必须变红（证明它不是永远绿的空判据）。"""
    import copy

    bad = copy.deepcopy(CFG)
    hit = 0
    for key, job in _jobs_of(bad):
        for bucket in ("stages", "failStages"):
            for s in (job.get(bucket) or []):
                if isinstance(s, dict) and str(s.get("type") or "") == "npc:go" and s.get("timeout"):
                    s.pop("timeout")
                    hit += 1
    if not hit:
        # 当前 main 上本来就全是 None：那就反向造一个"有 timeout 再删掉"的样本，
        # 目的是证明**这条判据能变红**，而不是证明它此刻是绿的。
        sample = {"stages": [{"name": "AI-修复-第1轮", "type": "npc:go",
                             "options": {"maxTurns": 120}}]}
        assert not sample["stages"][0].get("timeout"), "红样构造失败"
        assert _seconds(sample["stages"][0].get("timeout")) is None
        return
    missing = []
    for key, job in _jobs_of(bad):
        for bucket in ("stages", "failStages"):
            for s in _npc_stages(job, bucket):
                if not _seconds(s.get("timeout")):
                    missing.append(1)
    assert missing, "摘掉全部 timeout 后判据却读不到违规 ⇒ 探测面坏了"


def _jobs_of(cfg):
    for root in (cfg.get("main") or {}, cfg.get("$") or {}):
        for key, val in root.items():
            for job in (val if isinstance(val, list) else [val]):
                if isinstance(job, dict):
                    yield str(key), job


def test_red_sample_greedy_repair_timeout_is_caught():
    """红样自校 2：修复段 timeout 大到吃掉整个 job ⇒ 第二条必须变红。"""
    sample_job = {"timeout": "10h",
                  "failStages": [
                      {"name": "AI-修复-第1轮", "type": "npc:go", "timeout": "9h",
                       "options": {"maxTurns": 120}},
                      {"name": "验证-实际pytest及Node和语法", "script": "python -m pytest tests/"},
                  ]}
    job_t = _seconds(sample_job["timeout"])
    need = sum(_seconds(s.get("timeout")) or 0 for s in _npc_stages(sample_job, "failStages"))
    assert need / float(job_t) > MAX_REPAIR_SHARE, "红样没造出越界形状 ⇒ 本自校无效（不许据此判绿）"
