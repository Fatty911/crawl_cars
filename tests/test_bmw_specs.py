"""Synthetic BMW China component fixtures. No live documents or network required."""
from hashlib import sha256
import json

import pytest

from deploy.oem import bmw_specs, brand_tables, trim_tables


def _route(code):
    return next(s for s in bmw_specs.routes() if s[0] == "bmwWeb" + code)


def _document(*codes):
    result = {"series": {}, "spec_sheet": {}, "spec_sheet_title": {}}
    for code in codes:
        result["series"][code] = bmw_specs.MODELS[code][1]
        result["spec_sheet_title"][code] = [
            {"id": "tec", "spec_child_title": {"size": "车长/车宽/车高（毫米）", "wb": "轴距（毫米）"}},
            {"id": "comfort", "spec_child_title": {"engine": "远程发动机启动", "service": "远程售后服务",
                "audio": "音响", "pack": {"value": "可选套装", "child": {"pump": "热泵空调"}}}},
        ]
        result["spec_sheet"][code] = [
            {"name_cn": name, "price": price, "vg_code": code + "_V" + str(i),
             "specs": {"tec": {"wb": "2870", "size": "4780/1850/1560"},
                       "comfort": {"service": "Y", "engine": start, "audio": "OPT",
                                   "pack": {"value": "N", "child": {"pump": "Y"}}}}}
            for i, (name, price, start) in enumerate([
                ("示例版 (7座)", "￥ 219,900", "□ ￥3,100"), ("马年版", "￥ 239,000", "Y")])
        ]
    return result


def _html(data, dates):
    source = json.dumps(data, ensure_ascii=False).replace('"', r'\x22')
    return f"""<div class="ds2-specsheet-container"><div ng-app="specApp">
    <script>var jsonData = JSON.parse('{source}');</script>
    <div class="specsheet-page" ng-init="hidePrice = 'false' === 'true'; init();">
    <span>标准装备</span><span>选择装备</span><span>恕无法供应</span><span>建议零售价</span>
    <div ng-switch-when="Y">■</div><div ng-switch-when="N">—</div><div ng-switch-when="OPT">□</div>
    </div></div></div><p>生产月为2024年1月后的车型搭载新导航。</p>
    <p>以上配置信息和数据适用于{dates}。请咨询经销商。</p>""".encode()


def _parse(raw, code="G48", brand="宝马", url=None):
    key, source, series = _route(code)
    return brand_tables.parse(key, url or source, brand, series, raw,
                              trim_tables.catalogue_fields, trim_tables.price, trim_tables.compact)


def test_named_columns_use_their_production_scope_and_own_price():
    dates = "生产月为2026年9月后（含9月）的2027款BMW X3车型及生产月为2026年2月后（含2月）的BMW X3长轴距版马年版车型"
    raw = _html(_document("G48"), dates)
    doc = _parse(raw)
    assert doc["sha256"] == sha256(raw).hexdigest()
    first, special = doc["trims"]
    assert (first["modelCode"], first["variantCode"]) == ("G48", "G48_V0")
    assert (first["year"], first["validFrom"], first["price"]) == ("2027", "2026-09", "21.99")
    assert (special["year"], special["validFrom"], special["price"]) == ("", "2026-02", "23.9")
    assert first["values"]["轴距(mm)"] == "2870"
    assert first["values"]["座位数(个)"] == "7"
    assert "座位数(个)" not in special["values"]
    fields = dict(first["values"].cells)
    assert fields["远程发动机启动"] == "○"
    assert fields["远程发动机启动·选装价格(元)"] == "3100"
    assert fields["音响"] == "○"
    assert fields["可选套装"] == "×" and "热泵空调" not in fields
    assert fields["套装·可选套装·热泵空调"] == "●"
    assert dict(special["values"].cells)["远程发动机启动"] == "●"


