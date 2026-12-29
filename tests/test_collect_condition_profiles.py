"""Check dated single-column projection, including ambiguous and stale captures."""
import gzip
from unittest.mock import patch

from scripts import collect_condition_profiles as pc


def offer(**change):
    record = dict(id="10", seriesId="31", series="示例", year="2026", name="标准", price="12.8",
                  day="2026-10-01", sha256="a" * 64, dimensions={"长(mm)": "4200"},
                  features={"远程启动": "○"}, values={}, profile={"上市时间": "2026-08"})
    return {**record, **change}


def test_latest_keeps_its_own_date_without_splicing_or_reassigning_id():
    old = offer(features={"远程启动": "●", "自动大灯": "●"})
    new = offer(day="2026-10-02", sha256="b" * 64)
    assert pc.choose([new, old]) == pc.choose([old, new]) == new
    assert not pc.choose([old, {**new, "price": "12.9"}])
    assert not pc.choose([old, {**new, "name": "标准改款"}])
    assert not pc.choose([old, offer()])
    assert not pc.choose([offer(), offer(profile={"上市时间": "2026-09"})])


def test_parent_year_and_price_must_be_bound_to_public_release(tmp_path):
    inputs = [{"品牌": "示例牌", "车系": "示例", "年款": "2026", "车型名称": "2026款 标准", "官方指导价": "12.80万"}]
    a, b = tmp_path / "a", tmp_path / "b"
    for root in (a, b):
        root.mkdir()
        (root / "index.gz").write_bytes(gzip.compress(b"catalogue"))
    (a / "sg31.gz").write_bytes(gzip.compress(b"series"))
    (b / "s81.gz").write_bytes(gzip.compress(b"year"))
    (b / "s82.gz").write_bytes(gzip.compress(b"unconfirmed"))
    captures = [("2025-09-10", a), ("2025-09-11", b)]

    def records(body, code, *, year_id, years, read_cell):
        assert code == "31" and read_cell is pc.pcauto_features.read_profile
        if body == b"series":
            return [offer(price="12.9"), offer(id="12", name="<unsafe>")]
        assert body == b"year" and year_id == "81" and years == "2026"
        return [offer()]

    with patch.object(pc.pcauto_specs, "catalog", return_value={"示例": "31"}), \
            patch.object(pc.pcauto_specs, "year_pages", return_value={"2026": "81"}), \
            patch.object(pc.pcauto_specs, "parse_series", side_effect=records):
        result = pc.project(inputs, captures)
    assert result["records"] == [offer(day="2025-09-11", editionId="81")]


def test_series_equivalence_cannot_cross_brands_or_motor_families():
    assert pc.model_names("极氪", "ZEEKR 001") == {"zeekr001", "极氪001"}
    assert pc.model_names("极氪", "ZEEKR 9X") == {"zeekr9x", "极氪9x"}
    assert pc.model_names("极氪", "ZEEKR 007GT") == {"zeekr007gt", "极氪007gt"}
    assert pc.model_names("东风奕派", "奕派008") == {"奕派008", "eπ008"}
    assert pc.model_names("其他", "奕派008") == {"奕派008"}
    assert pc.model_names("比亚迪", "海豹06DM") == {"海豹06dm", "海豹06"}
    assert pc.model_names("比亚迪", "海豹07DM-i") == {"海豹07dm-i", "海豹07"}
    assert pc.model_names("比亚迪", "宋Pro DM") == {"宋prodm", "宋pro", "宋pro新能源"}
    assert pc.model_names("比亚迪", "海豹06GT") == {"海豹06gt"}
    assert pc.model_names("捷途山海", "山海L7 PLUS") == {"山海l7plus", "捷途山海l7plus"}
    assert pc.model_names("凯翼", "昆仑iHD") == {"昆仑ihd", "凯翼昆仑", "凯翼昆仑新能源"}
    assert pc.model_names("奔驰", "奔驰CLE级") == {"奔驰cle级", "奔驰cle"}
    assert pc.model_names("其他", "山海L7") == {"山海l7"}
