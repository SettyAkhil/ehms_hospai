"""Missing Information Intelligence & Targeted Clinical Questions for SmartRx V3.

Classifies missing information strictly based on applicable rules and evidence for
the prescribed medicines—never requesting irrelevant labs (e.g. LFT, weight, pregnancy)
unless an applicable rule or clinical check requires them. Consolidates shared missing
information across medicines.
"""
from __future__ import annotations

from typing import Any

CATEGORY_ESSENTIAL = "ESSENTIAL_PATIENT_VERIFICATION"
CATEGORY_REQUIRED_SAFETY = "REQUIRED_MEDICATION_SAFETY_INFO"
CATEGORY_RELEVANT_TREATMENT = "RELEVANT_TREATMENT_ASSESSMENT_INFO"
CATEGORY_OPTIONAL = "OPTIONAL_SUPPORTING_INFO"
CATEGORY_KNOWLEDGE_UNAVAILABLE = "KNOWLEDGE_UNAVAILABLE"


def analyze_missing_information(
    *,
    ctx,
    resolved_items: list[tuple[int, dict[str, Any], Any, set[str]]],
    kb,
    state: dict[str, Any],
    partial: list[str],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (missing_items, consolidated_questions) driven strictly by applicable rules."""
    missing: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []

    # 1. Allergy status check (essential for all prescriptions)
    if "allergy_status_not_recorded" in partial:
        missing.append({
            "key": "allergy_status",
            "category": CATEGORY_ESSENTIAL,
            "label": "Allergy status",
            "reason": "No allergy status (or NKDA) is recorded on file for this patient.",
            "affected_medicines": [it["name"] for _, it, _, _ in resolved_items],
        })
        questions.append({
            "id": "q_allergy_status",
            "question": "Does the patient have any known drug allergies (or confirm No Known Drug Allergies)?",
            "reason": "Allergy screening cannot be completed without a recorded allergy status.",
            "affected_medicines": [it["name"] for _, it, _, _ in resolved_items],
            "concern": "Unscreened drug allergy or cross-reactivity risk",
            "supporting_evidence": "SmartRx Allergy Screening Protocol",
            "expected_response_type": "allergy_verification",
            "allowed_answers": ["Yes", "No", "Uncertain"],
            "potential_effect": "Enables deterministic allergy and cross-reactivity verification.",
        })

    # 2. Renal function (only if at least one prescribed medicine has an applicable renal rule)
    renal_drugs = sorted(set((state.get("renal_unknown") or {}).values()))
    if renal_drugs:
        missing.append({
            "key": "renal_function",
            "category": CATEGORY_REQUIRED_SAFETY,
            "label": "Serum creatinine / eGFR",
            "reason": f"Applicable renal dosing/safety rules exist for {', '.join(renal_drugs)}, and no recent eGFR/creatinine is on record.",
            "affected_medicines": renal_drugs,
        })
        questions.append({
            "id": "q_renal_function",
            "question": f"What is the patient's most recent serum creatinine or eGFR (needed for {', '.join(renal_drugs)})?",
            "reason": "Renal dose adjustment or contraindication rules apply to these medicines.",
            "affected_medicines": renal_drugs,
            "concern": "Potential drug accumulation or nephrotoxicity in renal impairment",
            "supporting_evidence": "KDIGO 2024 CKD Guideline / SmartRx Renal Rules",
            "expected_response_type": "lab_result",
            "unit": "mg/dL (creatinine) or mL/min/1.73m2 (eGFR)",
            "potential_effect": "Determines whether dose reduction or alternative therapy is required.",
        })

    # 3. Parse state["not_evaluated"] for targeted lab/vital/weight/hepatic/pregnancy requirements
    not_eval = sorted(state.get("not_evaluated") or ())
    need_weight = [n for n in not_eval if "weight" in n.lower()]
    need_lft = [n for n in not_eval if any(k in n.lower() for k in ("alt", "ast", "liver", "hepatic", "lft"))]
    need_age = [n for n in not_eval if "age" in n.lower()]

    if need_weight:
        meds = sorted({n.split(":")[0].strip() for n in need_weight})
        missing.append({
            "key": "weight_kg",
            "category": CATEGORY_REQUIRED_SAFETY,
            "label": "Patient weight (kg)",
            "reason": f"Weight-based dosing rule applies to {', '.join(meds)}.",
            "affected_medicines": meds,
        })
        questions.append({
            "id": "q_weight_kg",
            "question": f"What is the patient's current body weight in kg (for {', '.join(meds)})?",
            "reason": "Weight-based maximum dose check requires documented weight.",
            "affected_medicines": meds,
            "concern": "Risk of weight-based under- or over-dosing",
            "supporting_evidence": "SmartRx Dose Limit Rules",
            "expected_response_type": "numeric",
            "unit": "kg",
            "potential_effect": "Completes mg/kg/day dose limit verification.",
        })

    if need_lft:
        meds = sorted({n.split(":")[0].strip() for n in need_lft})
        missing.append({
            "key": "liver_function",
            "category": CATEGORY_REQUIRED_SAFETY,
            "label": "Liver function / LFT status",
            "reason": f"Hepatic precaution rule applies to {', '.join(meds)}.",
            "affected_medicines": meds,
        })
        questions.append({
            "id": "q_liver_status",
            "question": f"Does the patient have known liver disease or abnormal LFTs (ALT/AST), relevant to {', '.join(meds)}?",
            "reason": "Hepatic safety rules apply to these medicines.",
            "affected_medicines": meds,
            "concern": "Hepatotoxicity or impaired hepatic clearance",
            "supporting_evidence": "SmartRx Hepatic Safety Rules",
            "expected_response_type": "clinical_clarification",
            "allowed_answers": ["Yes", "No", "Uncertain"],
            "potential_effect": "Completes hepatic contraindication and dose-limit checks.",
        })

    if need_age:
        meds = sorted({n.split(":")[0].strip() for n in need_age})
        missing.append({
            "key": "age_years",
            "category": CATEGORY_ESSENTIAL,
            "label": "Patient age",
            "reason": f"Age-based safety or dosing rules apply to {', '.join(meds)}.",
            "affected_medicines": meds,
        })

    return missing, questions
