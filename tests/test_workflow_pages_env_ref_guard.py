"""守卫：任何往 `github-pages` 环境部署的 job，在 release 事件下**求值后**必须为假。

真机事实（探针 AUTOTRIGGER-PROBE-20261021224622.txt）：
  `部署前端展示` 被 release 事件拉起 → run 39619805892，job conclusion=failure，
  **steps=[]、日志不存在**，3 秒即终态。
原因不在脚本：本仓 Pages 环境带 branch_policy（GET /repos/…/environments/github-pages
→ protection_rules=[branch_policy]，custom_branch_policies=true），而 release 事件的 run
跑在 tag ref 上（head_branch=<tag>），环境在"分配阶段"就拒绝 ⇒ 必红；
且这条红不产生 `workflow_run` 修复票（监控那条 run 的 job.if 还要求 head_branch=='main'）
⇒ 是"必红且没人修"的结构形状。

判据语义要点（第一版尺就是栽在这里）：`github.event_name != 'release' || (…)`
这种**或**式在 release 事件下仍可能为真（只要右半边对某个 tag 成立），
光查"条件里有没有 != 'release' 这个子串"会漏。所以这里把条件**当真值表达式求值**，
对 release 场景下的多个代表 tag 逐个求值；只要有一个为真就算违规。
"""
import re
from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parents[1]
WORKFLOWS = REPO / ".github" / "workflows"

# release 事件下要试的代表 tag：本链产物、CNB 干净产物、外部版本 tag、空值
RELEASE_TAGS = [
    "v1.2.3",
    "data-latest",
    "cnb-data-20261015T041723Z-cnb-6as-1k4ujn7mr",
    "cnb-data-20261015-remerged-r39617040964",
    "cnb-data-20261015-remerged-verified-r39617040964a1",
    "",
]


UNKNOWN = "qoder-guard-unknown"


class _Ctx(dict):
    """按事件给上下文；未建模/该事件下不存在的路径返回 UNKNOWN（保守判"条件可能成立"）。

    取空串会把 `github.event.release.prerelease == false` 这种真会跑的 if 判成绿（hy4 票实测）。
    """

    def __init__(self, data=None, fill=UNKNOWN):
        dict.__init__(self, data or {})
        self.fill = fill

    def with_fill(self, fill):
        return _Ctx(dict(self), fill)

    def value(self, dotted):
        cur = self
        for part in dotted.split("."):
            if not isinstance(cur, dict) or part not in cur:
                return self.fill
            cur = cur[part]
        return cur if isinstance(cur, (str, bool)) else self.fill


def _func(name, args):
    if name in ("startsWith", "endsWith", "contains"):
        # 官方语义：这三个函数不区分大小写；任一侧未知 ⇒ 保守判"可能成立"
        if any(x == UNKNOWN for x in args):
            return True
        sa, sb = str(args[0]).lower(), str(args[1]).lower()
        if name == "startsWith":
            return sa.startswith(sb)
        if name == "endsWith":
            return sa.endswith(sb)
        return sb in sa
    if name == "toJSON":
        return json_dumps(args[0])
    raise AssertionError("判据没建模的表达式函数：%s" % name)


def json_dumps(value):
    import json

    return json.dumps(value, sort_keys=True)


_TOKEN = re.compile(
    r"""(?P<str>'[^']*'|"[^"]*")            # 字符串字面量（原样保留）
      | (?P<func>[A-Za-z_][A-Za-z0-9_]*)\s*(?=\()
      | (?P<ctx>[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)+)
      | (?P<op>&&|\|\||==|!=|<=|>=|<|>|\(|\)|,|!)
      | (?P<num>\d+)
      | (?P<word>[A-Za-z_][A-Za-z0-9_]*)
    """,
    re.X,
)

FUNCS = {"startsWith", "endsWith", "contains", "toJSON", "format"}


def _tokenize(expr):
    out, pos = [], 0
    while pos < len(expr):
        m = _TOKEN.match(expr, pos)
        if not m:
            if expr[pos].strip():
                raise AssertionError("表达式里有无法解析的片段：%r" % expr[pos:pos + 30])
            pos += 1
            continue
        pos = m.end()
        kind = m.lastgroup
        if kind == "func" and m.group("func") not in FUNCS:
            raise AssertionError("判据没建模的函数名：%s" % m.group("func"))
        out.append((kind, m.group()))
    return out


def evaluate(expr, ctx):
    """GitHub Actions 表达式子集求值（只覆盖本仓用得到的：字符串/==/!=/&&/||/! 与四个函数）。"""
    toks = _tokenize(expr.strip())
    i = 0

    def peek():
        return toks[i] if i < len(toks) else (None, None)

    def take():
        nonlocal i
        t = toks[i]
        i += 1
        return t

    def or_expr():
        val = and_expr()
        while peek()[1] == "||":
            take()
            rhs = and_expr()
            val = truthy(val) or truthy(rhs)
        return val

    def and_expr():
        val = not_expr()
        while peek()[1] == "&&":
            take()
            rhs = not_expr()
            val = truthy(val) and truthy(rhs)
        return val

    def not_expr():
        if peek()[1] == "!":
            take()
            inner = not_expr()
            if inner == UNKNOWN:
                # 未知的取非仍然"可能成立"：否则 `!github.event.release.prerelease` 会被判成不跑（假绿）
                return True
            return not truthy(inner)
        return cmp_expr()

    def cmp_expr():
        val = primary()
        while peek()[1] in ("==", "!=", "<", ">", "<=", ">="):
            op = take()[1]
            rhs = primary()
            val = compare(op, val, rhs)
        return val

    def primary():
        kind, text = peek()
        if kind == "str":
            take()
            return text[1:-1]
        if kind == "num":
            take()
            return text
        if kind == "func":
            take()
            name = text
            take()  # (
            args = []
            if peek()[1] != ")":
                args.append(or_expr())
                while peek()[1] == ",":
                    take()
                    args.append(or_expr())
            take()  # )
            return _func(name, args)
        if text == "(":
            take()
            val = or_expr()
            take()  # )
            return val
        if kind == "ctx":
            take()
            return ctx.value(text)
        if kind == "word":
            take()
            if text == "true":
                return True
            if text == "false":
                return False
            if text == "null":
                return ""
            raise AssertionError("表达式里裸标识符未建模：%s" % text)
        raise AssertionError("表达式解析到意外位置：%r" % (peek(),))

    def compare(op, a, b):
        if UNKNOWN in (a, b):
            return True
        a, b = str(a).lower(), str(b).lower()
        if op == "==":
            return a == b
        if op == "!=":
            return a != b
        if op == "<":
            return a < b
        if op == ">":
            return a > b
        if op == "<=":
            return a <= b
        return a >= b

    result = or_expr()
    if i != len(toks):
        raise AssertionError("表达式没读完：%r 剩下 %r" % (expr, toks[i:]))
    return result


