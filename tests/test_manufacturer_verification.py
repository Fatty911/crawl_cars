"""Offline contract tests. No test contacts a manufacturer."""
import json
from pathlib import Path

import pytest
from deploy.oem.api import oem


def test_status_endpoint_does_not_return_model_rules():
    doc = {"id":"star", "url":"https://example.org", "sha256":"a"*64,
           "rules":[{"grade":"other variant"}], "manualEvidence":{"models":["another"]}}
    result = oem.public_status({"version":1, "checked":42, "pending":{}, "documents":[doc]})
    assert result["documents"] == [{"id":"star", "url":"https://example.org", "sha256":"a"*64}]
    assert doc["rules"] and doc["manualEvidence"]


class Cache(dict):
    def set(self, key, data, opts):
        self[key] = data


def test_schema_changed_and_empty_cells_do_not_grant_warranties():
    title = "<title>五菱星光S 2025款 - 上汽通用五菱SGMW官网</title>"
    table = {"车型": [str(i)+"km 进阶型" for i in range(60, 66)],
             "官方指导价": ["9.98万"] * 6, "燃料形式": ["插电式混合动力"] * 6,
             "三电包修期": ["8年或15万公里（首任非营运车主终身质保）"] + [""] * 5,
             "整车包修期": ["6年或15万公里"] + [""] * 5, "动力电池类型": ["磷酸铁锂电池"] * 6,
             "轴距(mm)": ["2800"] * 6, "最高车速(km/h)": ["170"] * 6, "整备质量(kg)": ["1610"] * 6}

    def parse():
        rows = ["<tr>" + "".join(f"<td>{v}</td>" for v in [k] + values) + "</tr>" for k, values in table.items()]
        return oem.parse("starS", (title + "<table>" + "".join(rows) + "</table>").encode())
    results = parse()
    assert "三电首任车主质保政策" in results[0]["values"]
    assert not any("质保" in key for key in results[1]["values"])
    table["轴距(mm)"].pop()
    with pytest.raises(ValueError):
        parse()


def test_refusal_isolated_and_daily_cache_prevents_repetition():
    cache, calls = Cache(), []
    def fetch(url):
        calls.append(url)
        if "toyota" not in url:
            raise ValueError("http_403")
        return "铂智3X和铂智7三电保修期是多久？三电（动力电池、电机、电控）基础保修8年/15万公里（以先到者为准）。首任非营运车主可另行升级至三电终身免费质保".encode()

    first = oem.refresh(cache, 1800000000, fetch)
    assert [d["id"] for d in first["documents"]] == ["toyota"]
    assert len(first["pending"]) == 4
    assert first == oem.refresh(cache, 1800000060, fetch)
    assert len(calls) == 5
    later = oem.refresh(cache, 1800000000 + oem.DAY, fetch)
    assert len(calls) == 6
    assert later["pending"]["benz"] == "access_on_hold"


def test_seed_and_schedule():
    root = Path(__file__).resolve().parents[1]
    config = json.loads((root / "deploy/oem/vercel.json").read_bytes())
    assert config["crons"] == [dict(path="/api/oem", schedule="35 3 * * *")]
    seed = json.loads((root / "docs/oem-snapshot.json").read_bytes())
    assert {d["id"]: d["url"] for d in seed["documents"]} == oem.DOCUMENTS
    for doc in seed["documents"]:
        assert len(doc["sha256"]) == 64 and doc["rules"]


def test_portable_issuer_keeps_denials_and_manifest(monkeypatch, tmp_path):
    directory = Path(__file__).resolve().parents[1] / "deploy/oem"
    monkeypatch.syspath_prepend(str(directory))
    import publish
    (tmp_path / "data").mkdir()
    (tmp_path / "data/manifest.json").write_bytes(b"unchanged")
    def fake(cache, now):
        assert cache.get("oem-hold-tesla")
        return {"version":1,"documents":[],"pending":{"tesla":"access_on_hold"}}
    monkeypatch.setattr(publish,"refresh",fake)
    publish.publish(tmp_path,{"pending":{"tesla":"http_402"}})
    assert (tmp_path / "data/manifest.json").read_bytes()==b"unchanged"
    assert json.loads((tmp_path / "oem-verified.json").read_bytes())["pending"]["tesla"]=="access_on_hold"
    with pytest.raises(ValueError):
        publish.publish(tmp_path,{"pending":{"tesla":"access_on_hold"}})


def test_pages_worker_only_handles_verification(tmp_path):
    from scripts.prepare_cloudflare_payload import install_manufacturer_worker
    seed = Path(__file__).resolve().parents[1] / "docs/oem-snapshot.json"
    (tmp_path / seed.name).write_bytes(seed.read_bytes())
    install_manufacturer_worker(tmp_path)
    assert json.loads((tmp_path / "_routes.json").read_bytes()) == {
        "version":1,"include":["/api/oem"],"exclude":[]}
    assert "__REVIEWED_DOCUMENTS__" not in (tmp_path / "_worker.js").read_text(encoding="utf-8")
    with pytest.raises(ValueError):
        install_manufacturer_worker(tmp_path)