def test_shared_page_has_distinct_series_and_production_months_with_one_fetch():
    data = _document("G68", "G60")
    data["spec_sheet"]["G60"][0]["specs"]["comfort"]["engine"] = "N"
    data["spec_sheet"]["G60"][0]["specs"]["tec"]["wb"] = "2700"
    raw = _html(data, "生产月为2026年9月后（含9月）的BMW 5系车型及生产月为2026年2月后（含2月）的BMW 5系长轴距版马年版")
    calls = []
    sources = [_route("G68"), _route("G60")]
    catalog = [{"brand": "宝马", "sources": sources}]
    def fetch(url):
        calls.append(url)
        return raw
    docs, _, _ = brand_tables.scan(catalog, {}, fetch, trim_tables.catalogue_fields, trim_tables.price,
                                    trim_tables.compact, float("inf"), 123, workers=1)
    assert calls == [sources[0][1]]
    domestic, imported = docs
    assert (domestic["series"], imported["series"]) == ("宝马5系", "宝马5系(进口)")
    assert domestic["trims"][0]["values"]["轴距(mm)"] == "2870"
    assert imported["trims"][0]["values"]["轴距(mm)"] == "2700"
    assert dict(imported["trims"][0]["values"].cells)["远程发动机启动"] == "×"
    assert domestic["trims"][1]["validFrom"] == "2026-02"
    assert imported["trims"][1]["validFrom"] == "2026-09"


@pytest.mark.parametrize("bad", ["生产月为2026年3月后（含2月）的BMW X3车型",
                                 "生产月为2026年3月后（含3月）的BMW X5车型",
                                 "生产月为2026年3月前（不含3月）的BMW X3车型"])
def test_unrelated_dates_and_ambiguous_coverage_cannot_bind(bad):
    assert _parse(_html(_document("G48"), bad)) is None


def test_reject_mismatched_route_headers_ambiguous_columns_and_hidden_list_prices():
    dates = "确认生产月为2026年3月后（含3月）的BMW X3车型"
    data = _document("G48")
    raw = _html(data, dates)
    assert _parse(raw, brand="其他") is None
    assert _parse(raw, url="https://example.invalid/specsheet.html") is None
    for broken in [raw.replace(b"'false'", b"'true'"), raw.replace(b'when="Y"', b'when="A"'),
                   raw.replace(b"JSON.parse(", b"notJSON.parse(")]:
        with pytest.raises(ValueError):
            _parse(broken)
    data["spec_sheet"]["G48"][0]["price"] = "￥ 199,000 起"
    remaining = _parse(_html(data, dates))["trims"]
    assert len(remaining) == 1 and remaining[0]["name"] == "马年版"
    data["spec_sheet"]["G48"][0]["name_cn"] = "马年版"
    assert _parse(_html(data, dates)) is None


def test_coupe_convertible_and_i4_production_scopes_parse_cleanly():
    raw_i4 = _html(_document("G26BEV"), "生产月为2026年9月后（含9月）的纯电动BMW i4车型")
    doc_i4 = _parse(raw_i4, code="G26BEV")
    assert doc_i4 and doc_i4["series"] == "宝马i4" and doc_i4["trims"][0]["validFrom"] == "2026-09"
    raw_m4 = _html(_document("G82"), "生产月为2026年11月后（含11月）的BMW M4双门轿跑车型")
    doc_m4 = _parse(raw_m4, code="G82")
    assert doc_m4 and doc_m4["series"] == "宝马M4" and doc_m4["trims"][0]["validFrom"] == "2026-11"
    raw_m4c = _html(_document("G83"), "生产月为2026年11月后（含11月）的BMW M4敞篷轿跑车型")
    doc_m4c = _parse(raw_m4c, code="G83")
    assert doc_m4c and doc_m4c["series"] == "宝马M4" and doc_m4c["trims"][0]["validFrom"] == "2026-11"
    # Cross-body scope must not bind G82 to a convertible-only notice.
    assert _parse(_html(_document("G82"), "生产月为2026年11月后（含11月）的BMW M4敞篷轿跑车型"), code="G82") is None


