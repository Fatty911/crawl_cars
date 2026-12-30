"""Verify public trim tables. No model submitted by a visitor can select a URL."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import contextvars
from datetime import datetime, timezone
from decimal import Decimal
import hashlib
import inspect
import json
from pathlib import Path
from urllib.parse import quote, quote_plus
import re
import time
import unicodedata

from bs4 import BeautifulSoup
import requests

if __package__:
    from .manual_evidence import im_manual_evidence
    from . import brand_tables, field_book, leapmotor, radius_tables
else:
    from manual_evidence import im_manual_evidence
    import brand_tables
    import field_book
    import leapmotor
    import radius_tables

MG = "https://www.saicmg.com/"
DEEPAL = "https://deepal.com.cn/car/configuration?car={}&source=1&sort=1"
XPENG = "https://www.xiaopeng.com/{}/configuration.html"
AVATR = "https://www.avatr.com/"
AVATR_MODELS = ("06", "07")
KIA = "https://www.kia.cn"
KIA_SPECS = KIA + "/assets/~/media/files/genfiles/cmdc.js"
KIA_VERSIONS = KIA + "/dyk/api/CARS/GetCarModelsWithCarSeriesInfo"
CHERY = "https://www.chery.cn/m/vehicles/"
HIMA = "https://hima.auto/"
AITO = "https://aito.auto/model/"
HIMA_BRANDS = {"zhijie": "智界", "xiangjie": "享界", "shangjie": "尚界", "zunjie": "尊界", "wenjie": "问界"}
HOLD = {401, 402, 403, 451}
DAY = 86400

IM_API = "https://www.immotors.com/website/api/portal/generalParameters/v3/getGeneralParameter?key=OfficialWebsiteVehicleKv_{}ConfigTable"
IM_URL = "https://www.immotors.com/website/vehicle_config/{}"
IM_MODELS = {
    "l7": "智己L7",
    "l6m2": "智己L6",
    "l6m1": "智己L6",
    "l6": "智己L6",
    "ls6m1": "智己LS6",
    "ls6": "智己LS6",
    "ls7": "智己LS7",
    "ls8": "智己LS8",
    "ls9m1": "智己LS9",
}
GALAXY = "https://www.galaxy-geely.com/"
GALAXY_HOME = "https://galaxy.geely.com/"
GALAXY_NON_MODELS = frozenset({
    "app", "policy", "energy", "energyservices", "powersearch", "zh-CN",
    "brandworldsector", "technologysector", "businessCooperation", "businessCooperationV",
})
BYD_MENU = "https://cms-api.byd.com/car/byd/cn/getGoodsListForTestDriver?salesNetworkId="
BYD_COMPARE = "https://www.byd.com/cn/parameter-comparison?goodsId={}"
ZEEKR_CONFIG = "https://www.zeekrlife.com/config"
ZEEKR_MODEL = "https://www.zeekrlife.com/config?modelYearCode={}&modelInfoId={}"
HONGQI_MENU = "https://hongqi.faw.cn/frontapi/carSeries/query?version=2"
HONGQI_DETAIL = "https://hongqi.faw.cn/frontapi/display/{}?version=2"
HONGQI_PAGE = "https://hongqi.faw.cn/ParameterConfig/{}"
HONGQI_SLUGS = {
    "HS5": ("hs5", "红旗HS5"),
    "H9": ("h9", "红旗H9"),
    "HQ9": ("hq9", "红旗HQ9"),
    "HS7": ("hs7", "红旗HS7"),
    "H6": ("h6", "红旗H6"),
    "HS6": ("hs6", "红旗HS6"),
    "newh5": ("newh5", "红旗H5"),
    "E-QM5": ("e-qm5", "红旗E-QM5"),
    "HS3": ("hs3", "红旗HS3"),
    "EH7": ("eh7", "红旗EH7"),
    "G919": ("g919", "红旗G919"),
    "天工05": ("tiangong05", "红旗天工05"),
    "天工06": ("tiangong06", "红旗天工06"),
    "天工07": ("tiangong07", "红旗天工07"),
    "天工08": ("tiangong08", "红旗天工08"),
    "全新红旗H7": ("h7", "红旗H7"),
    "红旗国礼": ("guoli", "红旗金葵花国礼"),
    "红旗国雅": ("guoya", "红旗金葵花国雅"),
    "红旗国耀": ("guoyao", "红旗金葵花国耀"),
    "红旗国悦": ("guoyue", "红旗国悦"),
}
JETOUR_HOME = "https://www.jetour.com.cn/"
JETOUR_API = "https://manager.jetour.com.cn/cmsapi/business/carModelConfig/carModelInfo/{}"
JETOUR_PAGE = "https://www.jetour.com.cn/vehicles/{}/"
EXEED = "https://www.exeedcars.com"
ARCFOX = "https://www.arcfox.com.cn/"
ARCFOX_API = ARCFOX + "extremefoxapi/parameterapp/json_comparison_upgrade_get?car_version_id_list={}"
ARCFOX_PAGES = {
    "s3": ("deployment-ARCFOXS3.html", "极狐贝塔S3"),
    "news5": ("deployment-ARCFOXNewS5.html", "极狐 阿尔法S5"),
    "s5": ("deployment-ARCFOXS5.html", "极狐 阿尔法S5"),
    "t5new": ("deployment-ARCFOXT5.html", "极狐 阿尔法T5"),
    "t5": ("deployment-T5.html", "极狐 阿尔法T5"),
    "t7": ("deployment-ARCFOXT7.html", "极狐 阿尔法T7"),
    "t1": ("configura-T1.html", "极狐贝塔T1"),
    "t6": ("configura-T6.html", "极狐 阿尔法T6"),
    "s6": ("deployment-S6.html", "极狐 阿尔法S6"),
    "v9": ("deployment-V9.html", "问道V9"),
    "kaolas": ("deployment-kaolaS.html", "极狐考拉S"),
    "forests_pro": ("deployment-forestS-PRO.html", "极狐 阿尔法S"),
    "forests": ("deployment-forestS.html", "极狐 阿尔法S"),
    "forestt_pro": ("deployment-forestT-PRO.html", "极狐 阿尔法T"),
    "forestt": ("deployment-forestT.html", "极狐 阿尔法T"),
}


def compact(value):
    return re.sub(r"\s+", "", unicodedata.normalize("NFKC", str(value)))


def plain(value):
    return compact(re.sub(r"<sup>.*?</sup>|<[^>]*>", "", str(value))).rstrip("*")


def require(valid):
    if not valid:
        raise ValueError("layout or trim identity changed")


def price(value):
    text = compact(value).removeprefix("统一零售价")
    if re.fullmatch(r"\d{1,3}(?:,\d{3})+", text):
        text = text.replace(",", "")
    require(re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)?", text))
    number = Decimal(text.rstrip("万元"))
    if "万" not in text:
        number /= 10000
    require(1 <= number <= 2000)
    return format(number.normalize(), "f")


def extract(label, value):
    """Only take unambiguous values in known units. Do not expand a dash to 'no'."""
    name, text = re.sub(r"\*\d+$", "", plain(label)), plain(value)
    if text in {"", "-", "−", "—", "None", "待定", "NA", "N/A"}:
        return {}
    if re.fullmatch(r"长[/×*x]?宽[/×*x]?高\(mm\)", name, re.I):
        match = re.fullmatch(r"(\d{4})[/×*x](\d{4})[/×*x](\d{4})", text, re.I)
        return dict(zip(("长(mm)", "宽(mm)", "高(mm)"), match.groups())) if match else {}
    if re.fullmatch(r"(?:前/后轮距|轮距\(前/后\))\(mm\)", name, re.I) and re.fullmatch(r"\d{4}/\d{4}", text):
        return dict(zip(("前轮距(mm)", "后轮距(mm)"), text.split("/")))
    if re.fullmatch(r"接近角/离去角(?:\([°度o]\))?", name, re.I):
        angles = re.fullmatch(r"(\d+(?:\.\d+)?)[°度]?/(\d+(?:\.\d+)?)[°度]?", text)
        if angles and 1 <= float(angles[1]) <= 90 and 1 <= float(angles[2]) <= 90:
            return {"接近角(°)": angles[1], "离去角(°)": angles[2]}
    if name == "车身结构":
        body = re.match(r"^(\d)门(\d{1,2})座", text)
        if body and 2 <= int(body[1]) <= 6 and 1 <= int(body[2]) <= 12:
            return {"车门数(个)": body[1], "座位数(个)": body[2]}
    if name == "轴距(mm)/虚拟轴距(mm)":
        wb = re.match(r"^(\d{4})/", text)
        if wb and 1200 <= int(wb[1]) <= 6000:
            return {"轴距(mm)": wb[1]}
    if re.fullmatch(r"(?:最大输出总功率\(kW\)/总扭矩\(N[·.*・]?m\)|电机最大功率/最大扭矩\(kW/N[·.*・]?m\))", name, re.I):
        pair = re.fullmatch(r"(\d+(?:\.\d+)?)/(\d+(?:\.\d+)?)", text)
        if pair and 0 < float(pair[1]) <= 2000 and 0 < float(pair[2]) <= 4000:
            return {"电动机总功率(kW)": pair[1], "电动机总扭矩(N·m)": pair[2]}
    if re.fullmatch(r"(?:电动机最大功率|电机功率)\(kW\)", name, re.I):
        axles = {}
        pair_pw = re.fullmatch(r"前:?(\d+(?:\.\d+)?)[,，/]*后:?(\d+(?:\.\d+)?)", text)
        single_pw = re.fullmatch(r"(前|后):?(\d+(?:\.\d+)?)", text)
        if pair_pw:
            if 0 < float(pair_pw[1]) <= 1500 and 0 < float(pair_pw[2]) <= 1500:
                axles["前电动机最大功率(kW)"] = pair_pw[1]
                axles["后电动机最大功率(kW)"] = pair_pw[2]
        elif single_pw and 0 < float(single_pw[2]) <= 1500:
            axles[single_pw[1] + "电动机最大功率(kW)"] = single_pw[2]
        if axles:
            return axles
    if re.fullmatch(r"(?:电动机最大扭矩|电机扭矩)\(N[·.*・]?m\)", name, re.I):
        axles = {}
        pair_tq = re.fullmatch(r"前:?(\d+(?:\.\d+)?)[,，/]*后:?(\d+(?:\.\d+)?)", text)
        single_tq = re.fullmatch(r"(前|后):?(\d+(?:\.\d+)?)", text)
        if pair_tq:
            if 0 < float(pair_tq[1]) <= 3000 and 0 < float(pair_tq[2]) <= 3000:
                axles["前电动机最大扭矩(N·m)"] = pair_tq[1]
                axles["后电动机最大扭矩(N·m)"] = pair_tq[2]
        elif single_tq and 0 < float(single_tq[2]) <= 3000:
            axles[single_tq[1] + "电动机最大扭矩(N·m)"] = single_tq[2]
        if axles:
            return axles
    if re.fullmatch(r"风阻系数(?:\(Cd\))?", name, re.I) and re.fullmatch(r"0\.\d{2,4}", text):
        if 0.1 <= float(text) <= 0.9:
            return {"风阻系数(Cd)": text}
    # The manufacturer page establishes provenance, not a drive cycle.
    # Keep an unlabeled number unqualified even if the next row says CLTC.
    consumption = re.fullmatch(
        r"(?:(CLTC|WLTC|NEDC|WLTP|EPA))?(?:综合工况|综合|百公里)?(?:电耗|耗电量|电能消耗量)\(kWh/100km\)",
        name, re.I)
    if consumption and re.fullmatch(r"\d+(?:\.\d+)?(?:kWh/100km)?", text, re.I):
        value = re.sub("kWh/100km$", "", text, flags=re.I)
        if 0 < float(value) < 200:
            cycle = consumption[1]
            return {"百公里耗电量(kWh/100km)": (cycle.upper() + ":" if cycle else "") + value}
    # Explicit labels only: a trim price, chip suffix or the number of lines
    # in a lidar is not a count of installed devices.
    simple = text.removeprefix("●").replace("\u2060", "")
    if name in {"电池类型", "动力电池类型"} and re.fullmatch(
            r"(?:三元锂|磷酸铁锂|磷酸锰铁锂|钠离子|钴酸锂)(?:电池)?", simple):
        return {"电池类型": simple.removesuffix("电池") + "电池"}
    if name in {"电机类型", "驱动电机类型"} and re.fullmatch(
            r"(?:交流异步|感应异步|永磁同步)(?:电机|电动机)?", simple):
        return {"电机类型": re.sub(r"电动?机$", "", simple)}
    if name == "供油方式" and simple in {"直喷", "缸内直喷", "多点电喷", "混合喷射"}:
        return {name: simple}
    if name in {"车载智能芯片", "座舱芯片", "智能座舱芯片", "车机芯片"}:
        if re.fullmatch(r"(?:高通(?:骁龙)?|MTK?|NVIDIA)[A-Za-z0-9-]{3,20}", simple):
            return {"车载智能芯片": simple}
    if name in {"前悬架类型", "后悬架类型", "前悬挂形式", "后悬挂形式", "前悬架", "后悬架"}:
        if re.fullmatch(r"[\u4e00-\u9fffA-Za-z-]{2,20}悬[挂架]", simple):
            return {name[0] + "悬挂形式": simple}
    if name in {"前/后悬架类型", "悬架系统(前/后)", "悬架形式", "悬架系统"} and "/" in simple:
        parts = [p.strip() for p in simple.split("/", 1)]
        front = re.sub(r"^前:?", "", parts[0])
        rear = re.sub(r"^后:?", "", parts[1])
        if (re.fullmatch(r"[\u4e00-\u9fffA-Za-z-]{2,20}悬[挂架]", front)
                and re.fullmatch(r"[\u4e00-\u9fffA-Za-z-]{2,20}悬[挂架]", rear)):
            return {"前悬挂形式": front, "后悬挂形式": rear}
    if re.fullmatch(
        r"(?:前排|第一排)座椅(?:(?:一键|180[°度]?|全平|纯平|向后)?(?:放平|躺平)(?:\(成床\))?|(?:全平|纯平)?放倒\(成床\))",
        name,
    ):
        if text in {"●", "标配", "标准配置", "支持"}:
            return {"前排座椅放平": "●"}
        if text in {"○", "选装", "选配"}:
            return {"前排座椅放平": "○"}
    count = re.fullmatch(r"(毫米波雷达|超声波雷达|激光雷达|扬声器|车外摄像头|车内摄像头|摄像头)(?:数量|总数)?(?:\([个颗只]\))?", name)
    if name in {"毫米波雷达", "毫米波雷达(个)", "毫米波雷达数量"}:
        # The distributed set is included in, not in addition to, the stated total.
        radar = re.fullmatch(
            r"●?\(?([1-9]\d?)个(?:(?:4D)?毫米波雷达(?:[,，]?\(?含\d套分布式(?:毫米波)?雷达\)?)?|\(4D毫米波雷达\))\)?",
            text)
        if radar:
            return {"毫米波雷达数量": radar[1]}
    unwrapped = simple[1:-1] if simple.startswith("(") and simple.endswith(")") else simple
    if count and re.fullmatch(r"\d{1,2}(?:个|颗|只|个?" + count[1] + r")?", unwrapped):
        amount = re.search(r"\d+", unwrapped)[0]
        if int(amount) < 80:
            return {count[1] + "数量": amount}
    for pattern, field, limit in (
        (r"(?:发动机)?最大扭矩\(N[·.*・]m(?:(?:/|@)(?:rpm|r/min))?\)", "最大扭矩(N·m)", 2000),
        (r"发动机扭矩\(N[·.*・]m\)", "最大扭矩(N·m)", 2000),
        (r"最大功率\(kW(?:/(?:rpm|r/min))?\)", "最大功率(kW)", 1500),
        (r"最大功率\(Ps/(?:rpm|r/min)\)", "最大马力(Ps)", 2000),
        (r"(?:发动机)?最大马力\(Ps(?:/rpm)?\)", "最大马力(Ps)", 2000),
        (r"发动机(?:最大)?功率\(kW(?:/rpm)?\)", "最大功率(kW)", 1500),
        (r"(?:发动机)?最大净功率\(kW(?:/rpm)?\)", "最大净功率(kW)", 1500),
        (r"(?:电动机总功率|(?:驱动)?电机(?:总功率|最大功率|峰值功率))\(kW\)", "电动机总功率(kW)", 2000),
        (r"(?:电动机总扭矩|(?:驱动)?电机(?:总扭矩|最大扭矩|峰值扭矩))\(N[·.*・]?m\)", "电动机总扭矩(N·m)", 4000),
        (r"前(?:置)?电动?机最大功率\(kW\)", "前电动机最大功率(kW)", 1500),
        (r"后(?:置)?电动?机最大功率\(kW\)", "后电动机最大功率(kW)", 1500),
        (r"前(?:置)?电动?机最大扭矩\(N[·.*・]?m\)", "前电动机最大扭矩(N·m)", 3000),
        (r"后(?:置)?电动?机最大扭矩\(N[·.*・]?m\)", "后电动机最大扭矩(N·m)", 3000),
        (r"系统(?:最大|综合)功率\(kW\)", "系统综合功率(kW)", 2500),
        (r"系统(?:最大|综合)扭矩\(N[·.*・]?m\)", "系统综合扭矩(N·m)", 4000),
    ):
        if re.fullmatch(pattern, name, re.I):
            value = re.fullmatch(r"(\d+(?:\.\d+)?)(?:(?:/|@)\d{3,5}(?:[~-]\d{3,5})?)?", text)
            if value and 0 < float(value[1]) <= limit:
                return {field: value[1]}
    if re.fullmatch(r"(?:六合一)?驱动电机总功率", name):
        pw = re.fullmatch(r"(\d+(?:\.\d+)?)(?:千瓦|kW)", text, re.I)
        if pw and 0 < float(pw[1]) <= 2000:
            return {"电动机总功率(kW)": pw[1]}
    if re.fullmatch(r"(?:六合一)?驱动电机总扭矩", name):
        tq = re.fullmatch(r"(\d+(?:\.\d+)?)(?:牛[·.]?米|N[·.*・]?m)", text, re.I)
        if tq and 0 < float(tq[1]) <= 4000:
            return {"电动机总扭矩(N·m)": tq[1]}
    if (re.match(r"^(?:直流快充时间|快充(?:充电)?(?:时间|时长))", name)
            or re.match(r"^(?:SOC)?\d{1,2}%[-~至充]+\d{2,3}%(?:SOC)?(?:直流)?快充(?:充电)?(?:时间|时长)", name, re.I)):
        span = re.search(r"(?:SOC)?(\d{1,2})%[-~至充]+(\d{2,3})%", name, re.I)
        if span and 0 <= int(span[1]) < int(span[2]) <= 100:
            values = {"快充电量(%)": span[1] + "-" + span[2]}
            duration = re.fullmatch(r"(\d+(?:\.\d+)?)(?:分钟|min)?", text, re.I)
            if duration and ("分钟" in name + text or "min" in (name + text).lower()):
                values["快充时间[min]"] = duration[1]
            return values
    if name == "电池快充电量范围(%)":
        rng = re.fullmatch(r"(\d{1,2})[-~](\d{2,3})", text)
        if rng and 0 <= int(rng[1]) < int(rng[2]) <= 100:
            return {"快充电量(%)": rng[1] + "-" + rng[2]}
    if name in {"电池温度管理系统(低温加热、APP远程预加热)", "电池温度管理系统(低温加热)"} and text == "●":
        return {"电池温度管理": "低温加热"}
    if name == "动力电池冷却方式" and text in {"风冷", "液冷", "直冷"}:
        return {"电池冷却方式": text}
    if name == "电芯品牌" and re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9()]{2,30}", text):
        return {"电芯品牌": text}
    if re.fullmatch(r"油箱容积\(L\)", name, re.I):
        tank = re.fullmatch(r"(\d+(?:\.\d+)?)(?:L|升)?(?:,高压油箱)?", text, re.I)
        if tank and 1 <= float(tank[1]) <= 300:
            return {"油箱容积(L)": tank[1]}
    for pattern, field, units, low, high in [
        (r"长(?:度)?(?:\(mm\))?", "长(mm)", r"毫米|mm", 2000, 7000),
        (r"宽(?:度)?(?:\(mm\))?", "宽(mm)", r"毫米|mm", 1000, 3000),
        (r"高(?:度)?(?:\(mm\))?", "高(mm)", r"毫米|mm", 800, 4000),
        (r"轴距(?:\(mm\))?", "轴距(mm)", r"毫米|mm", 1200, 6000),
        (r"前轮距(?:\(mm\))?", "前轮距(mm)", r"毫米|mm", 800, 3000),
        (r"后轮距(?:\(mm\))?", "后轮距(mm)", r"毫米|mm", 800, 3000),
        (r"整备质量(?:\(kg\))?", "整备质量(kg)", r"公斤|kg", 400, 6000),
        (r"(?:最大)?满载质量(?:\(kg\))?", "满载质量(kg)", r"公斤|kg", 500, 9000),
        (r"(?:最小)?转弯半径(?:\(m\))?", "最小转弯半径(m)", r"米|m", 2, 15),
        (r"(?:动力)?电池(?:总电量|电量|能量|容量)\*?(?:\(kWh\))?", "电池能量(kWh)", r"千瓦时|kWh", 1, 300),
        (r"最高车速(?:\(km/h\)|km/h)?", "最高车速(km/h)", r"公里/小时|km/h", 60, 500),
        (r"(?:0[-~]100km/h加速时间|百公里加速时间|零百加速)(?:\(s\))?", "百公里加速(s)", r"秒|s", 1, 60),
        (r"车门数(?:\(个\))?", "车门数(个)", "门|个", 2, 6),
        (r"座位数(?:\(个\))?", "座位数(个)", "座|个", 1, 12),
        (r"接近角(?:\([°度o]\))?", "接近角(°)", "°|度", 1, 90),
        (r"离去角(?:\([°度o]\))?", "离去角(°)", "°|度", 1, 90),
        (r"最小离地间隙\(mm\)", "最小离地间隙(mm)", r"毫米|mm", 50, 500),
        (r"满载最小离地间隙\(mm\)", "满载最小离地间隙(mm)", r"毫米|mm", 50, 500),
    ]:
        if not re.fullmatch(pattern, name, re.I):
            continue
        candidate = simple if field == "电池能量(kWh)" else text
        match = re.fullmatch(r"(\d+(?:\.\d+)?)(?:" + units + r")?", candidate, re.I)
        if match and low <= float(match[1]) <= high:
            return {field: match[1]}
    return {}


def navigation_road(label):
    """Only explicit navigation scopes, never cruise, roaming or generic ADAS."""
    text = plain(label).upper()
    match = re.fullmatch(r"(城区|城市|高速)(?:导航辅助|领航辅助)\((CITY|HIGHWAY)(?:NOA|NCA)\)", text)
    if match and (match[1] == "高速") == (match[2] == "HIGHWAY"):
        return "高速路段" if match[1] == "高速" else "城市路段"
    match = re.fullmatch(r"(城区|城市|高速)(?:领航辅助\(NCA-(CITY|HIGHWAY)\)|"
                         r"(?:NOA|NCA)(?:领航驾驶辅助)?(?:\(按导航路径行驶、智能调速、出入匝道\))?|"
                         r"(?:导航|领航)辅助驾驶)", text)
    if match and (not match[2] or (match[1] == "高速") == (match[2] == "HIGHWAY")):
        return "高速路段" if match[1] == "高速" else "城市路段"
    return ""


def record_road(trim, road, mark):
    if not road or mark not in {"●", "○", "×"}:
        return
    roads = trim.setdefault("roads", {})
    require(roads.get(road, mark) == mark)
    roads[road] = mark


TYRE = r"(\d{3}/\d{2})/?(Z?R\d{2})"


def wheel_options(trim, label, cell):
    """Reading order and wheel size alone are not equipment status."""
    if not re.search("轮毂|轮胎", label):
        return
    for part in re.split(r"(?=[●○])", plain(cell)):
        if not part.startswith(("●", "○")):
            continue
        text = label if len(part) == 1 else part[1:]
        pair = re.search("前" + TYRE + "[,、/]后" + TYRE, text)
        common = re.search(r"\((?:搭)?配" + TYRE + r"(?:[\u4e00-\u9fff]{0,9})轮胎", text)
        if pair and len(re.findall(TYRE, text)) == 2:
            sizes = [pair[1] + pair[2], pair[3] + pair[4]]
        elif common and len(re.findall(TYRE, text)) == 1:
            sizes = [common[1] + common[2]] * 2
        else:
            continue
        for axle, size in zip(("前轮胎规格", "后轮胎规格"), sizes):
            choices = trim.setdefault("tyres", {}).setdefault(axle, {})
            # Optional wheel designs can use the standard tyre size.
            if part[0] == "●" or size not in choices:
                choices[size] = part[0]


def table(series, url, raw, title, names, prices, lines, year="", chips=None):
    require(0 < len(names) == len(prices) <= 40)
    require(len(set(map(compact, names))) == len(names))
    trims = [dict(name=name.strip(), price=price(p), values=field_book.Values()) for name, p in zip(names, prices)]
    charge_keys = frozenset({"快充电量(%)", "快充时间[min]"})
    ambiguous_charge = [False] * len(trims)
    for label, values in lines:
        if len(values) != len(trims):
            continue
        road = navigation_road(label)
        for index, (trim, value) in enumerate(zip(trims, values)):
            trim["values"].add(label, value)
            wheel_options(trim, plain(label), value)
            if road:
                # A dash alone may mean not documented. Never infer presence
                # from another scope or from an unmarked feature name.
                text = plain(value)
                mark = {"标配": "●", "标准配置": "●", "选装": "○", "选配": "○",
                        "◯": "○", "不支持": "×", "未配备": "×"}.get(text, text)
                record_road(trim, road, mark)
            for key, fact in extract(label, value).items():
                if key in charge_keys:
                    if ambiguous_charge[index]:
                        continue
                    if key in trim["values"] and trim["values"][key] != fact:
                        ambiguous_charge[index] = True
                        for ck in charge_keys:
                            trim["values"].pop(ck, None)
                        continue
                else:
                    require(trim["values"].get(key, fact) == fact)
                trim["values"][key] = fact
    for index, trim in enumerate(trims):
        require(trim["name"] and len(trim["name"]) <= 96 and len(trim["values"]) >= 2)
        if chips and chips[index]:
            trim["chips"] = chips[index]
    return dict(series=series, url=url, sha256=hashlib.sha256(raw).hexdigest(), title=title, year=year, trims=trims)


def mg_menu(data):
    models = json.loads(data)
    require(isinstance(models, list) and 0 < len(models) <= 40)
    result = {}
    for model in models:
        key = model["modal"]
        require(re.fullmatch(r"[a-z0-9_-]{2,24}", key) and key not in result)
        result[key] = model["name"]
    return result


def mg_table(code, name, raw):
    document = json.loads(raw)
    title = document["title"]
    require(compact(title).casefold() == compact(name).casefold())
    names = [re.sub(r"\s*官方指导价$", "", x["val"]).strip() for x in document["tr"]]
    prices = [x["price"] for x in document["tr"]]
    lines, packages = [], []
    for group in document["th"]:
        for block in group["val"]:
            for item in block["val"]:
                if isinstance(item, dict) and item.get("name") and isinstance(item.get("val"), list):
                    if "选装" in group["name"]:
                        packages.append((group["name"] + " · " + item["name"], [cell.get("val") for cell in item["val"]]))
                    else:
                        lines.append((item["name"], [cell.get("val") for cell in item["val"]]))
    year = re.search(r"(20\d\d)款", title)
    series = re.sub(r"20\d\d款|全新", "", title).strip()
    require(series.upper().startswith("MG"))
    result = table(series, MG + "configure.html?vehicle=" + code, raw, title, names, prices, lines,
                   year[1] if year else "")
    for name, cells in packages:
        if len(cells) == len(names):
            for trim, value in zip(result["trims"], cells):
                trim["values"].add(name, value)
    return result


def mg_faq_links(raw, series):
    """Use the manufacturer's question index, never arbitrary URLs in an answer."""
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    links = {}
    for link in page.select(".doc-index-group a[href]"):
        path = link["href"]
        if not re.fullmatch(r"/faq/[a-z0-9_-]{2,96}\.html", path):
            continue
        question = compact(link.get_text()).removeprefix("名爵")
        match = re.fullmatch(r"(MG[A-Za-z0-9]+)(?:的)?(风阻系数|最小转弯半径|(?:是后驱吗\?)?操控)"
                             r"(?:是多少|多大|多少|怎么样)\?", question, re.I)
        if match and match[1].upper() in series:
            links[MG + path[1:]] = ("操控" in match[2], match[1].upper())
    return [(name, url) for url, (_general, name) in sorted(links.items(), key=lambda item: item[1][0])]


