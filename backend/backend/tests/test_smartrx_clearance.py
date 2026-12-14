"""Step 1/2 of the SmartRx plan: server-side clearance token, append-only intervention audit, pharmacy enforcement."""
import pytest

from test_smartrx_api import authed, client, db, owner_cursor  # noqa: F401  (fixtures)

PATIENT = "AUDIT-TEST-CLR"
CRITICAL_BODY = {"patient_id": PATIENT, "encounter_id": "ENC-C", "patient_allergies": "penicillin",
                 "items": [{"medicine": "Augmentin 625"}]}


def _purge(owner_cursor):
    # the table is append-only for everyone; only the owner may lift the guard, and only to remove these test rows
    owner_cursor.execute("ALTER TABLE smartrx.intervention_audit_log DISABLE TRIGGER trg_intervention_audit_immutable")
    try:
        owner_cursor.execute("DELETE FROM smartrx.intervention_audit_log WHERE patient_id LIKE 'AUDIT-TEST-%'")
    finally:
        owner_cursor.execute("ALTER TABLE smartrx.intervention_audit_log ENABLE TRIGGER trg_intervention_audit_immutable")
    for t in ("evaluation_log", "alert_override"):
        owner_cursor.execute(f"DELETE FROM smartrx.{t} WHERE patient_id LIKE 'AUDIT-TEST-%'")


@pytest.fixture
def clean(db, owner_cursor):
    _purge(owner_cursor)
    yield db[0]
    _purge(owner_cursor)


def test_token_roundtrip_and_binding():
    from modules.smartrx import clearance as c
    t = c.issue(1, "tester", "P1", ["Paracetamol 500mg"])
    assert c.verify(t, 1, "tester", "P1") == (True, "ok", ["Paracetamol 500mg"])
    assert c.verify(t, 2, "tester", "P1")[1] == "mismatch"      # other hospital
    assert c.verify(t, 1, "other", "P1")[1] == "mismatch"       # other prescriber
    assert c.verify(t, 1, "tester", "P2")[1] == "mismatch"      # other patient
    assert c.verify(t + "x", 1, "tester", "P1")[1] == "invalid" # tampered
    assert c.verify("", 1, "tester", "P1")[1] == "missing"
    assert c.verify(c.issue(1, "tester", "P1", ["x"], now=0), 1, "tester", "P1")[1] == "expired"


def test_clean_prescription_is_cleared(client, clean):
    res = authed(client).post("/api/smartrx/clearance", json={"patient_id": PATIENT, "items": [{"medicine": "Paracetamol 500mg"}]})
    body = res.get_json()
    assert res.status_code == 200 and body["cleared"] is True and body["token"]


def test_unacknowledged_critical_is_not_cleared_until_overridden(client, clean):
    c = authed(client)
    first = c.post("/api/smartrx/clearance", json=CRITICAL_BODY).get_json()
    assert first["cleared"] is False and first["blocking"] and "token" not in first
    for b in first["blocking"]:
        r = c.post("/api/smartrx/overrides", json={"patient_id": PATIENT, "encounter_id": "ENC-C", "alert_id": b["id"],
                   "check": b["check"], "severity": "critical", "drug_name": b["drug_name"], "reason_code": "benefit_outweighs_risk"})
        assert r.status_code == 201
    again = c.post("/api/smartrx/clearance", json=CRITICAL_BODY).get_json()
    assert again["cleared"] is True and again["token"]


def test_override_is_dual_written_to_the_append_only_audit(client, clean):
    authed(client).post("/api/smartrx/overrides", json={"patient_id": PATIENT, "alert_id": "a1", "check": "allergy",
                        "severity": "critical", "drug_name": "X", "reason_code": "no_alternative"})
    clean.execute("SELECT action_taken, reason_code FROM smartrx.intervention_audit_log WHERE patient_id = %s", (PATIENT,))
    assert clean.fetchall() == [("OVERRIDDEN", "no_alternative")]


