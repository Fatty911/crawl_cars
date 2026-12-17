"""易车 WAF 用 HTTP 200 + 腾讯验证码壳页挡爬，必须与「真的没有在售车款」区分开。

实测：被挡时返回 1745 字节的壳页，含 TCaptcha/seqid；配置 API 仍返回
status=1 的完整数据。若不识别，approve_rows_from_sale_page 会把好数据全部丢弃。
"""

from __future__ import annotations

import importlib.util
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[1]


def _crawler():
    spec = importlib.util.spec_from_file_location("crawl_yiche", ROOT / "scripts" / "crawl_yiche.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


CRAWLER = _crawler()

# 从真实被挡响应里保留下来的骨架
CAPTCHA_PAGE = """
        <script>
            var seqid = "c8fcf985c6be00e57519f7085c33d84f__captcha"
        </script>
        <script src="https://ssl.captcha.qq.com/TCaptcha.js"></script>
        <script>
            var captcha = new TencentCaptcha('2017163193', function(res){})
            function loadXMLDoc(serverName, content) {}
        </script>
""".strip()


def test_real_captcha_shell_is_detected() -> None:
    assert CRAWLER.is_captcha_challenge(CAPTCHA_PAGE)


def test_empty_html_is_not_reported_as_captcha() -> None:
    """空页/无在售车款是真结果，不能被当成被挡而无限重试。"""
    assert not CRAWLER.is_captcha_challenge("")
    assert not CRAWLER.is_captcha_challenge("<html><head></head><body></body></html>")


def test_large_real_page_is_not_captcha() -> None:
    page = "<html><body>" + ("车系配置 在售车款 模型Y " * 2000) + "</html>"
    assert len(page.encode("utf-8")) > CRAWLER.CAPTCHA_PAGE_MAX_BYTES
    assert not CRAWLER.is_captcha_challenge(page)


def test_captcha_marker_inside_a_real_page_body_does_not_trigger() -> None:
    """真实页面页脚偶有验证码脚本引用，超出壳页体积即不再判定为被挡。"""
    page = "<html><body>" + ("x" * (CRAWLER.CAPTCHA_PAGE_MAX_BYTES + 10)) + "TCaptcha</body></html>"
    assert not CRAWLER.is_captcha_challenge(page)


def test_none_input_is_safe() -> None:
    assert not CRAWLER.is_captcha_challenge(None)


def test_approve_rows_from_sale_page_extracts_html_and_rotates_on_captcha(monkeypatch) -> None:
    import requests

    sale_html = '<html><body><a href="/m185727/">2026款 405km Air</a></body></html>'
    monkeypatch.setattr(CRAWLER, "fetch", lambda session, url: sale_html)
    rows = [
        {"品牌": "长安启源", "车系": "长安启源Q05", "车型名称": "2026款 405km Air", "年款": "2026", "车款ID": "185727", "价格": "9.99万", "易车上市状态": "unknown"},
        {"品牌": "长安启源", "车系": "长安启源Q05", "车型名称": "2026款 未上市版", "年款": "2026", "车款ID": "999999", "价格": "暂无", "易车上市状态": "unknown"},
    ]
    approved = CRAWLER.approve_rows_from_sale_page(
        requests.Session(),
        "https://car.yiche.com/changanqiyuanq05-11958/peizhi/",
        rows,
        {},
    )
    assert approved == [rows[0]]

    rotated = []
    monkeypatch.setattr(CRAWLER, "fetch", lambda session, url: CAPTCHA_PAGE)
    monkeypatch.setattr(CRAWLER, "rotate_session", lambda session: rotated.append(session) or requests.Session())
    rows_captcha = [dict(rows[0], 易车上市状态="unknown")]
    assert CRAWLER.approve_rows_from_sale_page(
        requests.Session(),
        "https://car.yiche.com/changanqiyuanq05-11958/peizhi/",
        rows_captcha,
        {},
    ) == []
    assert len(rotated) == 2


def test_known_serial_id_skips_duplicate_api_on_http_403_and_skips_sleep_at_caps(monkeypatch) -> None:
    import requests

    api_calls = []

    def empty_api(session, serial_id):
        api_calls.append(serial_id)
        return {"data": []}

    def forbidden_fetch(session, url):
        resp = requests.Response()
        resp.status_code = 403
        raise requests.HTTPError("403 Forbidden", response=resp)

    sleeps = []
    monkeypatch.setattr(CRAWLER, "fetch_config_api", empty_api)
    monkeypatch.setattr(CRAWLER, "fetch", forbidden_fetch)
    monkeypatch.setattr(CRAWLER.time, "sleep", lambda s: sleeps.append(s))

    targets = {
        "https://car.yiche.com/s1/peizhi/": CRAWLER.make_target("1001", "比亚迪", "车系甲"),
        "https://car.yiche.com/s2/peizhi/": CRAWLER.make_target("1002", "比亚迪", "车系乙"),
    }
    CRAWLER.crawl(targets, delay=5, max_targets=1)
    assert api_calls == ["1001"]
    assert sleeps == []

    api_calls.clear()
    sleeps.clear()
    CRAWLER.crawl(
        targets,
        delay=5,
        resume_state={
            "stats": {"attempted": 1},
            "known_targets": {u: dict(m) for u, m in targets.items()},
            "pending": ["https://car.yiche.com/s1/peizhi/", "https://car.yiche.com/s2/peizhi/"],
            "completed": [],
            "attempts": {},
        },
        resume_smoke_targets=1,
    )
    assert api_calls == ["1001"]
    assert sleeps == []


def test_config_api_retry_bounded_across_fallback_and_403_clears_stale_error(monkeypatch, capsys) -> None:
    import requests

    def make_403():
        resp = requests.Response()
        resp.status_code = 403
        return requests.HTTPError("403 Forbidden", response=resp)

    calls_seq1 = []

    def api_req_then_403(session, serial_id):
        calls_seq1.append(serial_id)
        if len(calls_seq1) == 1:
            raise requests.RequestException("initial error")
        raise make_403()

    monkeypatch.setattr(CRAWLER, "fetch_config_api", api_req_then_403)
    monkeypatch.setattr(CRAWLER, "fetch", lambda session, url: "<html><title>无配置</title></html>")
    target = {"https://car.yiche.com/s1/peizhi/": CRAWLER.make_target("2001", "比亚迪", "车系甲")}
    assert CRAWLER.crawl(target, delay=0) == []
    assert calls_seq1 == ["2001", "2001"]
    capsys.readouterr()

    calls_seq2 = []

    def api_req_then_empty(session, serial_id):
        calls_seq2.append(serial_id)
        if len(calls_seq2) == 1:
            raise requests.RequestException("initial error")
        return {"data": []}

    monkeypatch.setattr(CRAWLER, "fetch_config_api", api_req_then_empty)
    monkeypatch.setattr(CRAWLER, "fetch", lambda session, url: (_ for _ in ()).throw(make_403()))
    assert CRAWLER.crawl(target, delay=0) == []
    assert calls_seq2 == ["2001", "2001"]
    out = capsys.readouterr().out
    assert "degrade_cause.after_403_api_empty=1" in out
    assert "degrade_cause.after_403_config_api_error=0" in out
