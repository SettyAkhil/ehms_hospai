"""Clinical Narrative Consistency & Numerical Claim Validator for SmartRx V3.

Ensures the generated AI summary, medicine reviews, concerns, and clinical questions
never contradict structured assessments, deterministic safety findings, or patient
demographics/applicability.
"""
from __future__ import annotations

import re
from typing import Any

_PREG_TEXT_RE = re.compile(r"\b(pregnan\w*|lactat\w*|breastfeed\w*|trimester|teratogen\w*)\b", re.I)
_PAED_TEXT_RE = re.compile(r"\b(paediatric|pediatric|child|children|neonate|infant)\b", re.I)
_APPROPRIATE_RE = re.compile(
    r"\b(is\s+appropriate|are\s+appropriate|is\s+suitable|is\s+safe|well[\s-]supported|clearly\s+indicated|"
    r"good\s+choice|reasonable\s+option|well\s+tolerated|effective\s+for|can\s+be\s+continued|clinically\s+sound|fits\s+well)\b",
    re.I,
)
_EGFR_MENTION_RE = re.compile(r"\begfr\s*(?:of|=|:)?\s*(\d+(?:\.\d+)?)", re.I)


def _norm_sex(sex: Any) -> str | None:
    s = str(sex or "").strip().lower()
    if s in ("m", "male", "man", "boy"):
        return "M"
    if s in ("f", "female", "woman", "girl"):
        return "F"
    return None


def _build_grounded_summary(
    report: dict[str, Any],
    deterministic: dict[str, Any] | None,
    ctx_summary: dict[str, Any] | None,
) -> str:
    """Synthesize a strictly consistent, evidence-grounded summary from validated findings only."""
    med_reviews = report.get("medicine_reviews") or []
    alerts = (deterministic or {}).get("alerts") or []
    high_risk = [m["medicine"] for m in med_reviews if m.get("assessment") == "high_risk"]
    needs_rev = [m["medicine"] for m in med_reviews if m.get("assessment") == "requires_review"]
    insufficient = [m["medicine"] for m in med_reviews if m.get("assessment") == "insufficient_evidence"]
    supported = [m["medicine"] for m in med_reviews if m.get("assessment") in ("appropriate_within_scope", "conditionally_appropriate")]

    parts: list[str] = []
    if high_risk:
        egfr = (ctx_summary or {}).get("egfr")
        egfr_note = f" (validated eGFR {egfr:g} mL/min/1.73m²)" if isinstance(egfr, (int, float)) else ""
        parts.append(f"High-risk safety finding for {', '.join(high_risk)}{egfr_note} based on deterministic rules.")
    elif alerts:
        parts.append(f"{len(alerts)} safety finding(s) raised for clinician review.")

    if supported:
        parts.append(f"Supported by approved guideline evidence: {', '.join(supported)}.")
    if needs_rev:
        parts.append(f"Requires clinical review: {', '.join(needs_rev)}.")
    if insufficient:
        parts.append(f"Insufficient approved guideline evidence on file to confirm treatment suitability for {', '.join(insufficient)}.")

    if not parts:
        return "Clinical review completed; see individual medicine assessments and reference limitations below."
    return " ".join(parts)[:400]


