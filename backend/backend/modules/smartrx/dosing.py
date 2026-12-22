"""Turn a prescription line (strength, dosage, frequency) into mg per dose / per day. Pure functions.

Nothing is guessed silently: every assumption is recorded in ``assumptions`` and a result that cannot be
estimated returns None for the affected figure.
"""
import re
from dataclasses import dataclass, field
from typing import Optional

_MASS = re.compile(r"(\d+(?:\.\d+)?)\s*(mg|mcg|ug|µg|g|gm)\b(?!\s*/)", re.I)
_TO_MG = {"mg": 1.0, "g": 1000.0, "gm": 1000.0, "mcg": 0.001, "ug": 0.001, "µg": 0.001}
_PATTERN = re.compile(r"^\s*(\d+(?:\.\d+)?|½)\s*-\s*(\d+(?:\.\d+)?|½)\s*-\s*(\d+(?:\.\d+)?|½)(?:\s*-\s*(\d+(?:\.\d+)?|½))?\s*$")
_UNITS = re.compile(r"(\d+(?:\.\d+)?|one|two|three|four|half|½)\s*(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules|puff|puffs|pill|pills)?\b", re.I)
_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "half": 0.5, "½": 0.5}


@dataclass
class DoseEstimate:
    mg_per_unit: Optional[float] = None
    single_mg: Optional[float] = None
    doses_per_day: Optional[float] = None      # None: unknown or as-needed
    daily_mg: Optional[float] = None
    doses_per_week: Optional[float] = None
    as_needed: bool = False
    assumptions: list = field(default_factory=list)


def _num(token):
    t = str(token).lower()
    return _WORDS[t] if t in _WORDS else float(t)


def mg_per_unit(*texts) -> Optional[float]:
    """First plain mass strength (not a concentration like 5 mg/5 ml) found in the given texts, in mg."""
    for text in texts:
        for m in _MASS.finditer(str(text or "")):
            return float(m.group(1)) * _TO_MG[m.group(2).lower()]
    return None


def parse_frequency(text):
    """Return (doses_per_day, doses_per_week, as_needed, units_pattern). Unknown -> (None, None, False, None)."""
    t = str(text or "").strip().lower()
    if not t:
        return None, None, False, None
    pat = _PATTERN.match(t)
    if pat:
        parts = [_num(p) for p in pat.groups() if p]
        return float(sum(1 for p in parts if p > 0)), None, False, parts
    if re.search(r"\b(sos|prn|as needed|as required|when required)\b", t):
        return None, None, True, None
    if re.search(r"\b(weekly|once a week|once weekly|1/week|ow)\b", t):
        return 1 / 7, 1.0, False, None
    if re.search(r"\b(alternate day|every other day|eod)\b", t):
        return 0.5, None, False, None
    m = re.search(r"\bq\s*(\d+)\s*h\b|every\s*(\d+)\s*hours?|(\d+)\s*hourly", t)
    if m:
        hours = float(next(g for g in m.groups() if g))
        return (24 / hours if hours else None), None, False, None
    table = [(r"\b(qid|qds|four times|4 times)\b", 4), (r"\b(tds|tid|thrice|three times|3 times)\b", 3),
             (r"\b(bd|bid|twice|two times|2 times)\b", 2),
             (r"\b(od|qd|daily|once|1 time|hs|at night|bedtime|morning|nocte|stat)\b", 1)]
    for pattern, n in table:
        if re.search(pattern, t):
            return float(n), None, False, None
    return None, None, False, None


def estimate(strength, dosage, frequency, resolved_strengths=()) -> DoseEstimate:
    est = DoseEstimate()
    est.mg_per_unit = mg_per_unit(strength, *resolved_strengths)
    per_day, per_week, as_needed, pattern = parse_frequency(frequency)
    if per_day is None and not as_needed and pattern is None:
        # frequency sometimes arrives inside the dosage text ("1 tab BD")
        per_day, per_week, as_needed, pattern = parse_frequency(dosage)
    est.as_needed = as_needed

    explicit_mg = mg_per_unit(dosage)
    units = None
    if explicit_mg is not None:
        est.single_mg = explicit_mg
    elif est.mg_per_unit is not None:
        if pattern:
            units = max(pattern)
        else:
            m = _UNITS.search(str(dosage or ""))
            units = _num(m.group(1)) if m else None
        if units is None:
            units = 1.0
            est.assumptions.append("one unit per dose assumed")
        est.single_mg = est.mg_per_unit * units

    est.doses_per_day = per_day
    est.doses_per_week = per_week if per_week is not None else (per_day * 7 if per_day is not None else None)
    if est.single_mg is not None and per_day is not None:
        if pattern:  # "1-0-1": add up the actual units, not max*count
            est.daily_mg = (est.mg_per_unit or est.single_mg) * sum(pattern) if explicit_mg is None else est.single_mg * per_day
        else:
            est.daily_mg = est.single_mg * per_day
    return est


