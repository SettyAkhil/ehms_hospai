"""The web review workflow end to end: guideline search, submit, verify, approve by a different person, live effect, retire, survive a rebuild."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "smartrx_pipeline"))

from modules.smartrx import knowledge, review  # noqa: E402
from test_smartrx_api import authed, client, db  # noqa: E402,F401  (fixtures)
from test_smartrx_index import library, run_index  # noqa: E402,F401  (fixtures/helpers)

QUOTE = "Reduce the dose to a maximum of 1000 mg daily when eGFR is 30-44."
RESERVE_QUOTE = "Reserve antibiotics need documented microbiology approval before use."
READ = ["patients.read", "patients.clinical.write"]
REVIEWER = READ + ["pharmacy.inventory.write"]
ADMIN = REVIEWER + ["admin.use"]

FIELDS = {"drug": "metformin", "population": "adult", "max_daily_mg": "1000", "note": "from the test guideline"}
CITATION = {"source_id": "TEST_A", "source_page": "1", "source_quote": QUOTE}
EVAL = {"patient_id": "WF-TEST-1", "patient_age": 40, "items": [{"medicine": "Metformin", "strength": "500mg", "dosage": "3 tablets", "frequency": "TDS"}]}


def as_user(monkeypatch, perms, ident, username, name):
    import shared.session_auth as sa
    user = {"id": ident, "username": username, "name": name, "hospital_id": 1, "permissions": perms}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)


@pytest.fixture
def env(db, library):
    cur, kb = db
    run_index(db, library)
    cur.execute("UPDATE smartrx.guideline_source SET jurisdiction='India' WHERE source_id='TEST_A'")
    cur.execute("UPDATE smartrx.guideline_source SET jurisdiction='US' WHERE source_id='TEST_B'")

    def wipe():
        cur.execute("SELECT id FROM smartrx.rule_submission WHERE submitted_by_id LIKE 'wf-%' OR approved_by_id LIKE 'wf-%'")
        ids = [r[0] for r in cur.fetchall()]
        for table in ("dose_limit", "drug_interaction", "reproductive_risk", "antibiotic_policy", "clinical_rules", "treatment_option", "hepatic_rule"):
            if ids:
                cur.execute(f"DELETE FROM smartrx.{table} WHERE submission_id = ANY(%s)", (ids,))
        cur.execute("DELETE FROM smartrx.rule_submission WHERE submitted_by_id LIKE 'wf-%' OR approved_by_id LIKE 'wf-%'")
        cur.execute("DELETE FROM smartrx.rule_approver WHERE username LIKE 'wf-%'")
        cur.execute("DELETE FROM smartrx.evaluation_log WHERE patient_id LIKE 'WF-TEST%'")
        knowledge.reset_cache()
    wipe()
    yield cur, kb
    wipe()


def submit(client, monkeypatch, who=("wf-1", "wf.priya", "Dr Priya Nair"), kind="dose_limit", fields=None, citation=None):
    as_user(monkeypatch, REVIEWER, *who)
    return authed(client).post("/api/smartrx/review/submissions", json={"kind": kind, "fields": fields or FIELDS, "citation": citation or CITATION})


def dose_alerts(client):
    body = authed(client).post("/api/smartrx/evaluate", json=EVAL).get_json()
    return [a for a in body["alerts"] if a["check"] == "dose"], body


# ------------------------------------------------------------------ who can do what ------------------------------------

def test_capabilities_follow_the_account(client, monkeypatch, env):
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    assert authed(client).get("/api/smartrx/me").get_json() == {"can_review": False, "can_approve": False, "is_admin": False}
    as_user(monkeypatch, REVIEWER, "wf-1", "wf.priya", "Dr Priya Nair")
    assert authed(client).get("/api/smartrx/me").get_json()["can_review"] is True
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    assert authed(client).get("/api/smartrx/me").get_json() == {"can_review": True, "can_approve": True, "is_admin": True}


def test_review_endpoints_refuse_prescribers_and_strangers(client, monkeypatch, env):
    assert client.get("/api/smartrx/review/submissions").status_code == 401
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    c = authed(client)
    for method, url in (("get", "/api/smartrx/review/submissions"), ("get", "/api/smartrx/review/schema"), ("get", "/api/smartrx/review/knowledge"),
                        ("get", "/api/smartrx/guidelines/passage?source_id=TEST_A&page=1")):
        assert getattr(c, method)(url).status_code == 403, url
    assert c.post("/api/smartrx/review/submissions", json={"kind": "dose_limit", "fields": FIELDS, "citation": CITATION}).status_code == 403


# ------------------------------------------------------------------ guideline library ----------------------------------

def test_guideline_search_marks_matches_without_html_and_defaults_to_indian_sources(client, monkeypatch, env):
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    c = authed(client)
    hits = c.get("/api/smartrx/guidelines/search?q=metformin+eGFR&source=TEST_A").get_json()
    assert hits["scope"] == "India" and hits["items"] and hits["items"][0]["source_id"] == "TEST_A" and hits["items"][0]["page"] == "1"
    assert "[[Metformin]]" in hits["items"][0]["snippet"] and "<b>" not in hits["items"][0]["snippet"] and hits["items"][0]["verifiable"] is True
    assert not c.get("/api/smartrx/guidelines/search?q=antibiotics&source=TEST_B").get_json()["items"]            # TEST_B is a US source
    assert c.get("/api/smartrx/guidelines/search?q=antibiotics&source=TEST_B&jurisdiction=all").get_json()["items"]
    assert c.get("/api/smartrx/guidelines/search?q=%22%22").get_json()["items"] == []
    assert c.get("/api/smartrx/guidelines/search?q=x&jurisdiction=mars").status_code == 400
    assert c.get("/api/smartrx/guidelines/search?q=x&limit=abc").status_code == 400
    assert c.get("/api/smartrx/guidelines/search?q=metformin&source=a;drop").get_json()["scope"] == "India"        # junk source filters are ignored


def test_sources_and_full_page_for_reviewers(client, monkeypatch, env):
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    sources = authed(client).get("/api/smartrx/guidelines/sources?q=Test+guideline").get_json()["items"]
    assert any(s["source_id"] == "TEST_A" and s["jurisdiction"] == "India" and s["citable"] for s in sources)
    as_user(monkeypatch, REVIEWER, "wf-1", "wf.priya", "Dr Priya Nair")
    page = authed(client).get("/api/smartrx/guidelines/passage?source_id=TEST_A&page=1").get_json()
    assert "contraindicated" in page["text"] and page["verifiable"] is True and page["jurisdiction"] == "India"
    assert authed(client).get("/api/smartrx/guidelines/passage?source_id=TEST_A&page=99").status_code == 404
    assert authed(client).post("/api/smartrx/review/verify-quote", json={"source_id": "TEST_A", "source_page": "1", "source_quote": QUOTE}).get_json()["ok"] is True
    bad = authed(client).post("/api/smartrx/review/verify-quote", json={"source_id": "TEST_A", "source_page": "1", "source_quote": QUOTE.replace("1000", "2000")}).get_json()
    assert bad["ok"] is False and "not found" in bad["reason"]


def test_schema_describes_every_kind_for_the_form(client, monkeypatch, env):
    as_user(monkeypatch, REVIEWER, "wf-1", "wf.priya", "Dr Priya Nair")
    schema = authed(client).get("/api/smartrx/review/schema").get_json()
    assert {"dose_limit", "interaction", "reproductive_risk", "antibiotic_policy", "clinical_rule"} <= set(schema)
    assert schema["dose_limit"]["enums"]["population"] == ["adult", "child"] and schema["antibiotic_policy"]["india_only"] is True
    assert "egfr" in schema["_engine_parameters"]


# ------------------------------------------------------------------ submitting -----------------------------------------

def test_a_valid_submission_is_pending_and_inactive(client, monkeypatch, env):
    res = submit(client, monkeypatch)
    assert res.status_code == 201 and res.get_json()["status"] == "submitted"
    pending = authed(client).get("/api/smartrx/review/submissions").get_json()["items"]
    mine = [p for p in pending if p["fields"].get("note") == "from the test guideline"]
    assert len(mine) == 1 and mine[0]["mine"] is True and mine[0]["citation_still_verifies"] is True and mine[0]["jurisdiction"] == "India"
    assert not dose_alerts(client)[0]                                                  # nothing is live until a different person approves


@pytest.mark.parametrize("fields,citation,expected", [
    ({"drug": "zzqx", "population": "adult", "max_daily_mg": "1"}, {}, "not a known substance"),
    ({"max_daily_mg": ""}, {}, "give at least one limit"),
    ({"drug": "metformin", "population": "elders", "max_daily_mg": "1000"}, {}, "population must be one of"),
    ({}, {"source_page": "9"}, "no page '9'"),
    ({}, {"source_quote": QUOTE.replace("1000", "2000")}, "quote not found"),
    ({}, {"source_id": "NOPE_1"}, "has not been indexed"),
    ({}, {"source_quote": ""}, "missing source_quote"),
])
def test_invalid_submissions_are_refused_with_reasons(client, monkeypatch, env, fields, citation, expected):
    res = submit(client, monkeypatch, fields={**FIELDS, **fields}, citation={**CITATION, **citation})
    assert res.status_code == 422 and any(expected in p for p in res.get_json()["problems"]), res.get_json()


def test_treatment_content_needs_an_indian_source(client, monkeypatch, env):
    fields = {"drug": "colistin", "tier": "reserve"}
    foreign = submit(client, monkeypatch, kind="antibiotic_policy", fields=fields, citation={"source_id": "TEST_B", "source_page": "1", "source_quote": RESERVE_QUOTE})
    assert foreign.status_code == 422 and any("Indian source" in p for p in foreign.get_json()["problems"])
    env[0].execute("UPDATE smartrx.guideline_source SET jurisdiction='India' WHERE source_id='TEST_B'")
    assert submit(client, monkeypatch, kind="antibiotic_policy", fields=fields, citation={"source_id": "TEST_B", "source_page": "1", "source_quote": RESERVE_QUOTE}).status_code == 201


def test_the_same_rule_cannot_be_submitted_twice_even_under_another_name_for_the_drug(client, monkeypatch, env):
    assert submit(client, monkeypatch).status_code == 201
    again = submit(client, monkeypatch, who=("wf-3", "wf.third", "Dr Third"), fields={**FIELDS, "drug": "Metformin"})
    assert again.status_code == 422 and any("already been submitted" in p for p in again.get_json()["problems"])


# ------------------------------------------------------------------ approving ------------------------------------------

def test_the_submitter_cannot_approve_their_own_rule(client, monkeypatch, env):
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-1", "wf.priya", "Dr Priya Nair")                     # an administrator, but the same person
    res = authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    assert res.status_code == 409 and "different person" in res.get_json()["error"]
    assert not dose_alerts(client)[0]


def test_only_administrators_and_named_approvers_can_approve(client, monkeypatch, env):
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, REVIEWER, "wf-5", "wf.pharmacist", "Pharmacist Five")
    assert authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve").status_code == 403
    # an administrator names a clinical approver inside the app; reviewers cannot
    assert authed(client).post("/api/smartrx/review/approvers", json={"username": "wf.rao"}).status_code == 403
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    assert authed(client).post("/api/smartrx/review/approvers", json={"username": "wf.rao", "display_name": "Dr Rao"}).status_code == 201
    as_user(monkeypatch, READ, "wf-6", "wf.rao", "Dr Rao")                              # no pharmacy rights at all, but named
    assert authed(client).get("/api/smartrx/me").get_json()["can_approve"] is True
    assert authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve").status_code == 200
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    assert authed(client).delete("/api/smartrx/review/approvers/wf.rao").status_code == 200
    as_user(monkeypatch, READ, "wf-6", "wf.rao", "Dr Rao")
    assert authed(client).get("/api/smartrx/me").get_json()["can_approve"] is False


def test_approval_makes_the_rule_live_with_its_source_and_a_new_rule_set_version(client, monkeypatch, env):
    cur, _ = env
    sid = submit(client, monkeypatch).get_json()["id"]
    before = authed(client).post("/api/smartrx/evaluate", json=EVAL).get_json()["rule_set_version"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Dr Anil Rao")
    res = authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    assert res.status_code == 200 and res.get_json()["status"] == "approved"

    alerts, body = dose_alerts(client)
    assert alerts and alerts[0]["provenance"] == "verified" and alerts[0]["source_ref"] == "TEST_A, p.1" and alerts[0]["source_jurisdiction"] == "India"
    assert alerts[0]["knowledge_status"] == "approved" and alerts[0]["is_blocking"] is False
    assert body["rule_set_version"] != before                                          # every answer says which knowledge produced it
    cur.execute("SELECT status, provenance, extracted_by, reviewed_by, approved_by, submission_id FROM smartrx.dose_limit WHERE submission_id = %s", (sid,))
    status, prov, extracted, reviewed, approved, sub_id = cur.fetchone()
    assert (status, prov, sub_id) == ("approved", "verified", sid) and "wf-1" in extracted and "wf-2" in approved and reviewed != approved
    listed = authed(client).get("/api/smartrx/review/submissions?status=approved").get_json()["items"]
    assert any(i["id"] == sid and i["approved_by"] == "Dr Anil Rao" for i in listed)


def test_two_accounts_with_the_same_display_name_can_still_review_each_other(client, monkeypatch, env):
    sid = submit(client, monkeypatch, who=("wf-31", "wf.same1", "Dr Same")).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-32", "wf.same2", "Dr Same")
    assert authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve").status_code == 200


def test_approval_rechecks_the_quote_against_the_current_index(client, monkeypatch, env):
    cur, _ = env
    sid = submit(client, monkeypatch).get_json()["id"]
    cur.execute("UPDATE smartrx.guideline_passage SET text = 'The page was replaced by a newer edition of the guideline.' WHERE source_id='TEST_A' AND page='1'")
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    res = authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    assert res.status_code == 409 and "no longer verifies" in res.get_json()["error"]
    pending = authed(client).get("/api/smartrx/review/submissions").get_json()["items"]
    assert [p for p in pending if p["id"] == sid][0]["citation_still_verifies"] is False


# ------------------------------------------------------------------ rejecting and retiring -----------------------------

def test_rejection_needs_a_reason_and_leaves_the_rule_inactive(client, monkeypatch, env):
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    c = authed(client)
    assert c.post(f"/api/smartrx/review/submissions/{sid}/reject", json={"note": "no"}).status_code == 409
    assert c.post(f"/api/smartrx/review/submissions/{sid}/reject", json={"note": "The limit applies to renal impairment only."}).status_code == 200
    assert c.post(f"/api/smartrx/review/submissions/{sid}/approve").status_code == 409          # decided: cannot be approved afterwards
    assert not dose_alerts(client)[0]
    rejected = c.get("/api/smartrx/review/submissions?status=rejected").get_json()["items"]
    assert any(i["id"] == sid and "renal impairment" in i["decision_note"] for i in rejected)
    assert submit(client, monkeypatch, who=("wf-3", "wf.third", "Dr Third")).status_code == 201   # a rejected rule may be submitted afresh


def test_retiring_withdraws_the_rule_but_keeps_its_history(client, monkeypatch, env):
    cur, _ = env
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    c = authed(client)
    c.post(f"/api/smartrx/review/submissions/{sid}/approve")
    assert dose_alerts(client)[0]
    assert c.post(f"/api/smartrx/review/submissions/{sid}/retire", json={"note": "x"}).status_code == 409
    assert c.post(f"/api/smartrx/review/submissions/{sid}/retire", json={"note": "Guideline superseded in 2027."}).status_code == 200
    assert not dose_alerts(client)[0]
    cur.execute("SELECT status FROM smartrx.dose_limit WHERE submission_id = %s", (sid,))
    assert cur.fetchone()[0] == "retired"
    cur.execute("SELECT status, decision_note, approved_by FROM smartrx.rule_submission WHERE id = %s", (sid,))
    assert cur.fetchone() == ("retired", "Guideline superseded in 2027.", "Admin")


# ------------------------------------------------------------------ surviving a rebuild --------------------------------

def test_approved_rules_survive_a_rebuild_of_the_knowledge_tables(client, monkeypatch, env):
    cur, kb = env
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    cur.execute("DELETE FROM smartrx.dose_limit WHERE submission_id = %s", (sid,))          # what the ingest's TRUNCATE does
    knowledge.reset_cache()
    assert not dose_alerts(client)[0]
    applied, skipped = review.reload_approved(cur, knowledge._load(cur, "rebuild"))
    assert applied >= 1 and not [s for s in skipped if s[0] == sid]
    knowledge.reset_cache()
    alerts, _ = dose_alerts(client)
    assert alerts and alerts[0]["source_ref"] == "TEST_A, p.1"


def test_a_rule_that_can_no_longer_be_applied_does_not_stop_the_reload(client, monkeypatch, env):
    cur, kb = env
    sid = submit(client, monkeypatch).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    cur.execute("DELETE FROM smartrx.dose_limit WHERE submission_id = %s", (sid,))
    cur.execute("UPDATE smartrx.rule_submission SET payload = jsonb_set(payload, '{drug}', '\"no-such-drug\"') WHERE id = %s", (sid,))
    applied, skipped = review.reload_approved(cur, knowledge._load(cur, "rebuild"))
    assert any(s[0] == sid for s in skipped) and applied >= 0                              # skipped and reported, not fatal


# ------------------------------------------------------------------ every kind goes through ----------------------------

@pytest.mark.parametrize("kind,fields,table,column", [
    ("interaction", {"a_kind": "substance", "a": "warfarin", "b_kind": "class", "b": "NSAID", "severity": "warning", "message": "Raises bleeding risk."},
     "drug_interaction", "severity"),
    ("reproductive_risk", {"target_kind": "substance", "target": "metformin", "context": "pregnancy", "severity": "info", "message": "Use under supervision."},
     "reproductive_risk", "severity"),
    ("clinical_rule", {"drug_name": "metformin", "category": "RENAL_DOSE_REDUCTION", "parameter": "eGFR", "operator": "<", "threshold": "50",
                       "severity": "warning", "message": "Reduce the dose."}, "clinical_rules", "severity"),
])
def test_every_kind_can_be_submitted_approved_and_becomes_live(client, monkeypatch, env, kind, fields, table, column):
    cur, _ = env
    res = submit(client, monkeypatch, kind=kind, fields=fields)
    assert res.status_code == 201, res.get_json()
    sid = res.get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    assert authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve").status_code == 200
    cur.execute(f"SELECT status, provenance, {column} FROM smartrx.{table} WHERE submission_id = %s", (sid,))
    assert cur.fetchone()[:2] == ("approved", "verified")
    live = authed(client).get("/api/smartrx/review/knowledge").get_json()
    assert any(r["kind"] == kind and r["submission_id"] == sid and r["provenance"] == "verified" for r in live["rules"])
    assert live["integrity"]["verified_active"] >= 1


def test_a_web_approved_clinical_rule_fires_on_a_real_evaluation(client, monkeypatch, env):
    fields = {"drug_name": "metformin", "category": "RENAL_DOSE_REDUCTION", "parameter": "eGFR", "operator": "<", "threshold": "50",
              "severity": "warning", "message": "Reduce the dose (from the test guideline).", "recommendation": "Halve the dose."}
    sid = submit(client, monkeypatch, kind="clinical_rule", fields=fields).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    body = authed(client).post("/api/smartrx/evaluate", json={"patient_id": "WF-TEST-2", "labs": {"egfr": 40}, "items": [{"medicine": "Metformin 500mg"}]}).get_json()
    renal = [a for a in body["alerts"] if a["check"] == "renal" and a.get("provenance") == "verified"]
    assert renal and renal[0]["source_ref"] == "TEST_A, p.1" and "test guideline" in renal[0]["message"]


def test_a_copy_of_a_rule_that_is_already_live_is_refused(client, monkeypatch, env):
    legacy_copy = {"drug_name": "metformin", "category": "RENAL_DOSE_REDUCTION", "parameter": "eGFR", "operator": "<", "threshold": "45",
                   "severity": "warning", "message": "Duplicate of the legacy rule."}
    res = submit(client, monkeypatch, kind="clinical_rule", fields=legacy_copy)
    assert res.status_code == 422 and any("already live" in p for p in res.get_json()["problems"])


def test_at_equal_severity_the_guideline_verified_rule_is_the_one_a_prescriber_sees(client, monkeypatch, env):
    """The legacy metformin rule (eGFR < 45, warning, cited) and this one (eGFR < 50, warning, verified) both apply at eGFR 40."""
    fields = {"drug_name": "metformin", "category": "RENAL_DOSE_REDUCTION", "parameter": "eGFR", "operator": "<", "threshold": "50",
              "severity": "warning", "message": "Verified rule.", "recommendation": "See guideline."}
    sid = submit(client, monkeypatch, kind="clinical_rule", fields=fields).get_json()["id"]
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    body = authed(client).post("/api/smartrx/evaluate", json={"patient_id": "WF-TEST-3", "labs": {"egfr": 40}, "items": [{"medicine": "Metformin 500mg"}]}).get_json()
    renal = [a for a in body["alerts"] if a["check"] == "renal" and a["severity"] != "info"]
    assert len(renal) == 1 and renal[0]["provenance"] == "verified"