def truthy(value):
    if value == UNKNOWN:
        return True
    if isinstance(value, bool):
        return value
    return not (value in ("", "false", "0", 0, None))


def unwrap(expr):
    """${{ ... }} / >- 折叠后的原样表达式。"""
    text = str(expr or "").strip()
    if text.startswith("${{") and text.endswith("}}"):
        text = text[4:-2].strip()
    return text


def pages_jobs(text):
    doc = yaml.safe_load(text.replace(chr(13) + chr(10), chr(10)))
    for name, job in ((doc or {}).get("jobs") or {}).items():
        env = (job or {}).get("environment")
        env_name = env.get("name") if isinstance(env, dict) else env
        if env_name is None:
            continue
        got = str(env_name)
        # 大小写不敏感 + 动态名字（${{ vars.X }}）一律计入：漏判一整条链的代价远大于多判一条
        if got.strip().lower() == "github-pages" or "${{" in got:
            yield name, (job or {}).get("if")


def triggers(text):
    doc = yaml.safe_load(text.replace("\r\n", "\n")) or {}
    on = doc.get(True, doc.get("on"))
    if isinstance(on, (str, list)):
        return {k: None for k in (on if isinstance(on, list) else [on])}
    return on or {}


UNLISTED_EVENT = "未列事件"


def ref_kind(ref):
    """**前缀式**判 ref 形状：平台分配 github-pages 环境看的是 ref 的前缀，不是事件名。

    `refs/heads/<分支>` / `refs/tags/<标签>` / `refs/pull/<n>/<merge|head>`；认不出前缀 ⇒ None
    （None 一律按"可能不是默认分支"处理，不当成安全）。写成精确字符串比较的话，
    队列 ref（`refs/heads/gh-readonly-queue/...`）与未来的新形状都会掉进"不等于 main ⇒ 违规"
    或者"看着像 main ⇒ 放过"这两个错方向之一。
    """
    r = str(ref or "")
    for pre, kind in (("refs/heads/", "heads"), ("refs/tags/", "tags"), ("refs/pull/", "pull")):
        if r.startswith(pre):
            return kind, r[len(pre):]
    return None, r


def is_default_branch_ref(ref, default="main"):
    kind, tail = ref_kind(ref)
    return kind == "heads" and tail == default


PINNED_RE = (r"github\.ref\s*==\s*['\"]refs/heads/main['\"]|"
             r"startsWith\(\s*github\.ref\s*,\s*['\"]refs/heads/main['\"]\s*\)")


def is_ref_pinned_to_default(cond):
    """条件里是否**按 ref 前缀钉死了默认分支**（这是唯一能覆盖未知触发口的合规写法）。"""
    return bool(re.search(PINNED_RE, str(cond or "")))


