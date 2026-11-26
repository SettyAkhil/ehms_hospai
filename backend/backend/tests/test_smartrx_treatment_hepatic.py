"""Treatment-option listings (cited, Indian sources only, two-person approved) and hepatic rules (liver status the prescriber enters)."""
import pytest

from modules.smartrx import knowledge, review
from test_smartrx_api import authed, client, db  # noqa: E402,F401  (fixtures)
from test_smartrx_index import library  # noqa: E402,F401  (fixture)
from test_smartrx_workflow import ADMIN, CITATION, EVAL, READ, as_user, env, submit  # noqa: E402,F401

HEPATIC = {"drug": "metformin", "condition": "moderate_or_severe", "severity": "critical", "message": "Avoid in moderate or severe liver impairment.",
           "recommendation": "Choose another agent."}
OPTION = {"diagnosis": "Type 2 diabetes mellitus", "keywords": "T2DM; adult onset diabetes", "icd10": "E11", "drug": "metformin", "role": "first_line",
          "applies_to": "adult", "note": "Listed in the test guideline."}


def approve(client, monkeypatch, sid):
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    res = authed(client).post(f"/api/smartrx/review/submissions/{sid}/approve")
    assert res.status_code == 200, res.get_json()


def evaluate(client, monkeypatch, **extra):
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    return authed(client).post("/api/smartrx/evaluate", json={**EVAL, **extra}).get_json()


def hepatic_alerts(body):
    return [a for a in body["alerts"] if a["check"] == "hepatic"]


# ------------------------------------------------------------------ hepatic rules ---------------------------------------

def test_hepatic_rule_is_inactive_until_a_second_person_approves(client, monkeypatch, env):
    res = submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC)
    assert res.status_code == 201, res.get_json()
    assert not hepatic_alerts(evaluate(client, monkeypatch, liver_disease="child_pugh_c"))


def test_hepatic_alert_follows_the_liver_status_the_prescriber_entered(client, monkeypatch, env):
    sid = submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC).get_json()["id"]
    approve(client, monkeypatch, sid)
    for status, expected in (("child_pugh_c", True), ("child_pugh_b", True), ("child_pugh_a", False), ("none", False)):
        found = hepatic_alerts(evaluate(client, monkeypatch, liver_disease=status))
        assert bool(found) is expected, status
    alert = hepatic_alerts(evaluate(client, monkeypatch, liver_disease="child_pugh_b"))[0]
    assert alert["title"] == "Liver Safety Alert: Metformin" or alert["title"].startswith("Liver Safety Alert")
    assert alert["severity"] == "critical" and alert["source_ref"] == "TEST_A, p.1" and alert["provenance"] == "verified"
    assert alert["is_blocking"] is False


def test_unentered_liver_status_is_never_guessed(client, monkeypatch, env):
    sid = submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC).get_json()["id"]
    approve(client, monkeypatch, sid)
    body = evaluate(client, monkeypatch)
    assert not hepatic_alerts(body)
    assert any("liver status was not entered" in n for n in body["coverage"]["rules_not_evaluated"])


def test_raised_enzymes_condition(client, monkeypatch, env):
    fields = {**HEPATIC, "condition": "raised_enzymes", "severity": "warning"}
    sid = submit(client, monkeypatch, kind="hepatic_rule", fields=fields).get_json()["id"]
    approve(client, monkeypatch, sid)
    assert hepatic_alerts(evaluate(client, monkeypatch, raised_liver_enzymes=True))
    assert not hepatic_alerts(evaluate(client, monkeypatch, raised_liver_enzymes=False, liver_disease="child_pugh_c"))


def test_invalid_hepatic_input_is_ignored_not_trusted(client, monkeypatch, env):
    sid = submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC).get_json()["id"]
    approve(client, monkeypatch, sid)
    assert not hepatic_alerts(evaluate(client, monkeypatch, liver_disease="severe-ish", raised_liver_enzymes="yes"))


def test_hepatic_condition_must_be_a_known_value(client, monkeypatch, env):
    res = submit(client, monkeypatch, kind="hepatic_rule", fields={**HEPATIC, "condition": "bad liver"})
    assert res.status_code == 422


# ------------------------------------------------------------------ treatment options -----------------------------------

def approved_option(client, monkeypatch, **override):
    sid = submit(client, monkeypatch, kind="treatment_option", fields={**OPTION, **override}).get_json()["id"]
    approve(client, monkeypatch, sid)
    return sid


def options(client, monkeypatch, diagnosis, perms=READ):
    as_user(monkeypatch, perms, "wf-9", "wf.doc", "Dr Doc")
    return authed(client).get("/api/smartrx/treatment-options", query_string={"diagnosis": diagnosis}).get_json()


def test_nothing_is_listed_until_approved(client, monkeypatch, env):
    assert submit(client, monkeypatch, kind="treatment_option", fields=OPTION).status_code == 201
    assert options(client, monkeypatch, "type 2 diabetes mellitus")["items"] == []


