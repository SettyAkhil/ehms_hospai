"""Patient Applicability Validation for SmartRx V3.

Evaluates every retrieved evidence record / fact against the verified patient context
BEFORE it is passed to vLLM, assigning one of:
  - APPLICABLE
  - CONDITIONALLY_APPLICABLE
  - NOT_APPLICABLE
  - PATIENT_DATA_REQUIRED
  - APPLICABILITY_UNCERTAIN

Prevents irrelevant warnings (e.g. pregnancy/breastfeeding for a male patient, or
paediatric-only dosing for an adult) from polluting patient-specific AI reasoning,
while preserving full reference data for the expandable evidence viewer.
"""
from __future__ import annotations

import re
from typing import Any

APPLICABILITY_STATUSES = (
    "APPLICABLE",
    "CONDITIONALLY_APPLICABLE",
    "NOT_APPLICABLE",
    "PATIENT_DATA_REQUIRED",
    "APPLICABILITY_UNCERTAIN",
)

_PREGNANCY_RE = re.compile(r"\b(pregnan\w*|lactat\w*|breastfeed\w*|teratogen\w*|fetal|foetal|trimester)\b", re.I)
_PAEDIATRIC_RE = re.compile(r"\b(paediatric|pediatric|child|children|neonate|infant|adolescent)\b", re.I)
_GERIATRIC_RE = re.compile(r"\b(geriatric|elderly|older adult)\b", re.I)
_RENAL_RE = re.compile(r"\b(egfr|creatinine|renal|kidney|ckd)\b", re.I)
_HEPATIC_RE = re.compile(r"\b(hepatic|liver|child-pugh|alt|ast|cirrhosis)\b", re.I)


def _norm_sex(sex: Any) -> str | None:
    s = str(sex or "").strip().lower()
    if s in ("m", "male", "man", "boy"):
        return "M"
    if s in ("f", "female", "woman", "girl"):
        return "F"
    return None


def _age_years(patient: dict[str, Any], ctx_summary: dict[str, Any] | None = None) -> float | None:
    raw = (ctx_summary or {}).get("age_years")
    if raw is None:
        raw = patient.get("age")
    try:
        return float(raw) if raw not in (None, "") else None
    except (TypeError, ValueError):
        return None


def evaluate_fact_applicability(
    fact: dict[str, Any],
    *,
    patient: dict[str, Any] | None = None,
    ctx_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Evaluate a single retrieved evidence/fact against the patient's verified context."""
    patient = patient or {}
    ctx_summary = ctx_summary or {}
    text = f"{fact.get('kind') or ''} {fact.get('text') or ''}"
    sex = _norm_sex(ctx_summary.get("sex") or patient.get("sex"))
    age = _age_years(patient, ctx_summary)
    pregnant = ctx_summary.get("pregnant") if ctx_summary.get("pregnant") is not None else patient.get("pregnant")
    lactating = ctx_summary.get("lactating") if ctx_summary.get("lactating") is not None else patient.get("lactating")
    egfr = ctx_summary.get("egfr") if ctx_summary.get("egfr") is not None else patient.get("egfr")
    creatinine = patient.get("creatinine_mg_dl")
    liver = ctx_summary.get("liver_class") or patient.get("liver_disease")

    # 1. Pregnancy / lactation applicability
    if _PREGNANCY_RE.search(text) or fact.get("kind") == "reproductive_risk":
        if sex == "M":
            return {**fact, "applicability_status": "NOT_APPLICABLE", "applicability_reason": "Patient sex is male; pregnancy/lactation precautions do not apply."}
        if age is not None and (age < 12 or age > 55):
            return {**fact, "applicability_status": "NOT_APPLICABLE", "applicability_reason": f"Patient age ({age:g} y) is outside typical reproductive window."}
        if pregnant is True or lactating is True:
            return {**fact, "applicability_status": "APPLICABLE", "applicability_reason": "Patient is documented as pregnant or lactating."}
        if pregnant is False and lactating is False:
            return {**fact, "applicability_status": "NOT_APPLICABLE", "applicability_reason": "Patient is documented as not pregnant and not lactating."}
        return {**fact, "applicability_status": "PATIENT_DATA_REQUIRED", "applicability_reason": "Reproductive/pregnancy status not documented for female patient of childbearing potential."}

    # 2. Paediatric / geriatric applicability
    if _PAEDIATRIC_RE.search(text) and age is not None and age >= 18:
        return {**fact, "applicability_status": "NOT_APPLICABLE", "applicability_reason": f"Paediatric rule not applicable to adult patient ({age:g} y)."}
    if _GERIATRIC_RE.search(text) and age is not None and age < 65:
        return {**fact, "applicability_status": "NOT_APPLICABLE", "applicability_reason": f"Geriatric rule not applicable to patient aged {age:g} y."}

    # 3. Renal applicability
    if _RENAL_RE.search(text):
        if egfr is None and creatinine is None:
            return {**fact, "applicability_status": "PATIENT_DATA_REQUIRED", "applicability_reason": "Renal evidence requires serum creatinine or eGFR."}
        return {**fact, "applicability_status": "APPLICABLE", "applicability_reason": "Renal function is documented."}

    # 4. Hepatic applicability
    if _HEPATIC_RE.search(text) or fact.get("kind") == "liver_rule":
        if not liver or str(liver).lower() == "none":
            return {**fact, "applicability_status": "CONDITIONALLY_APPLICABLE", "applicability_reason": "Hepatic precaution; liver status is normal or undocumented."}
        return {**fact, "applicability_status": "APPLICABLE", "applicability_reason": "Patient has documented liver condition."}

    if fact.get("status") in ("approved", "active"):
        return {**fact, "applicability_status": "APPLICABLE", "applicability_reason": "Approved clinical rule applies to general patient context."}

    return {**fact, "applicability_status": "CONDITIONALLY_APPLICABLE", "applicability_reason": "Reference evidence; verify clinical applicability."}


def filter_facts_for_model(
    facts: list[dict[str, Any]],
    *,
    patient: dict[str, Any] | None = None,
    ctx_summary: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return (model_facts, all_evaluated_facts). NOT_APPLICABLE facts are excluded from the vLLM prompt."""
    evaluated = [evaluate_fact_applicability(f, patient=patient, ctx_summary=ctx_summary) for f in facts]
    model_facts = [f for f in evaluated if f.get("applicability_status") != "NOT_APPLICABLE"]
    return model_facts, evaluated
