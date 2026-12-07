"""Tests for the SmartRx 5-layer grounded explanation & post-call validator.

Covers the 7 failure modes + red flags + deterministic template fallback:
1. Unsuitable medicine outcome altered / softened by AI
2. Missed contraindication / missing red flag banner
3. Wrong dose / missing dose evidence ID
4. Unsupported alternative introduced when candidate_alternatives is empty
5. Missing data read as normal ("no allergies", "normal kidney function", etc.)
6. Unknown / hallucinated evidence ID
7. Multiple conditions / deterministic fallback on rejection
"""
import copy

from modules.smartrx.explanation import (
    build_deterministic_explanation,
    build_explanation_input,
    explain_with_validation,
    validate_explanation_output,
)


def _demo_input():
    return build_explanation_input(
        patient_context={
            "age": 22,
            "sex": "male",
            "weight_kg": None,
            "allergy_status": "unconfirmed",
            "egfr": {"value": None, "date": None},
            "lft": {"value": None, "date": None},
            "current_medications": {"status": "not_recorded", "items": []},
            "diagnosis": {
                "text": "Acute pharyngitis",
                "coded": "ICD-10 J02.x",
                "mapping_confirmed": False,
            },
            "clinical_score": None,
            "rapid_test": None,
        },
        prescription=[
            {
                "item_id": "rx1",
                "drug_id": "AZM-500",
                "name": "Azithromycin",
                "strength": "500 mg",
                "frequency": "OD",
                "duration_days": 3,
                "timing": "after food",
                "indication": "Acute pharyngitis",
            }
        ],
    )


def test_deterministic_explanation_passes_validator():
    inp = _demo_input()
    out = build_deterministic_explanation(inp)
    ok, violations = validate_explanation_output(inp, out)
    assert ok, violations
    assert out["medicines"][0]["outcome"] == "Review alternative"
    assert out["medicines"][0]["alert_severity"] == "medium"
    assert len(out["medicines"][0]["what_would_change_this"]) >= 1
    assert len(out["medicines"][0]["questions_for_prescriber"]) >= 1
    assert any(g["field"] == "weight" for g in out["medicines"][0]["data_gaps"])


def test_failure_1_outcome_altered_rejected():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["outcome"] = "Appropriate"
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("outcome" in v for v in violations)


def test_failure_2_red_flag_missing_from_banner_rejected():
    inp = _demo_input()
    inp["engine_findings"][0]["red_flags"] = ["CRITICAL: Penicillin anaphylaxis history"]
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["plan_summary"]["banner"] = None
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("Red flag" in v for v in violations)


def test_failure_3_claim_without_evidence_id_rejected():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["fields"]["dose_assessment"] = {
        "text": "Give 500 mg daily.",
        "evidence_ids": [],
        "provenance": "ai_wording",
        "status": "ok",
    }
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("no evidence_ids" in v for v in violations)


def test_failure_4_unsupported_alternative_rejected():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["fields"]["alternatives"] = {
        "text": "Switch to Amoxicillin 500 mg TDS.",
        "evidence_ids": ["E02"],
        "provenance": "ai_wording",
        "status": "ok",
    }
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("unsupported drug" in v for v in violations)


def test_failure_5_missing_data_read_as_normal_rejected():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["fields"]["patient_suitability"] = {
        "text": "Patient has no allergies and normal kidney function.",
        "evidence_ids": ["E07"],
        "provenance": "ai_wording",
        "status": "ok",
    }
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("allergy_confirmation" in v for v in violations)
    assert any("creatinine" in v for v in violations)


def test_failure_6_unknown_evidence_id_rejected():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["fields"]["clinical_indication"]["evidence_ids"] = ["E999"]
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("E999" in v for v in violations)


def test_failure_7_explain_with_validation_falls_back_on_rejection():
    inp = _demo_input()
    bad = copy.deepcopy(build_deterministic_explanation(inp))
    bad["medicines"][0]["outcome"] = "Appropriate"
    res = explain_with_validation(inp, candidate_output=bad)
    assert res["validated"] is False
    assert res["fallback_used"] is True
    assert res["report"]["medicines"][0]["outcome"] == "Review alternative"


def test_p1_fields_cardiac_and_recent_antibiotics_tracked():
    inp = _demo_input()
    assert "icd10_coding" not in inp["missing_data"]  # _demo_input sets ICD-10 J02.x
    assert "recent_antibiotics_3m" in inp["missing_data"]
    assert "cardiac_qtc" in inp["missing_data"]
    out = build_deterministic_explanation(inp)
    gaps = {g["field"] for g in out["medicines"][0]["data_gaps"]}
    assert "recent_antibiotics_3m" in gaps
    assert "cardiac_qtc" in gaps

    bad = copy.deepcopy(out)
    bad["medicines"][0]["fields"]["risk_assessment"] = {
        "text": "Normal ECG and no recent antibiotics.",
        "evidence_ids": ["E03"],
        "provenance": "ai_wording",
        "status": "ok",
    }
    ok, violations = validate_explanation_output(inp, bad)
    assert not ok
    assert any("cardiac_qtc" in v for v in violations)
    assert any("recent_antibiotics_3m" in v for v in violations)


def test_antibiogram_low_susceptibility_flags_review_alternative():
    inp = build_explanation_input(
        patient_context={
            "age": 22, "sex": "male", "weight_kg": 70, "allergy_status": "confirmed",
            "egfr": {"value": 100, "date": "2026-12-01"}, "lft": {"value": "none", "date": "2026-12-01"},
            "current_medications": {"status": "confirmed", "items": []},
            "diagnosis": {"text": "Acute pharyngitis", "coded": "J02.9", "mapping_confirmed": True},
            "clinical_score": 3, "rapid_test": None,
            "recent_antibiotics_3m": {"status": "confirmed_none", "agents": []},
            "cardiac_qtc": {"status": "confirmed_none", "qtc_ms": None},
        },
        prescription=[{"item_id": "rx1", "name": "Azithromycin", "strength": "500 mg", "frequency": "OD", "duration_days": 3}],
        antibiogram_rows=[{"organism": "Streptococcus pyogenes", "antibiotic": "Azithromycin", "susceptibility_pct": 62.0}],
    )
    finding = inp["engine_findings"][0]
    assert finding["outcome"] == "Review alternative"
    assert finding["alert_severity"] == "medium"
    assert any(r.get("code") == "LOCAL_ANTIBIOGRAM_LOW_SUSCEPTIBILITY" and "E08" in r.get("evidence_ids", []) for r in finding["reasons"])
