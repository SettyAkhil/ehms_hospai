import pytest


@pytest.fixture
def client(monkeypatch):
    import modules.op.routes as op_routes
    from app import app

    monkeypatch.setattr(
        "shared.session_auth.get_session_user",
        lambda token=None: {
            "username": "dr.mehta",
            "role_key": "doctor",
            "hospital_id": 1,
            "permissions": ["patients.read", "patients.clinical.write"],
        },
    )
    monkeypatch.setattr(op_routes, "log_audit_event", lambda *a, **kw: None)
    app.config["TESTING"] = True
    return app.test_client(), op_routes


def test_consultation_put_and_get_and_smartrx_gate(client, monkeypatch):
    test_client, op_routes = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(
        op_routes,
        "save_op_consultation",
        lambda appointment_id, data, hospital_id=None: (
            "smartrx_ack_required"
            if data.get("smartrx_unacknowledged_criticals")
            else {"status": "ok", "consultation_id": 11, "prescription_id": 22}
        ),
    )
    monkeypatch.setattr(
        op_routes,
        "get_op_consultation",
        lambda appointment_id, hospital_id=None: {
            "appointment_id": appointment_id,
            "clinical_note": {"diagnosis": "Viral Fever"},
            "prescriptions": [{"id": 22}],
        },
    )

    blocked = test_client.put(
        "/api/op/visits/501/consultation",
        json={"diagnosis": "Viral Fever", "medicines": [{"name": "Warfarin"}], "smartrx_unacknowledged_criticals": ["C1"]},
        headers=headers,
    )
    assert blocked.status_code == 409
    assert blocked.get_json()["error"] == "smartrx_ack_required"

    ok = test_client.put(
        "/api/op/visits/501/consultation",
        json={"diagnosis": "Viral Fever", "soap": {"assessment": "Viral Fever"}, "medicines": [{"name": "Paracetamol"}]},
        headers=headers,
    )
    assert ok.status_code == 200
    body = ok.get_json()
    assert body["consultation_id"] == 11
    assert body["prescription_id"] == 22

    fetched = test_client.get("/api/op/visits/501/consultation", headers=headers)
    assert fetched.status_code == 200
    assert fetched.get_json()["prescriptions"][0]["id"] == 22


def test_doctor_can_set_admit_disposition_with_concern_doctor(client, monkeypatch):
    test_client, op_routes = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(
        op_routes,
        "set_op_further_action",
        lambda appointment_id, action, notes=None, hospital_id=None, actor=None, details=None: (
            "concern_doctor_required"
            if action == "admit" and not (details or {}).get("concern_doctor")
            else {"status": "ok", "further_action": action, "disposition": details}
        ),
    )

    bad = test_client.post("/api/op/visits/501/further-action", json={"action": "admit"}, headers=headers)
    assert bad.status_code == 422

    good = test_client.post(
        "/api/op/visits/501/further-action",
        json={"action": "admit", "concern_doctor": "Dr. Rao", "bed_request": {"ward": "ICU"}},
        headers=headers,
    )
    assert good.status_code == 200
    assert good.get_json()["further_action"] == "admit"
