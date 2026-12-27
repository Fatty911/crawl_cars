"""Offline checks for PCauto's SSR catalogue and edition-specific measurements."""
import hashlib

import pytest

from scripts import pcauto_specs as pc


def _model(native, title, price):
    return (f'<div class="table-cell"><a class="car-model-name" href="{pc.ROOT}m{native}/?ad=12">'
            f'<span title="示例车 {title}">示例车 {title}</span></a>'
            '<div class="official-price"><span class="prefix">指导价：</span>'
            f'<span class="price">{price}</span></div></div>')


def _metric(label, *cells):
    return (f'<div data-key="parameter" class="table-row"><div class="table-cell table-is-label">{label}</div>'
            + "".join(f'<div class="table-cell">{v}</div>' for v in cells) + '</div>')


def _table(extra="", *, path="sg21", radius=("5.17", "-", "5.81")):
    # The unpriced middle header still reserves a slot. Keep the third column
    # aligned and ensure a similarly named car from another year stays separate.
    return (f'<html><head><link rel="canonical" href="{pc.ROOT}{path}/config.html"></head><body>'
            '<a href="/sg21/#ad=5">示例车</a><a href="/sg21/config.html">全部在售</a>'
            '<a href="/s40/config.html">27款</a><a href="/s41/config.html">2026款</a>'
            '<div class="table-wrapper"><div class="js-sticky-header"><div class="table-row">'
            '<div class="table-cell table-is-label">共3款车型</div>'
            + _model(110, "2027款 560 Pro", "10.58万") + _model(111, "2027款 630 Ultra", "-")
            + _model(112, "2026款 560 Pro", "10.58万") + '</div>'
            '<div class="table-row"><div class="table-cell">经销商报价</div></div></div>'
            + _metric("最小转弯半径(m)", *radius) + extra + '</div></body></html>').encode()


def test_catalog_literal_and_interned_names_without_eval():
    raw = ('<script>window.__NUXT__=(function(a,b,c){return {list:['
           '{id:a,name:b,pcUrl:c,photoNodeId:c},{id:123,name:"例车二",pcUrl:c,photoNodeId:c},'
           '{id:22,name:"重名",pcUrl:c,photoNodeId:c},{id:23,name:"重名",pcUrl:c,photoNodeId:c},'
           '{id:38,name:"车系甲",pcUrl:c,photoNodeId:c},{id:38,name:"车系乙",pcUrl:c,photoNodeId:c}'
           ']}}(21,"示例车",null))</script>').encode()
    assert pc.catalog({pc.ROOT: raw}.__getitem__) == {"示例车": "21", "例车二": "123"}
    for bad in [raw.replace(b"null", b"load()"), raw + raw, b"<html>loading</html>", b""]:
        with pytest.raises(ValueError):
            pc.catalog(lambda url: bad)


def test_series_source_proof_units_and_dimensions():
    page = _table(_metric("前备厢容积(L)", "56", "-", "0") + _metric("风阻系数", "0.201", "-", "0.25")
                  + _metric("6万公里保养总成本预估(元)", "1234.0", "-", "6000")
                  + _metric("长×宽×高(mm)", "4430×1880×1510", "-", "4460×1880×1500")
                  + _metric("轴距(mm)", "2735", "-", "2620") + _metric("轴距(mm)", "2735", "-", "2630")
                  + _metric("长(mm)", "4430", "-", "4460-4600") + _metric("宽(m)", "2", "-", "2"))
    url = pc.ROOT + "sg21/config.html"
    first, third = pc.fetch_series({url: page}.__getitem__, "21")
    assert first == {
        "source": "太平洋汽车", "url": url, "sha256": hashlib.sha256(page).hexdigest(),
        "seriesId": "21", "series": "示例车", "id": "110", "year": "2027", "name": "560 Pro", "price": "10.58",
        "values": {"最小转弯半径(m)": "5.17", "前备厢容积(L)": "56", "风阻系数(Cd)": "0.201",
                   "6万公里保养总成本预估(元)": "1234"},
        "dimensions": {"长(mm)": "4430", "宽(mm)": "1880", "高(mm)": "1510", "轴距(mm)": "2735"},
    }
    assert third["id"] == "112" and third["year"] == "2026"
    assert third["values"]["最小转弯半径(m)"] == "5.81" and third["values"]["前备厢容积(L)"] == "0"
    assert third["dimensions"] == {"宽(mm)": "1880", "高(mm)": "1500"}
    assert pc.parse_series(page, "21", years=[2027]) == [first]


def test_history_explicit_request_only_and_no_mixed_edition():
    page = _table()
    assert pc.year_pages(page, "21") == {"2027": "40", "2026": "41"}
    url = pc.ROOT + "s41/config.html"
    older, = pc.fetch_year({url: _table(path="s41")}.__getitem__, "21", "41", 2026)
    assert older["id"] == "112" and older["url"] == url
    assert pc.year_pages(_table('<a href="/s42/config.html">26款</a>'), "21") == {"2027": "40"}
    with pytest.raises(ValueError):
        pc.fetch_year(lambda _: _table(path="s41"), "22", "41", 2026)
    with pytest.raises(ValueError):
        pc.fetch_series(lambda _: page, "../sg21")


@pytest.mark.parametrize("radius", ["-", "5.2（特定模式）", "5.2-5.8", "约5.2", "1.2", "19", "5.42英尺",
                                    "<span>5</span><span>.17</span>", "5.17<sup>*</sup>"])
def test_invalid_radius_never_inherits_another_cell_or_diameter(radius):
    page = _table(_metric("最小转弯直径(m)", "10.34", "-", "11.62"), radius=(radius, "5.2", "5.81"))
    assert pc.parse_series(page, "21", years="2027")[0]["values"] == {}


def test_reject_inconsistent_headers_or_unattributable_rows():
    page = _table()
    for bad in [b"", b"  ", b"<html>waiting</html>", _table(path="sg22"), page.replace(b"m112/", b"m110/"),
                page.replace(b"m112/", b"../m112/"), _table(radius=("5.1", "5.2")),
                _table(_metric("最小转弯半径(m)", "4.2", "4.8", "5.4")),
                page.replace(b"560 Pro", b"560 Pro Plus", 1)]:
        with pytest.raises(ValueError):
            pc.parse_series(bad, "21")
