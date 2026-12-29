"""No network. Exercise both PCauto page types and the public feature legend."""
from lxml import html
import pytest

from scripts import pcauto_features as features
from scripts import pcauto_specs as pc


SOLID = "w-[6px] h-[6px] rounded-full bg-black"
HOLLOW = "w-[6px] h-[6px] rounded-full border border-solid border-black"
DASH = '<div class="cell-text-item-container">- <span></span></div>'


def legend(group):
    return (f'<div class="table-is-title" data-key="group_{group}"><div class="cell-title">'
            f'<div><i class="{SOLID}"></i>标配</div><div><i class="{HOLLOW}"></i>选装</div>'
            '<div><i class="text-sm text-black">-</i>无</div></div></div>')


def badge(value="", *, optional=False):
    marker = HOLLOW if optional else SOLID
    return f'<div class="flex text-left"><span class="{marker}"></span>{value}</div>'


def line(label, number, *values):
    cells = ''.join(f'<div class="table-cell"><div class="cell-text">{item}</div></div>' for item in values)
    return (f'<div class="table-row" data-key="equip_{number}">'
            f'<div class="table-cell table-is-label">{label}</div>{cells}</div>')


def cell(label, number, group, content, *, override=None):
    head = legend(group) if override is None else override
    tree = html.fromstring(f'<section>{head}{line(label, number, content)}</section>')
    return tree[-1][1]


def parsed(label, number, group, content):
    return features.parse_cell(label, cell(label, number, group, content))


@pytest.mark.parametrize("edition", [None, "633"])
def test_ssr_trim_alignment_on_series_and_year_pages(edition):
    link = "s633" if edition else "sg812"
    def model(index, amount):
        return (f'<div class="table-cell"><a class="car-model-name" href="{pc.ROOT}m{index}/">'
                f'示例 2026款 版本{index}</a><div class="official-price">'
                f'<span class="prefix">指导价：</span><span class="price">{amount}</span></div></div>')
    table = (f'<html><head><link rel="canonical" href="{pc.ROOT}{link}/config.html"></head>'
             '<body><a href="/sg812/">示例</a><div class="table-wrapper">'
             '<div class="js-sticky-header"><div class="table-row">'
             '<div class="table-cell table-is-label">共3款车型</div>'
             + model(501, "12.99万") + model(502, "-") + model(503, "15.99万") + '</div></div>'
             + line("最小转弯半径(m)", 999, "5.35", "-", "5.7") + legend(42)
             + line("远程启动", 751, badge(), DASH, badge("(3100元)", optional=True))
             + line("远程启动", 751, badge(), DASH, badge(optional=True))
             + line("钥匙类型", 88, badge("遥控钥匙"), badge("蓝牙钥匙"))
             + '</div></body></html>').encode()
    items = pc.parse_series(table, "812", year_id=edition, read_cell=features.read_cell)
    assert [r["id"] for r in items] == ["501", "503"]
    assert [r["features"] for r in items] == [{"远程启动": "●"}, {"远程启动": "○"}]
    assert [r["values"] for r in items] == [{"最小转弯半径(m)": "5.35"}, {"最小转弯半径(m)": "5.7"}]
    assert pc.parse_series(table, "812", year_id=edition)[0].get("features") is None
    # A named, aligned equipment observation is still useful on an edition
    # without any of the four numeric rows, but only to the opt-in reader.
    features_only = table.replace("最小转弯半径(m)".encode(), "未披露".encode())
    with pytest.raises(ValueError, match="no supported measurement"):
        pc.parse_series(features_only, "812", year_id=edition)
    def fetch(_url):
        return features_only
    if edition:
        found = pc.fetch_year(fetch, "812", edition, "2026", read_cell=features.read_cell)
    else:
        found = pc.fetch_series(fetch, "812", read_cell=features.read_cell)
    assert [r["features"] for r in found] == [r["features"] for r in items]
    assert not any(r["values"] for r in found)


def test_unmarked_or_mislabelled_rows_cannot_prove_absence_or_support():
    assert parsed("远程启动", 751, 42, DASH) == {"远程启动": "×"}
    for head in ["", legend(23), legend(42).replace("无", "暂无"), legend(42).replace("标配", "选配"),
                 legend(42) + legend(23), legend(42).replace("group_42", "optionalGroup")]:
        for content in [DASH, badge()]:
            item = cell("远程启动", 751, 42, content, override=head)
            assert not features.parse_cell("远程启动", item)
    for content in [badge("(3100元)"), badge("仅限升级包", optional=True), DASH + badge(),
                    badge().replace("bg-black", "border-black"), badge().replace("<span", "<span hidden"),
                    badge().replace("bg-black", HOLLOW + " bg-black"), "支持", "待公布", "-", ""]:
        assert not parsed("远程启动", 751, 42, content)
    assert not parsed("远程启动", 88, 42, badge())
    assert not parsed("无钥匙启动系统", 751, 42, badge())
    assert not parsed("远程召唤", 751, 42, badge())


