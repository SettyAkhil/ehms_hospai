import pytest


@pytest.fixture
def client(monkeypatch):
    import modules.op.routes as op_routes
    import modules.pharmacy.routes as rx_routes
    from app import app

    monkeypatch.setattr(
        "shared.session_auth.get_session_user",
        lambda token=None: {
            "username": "clinician1",
            "role_key": "doctor",
            "hospital_id": 1,
            "permissions": [
                "patients.read",
                "patients.clinical.write",
                "lab.orders.write",
                "pharmacy.prescriptions.write",
            ],
        },
    )
    monkeypatch.setattr(op_routes, "log_audit_event", lambda *a, **kw: None)
    app.config["TESTING"] = True
    return app.test_client(), op_routes, rx_routes


def test_lab_and_radiology_orders_and_specimen_payment_gate(client, monkeypatch):
    test_client, op_routes, _ = client
    headers = {"Authorization": "Bearer test-token"}

    monkeypatch.setattr(
        op_routes,
        "create_op_diagnostic_orders",
        lambda appointment_id, orders, hospital_id=None, actor=None: {
            "order_ids": [101, 102],
            "invoice_id": 9,
            "invoice_no": "INV-OP-00009",
        },
    )
    monkeypatch.setattr(
        op_routes,
        "record_lab_specimen",
        lambda appointment_id, order_id, specimen_id, specimen_type=None, hospital_id=None, actor=None: (
            "payment_pending" if specimen_id == "UNPAID" else "ok"
        ),
    )

    created = test_client.post(
        "/api/op/visits/501/orders",
        json={
            "orders": [
                {"test_name": "CBC", "order_type": "lab", "amount": 350},
                {"test_name": "Chest X-Ray", "order_type": "radiology", "modality": "X-Ray", "amount": 600},
            ]
        },
        headers=headers,
    )
    assert created.status_code == 201
    assert created.get_json()["invoice_no"] == "INV-OP-00009"

    blocked = test_client.post(
        "/api/op/visits/501/orders/101/specimen",
        json={"specimen_id": "UNPAID", "specimen_type": "Blood"},
        headers=headers,
    )
    assert blocked.status_code == 409
    assert blocked.get_json()["error"] == "payment_pending"

    ok = test_client.post(
        "/api/op/visits/501/orders/101/specimen",
        json={"specimen_id": "SPEC-101", "specimen_type": "Blood"},
        headers=headers,
    )
    assert ok.status_code == 200
    assert ok.get_json()["specimen_id"] == "SPEC-101"


def test_pharmacy_verify_uhid_check_payment_gate_and_batch_expiry(client, monkeypatch):
    test_client, _, _ = client
    headers = {"Authorization": "Bearer test-token"}
    import utils.database as db_mod

    presc_state = {
        "id": 77,
        "hospital_id": 1,
        "patient_id": "UMR-1001",
        "appointment_id": 501,
        "invoice_id": 9,
        "status": "pending",
        "medicines_json": '[{"name":"Amoxicillin","quantity":10,"unit_price":12}]',
    }
    monkeypatch.setattr(db_mod, "get_pharmacy_prescription", lambda hid, pid: presc_state)
    monkeypatch.setattr(db_mod, "add_visit_charge_to_invoice", lambda *a, **kw: {"invoice_id": 9, "invoice_no": "INV-OP-00009", "added_total": 120, "due_amount": 120})
    monkeypatch.setattr(db_mod, "verify_pharmacy_prescription", lambda *a, **kw: True)
    monkeypatch.setattr(db_mod, "get_sellable_stock", lambda hid, name: 50)
    monkeypatch.setattr(db_mod, "create_pharmacy_sale", lambda *a, **kw: 1)
    monkeypatch.setattr(db_mod, "fulfill_pharmacy_prescription", lambda *a, **kw: None)

    verified = test_client.post(
        "/api/pharmacy/prescriptions/77/verify",
        json={"medicines": [{"name": "Amoxicillin", "quantity": 10, "unit_price": 12}]},
        headers=headers,
    )
    assert verified.status_code == 200
    assert verified.get_json()["invoice_no"] == "INV-OP-00009"

    # Missing UHID/barcode
    no_uhid = test_client.post("/api/pharmacy/prescriptions/77/fulfill", json={}, headers=headers)
    assert no_uhid.status_code == 422

    # Wrong UHID/barcode
    bad_uhid = test_client.post("/api/pharmacy/prescriptions/77/fulfill", json={"patient_check": "UMR-9999"}, headers=headers)
    assert bad_uhid.status_code == 409
    assert bad_uhid.get_json()["error"] == "patient_mismatch"

    # Unpaid visit invoice -> blocked by payment gate
    monkeypatch.setattr(db_mod, "is_visit_invoice_paid", lambda **kw: (False, 120.0))
    unpaid = test_client.post("/api/pharmacy/prescriptions/77/fulfill", json={"patient_check": "UMR-1001"}, headers=headers)
    assert unpaid.status_code == 409
    assert unpaid.get_json()["error"] == "payment_pending"

    # Paid, but expired batch -> blocked
    monkeypatch.setattr(db_mod, "is_visit_invoice_paid", lambda **kw: (True, 0.0))
    expired = test_client.post(
        "/api/pharmacy/prescriptions/77/fulfill",
        json={
            "patient_check": "UMR-1001",
            "medicines": [{"name": "Amoxicillin", "quantity": 10, "unit_price": 12, "batch_no": "B1", "expiry_date": "2020-01-01"}],
        },
        headers=headers,
    )
    assert expired.status_code == 409
    assert expired.get_json()["error"] == "expired_batch"

    # Paid + valid UHID + unexpired batch -> succeeds
    ok = test_client.post(
        "/api/pharmacy/prescriptions/77/fulfill",
        json={
            "patient_check": "UMR-1001",
            "medicines": [{"name": "Amoxicillin", "quantity": 10, "unit_price": 12, "batch_no": "B2", "expiry_date": "2028-12-31"}],
        },
        headers=headers,
    )
    assert ok.status_code == 200
    assert ok.get_json()["dispensed_batches"][0]["batch_no"] == "B2"
