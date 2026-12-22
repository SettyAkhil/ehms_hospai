"""One patient's visit, review or facts must never be recorded or shown under another. Synthetic data; point DATABASE_URL at a
throwaway database that has had utils.bootstrap and smartrx_pipeline/step2_ingest_db.py run on it. Skips when there is none."""
import time
import uuid

import pytest

try:
    from utils.database import create_admin_user, get_connection

    with get_connection(tenant=None) as _c:
        _c.cursor().execute("SELECT 1 FROM smartrx.ai_review_session LIMIT 1")
    DB_OK = True
except Exception:
    DB_OK = False

pytestmark = [pytest.mark.skipif(not DB_OK, reason="needs a prepared PostgreSQL (DATABASE_URL)"), pytest.mark.usefixtures("hospital_one")]

PASSWORD = "Zx9!kQ2#mV7pLw"


@pytest.fixture(scope="module")
def app():
    import app as app_module
    from core.auth import seed_initial_access_roles
    from utils.database import init_database, owner_scope

    init_database()
    with owner_scope():
        seed_initial_access_roles()
    app_module.app.config["TESTING"] = True
    return app_module.app


def _client(app, user_type, access_role, role_id="ROLE_STAFF", modules="[]"):
    username = f"iso{uuid.uuid4().hex[:8]}"
    from utils.database import tenant_scope

    with tenant_scope(1):
        create_admin_user({"username": username, "password": PASSWORD, "name": "Isolation Test", "roleId": role_id})
        with get_connection() as conn:
            conn.cursor().execute("UPDATE users SET user_type = ?, access_role = ?, module_access = ? WHERE username = ?", (user_type, access_role, modules, username))
            conn.commit()
    client = app.test_client()
    res = client.post("/api/auth/login", json={"username": username, "password": PASSWORD})
    assert res.status_code == 200, res.get_json()
    return client


@pytest.fixture(scope="module")
def admin(app):
    return _client(app, "admin", "owner")


@pytest.fixture
def two_patients():
    """Patient A with their own visit, and patient B."""
    tag = uuid.uuid4().hex[:8]
    a, b = f"ISO-A-{tag}", f"ISO-B-{tag}"
    with get_connection() as conn:
        cur = conn.cursor()
        for pid in (a, b):
            cur.execute("INSERT INTO patients (patient_id, name, last_name, hospital_id) VALUES (?, ?, ?, 1)", (pid, "Synthetic", "Patient"))
        cur.execute("INSERT INTO encounters (patient_id, encounter_type, hospital_id) VALUES (?, 'OP', 1) RETURNING id", (a,))
        number = cur.fetchone()["id"]
        cur.execute("INSERT INTO appointments (patient_id, encounter_id, patient_name, visit_type, token_no, appointment_date, hospital_id) VALUES (?, ?, ?, 'OP', 1, CURRENT_DATE, 1)",
                    (a, number, "Synthetic"))
        conn.commit()
    enc_a = f"ENC-{number}"
    return a, b, enc_a


def _sql(query, params=()):
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(query, params)
        rows = [tuple(r.values()) if isinstance(r, dict) else tuple(r) for r in cur.fetchall()]
        conn.commit()
    return rows


def _review(patient, encounter):
    sid = str(uuid.uuid4())
    with get_connection() as conn:
        conn.cursor().execute("INSERT INTO smartrx.ai_review_session (id, hospital_id, patient_id, encounter_id, context_sha256, ai_status, snapshot, report) VALUES (?::uuid, 1, ?, ?, 'x', 'ok', '{}', '{}')",
                              (sid, patient, encounter))
        conn.commit()
    return sid


def _status(sid):
    return _sql("SELECT status FROM smartrx.ai_review_session WHERE id::text = ?", (sid,))[0][0]


def _fact(client, patient, **extra):
    return client.post(f"/api/smartrx/patients/{patient}/facts", json={"fact_key": "weight", "value": 60, **extra})


def test_a_changed_fact_makes_that_patients_reviews_stale_and_nobody_elses(admin, two_patients):
    a, b, enc = two_patients
    mine, unbound, other = _review(a, enc), _review(a, None), _review(b, None)
    first = _fact(admin, a, encounter_id=enc).get_json()
    assert set(first["invalidated_reviews"]) == {mine, unbound}
    assert (_status(mine), _status(unbound), _status(other)) == ("stale", "stale", "current")

    second = _fact(admin, a, encounter_id=enc, fact_uid=first["fact_uid"], value=61).get_json()
    assert second["version"] == 2
    assert _sql("SELECT version FROM smartrx.clinical_fact_version WHERE fact_uid = ? AND is_current", (first["fact_uid"],)) == [(2,)]


def test_facts_cannot_cross_patients(admin, two_patients):
    a, b, enc = two_patients
    uid = _fact(admin, a, encounter_id=enc).get_json()["fact_uid"]
    assert _fact(admin, b, encounter_id=enc).status_code == 409          # A's visit
    assert _fact(admin, b, fact_uid=uid).status_code == 409              # A's fact
    assert _fact(admin, "ISO-NOBODY").status_code == 404
    assert _sql("SELECT DISTINCT patient_id FROM smartrx.clinical_fact_version WHERE fact_uid = ?", (uid,)) == [(a,)]


