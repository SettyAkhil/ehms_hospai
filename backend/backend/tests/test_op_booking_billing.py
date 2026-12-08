"""Booking a doctor for an OP visit raises the consultation invoice on the server, for the front desk as well as for admins."""
import random

import pytest

from test_smartrx_api import authed, client, db  # noqa: F401  (fixtures)
from utils.database import get_connection, register_op_visit

pytestmark = pytest.mark.usefixtures("hospital_one")   # these call the data layer directly, as a request for hospital 1 would

FRONT_DESK = ["patients.read", "patients.registration.write", "patients.appointments.write", "billing.read", "billing.invoices.write"]
NURSE = ["patients.read"]


def as_user(monkeypatch, perms):
    import shared.session_auth as sa
    user = {"id": "bk-1", "username": "bk.desk", "name": "Desk", "hospital_id": 1, "permissions": perms}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)


@pytest.fixture
def visit(monkeypatch):
    import services.doctor_availability_service as das
    monkeypatch.setattr(das, "is_doctor_eligible_for_assignment",
                        lambda name, department=None, hospital_id=None: (True, "Eligible", {"doctor_name": name, "department": department or "General Medicine"}))
    made = register_op_visit(patient_data={"first_name": "Book", "last_name": "Test", "age": 30, "gender": "Male", "phone": f"90{random.randint(10000000, 99999999)}"},
                             appointment_data={"department": "General Medicine", "visit_type": "OP", "created_by": "bk.desk"}, hospital_id=1)
    yield made
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE appointment_id = %s)", (made["appointment_id"],))
        cur.execute("DELETE FROM invoices WHERE appointment_id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM op_timeline WHERE appointment_id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM appointments WHERE id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM encounters WHERE id = %s", (made["encounter_id"],))
        cur.execute("DELETE FROM patients WHERE patient_id = %s", (made["patient_id"],))
        conn.commit()


def invoices(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT id, total_amount, paid_amount, due_amount, payment_status, patient_id FROM invoices WHERE appointment_id = %s", (appointment_id,))
        return cur.fetchall()


def assign(client, appointment_id, **body):
    return authed(client).post(f"/api/op/visits/{appointment_id}/assign", json={"doctor_name": "Dr Test", **body})


def test_booking_a_doctor_raises_an_unpaid_consultation_invoice(client, monkeypatch, visit):
    as_user(monkeypatch, FRONT_DESK)
    assert invoices(visit["appointment_id"]) == []                       # registration alone bills nothing
    res = assign(client, visit["appointment_id"], consultation_fee=500, registration_fee=100)
    assert res.status_code == 200, res.get_json()
    rows = invoices(visit["appointment_id"])
    assert len(rows) == 1
    _, total, paid, due, status, patient = rows[0]
    assert (float(total), float(paid), float(due), status, patient) == (600.0, 0.0, 600.0, "due", visit["patient_id"])


def test_assigning_again_does_not_bill_twice(client, monkeypatch, visit):
    as_user(monkeypatch, FRONT_DESK)
    assert assign(client, visit["appointment_id"], consultation_fee=500).status_code == 200
    assert assign(client, visit["appointment_id"], consultation_fee=500).status_code == 200
    assert len(invoices(visit["appointment_id"])) == 1


def test_no_fee_means_no_invoice_not_a_zero_invoice(client, monkeypatch, visit):
    as_user(monkeypatch, FRONT_DESK)
    assert assign(client, visit["appointment_id"]).status_code == 200
    assert invoices(visit["appointment_id"]) == []


def test_nonsense_fees_are_not_trusted(client, monkeypatch, visit):
    as_user(monkeypatch, FRONT_DESK)
    assert assign(client, visit["appointment_id"], consultation_fee="abc", registration_fee=-50).status_code == 200
    assert invoices(visit["appointment_id"]) == []


def test_staff_without_booking_rights_cannot_assign(client, monkeypatch, visit):
    as_user(monkeypatch, NURSE)
    assert assign(client, visit["appointment_id"], consultation_fee=500).status_code == 403
    assert invoices(visit["appointment_id"]) == []


def test_the_front_desk_can_register_a_visit_on_the_server(client, monkeypatch):
    as_user(monkeypatch, FRONT_DESK)
    res = authed(client).post("/api/op/visits", json={"patient": {"first_name": "Desk", "last_name": "Reg", "age": 22, "gender": "Female", "phone": f"91{random.randint(10000000, 99999999)}"},
                                                      "appointment": {"department": "General Medicine", "visit_type": "OP"}})
    assert res.status_code == 201, res.get_json()
    made = res.get_json()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM op_timeline WHERE appointment_id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM appointments WHERE id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM encounters WHERE id = %s", (made["encounter_id"],))
        cur.execute("DELETE FROM patients WHERE patient_id = %s", (made["patient_id"],))
        conn.commit()