# 风险场景的**唯一清单**：`on:` 里的键 → 这个键真能把 run 放到的 ref 形状场景。
# 两族评审连续两轮都栽在"我把不变量写在散文里，清单却是手抄的"（v2.3 漏 pull_request_review 系、
# v2.3b 漏 workflow_call ⇒ 手抄的 8 格钉子恰好没盖住没修好的那一格）。
# 因此 `non_default_ref_events`、`event_ctx` 与自校判据**全部从这张表派生**：
# 加一类触发口只改这一处，判据和保守性自动跟着长。
ON_TO_SCENARIOS = {
    "release": ("release",),
    "create": ("create",),
    "pull_request": ("pull_request",),
    "pull_request_review": ("pull_request_review",),
    "pull_request_review_comment": ("pull_request_review_comment",),
    "merge_group": ("merge_group",),
    # workflow_dispatch 与 workflow_call 的 ref 由**发起人/调用方**决定 ⇒ 两种形状都要摆：
    # 选到 tag、或选/跟到一条非默认分支。只摆 tag 那一格是 v2.3b 被点名的窄门。
    "workflow_dispatch": ("dispatch_ref", "dispatch_branch"),
    "workflow_call": ("workflow_call_tag", "workflow_call_branch"),
    # v2.4 补的四格：官方事件表里还有四个口的 ref 也不是默认分支，v2.3 的枚举没盖到。
    "pull_request_target": ("pull_request_target",),
    "deployment": ("deployment_ref",),
    "deployment_status": ("deployment_status_ref",),
    "check_run": ("check_run_ref",),
    "check_suite": ("check_suite_ref",),
    "delete": ("delete_ref",),
}
# 官方"能触发工作流的事件"全表（docs.github.com/en/actions/using-workflows/events-that-trigger-workflows，
# 2026-10-22 联网取的 33 个名字）。这张表的用途不是"再列一遍风险口"，而是**闭集**：
# `on:` 里出现不在表里的键 ⇒ 要么是新事件、要么是拼错，两种都不许被读成"没有风险口"。
KNOWN_EVENTS = (
    "branch_protection_rule", "check_run", "check_suite", "create", "delete", "deployment",
    "deployment_status", "discussion", "discussion_comment", "fork", "gollum", "image_version",
    "issue_comment", "issues", "label", "merge_group", "milestone", "page_build", "public",
    "pull_request", "pull_request_review", "pull_request_review_comment", "pull_request_target",
    "push", "registry_package", "release", "repository_dispatch", "schedule", "status", "watch",
    "workflow_call", "workflow_dispatch", "workflow_run",
)
# 这些口的 run 按官方语义就落在**默认分支** ref 上 ⇒ 不构成"非默认分支 ref"风险；
# 但它们在 KNOWN_EVENTS 里，所以不会被上面那条"未列事件"规则误伤。
DEFAULT_BRANCH_ONLY_EVENTS = (
    "branch_protection_rule", "discussion", "discussion_comment", "fork", "gollum",
    "image_version", "issue_comment", "issues", "label", "milestone", "page_build", "public",
    "registry_package", "repository_dispatch", "schedule", "status", "watch", "workflow_run",
)
# 未建模 / 名字不认识的事件：不猜它的 ref，改成**只认"按 ref 钉死默认分支"这一种合规写法**（见下）。
# 下面四张表**全部从 `ON_TO_SCENARIOS` 派生**，不再手抄（v2.5 评审票点名的"弱钉"）：
# 手抄的表在加触发口时会漏改，而漏改的方向是静默的（新口的 ref 没被建模 ⇒ 该红判绿）。
# 派生规则按 ref 形状命名：`*_ref`/tag 口、`pull_request*` 口、`*_branch` 口、队列口（merge_group）。
_SCENARIOS = tuple(sc for scenarios in ON_TO_SCENARIOS.values() for sc in scenarios)
ALL_SCENARIOS = _SCENARIOS + ("push_tag", UNLISTED_EVENT)
TAGISH = tuple(s for s in ALL_SCENARIOS
               if s.endswith("_ref") or s in ("release", "create", "push_tag", "workflow_call_tag"))
PULLISH = tuple(s for s in ALL_SCENARIOS if s.startswith("pull_request"))
OTHER_BRANCHISH = tuple(s for s in ALL_SCENARIOS if s.endswith("_branch"))
QUEUEISH = tuple(s for s in ALL_SCENARIOS if s == "merge_group")


def non_default_ref_events(text):
    """哪些触发口会把 run 放到**非默认分支 ref** 上（那种 ref 过不了 github-pages 的 branch_policy）。

    v1 只认 release ⇒ 两族评审都构造出 `on: push: tags:['**']` 与 `on: create` 样品证明会被跳过不判；
    `pull_request`（refs/pull/…）、`merge_group`（gh-readonly-queue ref）、`workflow_call`（跟调用方 ref）同理。 `workflow_run` 反过来：官方 GITHUB_REF=默认分支 ⇒ 不算风险口。
    `push` 只有在明确写了 `branches:` 过滤时才排除 tag push；没过滤或带 `tags:` 的都算。

    v2.3 补的三格（都是"尺看不见"而不是"被测对象没有"）：
    - `pull_request_review` / `pull_request_review_comment` 与 `pull_request` 同 ref（refs/pull/N/merge），v2.2 的枚举里没有它们；
    - `workflow_dispatch` **不再整体豁免**：dispatch 时人选 ref，选到 tag/别的分支就是同一种必红形状，
      原来记成"人工口豁免"等于把这一格永久关在尺的视野外（豁免人工口 ≠ 允许部署 job 在任何 ref 上都跑）；
    - `merge_group` 的 ref 要建模成队列 ref（见 `event_ctx`），给它 `refs/heads/main` 会让"已钉死默认分支"
      的合规 job 被反判成违规 ⇒ 那是假红方向。
    """
    on = triggers(text)
    ev = set()
    # workflow_run 不入集合：官方 GITHUB_REF = 默认分支，算进来会造假红。
    for key, scenarios in ON_TO_SCENARIOS.items():
        if key in on:
            ev.update(scenarios)
    if "push" in on:
        p = on.get("push")
        if not isinstance(p, dict):
            ev.add("push_tag")
        else:
            br, tags = p.get("branches"), p.get("tags")
            only_main = bool(br) and sorted(str(x) for x in (br if isinstance(br, list) else [br])) == ["main"]
            if tags or p.get("branches-ignore") or p.get("tags-ignore") or not only_main:
                ev.add("push_tag")
    if unmodeled_triggers(text):
        # fail-closed：不认识/没建模的口不许被读成"没有风险口"。这一格不猜 ref，
        # 只要求 job 自己按 ref 钉死默认分支（见主判据里对 UNLISTED_EVENT 的特判）。
        ev.add(UNLISTED_EVENT)
    return ev


def unmodeled_triggers(text):
    """`on:` 里既不在官方事件表、也没进风险清单/默认分支清单的键（拼错或新事件都算）。"""
    on = triggers(text)
    bad = []
    for key in on:
        k = str(key)
        if k == "push" or k in ON_TO_SCENARIOS or k in DEFAULT_BRANCH_ONLY_EVENTS:
            continue
        bad.append(k if k in KNOWN_EVENTS else k + "（不在官方事件表里）")
    return sorted(bad)


