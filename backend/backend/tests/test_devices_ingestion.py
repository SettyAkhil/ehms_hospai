"""Unit and integration tests for automated medical device ingestion and registry."""
import os
import pytest

from modules.devices.normalizers import (
    normalize_fhir_bundle,
    normalize_vitals_payload,
    parse_hl7_oru_r01,
)
from modules.devices.store import (
    create_device,
    delete_device,
    list_dead_letters,
    list_device_readings,
    list_devices,
)


def test_normalize_vitals_and_critical_alerts():
    norm, ext_id, alerts = normalize_vitals_payload(
        {"bp": "185/110", "pulse": 142, "spo2": 86, "temperature": 38.2, "external_reading_id": "R-100"}
    )
    assert ext_id == "R-100"
    assert norm["pulse"] == 142
    codes = {a["code"] for a in alerts}
    assert {"CRITICAL_PULSE", "HYPOXIA_SPO2", "CRITICAL_BP"}.issubset(codes)


def test_normalize_vitals_rejects_impossible_values():
    with pytest.raises(ValueError):
        normalize_vitals_payload({"pulse": 999})
    with pytest.raises(ValueError):
        normalize_vitals_payload({"spo2": 150})
    with pytest.raises(ValueError):
        normalize_vitals_payload({})


def test_parse_hl7_oru_r01():
    hl7 = "\r".join([
        "MSH|^~\\&|PHILIPS|ICU|HOSPAI|HOSP|202612081000||ORU^R01|MSG9001|P|2.5",
        "PID|1||PAT-999||Doe^John",
        "OBX|1|NM|8867-4^Heart rate^LN||78|/min|||||F",
        "OBX|2|NM|59408-5^SpO2^LN||98|%|||||F",
    ])
    norm, ext_id, alerts = parse_hl7_oru_r01(hl7)
    assert ext_id == "MSG9001"
    assert norm["patient_id"] == "PAT-999"
    assert norm["pulse"] == 78
    assert norm["spo2"] == 98
    assert alerts == []


def test_normalize_fhir_bundle():
    bundle = {
        "resourceType": "Bundle",
        "id": "FHIR-B-1",
        "entry": [
            {
                "resource": {
                    "resourceType": "Observation",
                    "subject": {"reference": "Patient/PAT-555"},
                    "code": {"coding": [{"code": "8867-4", "display": "Heart rate"}]},
                    "valueQuantity": {"value": 88, "unit": "beats/min"},
                }
            },
            {
                "resource": {
                    "resourceType": "Observation",
                    "subject": {"reference": "Patient/PAT-555"},
                    "code": {"coding": [{"code": "59408-5", "display": "Oxygen saturation"}]},
                    "valueQuantity": {"value": 87, "unit": "%"},
                }
            },
        ],
    }
    norm, ext_id, alerts = normalize_fhir_bundle(bundle)
    assert ext_id == "FHIR-B-1"
    assert norm["patient_id"] == "PAT-555"
    assert norm["pulse"] == 88
    assert norm["spo2"] == 87
    assert any(a["code"] == "HYPOXIA_SPO2" for a in alerts)


def test_device_ingest_routes_auth_dedup_and_dead_letter(hospital_one):
    if not os.getenv("DATABASE_URL"):
        pytest.skip("DATABASE_URL not set")
    from app import app

    dev, token = create_device(
        1,
        {
            "device_name": "Pytest ICU Monitor",
            "device_type": "vitals_monitor",
            "protocol": "hl7_v2",
            "ward_or_dept": "ICU",
            "mapped_bed_id": "ICU-99",
        },
    )
    try:
        listed = list_devices(1)
        assert any(d["id"] == dev["id"] and "api_key_hash" not in d for d in listed)

        client = app.test_client()

        # Unauthorized without valid token
        unauth = client.post("/api/devices/ingest/vitals", json={"pulse": 72})
        assert unauth.status_code == 401

        # First valid vitals ingest -> 201
        r1 = client.post(
            "/api/devices/ingest/vitals",
            headers={"X-Device-Token": token},
            json={"pulse": 75, "spo2": 99, "external_reading_id": f"TEST-DEDUP-{dev['id']}"},
        )
        assert r1.status_code == 201
        assert r1.get_json()["inserted"] is True

        # Duplicate external_reading_id -> 200 idempotent
        r2 = client.post(
            "/api/devices/ingest/vitals",
            headers={"X-Device-Token": token},
            json={"pulse": 75, "spo2": 99, "external_reading_id": f"TEST-DEDUP-{dev['id']}"},
        )
        assert r2.status_code == 200
        assert r2.get_json()["duplicate"] is True

        # Malformed payload -> 422 + dead-letter
        bad = client.post(
            "/api/devices/ingest/vitals",
            headers={"X-Device-Token": token},
            json={"pulse": 999},
        )
        assert bad.status_code == 422
        assert any(dl["device_id"] == dev["id"] for dl in list_dead_letters(1, limit=20))
        assert any(rd["device_id"] == dev["id"] for rd in list_device_readings(1, limit=20))
    finally:
        delete_device(dev["id"], 1)
