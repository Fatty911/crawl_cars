"""Synthetic Chinese model menu and column-alignment checks. No live requests."""
import json

import pytest

from deploy.oem import benz_specs as benz, trim_tables as tables


URL = ("https://asset.prod.cms.mercedes-benz.com.cn/dots-common/API+Uploads/"
       "DOTS_VMD_Brochure_PDF_Desktop_20260101000000_0000000000.pdf")


def _entry(name, url=URL):
    return dict(cnName=name, brand=["MB"], status="Published", brochurePdfDesktop={"url": url})


def _body(kind, family, *models):
    return {"cnName": kind, "classes": [dict(cnName=family, status="Published", models=list(models))]}


def _menu(*bodies):
    return benz.menu(json.dumps({"data": {"vehicleList": {"bodyStyles": list(bodies)}}}).encode())


def test_menu_requires_published_chinese_model_and_exact_desktop_origin():
    raw = _entry("长轴距E级轿车")
    assert _menu(_body("轿车", "E级", raw)) == [("benzEL", URL, "奔驰E级")]
    assert benz.trusted_url(URL.replace("+", "%20"))
    for link in (URL + "?more", URL + "#page=4", URL.replace("Desktop", "Mobile"),
                 URL.replace(".com.cn", ".com.cn.example"), URL.replace("https://", "http://"),
                 URL.replace("API+Uploads", "API/../Uploads"), None):
        assert not benz.trusted_url(link)
        assert not _menu(_body("轿车", "E级", _entry("长轴距E级轿车", link)))
    for changes in [dict(status="Draft"), dict(brand=["AMG"]), dict(cnName="标准轴距E级车运动版")]:
        assert not _menu(_body("轿车", "E级", {**raw, **changes}))
    assert not _menu(_body("SUV", "E级", raw))
    assert not _menu(_body("轿车", "C级", raw))
    assert not _menu(_body("轿车", "E级", raw, _entry("长轴距E级轿车", URL.replace("0000000000.pdf", "1234567890.pdf"))))
    assert not _menu(_body("轿车", "E级", raw), _body("SUV", "GLB", _entry("GLB SUV")))


def _pages(cover, headers):
    return [
        "梅赛德斯-奔驰" + cover,
        f"车型参数 {headers}\n额定功率（千瓦[马力]/转每分） 100[140]/5450 110 [150]/5100\n"
        "轴距（毫米） 2810 2860\n车长 / 车宽 / 车 高（ 毫米 ） 4750/1850/1500 4770/1860/1480\n"
        "前轮胎 / 车轮 205/60 R17 225/45 R19\n最高车速（公里/小时） 180 210\n"
        "限时优惠价（人民币） 141,200 151,200\n厂商建议零售价格（人民币） 171,200 171,200",
        f"● 标准配备 √ 该车型选装配备 - 未配备\n内部 {headers}\n"
        "座椅加热 ● √\n前排通风 - ●\n可选组件 ¥ 0 ¥ 3,000\n"
        "远程车控（含发动机启动）（有效期3年） ● -\n缺列 ●\n多列 ● ● -",
    ]


def _read(pages, key="benzCL"):
    return benz._columns(pages, key, tables.price, tables.compact)


@pytest.mark.parametrize("key,cover,headers", [
    ("benzCL", "长轴距 C 级车", "C 100 L 轿车\nC 100 L 运动轿车"),
    ("benzEL", "长轴距 E 级车", "E 100 L 测试甲版轿车\nE 100 L 测试乙版轿车"),
    ("benzGLB", "GLB SUV", "GLB 100 甲型\nGLB 100 乙版"),
])
def test_official_prices_and_all_eligible_configuration_columns_stay_separate(key, cover, headers):
    records, metadata = _read(_pages(cover, headers), key)
    assert len(records) == 2
    assert set(metadata) == {tables.compact(line) for line in headers.splitlines()}
    assert all(not x["year"] for x in metadata.values())
    left, right = records
    assert left[1] == right[1] == "17.12"
    a, b = dict(left[2]), dict(right[2])
    assert a["前轮胎/车轮"] == "205/60R17" and b["前轮胎/车轮"] == "225/45R19"
    assert a["座椅加热"] == "●" and b["座椅加热"] == "○"
    assert a["前排通风"] == "×" and b["前排通风"] == "●"
    assert a["可选组件"] == "¥0" and b["可选组件"] == "¥3,000"
    assert a["远程车控(含发动机启动)(有效期3年)"] == "●"
    assert all(name not in a for name in ("缺列", "多列"))
    assert tables.catalogue_fields(left[2])["长(mm)"] == "4750"
    assert tables.catalogue_fields(right[2])["轴距(mm)"] == "2860"


def test_changed_layout_must_not_reassign_a_neighbouring_trim():
    pages = _pages("长轴距 C 级车", "C 100 L 轿车\nC 100 L 运动轿车")
    example = pages[2].replace("C 100 L 轿车\nC 100 L 运动轿车", "C 100 L 运动轿车\nC 100 L 轿车")
    rows, _ = _read([*pages[:2], example])
    assert all("座椅加热" not in dict(row[2]) for row in rows)
    for invalid in (pages[1].replace("厂商建议零售价格", "活动价格"),
                    pages[1].replace(" 171,200", "", 1), pages[1].replace("轴距", "轮距"),
                    pages[1].replace("运动轿车", "轿车")):
        assert _read([pages[0], invalid, pages[2]]) == ([], {})
    assert _read(pages + [pages[1]]) == ([], {})
    assert _read(pages, "benzGLB") == ([], {})
    assert not benz.columns("benzEL", b"%PDF", "奔驰C级", tables.price, tables.compact)[0]