def event_ctx(event, tag):
    """只给该事件真实存在的 payload（一律塞 release.tag_name 会反向造假红，hy4 票实测）。

    ref 形状逐项对齐平台真值（v2.3）：release/create/tag push/dispatch-on-tag ⇒ `refs/tags/*`；
    pull_request 系三个口 ⇒ `refs/pull/N/merge`；merge_group ⇒ 队列分支 ref，**不是** main。

    `head_branch` 对所有风险口一律**不建模**（两族评审实测出来的假绿通道，本文件曾自己开过）：
    不建模 = UNKNOWN ⇒ 比较任一侧未知 ⇒ 保守判"可能跑"。反过来填一个"看着像"的具体值就是把闸放宽——
    `"agent/probe-head"` 与 `hb = tag` 都属这一类：fork 的默认分支名常常**就叫 `main`**，
    tag 也可以叫 `main`，所以 `if: github.head_branch == 'main'` 这种写法在真机上会放行 job，
    而按猜的值会被判成"不跑"。只有 `github.ref` 是可以按官方表钉死的（平台按它分配环境）。
    """
    tagish = event in TAGISH
    pullish = event in PULLISH
    if event == UNLISTED_EVENT:
        ref = UNKNOWN          # 没建模的口**不猜 ref**：未知 ⇒ 一律按"可能落在非默认分支"处理
    elif tagish:
        ref = "refs/tags/" + tag
    elif pullish:
        ref = "refs/pull/7/merge"
    elif event == "merge_group":
        ref = "refs/heads/gh-readonly-queue/main/pr-55-9c3a4f/feature"
    elif event in OTHER_BRANCHISH:
        ref = "refs/heads/feature-x"
    else:
        ref = "refs/heads/main"
    hb = None if event in ALL_SCENARIOS else "main"
    payload = {}
    if event == "release":
        payload["release"] = {"tag_name": tag, "target_commitish": "main"}
    elif event == "pull_request":
        payload["pull_request"] = {"base_ref": "main"}
    gh = {
        "event_name": {"push_tag": "push",
                       "dispatch_ref": "workflow_dispatch", "dispatch_branch": "workflow_dispatch",
                       "workflow_call_tag": "workflow_call", "workflow_call_branch": "workflow_call",
                       "delete_ref": "delete", "deployment_ref": "deployment",
                       "deployment_status_ref": "deployment_status",
                       "check_run_ref": "check_run", "check_suite_ref": "check_suite",
                       }.get(event, event),
        "ref_type": "tag" if tagish else "branch",
        "ref": ref,
        "event": payload,
        "repository": "Fatty911/crawl_cars"}
    if hb is not None:
        gh["head_branch"] = hb
    return _Ctx({"github": gh})


def may_run(expr, ctx):
    """三值近似：未建模路径分别取空值/非空值各算一次，任一次会让 job 跑 ⇒ 算"可能跑"。

    单靠"未知即真"也不够：`!contains(未知消息, x)` 会先真后非判成不跑；
    单靠"两侧填值"也不够：`未知 == false` 两侧填值都不相等。⇒ 三种取值都试
    （UNKNOWN / 空串 / 非空串），任一次会让 job 跑就算可能跑；解析不了 fail-closed。
    """
    for fill in (UNKNOWN, "", "x"):
        try:
            if truthy(evaluate(expr, ctx.with_fill(fill))):
                return True
        except AssertionError:
            return True
    return False


def job_runs_for_event(condition, event):
    expr = unwrap(condition)
    if not expr:
        return True
    return any(may_run(expr, event_ctx(event, tag)) for tag in RELEASE_TAGS)


def event_offends(condition, event):
    """某个触发口下，这个 Pages job 会不会在非默认分支 ref 上跑起来。

    已建模的口：按 payload 求值。`未列事件`：**不猜 ref，只认合规写法**——
    没把 job 的 ref 钉死到默认分支就是违规；钉死了就与"这个口会把 run 放到哪"无关。
    这样 fail-closed 不会变成不可满足（现网三条链都已钉死 ⇒ 不会因为将来多一个新事件就永远红）。
    """
    if event == UNLISTED_EVENT:
        return not is_ref_pinned_to_default(condition)
    return job_runs_for_event(condition, event)


@pytest.mark.parametrize("path", sorted(WORKFLOWS.glob("*.yml")))
def test_no_github_pages_job_can_run_off_the_default_branch(path):
    text = path.read_text(encoding="utf-8")
    risky = non_default_ref_events(text)
    if not risky:
        # Even a default-branch-only workflow needs a positive assertion and
        # a negative control: a new dispatch trigger must change its risk.
        events = triggers(text)
        assert events and set(events) <= set(DEFAULT_BRANCH_ONLY_EVENTS) | {"push"}
        if "push" in events:
            push = events["push"]
            assert push.get("branches") in (["main"], "main")
            assert not any(key in push for key in ("tags", "branches-ignore", "tags-ignore"))
        assert not unmodeled_triggers(text)
        probe = yaml.safe_dump({"on": dict(events, workflow_dispatch={})})
        assert non_default_ref_events(probe) == {"dispatch_branch", "dispatch_ref"}
    offenders = {}
    for name, cond in pages_jobs(text):
        bad = sorted(e for e in risky if event_offends(cond, e))
        if bad:
            offenders[name] = bad
    assert not offenders, ("%s 的 job %s 在非默认分支 ref（tag/refs/pull）上仍会去 github-pages 环境部署；"
                           "该环境设了 branch_policy ⇒ 分配阶段即失败（0 步骤、无日志、无自愈票）"
                           % (path.name, offenders)
                           + ("｜未列/拼错的触发口=%s" % unmodeled_triggers(text)
                              if UNLISTED_EVENT in risky else ""))