def test_audit_table_refuses_update_and_delete(client, clean):
    import psycopg2
    authed(client).post("/api/smartrx/interventions", json={"patient_id": PATIENT, "action": "REMOVED", "drug_name": "Augmentin 625"})
    with pytest.raises(psycopg2.Error):
        clean.execute("UPDATE smartrx.intervention_audit_log SET drug_name='x' WHERE patient_id = %s", (PATIENT,))
    with pytest.raises(psycopg2.Error):
        clean.execute("DELETE FROM smartrx.intervention_audit_log WHERE patient_id = %s", (PATIENT,))


def test_swap_dose_and_remove_are_recorded_and_validated(client, clean):
    c = authed(client)
    base = {"patient_id": PATIENT, "drug_name": "Augmentin 625", "alert_id": "a1"}
    assert c.post("/api/smartrx/interventions", json={**base, "action": "SWAPPED", "replacement_drug": "Azithromycin 500"}).status_code == 201
    assert c.post("/api/smartrx/interventions", json={**base, "action": "DOSE_ADJUSTED"}).status_code == 201
    assert c.post("/api/smartrx/interventions", json={**base, "action": "REMOVED"}).status_code == 201
    assert c.post("/api/smartrx/interventions", json={**base, "action": "SWAPPED"}).status_code == 400          # no replacement
    assert c.post("/api/smartrx/interventions", json={**base, "action": "OVERRIDDEN"}).status_code == 400        # not an intervention
    clean.execute("SELECT action_taken, replacement_drug FROM smartrx.intervention_audit_log WHERE patient_id = %s ORDER BY id", (PATIENT,))
    assert clean.fetchall() == [("SWAPPED", "Azithromycin 500"), ("DOSE_ADJUSTED", None), ("REMOVED", None)]


def test_engine_unavailable_blocks_medicines_unless_a_reason_is_audited(client, clean, monkeypatch):
    import modules.smartrx.routes as routes
    from modules.smartrx.knowledge import KnowledgeUnavailable

    def down(*a, **k):
        raise KnowledgeUnavailable("down")
    monkeypatch.setattr(routes, "get_knowledge", down)
    c = authed(client)
    body = {"patient_id": PATIENT, "items": [{"medicine": "Paracetamol 500mg"}]}
    blocked = c.post("/api/smartrx/clearance", json=body).get_json()
    assert blocked["cleared"] is False and blocked["engine_unavailable"] is True and "token" not in blocked
    short = c.post("/api/smartrx/clearance", json={**body, "engine_unavailable_override": {"reason_text": "no"}}).get_json()
    assert short["cleared"] is False
    ok = c.post("/api/smartrx/clearance", json={**body, "engine_unavailable_override": {"reason_text": "Emergency, engine offline"}}).get_json()
    assert ok["cleared"] is True and ok["token"]
    clean.execute("SELECT action_taken, reason_code FROM smartrx.intervention_audit_log WHERE patient_id = %s", (PATIENT,))
    assert clean.fetchall() == [("ENGINE_UNAVAILABLE_OVERRIDE", "engine_unavailable")]
    # investigations-only / empty orders carry no medicine to check
    assert c.post("/api/smartrx/clearance", json={"patient_id": PATIENT, "items": []}).get_json()["cleared"] is True


def _pharmacy_client(monkeypatch):
    from app import app
    import shared.session_auth as sa
    import utils.database as db_mod
    app.config["TESTING"] = True
    user = {"id": 1, "username": "tester", "hospital_id": 1, "permissions": ["pharmacy.prescriptions.write", "patients.read"]}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)
    monkeypatch.setattr(db_mod, "get_patient", lambda pid, hospital_id=None: {"patient_id": pid})
    monkeypatch.setattr(db_mod, "create_pharmacy_prescription", lambda **kw: 501)
    return app


