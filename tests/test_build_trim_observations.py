"""Synthetic provider responses exercise the offline evidence projection."""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

import pytest

from scripts.build_trim_observations import build_trim_observations


def encode(value):
    return json.dumps(value, ensure_ascii=False).encode()


def sample():
    labels = ["车型名称", "厂商指导价(元)", "毫米波雷达数量", "车内摄像头数量", "辅助驾驶系统"]
    titles = [dict(titleid=n, itemname=k) for n, k in enumerate(labels, 1)]
    values = [
        dict(titleid=1, itemname="甲系列 2024款 双驱 高配", sublist=[]),
        dict(titleid=2, itemname="18.29万", sublist=[]),
        dict(titleid=3, itemname="", sublist=[dict(name="4个", value="●"), dict(name="7个", value="-")]),
        dict(titleid=4, itemname="", sublist=[dict(name="3个", value="○"), dict(name="2个", value="●")]),
        dict(titleid=5, itemname="", sublist=[dict(name="辅助 A", value="●")]),
    ]
    car = dict(specid=10, specname="2024款 双驱 高配", year=0, minprice="18.29万", paramconflist=values)
    other = deepcopy(car)
    other.update(specid=11, specname="2024款 低配")
    other["paramconflist"][0]["itemname"] = "甲系列 2024款 低配"
    ah = dict(returncode=0, result=dict(bread=dict(seriesid=55, seriesname="甲系列"),
                                      titlelist=[dict(items=titles)], datalist=[car, other]))
    props = [dict(type=1, text="毫米波雷达数量", key="millimeter_wave_radar_v4_4"),
             dict(type=1, text="辅助驾驶操作系统", key="driving_assist_op_system_v4_辅助 A"),
             dict(type=1, text="摄像头数量", key="camera_count_v4_9")]
    info = {"official_price": dict(value="18.29万"), "millimeter_wave_radar_v4": dict(value="待查"),
            props[0]["key"]: dict(value=4), props[1]["key"]: dict(value="辅助 A"),
            props[2]["key"]: dict(value=9)}
    peer = dict(car_id="25", series_id="99", series_name="甲系列", car_name="双驱 高配", car_year="2024",
                official_price="18.29万", info=info)
    return ah, dict(status="success", data=dict(car_info=[peer], properties=props))


def project(ah, dcd, **kw):
    args = dict(series_id="55", observed_on="2026-02-28", select_spec=["10"])
    args.update(kw)
    return build_trim_observations(encode(ah), {"25": encode(dcd)}, **args)


def test_projects_only_selected_ids_with_independent_source_evidence():
    ah, dcd = sample()
    ah["result"]["datalist"][0]["paramconflist"].reverse()
    result = project(ah, dcd)
    assert result["observedOn"] == "2026-02-28" and result["version"] == 1
    home, peer = result["records"]
    for r, original in ((home, ah), (peer, dcd)):
        assert r["sha256"] == sha256(encode(original)).hexdigest()
        assert (r["series"], r["year"], r["name"], r["price"]) == ("甲系列", "2024", "双驱 高配", "18.29")
        assert r["rawPrice"] == "18.29万"
        assert r["readings"]["辅助驾驶系统"]["standard"] == "辅助 A"
        assert r["readings"]["毫米波雷达数量"]["standard"] == "4"
    assert (home["id"], home["seriesId"], home["rawName"]) == ("10", "55", "2024款 双驱 高配")
    assert home["fullName"] == "甲系列 2024款 双驱 高配" and home["url"].endswith("&seriesid=55")
    assert (peer["id"], peer["seriesId"], peer["rawName"]) == ("25", "99", "双驱 高配")
    assert peer["url"].endswith("?car_id_list=25")
    assert "车内摄像头数量" not in peer["readings"]
    assert peer["readings"]["辅助驾驶系统"]["raw"][0]["field"] == "辅助驾驶操作系统"
    assert peer["readings"]["毫米波雷达数量"]["graded"] is False
    cabin = home["readings"]["车内摄像头数量"]
    assert cabin["graded"] is True and cabin["standard"] == "2" and cabin["optional"] == ["3"]
    assert [(v["name"], v["value"]) for v in cabin["raw"]] == [("3个", "○"), ("2个", "●")]
    assert len(project(ah, dcd, select_spec=None)["records"]) == 3