TRIGGER_SAMPLES = {
    "release": "on:\n  release:\n    types: [published]",
    "create": "on:\n  create",
    "pull_request": "on:\n  pull_request",
    "pull_request_review": "on:\n  pull_request_review:\n    types: [submitted]",
    "pull_request_review_comment": "on:\n  pull_request_review_comment:\n    types: [created]",
    "dispatch": "on:\n  workflow_dispatch",
    "push_tag": "on:\n  push:\n    tags: ['**']",
    "push_unfiltered": "on:\n  push",
}

SAFE_SAMPLES = {
    "schedule": "on:\n  schedule:\n    - cron: '17 4 * * *'",
    "push_branch_filtered": "on:\n  push:\n    branches: [main]",
}

BODY = """
name: synthetic
%s
jobs:
  deploy:
    environment:
      name: github-pages
    runs-on: ubuntu-latest
    steps:
      - run: echo hi
"""


def test_yard_catches_every_non_default_ref_trigger():
    """每种"把 run 放到非默认分支 ref"的触发口都必须被认出来并判违规（v1 只认 release ⇒ 被两族评审当放水指出）。"""
    for label, block in TRIGGER_SAMPLES.items():
        text = BODY % block
        risky = non_default_ref_events(text)
        assert risky, "%s 触发口没被认成非默认分支 ref ⇒ 尺在放水" % label
        bad = [n for n, c in pages_jobs(text) if any(job_runs_for_event(c, e) for e in risky)]
        assert bad == ["deploy"], "%s 样品的 Pages job 必须判违规，实得 %s" % (label, bad)


def test_yard_does_not_invent_red_on_branch_only_triggers():
    for label, block in SAFE_SAMPLES.items():
        assert not non_default_ref_events(BODY % block), "%s 不该被判风险（造假红会把守卫读成噪声）" % label
    # 只排除 release 的 if 遇到 create/tag push 时必须**仍然**违规——这正是 v1 漏的那格
    partial = (BODY % TRIGGER_SAMPLES["create"]).replace(
        "    runs-on: ubuntu-latest",
        "    if: ${{ github.event_name != 'release' }}\n    runs-on: ubuntu-latest")
    assert [n for n, c in pages_jobs(partial) if job_runs_for_event(c, "create")] == ["deploy"]


PAGES_LIVE = ["deploy-frontend.yml", "remerge-and-publish.yml", "cnb-pages.yml"]


@pytest.mark.parametrize("fname", PAGES_LIVE)
def test_landed_pages_workflows_are_clean_under_the_widened_yard(fname):
    """三条真会部署 Pages 的链逐个量：尺必须**看得见** dispatch/tag 入口（否则"全绿"是空读数），
    同时它们都已经把 job 钉死在默认分支上 ⇒ 不违规。"""
    live = (WORKFLOWS / fname).read_text(encoding="utf-8")
    risky = non_default_ref_events(live)
    assert "dispatch_ref" in risky, "%s 可被 dispatch 到任意 ref，尺却没看见 ⇒ 放水" % fname
    offenders = {n: [e for e in risky if event_offends(c, e)] for n, c in pages_jobs(live)}
    assert not any(offenders.values()), "%s 的 job %s 仍会在 %s 上跑 Pages 部署" % (
        fname, sorted(offenders), sorted(risky))

NL = chr(10)
TRIGGER_SAMPLES.update({
    "push_branches_and_tags": "on:" + NL + "  push:" + NL + "    branches: [main]" + NL + "    tags: ['v*']",
    "push_paths_only": "on:" + NL + "  push:" + NL + "    paths: ['docs/**']",
    "push_branches_ignore": "on:" + NL + "  push:" + NL + "    branches-ignore: [bot]",
    "push_branches_multi": "on:" + NL + "  push:" + NL + "    branches: [main, 'feature/*']",
    "merge_group": "on:" + NL + "  merge_group",
    "workflow_call": "on:" + NL + "  workflow_call",
    # v2.4 新增：pull_request_target 与 pull_request 同 refs/pull/N/merge（v2.3b 把它记进"安全口"是错的）；
    # deployment / deployment_status / check_run / check_suite / delete 的 ref 由负载决定，同样不是默认分支。
    "pull_request_target": "on:" + NL + "  pull_request_target:" + NL + "    types: [closed]",
    "deployment_ref": "on:" + NL + "  deployment:",
    "deployment_status_ref": "on:" + NL + "  deployment_status:",
    "check_run_ref": "on:" + NL + "  check_run:" + NL + "    types: [requested_actions]",
    "check_suite_ref": "on:" + NL + "  check_suite:" + NL + "    types: [completed]",
    "delete_ref": "on:" + NL + "  delete:",
    UNLISTED_EVENT: "on:" + NL + "  not_a_real_event:",
})
SAFE_SAMPLES["workflow_run"] = ("on:" + NL + "  workflow_run:" + NL +
                                "    workflows: ['x']" + NL + "    types: [completed]")
SAFE_SAMPLES["schedule_only"] = "on:" + NL + "  schedule:" + NL + "    - cron: '7 3 * * *'"


def test_every_added_trigger_class_is_caught():
    """hy4 票自造的样品类别折进正式判据：这些都必须被认成风险口。"""
    for label in ("push_branches_and_tags", "push_paths_only", "push_branches_ignore",
                  "push_branches_multi", "merge_group", "workflow_call"):
        text = BODY % TRIGGER_SAMPLES[label]
        assert non_default_ref_events(text), label + " 必须算风险口（票实测 v2 漏）"
        bad = [nm for nm, c in pages_jobs(text) if any(job_runs_for_event(c, e) for e in non_default_ref_events(text))]
        assert bad == ["deploy"], label + " 的 Pages job 必须判违规，实得 " + str(bad)


