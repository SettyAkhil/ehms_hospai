"""Dry run of the DRAFT rules in smartrx_data/review_drafts/2026-12 (see docs/SMARTRX_RULE_DRAFTS_FOR_REVIEW.md).

Nothing here approves a rule. Each test applies the drafted rows as if a reviewer had approved them, INSIDE A TRANSACTION THAT IS ALWAYS
ROLLED BACK, then runs the engine on the scenarios. It answers one question for the reviewer: "if I approve this, what will it do?",
including what it does NOT flag. Needs the SmartRx database; skips otherwise.
"""
import csv
import os

import pytest

from modules.smartrx import context as context_mod
from modules.smartrx import engine, knowledge, review

DRAFTS = os.path.join(os.path.dirname(__file__), "..", "smartrx_data", "review_drafts", "2026-12")
FILES = {"dose_limit": "dose_limits.csv", "interaction": "drug_interactions.csv", "clinical_rule": "clinical_rules.csv"}
CITATION = review.CITATION


def draft_rows():
    for kind, name in FILES.items():
        with open(os.path.join(DRAFTS, name), newline="", encoding="utf-8") as f:
            for row in csv.DictReader(f):
                yield kind, row


def connect():
    psycopg2 = pytest.importorskip("psycopg2")
    from utils.database import DATABASE_URL, _normalize_database_url
    try:
        conn = psycopg2.connect(_normalize_database_url(DATABASE_URL), connect_timeout=3)
    except Exception as exc:
        pytest.skip(f"database not reachable: {exc}")
    return conn


@pytest.fixture
def world():
    """(cursor, knowledge) as they would be once the drafts and the classes they use were approved. Always rolled back."""
    conn = connect()
    cur = conn.cursor()
    cur.execute("SELECT set_config('app.current_hospital_id', '1', false)")
    try:
        knowledge._load(cur, "dry-run-before")
    except Exception as exc:
        conn.close()
        pytest.skip(f"smartrx knowledge not loaded: {exc}")
    kb0 = knowledge._load(cur, "dry-run-before")
    # The interactions use classes that are still 'draft'; approving the rules means approving those classes too.
    cur.execute("UPDATE smartrx.drug_class SET status = 'approved' WHERE class_code IN ('ACE_INHIBITOR', 'ARB', 'THIAZIDE')")
    for kind, row in draft_rows():
        payload = {k: v for k, v in row.items() if k not in CITATION}
        sub = {"id": None, "kind": kind, "payload": payload, "source_id": row["source_id"] or "SRC_040", "source_page": row["source_page"] or "1",
               "source_quote": row["source_quote"], "source_section": None, "submitted_by": "Dry run", "submitted_by_id": "0"}
        review.apply_submission(cur, kb0, sub, "Dry run approver (#0)")
    kb = knowledge._load(cur, "dry-run-after")
    yield cur, kb
    conn.rollback()
    conn.close()


def run(world, items, **payload):
    cur, kb = world
    payload.setdefault("patient_id", None)
    ctx = context_mod.build(cur, kb, payload, hospital_id=1)
    return engine.evaluate(cur, kb, ctx, [dict(i) for i in items], 1)


def drug(name, strength, freq="OD", **kw):
    return {"medicine": name, "strength": strength, "dosage": "1 tab", "frequency": freq, "duration": "5 days", **kw}


def alerts(result, check, name=None):
    return [a for a in result["alerts"] if a["check"] == check and (name is None or a["drug_name"].lower().startswith(name.lower()))]


# --- the files themselves ---------------------------------------------------------------------------------------------------------

def test_every_draft_row_with_a_source_is_well_formed_and_its_quote_really_is_on_the_page():
    conn = connect()
    cur = conn.cursor()
    cur.execute("SELECT set_config('app.current_hospital_id', '1', false)")
    kb = knowledge._load(cur, "dry-run-format")
    cur.execute("SELECT class_code FROM smartrx.drug_class")
    classes = {c for (c,) in cur.fetchall()}
    sourced = missing = unindexed = 0
    for kind, row in draft_rows():
        if not row["source_id"]:
            missing += 1
            continue
        row = {**row, "extracted_by": "Reviewer Name"}                # the person's name is the one thing a reviewer adds
        problems = review.validate_row(cur, kb, kind, row, classes, set(), check_person=False)
        # the source PDFs are not in the repository, so a fresh checkout cannot check quotes; every other check still applies
        unindexed += any("has not been indexed" in x for x in problems)
        assert [x for x in problems if "has not been indexed" not in x] == [], (kind, row["drug"] if "drug" in row else row.get("drug_name") or row.get("a"))
        sourced += 1
    conn.rollback()
    conn.close()
    assert sourced >= 7 and missing == 1     # the one row without a source is levofloxacin (no Indian source found): see the review document
    if unindexed:
        pytest.skip(f"format checked; {unindexed} quotes not verified: source documents are not indexed here")


def test_no_draft_row_names_a_person_so_none_can_be_ingested_by_accident():
    assert all(not row["extracted_by"] for _, row in draft_rows())


# --- D1: azithromycin in children -------------------------------------------------------------------------------------------------

def test_d1_azithromycin_500mg_to_a_3_5kg_infant_is_flagged(world):
    r = run(world, [drug("Azithromycin", "500mg", dosage_form="tablet")], patient_age="0", patient_sex="female", patient_weight_kg="3.5")
    assert alerts(r, "dose", "Azithromycin"), r["alerts"]