@pytest.mark.parametrize("kwargs", [
    {"select_spec": ["10", "10"]}, {"select_spec": []}, {"select_spec": ["11"]},
    {"select_spec": ["935"]}, {"series_id": "54"}, {"series_id": "55#"},
    {"observed_on": "2026-02-29"}, {"observed_on": "20260228"},
])
def test_query_and_observation_date_must_be_exact(kwargs):
    with pytest.raises(ValueError):
        project(*sample(), **kwargs)


@pytest.mark.parametrize("change", [
    {"car_id": "26"}, {"series_id": "0"}, {"series_name": "乙系列"}, {"car_name": "双驱 高配+"},
    {"car_year": "2023"}, {"official_price": "18.30万"},
])
def test_cross_source_identity_conflicts_fail(change):
    ah, dcd = sample()
    car = dcd["data"]["car_info"][0]
    car.update(change)
    car["info"]["official_price"]["value"] = car["official_price"]
    with pytest.raises(ValueError):
        project(ah, dcd)


@pytest.mark.parametrize("choice", [
    [("○", "4个")], [("●", "4个"), ("●", "5个")], [("●", "4个"), ("○", "4个")],
    [("●", "4个 / 5个")], [("●", "4.5")], [("待查", "5个")],
])
def test_no_guessing_grades(choice):
    ah, dcd = sample()
    field = ah["result"]["datalist"][0]["paramconflist"][2]
    field["sublist"] = [dict(value=mark, name=name) for mark, name in choice]
    with pytest.raises(ValueError):
        project(ah, dcd)


@pytest.mark.parametrize("bad", [
    "duplicate-spec", "mixed-series", "duplicate-title", "wrong-title", "year", "price", "status",
    "duplicate-property", "other-count", "duplicate-peer", "other-msrp", "shape", "wrong-key",
    "hidden-twin", "year-condition", "placeholder-system",
])
def test_inconsistent_or_ambiguous_source_is_refused(bad):
    ah, dcd = sample()
    data, peer = ah["result"], dcd["data"]
    car = data["datalist"][0]
    params = car["paramconflist"]
    props = peer["properties"]
    info = peer["car_info"][0]["info"]
    if bad == "duplicate-spec":
        data["datalist"].append(car)
    elif bad == "hidden-twin":
        data["datalist"][1] = dict(car, specid=11)
    elif bad == "year-condition":
        car["condition"] = ["双驱", "2023"]
    elif bad == "placeholder-system":
        params[4]["sublist"][0]["name"] = "待查"
    elif bad == "mixed-series":
        params[0]["itemname"] = "乙系列 " + car["specname"]
    elif bad == "duplicate-title":
        data["titlelist"][0]["items"].append(dict(titleid=2, itemname="其它"))
    elif bad == "wrong-title":
        params[0]["itemname"] += " 特别版"
    elif bad == "year":
        car["year"] = 2023
    elif bad == "price":
        params[1]["itemname"] = "17.29万"
    elif bad == "status":
        ah["returncode"] = False
    elif bad == "duplicate-property":
        props.append(props[0])
    elif bad == "other-count":
        info[props[0]["key"]]["value"] = 5
    elif bad == "duplicate-peer":
        peer["car_info"] *= 2
    elif bad == "other-msrp":
        info["official_price"]["value"] = "1万"
    elif bad == "shape":
        params.pop()
    elif bad == "wrong-key":
        props[0]["key"] = "camera_count_v4_9"
    with pytest.raises(ValueError):
        project(ah, dcd)


def test_keep_conflicting_counts_separate_even_when_edition_matches():
    ah, dcd = sample()
    ah["result"]["datalist"][0]["paramconflist"][2]["sublist"][0]["name"] = "6个"
    assert [r["readings"]["毫米波雷达数量"]["standard"] for r in project(ah, dcd)["records"]] == ["6", "4"]