def test_pharmacy_api_requires_a_valid_token(monkeypatch):
    from core.auth import SESSION_COOKIE_NAME
    from modules.smartrx import clearance as c
    app = _pharmacy_client(monkeypatch)
    body = {"patient_id": "P1", "medicines_json": [{"name": "Paracetamol"}]}
    with app.test_client() as cl:
        cl.set_cookie(SESSION_COOKIE_NAME, "ok")
        res = cl.post("/api/pharmacy/prescriptions", json=body)
        assert res.status_code == 409 and res.get_json()["error"] == "smartrx_clearance_required"
        wrong_patient = c.issue(1, "tester", "OTHER", ["Paracetamol"])
        assert cl.post("/api/pharmacy/prescriptions", json={**body, "clearance_token": wrong_patient}).status_code == 409
        good = c.issue(1, "tester", "P1", ["Paracetamol 500mg"])
        assert cl.post("/api/pharmacy/prescriptions", json={**body, "clearance_token": good}).status_code == 200
        # a scanned paper prescription has no structured order to check
        assert cl.post("/api/pharmacy/prescriptions", json={**body, "doc_id": 5}).status_code == 200
        monkeypatch.setenv("SMARTRX_CLEARANCE_MODE", "warn")
        assert cl.post("/api/pharmacy/prescriptions", json=body).status_code == 200
        monkeypatch.setenv("SMARTRX_CLEARANCE_MODE", "off")
        assert cl.post("/api/pharmacy/prescriptions", json=body).status_code == 200


def test_end_to_end_doctor_journey_from_alert_to_pharmacy(client, clean, monkeypatch, owner_cursor):
    """Acceptance: critical alert -> blocked -> prescription refused -> reasoned override -> cleared -> prescription accepted,
    with the whole trail on record, and the same token useless for another patient."""
    from core.auth import SESSION_COOKIE_NAME
    import utils.database as db_mod
    monkeypatch.setattr(db_mod, "get_patient", lambda pid, hospital_id=None: {"patient_id": pid})
    monkeypatch.setattr(db_mod, "create_pharmacy_prescription", lambda **kw: 777)
    import shared.session_auth as sa
    user = {"id": 1, "username": "tester", "hospital_id": 1,
            "permissions": ["patients.read", "patients.clinical.write", "pharmacy.prescriptions.write"]}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)
    c = authed(client)

    shown = c.post("/api/smartrx/evaluate", json=CRITICAL_BODY).get_json()
    assert shown["has_critical"] is True

    blocked = c.post("/api/smartrx/clearance", json=CRITICAL_BODY).get_json()
    assert blocked["cleared"] is False and blocked["blocking"]
    meds = [{"name": "Augmentin 625", "quantity": 10, "unit_price": 0}]
    refused = c.post("/api/pharmacy/prescriptions", json={"patient_id": PATIENT, "medicines_json": meds})
    assert refused.status_code == 409

    for b in blocked["blocking"]:
        assert c.post("/api/smartrx/overrides", json={"patient_id": PATIENT, "encounter_id": "ENC-C", "alert_id": b["id"],
                      "check": b["check"], "severity": "critical", "drug_name": b["drug_name"],
                      "reason_code": "no_alternative"}).status_code == 201
    cleared = c.post("/api/smartrx/clearance", json=CRITICAL_BODY).get_json()
    assert cleared["cleared"] is True
    ok = c.post("/api/pharmacy/prescriptions", json={"patient_id": PATIENT, "medicines_json": meds, "clearance_token": cleared["token"]})
    assert ok.status_code == 200 and ok.get_json()["prescription_id"] == 777
    other = c.post("/api/pharmacy/prescriptions", json={"patient_id": "SOMEONE-ELSE", "medicines_json": meds, "clearance_token": cleared["token"]})
    assert other.status_code == 409

    # the whole trail is on record
    clean.execute("SELECT count(*) FROM smartrx.evaluation_log WHERE patient_id = %s", (PATIENT,))
    assert clean.fetchone()[0] >= 1
    clean.execute("SELECT count(*) FROM smartrx.alert_override WHERE patient_id = %s", (PATIENT,))
    n_over = clean.fetchone()[0]
    clean.execute("SELECT count(*) FROM smartrx.intervention_audit_log WHERE patient_id = %s AND action_taken = 'OVERRIDDEN'", (PATIENT,))
    assert n_over == clean.fetchone()[0] == len(blocked["blocking"])