def test_d1_a_normal_child_dose_is_not_flagged(world):
    r = run(world, [drug("Azithromycin", "200mg")], patient_age="6", patient_sex="male", patient_weight_kg="20")      # 10 mg/kg
    assert not alerts(r, "dose", "Azithromycin"), r["alerts"]


def test_d1_an_adult_dose_is_not_flagged(world):
    r = run(world, [drug("Azithromycin", "500mg")], patient_age="40", patient_sex="male", patient_weight_kg="70")
    assert not alerts(r, "dose", "Azithromycin"), r["alerts"]


# --- I1-I3: NSAID with ACE inhibitor / ARB / thiazide ------------------------------------------------------------------------------

@pytest.mark.parametrize("home_drug", ["Telmisartan 40mg", "Hydrochlorothiazide 12.5mg", "Enalapril 5mg"])
def test_i1_to_i3_nsaid_with_each_blood_pressure_medicine_is_a_warning(world, home_drug):
    r = run(world, [drug("Diclofenac", "75mg", "BD")], patient_age="62", patient_sex="male", current_medications=[home_drug])
    hits = alerts(r, "interaction")
    assert hits and {a["severity"] for a in hits} == {"warning"}, r["alerts"]


def test_i1_to_i3_an_nsaid_alone_or_paracetamol_with_telmisartan_is_not_an_interaction(world):
    assert not alerts(run(world, [drug("Diclofenac", "75mg", "BD")], patient_age="62", patient_sex="male"), "interaction")
    assert not alerts(run(world, [drug("Paracetamol", "650mg", "TDS")], patient_age="62", patient_sex="male", current_medications=["Telmisartan 40mg"]), "interaction")


# --- R1-R3: diclofenac, kidney and blood pressure ----------------------------------------------------------------------------------

CKD = dict(patient_age="62", patient_sex="male", labs={"egfr": 32, "measured_at": "2026-12-07"})


def test_r2_diclofenac_at_egfr_32_is_a_renal_warning_and_not_critical(world):
    r = run(world, [drug("Diclofenac", "75mg", "BD")], **CKD)
    renal = alerts(r, "renal", "Diclofenac")
    assert renal and {a["severity"] for a in renal} == {"warning"}, r["alerts"]


def test_r1_diclofenac_at_egfr_25_is_critical(world):
    r = run(world, [drug("Diclofenac", "75mg", "BD")], patient_age="70", patient_sex="male", labs={"egfr": 25, "measured_at": "2026-12-07"})
    assert "critical" in {a["severity"] for a in alerts(r, "renal", "Diclofenac")}, r["alerts"]


def test_r1_r2_healthy_kidneys_raise_nothing(world):
    r = run(world, [drug("Diclofenac", "75mg", "BD")], patient_age="40", patient_sex="male", labs={"egfr": 95, "measured_at": "2026-12-07"})
    assert not alerts(r, "renal", "Diclofenac"), r["alerts"]


def test_r3_blood_pressure_154_over_94_with_diclofenac_is_a_vital_warning(world):
    r = run(world, [drug("Diclofenac", "75mg", "BD")], vitals={"systolic_bp": 154.0, "diastolic_bp": 94.0}, **CKD)
    hits = alerts(r, "vital", "Diclofenac")
    assert hits and hits[0]["severity"] == "warning", r["alerts"]


def test_r3_normal_blood_pressure_raises_nothing_and_missing_blood_pressure_is_reported_not_assumed(world):
    normal = run(world, [drug("Diclofenac", "75mg", "BD")], vitals={"systolic_bp": 118.0, "diastolic_bp": 76.0}, patient_age="40", patient_sex="male")
    assert not alerts(normal, "vital")
    unknown = run(world, [drug("Diclofenac", "75mg", "BD")], patient_age="40", patient_sex="male")
    assert any("systolic bp not on record" in n for n in unknown["coverage"]["rules_not_evaluated"]), unknown["coverage"]


# --- R4: levofloxacin (no Indian source found: a row exists only to show what it WOULD do) -----------------------------------------

def test_r4_levofloxacin_at_egfr_32_would_be_a_renal_warning_if_a_source_is_found(world):
    r = run(world, [drug("Levofloxacin", "750mg")], **CKD)
    assert alerts(r, "renal", "Levofloxacin"), r["alerts"]


# --- the three-medicine scenario end to end ----------------------------------------------------------------------------------------

def test_scenario_2_as_a_whole_under_the_drafts(world):
    r = run(world, [drug("Diclofenac", "75mg", "BD"), drug("Levofloxacin", "750mg")], patient_age="62", patient_sex="male",
            diagnosis="Knee pain with urinary infection", current_medications=["Telmisartan 40mg", "Hydrochlorothiazide 12.5mg"],
            labs={"egfr": 32, "creatinine": 2.1, "creatinine_unit": "mg/dL", "measured_at": "2026-12-07"}, vitals={"systolic_bp": 154.0, "diastolic_bp": 94.0})
    got = {(a["check"], a["severity"]) for a in r["alerts"]}
    assert ("interaction", "warning") in got and ("renal", "warning") in got and ("vital", "warning") in got, got
    # Known limit of what can be drafted today: nothing here is CRITICAL. The triple whammy needs a three-way rule (see the review document).
    assert ("interaction", "critical") not in got