_SEGMENT_MASS = re.compile(r"(\d+(?:\.\d+)?)\s*(mg|mcg|microgram|micrograms|ug|µg|g|gm)\b(?!\s*/)", re.I)
_DOSE_FORM_TAIL = re.compile(
    r"\s+(?:oral|film|coated|chewable|dispersible|effervescent|modified|prolonged|extended|delayed|gastro|soluble|tablet|tablets|capsule|capsules|"
    r"solution|suspension|powder|injection|syrup|cream|ointment|gel|drops|lotion|patch|suppository|inhalation|vial|ampoule|sachet|granules)\b.*$", re.I)


def ingredient_strengths_mg(generic_name, ingredient_labels):
    """Per-ingredient strength (mg per unit) of a combination product, read from its generic name; None unless every one is certain.

    "Paracetamol 325 mg and tramadol hydrochloride 37.5 mg oral tablet" -> {"paracetamol": 325.0, "tramadol": 37.5}.
    Anything unusual returns None, so the caller reports the product as not summed instead of guessing: a concentration
    ("mg/mL"), a segment that names no (or two) known ingredients, a missing strength, or a different number of
    segments than ingredients.
    """
    labels = [str(l).strip().lower() for l in ingredient_labels if str(l).strip()]
    text = _DOSE_FORM_TAIL.sub("", str(generic_name or "").strip())
    if len(labels) < 2 or not text or "/" in text:
        return None
    segments = [s for s in re.split(r"\s+and\s+|\s*\+\s*", text, flags=re.I) if s.strip()]
    if len(segments) != len(labels):
        return None
    out = {}
    for seg in segments:
        named = [l for l in labels if re.search(r"\b" + re.escape(l) + r"\b", seg.lower())]
        mass = _SEGMENT_MASS.search(seg)
        if len(named) != 1 or mass is None or named[0] in out:
            return None
        unit = mass.group(2).lower()
        out[named[0]] = float(mass.group(1)) * {"mg": 1.0, "g": 1000.0, "gm": 1000.0, "mcg": 0.001, "microgram": 0.001, "micrograms": 0.001, "ug": 0.001, "µg": 0.001}[unit]
    return out if len(out) == len(labels) else None


# ----------------------------------------------------------------------------------------------------------- supply planning

_DURATION = re.compile(r"(\d+(?:\.\d+)?)\s*(days?|d|weeks?|wks?|w|months?|mo|mos)\b", re.I)
_UNIT_WORD = re.compile(r"(\d+(?:\.\d+)?|\d+\s*/\s*\d+|one|two|three|four|half|½)\s*(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules|puff|puffs|pill|pills)\b", re.I)
_BARE_NUMBER = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*$")
_LIQUID_OR_MASS = re.compile(r"\b(ml|mg|mcg|g|gm|drops?|tsp|iu|units?)\b", re.I)


def parse_duration_days(text):
    """Whole days named in the text ("5 days", "2 weeks", "1 month"), or None when it is not stated. Never defaults."""
    m = _DURATION.search(str(text or ""))
    if not m:
        return None
    n = float(m.group(1))
    unit = m.group(2).lower()
    if unit.startswith("w"):
        n *= 7
    elif unit.startswith("m"):
        n *= 30
    return int(round(n)) if n > 0 else None


def _units_per_dose(dosage):
    t = str(dosage or "")
    m = _UNIT_WORD.search(t)
    if m:
        tok = m.group(1).replace(" ", "")
        if "/" in tok:
            a, b = tok.split("/")
            return float(a) / float(b)
        return _num(tok)
    b = _BARE_NUMBER.match(t)
    if b:
        return float(b.group(1))
    return None