def mg_vehicle_links(raw, codes):
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    links = {}
    for link in page.select('a[href^="/vehicles/"]'):
        match = re.fullmatch(r"(/vehicles/[a-z0-9_-]{2,24}/([a-z0-9_-]{2,24})\.html)"
                             r"(?:\?vehicle=([a-z0-9_-]{2,24}))?", link["href"])
        if match and match[2] in codes and (not match[3] or codes.get(match[3]) == codes[match[2]]):
            links.setdefault(MG + match[1][1:], codes[match[2]])
    return [(name, url) for url, name in links.items()]


def mg_series_facts(series, url, raw):
    """Extract qualified series claims separately from version-specific trim readings."""
    page = BeautifulSoup(raw.decode("utf8"), "html.parser")
    canonical = page.select('link[rel="canonical"]')
    require(len(canonical) == 1 and canonical[0].get("href") in {url, "/" + url.removeprefix(MG)})
    name = re.escape(series) + r"(?![a-zA-Z0-9])"
    date = ""
    if re.fullmatch(re.escape(MG) + r"faq/[a-z0-9_-]{2,96}\.html", url):
        heroes = page.select(".geo-hero__copy")
        require(len(heroes) == 1)
        hero = heroes[0]
        require(hero.h1 and re.match(r"(?:名爵)?" + name, compact(hero.h1.get_text()), re.I))
        scope = hero.select_one(".geo-eyebrow")
        require(scope and compact(scope.get_text()).split("·")[-1].upper() == series)
        meta = hero.select_one(".geo-meta")
        stamp = meta and re.fullmatch(r"上汽MG更新于(20\d\d/\d\d/\d\d)", compact(meta.get_text()))
        require(stamp)
        date = datetime.strptime(stamp[1], "%Y/%m/%d").date().isoformat()
        answers = hero.select(".geo-direct-answer")
        require(len(answers) == 1)
        texts = [compact(answers[0].get_text()).removeprefix("直接回答")]
        require(re.match(r"(?:名爵)?" + name, texts[0], re.I))
    else:
        require(re.fullmatch(re.escape(MG) + r"vehicles/[a-z0-9_-]{2,24}/[a-z0-9_-]{2,24}\.html", url))
        require(page.title and re.match(r"(?:名爵)?" + name, compact(page.title.get_text()), re.I))
        texts = [compact(node.get_text()) for node in page.select(".scene-table-x-label-desc-item")]

    digest = hashlib.sha256(raw).hexdigest()
    facts = []
    for text in texts:
        if len(text) > 1500 or re.search(r"竞品|对手|相比|对比|优于|不及|其他车型|同级车|部分车型|仅限|20\d\d款|"
                                         r"版(?!本)|(?:部分|特定|不同|高配|低配)版本|(?:高|低)配车型", text):
            continue
        if any(model.upper() != series for model in re.findall(r"MG[a-z0-9]+", text, re.I)):
            continue
        # Keep mode preconditions with the reading rather than treating them
        # as a disposable clause and publishing an unconditional minimum.
        mode_pattern = r"(?:开启|启用|关闭|切换至)[\u4e00-\u9fff]{2,20}(?:后|时|下)"
        text = re.sub("(" + mode_pattern + r"),(?=(?:整车)?(?:风阻系数|最小转弯半径))", r"\1", text)
        for segment in re.finditer(r"[^,;。!?]+", text):
            clause = segment[0]
            clause = re.sub(r"^(?:名爵)?" + name + r"的?", "", clause, flags=re.I)
            match = re.fullmatch(
                "(" + mode_pattern + ")?"
                r"(?:整车)?(风阻系数|最小转弯半径)(?:为|是|:)?(约为?|低至|仅为?|可低至)?"
                r"(\d{1,2}(?:\.\d{1,4})?)(Cd|m|米)(?:\(([\u4e00-\u9fff]{2,28})\))?", clause, re.I)
            if not match:
                continue
            mode, label, approx, value, unit, condition = match.groups()
            if (label == "风阻系数") != (unit.lower() == "cd"):
                continue
            # The answer may qualify a number *after* the unit. Only accept
            # unqualified trailing prose when the rest of the sentence is an
            # independent aerodynamic explanation. Any mode/trim restriction
            # elsewhere in the answer still invalidates that extraction.
            tail = text[segment.end():].strip("。!?")
            if tail:
                explanation = tail.split("。", 1)[0]
                if (label != "风阻系数" or not re.fullmatch(
                        r",(?:这(?:一数值|一成绩)?在同级(?:别)?(?:轿车|车型)中(?:处于|达到)(?:领先|优秀)水平"
                        r"|风阻每降低\d+%,续航可(?:提高|提升)(?:\d+%)?)", explanation)
                        or re.search(r"模式|状态下|开[启关]|启用|关闭|切换|仅|适用|配备|选装|需|限于|"
                                     r"轮胎|轮圈|高配|低配|顶配|版本|条件下|情况下|前提|取决于", tail)):
                    continue
            if condition and (mode or not re.fullmatch(r"(?:开启|启用|关闭|切换至)[\u4e00-\u9fff]+(?:后|时|下|极限值)", condition)):
                continue
            # Accept a later radius only after a complete, scope-neutral
            # introductory clause. Unknown prose can qualify the whole sentence.
            if segment.start():
                prior = text[:segment.start()]
                if (label != "最小转弯半径" or not condition or "转向" not in condition
                        or not re.fullmatch(r"(?:名爵)?" + name + r"(?:转向精准|指向性好|转向灵活|转向轻盈),",
                                            prior, re.I)):
                    continue
            for field in extract(label, value):
                qualifier = "，".join(part for part in (approx, mode, condition) if part)
                facts.append(dict(field=field, value=value, qualifier=qualifier, url=url, sha256=digest, date=date))
    return facts