def test_push_with_non_main_branches_is_also_off_default_ref():
    """`branches: [main, 'feature/*']`：推到 feature/* 时 ref 不是 main ⇒ branch_policy 照样拒。"""
    text = BODY % TRIGGER_SAMPLES["push_branches_multi"]
    risky = non_default_ref_events(text)
    assert "push_tag" in risky, str(sorted(risky))
    assert job_runs_for_event(None, "push_tag") is True


def test_workflow_run_is_not_counted_as_risk():
    """官方 GITHUB_REF=默认分支：把它算进风险口会造假红（hy4 票实测出来的"过"）。"""
    assert "workflow_run" not in non_default_ref_events(BODY % SAFE_SAMPLES["workflow_run"])
    # v2.4 更正 v2.3b 的一格：`pull_request_target` 与 `pull_request` 一样跑在
    # `refs/pull/N/merge` 上（GitHub 事件表：该口的 workflow 取自 base 默认分支，但 run 的 ref 是 PR 合并 ref），
    # 记成"安全口"等于把 Pages job 放在一个必然过不了 branch_policy 的 ref 上。
    ev = non_default_ref_events(BODY % TRIGGER_SAMPLES["pull_request_target"])
    assert "pull_request_target" in ev, "pull_request_target 被当安全口 ⇒ 尺放水：%s" % sorted(ev)
    assert event_ctx("pull_request_target", "v1")["github"]["ref"] == "refs/pull/7/merge"


def test_unknown_payload_and_case_folding_do_not_turn_red_green():
    """两条"红被读成绿"的通道：未建模路径、官方不分大小写的字符串函数。"""
    unknown_if = "    if: ${{ github.event.release.prerelease == false }}" + NL + "    runs-on: ubuntu-latest"
    text = (BODY % TRIGGER_SAMPLES["release"]).replace("    runs-on: ubuntu-latest", unknown_if)
    assert [nm for nm, c in pages_jobs(text) if job_runs_for_event(c, "release")] == ["deploy"], "未建模路径取值让真会跑的 job 被判绿（假绿通道）"
    ci_if = "    if: ${{ !startsWith(github.event.release.tag_name, 'CNB-DATA-') }}" + NL + "    runs-on: ubuntu-latest"
    ctx = event_ctx("release", "cnb-data-20261015T041723Z-cnb-6as-1k4ujn7mr")
    assert truthy(evaluate("startsWith(github.event.release.tag_name, 'CNB-DATA-')", ctx)) is True, "官方 startsWith 不分大小写：CNB-DATA- 必须匹上 cnb-data- tag"
    assert truthy(evaluate("github.event_name == 'RELEASE'", ctx)) is True, "官方字符串 == 不分大小写"
    # 存在"会让 job 真跑"的 tag（如 v1.2.3）就保守判违规：GH 里外部 tag 确实会放行
    ci = (BODY % TRIGGER_SAMPLES["release"]).replace("    runs-on: ubuntu-latest", ci_if)
    assert [nm for nm, c in pages_jobs(ci) if job_runs_for_event(c, "release")] == ["deploy"]


def test_no_if_means_runs_for_every_risky_event():
    """无 if 的 Pages job 在每个风险事件下都必须判违规（v1 的这条不变量在 v2 不能丢）。"""
    for label, block in list(TRIGGER_SAMPLES.items()):
        text = BODY % block
        risky = non_default_ref_events(text)
        assert risky, label
        assert job_runs_for_event(None, sorted(risky)[0]) is True, label

def test_unmodeled_paths_are_evaluated_on_both_sides():
    """评审票 L1 的完整版：未知路径经 `!`/`contains` 这类取反组合后仍不许假绿。"""
    body = BODY % TRIGGER_SAMPLES["release"]
    for expr in (
        "!github.event.release.prerelease",
        "!contains(github.event.head_commit.message, 'qoder-marker')",
        "!startsWith(github.event.release.id, 'abc')",
    ):
        gated = body.replace("    runs-on: ubuntu-latest",
                                "    if: ${{ " + expr + " }}" + NL + "    runs-on: ubuntu-latest")
        bad = [nm for nm, c in pages_jobs(gated) if job_runs_for_event(c, "release")]
        assert bad == ["deploy"], "该表达式在某些取值下真会让 job 跑，必须判违规：" + expr


def test_stable_modelled_condition_is_not_flagged_under_any_fill():
    """反向：已建模的 event_name 比较不受三值近似影响 ⇒ 不会把 #382 那种正确写法判成违规。"""
    body = BODY % TRIGGER_SAMPLES["release"]
    clean = body.replace("    runs-on: ubuntu-latest",
                         "    if: ${{ github.event_name != 'release' }}" + NL + "    runs-on: ubuntu-latest")
    assert [nm for nm, c in pages_jobs(clean) if job_runs_for_event(c, "release")] == []


def test_dynamic_environment_name_is_still_counted():
    """评审票 L6：environment 名字写成 ${{ vars.X }} 时也不许整条链漏判。"""
    dyn = BODY % TRIGGER_SAMPLES["release"]
    dyn = dyn.replace("      name: github-pages", "      name: ${{ vars.PAGES_ENV }}")
    assert [nm for nm, c in pages_jobs(dyn) if job_runs_for_event(c, "release")] == ["deploy"]


