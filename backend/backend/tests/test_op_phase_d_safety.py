import json
import pytest


@pytest.fixture
def client(monkeypatch):
    import modules.clinical.routes as clin_routes
    import modules.ot.routes as ot_routes
    import modules.icu.routes as icu_routes
    from app import app

    monkeypatch.setattr(
        "shared.session_auth.get_session_user",
        lambda token=None: {
            "username": "dr.rao",
            "role_key": "doctor",
            "hospital_id": 1,
            "permissions": ["patients.read", "patients.clinical.write"],
        },
    )
    monkeypatch.setattr(clin_routes, "log_audit_event", lambda *a, **kw: None)
    monkeypatch.setattr(ot_routes, "log_audit_event", lambda *a, **kw: None)
    monkeypatch.setattr(icu_routes, "log_audit_event", lambda *a, **kw: None)
    class _FakeCursor:
        def execute(self, *a, **kw): pass
        def fetchone(self): return {"patient_id": "UMR-1"}
    class _FakeConn:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def cursor(self): return _FakeCursor()
    monkeypatch.setattr("utils.database.get_connection", lambda: _FakeConn())
    app.config["TESTING"] = True
    return app.test_client(), clin_routes, ot_routes, icu_routes


def test_safety_config_alerts_and_patient_timeline(client, monkeypatch):
    test_client, clin_routes, _, _ = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(
        clin_routes,
        "get_safety_gate_config",
        lambda: {"critical_lab_ack_minutes": 30, "news2_alert_threshold": 5, "news2_critical_threshold": 7, "icu_stepdown_max_news2": 4},
    )
    monkeypatch.setattr(
        clin_routes,
        "create_safety_alert",
        lambda pid, data, actor=None: {"id": 12, "patient_id": pid, "alert_type": data["alert_type"], "status": "open"},
    )
    monkeypatch.setattr(
        clin_routes,
        "acknowledge_safety_alert",
        lambda aid, actor=None, note=None: {"id": aid, "status": "acknowledged", "ack_note": note},
    )
    monkeypatch.setattr(
        clin_routes,
        "get_patient_unified_timeline",
        lambda pid: [{"id": "alert-12", "source": "safety", "event_type": "Safety Alert (acknowledged)", "description": "K+ 6.8"}],
    )

    cfg = test_client.get("/api/clinical/safety-config", headers=headers)
    assert cfg.status_code == 200
    assert cfg.get_json()["config"]["critical_lab_ack_minutes"] == 30

    created = test_client.post(
        "/api/clinical/UMR-1/safety-alerts",
        json={"alert_type": "critical_lab", "title": "K+ 6.8"},
        headers=headers,
    )
    assert created.status_code == 201

    acked = test_client.post(
        "/api/clinical/safety-alerts/12/acknowledge",
        json={"note": "Notified ICU team"},
        headers=headers,
    )
    assert acked.status_code == 200
    assert acked.get_json()["alert"]["status"] == "acknowledged"

    tl = test_client.get("/api/clinical/UMR-1/timeline", headers=headers)
    assert tl.status_code == 200
    assert len(tl.get_json()["events"]) == 1


def test_ot_who_and_pac_gates_and_icu_step_down_gate(client, monkeypatch):
    test_client, _, ot_routes, icu_routes = client
    headers = {"Authorization": "Bearer test-token"}

    case_row = {
        "id": 44,
        "patient_id": "UMR-1",
        "status": "PAC Pending",
        "booklet": json.dumps({"pac": {"clearanceStatus": "Pending"}, "whoChecklist": {}}),
    }
    monkeypatch.setattr(ot_routes, "get_ot_case", lambda cid: case_row)
    monkeypatch.setattr(ot_routes, "update_ot_case_status", lambda cid, st: {**case_row, "status": st})
    monkeypatch.setattr(ot_routes, "_case_dict", lambda row: row)

    # Pre-Op Holding blocked without PAC clearance
    r1 = test_client.patch("/api/ot/cases/44/status", json={"status": "Pre-Op Holding"}, headers=headers)
    assert r1.status_code == 409

    # In Surgery blocked when PAC cleared but WHO Sign-In/Time-Out missing
    case_row["booklet"] = json.dumps({"pac": {"clearanceStatus": "Cleared"}, "whoChecklist": {}})
    r2 = test_client.patch("/api/ot/cases/44/status", json={"status": "In Surgery"}, headers=headers)
    assert r2.status_code == 409

    # In Surgery allowed when PAC cleared + WHO Sign-In & Time-Out signed
    case_row["booklet"] = json.dumps({
        "pac": {"clearanceStatus": "Cleared"},
        "whoChecklist": {"signIn": {"signedByNurse": "Nurse A"}, "timeOut": {"signedBySurgeon": "Dr. B"}},
    })
    r3 = test_client.patch("/api/ot/cases/44/status", json={"status": "In Surgery"}, headers=headers)
    assert r3.status_code == 200

    # ICU step-down gate
    monkeypatch.setattr(
        icu_routes,
        "evaluate_icu_step_down",
        lambda pid, payload, hospital_id=None, actor=None: (
            {"cleared": False, "reasons": ["NEWS2 score 6 exceeds step-down limit (4)"]}
            if (payload.get("news2_score") or 0) > 4
            else {"cleared": True, "patient_id": pid, "target_ward": payload["target_ward"]}
        ),
    )
    sd_bad = test_client.post("/api/icu/UMR-1/step-down", json={"target_ward": "Ward A", "news2_score": 6}, headers=headers)
    assert sd_bad.status_code == 409
    sd_ok = test_client.post("/api/icu/UMR-1/step-down", json={"target_ward": "Ward A", "news2_score": 2}, headers=headers)
    assert sd_ok.status_code == 200
    assert sd_ok.get_json()["status"] == "cleared"
