"""Exercise the actual renderer, web archive and separate next-run input."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess

import pytest

from scripts.overlay_pages_frontend import overlay_frontend
from scripts.prepare_cnb_pages import prepare, require_current_exclusions, require_website_scope
from scripts.publish_github_release import bundle_site
from scripts.seal_pages_inventory import BASELINE, binding, seal

ROOT = Path(__file__).resolve().parents[1]


def test_only_eligible_variants_cross_the_web_boundary(tmp_path):
    clock = datetime.now(timezone(timedelta(hours=8)))
    current = clock.year * 12 + clock.month - 1

    def car(name, age=1, **attributes):
        year, month = divmod(current-age, 12)
        return {"车型名称": name, "车系": "范围测试", "品牌": "样本", "年款": str(year),
                "上市时间": f"{year}-{month+1:02d}", "数据来源": "懂车帝", "远程启动": "●",
                "官方指导价": "22万", "能源类型": "汽油", "级别": "中型车", **attributes}

    def bev(name, km):
        return car(name, **{"能源类型": "纯电动", "纯电续航(km)": km})

    records = [
        car("保留选配", 35, 远程启动="选装", 上市状态="停售"), car("保留自动", 变速箱类型="手自一体"),
        car("保留应用", 远程启动="-", 手机App远程控制="车辆启动"),
        bev("保留未知", "-"), bev("保留多工况", "CLTC:310|WLTC:280"),
        car("保留同级", 级别="汽车之家:紧凑型SUV|懂车帝：紧凑型SUV"),
        car("保留选装文字", 选装包="越野风格内饰"),
        car("禁止品牌", 品牌="北京越野", 级别=""),
        car("禁止分列", 品牌="哈弗", 车系="Ｈ ９"),
        car("禁止车系", 车系="iCAR 超级 V23 增程版"),
        car("禁止合并别名", 跨源归并ID="box-pair"),
        car("禁止合并别名", 数据来源="易车", 车系="易车:卫士新能源", 跨源归并ID="box-pair"),
        car("禁止过期", 36), car("禁止未来", -1), car("禁止手动", 变速箱类型="6挡手动"),
        car("禁止柴油手动", 能源类型="-", 燃料形式="柴油", 变速器="6MT"),
        car("禁止矛盾手动", 变速箱类型="8AT", 变速箱描述="手动(MT)"),
        car("禁止缺证", 远程启动="-", 手机App远程控制="空调控制"),
        car("禁止冲突", 远程启动="懂车帝:●|汽车之家:不支持"),
        bev("禁止边界", "300"), bev("禁止短续航", "299"),
        {**bev("禁止占位能源", "299"), "能源类型": "-", "燃料形式": "纯电动"},
        car("禁止混合动力证据", 能源类型="纯电动|汽油", 变速箱类型="手动"),
        car("禁止同列冲突", 变速箱类型="8AT", 跨源归并ID="fuel-pair"),
        car("禁止同列冲突", 变速箱类型="6MT", 数据来源="汽车之家", 跨源归并ID="fuel-pair"),
        {**bev("保留合并续航", "269"), "跨源归并ID":"range-pair"},
        {**bev("保留合并续航", "360"), "跨源归并ID":"range-pair", "数据来源":"汽车之家"},
    ]
    site, work, prior = (tmp_path / name for name in ("site", "project", "prior"))
    data = site / "data"
    data.mkdir(parents=True)
    (prior / "data").mkdir(parents=True)
    (prior / "data/manifest.json").write_text('{"files":{}}')
    (site / "index.html").write_text("<html></html>")
    (site / "filter_conditions.json").write_bytes((ROOT / "config/filter_conditions.json").read_bytes())
    (site / "oem-snapshot.json").write_text("[]")
    for name in ("latest", "filtered"):
        (data / f"{name}.json").write_text(json.dumps(records), encoding="utf-8")
    (data / "old.json").write_text(json.dumps(records))
    latest = data / "latest.json"
    manifest = {"date": "20260101", "rowCount": len(records), "provenance": {"test": True},
                "files": {"additionalDataAssets": [
                    {"path": "data/"+p.name, **binding(p)} for p in data.glob("*.json")]}}
    (data / "manifest.json").write_text(json.dumps(manifest))
    subprocess.run(["node", "scripts/verify_pages_rendered_data.js", str(latest), "1",
                    "--sku-links", str(prior), "--public", str(work)], cwd=ROOT, check=True)
    baseline = tmp_path / BASELINE
    seal(site, work, baseline)
    public = json.loads((data / "manifest.json").read_bytes())
    require_website_scope(public)
    with pytest.raises(ValueError, match="unscoped"):
        require_website_scope(manifest)
    config = json.loads((ROOT / "config/filter_conditions.json").read_bytes())
    require_current_exclusions(public, config)
    old = {**public, "inventoryScope": {"version": 1}}
    with pytest.raises(ValueError, match="reprocess"):
        require_current_exclusions(old, config)
    for field in ("defaultHiddenSeriesPatterns", "defaultHiddenBrandPatterns"):
        with pytest.raises(ValueError, match="reprocess"):
            require_current_exclusions(public, {**config, field: [*config[field], "新排除项"]})
    assert public["rowCount"] == 8
    assert not (data / "old.json").exists()
    assert not (site / BASELINE).exists()
    expected = {r["车型名称"] for r in records if r["车型名称"].startswith("保留")}
    for name in ("latest", "filtered"):
        assert {r["车型名称"] for r in json.loads((data / f"{name}.json").read_bytes())} == expected
    for name in ("latestCsv", "filteredCsv"):
        assert "禁止" not in (site / public["files"][name]).read_text(encoding="utf-8-sig")
    for path in data.rglob("*"):
        if path.is_file():
            assert "禁止".encode() not in path.read_bytes()
    chunks = public["files"]["latestJsonChunks"]
    assert [r for item in chunks for r in json.loads((site / item["path"]).read_bytes())] == json.loads(latest.read_bytes())
    sealed = tmp_path / "verified-site.zip"
    bundle_site(site, sealed)
    tainted = tmp_path / "extra-file.zip"
    from zipfile import ZipFile
    with ZipFile(sealed) as source, ZipFile(tainted,"w") as out:
        for item in source.namelist():
            out.writestr(item,source.read(item))
        out.writestr("data/unbound-latest.json", json.dumps(records))
    with pytest.raises(ValueError, match="unexpected file"):
        prepare(tainted, data / "manifest.json", tmp_path / "no-upload")
    overlay_frontend(site, data / "manifest.json", frontend_updated="2026-01-01T00:00:00Z")
    assert not (site / "equipment-snapshot.json").exists()
    assert not (site / "oem-snapshot.json").exists()
    for path in ("filter_conditions.json", "frontend-filter-conditions.json"):
        assert set(json.loads((site / path).read_bytes())["reviewedEvidence"]) == {"seriesLabels","batteryVariantReferences"}
    assert not (site / "catalogue-observations.json").exists()
    restored = tmp_path / "for-remerge"
    prepare(sealed, data / "manifest.json", restored, minimum_baseline_rows=len(records))
    assert json.loads((restored / "data/latest.json").read_bytes()) == records
    baseline.write_bytes(b"wrong private input")
    with pytest.raises(ValueError, match="baseline differs"):
        prepare(sealed, data / "manifest.json", tmp_path / "other", minimum_baseline_rows=1)