def validate_and_repair(
    report: dict[str, Any],
    *,
    deterministic: dict[str, Any] | None = None,
    patient: dict[str, Any] | None = None,
    ctx_summary: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate narrative consistency, demographic applicability, and numerical claims."""
    patient = patient or {}
    ctx_summary = ctx_summary or {}
    violations: list[dict[str, Any]] = []

    sex = _norm_sex(ctx_summary.get("sex") or patient.get("sex"))
    age = ctx_summary.get("age_years") if ctx_summary.get("age_years") is not None else patient.get("age")
    try:
        age_f = float(age) if age not in (None, "") else None
    except (TypeError, ValueError):
        age_f = None
    pregnant = ctx_summary.get("pregnant") if ctx_summary.get("pregnant") is not None else patient.get("pregnant")
    lactating = ctx_summary.get("lactating") if ctx_summary.get("lactating") is not None else patient.get("lactating")

    # 1. Strip irrelevant pregnancy/lactation or paediatric questions
    if sex == "M" or (pregnant is False and lactating is False):
        kept_q = []
        for q in report.get("questions") or []:
            q_txt = f"{q.get('text', '')} {q.get('symptom', '')} {q.get('why', '')}"
            if _PREG_TEXT_RE.search(q_txt):
                violations.append({"field": "questions", "reason": "Removed irrelevant pregnancy/lactation question for non-applicable patient.", "text": q.get("text")})
                continue
            kept_q.append(q)
        report["questions"] = kept_q

    if age_f is not None and age_f >= 18:
        kept_q = []
        for q in report.get("questions") or []:
            q_txt = f"{q.get('text', '')} {q.get('symptom', '')} {q.get('why', '')}"
            if _PAED_TEXT_RE.search(q_txt):
                violations.append({"field": "questions", "reason": "Removed paediatric question for adult patient.", "text": q.get("text")})
                continue
            kept_q.append(q)
        report["questions"] = kept_q

    # 2. Validate numerical eGFR mentions in summary against backend ctx_summary["egfr"]
    summary = str(report.get("summary") or "")
    backend_egfr = ctx_summary.get("egfr")
    for m in _EGFR_MENTION_RE.finditer(summary):
        try:
            mentioned = float(m.group(1))
        except ValueError:
            continue
        if backend_egfr is None:
            violations.append({"field": "summary", "reason": f"Summary cited eGFR {mentioned} when backend eGFR is unavailable."})
        elif abs(mentioned - float(backend_egfr)) > 1.5:
            violations.append({"field": "summary", "reason": f"Summary cited eGFR {mentioned}, which differs from validated backend eGFR {backend_egfr}."})

    # 3. Check summary vs structured medicine_reviews & demographic applicability
    med_reviews = report.get("medicine_reviews") or []
    summary_needs_rebuild = False

    if (sex == "M" or (pregnant is False and lactating is False)) and _PREG_TEXT_RE.search(summary):
        violations.append({"field": "summary", "reason": "Summary mentioned pregnancy/lactation for a non-applicable patient."})
        summary_needs_rebuild = True

    if age_f is not None and age_f >= 18 and _PAED_TEXT_RE.search(summary):
        violations.append({"field": "summary", "reason": "Summary mentioned paediatric considerations for an adult patient."})
        summary_needs_rebuild = True

    for mr in med_reviews:
        med_name = str(mr.get("medicine") or "").strip()
        assess = mr.get("assessment")
        if not med_name:
            continue
        if assess in ("insufficient_evidence", "high_risk", "requires_review"):
            # Check if summary sentence mentioning this medicine falsely claims it is appropriate/safe
            for sent in re.split(r"[.;!?]+", summary):
                if med_name.lower() in sent.lower() and _APPROPRIATE_RE.search(sent):
                    violations.append({
                        "field": "summary",
                        "medicine": med_name,
                        "reason": f"Summary claimed '{med_name}' is appropriate/safe despite structured assessment '{assess}'.",
                    })
                    summary_needs_rebuild = True

    # Also sanitize benefit_for_patient / monitoring in medicine_reviews for irrelevant pregnancy notes
    for mr in med_reviews:
        if sex == "M" or (pregnant is False and lactating is False):
            mr["monitoring"] = [m for m in (mr.get("monitoring") or []) if not _PREG_TEXT_RE.search(str(m))]
            if _PREG_TEXT_RE.search(str(mr.get("benefit_for_patient") or "")):
                mr["benefit_for_patient"] = ""

    if summary_needs_rebuild or any(v["field"] == "summary" for v in violations):
        report["summary"] = _build_grounded_summary(report, deterministic, ctx_summary)
        report["summary_validated"] = True
        report["summary_repaired"] = True
    else:
        report["summary_repaired"] = False

    report["consistency_violations"] = violations
    return report