def deepal_table(code, raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    titles = doc.select('[class*="mainTitle___"]')
    require(len(titles) == 1)
    title = compact(titles[0].get_text())
    require("配置表" in title and "深蓝" in title and re.search(r"深蓝(?:20\d\d款)?" + re.escape(code) + r"(?![0-9])", title))
    lines, marked = [], []
    for block in doc.select('[class*="configurationLite___"]'):
        cells = block.select('[class*="configurationLiteValue___"] > div > div')
        if cells:
            label = block.find(recursive=False).get_text(strip=True)
            lines.append((label, [v.get_text(strip=True) for v in cells]))
            marked.append((plain(label), cells))
    require(len(lines) > 10 and "标配" in lines[0][0] and "指导价" in lines[1][0])
    year = re.search(r"(20\d\d)款", title)
    result = table("深蓝" + code, DEEPAL.format(code), raw, title, lines[0][1], lines[1][1], lines[2:],
                   year[1] if year else "")
    # Deepal uses icons rather than text for standard, optional and absent.
    # CPA, cruise and NCA are separate functions; only NCA supplies road status.
    for label, cells in marked:
        if len(cells) != len(result["trims"]):
            continue
        for trim, cell in zip(result["trims"], cells):
            marks = set()
            if cell.select(".icon-biaopei"):
                marks.add("●")
            if cell.select(".icon-xuanpei"):
                marks.add("○")
            if cell.select(".icon-wu"):
                marks.add("×")
            if len(marks) != 1:
                continue
            mark = marks.pop()
            if not cell.get_text(strip=True):
                trim["values"].add(label, mark)
            record_road(trim, navigation_road(label), mark)
            speaker = re.fullmatch(r"(?:高品质)?(\d{1,2})个?扬声器(?:、.*)?", label)
            if speaker and mark == "●":
                trim["values"]["扬声器数量"] = speaker[1]
            if label == "高感知摄像头" and mark == "●":
                text = compact(cell.get_text())
                positions = re.fullmatch(
                    r"前视[x×](\d)个侧视[x×](\d)个环视[x×](\d)个后视[x×](\d)个", text)
                if positions:
                    trim["values"]["车外摄像头数量"] = str(sum(map(int, positions.groups())))
    return result


def xpeng_table(slug, raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    title = compact(doc.title.get_text())
    series = re.fullmatch(r"(?:全新)?(?:(20\d\d)款)?(?:小鹏)?(?:MONA)?([A-Z]\d+(?:\+|i)?|GX)参数配置表", title)
    require(series and re.fullmatch(re.escape(series[2].lower().replace("+", "_plus")) + r"(?:n|_20\d\d)?", slug))
    records = []
    for script in doc.select("script"):
        body = script.get_text().strip().rstrip(";")
        if body.startswith("self.__next_f.push(") and "configdata" in body:
            # Parse data only. The manufacturer's scripts are never evaluated here.
            envelope = json.loads(body[len("self.__next_f.push("):-1])
            payload = json.loads(envelope[1].split(":", 1)[1])
            records.extend(payload[3]["configdata"])
    require(1 <= len(records) <= 4)
    name = ("小鹏MONA " if "MONA" in title else "小鹏") + series[2]
    tables = [xpeng_sheet(slug, raw, title, sheet, name, series[1] or "") for sheet in records]
    result = tables[0]
    result["trims"] = [car for sheet in tables for car in sheet["trims"]]
    require(len({car["name"] for car in result["trims"]}) == len(result["trims"]))
    return result


def xpeng_sheet(slug, raw, title, sheet, model, year):
    names = [plain(n) for n in sheet["carType"]["data"]]
    prices = sheet["priceConfig"]["data"]
    lines, chips = [], [[] for _ in names]
    equipment = [{} for _ in names]
    panels = [[] for _ in names]
    for group in sheet["data"]:
        for item in group["data"]:
            values = item.get("data", [])
            name = plain(item["name"])
            if not isinstance(values, list) or not values:
                continue
            # These labels describe functions, not an explicit sensor count.
            # Only an independent, trim-specific count table may supply numbers.
            optional_group = re.search("选装|升级包|主题", group["name"])
            if len(values) in {1, len(names)}:
                for index, val in enumerate(values if len(values) > 1 else values * len(names)):
                    panels[index].append((group["name"] + " · " + name if optional_group else name, val))
            feature = {"DSM摄像头": "DSM", "OMS舱内摄像头-舱内影像": "OMS",
                       "小鹏图灵AI智驾(NGP)": "NGP"}.get(name)
            if feature and len(values) in {1, len(names)}:
                for i, mark in enumerate(values if len(values) > 1 else values * len(names)):
                    if mark in ("●", "○") and (not optional_group or feature == "OMS"):
                        equipment[i].setdefault(feature, set()).add(mark)
            if not re.search("选装|升级包|主题", group["name"]):
                # Some sheets name the cockpit processor in the feature label.
                # A separate whole-car compute package is not a cockpit processor.
                cockpit = re.fullmatch(r"(高通(?:骁龙)?(?:SA)?\d{4}[A-Z]?)(?:高性能)?(?:智能)?座舱芯片", name)
                if cockpit and len(values) in {1, len(names)}:
                    marks = values * len(names) if len(values) == 1 else values
                    lines.append(("座舱芯片", [cockpit[1] if mark == "●" else "" for mark in marks]))
                # A one-cell shared specification on this template spans every trim.
                lines.append((name, values * len(names) if len(values) == 1 else values))
            if len(values) != len(names) or "座舱" in name:
                continue
            match = re.fullmatch(r"(?:共)?(\d+)颗(.+?芯片)-有效算力(\d+)TOPS", name, re.I)
            explicit = re.fullmatch(r"辅助驾驶(.+?芯片)\*(\d+)颗?\(有效算力(\d+)TOPS\)", name, re.I)
            if not match and not explicit:
                continue
            count, chip, tops = match.groups() if match else (explicit[2], explicit[1], explicit[3])
            # Whole-car compute can include a cockpit processor. Unscoped figures
            # may corroborate readings, but must never add new ADAS capacities.
            for i, status in enumerate(values):
                if status in {"●", "○"}:
                    fact = [status, count + "颗" + chip, int(tops), "辅助驾驶" if explicit else "全车"]
                    if fact not in chips[i]:
                        chips[i].append(fact)
    result = table(model, XPENG.format(slug), raw, title, names, prices, lines, year, chips)
    if slug == "gx":
        for field, key, options in (
            ("能源类型", "energy", {"REEV增程式电动": "增程式", "BEV纯电动": "纯电动"}),
            ("驱动形式", "drive", {"单电机两驱": "两驱", "双电机四驱": "四驱"}),
        ):
            columns = [values for label, values in lines if label == field]
            require(len(columns) == 1 and len(columns[0]) == len(names))
            for item, value in zip(result["trims"], columns[0], strict=True):
                require(plain(value) in options)
                item[key] = options[plain(value)]
    for trim, choices in zip(result["trims"], equipment, strict=True):
        flags = {k: next(iter(v)) for k, v in choices.items() if len(v) == 1}
        if flags:
            trim["driverFeatures"] = flags
    for trim, panel in zip(result["trims"], panels, strict=True):
        trim["values"] = field_book.Values(trim["values"], panel)
    return result


def avatr_table(code, raw):
    """Bind the selected trim by native column and parameter IDs, not visual position."""
    require(code in AVATR_MODELS)
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    nodes = doc.select("script#__NEXT_DATA__[type='application/json']")
    require(len(nodes) == 1)
    page = json.loads(nodes[0].get_text())
    props = page["props"]["pageProps"]
    data = props["initData"]
    cfg = data["carConfigVO"]
    require(page["page"] == "/configuration" and page["query"].get("car") == props["carTypeCode"] ==
            cfg["carTypeCode"] == code and props["language"] == "zh" and str(cfg["languageType"]) == "1")
    title = compact(cfg["configName"])
    series = "阿维塔" + code
    header = re.fullmatch(re.escape(series) + r"(?:(20\d\d)款)?配置表CN(?:_\d{8})?", title)
    require(header)
    labels = {}
    required = {"全国建议零售价", "长*宽*高(mm)", "轴距(mm)", "能源类型", "驱动形式",
                "CLTC纯电续航里程(km)", "辅助驾驶系统"}
    for group in data["paramGroupVOList"]:
        for field in group.get("paramVOList") or ():
            label = plain(field["paramName"])
            if label not in required:
                continue
            require(label not in labels and field["paramId"] not in labels.values() and
                    field["configId"] == group["configId"] == cfg["configId"])
            labels[label] = field["paramId"]
    require(labels.keys() == required)
    trims, seen = [], set()
    for car in data["subCarVOList"]:
        key = car["subCarTypeId"]
        require(key and key not in seen and car["configId"] == cfg["configId"])
        seen.add(key)
        fields = {}
        for label, param in labels.items():
            cell = car["paramValueVOMap"][param]
            require(cell["configId"] == cfg["configId"] and cell["paramId"] == param and
                    cell["carSubTypeId"] == key)
            if label == "辅助驾驶系统" and cell.get("paramValueEnum"):
                items = cell["paramValueEnum"]
                require(not cell.get("paramValueText") and all(x["value"] in {"1", "4"} for x in items))
                selected = [compact(x["label"]) for x in items if x["value"] == "1"]
                require(len(selected) == 1)
                fields[label] = selected[0]
            else:
                fields[label] = plain(cell["paramValueText"]).replace("\u2060", "")
        drive = fields["驱动形式"]
        energy = {"纯电动": "纯电动", "增程式混动": "增程式"}.get(fields["能源类型"])
        distance = fields["CLTC纯电续航里程(km)"]
        require(energy and re.fullmatch(r"\d{3,4}", distance) and re.fullmatch(
            r"华为乾[崑坤](?:智驾)?ADS(?:Max|Pro|Ultra|SE)", fields["辅助驾驶系统"], re.I))
        values = {name: value for label in ("长*宽*高(mm)", "轴距(mm)")
                  for name, value in extract(label, fields[label]).items()}
        require(len(values) == 4)
        values.update({"CLTC纯电续航(km)": distance, "辅助驾驶系统": fields["辅助驾驶系统"]})
        values = field_book.Values(values)
        for group in data["paramGroupVOList"]:
            for item in group.get("paramVOList") or ():
                pid = item["paramId"]
                cell = car["paramValueVOMap"].get(pid)
                if (not cell or item.get("configId") != cfg["configId"] or cell.get("paramId") != pid
                        or cell.get("carSubTypeId") != key or cell.get("configId") != cfg["configId"]):
                    continue
                selected_labels = [str(e["label"]) for e in cell.get("paramValueEnum") or ()
                                   if isinstance(e, dict) and e.get("value") == "1" and e.get("label")]
                values.add(item["paramName"], cell.get("paramValueText") or " / ".join(selected_labels))
        trims.append(dict(name=compact(car["carSubTypeName"]), drive=drive, energy=energy, year=header[1] or "",
                          price=price(fields["全国建议零售价"].removeprefix("¥")), values=values))
    return catalogue_table(series, title, AVATR + "configuration?car=" + code, hashlib.sha256(raw).hexdigest(), trims)


def avatr_generation(code, raw):
    require(code in AVATR_MODELS)
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    state = json.loads(doc.select_one("script#__NEXT_DATA__").get_text())
    require(state["page"] == "/" + code)
    names = {compact(x) for x in doc.stripped_strings
             if re.fullmatch(r"华为乾[崑坤](?:智驾)?ADS\d{1,2}(?:\.\d+)?", compact(x))}
    require(len(names) == 1)
    return dict(value=names.pop(), url=AVATR + code, sha256=hashlib.sha256(raw).hexdigest())


def xpeng_menu(data):
    # Follow the public navigation names, not a guessed translation of the trim.
    html = data.decode("utf8").replace(r'\"', '"')
    pairs = re.findall(r'"text":"(?:20\d\d款)?([A-Z]\d+\+?|GX)","link":"/([a-z0-9_]{2,24})\.html","cover":', html)
    return sorted({slug for name, slug in pairs if slug.startswith(name.lower().replace("+", "_plus"))})


def deepal_menu(raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    return sorted({m[1] for label in doc.select('[class*="carName___"]')
                   if (m := re.search(r"深蓝([A-Z]{1,3}\d{1,3})$", label.get_text(strip=True)))})


def deepal_render(code, browser):
    """Read the public visible table. No decoding of the private API protocol."""
    from urllib.parse import urlparse
    page = browser.new_page(service_workers="block")
    denied = []

    def allowed(route):
        req = route.request
        u = urlparse(req.url)
        same_site = u.netloc in ("deepal.com.cn", "www.deepal.com.cn", "app-api.deepal.com.cn")
        read = req.method in ("GET", "OPTIONS") or (
            req.method == "POST" and u.netloc == "app-api.deepal.com.cn"
            and u.path == "/cms/appapi/v1/cmsOwParams/owDetails")
        if same_site and u.scheme == "https" and read and req.resource_type not in ("media", "image", "font"):
            route.continue_()
        else:
            route.abort()

    def status(response):
        if response.status in HOLD | {429} and response.request.resource_type in ("xhr", "fetch", "document"):
            denied.append(response.status)

    try:
        page.route("**/*", allowed)
        page.on("response", status)
        url = DEEPAL.format(code)
        response = page.goto(url, timeout=18000, wait_until="domcontentloaded")
        if response.status != 200:
            raise ValueError("http_" + str(response.status))
        require(page.url == url)
        page.locator('[class*="configurationLite___"]').nth(5).wait_for(timeout=14000)
        return page.content().encode()
    finally:
        page.close()
        if denied:
            raise ValueError("http_" + str(denied[0]))


def _download_with(requester, url):
    brochure = url.startswith(("https://www.bmw.com.cn/content/dam/", "https://www.saic-audi.cn/content/dam/"))
    limit = 9000000 if (brochure and url.endswith(".pdf")) or brand_tables.benz_specs.trusted_url(url) else 3000000
    with requester.get(url, stream=True, allow_redirects=False, timeout=(4, 9)) as response:
        if response.status_code != 200:
            raise ValueError("http_" + str(response.status_code))
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            require(len(data) <= limit)
        return bytes(data)


_ACTIVE_SESSION = contextvars.ContextVar("_ACTIVE_SESSION", default=None)


def download(url):
    return _download_with(_ACTIVE_SESSION.get() or requests, url)


def hima_menu(brand, raw):
    """Read the manufacturer's own catalogue, never follow an arbitrary href."""
    require(brand in HIMA_BRANDS)
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title and HIMA_BRANDS[brand] in compact(doc.title.get_text()))
    prefix = HIMA + brand + "/"
    slugs = {}
    for link in doc.select("a[href]"):
        url = link["href"]
        if not url.startswith(prefix):
            continue
        match = re.fullmatch(r"([a-z]{1,3}\d{1,3}t?(?:-new)?)/", url[len(prefix):])
        if match:
            slugs[match[1]] = None
    require(slugs)
    return list(slugs)[:5]


def aito_menu(raw):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title and "问界" in doc.title.get_text())
    links = (re.fullmatch(re.escape(AITO) + r"(m\d{1,2}(?:-new)?)/?", a["href"])
             for a in doc.select("a[href]"))
    return list(dict.fromkeys(link[1] for link in links if link))[:8]


def hima_table(brand, slug, raw, *, aito=False):
    require(brand in HIMA_BRANDS and re.fullmatch(r"[a-z]{1,3}\d{1,3}t?(?:-new)?", slug))
    require(not aito or (brand == "wenjie" and re.fullmatch(r"m\d{1,2}(?:-new)?", slug)))
    url = (AITO if aito else HIMA + brand + "/") + slug + "/configuration/"
    code = slug.removesuffix("-new").upper()
    make = HIMA_BRANDS[brand]
    series = make + code
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title)
    title = compact(doc.title.get_text())
    suffix = r"(?:Ultra)?(?:参数配置表)?-赛力斯华为联合设计(?:-AITO)?" if aito else r"(?:Ultra)?参数配置表?-(?:鸿蒙智行|华为)官网"
    require(re.fullmatch(make + "新?" + code + suffix, title))
    for footnote in doc.select("sup"):
        footnote.decompose()

    def text(cell):
        return compact(cell.get_text()).replace("\u2060", "")

    # Divide on actual header rows. Merged cells do not establish positional
    # identity; only use complete one-cell-per-trim rows from the same sheet.
    sheets = []
    leading_spacer = False
    for line in doc.select(".line"):
        heading = line.find("div", recursive=False)
        if not heading:
            continue
        key = text(heading)
        if line.find_parent(class_="table-mob-show"):
            continue
        nodes = line.select(".list > div")
        cells = [text(cell) for cell in nodes]
        header = ("first-line" if aito else "line-header") in line.get("class", [])
        if header:
            leading_spacer = aito and len(cells) > 1 and not cells[0] and all(cells[1:])
        if leading_spacer and cells:
            # A blank first header must also be blank on each aligned data row.
            # Reject a shifted row rather than assigning values to an adjacent SKU.
            if cells[0] or (not header and len(cells) != len(sheets[-1][0]) + 1):
                continue
            cells, nodes = cells[1:], nodes[1:]
        if header:
            if any("six-seat-title" in node.get("class", []) for node in nodes):
                cells = []
                for node in nodes:
                    classes = node.get("class", [])
                    if "five-seat-title" in classes or "six-seat-title" in classes:
                        continue
                    seats = [seat for seat in ("five", "six") if seat + "-seat-car" in classes]
                    require(len(seats) == 1)
                    cells.append(text(node) + ("五座" if seats == ["five"] else "六座"))
            require("配置名称" in key and 0 < len(cells) <= 40)
            sheets.append((cells, {}))
        elif sheets and cells and key:
            headers, entries = sheets[-1]
            if len(cells) != len(headers):
                if len(nodes) == 1 and "list-list-two" in (nodes[0].get("class") or []) and cells[0]:
                    cells = cells * len(headers)
                # Some tables span the same exterior measurements across
                # powertrain/seat groups. Only a unanimous figure can be used.
                elif (key not in {"轴距(mm)", "长×宽×高(mm)"} or len(cells) < 2 or len(set(cells)) != 1
                        or not all(re.search("[五六]座$", h) for h in headers)):
                    continue
                else:
                    cells = cells[:1] * len(headers)
            if key in entries and entries[key] != cells:
                entries[key] = None  # conflicting duplicate label
            else:
                entries[key] = cells
    require(0 < len(sheets) <= 6)
    result = None
    seen = set()
    for labels, entries in sheets:
        prices = entries.get("建议零售价") or entries.get("全国建议零售价")
        require(prices)
        names = []
        for label in labels:
            name = re.sub("^" + make + "新?" + code, "", label)
            if aito and code + "Ultra" in title:
                require("Ultra" in name)
            require(name and not re.match(r"^(?:问界|智界|享界|尊界|尚界|[A-Z]\d{1,3})", name))
            names.append(name)
        lines = []
        for key, cells in entries.items():
            if not cells:
                continue
            if key in {"电池容量(kWh)", "电池电量(kWh)"}:
                key = "电池能量(kWh)"
                cells = [v.removeprefix("●") for v in cells]
            lines.append((key, cells))
        sheet = table(series, url, raw, title, names, [v.removeprefix("¥") for v in prices], lines)
        for i, trim in enumerate(sheet["trims"]):
            def value(label):
                return entries[label][i] if entries.get(label) else ""

            # Only sum an exhaustive, disjoint set of exterior positions.
            positions = value("高感知摄像头") or value("高感知摄像头(个)")
            pos_inner = positions.removeprefix("●")
            if pos_inner.startswith("(") and pos_inner.endswith(")"):
                pos_inner = pos_inner[1:-1]
            pos_parts = re.findall(r"(前视|后视|侧视|环视)×?(\d)个?", pos_inner)
            if pos_parts and re.fullmatch(r"(?:(?:前视|后视|侧视|环视)×?\d个?[+,，]?)+", pos_inner):
                by_pos = {}
                for pos_name, pos_cnt in pos_parts:
                    if pos_name in by_pos:
                        by_pos = {}
                        break
                    by_pos[pos_name] = int(pos_cnt)
                if set(by_pos) == {"前视", "后视", "侧视"}:
                    surround = re.fullmatch(r"●?\(?(\d)个\)?", value("全景摄像头"))
                    if surround:
                        by_pos["环视"] = int(surround[1])
                if set(by_pos) == {"前视", "后视", "侧视", "环视"} and all(by_pos.values()):
                    total = str(sum(by_pos.values()))
                    require(trim["values"].get("车外摄像头数量", total) == total)
                    trim["values"]["车外摄像头数量"] = total
            lidar_text = value("激光雷达")
            if lidar_text.startswith("●") and "○" not in lidar_text and "舱内" not in lidar_text:
                lidar_parts = re.findall(r"(\d+)个[^○,，]*激光雷达", lidar_text)
                if lidar_parts and re.fullmatch(r"●(?:[,，]?\d+个[^○,，]*激光雷达)+", lidar_text):
                    lidar_total = str(sum(map(int, lidar_parts)))
                    if 0 < int(lidar_total) < 20:
                        require(trim["values"].get("激光雷达数量", lidar_total) == lidar_total)
                        trim["values"]["激光雷达数量"] = lidar_total
            seat = re.search("([五六])座$", trim["name"])
            if seat:
                count = "5" if seat[1] == "五" else "6"
                require(trim["values"].get("座位数(个)", count) == count)
                trim["values"]["座位数(个)"] = count
            energy = value("能源类型") or trim["name"]
            if "增程" in energy:
                trim["energy"] = "增程式"
            elif "纯电" in energy:
                trim["energy"] = "纯电动"
            require(not ("增程" in trim["name"] and trim.get("energy") != "增程式"))
            require(not ("纯电" in trim["name"] and trim.get("energy") != "纯电动"))
            for attr, label, pattern in (("drive", "驱动形式", r"前驱|后驱|四驱"),
                                         ("lidar", "激光雷达", r"\d{2,4}线")):
                tokens = set(re.findall(pattern, value(label)))
                if len(tokens) == 1 and "○" not in value(label):
                    trim[attr] = tokens.pop()
            key = (trim["name"], trim["price"])
            require(key not in seen)
            seen.add(key)
        if result is None:
            result = sheet
        else:
            result["trims"].extend(sheet["trims"])
    require(len(result["trims"]) <= 80)
    return result