def test_bmw_sitemap_auto_discovers_new_models_and_rejects_external_urls():
    xml = (
        "<urlset>"
        "<url><loc>https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html</loc></url>"
        "<url><loc>https://www.bmw.com.cn/zh/all-models/m-series/m3-touring/2025/specsheet.html</loc></url>"
        "<url><loc>https://evil.invalid/zh/all-models/m-series/m3/2024/specsheet.html</loc></url>"
        "</urlset>"
    ).encode()
    urls = bmw_specs.sitemap_urls(xml)
    assert urls == [
        "https://www.bmw.com.cn/zh/all-models/m-series/m3-touring/2025/specsheet.html",
        "https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html",
    ]
    assert bmw_specs.infer_series("G80", "BMW M3", trim_tables.compact) == "宝马M3"
    assert bmw_specs.infer_series("G81", "BMW M3 旅行版", trim_tables.compact) == "宝马M3"
    assert bmw_specs.infer_series("G42", "BMW 2系双门轿跑车", trim_tables.compact) == "宝马2系"
    assert bmw_specs.infer_series("G60BEV", "纯电动BMW i5 M60", trim_tables.compact) == "宝马i5(进口)"
    assert bmw_specs.infer_series("G70_M", "BMW 7系", trim_tables.compact) == "宝马7系"

    m3_data = _document("G48")
    m3_data["series"] = {"G80": "BMW M3"}
    m3_data["spec_sheet"] = {"G80": m3_data["spec_sheet"].pop("G48")}
    m3_data["spec_sheet_title"] = {"G80": m3_data["spec_sheet_title"].pop("G48")}
    m3_html = _html(m3_data, "生产月为2026年11月后（含11月）的BMW M3车型")
    catalog = [{"brand": "宝马", "sources": [["bmwMap", bmw_specs.SITEMAP, ""]]}]
    def fetch(url):
        if url == bmw_specs.SITEMAP:
            return b"<urlset><url><loc>https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html</loc></url></urlset>"
        if url == "https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html":
            return m3_html
        raise ValueError(url)
    docs, status, _ = brand_tables.scan(catalog, {}, fetch, trim_tables.catalogue_fields, trim_tables.price,
                                        trim_tables.compact, float("inf"), 123, workers=1)
    assert len(docs) == 1 and docs[0]["id"] == "cn:bmwWebG80" and docs[0]["series"] == "宝马M3"
    assert status["宝马"]["bmwMap"] == "catalogue"

    # Transient specsheet timeout under a healthy sitemap must carry over cn:bmwWebG80 via bmwAuto<hash>.
    prev = {"documents": [dict(docs[0], checked=100)]}
    def fetch_spec_timeout(url):
        if url == bmw_specs.SITEMAP:
            return b"<urlset><url><loc>https://www.bmw.com.cn/zh/all-models/m-series/m3/2024/specsheet.html</loc></url></urlset>"
        raise TimeoutError("specsheet timed out")
    docs_to, _, _ = brand_tables.scan(catalog, prev, fetch_spec_timeout, trim_tables.catalogue_fields,
                                      trim_tables.price, trim_tables.compact, float("inf"), 200, workers=1)
    assert [d["id"] for d in docs_to] == ["cn:bmwWebG80"]

    # Menu outage must never override an explicit non-outage refusal (http_403) on a known doc.
    known_url = "https://www.bmw.com.cn/zh/all-models/x-series/x3/2025/specsheet.html"
    catalog_with_known = [{"brand": "宝马", "sources": [
        ["bmwWebG48", known_url, "宝马X3"],
        ["bmwMap", bmw_specs.SITEMAP, ""],
    ]}]
    prev_refused = {"documents": [
        {"id": "cn:bmwWebG48", "brand": "宝马", "series": "宝马X3", "url": known_url, "checked": 100, "sha256": "a" * 64, "trims": []},
        dict(docs[0], checked=100),
    ]}
    def fetch_mixed(url):
        if url == bmw_specs.SITEMAP:
            raise TimeoutError("sitemap timed out")
        raise RuntimeError("http_403")
    docs_mix, _, _ = brand_tables.scan(catalog_with_known, prev_refused, fetch_mixed, trim_tables.catalogue_fields,
                                       trim_tables.price, trim_tables.compact, float("inf"), 200, workers=1)
    assert [d["id"] for d in docs_mix] == ["cn:bmwWebG80"]
