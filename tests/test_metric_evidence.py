"""Source-level regressions. No network, cookies or real vehicle payloads needed."""
import hashlib
import json
import sys
from unittest.mock import patch

import pytest

from scripts import collect_metric_gaps as collect
from scripts import dongchedi_grid as grid
from scripts import metric_evidence as m
from scripts import publish_metrics as pub


def car(**overrides):
    return dict({"车系": "示例5", "年款": "2027", "车型名称": "示例5 2027款 500 Pro",
                 "懂车帝车型ID": "125", "官方指导价": "10.58万", "数据来源": "仅懂车帝"}, **overrides)


def _visible_grid():
    return dict(observedOn="2025-12-01", url=m.PAGE+"125-126",
                headers=[["/auto/series/65/model-126", "示例5 2027款 500 Max"],
                         ["/auto/series/65/model-125", "示例5 2027款 500 Pro"]],
                rows=[["官方指导价", "11.58万", "10.58万"], ["最小转弯半径", "5.18m", "5.29米"]])


def test_desktop_queue_is_verified_unique_and_bounded(tmp_path):
    from scripts import collect_dongchedi_grids as desktop
    path = tmp_path / "data"
    path.mkdir()
    def gap(n):
        return dict(links=dict(dongchedi=str(n)), series="示例5", year="2027",
                    trim="500 Pro", price="10.58", missing=[m.RADIUS])
    rows = [gap(n) for n in range(120, 135)] + [gap(120), gap("../15"),
            dict(gap(136), missing=[m.COST]), dict(gap(137), price="")]
    raw = json.dumps(dict(schema=1, gaps=rows)).encode()
    file = path / "metric-coverage.json"
    file.write_bytes(raw)
    ref = dict(path="data/metric-coverage.json", size=len(raw), sha256=hashlib.sha256(raw).hexdigest())
    (path / "manifest.json").write_text(json.dumps(dict(files=dict(additionalDataAssets=[ref]))))
    groups = desktop.targets(tmp_path, [_visible_grid()])
    assert [len(g) for g in groups] == [10, 2]
    assert set().union(*groups) == {str(n) for n in range(121, 135) if n not in (125, 126)}
    file.write_bytes(raw.replace(b'120', b'119'))
    with pytest.raises(ValueError):
        desktop.targets(tmp_path, [])


def test_browser_read_stops_on_wrong_price_or_login():
    from scripts import collect_dongchedi_grids as desktop
    from unittest.mock import MagicMock
    captured = _visible_grid()
    page = MagicMock()
    page.url = captured["url"]
    page.goto.return_value.status = 200
    page.evaluate.return_value = dict(captured)
    keys = {str(n): m.edition("示例5", "2027", title, price) for n, title, price in
            [(125, "500 Pro", "10.58"), (126, "500 Max", "11.58")]}
    assert desktop.collect_page(page, keys)["rows"] == captured["rows"]
    with pytest.raises(ValueError, match="different trim"):
        desktop.collect_page(page, {**keys, "125": keys["126"]})
    page.url = "https://www.dongchedi.com/login-required"
    with pytest.raises(ValueError, match="redirected"):
        desktop.collect_page(page, keys)


def test_visible_grid_uses_model_links_and_preserves_automatic_receipts():
    data = _visible_grid()
    values = grid.project(data)
    assert [(v["id"], v["price"], v["values"][m.RADIUS]) for v in values] == [
        ("126", "11.58", "5.18"), ("125", "10.58", "5.29")]
    seed = dict(schema=1, baselineSha256="a"*64, records=[record()], collection={})
    latest = {**values[0], "observedOn": "2025-12-02", "values": {m.RADIUS: "5.4"}}
    current = {"records": [latest], "collection": {"pageRadii": 1}}
    result = pub.assemble(seed, [], current, "test", comparisons=[data])
    assert latest in result["records"] and values[1] in result["records"]
    assert result["collection"]["current"] == {"pageRadii": 1}
    assert result["collection"]["desktop"] == {"pages": 1, "radii": 2, "adopted": 1}
    with pytest.raises(ValueError, match="ambiguous"):
        pub.assemble(seed, [], None, "test", comparisons=[data, data])
    data["rows"][1][1:] = ["5.18m（后轮转向）", "直径10.58米"]
    assert not grid.project(data)