def catalogue_fields(entries):
    """A scalar must be unique per trim. A disjunction or a package is not a scalar."""
    entries = list(entries)
    facts = {}
    for name, raw in entries:
        if not isinstance(name, str) or not isinstance(raw, str):
            continue
        label = plain(name).replace("x宽", "×宽")
        value = re.sub(r"(?<=\d),(?=\d{3}(?:\D|$))", "", plain(raw)).replace("x", "×")
        if re.fullmatch(r"\d{1,2}个?扬声器", label) and value == "●":
            value, label = re.match(r"\d+", label)[0], "扬声器数量"
        for key, fact in extract(label, value).items():
            facts.setdefault(key, set()).add(fact)
    return field_book.Values({k: next(iter(v)) for k, v in facts.items() if len(v) == 1}, entries)


def vehicle_menu(raw, prefix):
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    links = {}
    for node in doc.select("a[href]"):
        match = re.fullmatch(re.escape(prefix) + r"([a-z0-9-]{2,35})/", node["href"])
        if match and re.search(r"[a-z]", match[1]):
            links[match[1]] = None
    require(links)
    return list(links)[:24]


def catalogue_table(series, title, url, digest, trims):
    require(0 < len(trims) <= 60 and 1 < len(series) <= 40)
    require(len({(t["name"], t["price"], t.get("year")) for t in trims}) == len(trims))
    return dict(series=series, title=title, url=url, year="", sha256=digest, trims=trims)


def chery_table(slug, raw):
    require(re.fullmatch("[a-z0-9-]{2,35}", slug))
    text = raw.decode("utf8")
    doc = BeautifulSoup(text, "html.parser")
    title = compact(doc.title.get_text())
    match = re.fullmatch(
        r"((?:(20\d\d)款)?(?:全新(?:一代)?|第[一二三四五六七八九十]代)?(瑞虎|艾瑞泽)([0-9]+)([^<>]{0,17}))配置表?",
        title)
    require(match)
    title_year = match[2] or ""
    series = match[3] + match[4]
    require(slug.startswith(("tiggo" if match[3] == "瑞虎" else "arrizo") + match[4]))
    # A family number alone is not a series identity. A suffix such as
    # 5x, 7L or 9X can identify a different product at a similar price.
    suffix = re.match(r"[A-Za-z]+", match[5])
    if suffix:
        tail = suffix[0]
        require(tail.upper() in {"PLUS", "PRO", "X", "L"})
        require(slug.startswith(("tiggo" if match[3] == "瑞虎" else "arrizo") +
                                match[4] + tail.lower()))
        series += " " + tail.upper() if tail.upper() in {"PLUS", "PRO"} else tail
    tokens = re.split(r"\bvar\s+configJson\s*=\s*", text)
    require(len(tokens) == 2)
    cfg = json.JSONDecoder().raw_decode(tokens[1])[0]
    require(isinstance(cfg["config"], list) and len(cfg["config"]) <= 60)
    trims = []
    for row in cfg["config"]:
        require(isinstance(row, dict) and len(row) == 1)
        name, sections = next(iter(row.items()))
        items = [(k, v) for group in sections.values() for field in group for k, v in field.items()]
        prices = [plain(v) for k, v in items if plain(k) in {"官方指导价(元)", "上市指导价(元)", "厂商指导价(元)"}]
        if not prices:
            prices = [plain(v) for k, v in items if plain(k) in {"官方指导价(元)-5座", "上市指导价(元)-5座", "厂商指导价(元)-5座"}]
        # Never substitute a promotion, deposit or subsidy for MSRP.
        if len(prices) != 1 or not re.fullmatch(r"(?:\d{5,7}|\d{1,3},\d{3})", prices[0]):
            continue
        fields = catalogue_fields(items)
        if len(fields) < 3:
            continue
        year = re.match(r"(20\d\d)款", name)
        power = next((plain(v) for k, v in items if plain(k) in {"动力总成", "动总"}), "")
        trims.append(dict(name=compact(name), price=price(prices[0]), values=fields,
                          year=year[1] if year else title_year, power=power[:45]))
    return catalogue_table(series, title, CHERY + slug + "/carconfig/", hashlib.sha256(raw).hexdigest(), trims)


def kia_ids(page, slug):
    require(re.fullmatch("[a-z0-9-]{2,35}", slug))
    text = page.decode("utf8")
    found = re.findall(r"\$Mson\['CarSeriesID'\]='([1-9]\d{0,5})'", text)
    require(len(found) == 1 and "/vehicles/" + slug + "/" in text)
    return found[0]


def kia_versions(number):
    require(re.fullmatch(r"[1-9]\d{0,5}", number))
    # Same anonymous, read-only catalogue lookup as the public specs page.
    with requests.post(KIA_VERSIONS, json={"Str": number}, allow_redirects=False,
                       timeout=(4, 8), stream=True) as response:
        if response.status_code != 200:
            raise ValueError("http_" + str(response.status_code))
        payload = response.raw.read(600001, decode_content=True)
        require(len(payload) <= 600000)
        return payload


def kia_table(slug, page, versions, catalogue):
    kia_ids(page, slug)
    response = json.loads(versions)
    require(response.get("success") is True)
    info = response["data"]
    title = compact(info["CarSeriesName"])
    series = re.sub(r"^(?:20\d\d款|全新|新一代|新)", "", title)
    require(series and series in compact(BeautifulSoup(page.decode("utf8"), "html.parser").title.text))
    if re.fullmatch(r"[A-Za-z]+\d+", series):
        series = "起亚" + series
    groups = [v for v in json.loads(catalogue.decode("utf-8-sig"))
              if str(v["CarSeriesID"]) == str(info["CarSeriesCMSID"])]
    require(len(groups) == 1)
    models = groups[0]["CarModels"]
    require(0 < len(info["Lists"]) <= 60)
    for field in ("CarModelID", "CMSID"):
        require(len({str(v[field]) for v in info["Lists"]}) == len(info["Lists"]))
    trims = []
    year = re.match(r"(20\d\d)款", title)
    for item in info["Lists"]:
        matches = [t for t in models if str(t["CarModelID"]) == str(item["CMSID"])]
        require(len(matches) == 1 and re.fullmatch(r"[1-9]\d{0,8}", str(item["CarModelID"])))
        guide = item.get("OriginalPrice") or item["Price"]
        if item.get("IsFixedPrice") and not item.get("OriginalPrice"):
            continue
        fields = [(v["Name"], v["Value"]) for s in matches[0]["Sections"] for v in s["Fields"]]
        values = catalogue_fields(fields)
        if len(values) < 3:
            continue
        drive = next((plain(v) for k, v in fields if plain(k) == "驱动方式"), "")
        gear = next((plain(v) for k, v in fields if plain(k) == "变速箱类型"), "")
        trims.append(dict(name=compact(item["Name"]), price=price(str(guide)), values=values,
                          modelId=str(item["CarModelID"]), drive=drive[:16], gear=gear[:16],
                          year=year[1] if year else ""))
    require(trims)
    base = KIA + "/vehicles/" + slug + "/specs/"
    return catalogue_table(series, title, base + trims[0]["modelId"] + "/",
                           hashlib.sha256(page + versions + catalogue).hexdigest(), trims)


# Public comparison sheet. Only follow the two same-origin module filenames;
# the web bundle is untrusted data and is never evaluated.
MAZDA = "https://www.changan-mazda.com.cn"
MAZDA_COMPARE = MAZDA + "/compare/?name="
CHANGAN = "https://www.changan.com.cn/cars/"
CHANGAN_MODELS = {
    "cs85": ("长安CS85 COUPE", "CS85COUPE", "index.html"),
    "cs55plusblue": ("长安CS55PLUS", "CS55PLUS蓝鲸版", "index.html"),
    "cs55plus_2021": ("长安CS55PLUS", "第二代CS55PLUS", "index.html"),
    "raeton_ccblue": ("锐程CC", "新锐程CC蓝鲸版", ""),
}


def mazda_sheet(fetch):
    html = BeautifulSoup(fetch(MAZDA_COMPARE + "MAZDA+EZ-6").decode("utf8"), "html.parser")
    scripts = [s["src"] for s in html.select('script[type="module"][src]')
               if re.fullmatch(r"/_nuxt/[A-Za-z0-9_-]{4,48}\.js", s["src"])]
    require(len(scripts) == 1)
    entry = fetch(MAZDA + scripts[0]).decode("utf8")
    chunks = re.findall(r'path:"/compare",component:[^;{}]{0,120}?import\("\./([A-Za-z0-9_-]{4,48}\.js)"\)', entry)
    require(len(chunks) == 1)
    return fetch(MAZDA + "/_nuxt/" + chunks[0])


def mazda_literal(code, offset):
    """Decode just the comparison object, with a finite key vocabulary and no expressions."""
    tokens = []
    depth = 0
    decoder = json.JSONDecoder()
    while offset < len(code):
        char = code[offset]
        if char == '"':
            value, offset = decoder.raw_decode(code, offset)
            tokens.append(json.dumps(value, ensure_ascii=False))
            continue
        if char == chr(96):
            stop = code.index(chr(96), offset + 1)
            value = code[offset + 1:stop]
            require("$" not in value and "\\" not in value)
            tokens.append(json.dumps(value, ensure_ascii=False))
            offset = stop + 1
            continue
        if char in "{[":
            depth += 1
            require(depth <= 16)
        elif char in "]}":
            depth -= 1
        elif char not in ":, \r\n\t":
            key = re.match(r"(?:纯电|增程|燃油|carVersions|sections|items|id|title|subTitle|name|price|label|key|values):",
                           code[offset:offset + 20])
            require(key)
            tokens.append('"' + key[0][:-1] + '":')
            offset += len(key[0])
            continue
        tokens.append(char)
        offset += 1
        if depth == 0:
            def unique(pairs):
                obj = dict(pairs)
                require(len(obj) == len(pairs))
                return obj
            return json.loads("".join(tokens), object_pairs_hook=unique)
    raise ValueError("incomplete comparison table")


def mazda_models(raw):
    code = raw.decode("utf8")
    found = re.findall(r'"(MAZDA (?:[A-Z]{2}-\d{1,3}|3 昂克赛拉))":([A-Za-z_$][\w$]{0,30})(?=[,}])', code)
    require(0 < len(found) <= 18 and len(dict(found)) == len(found) == len({v for _, v in found}))
    return dict(found)


def trim_specs(trim, entries):
    trim["values"] = catalogue_fields(entries)
    require(all(trim["values"].get(k) for k in ("长(mm)", "宽(mm)", "轴距(mm)")))
    for field, cell in entries:
        option = re.fullmatch(r"\d{2}英寸[^+]{1,20}轮毂\+" + TYRE + r"[^,、/]{0,20}轮胎", field)
        if option and plain(cell) in {"●", "○"}:
            for axle in ("前轮胎规格", "后轮胎规格"):
                by_size = trim.setdefault("tyres", {}).setdefault(axle, {})
                size = option[1] + option[2]
                if cell == "●" or size not in by_size:
                    by_size[size] = plain(cell)
        if field not in {"轮胎规格", "轮圈及轮胎"}:
            continue
        size = re.fullmatch(TYRE, plain(cell).upper())
        if size:
            both = {name: {size[1] + size[2]: "●"} for name in ("前轮胎规格", "后轮胎规格")}
            require(trim.get("tyres", both) == both)
            trim["tyres"] = both
    return trim


def mazda_table(title, variable, raw):
    code = raw.decode("utf8")
    matches = list(re.finditer(r"(?<![\w$])" + re.escape(variable) + r"=(?=\{(?:纯电|增程|燃油):\{carVersions:)", code))
    require(len(matches) == 1)
    sheets = mazda_literal(code, matches[0].end())
    trims = []
    for fuel, sheet in sheets.items():
        columns = sheet["carVersions"]
        require(fuel in ("燃油", "纯电", "增程") and 0 < len(columns) <= 36)
        items = [item for section in sheet["sections"] for item in section["items"]]
        for item in items:
            require(isinstance(item["values"], list) and len(item["values"]) == len(columns))
        for idx, version in enumerate(columns):
            name = compact(version["name"])
            amount = compact(version["price"]).removeprefix("¥").removesuffix("起")
            if "/" in amount or "MT/AT" in name:
                continue  # a combined MT/AT price is not one trim
            require(name and len(name) <= 96 and (fuel == "燃油" or name.startswith(fuel)))
            entries = [(plain(item["label"]), item["values"][idx]) for item in items]
            trims.append(trim_specs(dict(name=name, price=price(amount), fuel=fuel), entries))
    series = title.replace("MAZDA ", "马自达")
    if title == "MAZDA CX-50":
        series += "行也"
    url = MAZDA_COMPARE + quote_plus(title)
    return catalogue_table(series, title, url, hashlib.sha256(raw).hexdigest(), trims)


def changan_table(slug, raw):
    series, marker, suffix = CHANGAN_MODELS[slug]
    doc = BeautifulSoup(raw.decode("utf8"), "html.parser")
    require(doc.title and compact(doc.title.get_text()).split("-")[0].upper() == marker)
    headers = doc.select("table.pzb_title")
    require(len(headers) == 1)
    lines = headers[0].select("tr")
    require(len(lines) in (2, 3))

    def expand(line):
        cells = line.select("td,th")
        require(cells)
        values = []
        for cell in cells:
            n = int(cell.get("colspan", 1))
            require(1 <= n <= 36)
            values.extend([compact(cell.get_text())] * n)
        return values

    prices = expand(lines[-1])
    names = expand(lines[0])
    require(prices[:2] == ["官方指导价"] * 2 and names[0] in ("车型", "车型名称"))
    names = names[2:]
    require(0 < len(names) == len(prices) - 2 <= 36)
    if len(lines) == 3:
        variants = expand(lines[1])
        require(len(names) == len(variants))
        names = [power + trim for power, trim in zip(names, variants)]
    entries = [[] for _ in names]
    for tr in doc.select("table.pzb-top:not(.pzb_title) tr"):
        cells = expand(tr)
        if len(cells) != len(names) + 2 or cells[0] != cells[1]:
            continue  # grouped rows are not unambiguously aligned
        for idx, item in enumerate(cells[2:]):
            entries[idx].append((cells[0], item))
    trims = [trim_specs(dict(name=name, price=price(prices[i+2])), entries[i]) for i, name in enumerate(names)]
    return catalogue_table(series, marker, CHANGAN + slug + "/" + suffix, hashlib.sha256(raw).hexdigest(), trims)



