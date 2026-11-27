import pytest


@pytest.fixture
def client(monkeypatch):
    import modules.er.routes as er_routes
    import modules.beds.routes as beds_routes
    import modules.icu.routes as icu_routes
    import modules.insurance.routes as ins_routes
    from app import app

    monkeypatch.setattr(
        "shared.session_auth.get_session_user",
        lambda token=None: {
            "username": "clinician1",
            "role_key": "admin",
            "hospital_id": 1,
            "permissions": [
                "er.read",
                "er.treatment.write",
                "beds.read",
                "beds.write",
                "patients.read",
                "billing.read",
            ],
        },
    )
    monkeypatch.setattr(er_routes, "log_audit_event", lambda *a, **kw: None)
    monkeypatch.setattr(beds_routes, "log_audit_event", lambda *a, **kw: None)
    class _FakeCursor:
        def execute(self, *a, **kw): pass
        def fetchone(self): return {"patient_id": "UMR-1"}
    class _FakeConn:
        def __enter__(self): return self
        def __exit__(self, *a): return False
        def cursor(self): return _FakeCursor()
    monkeypatch.setattr("utils.database.get_connection", lambda: _FakeConn())
    app.config["TESTING"] = True
    return app.test_client(), er_routes, beds_routes, icu_routes, ins_routes


def test_er_track_board_and_stat_escalation(client, monkeypatch):
    test_client, er_routes, _, _, _ = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(
        "utils.database.get_er_track_board",
        lambda hospital_id=None: [{"id": 7, "triage_category": "red", "elapsed_minutes": 5, "triage_sla_minutes": 0, "sla_breached": True}],
    )
    monkeypatch.setattr(
        "utils.database.escalate_er_visit_stat",
        lambda hid, vid, reason=None, actor=None: {"id": vid, "stat_escalated": 1},
    )
    monkeypatch.setattr(er_routes, "add_er_clinical_note", lambda *a, **kw: None)

    board = test_client.get("/api/er/track-board", headers=headers)
    assert board.status_code == 200
    assert board.get_json()["visits"][0]["sla_breached"] is True

    esc = test_client.post("/api/er/visits/7/stat-escalate", json={"reason": "Code blue"}, headers=headers)
    assert esc.status_code == 200
    assert esc.get_json()["status"] == "escalated"


def test_beds_billing_gate_icu_timeline_and_tpa_coverage(client, monkeypatch):
    test_client, _, beds_routes, _, _ = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(beds_routes, "get_discharge_checklist", lambda hid, bid: {"total_due": 1500.0})
    monkeypatch.setattr(beds_routes, "release_bed", lambda *a, **kw: {"released": True})
    monkeypatch.setattr("modules.patient360.service.enroll_from_discharge", lambda *a, **kw: None)

    blocked = test_client.post("/api/beds/3/release", json={}, headers=headers)
    assert blocked.status_code == 409
    assert blocked.get_json()["error"] == "billing_due"

    allowed = test_client.post("/api/beds/3/release", json={"discharge_override_reason": "Cashier closed"}, headers=headers)
    assert allowed.status_code == 200

    monkeypatch.setattr(
        "utils.database.get_icu_unified_timeline",
        lambda pid, hospital_id=None: [{"source": "flowsheet", "event_type": "Daily Flowsheet", "timestamp": "2026-11-27T09:00:00Z"}],
    )
    icu_tl = test_client.get("/api/icu/UMR-1/timeline", headers=headers)
    assert icu_tl.status_code == 200
    assert len(icu_tl.get_json()["events"]) == 1

    cov = test_client.post(
        "/api/insurance/check-coverage",
        json={
            "patient_id": "UMR-1",
            "policy": {"insurerName": "Star Health", "policyNo": "P-1", "copayPercent": 20, "remainingLimit": 5000},
            "items": [{"description": "MRI Brain", "category": "Radiology", "total": 1000}],
        },
        headers=headers,
    )
    assert cov.status_code == 200
    data = cov.get_json()
    assert data["covered"] is True
    assert data["insurance_covered"] == 800.0
    assert data["patient_payable"] == 200.0