def test_rendered_div_table_and_identity_rejections():
    with patch.object(sys, "argv", ["crawl_dongchedi.py"]):
        from scripts import crawl_dongchedi as dcd
    data = _visible_grid()
    cars = {str(i): dict(car_id=i, series_id="65", series_name="示例5", car_year="2027",
                        car_name=name, official_price=price)
            for i, name, price in [(125, "500 Pro", "10.58万"), (126, "500 Max", "11.58万")]}
    def row(items):
        return '<div class="table_row__abc">' + ''.join(f"<div>{v}</div>" for v in items) + "</div>"
    html = row(["共2款"]+[f'<h1><a href="{href}">{title}</a></h1>' for href, title in data["headers"]])
    html += row(["经销商参考价", "9.5万", "8.5万"]) + "".join(row(items) for items in data["rows"])
    assert dcd._comparison_readings(html, cars) == {
        "126": {"最小转弯半径": "5.18m"}, "125": {"最小转弯半径": "5.29m"}}
    for bad in (html.replace("model-126", "model-125"), html.replace("11.58万", "11.59万"),
                html.replace("series/65", "series/75"), html.replace("500 Pro", "500 Plus"),
                html.replace("2027款", "2026款"), html.replace("<div>5.18m</div>", ""),
                html+row(data["rows"][1]), html+'<script id="__NEXT_DATA__">{"page":"/login-required"}</script>'):
        with pytest.raises(ValueError):
            dcd._comparison_readings(bad, cars)
    for change in (dict(url=m.PAGE+"125-125"), dict(url=m.PAGE+"126-125?key=x"),
                   dict(observedOn="2999-01-01"), dict(extra="unexpected")):
        with pytest.raises(ValueError):
            grid.project(dict(data, **change))


def record(**overrides):
    return dict(dict(source="太平洋汽车", id="1001", seriesId="321", price="10.58", name="500 Pro",
                     series="示例5", year="2027", url="https://price.pcauto.com.cn/sg321/config.html",
                     dimensions={"轴距(mm)": "2740"}, values={m.RADIUS: "5.17"},
                     observedOn="2025-06-02", sha256="e" * 64), **overrides)


def test_missing_zero_grades_and_calendar_ambiguity():
    needs, years, owners = collect.plan([car(**{m.COST: 0, m.BOOT: "0", m.DRAG: "待查"})])
    assert next(iter(needs.values())) == {m.DRAG, m.RADIUS}
    assert years == {"示例5": {"2027"}} and list(owners) == ["125"]
    assert m.restrict([record()], needs) == [record()]
    assert not m.restrict([record(year="2026"), record(name="500 Max"), record(price="11.58")], needs)
    assert not m.restrict([record(), record(id="1002")], needs)
    assert not collect.plan([car(), car(车型名称="500 Max")])[2]
    assert not m.edition("示例5", "2027", "26款 500 Pro", "10.58万")
    assert not m.edition("示例5", "2027", "500 Pro", "10.58万起")
    assert m.edition("示例5", "2027", "500 Pro", "38.1万|38.10万")[-1] == "38.1"
    assert not m.edition("示例5", "2027", "500 Pro", "38.1万|38.11万")
    assert not m.edition("示例5", "2027", "500 Pro", "38.1万|待查")


def test_aws_counters_separate_empty_html_from_valid_pcauto_and_rate_limits():
    raw = {"comparison_audit": [{"status": "empty", "fields": 0, "radii": 0},
                                {"status": "no_metrics", "table": True, "fields": 0, "radii": 0, "axes": 4}]}
    with patch("scripts.pcauto_specs.catalog", return_value={"示例5": "321"}), \
            patch("scripts.pcauto_specs.parse_series", return_value=[record(), record(name="500 Max")]) as get:
        feed = m.active_supplement([car()], [raw], fetch=lambda url: b"test")
        assert get.call_count == 1
    assert [r["name"] for r in feed["records"]] == ["500 Pro"]
    stats = feed["collection"]
    assert stats["page_empty"] == stats["table_no_metrics"] == stats["pcTrims"] == 1
    assert stats["pageRadii"] == 0
    with patch("scripts.pcauto_specs.catalog", side_effect=PermissionError):
        assert m.active_supplement([car()], [raw])["collection"]["directoryErrors"] == 1
    assert not m.active_supplement([car()], [raw], deadline=0)["records"]


