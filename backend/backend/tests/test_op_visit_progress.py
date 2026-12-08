"""The server records each step of an OP visit (vitals, called, consulting, done), refuses steps out of order, and lets nurses and doctors do theirs."""
import random

import pytest

from test_smartrx_api import authed, client, db  # noqa: F401  (fixtures)
from utils.database import get_connection, register_op_visit

pytestmark = pytest.mark.usefixtures("hospital_one")   # these call the data layer directly, as a request for hospital 1 would

DESK = ["patients.read", "patients.registration.write", "patients.appointments.write", "billing.read", "billing.invoices.write", "op.read", "op.schedules.write"]
NURSE = ["patients.read", "op.read", "patients.clinical.write"]      # no op.schedules.write: this is what a ward nurse or doctor holds
VISITOR = ["patients.read", "op.read"]


def as_user(monkeypatch, perms):
    import shared.session_auth as sa
    user = {"id": "pr-1", "username": "pr.user", "name": "User", "hospital_id": 1, "permissions": perms}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)


@pytest.fixture
def visit(monkeypatch):
    import services.doctor_availability_service as das
    monkeypatch.setattr(das, "is_doctor_eligible_for_assignment",
                        lambda name, department=None, hospital_id=None: (True, "Eligible", {"doctor_name": name, "department": department or "General Medicine"}))
    made = register_op_visit(patient_data={"first_name": "Step", "last_name": "Test", "age": 30, "gender": "Male", "phone": f"93{random.randint(10000000, 99999999)}"},
                             appointment_data={"department": "General Medicine", "visit_type": "OP", "created_by": "pr.user"}, hospital_id=1)
    yield made
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM invoice_payments WHERE invoice_id IN (SELECT id FROM invoices WHERE appointment_id = %s)", (made["appointment_id"],))
        cur.execute("DELETE FROM invoice_items WHERE invoice_id IN (SELECT id FROM invoices WHERE appointment_id = %s)", (made["appointment_id"],))
        cur.execute("DELETE FROM invoices WHERE appointment_id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM patient_vitals WHERE encounter_id = %s", (made["encounter_id"],))
        cur.execute("DELETE FROM op_timeline WHERE appointment_id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM appointments WHERE id = %s", (made["appointment_id"],))
        cur.execute("DELETE FROM encounters WHERE id = %s", (made["encounter_id"],))
        cur.execute("DELETE FROM patients WHERE patient_id = %s", (made["patient_id"],))
        conn.commit()


def step(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT op_status, status, called_at, called_by FROM appointments WHERE id = %s", (appointment_id,))
        return cur.fetchone()


def events(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT event_name FROM op_timeline WHERE appointment_id = %s ORDER BY id", (appointment_id,))
        return [r[0] for r in cur.fetchall()]


def book_and_pay(client, monkeypatch, appointment_id, fee=500):
    as_user(monkeypatch, DESK)
    assert authed(client).post(f"/api/op/visits/{appointment_id}/assign", json={"doctor_name": "Dr Test", "consultation_fee": fee}).status_code == 200
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT id FROM invoices WHERE appointment_id = %s", (appointment_id,))
        inv = cur.fetchone()[0]
    assert authed(client).post(f"/api/billing/invoices/{inv}/payments", json={"amount": fee, "payment_mode": "cash"}).status_code == 200


def post(client, appointment_id, what, **body):
    return authed(client).post(f"/api/op/visits/{appointment_id}/{what}", json=body)


# ------------------------------------------------------------------ the journey, one step at a time ---------------------

def test_the_server_follows_a_visit_from_payment_to_completion(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    book_and_pay(client, monkeypatch, aid)
    assert step(aid)[0] == "paid"

    as_user(monkeypatch, NURSE)                                                   # a nurse, with clinical rights only
    assert post(client, aid, "vitals", pulse=80, bp="120/80").status_code == 201
    assert step(aid)[0] == "vitals_done"

    assert post(client, aid, "call").status_code == 200
    called = step(aid)
    assert called[0] == "called" and called[2] is not None and called[3] == "pr.user"

    assert post(client, aid, "status", status="in_consultation").status_code == 200
    assert step(aid)[0] == "in_consultation"
    assert post(client, aid, "status", status="completed").status_code == 200
    assert step(aid)[0] == "consultation_completed"

    names = events(aid)
    for expected in ("Consultation Bill Paid", "Vitals Recorded", "Called To Doctor", "Status: In Consultation", "Status: Completed"):
        assert expected in names, names
    assert names.index("Consultation Bill Paid") < names.index("Vitals Recorded") < names.index("Called To Doctor") < names.index("Status: In Consultation")


def test_calling_a_visit_twice_is_harmless(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    book_and_pay(client, monkeypatch, aid)
    assert post(client, aid, "call").status_code == 200
    assert post(client, aid, "call").status_code == 200
    assert events(aid).count("Called To Doctor") == 1


# ------------------------------------------------------------------ out of order is refused ----------------------------

def test_an_unpaid_visit_cannot_be_called_through(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    as_user(monkeypatch, DESK)
    authed(client).post(f"/api/op/visits/{aid}/assign", json={"doctor_name": "Dr Test", "consultation_fee": 500})
    res = post(client, aid, "call")
    assert res.status_code == 409 and res.get_json()["error"] == "payment_pending"
    assert step(aid)[0] == "awaiting_payment"


def test_a_visit_that_was_never_booked_cannot_be_called(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    with get_connection() as conn:                                   # registration may auto-pick a doctor; this visit has none
        cur = conn.cursor()
        cur.execute("UPDATE appointments SET doctor_name = NULL, status = 'scheduled', op_status = 'queued' WHERE id = %s", (visit["appointment_id"],))
        conn.commit()
    assert post(client, visit["appointment_id"], "call").status_code == 409


def test_a_finished_visit_cannot_be_called_again(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    book_and_pay(client, monkeypatch, aid)
    post(client, aid, "status", status="in_consultation")
    post(client, aid, "status", status="completed")
    assert post(client, aid, "call").status_code == 409
    assert step(aid)[0] == "consultation_completed"


def test_calling_an_unknown_visit_is_a_404(client, monkeypatch):
    as_user(monkeypatch, DESK)
    assert post(client, 99999999, "call").status_code == 404


# ------------------------------------------------------------------ who may do what -------------------------------------

def test_staff_with_no_clinical_or_booking_rights_cannot_move_a_visit(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    book_and_pay(client, monkeypatch, aid)
    as_user(monkeypatch, VISITOR)
    assert post(client, aid, "call").status_code == 403
    assert post(client, aid, "vitals", pulse=80).status_code == 403
    assert post(client, aid, "status", status="in_consultation").status_code == 403
    assert step(aid)[0] == "paid"


def test_the_front_desk_can_call_a_paid_visit_through(client, monkeypatch, visit):
    aid = visit["appointment_id"]
    book_and_pay(client, monkeypatch, aid)
    as_user(monkeypatch, ["patients.read", "op.read", "patients.appointments.write"])
    assert post(client, aid, "call").status_code == 200
