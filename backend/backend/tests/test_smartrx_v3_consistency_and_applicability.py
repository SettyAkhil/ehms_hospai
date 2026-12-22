"""SmartRx V3 Patient Applicability & Narrative Consistency Regression Tests (Sections 14 & 17)."""
import pytest

from modules.smartrx import applicability, consistency_validator


def _preg_fact():
    return {
        "id": "repro:telmisartan:preg",
        "kind": "reproductive_risk",
        "medicine": "Telmisartan",
        "text": "Contraindicated in pregnancy; discontinue as soon as pregnancy is detected.",
        "status": "approved",
    }


def _paed_fact():
    return {
        "id": "dose:pcm:child",
        "kind": "dose_limit",
        "medicine": "Paracetamol",
        "text": "Paediatric maximum dose is 60 mg/kg/day in children.",
        "status": "approved",
    }


def _renal_fact():
    return {
        "id": "rule:met:egfr",
        "kind": "clinical_rule",
        "medicine": "Metformin",
        "text": "Contraindicated when eGFR < 30 mL/min/1.73m2.",
        "status": "approved",
    }


def _hepatic_fact():
    return {
        "id": "hepatic:pcm:1",
        "kind": "liver_rule",
        "medicine": "Paracetamol",
        "text": "Reduce maximum daily dose in severe hepatic impairment / cirrhosis.",
        "status": "approved",
    }


def test_adult_male_excludes_pregnancy_warning_from_model_facts():
    model_facts, all_facts = applicability.filter_facts_for_model(
        [_preg_fact(), _renal_fact()],
        patient={"age": 58, "sex": "M", "creatinine_mg_dl": 2.8},
        ctx_summary={"age_years": 58, "sex": "M", "egfr": 25.4},
    )
    assert [f["id"] for f in model_facts] == ["rule:met:egfr"]
    preg_eval = next(f for f in all_facts if f["id"] == "repro:telmisartan:preg")
    assert preg_eval["applicability_status"] == "NOT_APPLICABLE"


def test_pregnant_and_breastfeeding_patients_mark_repro_applicable():
    res_preg = applicability.evaluate_fact_applicability(
        _preg_fact(), patient={"age": 28, "sex": "F", "pregnant": True}
    )
    assert res_preg["applicability_status"] == "APPLICABLE"

    lact_fact = {**_preg_fact(), "text": "Excreted in breast milk; caution during breastfeeding."}
    res_lact = applicability.evaluate_fact_applicability(
        lact_fact, patient={"age": 30, "sex": "F", "lactating": True}
    )
    assert res_lact["applicability_status"] == "APPLICABLE"


def test_paediatric_and_older_adult_applicability():
    res_child = applicability.evaluate_fact_applicability(_paed_fact(), patient={"age": 8, "sex": "M"})
    assert res_child["applicability_status"] == "APPLICABLE"

    res_adult = applicability.evaluate_fact_applicability(_paed_fact(), patient={"age": 40, "sex": "M"})
    assert res_adult["applicability_status"] == "NOT_APPLICABLE"

    ger_fact = {"id": "rule:ger", "kind": "clinical_rule", "text": "Start lower dose in elderly / older adult patients.", "status": "approved"}
    assert applicability.evaluate_fact_applicability(ger_fact, patient={"age": 72})["applicability_status"] == "APPLICABLE"
    assert applicability.evaluate_fact_applicability(ger_fact, patient={"age": 35})["applicability_status"] == "NOT_APPLICABLE"


def test_renal_and_hepatic_applicability():
    assert applicability.evaluate_fact_applicability(_renal_fact(), patient={"age": 50})["applicability_status"] == "PATIENT_DATA_REQUIRED"
    assert applicability.evaluate_fact_applicability(_renal_fact(), patient={"age": 50, "creatinine_mg_dl": 2.0})["applicability_status"] == "APPLICABLE"
    assert applicability.evaluate_fact_applicability(_hepatic_fact(), patient={"age": 50, "liver_disease": "child_pugh_b"})["applicability_status"] == "APPLICABLE"
    assert applicability.evaluate_fact_applicability(_hepatic_fact(), patient={"age": 50})["applicability_status"] == "CONDITIONALLY_APPLICABLE"


def test_consistency_validator_catches_telmisartan_inconsistency_and_male_pregnancy():
    bad_report = {
        "summary": "Metformin is contraindicated due to severe renal impairment (eGFR 25.4). Telmisartan is appropriate for hypertension and diabetes but requires monitoring for renal function and pregnancy status.",
        "medicine_reviews": [
            {"medicine": "Metformin", "assessment": "high_risk", "monitoring": ["Check eGFR"]},
            {"medicine": "Telmisartan", "assessment": "insufficient_evidence", "monitoring": ["Check pregnancy test", "Check potassium"]},
        ],
        "questions": [
            {"text": "Is the patient pregnant?", "symptom": "pregnancy", "why": "label"},
            {"text": "What is the patient's HbA1c?", "symptom": "hba1c", "why": "glycemic control"},
        ],
    }
    fixed = consistency_validator.validate_and_repair(
        bad_report,
        deterministic={"alerts": [{"severity": "critical", "drug_name": "Metformin"}]},
        patient={"age": 58, "sex": "M", "creatinine_mg_dl": 2.8},
        ctx_summary={"age_years": 58, "sex": "M", "egfr": 25.4},
    )
    assert fixed["summary_repaired"] is True
    assert "pregnancy" not in fixed["summary"].lower()
    assert "telmisartan is appropriate" not in fixed["summary"].lower()
    assert "insufficient" in fixed["summary"].lower()
    assert all("pregnant" not in q["text"].lower() for q in fixed["questions"])
    assert all("pregnancy" not in m.lower() for m in fixed["medicine_reviews"][1]["monitoring"])
    assert len(fixed["consistency_violations"]) >= 2


def test_consistency_validator_flags_invented_egfr():
    report = {
        "summary": "Patient has eGFR 68.0 so Metformin is fine.",
        "medicine_reviews": [{"medicine": "Metformin", "assessment": "high_risk", "monitoring": []}],
        "questions": [],
    }
    fixed = consistency_validator.validate_and_repair(
        report,
        deterministic={"alerts": [{"severity": "critical", "drug_name": "Metformin"}]},
        patient={"age": 58, "sex": "M"},
        ctx_summary={"age_years": 58, "sex": "M", "egfr": 25.4},
    )
    assert fixed["summary_repaired"] is True
    assert any("differs from validated backend eGFR" in v["reason"] for v in fixed["consistency_violations"])


def test_consistency_validator_catches_paraphrased_appropriateness():
    report = {
        "summary": "Telmisartan is a good choice and well tolerated for this patient.",
        "medicine_reviews": [{"medicine": "Telmisartan", "assessment": "insufficient_evidence", "monitoring": []}],
        "questions": [],
    }
    fixed = consistency_validator.validate_and_repair(
        report,
        deterministic={"alerts": []},
        patient={"age": 58, "sex": "M"},
        ctx_summary={"age_years": 58, "sex": "M"},
    )
    assert fixed["summary_repaired"] is True
    assert "good choice" not in fixed["summary"].lower()
    assert "insufficient" in fixed["summary"].lower()