def test_each_enumerated_member_keeps_its_own_grade():
    key = badge("遥控钥匙") + badge("蓝牙钥匙", optional=True) + badge("UWB数字钥匙")
    assert parsed("钥匙类型", 88, 42, key) == {"蓝牙/数字钥匙": "●遥控钥匙|○蓝牙钥匙|●UWB数字钥匙"}
    assert parsed("钥匙类型", 88, 42, badge("NFC钥匙")) == {"蓝牙/数字钥匙": "●NFC钥匙"}
    assert parsed("胎压监测装置", 120, 47, badge("胎压报警")) == {"胎压监测系统": "●胎压报警"}
    assert parsed("胎压监测装置", 120, 47, badge("胎压报警") + badge("胎压显示", optional=True)) == {
        "胎压监测系统": "●胎压报警|○胎压显示"}
    assert parsed("电动座椅记忆", 330, 11, badge("驾驶席") + badge("副驾驶席(选装1000元)", optional=True)) == {
        "座椅记忆": "●驾驶席|○副驾驶席"}
    assert parsed("手机APP远程控制", 994, 31, badge("车门控制") + badge("车辆启动")) == {
        "手机App远程控制": "●车门控制|●车辆启动"}
    assert parsed("手机互联/映射", 831, 31, badge("CarPlay")) == {"手机互联映射": "●CarPlay"}
    assert parsed("导航辅助驾驶", 927, 65, badge("高速导航驾驶辅助")) == {"导航辅助驾驶": "●高速导航驾驶辅助"}
    assert parsed("感应雨刷", 322, 23, badge("雨量感应式")) == {"感应雨刷方式": "●雨量感应式"}
    for label, number, group in [("感应雨刷", 322, 23), ("钥匙类型", 88, 42),
                                 ("手机互联/映射", 831, 31), ("胎压监测装置", 120, 47)]:
        assert not parsed(label, number, group, badge())
        assert not parsed(label, number, group, badge("蓝牙电话"))


def test_boolean_markers_and_conflicting_duplicates_stay_scoped_to_one_platform():
    assert set(features.FEATURES) == {
        "远程启动", "蓝牙/数字钥匙", "自动大灯", "胎压监测系统", "热泵空调", "感应雨刷方式",
        "手机App远程控制", "座椅记忆", "外后视镜记忆", "哨兵模式/千里眼", "整体主动转向系统",
        "手机互联映射", "导航辅助驾驶",
    }
    record = {}
    for label, number, group, key in [("自动头灯", 305, 22, "自动大灯"), ("热泵空调", 977, 21, "热泵空调"),
                                      ("后视镜记忆", 388, 23, "外后视镜记忆"),
                                      ("哨兵模式/千里眼", 976, 42, "哨兵模式/千里眼"),
                                      ("后轮主动转向系统", 393, 53, "整体主动转向系统")]:
        for item in [badge(), badge(), badge(optional=True), DASH]:
            features.read_cell(record, label, cell(label, number, group, item))
        assert record["features"][key] == "●|○|×"


def technical(label, key, text, *, icon="", energy=False):
    if energy:
        box = f'<div class="energy-type-item-container">{icon}<span>{text}</span></div>'
    else:
        box = f'<div class="cell-text-item-container">{text} {icon}<span></span></div>'
    block = (f'<div class="table-row" data-key="{key}"><div class="table-cell table-is-label">{label}</div>'
             f'<div class="table-cell"><div class="cell-text">{box}</div></div></div>')
    return html.fromstring(block)[1]


def test_profile_reads_only_the_named_scope_and_preserves_feature_grades():
    import json
    record = {}
    features.read_profile(record, "远程启动", cell("远程启动", 751, 42, badge(optional=True)))
    for label, key, value in [
        ("上市时间", "productYear", "2024-02-29"),
        ("车重(kg)", "wcCszl", "1670"), ("最大满载质量(kg)", "gcZdmzzl", "2150"),
        ("座位数(个)", "rjBzzw", "5"), ("驱动方式", "zxQdfs", "前置前驱"),
        ("发动机最大功率(kW)", "yqGl#1", "114.0"),
        ("电动机总功率(kW)", "ddZdgl#1", "124"), ("电动机总功率(kW)", "ddZdgl", "124.00"),
        ("系统综合功率(kW)", "ddZdXtgl", "200"), ("前电动机最大功率(kW)", "ddZdglQ", "108"),
        ("最高车速(km/h)", "yqZgss", "189"), ("官方0-100km/h加速(s)", "yqJssj", "7.9"),
        ("CLTC纯电续航里程(km)", "ddCltc#1", "122"), ("CLTC纯电续航里程(km)", "ddCltc", "122"),
        ("WLTC纯电续航里程(km)", "ddCltc", "84"), ("CLTC综合续航里程(km)", "ddCltc", "1100"),
    ]:
        features.read_profile(record, label, technical(label, key, value))
    features.read_profile(record, "能源类型", technical("能源类型", "nylx", "插电混动",
                          energy=True, icon='<img class="new-power-tag">'))
    features.read_profile(record, "后悬挂类型", technical("后悬挂类型", "zxHxg", "多连杆式独立悬挂",
                          icon='<img class="photo-tag" title="点击查看大图">'))
    assert json.loads(json.dumps(record)) == {"features": {"远程启动": "○"}, "profile": {
        "上市时间": "2024-02", "整备质量(kg)": "1670", "座位数(个)": "5", "驱动方式": "前置前驱",
        "能源类型": "插电混动", "发动机最大功率(kW)": "114", "电动机总功率(kW)": "124",
        "最高车速(km/h)": "189", "官方0-100km/h加速(s)": "7.9", "CLTC纯电续航(km)": "122",
        "后悬挂形式": "多连杆式独立悬挂"}}
    assert set(record["profile"]) == features.PROFILE_FIELDS - {"发动机特有技术"}
    features.validate_profile(json.loads(json.dumps(record["profile"])))


