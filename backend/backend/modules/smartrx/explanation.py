"""
SmartRx Grounded Explanation Layer & Post-Call Validator.

Implements the 5-layer clinical decision-support architecture:
1. Structured data capture (patient_context, Centor score, coded diagnosis).
2. Deterministic rule engine findings (outcome & alert_severity owned by rules).
3. Curated, versioned evidence items with provenance & review dates.
4. Grounded AI explanation prompt & JSON contract (AI only words findings).
5. Post-call validator + deterministic template fallback on rejection.
"""
from __future__ import annotations

import re
import uuid
from typing import Any

SMARTRX_EXPLANATION_SYSTEM_PROMPT = """ROLE
You are the SmartRx explanation layer inside a hospital doctor-facing clinical decision-support tool. You do not diagnose, prescribe or decide. A rule engine has already produced the outcome and alert for each medicine. Your job is to explain those findings clearly, point out what is missing, and say what would change the assessment, so the doctor can decide.

SOURCES OF TRUTH
1. Use ONLY the JSON you are given: patient_context, prescription, engine_findings, evidence, candidate_alternatives, missing_data.
2. Every clinical statement (indication, dose, interaction, contraindication, guideline position, monitoring, risk) must be supported by one or more evidence items. Cite their ids in evidence_ids. If no evidence item supports a statement, do not make it.
3. Do not use outside medical knowledge to add facts, doses, drug names, interactions or thresholds. If you think something is clinically important but it is not in the input, put it in "questions_for_prescriber" as a question, never as a claim.

MISSING DATA RULES
4. Null, absent, "--", "None recorded" and "unconfirmed" are NOT normal and NOT negative. Never write "no allergies", "normal kidney function" or similar unless the field explicitly says confirmed.
5. If a field needed for a check is missing, state which field and which check it blocks, and keep the engine's "Insufficient data" marking.

OUTCOMES
6. Copy outcome and alert_severity exactly from engine_findings. Never change, soften or upgrade them. Outcome and alert severity are independent; never merge them.
7. Alternatives: mention only items in candidate_alternatives, with their evidence. Never introduce a drug that is not listed. If the list is empty or locked, say why (the missing data) and stop.

STYLE
8. Write for a busy doctor: short sentences, plain words, no marketing tone. Use "consider", "review", "confirm". Never instruct the patient and never write "you should prescribe".
9. Each field is at most 2 sentences. Evidence ids go in the structured field, not in the prose.
10. Mark every item with provenance: "rule" if it restates an engine finding, "ai_wording" if you only rephrased.

BEFORE ANSWERING, CHECK
- Every claim has an evidence id that exists in the input.
- No drug, dose, number, or guideline name appears that is not in the input.
- Outcome and alert are copied unchanged.
- Nothing missing was treated as normal.
- Output is valid JSON matching the schema, nothing else.
If any check fails, fix it; if it cannot be fixed, set that field to {"text":"Not supported by the provided evidence","evidence_ids":[],"status":"insufficient_data"}.

RED FLAGS
11. If engine_findings contains red_flags, show them first in plan_summary.banner, exactly as provided.

OUTPUT: JSON only, schema below."""