def test_reading_patients_does_not_allow_writing_their_facts(app, two_patients):
    a, _, _ = two_patients
    reader = _client(app, "normal", "receptionist", modules='["patients.directory"]')
    assert reader.get(f"/api/smartrx/patients/{a}/facts").status_code == 200
    assert _fact(reader, a).status_code == 403


ITEMS = [{"medicine": "Paracetamol 500mg", "frequency": "BD", "duration": "3 days"}]
OTHER_PATIENTS_VISIT = [
    ("/api/smartrx/evaluate", {"items": ITEMS}),
    ("/api/smartrx/clearance", {"items": ITEMS}),
    ("/api/smartrx/overrides", {"alert_id": "a1", "check": "allergy", "severity": "critical", "drug_name": "x", "reason_code": "benefit_outweighs_risk", "reason_text": "synthetic reason"}),
    ("/api/smartrx/interventions", {"action": "REMOVED", "alert_id": "a1", "drug_name": "x"}),
    ("/api/smartrx/case-review", {"medicines": ITEMS}),
    ("/api/smartrx/ai-review", {"items": ITEMS}),
    ("/api/smartrx/decisions", {"decision": "accept"}),
]


@pytest.mark.parametrize("path,body", OTHER_PATIENTS_VISIT, ids=[p.rsplit("/", 1)[1] for p, _ in OTHER_PATIENTS_VISIT])
def test_another_patients_visit_is_refused(admin, two_patients, path, body):
    _, b, enc = two_patients
    res = admin.post(path, json={**body, "patient_id": b, "encounter_id": enc})
    assert res.status_code == 409, (res.status_code, res.get_json())


def test_a_review_that_finishes_late_does_not_replace_a_newer_one(app, two_patients):
    from modules.smartrx.routes import _save_review_session

    a, _, enc = two_patients
    body = {"patient_id": a, "encounter_id": enc}
    older_started = time.perf_counter() - 20
    with app.test_request_context():
        newer = _save_review_session(1, body, "", None, {}, "ok", None, None, time.perf_counter(), None)
        older = _save_review_session(1, body, "", None, {}, "ok", None, None, older_started, None)
    assert (_status(newer), _status(older)) == ("current", "stale")


def test_a_decision_cannot_cite_another_patients_review(admin, two_patients):
    a, b, enc = two_patients
    sid = _review(a, enc)
    res = admin.post("/api/smartrx/decisions", json={"decision": "accept", "patient_id": b, "review_id": sid})
    assert res.status_code == 409


def test_review_diagnostics_can_be_read(admin, two_patients):
    a, _, enc = two_patients
    sid = _review(a, enc)
    res = admin.get(f"/api/smartrx/reviews/{sid}/diagnostics")
    assert res.status_code == 200 and res.get_json()["review_id"] == sid


@pytest.mark.parametrize("path,body", OTHER_PATIENTS_VISIT, ids=[p.rsplit("/", 1)[1] for p, _ in OTHER_PATIENTS_VISIT])
def test_the_patients_own_visit_is_accepted(admin, two_patients, path, body):
    a, _, enc = two_patients
    res = admin.post(path, json={**body, "patient_id": a, "encounter_id": enc})
    assert res.status_code < 300, (res.status_code, res.get_json())


def _appointment(patient):
    return _sql("SELECT id FROM appointments WHERE patient_id = ? ORDER BY id DESC LIMIT 1", (patient,))[0][0]


def _prescribe(client, patient, appointment, token):
    return client.post("/api/pharmacy/prescriptions", json={"patient_id": patient, "appointment_id": appointment, "clearance_token": token,
                                                            "medicines_json": [{"name": "Paracetamol 500mg", "quantity": 6, "unit_price": 1}]})


def _clearance(client, patient, encounter):
    return client.post("/api/smartrx/clearance", json={"items": ITEMS, "patient_id": patient, "encounter_id": encounter}).get_json()["token"]


def test_a_prescription_cannot_be_billed_to_another_patients_appointment(admin, two_patients):
    a, b, _ = two_patients
    res = _prescribe(admin, b, _appointment(a), _clearance(admin, b, None))
    assert res.status_code == 409, res.get_json()


def test_a_clearance_is_only_good_for_the_visit_it_checked(admin, two_patients):
    a, _, enc = two_patients
    other_visit = "ENC-%d" % _sql("INSERT INTO encounters (patient_id, encounter_type, hospital_id) VALUES (?, 'OP', 1) RETURNING id", (a,))[0][0]
    res = _prescribe(admin, a, _appointment(a), _clearance(admin, a, other_visit))
    assert res.status_code == 409 and res.get_json()["reason"] == "other_visit", res.get_json()
    assert _prescribe(admin, a, _appointment(a), _clearance(admin, a, enc)).status_code < 300


def test_identity_corrections_and_note_history_can_be_used(admin, two_patients):
    a, b, enc = two_patients
    res = admin.post(f"/api/smartrx/encounters/{enc}/reconcile-identity",
                     json={"original_patient_id": a, "corrected_patient_id": b, "reason": "synthetic correction"})
    assert res.status_code == 201, res.get_json()
    assert admin.get(f"/api/smartrx/encounters/{enc}/note-audit").status_code == 200