def test_treatment_options_need_an_indian_source(client, monkeypatch, env):
    res = submit(client, monkeypatch, kind="treatment_option", fields=OPTION,
                 citation={"source_id": "TEST_B", "source_page": "1", "source_quote": "Reserve antibiotics need documented microbiology approval before use."})
    assert res.status_code == 422 and any("Indian source" in p for p in res.get_json()["problems"])


@pytest.mark.parametrize("typed", ["Type 2 diabetes mellitus", "type-2 diabetes mellitus, newly detected", "T2DM", "adult onset diabetes", "E11.9"])
def test_approved_option_matches_how_doctors_write_the_diagnosis(client, monkeypatch, env, typed):
    approved_option(client, monkeypatch)
    body = options(client, monkeypatch, typed)
    assert [i["drug"] for i in body["items"]] == ["Metformin"] or [i["drug"].lower() for i in body["items"]] == ["metformin"]
    item = body["items"][0]
    assert item["role"] == "first_line" and item["source_id"] == "TEST_A" and item["source_page"] == "1" and item["provenance"] == "verified"
    assert "not a prescription" in body["disclaimer"]


@pytest.mark.parametrize("typed", ["type 1 diabetes", "hypertension", "", "diabetes"])
def test_unrelated_or_partial_diagnoses_match_nothing(client, monkeypatch, env, typed):
    approved_option(client, monkeypatch)
    assert options(client, monkeypatch, typed)["items"] == []


def test_options_are_ordered_first_line_before_avoid(client, monkeypatch, env):
    approved_option(client, monkeypatch, drug="warfarin", role="avoid")
    approved_option(client, monkeypatch)
    assert [i["role"] for i in options(client, monkeypatch, "T2DM")["items"]] == ["first_line", "avoid"]


def test_a_retired_option_stops_being_listed(client, monkeypatch, env):
    sid = approved_option(client, monkeypatch)
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    assert authed(client).post(f"/api/smartrx/review/submissions/{sid}/retire", json={"note": "superseded"}).status_code == 200
    assert options(client, monkeypatch, "T2DM")["items"] == []


def test_the_same_listing_cannot_be_submitted_twice(client, monkeypatch, env):
    approved_option(client, monkeypatch)
    res = submit(client, monkeypatch, who=("wf-3", "wf.other", "Dr Other"), kind="treatment_option", fields={**OPTION, "diagnosis": "TYPE 2   diabetes mellitus"})
    assert res.status_code == 422


def test_prescribers_cannot_read_reviewer_candidates(client, monkeypatch, env):
    as_user(monkeypatch, READ, "wf-9", "wf.doc", "Dr Doc")
    assert authed(client).get("/api/smartrx/guidelines/drug-mentions?q=egfr").status_code == 403


def test_drug_mentions_are_candidates_with_their_exact_sentence(client, monkeypatch, env):
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    items = authed(client).get("/api/smartrx/guidelines/drug-mentions?q=eGFR&source=TEST_A").get_json()["items"]
    assert items and all({"drug", "source_id", "page", "sentence"} <= set(i) for i in items)
    ours = [i for i in items if i["source_id"] == "TEST_A"]
    assert ours and "etformin" in ours[0]["drug"] and "eGFR" in ours[0]["sentence"] and ours[0]["page"] == "1"
    assert all(i["source_id"] != "TEST_B" for i in items)                      # a non-Indian source is never offered


def test_approved_listings_and_hepatic_rules_survive_a_rebuild(client, monkeypatch, env):
    cur, _ = env
    oid = approved_option(client, monkeypatch)
    hid = submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC).get_json()["id"]
    approve(client, monkeypatch, hid)
    cur.execute("DELETE FROM smartrx.treatment_option WHERE submission_id = %s", (oid,))     # what the ingest's TRUNCATE does
    cur.execute("DELETE FROM smartrx.hepatic_rule WHERE submission_id = %s", (hid,))
    knowledge.reset_cache()
    assert options(client, monkeypatch, "T2DM")["items"] == []
    applied, skipped = review.reload_approved(cur, knowledge._load(cur, "rebuild"))
    assert not [s for s in skipped if s[0] in (oid, hid)]
    knowledge.reset_cache()
    assert options(client, monkeypatch, "T2DM")["items"]
    assert hepatic_alerts(evaluate(client, monkeypatch, liver_disease="child_pugh_c"))


def test_live_knowledge_lists_both_new_kinds(client, monkeypatch, env):
    approved_option(client, monkeypatch)
    approve(client, monkeypatch, submit(client, monkeypatch, kind="hepatic_rule", fields=HEPATIC).get_json()["id"])
    as_user(monkeypatch, ADMIN, "wf-2", "wf.admin", "Admin")
    body = authed(client).get("/api/smartrx/review/knowledge").get_json()
    assert {r["kind"] for r in body["rules"]} >= {"treatment_option", "hepatic_rule"}
    assert "treatment_options" in body["integrity"] and "hepatic_rules" in body["integrity"]