def test_equivalent_prices_enable_only_the_requested_historical_year():
    with patch("scripts.pcauto_specs.catalog", return_value={"示例5":"321"}), \
            patch("scripts.pcauto_specs.parse_series", return_value=[record(year="2026")]), \
            patch("scripts.pcauto_specs.year_pages", return_value={"2027":"1234","2024":"4567"}), \
            patch("scripts.pcauto_specs.fetch_year", return_value=[record(),record(name="600 Max")]) as past:
        batch = m.active_supplement([car(官方指导价="10.58万|10.580万")], [], fetch=lambda url: b"test")
    assert past.call_count == 1 and past.call_args.args[1:] == ("321","1234","2027")
    assert batch["collection"]["pcYearTables"] == 1 and len(batch["records"]) == 1


def test_approved_feature_columns_do_not_create_series_or_year_requests():
    from scripts.pcauto_features import read_profile

    filled = {m.COST: "1000", m.RADIUS: "5.3", m.DRAG: "0.26", m.BOOT: "8"}
    complete = car(**filled, 车型名称="500 Max", 懂车帝车型ID="126")
    other = car(**filled, 年款="2024", 车型名称="400 Pro", 懂车帝车型ID="127")
    called = []
    def fetch(url):
        called.append(url)
        return b"page"
    assert not m.active_supplement([complete, other], [], fetch=fetch)["records"]
    assert not called
    features = {"远程启动": "○", "胎压监测系统": "●胎压报警|○胎压显示"}
    profile = {"上市时间": "2025-04", "座位数(个)": "5"}
    trims = [record(features=features, profile=profile), record(id="1002", name="500 Max", features=features),
             record(id="1003", name="Unapproved", features=features)]
    with patch("scripts.pcauto_specs.catalog", return_value={"示例5": "321"}), \
            patch("scripts.pcauto_specs.parse_series", return_value=trims) as parse, \
            patch("scripts.pcauto_specs.year_pages") as archive:
        feed = m.active_supplement([car(), complete, other], [], fetch=fetch)
    assert called == ["https://price.pcauto.com.cn/sg321/config.html"]
    assert parse.call_args.kwargs["read_cell"] is read_profile
    archive.assert_not_called()
    first, second = feed["records"]
    assert first["id"] == "1001" and first["values"] == {m.RADIUS: "5.17"}
    assert second["id"] == "1002" and second["values"] == {}
    assert first["features"] == second["features"] == features
    assert first["profile"] == profile and "profile" not in second
    assert feed["collection"]["pcTrims"] == 1
    assert feed["collection"]["pcFeatureTrims"] == 2
    assert feed["collection"]["pcFeatureFields"] == 4
    assert feed["collection"]["pcProfileTrims"] == 1
    assert feed["collection"]["pcProfileFields"] == 2


def test_historical_edition_uses_the_same_feature_reader_and_approved_scope():
    from scripts.pcauto_features import read_profile

    historical = record(values={}, features={"热泵空调": "×"}, profile={"能源类型": "纯电动"},
                        url="https://price.pcauto.com.cn/s1234/config.html")
    with patch("scripts.pcauto_specs.catalog", return_value={"示例5": "321"}), \
            patch("scripts.pcauto_specs.parse_series", return_value=[]), \
            patch("scripts.pcauto_specs.year_pages", return_value={"2027": "1234", "2024": "4567"}), \
            patch("scripts.pcauto_specs.fetch_year", return_value=[historical]) as past:
        batch = m.active_supplement([car()], [], fetch=lambda url: b"test")
    assert past.call_args.kwargs["read_cell"] is read_profile
    assert past.call_count == 1 and batch["collection"]["pcAttempts"] == 2
    assert batch["collection"]["pcFeatureTrims"] == 1 and not batch["collection"]["pcTrims"]
    assert batch["records"][0]["features"] == historical["features"]
    assert batch["records"][0]["profile"] == historical["profile"]


def test_profile_never_creates_a_trim_or_changes_numeric_only_records():
    needs = m.gap_index([car()])
    profile = {"上市时间": "2025-04", "座位数(个)": "5"}
    assert m.restrict([record(profile=profile)], needs) == [record()]
    assert m.restrict([record(values={}, profile=profile)], needs) == []
    assert m.restrict([record(features={"热泵空调": "○"}, profile={})], needs) == [
        record(features={"热泵空调": "○"})]
    with pytest.raises(ValueError):
        pub.validate(record(profile=profile))
    with pytest.raises(ValueError):
        pub.validate(record(features={}, profile=profile))
    with pytest.raises(ValueError):
        pub.validate(record(source="懂车帝", url=m.PAGE+"1001", features={"热泵空调": "○"}, profile=profile))
    with pytest.raises(ValueError):
        pub.validate(record(features={"热泵空调": "○"}, profile={"上市时间": "2026-13"}))


