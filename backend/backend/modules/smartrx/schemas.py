"""Request validation. Hand-rolled to avoid a new dependency; every limit is explicit."""
import re

from .config import MAX_ITEMS_PER_EVALUATION

MAX_TEXT = 300
SEVERITIES = ("critical", "warning", "info")


class ValidationError(ValueError):
    def __init__(self, message, field=None):
        super().__init__(message)
        self.field = field


def _text(value, field, required=False, limit=MAX_TEXT):
    if value is None or value == "":
        if required:
            raise ValidationError(f"{field} is required", field)
        return None
    if not isinstance(value, (str, int, float)) or isinstance(value, bool):
        raise ValidationError(f"{field} must be text", field)
    s = str(value).strip()
    if len(s) > limit:
        raise ValidationError(f"{field} is longer than {limit} characters", field)
    return s


# Plausible human ranges. A reading outside them is a typing slip (or a unit mix-up), not a measurement: it is dropped and reported as
# missing, never used and never allowed to fail the whole evaluation.
VITAL_RANGES = {
    "systolic_bp": (40, 300), "diastolic_bp": (20, 200), "pulse": (20, 300),
    "spo2": (30, 100), "temp_c": (25, 45), "resp_rate": (4, 80),
}


def _parse_vitals(raw):
    """Vital signs sent with the prescription: {bp: "154/94" | systolic_bp, diastolic_bp, pulse, spo2, temp_c, resp_rate, measured_at}.

    Returns (clean, rejected): numbers in range, and the names of readings that were present but unusable."""
    if raw is None or raw == {}:
        return {}, []
    if not isinstance(raw, dict):
        raise ValidationError("vitals must be an object", "vitals")
    candidate = {}
    bp = raw.get("bp")
    if isinstance(bp, str) and bp.strip():
        m = re.fullmatch(r"\s*(\d{2,3}(?:\.\d+)?)\s*/\s*(\d{2,3}(?:\.\d+)?)\s*(?:mm\s*hg)?\s*", bp, re.I)
        if m:
            candidate["systolic_bp"], candidate["diastolic_bp"] = float(m.group(1)), float(m.group(2))
        else:
            candidate["systolic_bp"] = candidate["diastolic_bp"] = "unreadable"
    for key in VITAL_RANGES:
        if raw.get(key) not in (None, ""):
            candidate[key] = raw.get(key)
    clean, rejected = {}, []
    for key, value in candidate.items():
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            rejected.append(key)
            continue
        try:
            number = float(str(value).strip())
        except ValueError:
            rejected.append(key)
            continue
        low, high = VITAL_RANGES[key]
        if low <= number <= high:
            clean[key] = number
        else:
            rejected.append(key)
    if "systolic_bp" in clean and "diastolic_bp" in clean and clean["systolic_bp"] <= clean["diastolic_bp"]:
        rejected += ["systolic_bp", "diastolic_bp"]
        clean.pop("systolic_bp"), clean.pop("diastolic_bp")
    measured = _text(raw.get("measured_at"), "vitals.measured_at", limit=40)
    if measured:
        clean["measured_at"] = measured
    return clean, sorted(set(rejected))