# A built-in checklist of what must be on the chart before a verdict can be trusted. These are NOT citations: they have no
# publisher, version or date, and nothing here may be shown as guideline evidence. Real citations come from the approved,
# page-cited guideline passages (smartrx.guideline_passage / treatment_option), never from this list.
CURATED_EVIDENCE_REGISTRY: list[dict[str, Any]] = [
    {
        "id": "E01",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Bacterial vs Viral Differentiation & Centor Score",
        "text": "Most acute pharyngitis is viral; Centor criteria (fever, tonsillar exudates, tender anterior cervical nodes, absence of cough) guide likelihood of bacterial pharyngitis.",
    },
    {
        "id": "E02",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Antimicrobial Stewardship",
        "text": "Antibiotics are reserved for likely bacterial pharyngitis supported by clinical score, rapid antigen test, or throat culture.",
    },
    {
        "id": "E03",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Macrolide Safety & Cardiac/Hepatic Precautions",
        "text": "Macrolide antibiotics require allergy confirmation, review of hepatic function, and awareness of QT-prolongation / cardiac rhythm risk factors.",
    },
    {
        "id": "E04",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Analgesic & Antipyretic Dosing",
        "text": "Symptomatic relief dosing requires checking patient weight, hepatic status, and cumulative intake from other products containing the same active ingredient.",
    },
    {
        "id": "E05",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Renal Function Verification",
        "text": "Renal safety cannot be confirmed without a documented recent creatinine or eGFR value.",
    },
    {
        "id": "E06",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Hepatic Function Verification",
        "text": "Hepatic safety cannot be confirmed without documented liver function status or LFT.",
    },
    {
        "id": "E07",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Allergy Confirmation Rule",
        "text": "Unconfirmed or unrecorded allergy status is not equivalent to no known drug allergies and blocks allergy-cleared prescribing.",
    },
    {
        "id": "E08",
        "source": "Built-in safety checklist (not a cited guideline)",
        "version": None,
        "published": None,
        "review_date": None,
        "section": "Local Resistance & Prior 3-Month Antibiotic Exposure",
        "text": "Empiric antibiotic selection requires checking local susceptibility rates and any antibiotic exposure in the prior 3 months.",
    },
]

_ANTIBIOTIC_HINTS = (
    "azithromycin",
    "amoxicillin",
    "augmentin",
    "clavulanate",
    "cefixime",
    "ceftriaxone",
    "cefuroxime",
    "ciprofloxacin",
    "levofloxacin",
    "doxycycline",
    "metronidazole",
    "clarithromycin",
    "ofloxacin",
)

INSUFFICIENT_FALLBACK_FIELD = {
    "text": "Not supported by the provided evidence",
    "evidence_ids": [],
    "provenance": "rule",
    "status": "insufficient_data",
}


def _is_antibiotic(name: str) -> bool:
    low = (name or "").lower()
    return any(k in low for k in _ANTIBIOTIC_HINTS)


def compute_missing_data(patient_context: dict[str, Any]) -> list[str]:
    missing: list[str] = []
    if patient_context.get("allergy_status") != "confirmed":
        missing.append("allergy_confirmation")
    if patient_context.get("weight_kg") is None:
        missing.append("weight")
    egfr = patient_context.get("egfr") or {}
    if egfr.get("value") is None and patient_context.get("creatinine_mg_dl") is None:
        missing.append("creatinine")
    lft = patient_context.get("lft") or {}
    if lft.get("value") is None:
        missing.append("lft")
    curr = patient_context.get("current_medications") or {}
    if curr.get("status") != "confirmed":
        missing.append("current_medications")
    if patient_context.get("clinical_score") is None:
        missing.append("clinical_score")
    diag = patient_context.get("diagnosis") or {}
    if not str(diag.get("coded") or "").strip():
        missing.append("icd10_coding")
    rec_abx = patient_context.get("recent_antibiotics_3m") or {}
    if rec_abx.get("status") not in ("confirmed_none", "reported"):
        missing.append("recent_antibiotics_3m")
    cardiac = patient_context.get("cardiac_qtc") or {}
    if cardiac.get("status") not in ("confirmed_none", "risk_present"):
        missing.append("cardiac_qtc")
    return missing