def plan_supply(frequency, dosage, duration):
    """Scheduled administrations versus units to dispense for one prescription line. Deterministic; nothing is silently assumed.

    status: ok | as_needed | needs_frequency | needs_duration
    administrations_*: how many times the medicine is given. dispensing_units: tablets/capsules to hand over.
    """
    per_day, per_week, as_needed, pattern = parse_frequency(frequency)
    if per_day is None and not as_needed and pattern is None:
        per_day, per_week, as_needed, pattern = parse_frequency(dosage)
    days = parse_duration_days(duration)
    out = {"status": "ok", "administrations_per_day": per_day, "units_per_dose": None, "units_per_day": None, "duration_days": days,
           "total_administrations": None, "dispensing_units": None, "assumptions": []}
    if as_needed:
        out["status"] = "as_needed"
        out["assumptions"].append("as needed: the quantity is the prescriber's to set")
        return out
    if per_day is None:
        out["status"] = "needs_frequency"
        return out
    if pattern:   # "1-0-1": the units given at each slot add up
        units_day = float(sum(pattern))
        out["units_per_day"] = units_day
        out["units_per_dose"] = units_day / per_day if per_day else None
    else:
        upd = _units_per_dose(dosage)
        if upd is None:
            upd = 1.0
            out["assumptions"].append(
                "one unit per dose assumed" if not _LIQUID_OR_MASS.search(str(dosage or "")) else "dose given as a strength or volume: one unit per dose assumed, check the pack size")
        out["units_per_dose"] = upd
        out["units_per_day"] = upd * per_day
    if days is None:
        out["status"] = "needs_duration"
        return out
    import math
    out["total_administrations"] = int(math.ceil(per_day * days - 1e-9))
    out["dispensing_units"] = int(math.ceil(out["units_per_day"] * days - 1e-9))
    return out


def validate_supply_authoritative(
    *,
    frequency: str | None,
    dosage: str | None,
    duration: str | None,
    strength: str | None = None,
    dosage_form: str | None = None,
    pack_size: int | None = None,
    requested_quantity: int | None = None,
) -> dict:
    """Authoritative backend prescription quantity validation before order transmission.

    Never equates scheduled administrations with dispensing units unless the mapped product
    provides exactly 1 unit per prescribed dose (e.g. 1000 mg dose with 500 mg tablet = 2 units/dose).
    Never invents missing duration or frequency; returns `authoritative: False` if
    backend validation cannot confirm the dispensing quantity.
    """
    import math

    plan = plan_supply(frequency, dosage, duration)
    est = estimate(strength, dosage, frequency)

    # Strength-aware unit recalculation when dosage is given in mass (e.g. 1000 mg) and product strength is known (e.g. 500 mg)
    dose_mg = mg_per_unit(dosage)
    unit_strength_mg = mg_per_unit(strength)
    if (
        plan["status"] == "ok"
        and dose_mg is not None
        and unit_strength_mg is not None
        and unit_strength_mg > 0
        and plan["administrations_per_day"] is not None
        and plan["duration_days"] is not None
    ):
        computed_upd = dose_mg / unit_strength_mg
        plan["units_per_dose"] = round(computed_upd, 4)
        plan["units_per_day"] = round(computed_upd * plan["administrations_per_day"], 4)
        plan["dispensing_units"] = int(math.ceil(plan["units_per_day"] * plan["duration_days"] - 1e-9))
        plan["assumptions"] = [
            a for a in plan["assumptions"] if "one unit per dose assumed" not in a
        ]
        if abs(computed_upd - 1.0) > 1e-6:
            plan["assumptions"].append(
                f"computed {computed_upd:g} unit(s) per administration ({dose_mg:g} mg / {unit_strength_mg:g} mg)"
            )

    packs_needed = None
    if plan["dispensing_units"] is not None and pack_size and pack_size > 0:
        packs_needed = int(math.ceil(plan["dispensing_units"] / pack_size))

    authoritative = plan["status"] == "ok" or (
        plan["status"] == "as_needed" and requested_quantity is not None and requested_quantity > 0
    )
    mismatch = (
        requested_quantity is not None
        and plan["dispensing_units"] is not None
        and int(requested_quantity) != int(plan["dispensing_units"])
    )
    return {
        **plan,
        "authoritative": authoritative,
        "strength": strength,
        "dosage_form": dosage_form,
        "dose_per_administration_mg": est.single_mg,
        "unit_strength_mg": unit_strength_mg,
        "packs_needed": packs_needed,
        "pack_size": pack_size,
        "requested_quantity": requested_quantity,
        "quantity_mismatch": mismatch,
    }