def test_mild_hybrid_technology_requires_exact_field_and_independent_fuel():
    label = "发动机特有技术"
    row = {}
    features.read_profile(row, "能源类型", technical("能源类型", "nylx", "汽油", energy=True))
    assert row["profile"] == {"能源类型": "汽油"}
    features.read_profile(row, label, technical(label, "yqTsjs", "48V+启发电机"))
    assert row["profile"] == {"能源类型": "汽油", label: "48V+启发电机"}
    features.validate_profile(row["profile"])
    for name, key, text in [(label, "yqGl#1", "48V+启发电机"), (label, "yqTsjs", "48V电源"),
                            ("车载充电", "yqTsjs", "48V+启发电机"), (label, "yqTsjs", "可选48V+启发电机")]:
        record = {}
        features.read_profile(record, name, technical(name, key, text))
        assert not record.get("profile")


@pytest.mark.parametrize("bad", [
    {}, None, [], {"上市时间": "2026-00"}, {"上市时间": "2026-12-15"},
    {"生产时间": "2025-07"}, {"整备质量(kg)": 1550}, {"整备质量(kg)": "0"},
    {"能源类型": "汽油|纯电动"}, {"驱动方式": "四驱<script>"}, {"座位数(个)": "5/7"},
    {"发动机最大功率(kW)": "115(156Ps)"}, {"电动机总功率(kW)": "44.20"},
    {"系统综合功率(kW)": "135"}, {"最高车速(km/h)": True}, {"官方0-100km/h加速(s)": "6s"},
    {"CLTC纯电续航(km)": "CLTC:500"}, {"后悬挂形式": "https://example.org"},
])
def test_profile_validator_requires_canonical_wire_values(bad):
    with pytest.raises(ValueError, match="profile"):
        features.validate_profile(bad)


@pytest.mark.parametrize("label,key,text", [
    ("上市时间", "productYear", "2023-02-29"), ("上市时间", "productYear", "2025款"),
    ("上市时间", "factoryDate", "2024-01-01"), ("车重(kg)", "gcZdmzzl", "2100"),
    ("车重(kg)", "wcCszl", "1380/1420"), ("座位数(个)", "rjBzzw", "5/7"),
    ("驱动方式", "zxQdfs", "前置前驱(可选四驱)"), ("能源类型", "nylx", "汽油/插混"),
    ("电动机总功率(kW)", "ddZdXtgl", "180"), ("发动机最大功率(kW)", "yqGl#1", "114(155Ps)"),
    ("最高车速(km/h)", "yqZgss", "550"), ("官方0-100km/h加速(s)", "yqJssj", "约7"),
    ("CLTC纯电续航里程(km)", "ddCltc", "120(长续航模式)"),
    ("后悬挂类型", "zxHxg", "扭力梁式非独立悬挂/多连杆式独立悬挂"),
])
def test_profile_rejects_key_drift_qualifiers_and_ranges(label, key, text):
    record = {}
    features.read_profile(record, label, technical(label, key, text, energy=label == "能源类型"))
    assert not record.get("profile")


def test_profile_repeated_conflicts_stay_excluded():
    record = {}
    for label, key, value in [
        ("上市时间", "productYear", "2025-03-10"), ("上市时间", "productYear", "2025-03-20"),
        ("电动机总功率(kW)", "ddZdgl#1", "44"), ("电动机总功率(kW)", "ddZdgl", "44.2"),
        ("电动机总功率(kW)", "ddZdgl#1", "44"),
        ("CLTC纯电续航里程(km)", "ddCltc#1", "550"), ("CLTC纯电续航里程(km)", "ddCltc", "550/610"),
    ]:
        features.read_profile(record, label, technical(label, key, value))
    assert not record["profile"]
    for extra in ['<img class="unknown">', '<span hidden>555</span>', '<i>○</i>']:
        item = technical("车重(kg)", "wcCszl", "1410", icon=extra)
        features.read_profile(record, "车重(kg)", item)
        assert not record["profile"]