def test_timeline_merges_what_was_shown_and_what_was_done(client, clean):
    c = authed(client)
    for _ in range(3):   # the screen re-checks as the doctor types: identical results collapse to one entry
        c.post("/api/smartrx/evaluate", json=CRITICAL_BODY)
    first = c.post("/api/smartrx/clearance", json=CRITICAL_BODY).get_json()
    for b in first["blocking"]:
        c.post("/api/smartrx/overrides", json={"patient_id": PATIENT, "encounter_id": "ENC-C", "alert_id": b["id"], "check": b["check"],
               "severity": "critical", "drug_name": b["drug_name"], "reason_code": "no_alternative"})
    c.post("/api/smartrx/interventions", json={"patient_id": PATIENT, "encounter_id": "ENC-C", "action": "REMOVED", "drug_name": "Augmentin 625"})
    items = c.get(f"/api/smartrx/timeline?patient_id={PATIENT}&encounter_id=ENC-C").get_json()["items"]
    kinds = [i["kind"] for i in items]
    assert kinds.count("EVALUATED") == 1 and "OVERRIDDEN" in kinds and kinds[-1] == "REMOVED", kinds
    assert [i["at"] for i in items] == sorted(i["at"] for i in items)
    assert c.get("/api/smartrx/timeline").status_code == 400
    assert c.get("/api/smartrx/timeline?patient_id=AUDIT-TEST-NONE").get_json()["items"] == []


def test_token_is_bound_to_the_evaluated_medicines(monkeypatch):
    from core.auth import SESSION_COOKIE_NAME
    from modules.smartrx import clearance as c
    app = _pharmacy_client(monkeypatch)
    token = c.issue(1, "tester", "P1", ["Paracetamol 500mg", "Amoxicillin"])

    def send(meds, **extra):
        with app.test_client() as cl:
            cl.set_cookie(SESSION_COOKIE_NAME, "ok")
            return cl.post("/api/pharmacy/prescriptions", json={"patient_id": "P1", "medicines_json": meds, "clearance_token": token, **extra})

    # the pharmacy's own name for the same drug (strength and form added) is fine
    assert send([{"name": "Paracetamol 500mg Tablet IP"}, {"name": "Amoxicillin 250 Cap"}]).status_code == 200
    # fewer medicines than were checked is fine
    assert send([{"name": "Amoxicillin"}]).status_code == 200
    # an extra medicine that was never checked is refused
    extra = send([{"name": "Paracetamol"}, {"name": "Amoxicillin"}, {"name": "Diclofenac"}])
    assert extra.status_code == 409 and extra.get_json()["reason"] == "extra_medicines"
    # a swapped medicine is logged by default and refused when the name check is enforced
    assert send([{"name": "Diclofenac 50mg"}, {"name": "Amoxicillin"}]).status_code == 200
    monkeypatch.setenv("SMARTRX_CLEARANCE_NAME_MATCH", "enforce")
    swapped = send([{"name": "Diclofenac 50mg"}, {"name": "Amoxicillin"}])
    assert swapped.status_code == 409 and swapped.get_json()["reason"] == "medicine_not_checked"
    assert swapped.get_json()["medicines"] == ["Diclofenac 50mg"]


def test_a_shared_strength_does_not_make_two_drugs_the_same():
    from modules.smartrx import clearance as c
    assert c.uncovered(["Paracetamol 500mg"], ["Amoxicillin 500mg"]) == ["Amoxicillin 500mg"]
    assert c.uncovered(["Paracetamol 500mg"], ["paracetamol 650 mg tab"]) == []


def test_the_token_carries_the_evaluated_names_from_the_server(client, clean):
    from modules.smartrx import clearance as c
    cleared = authed(client).post("/api/smartrx/clearance", json={"patient_id": PATIENT, "items": [{"medicine": "Paracetamol 500mg"}]}).get_json()
    assert c.verify(cleared["token"], 1, "tester", PATIENT) == (True, "ok", ["Paracetamol 500mg"])