def test_dispatch_alone_is_now_a_risk_entry():
    """v2.2 把 workflow_dispatch 记成"人工口豁免"⇒ 尺看不见"人把链 dispatch 到 tag/别的分支"。
    v2.3 取消整体豁免：没有 ref 钉死的部署 job 在这种触发口下必须判违规。"""
    text = BODY % TRIGGER_SAMPLES["dispatch"]
    assert non_default_ref_events(text) == {"dispatch_ref", "dispatch_branch"}
    bad = [nm for nm, c in pages_jobs(text) if job_runs_for_event(c, "dispatch_ref")]
    assert bad == ["deploy"], "dispatch 到非默认分支 ref 的洞又被打开了：" + str(bad)


def test_ref_pinned_job_is_clean_under_every_risky_event():
    """正向（能绿）：把 job 钉死在 `refs/heads/main` 后，**所有**风险触发口都判它不跑。

    这一条同时是 merge_group ref 建模的自校：merge_group 若被错建模成 refs/heads/main，
    这里就会假红（尺自己错，不是被测对象错）。
    """
    gated = BODY % ("on:" + NL + "  workflow_dispatch:" + NL + "  release:" + NL +
                    "    types: [published]" + NL + "  pull_request_review:" + NL +
                    "    types: [submitted]" + NL + "  merge_group:")
    gated = gated.replace("    runs-on: ubuntu-latest",
                          "    if: ${{ github.ref == 'refs/heads/main' }}" + NL + "    runs-on: ubuntu-latest")
    risky = non_default_ref_events(gated)
    assert {"release", "pull_request_review", "merge_group", "dispatch_ref"} <= risky
    bad = {nm: [e for e in risky if job_runs_for_event(c, e)] for nm, c in pages_jobs(gated)}
    assert not any(bad.values()), "钉死默认分支的 job 不该在任何风险口上被判违规（假红）：%s" % bad


def test_pull_request_review_family_and_merge_group_refs_are_modeled():
    """ref 形状是这条守卫的全部依据：三个 pull 口共用 refs/pull/N/merge，merge_group 用队列分支 ref。"""
    for ev in ("pull_request", "pull_request_review", "pull_request_review_comment"):
        assert event_ctx(ev, "v1")["github"]["ref"] == "refs/pull/7/merge", ev
        assert ev in non_default_ref_events(BODY % TRIGGER_SAMPLES[ev]), ev
    mg = event_ctx("merge_group", "v1")["github"]
    assert mg["ref"].startswith("refs/heads/gh-readonly-queue/"), mg["ref"]
    assert mg["ref"] != "refs/heads/main", "merge_group 建模成 main ⇒ 把合规写法判成假红"
    assert event_ctx("dispatch_ref", "v1")["github"]["event_name"] == "workflow_dispatch"


# 第二族评审（space-bunny）实测到的**本单自己新开的假绿通道**：
# 我给 tagish/pullish 填了具体 head_branch（`tag` / "agent/probe-head"），
# 于是 `if: github.head_branch == 'main'` 从 base 尺的"红"变成 put 尺的"绿"。
# 真机上这个写法是会跑 job 的：fork 的默认分支名通常就叫 main，tag 也可以叫 main。
HEDGE_EVENTS = list(ALL_SCENARIOS)   # 派生，不手抄：加一类触发口就自动多一格钉子
HEDGE_SAMPLE = {"dispatch_ref": "dispatch", "dispatch_branch": "dispatch",
                "workflow_call_tag": "workflow_call", "workflow_call_branch": "workflow_call"}


@pytest.mark.parametrize("event", HEDGE_EVENTS)
def test_head_branch_is_never_modeled_for_risky_events(event):
    """风险口的 head_branch 必须是未建模（UNKNOWN）⇒ 任何"照字面填值"都会把保守判据放宽。"""
    gh = event_ctx(event, "main")["github"]
    assert "head_branch" not in gh, "%s 把 head_branch 建模成了 %r ⇒ 假绿通道又开了" % (
        event, gh.get("head_branch"))
    gated = (BODY % TRIGGER_SAMPLES[HEDGE_SAMPLE.get(event, event)]).replace(
        "    runs-on: ubuntu-latest",
        "    if: ${{ github.head_branch == 'main' }}" + NL + "    runs-on: ubuntu-latest")
    bad = [nm for nm, c in pages_jobs(gated) if job_runs_for_event(c, event)]
    assert bad == ["deploy"], "%s 下按 head_branch 挡不住 tag/PR ref，必须判违规" % event


def test_risk_scenario_list_is_derived_not_hand_copied():
    """清单漂移是这两轮评审共同的根因 ⇒ 这一格把"表 = 现实"钉死，而不是再手抄一份名单。

    声明了 `ON_TO_SCENARIOS` 全部键 + `push: tags` 的最大合成 workflow，`non_default_ref_events`
    必须**一个不少**地给出 `ALL_SCENARIOS`；反向也要成立（不许有表外场景混进来）。
    """
    declared = ["on:"]
    for key in ON_TO_SCENARIOS:
        declared.append("  %s:" % key)
    declared.append("  push:")
    declared.append("    tags: ['**']")
    text = BODY % NL.join(declared)
    got = non_default_ref_events(text)
    want = set(ALL_SCENARIOS) - {UNLISTED_EVENT}   # 未列事件只能由"表外的键"派生，不能凭空出现
    assert got == want, "表与派生出来的风险集合不一致 ⇒ 少了 %s / 多了 %s" % (
        sorted(want - got), sorted(got - want))
    # 反向那一半（v2.4 新增）：混进一个**不在官方事件表里**的键 ⇒ 必须恰好多出"未列事件"，
    # 已建模的口一个都不许掉（不许因为来了新键就把旧的判据冲掉）。
    got2 = non_default_ref_events(BODY % (NL.join(declared) + NL + "  not_a_real_event:"))
    assert got2 == want | {UNLISTED_EVENT}, "未列事件没被 fail-closed，或把已建模的口冲掉了：%s" % sorted(got2)
    assert unmodeled_triggers(BODY % (NL.join(declared) + NL + "  not_a_real_event:")) == ["not_a_real_event（不在官方事件表里）"]