def test_entity_only_trusts_exact_requested_cars_and_named_fields():
    props = [dict(key="r", text="最小转弯半径"), dict(key="wrong", text="最小转弯直径"),
             dict(key="d", text="风阻系数(Cd)")]
    example = dict(car_id=125, series_id="65", car_name="500 Pro", series_name="示例5", car_year="2027",
                   official_price="10.58万", info={"r":{"value":"5.17m"}, "wrong":{"value":"10.34"},
                                                "d":{"value":"0.213"}})
    data = dict(properties=props, car_info=[dict(example, car_id=126), example])
    [found] = m.parse_entity(data, ["125"], "d" * 64)
    assert found["id"] == "125" and found["values"] == {m.RADIUS: "5.17", m.DRAG: "0.213"}
    example["info"]["r"]["value"] = "5.17m（低速开启时）"
    assert m.RADIUS not in m.parse_entity(data, ["125"], "d" * 64)[0]["values"]
    data["car_info"].append(example)
    assert m.parse_entity(data, ["125"], "d" * 64) == []


@pytest.mark.parametrize("change", [
    dict(id="../12"), dict(url="https://price.pcauto.com.cn/sg1/config.html"),
    dict(values={m.RADIUS: "5.17|5.9"}), dict(values={m.DRAG: "0"}),
    dict(values={"最小转弯直径": "5.17"}), dict(values={m.RADIUS: "NaN"}),
    dict(source="懂车帝", url=m.PAGE+"108"), dict(observedOn="2999-06-02"), dict(sha256="fake"),
])
def test_refuse_off_scope_or_ambiguous_readings(change):
    with pytest.raises(ValueError):
        pub.validate(record(**change))


def test_published_history_bound_to_bytes_and_identity(tmp_path):
    seed = dict(schema=1, baselineSha256="a"*64, records=[record()], collection={})
    newer = record(observedOn="2025-06-04", values={m.RADIUS:"5.19"})
    history = pub.assemble(seed, [newer], None, "test")
    assert history["records"] == [newer]
    with pytest.raises(ValueError, match="reassigned"):
        pub.assemble(seed, [record(year="2026")], None, "test")
    path = tmp_path / m.ASSET
    path.parent.mkdir()
    data = json.dumps([history]).encode()
    path.write_bytes(data)
    ref = dict(path=m.ASSET, size=len(data), sha256=hashlib.sha256(data).hexdigest())
    (path.parent/"manifest.json").write_text(json.dumps(dict(files=dict(additionalDataAssets=[ref]))))
    assert pub.previous(tmp_path) == [newer]
    path.write_bytes(data+b" ")
    with pytest.raises(ValueError, match="digest"):
        pub.previous(tmp_path)


def test_independent_feature_and_numeric_dates_survive_republication(tmp_path):
    numeric = record()
    seed = dict(schema=1, baselineSha256="a"*64, records=[numeric], collection={})
    def batch(*rows):
        return {"schema": 1, "records": list(rows), "collection": {}}
    one = record(observedOn="2025-06-03", sha256="f"*64, url="https://price.pcauto.com.cn/s1234/config.html",
                 values={}, features={"远程启动": "●", "热泵空调": "×"}, profile={"上市时间": "2025-05"})
    first = pub.assemble(seed, [], batch(one), "test")
    assert first["records"] == [numeric] and first["featureRecords"] == [one]
    path = tmp_path / m.ASSET
    path.parent.mkdir()
    body = json.dumps([first]).encode()
    path.write_bytes(body)
    index = dict(path=m.ASSET, size=len(body), sha256=hashlib.sha256(body).hexdigest())
    (path.parent / "manifest.json").write_text(json.dumps(dict(files=dict(additionalDataAssets=[index]))))
    history, features = pub.previous(tmp_path, include_features=True)
    assert history == [numeric] and features == [one]
    two = record(observedOn="2025-06-04", sha256="a"*64, values={m.RADIUS: "5.22"})
    numeric_only = pub.assemble(seed, history, batch(two), "test", feature_history=features)
    assert numeric_only["records"] == [two] and numeric_only["featureRecords"] == [one]
    partial = dict(two, features={"远程启动": "●"})
    unchanged = pub.assemble(seed, history, batch(partial), "test", feature_history=features)
    assert unchanged["records"] == [two] and unchanged["featureRecords"] == [one]
    changed = dict(two, features={"远程启动": "○"})
    newer = pub.assemble(seed, history, batch(changed), "test", feature_history=features)
    assert newer["records"] == [two]
    assert newer["featureRecords"] == [dict(changed, values={})]
    assert "profile" not in newer["featureRecords"][0]
    enhanced = dict(changed, profile={"驱动方式": "后置后驱"})
    enriched = pub.assemble(seed, history, batch(enhanced), "test", feature_history=features)
    assert enriched["records"] == [two]
    assert enriched["featureRecords"] == [dict(enhanced, values={})]
    assert enriched["featureRecords"][0]["profile"] == {"驱动方式": "后置后驱"}
    older = pub.assemble(seed, [two], batch(one), "test", feature_history=newer["featureRecords"])
    assert older == newer
    with pytest.raises(ValueError, match="reassigned"):
        pub.assemble(seed, [], batch(dict(one, name="500 Plus")), "test")
    with pytest.raises(ValueError, match="duplicate"):
        pub.assemble(seed, [], batch(one, one), "test")
    with pytest.raises(ValueError, match="feature archive"):
        pub.assemble(seed, [], None, "test", feature_history=[changed])