def _tiptap_text(node):
    if isinstance(node, dict):
        kind = node.get("type")
        if kind == "text":
            return node.get("text", "")
        if kind == "vehicleOption":
            opt = (node.get("attrs") or {}).get("option")
            return {"selected": "●", "unselect": "○", "none": "-"}.get(opt, "")
        return "".join(_tiptap_text(child) for child in node.get("content") or ())
    return ""


def im_table(slug, raw):
    require(slug in IM_MODELS)
    envelope = json.loads(raw)
    blocks = (envelope.get("data") or {}).get("blocks") or {}
    if "key" in blocks or re.search(r"m\d+$", slug):
        require(blocks.get("key") == f"OfficialWebsiteVehicleKv_{slug}ConfigTable")
    value = blocks.get("value")
    require(isinstance(value, str) and value)
    doc = json.loads(value)
    tables = [n for n in doc.get("content") or () if isinstance(n, dict) and n.get("type") == "table"]
    require(tables)
    rows = []
    headers = []
    group_rows = set()
    for tr in tables[0].get("content") or ():
        if not isinstance(tr, dict) or tr.get("type") != "tableRow":
            continue
        expanded = []
        cells = tr.get("content") or ()
        texts = []
        for cell in cells:
            span = int((cell.get("attrs") or {}).get("colspan") or 1)
            require(1 <= span <= 24)
            if not expanded and span > 1:
                group_rows.add(len(rows))
            texts.append(_tiptap_text(cell))
            expanded.extend([compact(texts[-1])] * span)
        if expanded:
            rows.append(expanded)
            headers.append(texts)
    price_idx = next(
        (i for i, r in enumerate(rows)
         if len(r) >= 2
         and re.match(r"^(?:全国统一零售价|官方指导价|厂商指导价|建议零售价)", r[0])
         and not any(bad in r[0] for bad in ("限时", "权益", "补贴", "优惠", "置换", "焕新"))),
        None,
    )
    require(price_idx is not None and price_idx >= 1)
    header_idx = price_idx - 1
    # The series may be in a banner, the header, or each trim name. Keep
    # whitespace here to distinguish a model code from a following generation.
    series = IM_MODELS[slug]
    code = series.removeprefix("智己")
    tokens = re.compile(r"(?<![a-z0-9])LS?\d+", re.I)
    header_codes = [{m.upper() for m in tokens.findall(text)}
                    for row in headers[:price_idx] for text in row]
    require(set().union(*header_codes) == {code})
    if not any(tokens.search(row[0]) for row in headers[:price_idx]):
        require(all(tokens.search(text) for text in headers[header_idx][1:]))
    names = [n for n in rows[header_idx][1:] if n]
    width = len(names)
    require(0 < width <= 24 and len(set(names)) == width)
    require(len(rows[header_idx]) == width + 1 and len(rows[price_idx]) == width + 1)
    prices = [re.sub(r"[¥,起]", "", v) for v in rows[price_idx][1:]]
    entries = [[] for _ in range(width)]
    extra = [{} for _ in range(width)]
    # On range extenders CLTC combined distance includes fuel. Only the
    # explicitly electric row is a usable trim identity anchor there.
    bev = slug in {"l6", "l6m1", "l6m2", "ls6", "ls6m1", "ls7", "l7"} and not any(
        re.search(r"增程|混动|油箱|发动机|纯电续航", cell) for row in rows for cell in row)
    group = ""
    for index, r in enumerate(rows[price_idx + 1:], price_idx + 1):
        label = re.sub(r"\*\d+$", "", r[0])
        if index in group_rows:
            group = label
            continue
        if len(r) != width + 1:
            continue
        if any(bad in r[0] for bad in ("限时", "权益", "补贴", "优惠", "置换", "焕新")):
            continue
        for i, cell in enumerate(r[1:]):
            entries[i].append((label, cell))
            if cell == "●" and group == "音响及座椅系统":
                units = re.fullmatch(r"([1-9]\d?)声学单元音响系统", label)
                if units:
                    extra[i].setdefault("声学单元数量", set()).add(units[1])
            if cell == "●" and group in {"超炫智能驾舱", "下一代智能驾舱", "旗舰阔幕智能座舱", "智能系统"}:
                chip = re.fullmatch(r"高通骁龙®?((?:SA)?\d{4}[A-Z]?)(?:旗舰)?(?:芯片)?", label)
                if chip:
                    entries[i].append(("座舱芯片", "高通骁龙" + chip[1]))
                panel = re.fullmatch(r"主驾(\d{1,2}(?:\.\d+)?)英寸(?:全画幅数字|MiniLED臻彩)?驾舱屏"
                                     r"(?:\(\d{3,5}[*×]\d{3,5}\))?", label)
                if panel and 5 <= float(panel[1]) <= 60:
                    extra[i].setdefault("主驾驾舱屏尺寸(in)", set()).add(panel[1])
            if group in {"整车性能", "动力系统"} and (label == "CLTC综合工况纯电续航里程(km)"
                                                  or (bev and label == "CLTC综合工况续航里程(km)")):
                distance = re.fullmatch(r"([1-9]\d{1,3})(?:\*\d+)?", cell)
                if distance and int(distance[1]) <= 2000:
                    extra[i].setdefault("CLTC纯电续航(km)", set()).add(distance[1])
    trims = []
    for i in range(width):
        fields = catalogue_fields(entries[i])
        if len(fields) < 2:
            continue
        fields.update({key: next(iter(values)) for key, values in extra[i].items() if len(values) == 1})
        drive = next((plain(v) for k, v in entries[i] if plain(k) == "驱动形式" and plain(v)), "")
        item = dict(name=names[i], price=price(prices[i]), values=fields, year="")
        if drive:
            item["drive"] = drive[:16]
        trims.append(item)
    return catalogue_table(series, series, IM_URL.format(slug), hashlib.sha256(raw).hexdigest(), trims)


def galaxy_menu(raw):
    text = raw.decode("utf8", "ignore")
    found = re.findall(r'https://www\.galaxy-geely\.com/([A-Za-z0-9_-]{2,20})(?=["\'#/?]|$)', text)
    slugs = []
    for slug in found:
        if slug in GALAXY_NON_MODELS or slug in slugs:
            continue
        slugs.append(slug)
        if len(slugs) >= 24:
            break
    require(slugs)
    return slugs


def galaxy_table(slug, raw):
    require(re.fullmatch(r"[A-Za-z0-9_-]{2,20}", slug) and slug not in GALAXY_NON_MODELS)
    html = raw.decode("utf8")
    doc = BeautifulSoup(html, "html.parser")
    require(doc.title)
    title = compact(doc.title.get_text())
    clean_title = re.sub(r"-吉利银河官网$", "", title)
    clean_title = re.sub(r"^全新", "", clean_title)
    year_match = re.search(r"(20\d\d)款", clean_title)
    year = year_match[1] if year_match else ""
    series = re.sub(r"20\d\d款", "", clean_title).strip()
    if series.startswith("吉利银河"):
        series = series[2:]
    series = re.sub(r"\s*(?:EM|EV|EF|PHEV|远航家)$", "", series, flags=re.I).strip()
    require(2 <= len(series) <= 30)
    idx = html.find("configJson")
    require(idx != -1)
    m = re.search(r"(?:window\.)?configJson\s*=\s*(\{.*)", html[idx:], re.S)
    require(m is not None)
    cfg, _ = json.JSONDecoder().raw_decode(m.group(1))
    fixed = cfg.get("fixedHeader")
    require(isinstance(fixed, list) and fixed)
    name_labels = {"版型名称", "车型版本", "车型", "配置名称", "版型配置", "版型"}
    name_row = next((r for r in fixed if r.get("key") == "model" or r.get("name") in name_labels), None)
    if name_row is None or not name_row.get("data"):
        raise ValueError("missing model header")
    names = [compact(v) for v in name_row["data"]]
    width = len(names)
    if len(set(names)) < width:
        companion = next(
            (r for r in fixed
             if r is not name_row and r.get("name") in name_labels
             and isinstance(r.get("data"), list) and len(r["data"]) == width),
            None,
        )
        if companion is not None:
            combined = [compact(a) + compact(b) for a, b in zip(names, companion["data"])]
            if len(set(combined)) == width:
                names = combined
    msrp_re = re.compile(r"^(?:上市指导价|官方指导价|厂商指导价|建议零售价)(?:\(元\)|\(万元\))?$")
    # Never accept promotional 限时先享指导价 / 限时指导价 as official MSRP.
    price_row = next(
        (r for r in fixed if msrp_re.fullmatch(compact(r.get("name", "")))),
        None,
    )
    if price_row is not None:
        price_in_wan = "万元" in compact(price_row.get("name", ""))
        prices = [compact(v) for v in price_row["data"]]
    else:
        cards = [
            el for el in doc.select(".config-list .list-item, .list-item.swiper-slide")
            if el.select_one(".guidance") and el.select_one(".prize")
        ]
        if len(cards) != width:
            cards = []
            seen_cards = set()
            for g in doc.select(".guidance"):
                parent = g.parent
                if parent and parent.select_one(".prize") and id(parent) not in seen_cards:
                    seen_cards.add(id(parent))
                    cards.append(parent)
        require(len(cards) == width)
        prices = []
        price_in_wan = False
        card_titles = []
        for idx_c, card in enumerate(cards):
            g_raw = compact(card.select_one(".guidance").get_text())
            p_raw = compact(card.select_one(".prize").get_text())
            g_text = g_raw.removesuffix(p_raw) if p_raw and g_raw.endswith(p_raw) else g_raw
            require(msrp_re.fullmatch(g_text) is not None)
            p_val = p_raw
            if "万元" in g_text and p_val and "万" not in p_val and not p_val.endswith("元"):
                p_val += "万"
            prices.append(p_val)
            first_text = next(
                (compact(s) for s in card.stripped_strings
                 if compact(s) and compact(s) not in {g_text, g_raw, p_raw}),
                "",
            )
            require(bool(first_text))
            card_titles.append(first_text)
            norm_cfg = re.sub(r"版$", "", names[idx_c]).casefold()
            norm_card = re.sub(r"版$", "", first_text).casefold()
            require(len(norm_card) >= 2 and (norm_cfg == norm_card or norm_cfg.endswith(norm_card)))
        require(len(set(card_titles)) == width)
    require(0 < width == len(prices) <= 36 and len(set(names)) == width)
    entries = [[] for _ in range(width)]
    for section in cfg.get("configuration") or ():
        for row in section.get("data") or ():
            label = plain(row.get("name", ""))
            vals = row.get("data")
            if not label or not isinstance(vals, list) or len(vals) != width:
                continue
            first = str(vals[0] if vals[0] is not None else "").strip()
            if not first:
                continue
            current = first
            for i in range(width):
                cell = str(vals[i] if vals[i] is not None else "").strip()
                if cell:
                    current = cell
                entries[i].append((label, current))
    trims = []
    for i in range(width):
        fields = catalogue_fields(entries[i])
        if len(fields) < 2:
            continue
        p_text = re.sub(r"[¥￥,起]", "", prices[i])
        if price_in_wan and p_text and "万" not in p_text and not p_text.endswith("元"):
            p_text += "万"
        trims.append(dict(name=names[i], price=price(p_text), values=fields, year=year))
    return catalogue_table(series, title, GALAXY + slug, hashlib.sha256(raw).hexdigest(), trims)


def byd_menu(raw):
    payload = json.loads(raw)
    require(payload.get("code") == 0 and isinstance(payload.get("data"), list))
    seen = set()
    entries = []
    for item in payload["data"]:
        if not isinstance(item, dict):
            continue
        gid = str(item.get("id") or "").strip()
        name = str(item.get("name") or "").strip()
        net = str(item.get("salesNetworkId") or "").strip()
        if not re.fullmatch(r"[1-9]\d{0,9}", gid) or not name or gid in seen:
            continue
        if not re.search(r"[一-鿿]", name):
            continue
        seen.add(gid)
        entries.append((gid, name, net))
    priority_prefixes = ("2027款海豹", "2026款海豹", "第二代海豹", "海豹07", "海豹06", "海豹", "汉", "唐", "秦", "宋", "海狮", "海豚", "海鸥", "夏", "元")
    def rank(entry):
        nm = entry[1]
        for idx, pref in enumerate(priority_prefixes):
            if nm.startswith(pref) or pref in nm:
                return (idx, int(entry[0]) * -1)
        return (len(priority_prefixes), int(entry[0]) * -1)
    entries.sort(key=rank)
    require(entries)
    return entries[:50]


def _is_zeekr_host(host):
    host = str(host or "").lower()
    return host == "zeekrlife.com" or host.endswith(".zeekrlife.com")


def _byd_params_matches(url, goods_id):
    from urllib.parse import parse_qs, urlparse
    ru = urlparse(str(url or ""))
    return (
        ru.scheme == "https"
        and ru.netloc.lower() == "site-api.byd.com"
        and ru.path.rstrip("/").endswith("/goods/goodsParams")
        and parse_qs(ru.query).get("goodsId") == [str(goods_id)]
    )


def byd_render(goods_id, browser):
    """Capture BYD parameter-comparison page's own public goodsParams response."""
    from urllib.parse import urlparse
    page = browser.new_page(service_workers="block")
    captured = []
    denied = []

    def allowed(route):
        req = route.request
        u = urlparse(req.url)
        host = u.netloc.lower()
        ok_host = host in ("www.byd.com", "site-api.byd.com", "cms-api.byd.com", "cache.bydoceanauto.com")
        if ok_host and u.scheme == "https" and req.resource_type not in ("media", "image", "font"):
            route.continue_()
        else:
            route.abort()

    def on_response(resp):
        if resp.status in HOLD | {429} and resp.request.resource_type in ("xhr", "fetch", "document"):
            denied.append(resp.status)
        if resp.status == 200 and _byd_params_matches(resp.url, goods_id):
            try:
                captured.append(resp.body())
            except Exception:
                pass

    try:
        page.route("**/*", allowed)
        page.on("response", on_response)
        url = BYD_COMPARE.format(goods_id)
        resp = page.goto(url, timeout=22000, wait_until="domcontentloaded")
        if resp.status != 200:
            raise ValueError("http_" + str(resp.status))
        require(page.url == url)
        page.wait_for_selector(".cmp__parameter-comparison-item-body-item", timeout=14000)
        page.wait_for_timeout(400)
        require(page.url == url)
        if captured:
            return captured[0]
        raise ValueError("no_goods_params")
    finally:
        page.close()
        if denied:
            raise ValueError("http_" + str(denied[0]))


def byd_table(goods_id, name, raw):
    require(re.fullmatch(r"[1-9]\d{0,9}", str(goods_id)))
    payload = json.loads(raw)
    data = payload.get("data") or {}
    configs = data.get("configs")
    require(payload.get("code") in (0, 200) and isinstance(configs, list) and configs)
    rows = []
    for block in configs:
        for item in block.get("value") or ():
            label = plain(item.get("name", ""))
            vals = item.get("value")
            if label and isinstance(vals, list) and vals:
                rows.append((label, vals))
    model_labels = {"车型", "车型名称", "车型信息", "销售宣传名称"}
    model_row = next((vals for label, vals in rows if label in model_labels), None)
    explicit_price_labels = {
        "建议零售价(元)", "官方指导价(元)", "厂商指导价(元)", "指导价(元)",
        "建议零售价", "官方指导价", "厂商指导价", "指导价",
        "上市指导价(元)",
    }
    fallback_price_labels = {"价格(元)", "价格", "车型价格"}
    promo_words = ("限时", "补贴", "权益", "优惠", "置换", "焕新")
    price_pair = next(
        ((label, vals) for label, vals in rows
         if label in explicit_price_labels and not any(w in label for w in promo_words)),
        None,
    )
    if price_pair is None:
        price_pair = next(
            ((label, vals) for label, vals in rows
             if label in fallback_price_labels and not any(w in label for w in promo_words)),
            None,
        )
    require(model_row is not None and price_pair is not None)
    matched_price_label, price_row = price_pair
    names = [compact(v) for v in model_row]
    prices = [re.sub(r"[¥,起]", "", compact(v)) for v in price_row]
    width = len(names)
    require(0 < width == len(prices) <= 36 and len(set(names)) == width)
    entries = [[] for _ in range(width)]
    skip_labels = model_labels | {matched_price_label} | explicit_price_labels | fallback_price_labels
    for label, vals in rows:
        if label in skip_labels:
            continue
        if len(vals) != width:
            continue
        for i in range(width):
            entries[i].append((label, vals[i]))
    year_match = re.search(r"(20\d\d)款", name)
    year = year_match[1] if year_match else ""
    series = re.sub(r"(?:20\d\d款|第[一二三四五六七八九十]+代|全新)", "", name).strip()
    series = re.sub(r"智驾版$", "", series).strip()
    raw_series = series
    if len(series) == 1 and re.fullmatch(r"[\u4e00-\u9fff]", series):
        series = "比亚迪" + series
    require(2 <= len(series) <= 30)
    payload_title = data.get("title")
    if isinstance(payload_title, str) and payload_title.strip():
        require(compact(raw_series).casefold() in compact(payload_title).casefold())
    trims = []
    for i in range(width):
        fields = catalogue_fields(entries[i])
        if len(fields) < 2:
            continue
        trim = dict(name=names[i], price=price(prices[i]), values=fields, year=year)
        driving_ranges = {compact(v) for k, v in entries[i]
                          if re.fullmatch(r"CLTC(?:综合工况|工况)?纯电(?:续航|续驶)里程\(km\)", compact(k), re.I)
                          and re.fullmatch(r"\d{2,4}", compact(v))}
        if len(driving_ranges) == 1:
            trim["electricKm"] = driving_ranges.pop()
        measured = [v for k, v in entries[i] if k == "最小转弯半径实测(m)"]
        if len(measured) == 1 and "最小转弯半径(m)" not in fields:
            reading = extract("最小转弯半径(m)", measured[0])
            if reading:
                trim["measuredRadius"] = reading["最小转弯半径(m)"]
        trims.append(trim)
    return catalogue_table(series, name, BYD_COMPARE.format(goods_id), hashlib.sha256(raw).hexdigest(), trims)


