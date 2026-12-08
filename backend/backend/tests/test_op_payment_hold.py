"""A booked OP visit stays at reception until its consultation bill is paid (or an authorised person releases it with a reason)."""
import random

import pytest

from test_smartrx_api import authed, client, db  # noqa: F401  (fixtures)
from utils.database import get_connection, register_op_visit

pytestmark = pytest.mark.usefixtures("hospital_one")   # these call the data layer directly, as a request for hospital 1 would

DESK = ["patients.read", "patients.registration.write", "patients.appointments.write", "billing.read", "billing.invoices.write",
        "op.read", "op.schedules.write"]
NO_BILLING = ["patients.read", "op.read", "op.schedules.write"]


def as_user(monkeypatch, perms):
    import shared.session_auth as sa
    user = {"id": "ph-1", "username": "ph.desk", "name": "Desk", "hospital_id": 1, "permissions": perms}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)


@pytest.fixture
def visit(monkeypatch):
    import services.doctor_availability_service as das
    monkeypatch.setattr(das, "is_doctor_eligible_for_assignment",
                        lambda name, department=None, hospital_id=None: (True, "Eligible", {"doctor_name": name, "department": department or "General Medicine"}))
    made = register_op_visit(patient_data={"first_name": "Hold", "last_name": "Test", "age": 30, "gender": "Male", "phone": f"92{random.randint(10000000, 99999999)}"},
                             appointment_data={"department": "General Medicine", "visit_type": "OP", "created_by": "ph.desk"}, hospital_id=1)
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


def row(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT payment_hold, op_status, payment_hold_released_by, payment_hold_release_reason FROM appointments WHERE id = %s", (appointment_id,))
        return cur.fetchone()


def events(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT event_name FROM op_timeline WHERE appointment_id = %s ORDER BY id", (appointment_id,))
        return [r[0] for r in cur.fetchall()]


def book(client, appointment_id, **body):
    return authed(client).post(f"/api/op/visits/{appointment_id}/assign", json={"doctor_name": "Dr Test", **body})


def invoice_id(appointment_id):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT id FROM invoices WHERE appointment_id = %s", (appointment_id,))
        return cur.fetchone()[0]


def pay(client, appointment_id, amount):
    return authed(client).post(f"/api/billing/invoices/{invoice_id(appointment_id)}/payments", json={"amount": amount, "payment_mode": "cash"})


def status(client, appointment_id, to):
    return authed(client).post(f"/api/op/visits/{appointment_id}/status", json={"status": to})


# ------------------------------------------------------------------ the hold is set -------------------------------------

def test_booking_with_a_fee_holds_the_visit_and_the_queue_says_so(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    assert book(client, visit["appointment_id"], consultation_fee=500).status_code == 200
    held = row(visit["appointment_id"])
    assert held[0] == 1 and held[1] == "awaiting_payment"
    queue = authed(client).get("/api/queue").get_json()["queue"]
    mine = [q for q in queue if q["id"] == visit["appointment_id"]]
    assert mine and mine[0]["payment_hold"] == 1
    names = events(visit["appointment_id"])
    assert "Payment Pending" in names
    from utils.database import get_op_timeline
    ordered = [e["event_name"] for e in get_op_timeline(visit["appointment_id"], hospital_id=1)]
    assert ordered.index("Doctor Assigned") < ordered.index("Payment Pending"), ordered      # read back in the order it happened


def test_a_visit_with_nothing_to_pay_is_not_held(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    assert book(client, visit["appointment_id"]).status_code == 200
    assert row(visit["appointment_id"])[0] == 0


# ------------------------------------------------------------------ the server refuses while held -----------------------

def test_a_held_visit_cannot_start_consultation_or_take_vitals_or_be_completed(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    res = status(client, visit["appointment_id"], "in_consultation")
    assert res.status_code == 409 and res.get_json()["error"] == "payment_pending"
    res = authed(client).post(f"/api/op/visits/{visit['appointment_id']}/vitals", json={"pulse": 80})
    assert res.status_code == 409 and res.get_json()["error"] == "payment_pending"
    res = authed(client).put(f"/api/op/visits/{visit['appointment_id']}/consultation", json={"diagnosis": "Fever"})
    assert res.status_code == 409 and res.get_json()["error"] == "payment_pending"
    assert row(visit["appointment_id"])[0] == 1                                  # nothing moved


def test_a_held_visit_can_still_be_cancelled(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    assert status(client, visit["appointment_id"], "cancelled").status_code == 200


# ------------------------------------------------------------------ paying releases it ----------------------------------

def test_a_part_payment_does_not_release_the_visit(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    assert pay(client, visit["appointment_id"], 200).status_code == 200
    assert row(visit["appointment_id"])[0] == 1
    assert status(client, visit["appointment_id"], "in_consultation").status_code == 409


def test_paying_in_full_releases_the_visit_and_it_can_proceed(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    assert pay(client, visit["appointment_id"], 200).status_code == 200
    assert pay(client, visit["appointment_id"], 300).status_code == 200
    released = row(visit["appointment_id"])
    assert released[0] == 0 and released[1] == "paid" and released[2] == "payment"
    assert "Consultation Bill Paid" in events(visit["appointment_id"])
    assert authed(client).post(f"/api/op/visits/{visit['appointment_id']}/vitals", json={"pulse": 80}).status_code == 201
    assert status(client, visit["appointment_id"], "in_consultation").status_code == 200


def test_booking_again_after_payment_does_not_hold_the_visit_again(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    pay(client, visit["appointment_id"], 500)
    book(client, visit["appointment_id"], consultation_fee=500)
    assert row(visit["appointment_id"])[0] == 0


# ------------------------------------------------------------------ the authorised exception ----------------------------

def test_release_without_payment_needs_a_reason_and_is_recorded(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    url = f"/api/op/visits/{visit['appointment_id']}/release-hold"
    assert authed(client).post(url, json={}).status_code == 422
    assert authed(client).post(url, json={"reason": "no"}).status_code == 422
    assert row(visit["appointment_id"])[0] == 1
    assert authed(client).post(url, json={"reason": "Emergency, family will pay later"}).status_code == 200
    released = row(visit["appointment_id"])
    assert released[0] == 0 and released[2] == "ph.desk" and released[3] == "Emergency, family will pay later"
    assert "Payment Hold Released (exception)" in events(visit["appointment_id"])
    assert authed(client).post(url, json={"reason": "again please"}).status_code == 409      # nothing left to release
    assert status(client, visit["appointment_id"], "in_consultation").status_code == 200


def test_an_exception_is_not_undone_by_booking_again(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    authed(client).post(f"/api/op/visits/{visit['appointment_id']}/release-hold", json={"reason": "Authorised by medical superintendent"})
    book(client, visit["appointment_id"], consultation_fee=500)
    assert row(visit["appointment_id"])[0] == 0


def test_only_billing_staff_can_release_a_visit_without_payment(client, monkeypatch, visit):
    as_user(monkeypatch, DESK)
    book(client, visit["appointment_id"], consultation_fee=500)
    as_user(monkeypatch, NO_BILLING)
    res = authed(client).post(f"/api/op/visits/{visit['appointment_id']}/release-hold", json={"reason": "Because I said so"})
    assert res.status_code == 403
    assert row(visit["appointment_id"])[0] == 1