@pytest.mark.parametrize("features", [
    {}, [], {"未知配置": "●"}, {"远程启动": "○含加装包"}, {"远程启动": "●|●"},
    {"远程启动": True}, {"远程启动": "-"}, {"热泵空调": "●http://example.invalid"},
    {"蓝牙/数字钥匙": "●蓝牙电话"}, {"胎压监测系统": "显示"}, {"感应雨刷方式": "●"},
    {"手机互联映射": "●CarPlay|●<img>"}, {"导航辅助驾驶": "●城市导航驾驶辅助|"},
])
def test_publication_rejects_malformed_or_non_dictionary_features(features):
    with pytest.raises(ValueError):
        pub.validate(record(features=features))


def test_feature_records_are_pcauto_only_and_never_an_implicit_numeric_reading():
    pub.validate(record(features={"自动大灯": "●|○", "热泵空调": "×"}, values={}))
    with pytest.raises(ValueError, match="feature source"):
        pub.validate(record(source="懂车帝", url=m.PAGE + "1001", features={"远程启动": "●"}))
    with pytest.raises(ValueError, match="reading"):
        pub.validate(record(values={}))


def test_bounded_comparison_falls_back_after_empty_response_not_denial():
    from unittest.mock import MagicMock
    with patch.object(sys, "argv", ["crawl_dongchedi.py"]):
        from scripts import crawl_dongchedi as dcd

    def response(status, body):
        context = MagicMock()
        context.__enter__.return_value.status_code = status
        context.__enter__.return_value.iter_content.return_value = [body]
        return context
    table = ('<table><tr><td data-column="1" data-id="125">示例5 2027款 500 Pro</td></tr>'
             '<tr><th>官方售价</th><td data-column="1"><div class="content">10.58万</div>'
             '<button class="sugdealer-btn" data-series_id="65" data-car_id="125">询底价</button></td></tr>'
             '<tr><th>最小转弯半径</th><td data-column="1">5.17m</td><td data-column="-1"></td></tr>'
             '<tr><th>最小转弯直径</th><td data-column="1">10.34m</td></tr></table>').encode()
    rows = [dict(car_id="125", series_id="65", car_year="2027", car_name="500 Pro",
                 series_name="示例5", official_price="10.58万")]
    audit, records = [], []
    rows.append(dict(rows[0], car_id="126", car_name="改装车", official_price=None))
    with patch("requests.get", side_effect=[response(200, b""), response(200, table)]) as get:
        assert dcd._fetch_comparison(rows, "65", audit, records) == {"125":{"最小转弯半径":"5.17m"}}
        assert get.call_count == 2 and get.call_args.args[0] == m.TABLE+"125"
        assert [r["status"] for r in audit] == ["empty", "valid"]
        assert audit[0]["unmatched"] == 1 and get.call_args_list[0].args[0] == m.PAGE+"125"
        assert records[0]["source"] == "懂车帝"
        pub.validate(dict(records[0], observedOn="2025-06-02"))
    with patch("requests.get", return_value=response(429, b"")) as get:
        assert not dcd._fetch_comparison(rows, "65") and get.call_count == 1
    with pytest.raises(ValueError, match="series"):
        dcd._comparison_readings(table.decode().replace('data-series_id="65"', 'data-series_id="68"'),
                                 {"125": rows[0]})