def zeekr_discover_and_render(browser, deadline, ages=None):
    """Read Zeekr's public /config catalogue and rendered parameter tables."""
    from urllib.parse import parse_qs, urlparse
    page = browser.new_page(service_workers="block")
    models = []
    denied = []

    def allowed(route):
        req = route.request
        u = urlparse(req.url)
        if _is_zeekr_host(u.netloc) and u.scheme == "https" and req.resource_type not in ("media", "image", "font"):
            route.continue_()
        else:
            route.abort()

    def on_response(resp):
        if resp.status in HOLD | {429} and resp.request.resource_type in ("xhr", "fetch", "document"):
            denied.append(resp.status)
        ru = urlparse(resp.url)
        if (
            resp.status == 200
            and ru.scheme == "https"
            and _is_zeekr_host(ru.netloc)
            and ru.path.endswith("/queryOnlineModelYear/list")
        ):
            try:
                body = resp.json()
                if isinstance(body.get("data"), list):
                    models.extend(body["data"])
            except Exception:
                pass

    results = []
    try:
        page.route("**/*", allowed)
        page.on("response", on_response)
        rem_nav = int((deadline - time.monotonic()) * 1000)
        if rem_nav <= 0:
            raise ValueError("no_zeekr_models")
        resp = page.goto(ZEEKR_CONFIG, timeout=max(1000, min(22000, rem_nav)), wait_until="domcontentloaded")
        if resp.status != 200:
            raise ValueError("http_" + str(resp.status))
        wait_until_ts = min(time.monotonic() + 3.5, deadline)
        while not models and not denied and time.monotonic() < wait_until_ts:
            page.wait_for_timeout(250)
        if denied:
            raise ValueError("http_" + str(denied[0]))
        # Rotate oldest-checked Zeekr models first so tail models never starve
        # past the 7-day cache window; break ties with zrank.
        def zrank(it):
            alias = str(it.get("modelYearAliasName") or "")
            for idx, kw in enumerate(("007", "001", "7X", "8X", "9X", "009", "X", "MIX")):
                if kw in alias:
                    return (idx, str(it.get("modelInfoId") or ""))
            return (99, str(it.get("modelInfoId") or ""))
        unique = {}
        for it in models:
            code = str(it.get("modelYearCode") or "").strip()
            mid = str(it.get("modelInfoId") or "").strip()
            if re.fullmatch(r"[A-Za-z0-9_-]{2,32}", code) and re.fullmatch(r"[1-9]\d{0,6}", mid):
                unique.setdefault(code, it)
        age_map = ages if isinstance(ages, dict) else {}
        ordered = sorted(
            unique.values(),
            key=lambda it: (age_map.get("zeekr:" + str(it.get("modelYearCode") or "").strip(), 0), zrank(it)),
        )[:10]
        for it in ordered:
            if time.monotonic() >= deadline or denied:
                break
            code = str(it["modelYearCode"]).strip()
            mid = str(it["modelInfoId"]).strip()
            url = ZEEKR_MODEL.format(code, mid)
            try:
                rem_ms = max(1000, int((deadline - time.monotonic()) * 1000))
                page.goto(url, timeout=min(18000, rem_ms), wait_until="domcontentloaded")
                cur = urlparse(page.url)
                qs = parse_qs(cur.query)
                if not (
                    cur.scheme == "https"
                    and cur.netloc.lower() == "www.zeekrlife.com"
                    and cur.path.rstrip("/") == "/config"
                    and qs.get("modelYearCode") == [code]
                    and qs.get("modelInfoId") == [mid]
                ):
                    continue
                sel_ms = max(1000, min(12000, int((deadline - time.monotonic()) * 1000)))
                page.wait_for_selector(".parameterList-item", timeout=sel_ms)
                page.wait_for_timeout(300)
                extracted = page.evaluate("""() => {
                  const trims = [...document.querySelectorAll('.model .model-item')].map(el => ({
                    title: el.querySelector('.title')?.innerText?.trim() || '',
                    price: el.querySelector('.price')?.innerText?.trim() || ''
                  }));
                  const rows = [...document.querySelectorAll('.parameterList-item')].map(el => {
                    const nameEl = el.querySelector('.name');
                    const name = nameEl ? nameEl.innerText.trim() : '';
                    const rawChildren = [...el.children].slice(1);
                    let vals = rawChildren.map(c => c.innerText.trim());
                    if (rawChildren.length === 1 && rawChildren[0].children.length > 0) {
                      vals = [...rawChildren[0].children].map(c => c.innerText.trim());
                    }
                    return { name, vals };
                  });
                  return { trims, rows };
                }""")
                results.append((code, mid, str(it.get("modelYearAliasName") or ""), str(it.get("modelYearName") or ""), json.dumps(extracted, ensure_ascii=False).encode()))
            except Exception:
                continue
    finally:
        page.close()
    if denied:
        raise ValueError("http_" + str(denied[0]))
    if not results:
        raise ValueError("no_zeekr_models")
    return results


def zeekr_table(code, mid, alias, year_name, raw):
    require(re.fullmatch(r"[A-Za-z0-9_-]{2,32}", str(code)) and re.fullmatch(r"[1-9]\d{0,6}", str(mid)))
    data = json.loads(raw)
    trims_meta = data.get("trims") or []
    rows = data.get("rows") or []
    names = [compact(t["title"]) for t in trims_meta if t.get("title")]
    prices = [re.sub(r"[¥,起]", "", compact(t["price"])) for t in trims_meta if t.get("title")]
    width = len(names)
    require(0 < width == len(prices) <= 24 and len(set(names)) == width)
    entries = [[] for _ in range(width)]
    for row in rows:
        label = plain(row.get("name", ""))
        vals = row.get("vals") or []
        if not label or not vals:
            continue
        if len(vals) == 1 and str(vals[0]).strip():
            vals = vals * width
        if len(vals) != width:
            continue
        for i in range(width):
            entries[i].append((label, vals[i]))
    year_match = re.search(r"(20\d\d)", str(year_name or "") + str(alias or ""))
    year = year_match[1] if year_match else ""
    series = re.sub(r"(?:20\d\d(?:焕新)?款|焕新)", "", compact(alias)).strip()
    require(series.startswith("极氪") and len(series) <= 30)
    trims = []
    for i in range(width):
        fields = catalogue_fields(entries[i])
        if len(fields) < 2:
            continue
        trims.append(dict(name=names[i], price=price(prices[i]), values=fields, year=year))
    return catalogue_table(series, compact(alias), ZEEKR_MODEL.format(code, mid), hashlib.sha256(raw).hexdigest(), trims)


def _expand_hq_row(cells):
    expanded = []
    for cell in cells:
        if not isinstance(cell, dict):
            return None
        style = cell.get("s")
        span = 1
        if isinstance(style, dict) and "gridColumn" in style:
            gc = str(style["gridColumn"]).strip()
            m = re.fullmatch(r"span\s+([1-9]\d?)", gc, re.I)
            if not m:
                return None
            span = int(m[1])
            require(1 <= span <= 24)
        text = "" if cell.get("t") is None else str(cell.get("t"))
        expanded.extend([text] * span)
    return expanded


def hongqi_menu(raw):
    payload = json.loads(raw)
    items = payload.get("data")
    require(isinstance(items, list) and items)
    result = []
    seen = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        code = str(item.get("seriesCode") or "").strip()
        if code in HONGQI_SLUGS and code not in seen:
            seen.add(code)
            result.append(code)
    require(result)
    return result[:24]


def hongqi_table(code, raw):
    require(code in HONGQI_SLUGS)
    _slug, series = HONGQI_SLUGS[code]
    payload = json.loads(raw)
    items = payload.get("data")
    require(isinstance(items, list) and items)
    cfg_item = next((x for x in items if isinstance(x, dict) and str(x.get("type")) == "5" and x.get("parameter")), None)
    require(cfg_item is not None)
    param = json.loads(cfg_item["parameter"])
    series_info = param.get("seriesInfo") or []
    require(len(series_info) >= 2)
    header = _expand_hq_row(series_info[0])
    require(header and len(header) >= 2)
    promo_words = ("限时", "权益", "补贴", "优惠", "置换", "焕新", "一口价")
    price_row = None
    for cand in series_info[1:]:
        exp = _expand_hq_row(cand)
        if not exp or len(exp) != len(header):
            continue
        lbl = compact(exp[0])
        if (re.match(r"^(?:指导价格|官方指导价|厂商指导价|市场指导价|建议零售价|全国统一零售价|全国零售价|指导价)", lbl)
                and not any(w in lbl for w in promo_words)):
            price_row = exp
            break
    require(price_row is not None)
    width = len(header) - 1
    require(0 < width <= 24)
    header_year_m = re.search(r"(20\d\d)款", str(header[0]))
    header_year = header_year_m[1] if header_year_m else ""
    entries = [[] for _ in range(width)]
    for sec in param.get("configInfo") or ():
        sec_title = compact(sec.get("t") or "")
        if any(skip in sec_title for skip in ("选装", "外饰颜色", "内饰颜色")):
            continue
        for row in sec.get("l") or ():
            exp = _expand_hq_row(row)
            if not exp or len(exp) != width + 1:
                continue
            label = plain(exp[0])
            if not label or any(w in label for w in promo_words):
                continue
            for i in range(width):
                entries[i].append((label, exp[i + 1]))
    trims = []
    for i in range(width):
        raw_name = compact(header[i + 1])
        raw_price = re.sub(r"[¥￥,起]", "", compact(price_row[i + 1]))
        if not raw_name or not raw_price or not re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)?", raw_price):
            continue
        if "万" not in raw_price and "元" not in raw_price and float(raw_price) < 500:
            raw_price += "万"
        fields = catalogue_fields(entries[i])
        if len(fields) < 3:
            continue
        ym = re.search(r"(20\d\d)款", raw_name)
        year = ym[1] if ym else header_year
        drive = next((plain(v) for k, v in entries[i] if plain(k) in {"驱动形式", "驱动方式"} and plain(v)), "")
        item = dict(name=raw_name, price=price(raw_price), values=fields, year=year)
        if drive:
            item["drive"] = drive[:16]
        trims.append(item)
    url = HONGQI_PAGE.format(quote(code, safe=""))
    return catalogue_table(series, series, url, hashlib.sha256(raw).hexdigest(), trims)


def jetour_menu(raw):
    text = raw.decode("utf8", "ignore")
    found = re.findall(r"/vehicles/([A-Za-z0-9_-]{2,35})/", text)
    priority = (
        "X70PLUS2024", "X90PRO", "x90plusbeyond", "travelerplus", "xintraveler7",
        "xintraveler7CDM", "freedom7plus", "xinshanhail7plus", "shanhait2",
        "shanhait24wd", "shanhail6", "shanhail7", "shanhail9", "dashengQC",
        "x70honour", "x70beyond", "xinx90", "new_x70s", "2026traveler",
        "X70L", "X70PLUSGUANJUN26", "traveler", "dasheng", "shanhaiT1siqu",
    )
    ordered = []
    seen = set()
    for sl in list(priority) + found:
        low = sl.lower()
        if low in seen or not re.fullmatch(r"[A-Za-z0-9_-]{2,35}", sl):
            continue
        if sl in found or low in {f.lower() for f in found}:
            seen.add(low)
            ordered.append(sl)
    require(ordered)
    return ordered[:24]


def _normalize_jetour_series(raw_name):
    text = compact(raw_name)
    text = re.sub(r"^(?:全新一代|全新|第[一二三四五六七八九十]代|20\d\d款|新)", "", text)
    text = re.sub(r"(\d+)(PLUS|PRO)\b", r"\1 \2", text, flags=re.I)
    text = re.sub(r"([A-Za-z0-9])(PLUS|PRO)$", r"\1 \2", text, flags=re.I)
    text = re.sub(r"C-?DM$", "C-DM", text, flags=re.I)
    if not text.startswith("捷途"):
        text = "捷途" + text
    return text.strip()


def jetour_table(slug, raw):
    require(re.fullmatch(r"[A-Za-z0-9_-]{2,35}", slug))
    payload = json.loads(raw)
    items = payload.get("data")
    require(payload.get("success") is True and isinstance(items, list) and 0 < len(items) <= 40)
    raw_series = str(items[0].get("seriesName") or "").strip()
    require(raw_series)
    series = _normalize_jetour_series(raw_series)
    require(2 <= len(series) <= 40)
    series_ym = re.search(r"(20\d\d)款?", raw_series)
    series_year = series_ym[1] if series_ym and 2020 <= int(series_ym[1]) <= 2030 else ""
    trims = []
    seen_trims = set()
    for row in items:
        if not isinstance(row, dict):
            continue
        mname = compact(row.get("modelName") or "")
        raw_price = re.sub(r"[¥￥,起]", "", compact(row.get("carPrice") or ""))
        if not mname or not raw_price or not re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)?", raw_price):
            continue
        entries = []
        for sec in row.get("config") or ():
            sec_name = compact(sec.get("name") or "")
            if "选装" in sec_name:
                continue
            for ch in sec.get("children") or ():
                if isinstance(ch, dict) and ch.get("name") and ch.get("value") is not None:
                    entries.append((str(ch["name"]), str(ch["value"])))
        fields = catalogue_fields(entries)
        if len(fields) < 3:
            continue
        for sec in row.get("config") or ():
            if "选装" in str(sec.get("name")):
                for ch in sec.get("children") or ():
                    if isinstance(ch, dict) and ch.get("name"):
                        fields.add(str(sec["name"]) + " · " + str(ch["name"]), ch.get("value"))
        ym = re.search(r"(20\d\d)款", mname)
        year = ym[1] if ym else series_year
        p_val = price(raw_price)
        dedup_key = (mname, p_val, year)
        if dedup_key in seen_trims:
            continue
        seen_trims.add(dedup_key)
        power = compact(row.get("powerAssembly") or "")[:45]
        trims.append(dict(name=mname, price=p_val, values=fields, year=year, power=power))
    return catalogue_table(series, compact(raw_series), JETOUR_PAGE.format(slug), hashlib.sha256(raw).hexdigest(), trims)


def _strip_js_line_comments(text):
    out = []
    i, n = 0, len(text)
    in_str = ""
    while i < n:
        ch = text[i]
        if in_str:
            out.append(ch)
            if ch == "\\" and i + 1 < n:
                out.append(text[i + 1])
                i += 2
                continue
            if ch == in_str:
                in_str = ""
            i += 1
            continue
        if ch in ("'", '"'):
            in_str = ch
            out.append(ch)
            i += 1
            continue
        if ch == "/" and i + 1 < n and text[i + 1] == "/":
            nl = text.find("\n", i + 2)
            if nl == -1:
                break
            out.append("\n")
            i = nl + 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def _parse_js_object_array(text):
    """Parse a static JS array of flat string/number objects without eval."""
    cleaned = _strip_js_line_comments(text).strip()
    require(cleaned.startswith("[") and cleaned.endswith("]"))
    tokens = []
    i, n = 0, len(cleaned)
    depth = 0
    while i < n:
        ch = cleaned[i]
        if ch in " \t\r\n":
            i += 1
            continue
        if ch in "{[":
            depth += 1
            require(depth <= 8)
            tokens.append(ch)
            i += 1
            continue
        if ch in "}]":
            depth -= 1
            require(depth >= 0)
            if tokens and tokens[-1] == ",":
                tokens.pop()
            tokens.append(ch)
            i += 1
            continue
        if ch in ":,":
            tokens.append(ch)
            i += 1
            continue
        if ch in ("'", '"'):
            quote_ch = ch
            i += 1
            buf = []
            while i < n and cleaned[i] != quote_ch:
                if cleaned[i] == "\\" and i + 1 < n:
                    nxt = cleaned[i + 1]
                    buf.append({"n": "\n", "r": "\r", "t": "\t", "\\": "\\", "'": "'", '"': '"'}.get(nxt, nxt))
                    i += 2
                else:
                    buf.append(cleaned[i])
                    i += 1
            require(i < n and cleaned[i] == quote_ch)
            i += 1
            tokens.append(json.dumps("".join(buf), ensure_ascii=False))
            continue
        m_num = re.match(r"-?\d+(?:\.\d+)?(?=[,\s}\]])", cleaned[i:])
        if m_num:
            tokens.append(m_num[0])
            i += len(m_num[0])
            continue
        m_kw = re.match(r"(?:true|false|null)(?=[,\s}\]])", cleaned[i:])
        if m_kw:
            tokens.append(m_kw[0])
            i += len(m_kw[0])
            continue
        m_key = re.match(r"([A-Za-z_$][A-Za-z0-9_$]*)(?=\s*:)", cleaned[i:])
        if m_key:
            tokens.append(json.dumps(m_key[1]))
            i += len(m_key[1])
            continue
        raise ValueError("unexpected token in static js array")
    require(depth == 0)
    data = json.loads("".join(tokens))
    require(isinstance(data, list) and data)
    return data


def exeed_menu(raw):
    html = raw.decode("utf8", "ignore")
    m = re.search(r'<script[^>]*type=["\']application/json["\'][^>]*>(.*?)</script>', html, re.S)
    require(m is not None)
    models = json.loads(m.group(1))
    require(isinstance(models, list) and 0 < len(models) <= 24)
    result = []
    seen = set()
    for item in models:
        if not isinstance(item, dict):
            continue
        name = compact(item.get("name") or "")
        link = str(item.get("link") or "").strip()
        lm = re.fullmatch(r"/?(xt|xjy)/([A-Za-z0-9_-]{2,30})/?", link)
        if not name.startswith("星途") or not lm:
            continue
        slug = lm[2].lower()
        if slug in seen:
            continue
        seen.add(slug)
        result.append((slug, "/" + lm[1] + "/" + lm[2], name))
    require(result)
    return result[:16]


