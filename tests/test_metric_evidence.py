"""Source-level regressions. No network, cookies or real vehicle payloads needed."""
import hashlib
import json
import sys
from unittest.mock import patch

import pytest

from scripts import collect_metric_gaps as collect
from scripts import metric_evidence as m
from scripts import publish_metrics as pub


def car(**overrides):
    return dict({"车系": "示例5", "年款": "2027", "车型名称": "示例5 2027款 500 Pro",
                 "懂车帝车型ID": "125", "官方指导价": "10.58万", "数据来源": "仅懂车帝"}, **overrides)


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
