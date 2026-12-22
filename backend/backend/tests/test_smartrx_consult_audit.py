"""What the prescriber decided about facts taken from the consultation is written to the audit trail."""
import pytest

from test_smartrx_api import authed, client, db, owner_cursor, purge_interventions  # noqa: F401  (fixtures)

PATIENT = "AUDIT-TEST-CONSULT"


@pytest.fixture
def clean(owner_cursor):
    purge_interventions(owner_cursor, "AUDIT-TEST-CONSULT%")
    yield owner_cursor
    purge_interventions(owner_cursor, "AUDIT-TEST-CONSULT%")


@pytest.mark.parametrize("action", ["ALLERGY_FROM_CONSULT", "REACTION_DISMISSED", "CONTEXT_CONFIRMED", "CONTEXT_CORRECTED", "CONTEXT_UNCERTAIN", "FACT_VERIFIED", "FACT_REJECTED", "FACT_EDITED"])
def test_consultation_decisions_are_audited(client, clean, action):
    c = authed(client)
    r = c.post("/api/smartrx/interventions", json={"patient_id": PATIENT, "action": action, "drug_name": "Amoxicillin",
                                                  "reason_text": "rash after Amoxicillin"})
    assert r.status_code == 201
    clean.execute("SELECT count(*) FROM smartrx.intervention_audit_log WHERE patient_id=%s AND action_taken=%s", (PATIENT, action))
    assert clean.fetchone()[0] == 1


def test_unknown_action_still_refused(client, clean):
    r = authed(client).post("/api/smartrx/interventions", json={"patient_id": PATIENT, "action": "WHATEVER", "drug_name": "x"})
    assert r.status_code == 400


def test_decisions_appear_on_the_visit_timeline(client, clean):
    c = authed(client)
    assert c.post("/api/smartrx/interventions", json={"patient_id": PATIENT, "encounter_id": "ENC-T", "action": "FACT_REJECTED",
                                                     "drug_name": "(consultation fact)", "reason_text": "symptom: fever"}).status_code == 201
    items = c.get(f"/api/smartrx/timeline?patient_id={PATIENT}&encounter_id=ENC-T").get_json()["items"]
    row = [i for i in items if i["kind"] == "FACT_REJECTED"]
    assert row and "fever" in row[0]["detail"] and "version" in row[0]