def validate_evaluate(payload):
    if not isinstance(payload, dict):
        raise ValidationError("JSON object expected")
    items = payload.get("items")
    if items is None:
        items = []
    if not isinstance(items, list):
        raise ValidationError("items must be a list", "items")
    if len(items) > MAX_ITEMS_PER_EVALUATION:
        raise ValidationError(f"at most {MAX_ITEMS_PER_EVALUATION} items per evaluation", "items")

    clean_items = []
    for i, it in enumerate(items):
        if not isinstance(it, dict):
            raise ValidationError(f"items[{i}] must be an object", f"items[{i}]")
        name = _text(it.get("medicine") or it.get("name"), f"items[{i}].medicine", required=True)
        excipients = it.get("excipients") or []
        if not isinstance(excipients, list) or len(excipients) > 30:
            raise ValidationError(f"items[{i}].excipients must be a list of at most 30 names", f"items[{i}].excipients")
        clean_items.append({
            "medicine": name,
            "strength": _text(it.get("strength"), f"items[{i}].strength", limit=60),
            "route": _text(it.get("route"), f"items[{i}].route", limit=40),
            "dosage_form": _text(it.get("dosage_form") or it.get("form"), f"items[{i}].dosage_form", limit=60),
            "duration": _text(it.get("duration"), f"items[{i}].duration", limit=40),
            "dosage": _text(it.get("dosage"), f"items[{i}].dosage", limit=80),
            "frequency": _text(it.get("frequency"), f"items[{i}].frequency", limit=40),
            "excipients": [_text(e, f"items[{i}].excipients[]", limit=60).lower() for e in excipients if e and str(e).strip()],
        })

    labs = payload.get("labs") or {}
    if not isinstance(labs, dict):
        raise ValidationError("labs must be an object", "labs")
    structured = payload.get("allergies_structured") or []
    if not isinstance(structured, list) or len(structured) > 50:
        raise ValidationError("allergies_structured must be a list of at most 50 entries", "allergies_structured")

    current_meds = payload.get("current_medications") or []
    if not isinstance(current_meds, list) or len(current_meds) > 40:
        raise ValidationError("current_medications must be a list of at most 40 names", "current_medications")
    current_meds = [_text(m, "current_medications[]", limit=120) for m in current_meds if m]

    symptoms = payload.get("reported_symptoms") or []
    if not isinstance(symptoms, list) or len(symptoms) > 20:
        raise ValidationError("reported_symptoms must be a list of at most 20 short phrases", "reported_symptoms")
    symptoms = [_text(x, "reported_symptoms[]", limit=100).lower() for x in symptoms if x and str(x).strip()]
    baseline_conditions = payload.get("baseline_conditions") or []
    if not isinstance(baseline_conditions, list) or len(baseline_conditions) > 20:
        raise ValidationError("baseline_conditions must be a list of at most 20 codes", "baseline_conditions")
    baseline_conditions = [_text(c, "baseline_conditions[]", limit=60).lower() for c in baseline_conditions if c]
    illness_flags = payload.get("illness_flags") or []
    if not isinstance(illness_flags, list) or len(illness_flags) > 10:
        raise ValidationError("illness_flags must be a list of at most 10 flags", "illness_flags")
    illness_flags = [_text(x, "illness_flags[]", limit=40).lower() for x in illness_flags if x and str(x).strip()]

    vitals, vitals_rejected = _parse_vitals(payload.get("vitals"))

    return {
        "vitals": vitals,
        "vitals_rejected": vitals_rejected,
        "patient_id": _text(payload.get("patient_id"), "patient_id", limit=60),
        "encounter_id": _text(payload.get("encounter_id"), "encounter_id", limit=60),
        "diagnosis": _text(payload.get("diagnosis"), "diagnosis", limit=300),
        "shadow": payload.get("shadow") is True,
        "sick_day": payload.get("sick_day") is True or bool(illness_flags),
        "illness_flags": illness_flags,
        "patient_allergies": _text(payload.get("patient_allergies"), "patient_allergies", limit=2000),
        "patient_age": _text(payload.get("patient_age"), "patient_age", limit=10),
        "patient_sex": _text(payload.get("patient_sex"), "patient_sex", limit=10),
        "patient_weight_kg": _text(payload.get("patient_weight_kg"), "patient_weight_kg", limit=10),
        "patient_height_cm": _text(payload.get("patient_height_cm"), "patient_height_cm", limit=10),
        "pregnant": payload.get("pregnant") if isinstance(payload.get("pregnant"), bool) else None,
        "lactating": payload.get("lactating") if isinstance(payload.get("lactating"), bool) else None,
        "liver_disease": payload.get("liver_disease") if payload.get("liver_disease") in ("none", "child_pugh_a", "child_pugh_b", "child_pugh_c") else None,
        "raised_liver_enzymes": payload.get("raised_liver_enzymes") if isinstance(payload.get("raised_liver_enzymes"), bool) else None,
        "current_medications": current_meds,
        "baseline_conditions": baseline_conditions,
        "reported_symptoms": symptoms,
        "labs": {k: labs.get(k) for k in ("egfr", "creatinine", "creatinine_unit", "potassium", "alt", "ast", "qtc_ms", "measured_at") if k in labs},
        "allergies_structured": structured,
        "items": clean_items,
    }


