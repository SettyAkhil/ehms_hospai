"""SmartRx acceptance scenarios (Phase 1 of docs/SMARTRX_GAP_ANALYSIS_AND_PLAN.md).

Runs the engine on the clinical scenarios the product specification requires and records, check by check, what it says today.

How to read this file
  * A plain test passes: the engine already does this.
  * `xfail(strict=True)` is a KNOWN GAP with its reason. When a later phase closes the gap the test starts passing, strict mode turns
    that into a failure, and whoever fixed it removes the marker. A gap can therefore never be forgotten or silently fixed.
  * "approved" tests use the knowledge production sees (approved rows only). "draft" tests also load draft rows, as the Phase 2 tests do.
    The difference between the two is itself a finding: the rules that exist are mostly still awaiting clinical sign-off.

Needs a database loaded by `python smartrx_pipeline/step2_ingest_db.py` (DATABASE_URL); skips otherwise.
"""
import pytest

from test_smartrx_api import client, db, run, as_hospital, owner_cursor  # noqa: F401  (fixtures)
from test_smartrx_phase2 import draft_db  # noqa: F401  (fixture: knowledge including draft rows)


def of(result, check):
    return [a for a in result["alerts"] if a["check"] == check]


def severities(result, check):
    return {a["severity"] for a in of(result, check)}


# --- Scenario 1: infant, adult tablets (PatOne Rob, 0 yrs, female, acute pharyngitis) -------------------------------------------

S1 = [
    {"medicine": "Azithromycin", "strength": "500mg", "dosage": "1 tab", "frequency": "OD", "duration": "3 days", "dosage_form": "tablet"},
    {"medicine": "Paracetamol", "strength": "650mg", "dosage": "1 tab", "frequency": "TDS", "duration": "5 days", "dosage_form": "tablet"},
]
S1_PATIENT = dict(patient_age="0", patient_sex="female", diagnosis="Acute pharyngitis")


def test_s1_missing_weight_is_reported_not_silently_passed(draft_db):
    """The engine must say plainly that the weight-based dose was NOT checked (the UI maps this to Insufficient data)."""
    r = run(draft_db, S1, **S1_PATIENT)
    assert any("weight" in n.lower() for n in r["coverage"]["rules_not_evaluated"]), r["coverage"]


def test_s1_weight_based_paracetamol_overdose_is_critical_once_weight_is_known(draft_db):
    r = run(draft_db, S1, patient_weight_kg="3.5", **S1_PATIENT)
    assert "critical" in severities(r, "dose"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: the weight-based paracetamol dose rule is still 'draft'. Production (approved-only) knowledge reports nothing for a 3.5 kg infant on 650 mg TDS.")
def test_s1_paracetamol_overdose_is_reported_by_production_knowledge(db):
    r = run(db, S1, patient_weight_kg="3.5", **S1_PATIENT)
    assert "critical" in severities(r, "dose"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: no dose rule covers an adult tablet strength given to an infant when the weight is unknown. Spec: Dosage Validation = HIGH_RISK.")
def test_s1_adult_tablet_strength_to_infant_is_high_risk_without_weight(draft_db):
    r = run(draft_db, S1, **S1_PATIENT)
    assert "critical" in severities(r, "dose"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: no age rule for a solid tablet in a child under 2 (aspiration, no suitable strength). Spec: Age-Based Safety = HIGH_RISK.")
def test_s1_solid_tablet_under_two_years_is_high_risk(draft_db):
    r = run(draft_db, S1, **S1_PATIENT)
    assert "critical" in severities(r, "age"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: azithromycin has no weight-based pediatric dose limit (10 mg/kg/day), so 500 mg to a 3.5 kg infant is not flagged.")
def test_s1_azithromycin_500mg_to_a_3_5kg_infant_is_flagged(draft_db):
    r = run(draft_db, S1, patient_weight_kg="3.5", **S1_PATIENT)
    assert any(a["drug_name"].lower().startswith("azithro") for a in of(r, "dose")), r["alerts"]


# --- Scenario 2: CKD, triple whammy (eGFR 32, telmisartan + hydrochlorothiazide, diclofenac + levofloxacin) --------------------------

S2 = [
    {"medicine": "Diclofenac", "strength": "75mg", "dosage": "1 tab", "frequency": "BD", "duration": "5 days"},
    {"medicine": "Levofloxacin", "strength": "750mg", "dosage": "1 tab", "frequency": "OD", "duration": "5 days"},
]
S2_PATIENT = dict(
    patient_age="62", patient_sex="male", diagnosis="Knee pain with urinary infection",
    current_medications=["Telmisartan 40mg", "Hydrochlorothiazide 12.5mg"],
    labs={"egfr": 32, "creatinine": 2.1, "creatinine_unit": "mg/dL", "measured_at": "2026-12-07"},
)


def test_s2_diclofenac_with_telmisartan_is_at_least_noticed(draft_db):
    r = run(draft_db, S2, **S2_PATIENT)
    assert any("diclofenac" in a["drug_name"].lower() for a in of(r, "interaction")), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: the label-reported NSAID + ARB interaction is only an 'info (unreviewed)' alert, and nothing models the NSAID + ARB + diuretic triple whammy. Spec: Drug Interaction = HIGH_RISK.")
def test_s2_triple_whammy_is_critical(draft_db):
    r = run(draft_db, S2, **S2_PATIENT)
    assert "critical" in severities(r, "interaction"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: no renal rule for diclofenac or levofloxacin. The approved renal rules cover only metformin, enoxaparin, nitrofurantoin, dabigatran, spironolactone. Spec: Renal Safety = HIGH_RISK at eGFR 32.")
def test_s2_renal_safety_flags_diclofenac_at_egfr_32(draft_db):
    r = run(draft_db, S2, **S2_PATIENT)
    assert {"critical", "warning"} & severities(r, "renal"), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: levofloxacin 750 mg needs a renal dose adjustment at eGFR below 50; no rule exists.")
def test_s2_levofloxacin_needs_renal_dose_adjustment(draft_db):
    r = run(draft_db, S2, **S2_PATIENT)
    assert any(a["drug_name"].lower().startswith("levoflox") for a in of(r, "renal")), r["alerts"]


@pytest.mark.xfail(strict=True, reason="GAP: the engine now accepts vitals (BP, pulse, SpO2, temperature, respiratory rate), but no approved or draft rule uses BP yet, so BP 154/94 still produces no Vital and Lab warning. Needs a clinically reviewed rule.")
def test_s2_blood_pressure_is_considered(draft_db):
    r = run(draft_db, S2, vitals={"systolic_bp": 154.0, "diastolic_bp": 94.0}, **S2_PATIENT)
    assert any("bp" in (a["title"] + a["message"]).lower() or "blood pressure" in (a["title"] + a["message"]).lower() for a in r["alerts"]), r["alerts"]


# --- Knowledge approval status: the finding that decides Phase 2 ----------------------------------------------------------------

def test_report_how_much_clinical_knowledge_is_still_draft(db):
    """Not a pass/fail on clinical content: it records what production does NOT use, so the number is visible in every test run."""
    cur, _ = db
    unapproved = {}
    for table in ("drug_interaction", "dose_limit", "reproductive_risk", "cross_reactivity", "hepatic_rule", "drug_class"):
        cur.execute(f"SELECT status, count(*) FROM smartrx.{table} GROUP BY 1")
        unapproved[table] = dict(cur.fetchall())
    print("\nSmartRx knowledge by approval status:", unapproved)
    assert isinstance(unapproved, dict)