def test_frozen_documents_respect_each_origins_hold_and_require_exact_bytes(monkeypatch):
    from hashlib import sha256
    from deploy.oem import brand_tables

    payload = b"example"
    ref = ["benzEL", URL, "奔驰E级"]
    monkeypatch.setattr(benz, "known_guides", lambda: [(ref, sha256(payload).hexdigest())])
    item = {"brand": "奔驰", "sources": [["benznew", URL.replace("0000000000.pdf", "1111111111.pdf"), "奔驰GLC"]]}
    calls = []
    def run(holds, response):
        def fetch(url):
            calls.append(url)
            return response
        return brand_tables.scan([item], {"brandHolds": holds}, fetch, tables.catalogue_fields,
                                 tables.price, tables.compact, float("inf"), 1, workers=1)
    held = ["www.mercedes-benz.com.cn"]
    _, states, _ = run(held, b"unrecognized")
    assert benz.MENU not in calls and URL in calls
    assert states["奔驰"]["benzEL"] == "document_changed"
    calls.clear()
    _, states, _ = run(held + ["asset.prod.cms.mercedes-benz.com.cn"], payload)
    assert not calls and states["奔驰"]["benzEL"] == "access_on_hold"
    _, states, _ = run(held, payload)
    assert states["奔驰"]["benzEL"] == "no_verified_columns"


@pytest.mark.parametrize("key,cover,headers", [
    ("benzGLS", "梅赛德斯-奔驰 GLS SUV", "GLS 100 4MATIC 经典版\nGLS 100 4MATIC 乙型"),
    ("benzGLEL", "全新梅赛德斯-奔驰长轴距 GLE SUV", "GLE 100 L 4MATIC 甲版\nGLE 200 L 4MATIC 100周年纪念版"),
    ("benzMayGLS", "梅赛德斯-迈巴赫 GLS SUV", "梅赛德斯-迈巴赫 GLS 100 甲版\n梅赛德斯-迈巴赫 GLS 200 乙版"),
    ("benzMayS", "新一代梅赛德斯-迈巴赫 S级轿车", "梅赛德斯-迈巴赫 S 100\n梅赛德斯-迈巴赫 S 200 特别版"),
])
def test_new_body_families_preserve_exact_identity_and_remote_service_scope(key, cover, headers):
    pages = _pages("", headers)
    pages[0] = "具体车型配置以经销商店内实车为准\n" + cover
    pages[2] = pages[2].replace("远程车控（含发动机启动）（有效期3年） ● -", "远程服务增强版（有效期3年） ● －")
    records, _ = _read(pages, key)
    assert [row[0] for row in records] == [
        tables.compact(line).removeprefix("梅赛德斯-迈巴赫") for line in headers.splitlines()]
    first, second = (dict(row[2]) for row in records)
    assert first["远程服务增强版(有效期3年)"] == "●"
    assert second["远程服务增强版(有效期3年)"] == "×"
    assert not any("启动" in k for k in first)
    assert _read(["梅赛德斯-AMG GLS SUV", *pages[1:]], key) == ([], {})
    if key == "benzGLEL":
        bad = [pages[0], pages[1].replace(" L 4MATIC", " 4MATIC"), pages[2]]
        assert _read(bad, key) == ([], {})
    else:
        assert _read(pages, "benzGLEL") == ([], {})


def test_wrapped_label_and_fullwidth_marks_keep_options_and_price_footnotes_separate():
    pages = _pages("长轴距 E 级车", "E 100 L 测试甲版轿车\nE 100 L 测试乙版轿车")
    pages[2] += ("\n定速巡航 ● －\n车门\n照明组件\n● √\n自动空调\n（双温区）\n－ ●\n"
                 "方向盘 ¥ 0 1 ●\n娱乐系统 ● ¥ 13,5001\n1包含在增强组件内")
    records, _ = _read(pages, "benzEL")
    first, second = (dict(row[2]) for row in records)
    assert first["方向盘"] == "¥0※1" and second["娱乐系统"] == "¥13,500※1"
    assert first["车门照明组件"] == "●" and second["车门照明组件"] == "○"
    assert first["自动空调(双温区)"] == "×" and second["自动空调(双温区)"] == "●"
    assert "娱乐系统" not in dict(_read([*pages[:2], pages[2].split("\n1包含")[0]], "benzEL")[0][1][2])


def test_new_menu_profiles_do_not_mix_namesakes_or_other_divisions():
    sub = _entry("梅赛德斯-迈巴赫GLS SUV")
    sub["brand"] = ["MAYBACH"]
    assert _menu(_body("SUV", "GLS", sub)) == [("benzMayGLS", URL, "迈巴赫GLS")]
    assert not _menu(_body("SUV", "GLS", {**sub, "brand": ["AMG"]}))
    assert not _menu(_body("SUV", "GLS", _entry("GLS SUV"), sub))
    assert not _menu(_body("SUV", "GLE", _entry("GLE SUV")))
    assert _menu(_body("SUV", "长轴距GLE", _entry("全新梅赛德斯-奔驰长轴距GLE SUV"))) == [
        ("benzGLEL", URL, "奔驰GLE")]
    pinned = list(benz.known_guides())
    assert {ref[0] for ref, _ in pinned} == set(benz.ARCHIVED_GUIDES)
    assert len({ref[1] for ref, _ in pinned}) == len(pinned)