def test_every_risk_scenario_leaves_head_branch_unmodeled():
    """`head_branch` 的保守性要按**整条轴**验，不许像 v2.3b 那样 9 个里只修 8 个。"""
    for event in ALL_SCENARIOS:
        gh = event_ctx(event, "main")["github"]
        assert "head_branch" not in gh, "%s 仍被填了具体 head_branch=%r ⇒ 假绿通道" % (
            event, gh.get("head_branch"))
        assert gh["ref"] != "refs/heads/main", "%s 的 ref 必须是某种**非默认**形状，否则这条判据不会咬" % event


def test_unlisted_event_fails_closed_but_pinning_is_satisfiable():
    """未列事件这一格必须**双向**：没按 ref 钉死 ⇒ 红；钉死默认分支 ⇒ 绿。

    只写前一半会把守卫改成"将来一旦出现新事件就永远红"（不可满足的判据，本店犯过两次）；
    只写后一半则这一格是空判据。
    """
    text = BODY % TRIGGER_SAMPLES[UNLISTED_EVENT]
    assert UNLISTED_EVENT in non_default_ref_events(text)
    assert [n for n, c in pages_jobs(text) if event_offends(c, UNLISTED_EVENT)] == ["deploy"], "未列事件没把闸闭上"
    pin = "    if: ${{ github.ref == 'refs/heads/main' }}" + NL + "    runs-on: ubuntu-latest"
    pinned = text.replace("    runs-on: ubuntu-latest", pin)
    assert not [n for n, c in pages_jobs(pinned) if event_offends(c, UNLISTED_EVENT)], \
        "已按 ref 钉死默认分支还判红 ⇒ 这条判据不可满足"
    starts = ("    if: ${{ startsWith(github.ref, 'refs/heads/main') }}" + NL +
              "    runs-on: ubuntu-latest")
    assert not [n for n, c in pages_jobs(text.replace("    runs-on: ubuntu-latest", starts))
                if event_offends(c, UNLISTED_EVENT)], "前缀式钉死也算合规"
    wrong = ("    if: ${{ github.ref == 'refs/heads/main-release' }}" + NL +
             "    runs-on: ubuntu-latest")
    assert [n for n, c in pages_jobs(text.replace("    runs-on: ubuntu-latest", wrong))
            if event_offends(c, UNLISTED_EVENT)] == ["deploy"], "钉到别的 ref 上不许算合规"
    hb = "    if: ${{ github.head_branch == 'main' }}" + NL + "    runs-on: ubuntu-latest"
    assert [n for n, c in pages_jobs(text.replace("    runs-on: ubuntu-latest", hb))
            if event_offends(c, UNLISTED_EVENT)] == ["deploy"], "按 head_branch 挡不住未知 ref"
    # 前缀式判据自身的双向：队列 ref / PR ref / tag 都不是默认分支；缺 refs/ 前缀的不认作分支
    assert not is_default_branch_ref("refs/heads/gh-readonly-queue/main/pr-55-9c3a4f/feature")
    assert not is_default_branch_ref("refs/pull/7/merge") and not is_default_branch_ref("refs/tags/v1")
    assert is_default_branch_ref("refs/heads/main") and ref_kind("refs/heads/main") == ("heads", "main")
    assert ref_kind("heads/main")[0] is None, "缺 refs/ 前缀的写法不许被读成分支 ref"


def test_ref_shape_tables_are_derived_and_cover_every_scenario() -> None:
    """四张 ref 形状表必须**盖满** `ON_TO_SCENARIOS` 派生的每一格，且互不重叠。

    这条把 v2.5 评审票点名的"弱钉"钉死：手抄的表在加触发口时会漏改，漏改的方向是
    **静默变绿**（新口的 ref 没被建模 ⇒ 它永远不会被判成风险口）。现在三张表都由命名规则派生，
    再加一条"盖满且不重叠"的判据 ⇒ 谁往 `ON_TO_SCENARIOS` 里加一格而命名不落在这几条规则上，
    本条当场红（红样：加 `"foo": ("foo_misc",)`）。
    另判 `ON_TO_SCENARIOS` 自身不许把同一场景写两遍（重复会让 `ALL_SCENARIOS` 里出现同名两格，
    集合判据被"凑数"撑满）。
    """
    assert len(_SCENARIOS) == len(set(_SCENARIOS)), "ON_TO_SCENARIOS 里同一场景被写了两次：%s" % (
        sorted({s for s in _SCENARIOS if _SCENARIOS.count(s) > 1}),)
    buckets = (set(TAGISH), set(PULLISH), set(OTHER_BRANCHISH), set(QUEUEISH))
    for i in range(len(buckets)):
        for j in range(i + 1, len(buckets)):
            assert not (buckets[i] & buckets[j]), "同一个场景被分进两类 ref 形状：%s" % (
                sorted(buckets[i] & buckets[j]),)
    covered = set().union(*buckets)
    want = set(ALL_SCENARIOS) - {UNLISTED_EVENT}
    assert covered == want, (
        "触发口没被任何 ref 形状覆盖（会给新口判绿）：漏=%s ｜ 多=%s"
        % (sorted(want - covered), sorted(covered - want)))
    # 派生表不许出现"表外场景"：ALL_SCENARIOS 的每一格都必须来自 ON_TO_SCENARIOS 或这两个显式补口
    assert set(ALL_SCENARIOS) == set(_SCENARIOS) | {"push_tag", UNLISTED_EVENT}


