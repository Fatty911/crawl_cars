"""Offline MIIT label projection with synthetic pages and independent model queries."""
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

import pytest

from scripts.build_energy_labels import build_energy_labels, sales_references


MODEL = "ABC7009BEVZ"
OBSERVED = "2026-09-15"


def label(number="GD20260401220013342", **overrides):
    row = dict(vehicleModel=MODEL, vehicleBrand="甲牌", usualName="甲车、甲车 Plus", reportType="3",
               reportStatus="2", energyType="8", recordNumber=number, announcementBatch="380",
               enableDate="2026-04-18", issueDate="2026-04-02", activationDate="2026-04-07",
               completeVehicleQuality="1910", maximumTotalDesignMass="2350", driveMotorPeakPower="110/230",
               electricEnergyConsumption="13.0", drivingRange="660", electricDrivingRange=None,
               enterpriseName="private metadata", uuid="unused", abandonTime=None)
    return {**row, **overrides}


def page(*rows, **pagination):
    meta = dict(currentPage=1, pageSize=10, pages=1, size=len(rows), totalSize=len(rows), list=rows)
    return json.dumps(dict(result=200, info={**meta, **pagination}), ensure_ascii=False).encode()


def project(*pages):
    return build_energy_labels([(MODEL, raw) for raw in pages], observed_on=OBSERVED)


def test_sales_references_have_distinct_provenance_and_never_override_label_fields():
    card = dict(name="Demo 100", number="88.186.1/CPP.V.ABC.TB00001", date="2026-08-15",
                url="https://www.auto-cpp.com/Publicity/Index?search=Demo+100", curb="2165",
                sha256="b" * 64, note="not exported")
    src = {"version": 1, "observedOn": OBSERVED, "records": [card]}
    assert sales_references(src, OBSERVED) == [{k: v for k, v in card.items() if k != "note"}]
    for cards in [[card, card], [dict(card, url="https://other.invalid/")], [dict(card, curb="N/A")]]:
        with pytest.raises(ValueError):
            sales_references(dict(src, records=cards), OBSERVED)


def test_project_keeps_original_batch_combinations_digest_and_numeric_strings():
    early = page(label(), pageSize=1, pages=2, totalSize=2)
    later = page(label("GD20260501220013342", announcementBatch="383", completeVehicleQuality="1930",
                       enableDate="2026-05-10"), pageSize=1, currentPage=2, pages=2, totalSize=2)
    result = project(later, early)
    assert result == project(early, later)
    first, second = result["records"]
    assert result["version"] == 1 and result["observedOn"] == OBSERVED
    assert first == dict(model=MODEL, brand="甲牌", series="甲车、甲车 Plus", rangeKm="660", power="110/230",
                         curb="1910", gross="2350", consumption="13.0", issued="2026-04-18", batch="380",
                         number="GD20260401220013342", sha256=sha256(early).hexdigest())
    assert second == {**first, "batch": "383", "curb": "1930", "number": "GD20260501220013342",
                      "issued": "2026-05-10", "sha256": sha256(later).hexdigest()}


def test_non_electric_or_inactive_entries_are_excluded_after_checking_query_identity():
    mixed = [label(reportType="2", energyType="6", drivingRange=None),
             label(reportStatus="1"), label(abandonTime="2026-06-01")]
    assert len(project(page(*mixed, label()))["records"]) == 1
    with pytest.raises(ValueError, match="no published"):
        project(page(*mixed))
    with pytest.raises(ValueError, match="vehicleModel"):
        project(page(label(), label(vehicleModel=MODEL + "A", reportType="2")))


@pytest.mark.parametrize("meta", [
    {"currentPage": True}, {"currentPage": 2}, {"size": 2}, {"size": False}, {"pages": 2},
    {"pageSize": 0}, {"totalSize": 2}, {"pageSize": 1, "totalSize": 2, "pages": 2},
    {"totalSize": 0, "pages": 0}, {"list": None}, {"list": [{}]},
])
def test_incomplete_inconsistent_and_wrong_model_pages_are_rejected(meta):
    with pytest.raises(ValueError):
        project(page(label(), **meta))


def test_repeat_or_changed_pages_and_duplicate_record_ids_cannot_hide_missing_data():
    raw = page(label(), pageSize=1, pages=2, totalSize=2)
    with pytest.raises(ValueError, match="duplicate page"):
        project(raw, raw)
    with pytest.raises(ValueError, match="pagination changed"):
        project(raw, page(label(), currentPage=2, pageSize=1, pages=3, totalSize=3))
    with pytest.raises(ValueError, match="duplicate recordNumber"):
        project(raw, page(label(), currentPage=2, pageSize=1, pages=2, totalSize=2))
    with pytest.raises(ValueError, match="duplicate JSON key"):
        project(b'{"result":400,' + page(label())[1:])
    with pytest.raises(ValueError, match="unsuccessful"):
        project(page(label()).replace(b'"result": 200', b'"result": 500'))


@pytest.mark.parametrize("bad", [
    {"energyType": "6"}, {"reportStatus": None}, {"synthesisFuelConsumption": "1.5"},
    {"enableDate": "2026-02-29"}, {"enableDate": "2026-12-01"}, {"vehicleBrand": "甲"},
    {"drivingRange": None, "electricDrivingRange": "460"}, {"electricEnergyConsumption": "11.0/13.0"},
    {"driveMotorPeakPower": "110+230"}, {"completeVehicleQuality": "2400"}, {"announcementBatch": None},
    {"usualName": "未知"}, {"recordNumber": ""}, {"maximumTotalDesignMass": 2200},
])
def test_inconsistent_published_records_cannot_silently_disappear(bad):
    with pytest.raises(ValueError):
        project(page(label(), label("GD20260501220013342", **bad)))


def test_cli_writes_only_the_complete_projection_on_success(tmp_path):
    script = Path(__file__).resolve().parents[1] / "scripts/build_energy_labels.py"
    first, second = tmp_path / "first=01.json", tmp_path / "second.json"
    first.write_bytes(page(label()))
    second.write_bytes(page(label("GD20260501220013342", vehicleModel=MODEL + "A")))
    command = [sys.executable, "-I", "-B", str(script), "--observed-on", OBSERVED,
               "--model", f"{MODEL}A={second}", "--model", f"{MODEL}={first}"]
    result = subprocess.run(command, cwd=tmp_path, capture_output=True, check=True)
    assert [r["model"] for r in json.loads(result.stdout)["records"]] == [MODEL, MODEL + "A"]
    assert set(tmp_path.iterdir()) == {first, second}
    failed = subprocess.run(command[:-1] + [f"{MODEL}={second}"], cwd=tmp_path, capture_output=True)
    assert failed.returncode and not failed.stdout
