"""Replay source-specific identity and grade preservation without a network."""
import json
from scripts import catalogue_observations as obs
from scripts import crawl_yiche as yiche
from scripts.aws_raw_bundle import pack
from scripts.market_updates import update


def test_yiche_matches_native_columns_over_row_position():
    def title(n):
        base = json.dumps(dict(serialId="11", serialName="车系", year="2026"))
        return dict(id=n, value=f"26款 型号{n}", baseInfo=base)

    def field(name, values):
        return dict(name=name, paramValues=values)

    tyre_a = dict(id=42, value="●", subList=[dict(desc="225/45 R19", value="●"),
                                             dict(desc="245/45 R20", value="○")])
    tyre_b = dict(id=41, value="-", subList=[dict(desc="205/50 R18\u2060", value="●")])
    fixture = dict(status=1, data=[dict(items=[
        field("车款名称", [title(41),title(42)]),
        field("厂商指导价", [dict(id=41,value="11万"),dict(id=42,value="12万")]),
        field("前轮胎规格", [tyre_a,tyre_b]),
    ])])
    data = json.dumps(fixture).encode()
    results = {r[1]:r[-1] for r in obs.yiche(data, "11")}
    assert results["42"]["前轮胎规格"] == "●225/45 R19|○245/45 R20"
    assert results["41"]["前轮胎规格"] == "●205/50 R18"
    assert not list(obs.yiche(data, "12"))
    fixture["data"][0]["items"][2]["paramValues"].reverse()
    parsed = yiche.extract_from_config_api(fixture, yiche.make_target("11","测试","车系"))
    assert parsed[1]["前轮胎"] == "225/45 R19|○ 245/45 R20"


def test_public_autohome_requires_a_matching_year_and_series():
    car = dict(year=2026, specid=11, specname="2026款 两驱", minprice="11万", paramconflist=[
        dict(titleid=3,itemname="",sublist=[dict(name="CarPlay",value="●"),dict(name="HiCar",value="○")]),
        dict(titleid=4,itemname="5.30m")])
    doc = dict(returncode=0,result=dict(bread=dict(seriesname="甲",seriesid=1),datalist=[car],
               titlelist=[dict(items=[dict(titleid=3,itemname="手机互联/映射"),dict(titleid=4,itemname="最小转弯半径(m)")])]))
    [row] = obs.autohome(json.dumps(doc).encode(),"1")
    assert row[-1] == {"手机互联映射":"●CarPlay|○HiCar","最小转弯半径(m)":"5.3"}
    assert not list(obs.autohome(json.dumps(doc).encode(),"2"))
    car["year"] = 2025
    assert not list(obs.autohome(json.dumps(doc).encode(),"1"))


def test_dcd_requires_a_requested_trim_and_concrete_named_values():
    car = dict(car_id=25, series_id=5, series_name="甲", car_year="2026", car_name="标准", official_price="15万",
               info={"front":{"value":"-"}, "rear":{"value":"255/50 R19"},
                     "text":{"value":"● 通风"}, "invalid":{"value":"● 未知内容"}})
    properties = [dict(text="前轮胎规格尺寸",key="front"),dict(text="后轮胎规格尺寸",key="rear"),
                  dict(text="前排座椅功能",key="seat",sub_list=[dict(key="text",text="通风"),dict(key="invalid",text="按摩")])]
    doc = json.dumps(dict(status="success",data=dict(car_info=[car],properties=properties))).encode()
    assert not list(obs.dongchedi(doc,["42"]))
    [r] = obs.dongchedi(doc,["25"])
    assert r[-2] == {"后轮胎规格":"255/50 R19","前排座椅功能":"●通风"}
    assert not obs.label_value("前轮胎规格", "255/50 R19 仅进口版")


def test_raw_batch_preserves_measurement_without_fabricating_a_second_source(tmp_path):
    base = dict(品牌="甲",车系="甲5",车型名称="2025款 版本",车款ID="11",年款="2025",官方指导价="15万")
    content = tmp_path/"source.json"
    history = {}
    for i, fields in enumerate([{"最小转弯半径":"5.50米","前轮胎规格":"215/55 R18"},
                                {"最小转弯半径":"-","前轮胎规格":"●"}, {"最小转弯半径":"5.7|6.1"}]):
        content.write_text(json.dumps([{**base,**fields}]),encoding="utf8")
        folder = tmp_path/str(i)
        tag = f"aws-raw-2026020{i+1}T010000Z"
        pack(folder,tag,"a"*40,dict(yiche=content))
        update(history,folder,tag)
    assert history["易车|11|甲|甲5|2025"]["measurements"]["最小转弯半径(m)"] == [
        "aws-raw-20260201T010000Z","2025款 版本","15","5.5"]
    assert history["易车|11|甲|甲5|2025"]["tyreReadings"]["前轮胎规格"] == [
        "aws-raw-20260201T010000Z","2025款 版本","15","215/55 R18"]
