"""Read-only China-market evidence feed. Only fixed public manufacturer documents."""
import hashlib
import io
import json
import re
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler

from bs4 import BeautifulSoup
import requests

DOCUMENTS = {
    "star": "https://www.sgmw.com.cn/carDetail?id=289",
    "starS": "https://www.sgmw.com.cn/carDetail?id=301",
    "toyota": "https://www.gac-toyota.com.cn/faq/sandanze.html",
    "benz": "https://asset.prod.cms.mercedes-benz.com.cn/dots-oneweb/PDF/cs/_e05fbd67ac.pdf",
    "tesla": "https://www.tesla.cn/support/vehicle-warranty",
}
DAY = 86400


def compact(text):
    return re.sub(r"\s+", "", text)


def require(condition):
    if not condition:
        raise ValueError("manufacturer schema or scope changed")


def wuling(doc, suv):
    name = "五菱星光S" if suv else "五菱星光"
    require(doc.title and compact(doc.title.get_text()).startswith(name + "2025款-"))
    tables = doc.select("table")
    require(len(tables) == 1)
    fields = {}
    for row in tables[0].select("tr"):
        cells = [compact(c.get_text()) for c in row.select("td,th")]
        if len(cells) < 2:
            continue
        key = cells[0].replace("（", "(").replace("）", ")")
        if key in fields:
            fields[key] = None
        else:
            fields[key] = cells[1:]

    def get(label, i):
        values = fields.get(label)
        require(values and len(values) == 6)
        return values[i]

    result = []
    for i in range(6):
        model = get("车型" if suv else "车型参数", i)
        price = get("官方指导价", i)
        energy = get("燃料形式" if suv else "能源类型/燃料形式", i)
        require(re.fullmatch(r"\d{2,3}km[\u4e00-\u9fff]{2,12}", model))
        require(re.fullmatch(r"\d{1,2}\.\d{1,2}万", price))
        require(energy in ("插电式混合动力", "纯电动"))
        if suv:
            require(get("三电包修期", i) in ("", "8年或15万公里（首任非营运车主终身质保）"))
        else:
            require(get("三电质保", i) == "8年或15万公里")
            require(get("首任车主质保期限", i) == "三电首任非营运车主不限年限/里程（详见售后保修手册）")
        battery = get("动力电池类型" if suv else "电池类型", i)
        wheelbase = get("轴距(mm)", i)
        speed = get("最高车速(km/h)", i)
        require(battery == "磷酸铁锂电池" and re.fullmatch(r"\d{4}", wheelbase)
                and re.fullmatch(r"\d{3}", speed))
        values = {"三电系统质保": "8年或15万公里",
                  "三电首任车主质保政策": "首任非营运车主不限年限/里程（详见售后保修手册）",
                  "电池类型": battery, "轴距(mm)": wheelbase, "最高车速(km/h)": speed}
        if suv:
            if not get("三电包修期", i):
                del values["三电系统质保"], values["三电首任车主质保政策"]
            else:
                values["三电首任车主质保政策"] = "首任非营运车主终身质保"
            if get("整车包修期", i):
                require(get("整车包修期", i) == "6年或15万公里")
                values["整车质保"] = "6年或15万公里"
            weight = get("整备质量(kg)", i)
            require(re.fullmatch(r"\d{4}", weight))
            values["整备质量(kg)"] = weight
        result.append(dict(series=name, year="2025", variant=model, price=price, energy=energy, values=values))
    require(len({r["variant"] for r in result}) == len(result))
    return result