def test_cli_keeps_inputs_local_and_rejects_duplicate_keys(tmp_path):
    ah, dcd = sample()
    spec, car = tmp_path / "series.json", tmp_path / "single.json"
    spec.write_bytes(encode(ah))
    car.write_bytes(encode(dcd))
    cmd = [sys.executable, "-I", "-B", str(Path(__file__).resolve().parents[1] / "scripts/build_trim_observations.py"),
           "--series-id", "55", "--autohome", str(spec), "--dongchedi", "25=" + str(car),
           "--observed-on", "2026-02-28", "--select-spec", "10"]
    completed = subprocess.run(cmd, capture_output=True, check=True, cwd=tmp_path)
    assert json.loads(completed.stdout) == project(ah, dcd)
    assert sorted(tmp_path.iterdir()) == [spec, car]
    duplicate = subprocess.run(cmd + ["--dongchedi", "25=" + str(car)], capture_output=True, cwd=tmp_path)
    assert duplicate.returncode != 0 and not duplicate.stdout
    car.write_bytes(b'{"status":"success",' + encode(dcd)[1:])
    invalid = subprocess.run(cmd, capture_output=True, cwd=tmp_path)
    assert invalid.returncode != 0 and not invalid.stdout


def entry_table():
    ah, _ = sample()
    table = ah["result"]
    table["titlelist"][0]["items"].append(dict(titleid=8, itemname="无钥匙进入功能"))
    for car, positions in zip(table["datalist"], [("前排", "全车"), ("全车", "前排")]):
        # Neither an unsupported camera grade nor a missing unrelated column is entry evidence.
        car["paramconflist"][3]["sublist"][0]["value"] = "未说明"
        car["paramconflist"].pop(2)
        car["paramconflist"].append(dict(titleid=8, itemname="", sublist=[
            dict(name=positions[0], value="●"), dict(name=positions[1], value="○")]))
    return ah


def test_keyless_cli_requires_selection_and_keeps_opposite_assignments(tmp_path):
    src = tmp_path / "series.json"
    src.write_bytes(encode(entry_table()))
    cmd = [sys.executable, "-I", "-B", str(Path(__file__).resolve().parents[1] / "scripts/build_trim_observations.py"),
           "--series-id", "55", "--autohome", str(src), "--observed-on", "2026-02-28", "--keyless-only"]
    bad = subprocess.run(cmd, capture_output=True, cwd=tmp_path)
    assert bad.returncode != 0 and not bad.stdout and b"--select-spec" in bad.stderr
    result = subprocess.run(cmd + ["--select-spec", "10", "--select-spec", "11"], check=True,
                            capture_output=True, cwd=tmp_path)
    first, second = json.loads(result.stdout)["records"]
    for car, uid, primary, optional in [(first, "10", "前排", "全车"), (second, "11", "全车", "前排")]:
        assert car["source"] == "汽车之家" and car["id"] == uid
        assert list(car["readings"]) == ["无钥匙进入功能"]
        grade = car["readings"]["无钥匙进入功能"]
        assert grade["graded"] and grade["standard"] == primary and grade["optional"] == [optional]
        assert [(x["name"], x["value"]) for x in grade["raw"]] == [(primary, "●"), (optional, "○")]


@pytest.mark.parametrize("parts", [[], [("●", "")], [("●", "支持")], [("○", "全车")],
                                   [("●", "前排"), ("○", "前排")], [("●", "全车"), ("●", "驾驶位")]])
def test_keyless_does_not_infer_scope_from_unmarked_or_conflicting_items(parts):
    ah = entry_table()
    item = ah["result"]["datalist"][0]["paramconflist"][-1]
    item["sublist"] = [dict(name=label, value=mark) for mark, label in parts]
    with pytest.raises(ValueError):
        build_trim_observations(encode(ah), series_id="55", observed_on="2026-02-28",
                                select_spec=["10"], keyless_only=True)


def test_keyless_isolated_from_other_projections():
    ah = entry_table()
    entry = ah["result"]["datalist"][0]["paramconflist"][-1]
    entry["sublist"] = [dict(name="全车", value="●")]
    options = dict(series_id="55", observed_on="2026-02-28", keyless_only=True)
    chosen = build_trim_observations(encode(ah), select_spec=["10"], **options)["records"]
    assert len(chosen) == 1 and chosen[0]["readings"]["无钥匙进入功能"]["optional"] == []
    with pytest.raises(ValueError):
        build_trim_observations(encode(ah), **options)
    with pytest.raises(ValueError):
        build_trim_observations(encode(ah), {"25": encode(sample()[1])}, select_spec=["10"], **options)