def _extract_js_bracket_block(text, start_bracket):
    """Return substring from start_bracket '[' to its matching ']', skipping strings and // comments."""
    cleaned = _strip_js_line_comments(text[start_bracket:])
    depth = 0
    in_str = ""
    i, n = 0, len(cleaned)
    while i < n:
        ch = cleaned[i]
        if in_str:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == in_str:
                in_str = ""
            i += 1
            continue
        if ch in ("'", '"'):
            in_str = ch
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return cleaned[:i + 1]
        i += 1
    raise ValueError("unclosed js array")


def exeed_table(slug, rel_path, expected_name, raw):
    require(re.fullmatch(r"[a-z0-9_-]{2,30}", slug))
    require(re.fullmatch(r"/(?:xt|xjy)/[A-Za-z0-9_-]{2,30}", rel_path))
    require(expected_name.startswith("星途"))
    html = raw.decode("utf8")
    m_list = re.search(r"\bvar\s+carList\s*=\s*(?=\[)", html)
    require(m_list is not None)
    rows = _parse_js_object_array(_extract_js_bracket_block(html, m_list.end()))
    require(0 < len(rows) <= 30)
    label_map = {}
    for key_name, label in re.findall(r"\{\s*value:\s*['\"]([A-Za-z0-9_$-]+)['\"],\s*label:\s*['\"]([^'\"]+)['\"]", html):
        label_map.setdefault(key_name, label)
    require(len(label_map) >= 10)
    title_match = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    page_title = compact(title_match[1]) if title_match else ""
    expected_compact = compact(expected_name)
    expected_stem = re.sub(r"(?:C-?DM|PHEV|EV|ET)$", "", expected_compact, flags=re.I)
    allow_stem = bool(
        expected_stem != expected_compact
        and len(expected_stem) > len("星途")
        and expected_compact in page_title
    )
    trims = []
    seen_trims = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        rname_raw = compact(row.get("name") or "")
        ry_m = re.match(r"^(20\d\d)款", rname_raw)
        rname = re.sub(r"^20\d\d款", "", rname_raw)
        if rname and rname != expected_compact and not (allow_stem and rname == expected_stem):
            continue
        tname = compact(row.get("type") or "")
        raw_price = re.sub(r"[¥￥,起]", "", compact(row.get("price") or ""))
        if not tname or not raw_price or not re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)?", raw_price):
            continue
        if "万" not in raw_price and not raw_price.endswith("元") and float(raw_price) < 500:
            raw_price += "万"
        entries = []
        for k, v in row.items():
            if k in {"name", "type", "price"} or not isinstance(v, (str, int, float)):
                continue
            lbl = label_map.get(k)
            if lbl:
                entries.append((lbl, str(v)))
        fields = catalogue_fields(entries)
        if len(fields) < 3:
            continue
        ym = re.search(r"(20\d\d)款", tname)
        year = ym[1] if ym else (ry_m[1] if ry_m else "")
        p_val = price(raw_price)
        dkey = (tname, p_val, year)
        if dkey in seen_trims:
            continue
        seen_trims.add(dkey)
        trims.append(dict(name=tname, price=p_val, values=fields, year=year))
    url = EXEED + rel_path + "/config/"
    return catalogue_table(expected_name, expected_name, url, hashlib.sha256(raw).hexdigest(), trims)


def arcfox_page_trims(page_raw):
    html = page_raw.decode("utf8", "ignore")
    trims = []
    seen = set()
    for snippet in re.findall(r"\{[^{}]*\bcar_version_id\s*:\s*\d+[^{}]*\}", html):
        vid_m = re.search(r"\bcar_version_id\s*:\s*(\d+)", snippet)
        name_m = re.search(r"\bcarname\s*:\s*['\"]([^'\"]+)['\"]", snippet)
        # Strictly take official MSRP (carprices1 on new layout, carprices on classic layout);
        # never fall back to carprices3 (promotional 限时补贴价).
        price_m = (
            re.search(r"\bcarprices1\s*:\s*['\"]([^'\"]*)['\"]", snippet)
            or re.search(r"\bcarprices\s*:\s*['\"]([^'\"]*)['\"]", snippet)
        )
        if not (vid_m and name_m and price_m):
            continue
        vid = int(vid_m[1])
        if vid <= 0 or vid in seen:
            continue
        tname = compact(name_m[1])
        raw_p = re.sub(r"[¥￥,起]", "", compact(price_m[1]))
        if not tname or not re.fullmatch(r"\d+(?:\.\d+)?(?:万元?|元)", raw_p):
            continue
        seen.add(vid)
        trims.append((vid, tname, price(raw_p)))
    require(0 < len(trims) <= 24)
    return trims


def arcfox_table(slug, page_raw, api_raw):
    require(slug in ARCFOX_PAGES)
    page_name, series = ARCFOX_PAGES[slug]
    trim_meta = arcfox_page_trims(page_raw)
    payload = json.loads(api_raw)
    groups = payload.get("data")
    require(isinstance(groups, list) and groups)
    entries = {vid: [] for vid, _, _ in trim_meta}
    for grp in groups:
        if not isinstance(grp, dict):
            continue
        for sub in grp.get("specifications") or ():
            if not isinstance(sub, dict):
                continue
            for info in sub.get("information") or ():
                if not isinstance(info, dict):
                    continue
                label = str(info.get("label") or "").strip()
                if not label:
                    continue
                for param in info.get("parameters") or ():
                    if not isinstance(param, dict):
                        continue
                    vid = param.get("car_version_id")
                    if vid in entries:
                        entries[vid].append((label, str(param.get("car") or "")))
    trims = []
    for vid, tname, p_val in trim_meta:
        fields = catalogue_fields(entries[vid])
        if len(fields) < 3:
            continue
        ym = re.search(r"(20\d\d)款", tname)
        trims.append(dict(name=tname, price=p_val, values=fields, year=ym[1] if ym else ""))
    digest = hashlib.sha256(page_raw + b"\n" + api_raw).hexdigest()
    return catalogue_table(series, series, ARCFOX + page_name, digest, trims)