def validate_allergy(payload):
    if not isinstance(payload, dict):
        raise ValidationError("JSON object expected")
    text = _text(payload.get("text") or payload.get("allergen"), "text", required=True)
    severity = (payload.get("severity") or "unknown")
    if severity not in ("mild", "moderate", "severe", "unknown"):
        raise ValidationError("severity must be mild, moderate, severe or unknown", "severity")
    return {"text": text, "reaction": _text(payload.get("reaction"), "reaction"), "severity": severity}


OVERRIDE_REASONS = ("benefit_outweighs_risk", "already_tolerating", "no_alternative", "dose_adjusted", "monitoring_planned", "engine_unavailable", "other")


def validate_override(payload):
    if not isinstance(payload, dict):
        raise ValidationError("JSON object expected")
    reason = payload.get("reason_code")
    if reason not in OVERRIDE_REASONS:
        raise ValidationError(f"reason_code must be one of {', '.join(OVERRIDE_REASONS)}", "reason_code")
    text = _text(payload.get("reason_text"), "reason_text", limit=500)
    if reason == "other" and (not text or len(text) < 5):
        raise ValidationError("please describe the reason (at least 5 characters)", "reason_text")
    return {
        "patient_id": _text(payload.get("patient_id"), "patient_id", required=True, limit=60),
        "encounter_id": _text(payload.get("encounter_id"), "encounter_id", limit=60),
        "alert_id": _text(payload.get("alert_id"), "alert_id", required=True, limit=160),
        "check": _text(payload.get("check"), "check", limit=30),
        "severity": payload.get("severity") if payload.get("severity") in SEVERITIES else None,
        "drug_name": _text(payload.get("drug_name"), "drug_name", limit=300),
        "rule_set_version": _text(payload.get("rule_set_version"), "rule_set_version", limit=40),
        "reason_code": reason,
        "reason_text": text,
    }


INTERVENTION_ACTIONS = ("SWAPPED", "DOSE_ADJUSTED", "REMOVED", "ALLERGY_FROM_CONSULT", "REACTION_DISMISSED", "CONTEXT_CONFIRMED", "CONTEXT_CORRECTED", "CONTEXT_UNCERTAIN", "FACT_VERIFIED", "FACT_REJECTED", "FACT_EDITED")


def validate_intervention(payload):
    if not isinstance(payload, dict):
        raise ValidationError("JSON object expected")
    action = payload.get("action")
    if action not in INTERVENTION_ACTIONS:
        raise ValidationError(f"action must be one of {', '.join(INTERVENTION_ACTIONS)}", "action")
    replacement = _text(payload.get("replacement_drug"), "replacement_drug", limit=300)
    if action == "SWAPPED" and not replacement:
        raise ValidationError("replacement_drug is required when a medicine is swapped", "replacement_drug")
    return {
        "action": action,
        "replacement_drug": replacement,
        "patient_id": _text(payload.get("patient_id"), "patient_id", required=True, limit=60),
        "encounter_id": _text(payload.get("encounter_id"), "encounter_id", limit=60),
        "alert_id": _text(payload.get("alert_id"), "alert_id", limit=160),
        "check": _text(payload.get("check"), "check", limit=30),
        "severity": payload.get("severity") if payload.get("severity") in SEVERITIES else None,
        "drug_name": _text(payload.get("drug_name"), "drug_name", required=True, limit=300),
        "rule_set_version": _text(payload.get("rule_set_version"), "rule_set_version", limit=40),
        "reason_code": None,
        "reason_text": _text(payload.get("reason_text"), "reason_text", limit=500),
    }
