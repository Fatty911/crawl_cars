"""Synthetic manufacturer tables. Keep price basis, spans and model identity independent."""
from deploy.oem import other_specs as specs, trim_tables as tables


def parse(key, series, page):
    return specs.columns(key, page.encode(), series, tables.price, tables.compact)


def test_haval_headers_tie_each_column_to_its_price_and_equipment():
    def line(*cells):
        title, *values = cells
        return (f'<div class="cell"><div class="cell-box cell-box-first">{title}</div>' +
                "".join(f'<div class="cell-box">{v}</div>' for v in values) + "</div>")
    body = "".join(line(*row) for row in [
        ("配置名称", "甲", "乙"), ("建议零售价（万元）", "14.99", "15.99"),
        ("长*宽*高(mm)", "4820*1870*1910", "4820*1870*1910"), ("轴距（mm）", "2820", "2820"),
        ("发动机排量（L）", "2.0", "2.4"), ("四驱形式", "适时四驱", "分时四驱"),
        ("座椅加热", "○", "●"), ("能源类型", "汽油", "柴油")])
    page = ('<title>二代哈弗H9 2026款参数配置表</title><div class="all">'
            '<div class="title-box"><div class="left-box">二代哈弗H9车型配置</div></div>'
            '<div class="table-box">' + body + "</div></div>")
    records, metadata = parse("haval", "哈弗H9", page)
    assert [(n, p) for n, p, _ in records] == [("甲", "14.99"), ("乙", "15.99")]
    assert dict(records[1][2])["座椅加热"] == "●"
    assert metadata["乙"]["fuel"] == "柴油" and metadata["乙"]["year"] == "2026"
    assert parse("haval", "哈弗H5", page) == ([], {})
    assert parse("haval", "哈弗H9", page.replace("建议零售价", "限时价格")) == ([], {})
    assert parse("haval", "哈弗H9", page.replace('<div class="cell-box">乙</div>', "")) == ([], {})


def test_dfpv_expands_only_explicit_widths_and_never_borrows_the_next_column():
    def line(title, *values):
        pieces = "".join(f'<div style="width: {width}%;">{cell}</div>' for width, cell in values)
        return (f'<div class="car_model_config"><div>{title}</div>'
                f'<div class="head-attr-content">{pieces}</div></div>')
    body = line("车型名称", (25, "一"), (25, "二"), (25, "三"), (25, "四"))
    body += line("官方指导价", (50, "125800元"), (50, "135800元"))
    body += line("整备质量(kg)", (25, "1610"), (50, "1640"), (25, "1660"))
    body += line("座椅加热", (50, "○"), (50, "●"))
    body += line("能源类型", (100, "纯电")) + line("轴距(mm)", (100, "2810"))
    body += line("CLTC纯电续航(km)", (100, "520")) + line("天窗", (100, "●"))
    page = ('<div class="config_box"><div class="middle_select">'
            '<div class="car_name">东风风神L7</div></div>' + body + '</div>')
    records, metadata = parse("dfpvL7", "东风风神L7", page)
    assert [dict(row[2])["整备质量(kg)"] for row in records] == ["1610", "1640", "1640", "1660"]
    assert [dict(row[2])["座椅加热"] for row in records] == ["○", "○", "●", "●"]
    assert metadata["四"]["distance"] == "520"
    assert parse("dfpvL7", "东风风神L7", page.replace("50%", "40%", 1)) == ([], {})
    assert parse("dfpvL7", "东风风神L7", page.replace("东风风神L7", "东风风神L8Y")) == ([], {})


def test_pdf_geometry_requires_complete_rows_and_real_spans():
    columns = [(540, 756), (763, 979), (985, 1201)]
    merged = [(540, 979), (985, 1201)]
    cells = [(605, "共"), (633, "用"), (1000, "三")]
    assert specs._span_values(cells, merged, columns) == ["共用", "共用", "三"]
    assert not specs._span_values(cells, [(540, 979)], columns)
    assert not specs._span_values(cells, columns, columns)
    assert not specs._span_values(cells + [(1305, "外")], merged, columns)
    assert not specs._span_values(cells, [(540, 979), (763, 1201)], columns)
    assert specs.columns("saicA5", b"<html/>", "奥迪A5L Sportback", tables.price, tables.compact) == ([], {})


def test_equipment_guide_ignores_special_prices_and_refuses_reordered_pages(monkeypatch):
    import pypdf

    class Cover:
        def extract_text(self):
            return "上汽奥迪 A5L Sportback 2026焕新款 装备表"

    class Guide:
        is_encrypted = False
        pages = [Cover(), None, 2, 3, 4, 5, 6]

    bounds = [(540 + 222*i, 756 + 222*i) for i in range(6)]
    order = list(range(6))

    def positions(page):
        versions = order if page == 4 else list(range(6))
        rows = [(975, [(x, "A5L Sportback 2026焕新款") for x, _ in bounds]),
                (962, [(x, f"TFSI {grade}型") for (x, _), grade in zip(bounds, versions)])]
        if page == 2:
            rows.extend([(880, [(80, "市场指导价格"), (550, " ".join(["¥350,000"]*6))]),
                         (838, [(80, "限时价格"), (550, " ".join(["¥290,000"]*6))])])
        segments = {948: bounds}
        for i in range(6):
            y = 780 - 30*i
            rows.append((y, [(80, "项目" + str(i)), (1200, "共同值")]))
            segments[y-10] = [(540, bounds[-1][1])]
        return rows, segments

    monkeypatch.setattr(pypdf, "PdfReader", lambda file: Guide())
    monkeypatch.setattr(specs, "_pdf_rows", positions)
    records, _ = parse("saicA5", "奥迪A5L Sportback", "%PDF")
    assert [row[1] for row in records] == ["35"] * 6
    order.reverse()
    assert parse("saicA5", "奥迪A5L Sportback", "%PDF") == ([], {})


def test_haval_sitemap_auto_discovers_new_slugs_and_infers_series():
    xml = (
        "<urlset>"
        "<url><loc>https://www.haval.com.cn/configure/h9/</loc></url>"
        "<url><loc>https://www.haval.com.cn/configure/h10/</loc></url>"
        "<url><loc>https://evil.invalid/configure/h11/</loc></url>"
        "</urlset>"
    ).encode()
    assert specs.haval_sitemap(xml) == [["havalh10", "https://www.haval.com.cn/configure/h10/", ""]]
    def line(*cells):
        title, *values = cells
        return (f'<div class="cell"><div class="cell-box cell-box-first">{title}</div>' +
                "".join(f'<div class="cell-box">{v}</div>' for v in values) + "</div>")
    body = "".join(line(*row) for row in [
        ("配置名称", "甲", "乙"), ("建议零售价（万元）", "14.99", "15.99"),
        ("长*宽*高(mm)", "4820*1870*1910", "4820*1870*1910"), ("轴距（mm）", "2820", "2820"),
        ("发动机排量（L）", "2.0", "2.0"), ("能源类型", "汽油", "汽油"),
        ("四驱形式", "两驱", "适时四驱"), ("座椅加热", "○", "●")])
    page = ('<title>新一代哈弗H10 2027款参数配置表</title><div class="all">'
            '<div class="title-box"><div class="left-box">新一代哈弗H10车型配置</div></div>'
            '<div class="table-box">' + body + "</div></div>").encode()
    series, records, meta = specs.discover_haval("havalh10", page, tables.price, tables.compact)
    assert series == "哈弗H10" and len(records) == 2 and meta["甲"]["year"] == "2027"