def refresh(previous=None, fetch=download, render=None, versions=None, byd_render=None, zeekr_render=None,
            total_budget=210, max_workers=None, gac_render=None, brands=None, leap_render=None, brand_render=None):
    now = int(time.time())
    overall_deadline = time.monotonic() + total_budget
    def step_deadline(seconds):
        return min(time.monotonic() + seconds, overall_deadline)
    previous = previous or {}
    pending = {}
    documents = []
    brand_result = {}
    rendered_checks = {}
    def partition(rendering):
        for row in brands or []:
            sources = [s for s in row["sources"] if bool(brand_render and brand_tables.dynamic(s[0])) == rendering]
            if sources or not rendering:
                yield dict(row, sources=sources)
    announced = {}
    paused = {}
    blocked = {f"http_{status}" for status in HOLD} | {"access_on_hold"}
    outages = {"ReadTimeout", "ConnectTimeout", "ConnectionError", "TimeoutError",
               "Timeout", "budget", "http_429", "http_500", "http_502", "http_503", "http_504"}
    prev_pending_map = previous.get("pending", {}) if isinstance(previous.get("pending"), dict) else {}
    initial_hold = {}
    for key, reason in prev_pending_map.items():
        if reason in blocked:
            initial_hold[key] = "access_on_hold"
            pending[key] = "access_on_hold"

    prev_docs = [doc for doc in previous.get("documents", []) if isinstance(doc, dict)
                 and isinstance(doc.get("id"), str)]
    prev_family_docs = Counter(doc["id"].split(":")[0] for doc in prev_docs)
    prev_retry_keys = {k for k, reason in prev_pending_map.items()
                       if reason in outages or reason == "menu_unavailable"}
    prev_retry_families = {k.split(":")[0] for k in prev_retry_keys}

    def prioritize_items(items, key_fn):
        if not prev_retry_keys:
            return list(items)
        return sorted(items, key=lambda item: 0 if key_fn(item) in prev_retry_keys else 1)

    def make_context():
        local_pending = {}
        local_paused = {}
        local_docs = []
        local_announced = {}

        def collect(key, read):
            family = key.split(":")[0]
            if key in initial_hold or key in local_pending:
                return None
            if family in local_paused:
                if local_paused[family] == "http_429":
                    local_pending.setdefault(key, "http_429")
                return None
            if time.monotonic() >= overall_deadline:
                local_pending.setdefault(key, "budget")
                return None
            try:
                return read()
            except Exception as error:
                status = str(error) if re.fullmatch(r"http_\d{3}", str(error)) else type(error).__name__
                local_pending[key] = status
                if status in blocked or status == "http_429":
                    local_paused[family] = status
                return None

        def defer_item(family, key, deadline):
            reason = local_paused.get(family)
            if reason in blocked:
                return True
            if reason == "http_429":
                local_pending.setdefault(key, "http_429")
                return True
            if time.monotonic() >= deadline:
                local_pending.setdefault(key, "budget")
                return True
            return False

        def add(key, read):
            record = collect(key, read)
            if record:
                local_docs.append(dict(record, checked=now, id=key))

        return local_docs, local_pending, local_paused, local_announced, collect, defer_item, add

    # Keep FAQ work on the MG worker. Waiting for the entire browser queue
    # used to leave it with zero time even after a successful MG refresh.
    mg_readings = {}
    counts_by_id = Counter(d["id"] for d in prev_docs)
    mg_previous = {d["id"]: d for d in prev_docs if d["id"].startswith("mg:")
                   and counts_by_id[d["id"]] == 1 and type(d.get("checked")) is int
                   and 0 <= now - d["checked"] < 7 * DAY and d.get("series")}

    def supplement_mg(mg_docs, pzd, collect, defer_item):
        deadline = step_deadline(12)
        codes = {doc["id"].split(":")[1]: compact(doc["series"]).upper() for doc in mg_docs}
        facts = mg_readings
        facts.update({series: {} for series in codes.values()})

        def read(key, fn):
            if not defer_item("mgfacts", key, deadline):
                return collect(key, fn)

        def probe(links):
            for series, url in links:
                if "mgfacts" in pzd:
                    break
                key = "mgfacts:" + url.removeprefix(MG)
                for fact in read(key, lambda: mg_series_facts(series, url, fetch(url))) or []:
                    # Do not pick an arbitrary reading from conflicting official pages.
                    field = fact["field"]
                    prior = facts[series].setdefault(field, fact)
                    if prior and (prior["value"], prior["qualifier"]) != (fact["value"], fact["qualifier"]):
                        facts[series][field] = None

        faq = read("mgfacts:index", lambda: mg_faq_links(fetch(MG + "faq/index.html"), facts))
        probe((faq or [])[:4])
        if "mgfacts" not in pzd and any(len(fields) < 2 for fields in facts.values()):
            vehicles = read("mgfacts:vehicles", lambda: mg_vehicle_links(fetch(MG), codes))
            probe([(s, u) for s, u in vehicles or [] if len(facts[s]) < 2][:2])

    def run_mg():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        menu = collect("mg:menu", lambda: mg_menu(fetch(MG + "data/carconfigmenu.json")))
        items = prioritize_items(list((menu or {}).items())[:12], lambda pair: "mg:" + pair[0])
        for code, name in items:
            key = "mg:" + code
            if defer_item("mg", key, deadline):
                continue
            add(key, lambda c=code, n=name: mg_table(c, n, fetch(MG + "data/carconfig-" + c + ".json")))
        if "mg" not in pzd:
            candidates = docs + [doc for key, doc in mg_previous.items()
                                 if pend.get("mg:menu") in outages or pend.get(key) in outages]
            if candidates:
                supplement_mg(candidates, pzd, collect, defer_item)
        return docs, pend, pzd, ann, False

    def run_xp():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        menu = collect("xp:menu", lambda: xpeng_menu(fetch("https://www.xiaopeng.com/")))
        slugs = prioritize_items(list(dict.fromkeys(["p7n", "g7_2026"] + (menu or [])))[:12],
                                 lambda s: "xp:" + s)
        for slug in slugs:
            key = "xp:" + slug
            if defer_item("xp", key, deadline):
                continue
            add(key, lambda s=slug: xpeng_table(s, fetch(XPENG.format(s))))
        return docs, pend, pzd, ann, False

    def run_lexus():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        menu = collect("lexus:menu", lambda: radius_tables.lexus_menu(fetch(radius_tables.LEXUS + "overview")))
        if menu:
            ann["lexus:menu"] = {"lexus:" + item for item in menu}
        for slug in prioritize_items(menu or [], lambda s: "lexus:" + s):
            key = "lexus:" + slug
            if not defer_item("lexus", key, deadline):
                add(key, lambda s=slug: radius_tables.lexus_sheet(
                    s, fetch(radius_tables.LEXUS + s + "/spec"), catalogue_fields, price, plain, complete=True))
        return docs, pend, pzd, ann, False

    def run_hima():
        # One host-wide budget, including the brand menus. collect() pauses all
        # HIMA requests on refusal and retains the explicit hold across runs.
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(35)
        for brand in HIMA_BRANDS:
            if brand == "wenjie":
                # https://hima.auto/wenjie/ permanently 301-redirects to aito.auto,
                # which run_aito() already scrapes directly.
                continue
            if time.monotonic() >= deadline or "hima" in pzd:
                break
            prefix = "hima:" + brand + ":"
            menu = collect(prefix + "menu", lambda b=brand: hima_menu(b, fetch(HIMA + b + "/")))
            if menu:
                ann[prefix + "menu"] = {prefix + slug for slug in menu}
            for slug in prioritize_items(menu or [], lambda s, p=prefix: p + s):
                key = prefix + slug
                if defer_item("hima", key, deadline):
                    continue
                url = HIMA + brand + "/" + slug + "/configuration/"
                add(key, lambda b=brand, s=slug, u=url: hima_table(b, s, fetch(u)))
        exhausted = time.monotonic() >= deadline and pzd.get("hima") not in blocked
        return docs, pend, pzd, ann, exhausted

    def run_aito():
        # AITO operates its own catalogue independently of the HIMA brand menu.
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        root = collect("aito:menu", lambda: fetch(AITO + "m8/configuration/"))
        if root:
            slugs = prioritize_items(collect("aito:models", lambda: aito_menu(root)) or [],
                                     lambda s: "aito:wenjie:" + s)
            for slug in slugs:
                key = "aito:wenjie:" + slug
                if defer_item("aito", key, deadline):
                    continue
                add(key, lambda s=slug: hima_table("wenjie", s, root if s == "m8" else
                                                   fetch(AITO + s + "/configuration/"), aito=True))
        return docs, pend, pzd, ann, False

    def run_kia():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        if versions is None:
            return docs, pend, pzd, ann, False
        deadline = step_deadline(25)
        catalogue = collect("kia:specs", lambda: fetch(KIA_SPECS))
        if not catalogue:
            return docs, pend, pzd, ann, False
        menu = collect("kia:menu", lambda: vehicle_menu(fetch(KIA + "/vehicles/"), "/vehicles/"))
        for slug in prioritize_items(menu or [], lambda s: "kia:" + s):
            key = "kia:" + slug
            if defer_item("kia", key, deadline):
                continue
            def read_kia(s=slug):
                page = fetch(KIA + "/vehicles/" + s + "/")
                return kia_table(s, page, versions(kia_ids(page, s)), catalogue)
            add(key, read_kia)
        return docs, pend, pzd, ann, False

    def run_chery():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        menu = collect("chery:menu", lambda: vehicle_menu(fetch(CHERY + "arrizo8/carconfig/"), "/m/vehicles/"))
        for slug in prioritize_items(menu or [], lambda s: "chery:" + s):
            key = "chery:" + slug
            if defer_item("chery", key, deadline):
                continue
            if slug.startswith(("arrizo", "tiggo")):
                add(key, lambda s=slug: chery_table(s, fetch(CHERY + s + "/carconfig/")))
        return docs, pend, pzd, ann, False

    def run_mazda():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        sheet = collect("mazda:compare", lambda: mazda_sheet(fetch))
        if sheet:
            models = collect("mazda:models", lambda: mazda_models(sheet))
            for title, binding in (models or {}).items():
                slug = title.split()[1].lower()
                add("mazda:" + slug, lambda t=title, b=binding: mazda_table(t, b, sheet))
        return docs, pend, pzd, ann, False

    def run_changan():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        items = prioritize_items(CHANGAN_MODELS.items(), lambda pair: "changan:" + pair[0])
        for slug, (_, _, suffix) in items:
            key = "changan:" + slug
            if defer_item("changan", key, deadline):
                continue
            add(key, lambda s=slug, sf=suffix: changan_table(s, fetch(CHANGAN + s + "/" + sf)))
        return docs, pend, pzd, ann, False

    def run_im():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(20)
        for slug in prioritize_items(IM_MODELS, lambda s: "im:" + s):
            key = "im:" + slug
            if defer_item("im", key, deadline):
                continue
            add(key, lambda s=slug: im_table(s, fetch(IM_API.format(s))))
        # Do not let a slow, unrelated model exhaust the handbook's allowance.
        # It still follows the same host hold and overall deadline.
        deadline = step_deadline(15)
        for doc in docs:
            if doc["id"] != "im:l7" or defer_item("im", "im:handbook", deadline):
                continue

            def fetch_section(url):
                if time.monotonic() >= deadline:
                    raise ValueError("handbook budget exhausted")
                return fetch(url)

            evidence = collect("im:handbook", lambda: im_manual_evidence(fetch_section))
            if evidence and evidence["series"] == doc["series"]:
                doc["manualEvidence"] = evidence
        return docs, pend, pzd, ann, False

    def run_avatr():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(20)
        for code in AVATR_MODELS:
            key = "avatr:" + code
            if not defer_item("avatr", key, deadline):
                add(key, lambda c=code: avatr_table(c, fetch(AVATR + "configuration?car=" + c)))
        for doc in docs:
            code = doc["id"].split(":")[1]
            key = doc["id"] + ":generation"
            if not defer_item("avatr", key, deadline):
                generation = collect(key, lambda c=code: avatr_generation(c, fetch(AVATR + c)))
                if generation:
                    doc["assistGeneration"] = generation
        return docs, pend, pzd, ann, False

    def run_galaxy():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(35)
        gal_slugs = collect("galaxy:menu", lambda: galaxy_menu(fetch(GALAXY_HOME)))
        for slug in prioritize_items(gal_slugs or [], lambda s: "galaxy:" + s):
            key = "galaxy:" + slug
            if defer_item("galaxy", key, deadline):
                continue
            add(key, lambda s=slug: galaxy_table(s, fetch(GALAXY + s)))
        return docs, pend, pzd, ann, False

    def run_hongqi():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(35)
        hq_codes = collect("hongqi:menu", lambda: hongqi_menu(fetch(HONGQI_MENU)))
        if hq_codes is not None:
            ann["hongqi:menu"] = {"hongqi:" + HONGQI_SLUGS[code][0] for code in hq_codes}
        for code in prioritize_items(hq_codes or [], lambda c: "hongqi:" + HONGQI_SLUGS[c][0]):
            slug, _series = HONGQI_SLUGS[code]
            key = "hongqi:" + slug
            if defer_item("hongqi", key, deadline):
                continue
            add(key, lambda c=code: hongqi_table(c, fetch(HONGQI_DETAIL.format(quote(c, safe="")))))
        return docs, pend, pzd, ann, False

    def run_jetour():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(35)
        jt_slugs = collect("jetour:menu", lambda: jetour_menu(fetch(JETOUR_HOME)))
        if jt_slugs is not None:
            ann["jetour:menu"] = {"jetour:" + slug for slug in jt_slugs}
        for slug in prioritize_items(jt_slugs or [], lambda s: "jetour:" + s):
            key = "jetour:" + slug
            if defer_item("jetour", key, deadline):
                continue
            add(key, lambda s=slug: jetour_table(s, fetch(JETOUR_API.format(s))))
        return docs, pend, pzd, ann, False

    def run_exeed():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(25)
        ex_models = collect("exeed:menu", lambda: exeed_menu(fetch(EXEED + "/")))
        if ex_models is not None:
            ann["exeed:menu"] = {"exeed:" + slug for slug, _rel_path, _expected_name in ex_models}
        for slug, rel_path, expected_name in prioritize_items(ex_models or [], lambda item: "exeed:" + item[0]):
            key = "exeed:" + slug
            if defer_item("exeed", key, deadline):
                continue
            add(key, lambda s=slug, rp=rel_path, en=expected_name: exeed_table(s, rp, en, fetch(EXEED + rp + "/config/")))
        return docs, pend, pzd, ann, False

    def run_arcfox():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        deadline = step_deadline(95)
        items = prioritize_items(ARCFOX_PAGES.items(), lambda pair: "arcfox:" + pair[0])
        retry_items = []
        for slug, (page_name, _series) in items:
            key = "arcfox:" + slug
            if defer_item("arcfox", key, deadline):
                continue
            def read_arcfox(s=slug, pn=page_name):
                page_raw = fetch(ARCFOX + pn)
                vids = ",".join(str(vid) for vid, _, _ in arcfox_page_trims(page_raw))
                api_raw = fetch(ARCFOX_API.format(vids))
                return arcfox_table(s, page_raw, api_raw)
            add(key, read_arcfox)
            if pend.get(key) in {"ConnectTimeout", "ReadTimeout", "ConnectionError"}:
                retry_items.append((slug, page_name))
        for slug, page_name in retry_items:
            if "arcfox" in pzd:
                break
            key = "arcfox:" + slug
            if defer_item("arcfox", key, deadline):
                continue
            pend.pop(key, None)
            def read_arcfox_retry(s=slug, pn=page_name):
                page_raw = fetch(ARCFOX + pn)
                vids = ",".join(str(vid) for vid, _, _ in arcfox_page_trims(page_raw))
                api_raw = fetch(ARCFOX_API.format(vids))
                return arcfox_table(s, page_raw, api_raw)
            add(key, read_arcfox_retry)
        return docs, pend, pzd, ann, False

    def run_browser_families():
        docs, pend, pzd, ann, collect, defer_item, add = make_context()
        if render:
            codes = ["L06", "SL03", "L07"]
            for code in codes:
                key = "deep:" + code
                body = collect(key, lambda c=code: render(c))
                if body:
                    add(key, lambda c=code, b=body: deepal_table(c, b))
                    for new in deepal_menu(body):
                        if new not in codes and len(codes) < 10:
                            codes.append(new)
            if pzd.get("deep") == "http_429":
                pend.setdefault("deep:menu", "http_429")
            elif pzd.get("deep") not in blocked and (
                time.monotonic() >= overall_deadline
                or any(pend.get("deep:" + c) == "budget" for c in codes)
            ):
                pend.setdefault("deep:menu", "budget")

        if byd_render:
            deadline = step_deadline(25)
            b_menu = collect("byd:menu", lambda: byd_menu(fetch(BYD_MENU)))
            if b_menu:
                ann["byd:menu"] = {"byd:" + entry[0] for entry in b_menu}
            # Rotate through all listed models inside the existing 25 second budget.
            last = {d["id"]: d["checked"] for d in prev_docs if type(d.get("checked")) is int}
            order = prioritize_items(b_menu or [], lambda item: "byd:" + item[0])
            recorded = field_book.unpack(previous)
            def refresh_order(entry):
                key = "byd:" + entry[0]
                return (key in recorded, last.get(key, 0))
            for gid, gname, _net in sorted(order, key=refresh_order):
                key = "byd:" + gid
                if defer_item("byd", key, deadline):
                    continue
                body = collect(key, lambda g=gid: byd_render(g))
                if body:
                    add(key, lambda g=gid, gn=gname, b=body: byd_table(g, gn, b))

        if leap_render:
            deadline = step_deadline(38)
            ages = {d["id"]: d["checked"] for d in prev_docs if type(d.get("checked")) is int}
            menu, panels = collect("lp:menu", lambda: leap_render(deadline, ages)) or ([], [])
            if menu:
                ann["lp:menu"] = {"lp:" + n[2:] for n in menu}
            found = set()
            for name, raw in panels:
                key = "lp:" + name[2:]
                found.add(key)
                add(key, lambda n=name, b=raw: leapmotor.parse(n, b, catalogue_fields, price, compact))
            for key in ann.get("lp:menu", set()) - found:
                pend.setdefault(key, "budget")
        if zeekr_render:
            deadline = step_deadline(40)
            z_ages = {d["id"]: d["checked"] for d in prev_docs if type(d.get("checked")) is int}
            try:
                accepts_ages = len(inspect.signature(zeekr_render).parameters) >= 2
            except (TypeError, ValueError):
                accepts_ages = False
            z_items = collect(
                "zeekr:menu",
                (lambda: zeekr_render(deadline, z_ages)) if accepts_ages else (lambda: zeekr_render(deadline)),
            )
            if time.monotonic() >= deadline and pend.get("zeekr:menu") not in blocked:
                pend["zeekr:menu"] = "budget"
            for code, mid, alias, year_name, raw_bytes in z_items or []:
                key = "zeekr:" + code
                add(key, lambda c=code, m=mid, a=alias, y=year_name, r=raw_bytes: zeekr_table(c, m, a, y, r))
        if gac_render:
            deadline = step_deadline(35)
            panels, reason = collect("gac:menu", lambda: gac_render(deadline)) or ([], None)
            if reason:
                pend.setdefault("gac:menu", reason)
            elif time.monotonic() >= deadline:
                pend.setdefault("gac:menu", "budget")
            for model, tab, index, raw in panels or ():
                key = "gac:" + radius_tables.GAC_MODELS[model] + "-" + str(index)
                add(key, lambda m=model, t=tab, b=raw: radius_tables.gac_sheet(
                    m, t, b, catalogue_fields, price, plain, complete=True))
        if brand_render and brands:
            pages = list(partition(True))
            # Deferred pages get a turn before selectors that timed out. A
            # timestamp here records an attempt, never a new observation date.
            last = previous.get("selectorAttempts", {})
            def age(source):
                value = last.get(source[0], 0) if isinstance(last, dict) else 0
                return value if type(value) is int and 0 <= value <= now else 0
            for page in pages:
                page["sources"].sort(key=age)
            brand_result["selectorAttempts"] = {s[0]: age(s) for e in pages for s in e["sources"]}
            # One selector per brand per round, ordered by the sealed gap report.
            # Avoid spending the whole interactive budget on a single brand.
            rounds = [dict(page, sources=[page["sources"][i]])
                      for i in range(max((len(page["sources"]) for page in pages), default=0))
                      for page in pages if i < len(page["sources"])]
            found, status, held = brand_tables.scan(rounds, previous, fetch, catalogue_fields, price, compact,
                                                    step_deadline(54), now, renderer=brand_render)
            for states in status.values():
                for key, result in states.items():
                    if result not in {"budget", "access_on_hold"}:
                        brand_result["selectorAttempts"][key] = now
            rendered_checks.update(brandChecks=status, brandHolds=held)
            docs.extend(found)
        return docs, pend, pzd, ann, False

    def run_brands():
        found, status, held = brand_tables.scan(list(partition(False)), previous, fetch, catalogue_fields, price, compact,
                                                step_deadline(150), now)
        brand_result.update(brandChecks=status, brandHolds=held)
        return found, {}, {}, {}, False

    def run_isolated(fn):
        if fetch is not download:
            return fn()
        with requests.Session() as session:
            token = _ACTIVE_SESSION.set(session)
            try:
                return fn()
            finally:
                _ACTIVE_SESSION.reset(token)

    http_tasks = [
        ("mg", run_mg), ("xp", run_xp), ("hima", run_hima), ("aito", run_aito),
        ("kia", run_kia), ("chery", run_chery), ("mazda", run_mazda),
        ("changan", run_changan), ("im", run_im), ("galaxy", run_galaxy),
        ("hongqi", run_hongqi), ("jetour", run_jetour), ("exeed", run_exeed),
        ("arcfox", run_arcfox), ("avatr", run_avatr), ("lexus", run_lexus),
    ]
    # Starvation-free scheduling: families with no cached docs (when a prior
    # snapshot exists) or previously deferred by transient outages/budget run
    # first so tail adapters like arcfox/exeed are never permanently starved,
    # using brand gap priority as the tie-breaker when brands is provided.
    priorities = {}
    if brands:
        for i, item in enumerate(brands):
            priorities.setdefault(item["adapter"], i)
    if prev_docs or prev_retry_families or brands:
        http_tasks.sort(key=lambda item: (
            0 if ((prev_docs and prev_family_docs.get(item[0], 0) == 0)
                  or item[0] in prev_retry_families) else 1,
            priorities.get(item[0], len(brands) if brands else 0),
        ))
    if brands:
        http_tasks.insert(0, ("brands", run_brands))
    workers = (6 if (fetch is download and total_budget > 0) else 1) if max_workers is None else max(1, int(max_workers))
    hima_exhausted = False
    results = []
    if workers > 1 and time.monotonic() < overall_deadline:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [(name, pool.submit(run_isolated, fn)) for name, fn in http_tasks]
            browser_result = run_isolated(run_browser_families)
            for _name, fut in futures:
                results.append(fut.result())
            results.append(browser_result)
    else:
        for _name, fn in http_tasks:
            results.append(run_isolated(fn))
        results.append(run_isolated(run_browser_families))

    for fam_docs, fam_pend, fam_paused, fam_ann, fam_hima_ex in results:
        documents.extend(fam_docs)
        for k, v in fam_pend.items():
            pending.setdefault(k, v)
        paused.update(fam_paused)
        announced.update(fam_ann)
        if fam_hima_ex:
            hima_exhausted = True

    # When discovery times out there is no per-model request to record a
    # failure. Keep only the affected catalogue's prior entries. A successful
    # menu omission, incompatible schema or access refusal is not an outage.
    dependencies = {
        "lexus": ("lexus:menu",), "gac": ("gac:menu",), "lp": ("lp:menu",),
        "mg": ("mg:menu",), "xp": ("xp:menu",), "deep": ("deep:menu",),
        "aito": ("aito:menu", "aito:models"), "kia": ("kia:menu", "kia:specs"),
        "chery": ("chery:menu",), "mazda": ("mazda:compare", "mazda:models"),
        "galaxy": ("galaxy:menu",), "byd": ("byd:menu",), "zeekr": ("zeekr:menu",),
        "hongqi": ("hongqi:menu",), "jetour": ("jetour:menu",), "exeed": ("exeed:menu",),
    }
    current = {doc["id"] for doc in documents}
    for doc in prev_docs:
        key = doc["id"]
        checked = doc.get("checked")
        if (counts_by_id[key] != 1 or key in current or type(checked) is not int
                or not 0 <= now - checked < 7 * DAY):
            continue
        family = key.split(":")[0]
        if paused.get(family) in blocked:
            continue
        upstream = ((key.rsplit(":", 1)[0] + ":menu",) if family == "hima" else dependencies.get(family, ()))
        if any(dep in announced and key not in announced[dep] for dep in upstream):
            continue
        if any(pending.get(dep) in blocked for dep in upstream):
            continue
        if key not in pending:
            if family == "hima" and paused.get("hima") not in blocked and (
                    hima_exhausted or paused.get("hima") == "http_429" or
                    pending.get(key.rsplit(":", 1)[0] + ":menu") in outages):
                pending[key] = "menu_unavailable"
            elif any(pending.get(dep) in outages for dep in upstream):
                pending[key] = "menu_unavailable"
        if key in pending and pending[key] not in blocked:
            if family in ("im", "avatr"):
                doc = {k: v for k, v in doc.items() if k not in ("manualEvidence", "assistGeneration")}
            if family == "mg":
                doc = {k: v for k, v in doc.items() if k not in ("seriesFacts", "seriesFactChecks")}
            documents.append(doc)
            current.add(key)

    def previous_mg_readings(doc, readings):
        """Retain a verified answer only on transient failure of its own source."""
        old = mg_previous.get(doc["id"])
        if (not old or not doc.get("sha256") or doc["sha256"] != old.get("sha256")
                or doc.get("series") != old["series"] or "mgfacts" in paused or "mg" in paused):
            return {}, {}
        checks = old.get("seriesFactChecks")
        prior = old.get("seriesFacts")
        if not isinstance(checks, dict) or not isinstance(prior, list) or len(prior) > 12:
            return {}, {}
        kept, times = {}, {}
        for item in prior:
            if not isinstance(item, dict) or not isinstance(item.get("url"), str):
                continue
            field, url = item.get("field"), item["url"]
            if field not in ("风阻系数(Cd)", "最小转弯半径(m)") or field in readings:
                continue  # includes a fresh conflict, recorded as None
            stamp = checks.get(field)
            if type(stamp) is not int or not 0 <= now - stamp < 7 * DAY:
                continue
            model = re.escape(compact(doc["series"]).lower())
            if (not re.fullmatch(re.escape(MG) + rf"(?:faq/mg-{model}-[a-z0-9_-]{{1,80}}|"
                                 rf"vehicles/[a-z0-9_-]{{2,24}}/{model})\.html", url)
                    or not re.fullmatch("[0-9a-f]{64}", str(item.get("sha256")))
                    or field not in extract(field, item.get("value", ""))):
                continue
            source = "mgfacts:" + url.removeprefix(MG)
            index = "mgfacts:index" if url.startswith(MG + "faq/") else "mgfacts:vehicles"
            reason = pending.get(source, pending.get(index))
            if reason in outages and reason != "http_429":
                kept[field], times[field] = item, stamp
        return kept, times

    # The worker also checks eligible cached sheets during menu outages.
    # Only attach to sheets that survived the normal carry-over checks.
    for doc in documents:
        if doc["id"].startswith("mg:"):
            series = compact(doc.get("series", "")).upper()
            readings = mg_readings.get(series, {})
            retained, checks = previous_mg_readings(doc, readings)
            combined = [item for item in readings.values() if item] + list(retained.values())
            if combined:
                doc["seriesFacts"] = combined
                doc["seriesFactChecks"] = {
                    item["field"]: checks.get(item["field"], now) for item in combined
                }

    if rendered_checks:
        for brand, state in rendered_checks["brandChecks"].items():
            brand_result["brandChecks"][brand].update(state)
        brand_result["brandHolds"] = sorted(set(brand_result["brandHolds"] + rendered_checks["brandHolds"]))
    return field_book.attach({"version": 1, "checked": now, "documents": documents, "pending": pending,
                              **brand_result}, previous)


def main():
    from playwright.sync_api import sync_playwright
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--previous", type=Path)
    args = parser.parse_args()
    prev = json.loads(args.previous.read_bytes()) if args.previous and args.previous.is_file() else {}
    entries = brand_tables.ranked_sources(brand_tables.registry(), brand_tables.priority_counts(Path("site")))
    with sync_playwright() as driver:
        browser = driver.chromium.launch(channel="chrome", headless=True)
        try:
            feed = refresh(
                prev,
                render=lambda code: deepal_render(code, browser),
                versions=kia_versions,
                byd_render=lambda gid: byd_render(gid, browser),
                zeekr_render=lambda dl, ages=None: zeekr_discover_and_render(browser, dl, ages),
                gac_render=lambda dl: radius_tables.gac_render(browser, dl, HOLD | {429}),
                brands=entries,
                leap_render=lambda dl, prev: leapmotor.render(browser, dl, prev, HOLD | {429}),
                brand_render=lambda key, url: brand_tables.render(browser, key, url, HOLD | {429}),
            )
        finally:
            browser.close()
    print("Manufacturer tables", [(d["id"], len(d["trims"])) for d in feed["documents"]], feed["pending"])
    data = json.dumps(feed, ensure_ascii=False, separators=(",", ":")).encode()
    require(len(data) + 1 <= 2000000)
    if args.output.is_symlink() or args.output.exists():
        raise ValueError("refusing to overwrite a previous snapshot")
    args.output.write_bytes(data + b"\n")


if __name__ == "__main__":
    main()