def parse(key, data):
    if key == "benz":
        from pypdf import PdfReader
        page = compact(PdfReader(io.BytesIO(data)).pages[1].extract_text())
        section = page.split("EQE及EQESUV", 1)[1].split("EQS", 1)[0]
        require(section.startswith("高压蓄电池10年或25万公里（先到者为准）")
                and "前/后桥电机、前/后电力电子控制单元8年或16万公里（先到者为准）" in section
                and section.count("出租车不享有") == 2)
        return [{"series": s, "values": {"电池组质保": "10年或25万公里", "电驱系统质保": "8年或16万公里",
                                          "电控系统质保": "8年或16万公里"}} for s in ["奔驰EQE", "奔驰EQE SUV"]]
    doc = BeautifulSoup(data.decode("utf-8-sig"), "html.parser")
    if key in ("star", "starS"):
        return wuling(doc, key == "starS")
    if key == "toyota":
        text = compact(doc.get_text())
        require("铂智3X和铂智7三电保修期是多久？三电（动力电池、电机、电控）基础保修8年/15万公里（以先到者为准）。首任非营运车主可另行升级至三电终身免费质保" in text)
        return [{"series": s, "values": {"三电系统质保": "8年或15万公里",
                 "三电首任车主质保政策": "首任非营运车主可另行升级至终身质保"}} for s in ["铂智3X", "铂智7"]]
    require(key == "tesla")
    result = []
    for tr in doc.select("tr"):
        cells = tr.select("td")
        if len(cells) != 2:
            continue
        text = compact(cells[1].get_text())
        match = re.fullmatch(r"8年或(16|19\.2)万公里（以先到者为准），且特斯拉保证质保期内电池保有最低70%的电池容量。", text)
        if not match:
            continue
        for label in cells[0].stripped_strings:
            variant = compact(label)
            m = re.fullmatch(r"Model([3Y])(后轮驱动版|长续航后轮驱动版|长续航全轮驱动版|高性能全轮驱动版)", variant)
            if m:
                result.append(dict(series="Model " + m[1], variant=m[2],
                                   values={"电池组质保": "8年或" + match[1] + "万公里"}))
    require(len({(item["series"], item["variant"]) for item in result}) == len(result) == 8)
    return result


def evidence(key, data):
    return {"id": key, "url": DOCUMENTS[key], "sha256": hashlib.sha256(data).hexdigest(),
            "rules": parse(key, data)}


def download(url):
    with requests.get(url, timeout=(4, 8), stream=True, allow_redirects=False) as response:
        if response.status_code != 200:
            raise ValueError("http_" + str(response.status_code))
        data = bytearray()
        for part in response.iter_content(65536):
            if len(data) + len(part) > 3_000_000:
                raise ValueError("oversize")
            data.extend(part)
        return bytes(data)


def refresh(cache, now, fetch=download):
    # One shared batch per day. Public requests cannot select URLs or force updates.
    day = datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%d")
    name = "cars-oem-v1-" + day
    saved = cache.get(name)
    if saved:
        return saved
    if cache.get(name + "-busy"):
        return None
    cache.set(name + "-busy", True, {"ttl": 180})
    result = {"version": 1, "checked": int(now), "documents": [], "pending": {}}
    for key, url in DOCUMENTS.items():
        try:
            if cache.get("oem-hold-" + key):
                result["pending"][key] = "access_on_hold"
                continue
            result["documents"].append(evidence(key, fetch(url)))
        except Exception as exc:
            status = str(exc) if re.fullmatch(r"http_\d{3}", str(exc)) else type(exc).__name__
            result["pending"][key] = status
            if status in ("http_401", "http_402", "http_403", "http_451"):
                cache.set("oem-hold-" + key, True, {"ttl": 365 * DAY})
    cache.set(name, result, {"ttl": 2 * DAY})
    return result


def public_status(result):
    """Manual and model rules are processing inputs, not public records."""
    if not result:
        return result
    return {"version": result["version"], "checked": result.get("checked"), "pending": result["pending"],
            "documents": [{key: doc[key] for key in ("id", "sha256", "url")} for doc in result["documents"]]}


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        from vercel.functions import RuntimeCache
        result = public_status(refresh(RuntimeCache(), time.time()))
        self.send_response(200 if result else 503)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "public, max-age=300, s-maxage=3600" if result else "no-store")
        self.end_headers()
        self.wfile.write(json.dumps(result or {}, ensure_ascii=False).encode())