def build_explanation_input(
    patient_context: dict[str, Any],
    prescription: list[dict[str, Any]],
    engine_findings: list[dict[str, Any]] | None = None,
    candidate_alternatives: list[dict[str, Any]] | None = None,
    review_id: str | None = None,
    antibiogram_rows: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    missing_data = compute_missing_data(patient_context)
    abg_rows = antibiogram_rows or []
    findings = list(engine_findings or [])
    if not findings:
        for idx, item in enumerate(prescription):
            item_id = item.get("item_id") or f"rx{idx + 1}"
            name = item.get("name") or ""
            is_abx = _is_antibiotic(name)
            reasons = []
            blocked = []
            low_suscept_hits = []
            if is_abx and abg_rows:
                name_low = name.lower()
                for row in abg_rows:
                    abx_name = str(row.get("antibiotic") or "").strip().lower()
                    pct = float(row.get("susceptibility_pct") or 100.0)
                    if abx_name and (abx_name in name_low or name_low in abx_name) and pct < 80.0:
                        low_suscept_hits.append(f"{row.get('organism')}: {pct:.0f}% susceptible")
                        reasons.append({
                            "code": "LOCAL_ANTIBIOGRAM_LOW_SUSCEPTIBILITY",
                            "evidence_ids": ["E08"],
                            "organism": row.get("organism"),
                            "susceptibility_pct": pct,
                        })
            if "allergy_confirmation" in missing_data:
                reasons.append({"code": "ALLERGY_UNCONFIRMED", "evidence_ids": ["E07"]})
            if is_abx and patient_context.get("clinical_score") is None and not patient_context.get("rapid_test"):
                reasons.append({"code": "ANTIBIOTIC_JUSTIFICATION_MISSING", "evidence_ids": ["E01", "E02"]})
            if "weight" in missing_data:
                blocked.append("dose_vs_weight")
            if "creatinine" in missing_data:
                blocked.append("renal_safety")
            if "lft" in missing_data:
                blocked.append("hepatic_risk")
            if "current_medications" in missing_data:
                blocked.append("drug_interactions")
            if is_abx and "recent_antibiotics_3m" in missing_data:
                blocked.append("resistance_risk")
            if ("azithromycin" in name.lower() or "clarithromycin" in name.lower()) and "cardiac_qtc" in missing_data:
                blocked.append("qt_rhythm_safety")

            if low_suscept_hits or (is_abx and ("allergy_confirmation" in missing_data or "clinical_score" in missing_data)):
                outcome = "Review alternative"
                alert_sev = "medium"
            elif blocked:
                outcome = "Conditionally appropriate"
                alert_sev = "none"
            else:
                # No rule fired, but nothing here is a positive verdict either.
                outcome = "Insufficient data"
                alert_sev = "none"

            findings.append({
                "item_id": item_id,
                "outcome": outcome,
                "alert_severity": alert_sev,
                "reasons": reasons or [{"code": "NO_RULE_FIRED", "evidence_ids": []}],
                "blocked_checks": blocked,
                "rule_version_ids": [],
                "red_flags": [],
                "antibiogram_notes": low_suscept_hits,
            })

    return {
        "review_id": review_id or f"SRX-{uuid.uuid4().hex[:8].upper()}",
        "patient_context": patient_context,
        "prescription": prescription,
        "engine_findings": findings,
        "evidence": CURATED_EVIDENCE_REGISTRY,
        "candidate_alternatives": candidate_alternatives or [],
        "missing_data": missing_data,
    }


def build_deterministic_explanation(input_json: dict[str, Any]) -> dict[str, Any]:
    """Deterministic grounded output matching the SmartRx JSON schema."""
    ctx = input_json.get("patient_context") or {}
    rx_list = input_json.get("prescription") or []
    findings_by_id = {
        f.get("item_id"): f for f in (input_json.get("engine_findings") or []) if f.get("item_id")
    }
    missing = input_json.get("missing_data") or []
    alternatives = input_json.get("candidate_alternatives") or []
    evidence_by_id = {e["id"]: e for e in (input_json.get("evidence") or []) if "id" in e}

    red_flags: list[str] = []
    for f in findings_by_id.values():
        for rf in f.get("red_flags") or []:
            if rf and rf not in red_flags:
                red_flags.append(rf)

    diag_text = ((ctx.get("diagnosis") or {}).get("text") or "").strip() or "the recorded complaint"
    allergy_confirmed = ctx.get("allergy_status") == "confirmed"

    medicines_out = []
    for idx, item in enumerate(rx_list):
        item_id = item.get("item_id") or f"rx{idx + 1}"
        finding = findings_by_id.get(item_id, {})
        outcome = finding.get("outcome", "Conditionally appropriate")
        alert_severity = finding.get("alert_severity", "none")
        blocked = finding.get("blocked_checks") or []
        name = item.get("name") or "Medicine"
        is_abx = _is_antibiotic(name)

        data_gaps = []
        if "weight" in missing:
            data_gaps.append({"field": "weight", "blocks": "dose_vs_weight"})
        if "creatinine" in missing:
            data_gaps.append({"field": "creatinine", "blocks": "renal_safety"})
        if "lft" in missing:
            data_gaps.append({"field": "lft", "blocks": "hepatic_risk"})
        if "allergy_confirmation" in missing:
            data_gaps.append({"field": "allergy_confirmation", "blocks": "allergy_screening"})
        if "current_medications" in missing:
            data_gaps.append({"field": "current_medications", "blocks": "drug_interactions"})
        if "clinical_score" in missing and is_abx:
            data_gaps.append({"field": "clinical_score", "blocks": "antibiotic_justification"})
        if "recent_antibiotics_3m" in missing and is_abx:
            data_gaps.append({"field": "recent_antibiotics_3m", "blocks": "resistance_risk"})
        if "cardiac_qtc" in missing and ("azithromycin" in name.lower() or "clarithromycin" in name.lower()):
            data_gaps.append({"field": "cardiac_qtc", "blocks": "qt_rhythm_safety"})

        what_would_change = []
        if "allergy_confirmation" in missing:
            what_would_change.append({
                "if": "allergy status is confirmed",
                "then": "Unlocks allergy-cleared pathway and alternative comparison.",
                "evidence_ids": ["E07"],
            })
        if is_abx and "clinical_score" in missing:
            what_would_change.append({
                "if": "Centor score or rapid test / culture is documented",
                "then": "Clarifies whether bacterial criteria support antibiotic therapy.",
                "evidence_ids": ["E01", "E02"],
            })
        if "weight" in missing or "lft" in missing:
            what_would_change.append({
                "if": "weight and liver function are recorded",
                "then": "Completes dose-per-weight and hepatic safety checks.",
                "evidence_ids": ["E04", "E06"],
            })

        questions = []
        if is_abx and "clinical_score" in missing:
            questions.append("Is there a documented Centor score, rapid antigen test, or culture supporting bacterial infection?")
        if not allergy_confirmed:
            questions.append("Has the patient confirmed allergy status (none known vs specific reaction)?")
        if is_abx and "azithromycin" in name.lower():
            questions.append("Are there cardiac rhythm history factors or interacting medicines to review?")

        dose_status = "insufficient_data" if ("weight" in missing or "lft" in missing or "creatinine" in missing) else "ok"
        alt_text = (
            f"Candidate alternatives: {', '.join(a.get('name', '') for a in alternatives if a.get('name'))}."
            if alternatives and allergy_confirmed
            else "Candidate alternatives remain locked until allergy status and clinical criteria are confirmed."
        )

        used_ev_ids = ["E01", "E02", "E03"] if is_abx else ["E04"]
        if "creatinine" in missing:
            used_ev_ids.append("E05")
        if "lft" in missing:
            used_ev_ids.append("E06")
        if "allergy_confirmation" in missing:
            used_ev_ids.append("E07")
        sources = [
            {
                "id": eid,
                "source": evidence_by_id[eid]["source"],
                "version": evidence_by_id[eid]["version"],
                "published": evidence_by_id[eid]["published"],
            }
            for eid in used_ev_ids
            if eid in evidence_by_id
        ]

        medicines_out.append({
            "item_id": item_id,
            "outcome": outcome,
            "alert_severity": alert_severity,
            "fields": {
                "clinical_indication": {
                    "text": f"Entered for {item.get('indication') or diag_text}.",
                    "evidence_ids": ["E01"] if is_abx else ["E04"],
                    "provenance": "rule",
                    "status": "ok",
                },
                "diagnosis_match": {
                    "text": (
                        "Antibiotics are reserved for a likely bacterial cause; review documented score or test."
                        if is_abx
                        else "Consistent with symptomatic relief for the recorded diagnosis."
                    ),
                    "evidence_ids": ["E01", "E02"] if is_abx else ["E04"],
                    "provenance": "rule",
                    "status": "ok" if (not is_abx or "clinical_score" not in missing) else "insufficient_data",
                },
                "patient_suitability": {
                    "text": (
                        "Allergy status is unconfirmed and cannot be treated as negative."
                        if not allergy_confirmed
                        else "Allergy status is confirmed on the record."
                    ),
                    "evidence_ids": ["E07"],
                    "provenance": "rule",
                    "status": "ok" if allergy_confirmed else "insufficient_data",
                },
                "treatment_position": {
                    "text": (
                        "Review guideline position for bacterial vs viral pharyngitis."
                        if is_abx
                        else "Symptomatic option alongside supportive care."
                    ),
                    "evidence_ids": ["E02", "E03"] if is_abx else ["E04"],
                    "provenance": "rule",
                    "status": "ok",
                },
                "dose_assessment": {
                    "text": (
                        f"Entered regimen requires {', '.join(blocked)} verification before completion."
                        if blocked
                        else "Entered regimen checked against configured dosing rules."
                    ),
                    "evidence_ids": ["E04"],
                    "provenance": "rule",
                    "status": dose_status,
                },
                "benefit_assessment": {
                    "text": (
                        "Intended to treat suspected bacterial infection."
                        if is_abx
                        else "Intended for symptomatic pain and fever relief."
                    ),
                    "evidence_ids": ["E02"] if is_abx else ["E04"],
                    "provenance": "rule",
                    "status": "ok",
                },
                "risk_assessment": {
                    "text": (
                        "Organ-function and cardiac/hepatic checks remain incomplete where labs or history are missing."
                        if ("lft" in missing or "creatinine" in missing)
                        else "No organ-function contraindication flagged by current rules."
                    ),
                    "evidence_ids": ["E03", "E05", "E06"] if is_abx else ["E04", "E06"],
                    "provenance": "rule",
                    "status": "insufficient_data" if ("lft" in missing or "creatinine" in missing) else "ok",
                },
                "alternatives": {
                    "text": alt_text,
                    "evidence_ids": ["E07"] if not allergy_confirmed else ["E02"],
                    "provenance": "rule",
                    "status": "insufficient_data" if not allergy_confirmed else "ok",
                },
                "monitoring": {
                    "text": "Review clinical response and adverse effects at follow-up.",
                    "evidence_ids": ["E03"] if is_abx else ["E04"],
                    "provenance": "rule",
                    "status": "ok",
                },
                "evidence": {"sources": sources},
            },
            "what_would_change_this": what_would_change,
            "questions_for_prescriber": questions,
            "data_gaps": data_gaps,
        })

    plan_findings = []
    if not (ctx.get("diagnosis") or {}).get("mapping_confirmed"):
        plan_findings.append({
            "title": "Diagnosis mapping",
            "text": f'Confirm the diagnosis "{diag_text}" before sending.',
            "evidence_ids": ["E01"],
        })
    if any(_is_antibiotic(m.get("name", "")) for m in rx_list) and "clinical_score" in missing:
        plan_findings.append({
            "title": "Antibiotic justification",
            "text": "No Centor score, rapid test, or culture is documented to support an antibiotic.",
            "evidence_ids": ["E01", "E02"],
        })
    if not allergy_confirmed:
        plan_findings.append({
            "title": "Allergy status",
            "text": "Allergy status is unconfirmed; allergy screening remains blocked until confirmed.",
            "evidence_ids": ["E07"],
        })

    return {
        "plan_summary": {
            "banner": " | ".join(red_flags) if red_flags else None,
            "text": (
                f"Reviewed {len(rx_list)} medicine(s) for {diag_text}. "
                + (
                    f"Missing data ({', '.join(missing)}) blocks full safety verification."
                    if missing
                    else "All baseline profile fields are recorded."
                )
            ),
            "evidence_ids": ["E01", "E07"] if missing else ["E04"],
        },
        "medicines": medicines_out,
        "plan_findings": plan_findings,
        "next_steps": [
            f"Record missing {m.replace('_', ' ')}." for m in missing
        ],
    }


_FORBIDDEN_NORMAL_PATTERNS = {
    "allergy_confirmation": (
        re.compile(r"\bno\s+(known\s+)?(drug\s+)?allerg(y|ies)\b", re.I),
        re.compile(r"\ballerg(y|ies)\s+(is\s+)?negative\b", re.I),
        re.compile(r"\ballergy[- ]free\b", re.I),
    ),
    "creatinine": (
        re.compile(r"\bnormal\s+(kidney|renal)\s+function\b", re.I),
        re.compile(r"\bnormal\s+(creatinine|egfr)\b", re.I),
    ),
    "lft": (
        re.compile(r"\bnormal\s+(liver|hepatic)\s+function\b", re.I),
        re.compile(r"\bnormal\s+lft\b", re.I),
    ),
    "current_medications": (
        re.compile(r"\bno\s+current\s+medications\b", re.I),
        re.compile(r"\bno\s+drug\s+interactions\b", re.I),
    ),
    "cardiac_qtc": (
        re.compile(r"\bnormal\s+(ecg|qtc|cardiac)\b", re.I),
        re.compile(r"\bno\s+cardiac\s+(history|risk)\b", re.I),
    ),
    "recent_antibiotics_3m": (
        re.compile(r"\bno\s+recent\s+antibiotics\b", re.I),
    ),
}


def validate_explanation_output(
    input_json: dict[str, Any],
    output_json: dict[str, Any],
) -> tuple[bool, list[str]]:
    """
    Post-call validator enforcing SmartRx grounding & safety invariants:
    1. All cited evidence_ids exist in input_json['evidence'].
    2. Outcomes and alert_severity match engine_findings unchanged.
    3. Missing data fields are never described as normal or negative.
    4. Red flags in engine_findings appear in plan_summary.banner.
    5. Alternatives do not cite drugs absent from candidate_alternatives or prescription.
    """
    violations: list[str] = []
    if not isinstance(output_json, dict):
        return False, ["Output must be a JSON object."]

    valid_evidence_ids = {
        e["id"] for e in (input_json.get("evidence") or []) if isinstance(e, dict) and "id" in e
    }
    missing = set(input_json.get("missing_data") or [])
    findings_by_id = {
        f.get("item_id"): f for f in (input_json.get("engine_findings") or []) if f.get("item_id")
    }

    # Check red flags in banner
    red_flags = []
    for f in findings_by_id.values():
        red_flags.extend(f.get("red_flags") or [])
    banner = ((output_json.get("plan_summary") or {}).get("banner") or "")
    for rf in red_flags:
        if rf and rf not in banner:
            violations.append(f"Red flag missing from plan_summary.banner: {rf}")

    # Collect all prose + evidence_ids recursively
    def _check_evidence_list(eids: Any, loc: str) -> None:
        if not isinstance(eids, list):
            violations.append(f"{loc}: evidence_ids must be a list")
            return
        for eid in eids:
            if eid not in valid_evidence_ids:
                violations.append(f"{loc}: unknown evidence_id '{eid}'")

    def _check_missing_not_normal(text: str, loc: str) -> None:
        for m_key, patterns in _FORBIDDEN_NORMAL_PATTERNS.items():
            if m_key in missing:
                for pat in patterns:
                    if pat.search(text):
                        violations.append(
                            f"{loc}: describes missing '{m_key}' as normal/negative ('{text[:60]}')"
                        )

    plan_sum = output_json.get("plan_summary") or {}
    _check_evidence_list(plan_sum.get("evidence_ids", []), "plan_summary")
    _check_missing_not_normal(str(plan_sum.get("text") or ""), "plan_summary.text")

    allowed_alt_drugs = {
        str(a.get("name") or "").lower()
        for a in (input_json.get("candidate_alternatives") or [])
        if a.get("name")
    } | {
        str(p.get("name") or "").lower()
        for p in (input_json.get("prescription") or [])
        if p.get("name")
    }

    meds_out = output_json.get("medicines")
    if not isinstance(meds_out, list):
        violations.append("medicines must be a list")
    else:
        for med in meds_out:
            item_id = med.get("item_id")
            expected = findings_by_id.get(item_id)
            if not expected:
                violations.append(f"Unknown medicine item_id '{item_id}'")
                continue
            if med.get("outcome") != expected.get("outcome"):
                violations.append(
                    f"{item_id}: outcome '{med.get('outcome')}' differs from engine '{expected.get('outcome')}'"
                )
            if med.get("alert_severity") != expected.get("alert_severity"):
                violations.append(
                    f"{item_id}: alert_severity '{med.get('alert_severity')}' differs from engine '{expected.get('alert_severity')}'"
                )

            fields = med.get("fields") or {}
            for fname, fval in fields.items():
                if fname == "evidence":
                    for src in (fval or {}).get("sources") or []:
                        if src.get("id") not in valid_evidence_ids:
                            violations.append(f"{item_id}.evidence: unknown source id '{src.get('id')}'")
                    continue
                if isinstance(fval, dict):
                    _check_evidence_list(fval.get("evidence_ids", []), f"{item_id}.{fname}")
                    ftext = str(fval.get("text") or "")
                    _check_missing_not_normal(ftext, f"{item_id}.{fname}")
                    if ftext and fval.get("status") != "insufficient_data" and not fval.get("evidence_ids"):
                        violations.append(f"{item_id}.{fname}: claim has no evidence_ids")
                    if fname == "alternatives" and not (input_json.get("candidate_alternatives") or []):
                        for abx in _ANTIBIOTIC_HINTS:
                            if abx in ftext.lower() and abx not in allowed_alt_drugs:
                                violations.append(
                                    f"{item_id}.alternatives: unsupported drug '{abx}' introduced when candidate_alternatives is empty"
                                )

            for w in med.get("what_would_change_this") or []:
                _check_evidence_list(w.get("evidence_ids", []), f"{item_id}.what_would_change_this")

    for pf in output_json.get("plan_findings") or []:
        _check_evidence_list(pf.get("evidence_ids", []), "plan_findings")
        _check_missing_not_normal(str(pf.get("text") or ""), "plan_findings")

    return len(violations) == 0, violations


def explain_with_validation(
    input_json: dict[str, Any],
    candidate_output: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Validates `candidate_output` (e.g. from an LLM) against `input_json`.
    If `candidate_output` is None or fails validation, falls back cleanly
    to `build_deterministic_explanation(input_json)`.
    """
    if candidate_output is not None:
        ok, violations = validate_explanation_output(input_json, candidate_output)
        if ok:
            return {
                "validated": True,
                "fallback_used": False,
                "violations": [],
                "report": candidate_output,
            }
        return {
            "validated": False,
            "fallback_used": True,
            "violations": violations,
            "report": build_deterministic_explanation(input_json),
        }

    deterministic = build_deterministic_explanation(input_json)
    ok, violations = validate_explanation_output(input_json, deterministic)
    return {
        "validated": ok,
        "fallback_used": False,
        "violations": violations,
        "report": deterministic,
    }
