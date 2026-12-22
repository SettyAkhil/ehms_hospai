"""Rule review: what a submitted rule may contain, how it is validated, and the submit / approve / reject / retire workflow.

Used by the web UI (database-backed, identity = the logged-in account) and by the CSV command-line tool (identity = typed names).
The same checks apply on both paths:
  * subjects resolve to real substances / drug classes; values are valid; the engine can evaluate the rule
  * the quote is on the cited page of an indexed, untampered, non-OCR guideline (see quotes.py)
  * treatment content (clinical rules, antibiotic policy) cites an Indian source
  * a rule is approved by a different person than the one who submitted it
"""
import json
import re
import uuid
from datetime import datetime, timezone

from . import quotes, vocabulary

SEVERITIES = ("critical", "warning", "info")
NOT_A_PERSON = re.compile(r"\b(claude|chatgpt|gpt|copilot|assistant|ai|bot|auto|automated|system|script)\b", re.I)
INDIA_ONLY_KINDS = ("clinical_rule", "antibiotic_policy", "treatment_option")      # treatment content: foreign sources never decide it
RULE_CATEGORIES = ("RENAL_CONTRAINDICATION", "RENAL_DOSE_REDUCTION", "LAB_CONTRAINDICATION", "PREGNANCY_CONTRAINDICATION",
                   "HIGH_ALERT_MEDICATION", "ANTIMICROBIAL_STEWARDSHIP", "VITAL_CAUTION")
ENGINE_PARAMETERS = ("egfr", "pregnancy status", "serum potassium", "alt", "ast", "qtc", "classification", "duration", "route", "dosage form",
                     "systolic bp", "diastolic bp", "pulse", "spo2", "temperature", "respiratory rate")
CITATION = ["source_id", "source_page", "source_quote", "extracted_by"]

KINDS = {
    "dose_limit": {"file": "dose_limits.csv", "required": ["drug", "population"],
                   "fields": ["drug", "population", "max_single_mg", "max_daily_mg", "max_mg_per_kg_day", "max_doses_per_week", "note"]},
    "interaction": {"file": "drug_interactions.csv", "required": ["a_kind", "a", "b_kind", "b", "severity", "message"],
                    "fields": ["a_kind", "a", "b_kind", "b", "severity", "mechanism", "message", "recommendation"]},
    "reproductive_risk": {"file": "reproductive_risk.csv", "required": ["target_kind", "target", "context", "severity", "message"],
                          "fields": ["target_kind", "target", "context", "severity", "message", "recommendation"]},
    "antibiotic_policy": {"file": "antibiotic_policy.csv", "required": ["drug", "tier"],
                          "fields": ["drug", "tier", "restricted_to", "requires_justification", "message"]},
    "clinical_rule": {"file": "clinical_rules.csv", "required": ["drug_name", "category", "parameter", "operator", "threshold", "severity", "message"],
                      "fields": ["drug_name", "category", "parameter", "operator", "threshold", "unit", "severity", "is_blocking", "message", "recommendation"]},
    # the two kinds below exist only in the web workflow (no CSV): every row is a cited, approved submission
    "treatment_option": {"file": None, "required": ["diagnosis", "drug", "role"],
                         "fields": ["diagnosis", "keywords", "icd10", "drug", "role", "applies_to", "note"]},
    "hepatic_rule": {"file": None, "required": ["drug", "condition", "severity", "message"],
                     "fields": ["drug", "condition", "severity", "message", "recommendation"]},
    "prescribing_cascade": {"file": None, "required": ["trigger_kind", "trigger", "cascade_kind", "cascade", "adverse_effect", "severity", "message"],
                            "fields": ["trigger_kind", "trigger", "cascade_kind", "cascade", "adverse_effect", "severity", "message", "recommendation"]},
    "baseline_condition": {"file": None, "required": ["condition_code", "condition_name", "target_kind", "target", "severity", "message"],
                           "fields": ["condition_code", "condition_name", "target_kind", "target", "severity", "message", "recommendation"]},
}
ENUMS = {"population": ("adult", "child"), "severity": SEVERITIES, "context": ("pregnancy", "lactation"),
         "tier": ("access", "watch", "reserve", "unrestricted"), "a_kind": ("substance", "class"), "b_kind": ("substance", "class"),
         "trigger_kind": ("substance", "class"), "cascade_kind": ("substance", "class"),
         "target_kind": ("substance", "class"), "operator": ("<", "<=", ">", ">=", "==", "!=", "IN"), "category": RULE_CATEGORIES,
         "role": ("first_line", "alternative", "adjunct", "avoid"), "applies_to": ("any", "adult", "child"),
         "condition": ("any_impairment", "moderate_or_severe", "severe", "raised_enzymes")}
NUMERIC = ("max_single_mg", "max_daily_mg", "max_mg_per_kg_day", "max_doses_per_week")
LIVE_TABLE = {"dose_limit": "dose_limit", "interaction": "drug_interaction", "reproductive_risk": "reproductive_risk",
              "antibiotic_policy": "antibiotic_policy", "clinical_rule": "clinical_rules",
              "treatment_option": "treatment_option", "hepatic_rule": "hepatic_rule",
              "prescribing_cascade": "prescribing_cascade", "baseline_condition": "baseline_condition"}


class ReviewError(ValueError):
    """A workflow action that is not allowed; the message is safe to show to the user."""


def is_person(name):
    n = (name or "").strip()
    return len(n) >= 3 and not NOT_A_PERSON.search(n)


def _enums():
    """The allowed values per field: fixed ones above, plus the baseline conditions, which live in smartrx_data/baseline_conditions.csv."""
    return {**ENUMS, "condition_code": vocabulary.baseline_condition_codes()}


def describe_schema():
    """What the submission form needs: per kind, the fields, which are required, and the allowed values."""
    return {kind: {"fields": spec["fields"], "required": spec["required"],
                   "enums": {f: list(_enums()[f]) for f in spec["fields"] if f in _enums()},
                   "numeric": [f for f in spec["fields"] if f in NUMERIC],
                   "india_only": kind in INDIA_ONLY_KINDS} for kind, spec in KINDS.items()} | \
           {"_engine_parameters": list(ENGINE_PARAMETERS)}


# ------------------------------------------------------------------------------------------------- validation

def resolve_subject(cur, kb, kind, ref, class_codes):
    """True if `ref` is a known substance (by name) or class code."""
    if kind == "class":
        return ref in class_codes
    return kb.moiety_for_name(ref.strip().lower()) is not None


def row_key(kind, r):
    """Name-based identity of a rule (used by the CSV tool)."""
    g = lambda k: (r.get(k) or "").strip().lower()  # noqa: E731
    if kind == "dose_limit":
        return (g("drug"), g("population"))
    if kind == "interaction":
        return tuple(sorted([(g("a_kind"), g("a")), (g("b_kind"), g("b"))]))
    if kind == "reproductive_risk":
        return (g("target_kind"), g("target"), g("context"))
    if kind == "antibiotic_policy":
        return (g("drug"),)
    if kind == "treatment_option":
        return (g("diagnosis"), g("drug"), g("role"))
    if kind == "hepatic_rule":
        return (g("drug"), g("condition"))
    if kind == "prescribing_cascade":
        return (g("trigger_kind"), g("trigger"), g("cascade_kind"), g("cascade"))
    if kind == "baseline_condition":
        return (g("condition_code"), g("target_kind"), g("target"))
    return (g("drug_name"), g("category"), g("parameter"), g("operator"), g("threshold"))


def validate_row(cur, kb, kind, r, class_codes, existing_keys, check_person=True):
    """Return a list of problems (empty = acceptable)."""
    spec = KINDS[kind]
    g = lambda k: (r.get(k) or "").strip()  # noqa: E731
    problems = []
    for k in spec["required"] + CITATION:
        if not g(k):
            problems.append(f"missing {k}")
    if problems:
        return problems
    for k, allowed in _enums().items():
        if k in spec["fields"] and g(k) and g(k) not in allowed:
            problems.append(f"{k} must be one of {', '.join(allowed)}")
    for k in NUMERIC:
        if k in spec["fields"] and g(k):
            try:
                if float(g(k)) <= 0:
                    problems.append(f"{k} must be positive")
            except ValueError:
                problems.append(f"{k} is not a number")
    if kind == "dose_limit" and not any(g(k) for k in NUMERIC):
        problems.append("give at least one limit (max_single_mg, max_daily_mg, max_mg_per_kg_day or max_doses_per_week)")
    if kind == "clinical_rule" and g("parameter").lower() not in ENGINE_PARAMETERS:
        problems.append(f"parameter '{g('parameter')}' is not evaluated by the engine (supported: {', '.join(ENGINE_PARAMETERS)})")
    if kind == "interaction" and (g("a_kind"), g("a").lower()) == (g("b_kind"), g("b").lower()):
        problems.append("an interaction needs two different subjects")
    if kind == "treatment_option" and len(g("diagnosis")) < 3:
        problems.append("diagnosis must be at least 3 characters")
    subjects = {"dose_limit": [("substance", "drug")], "antibiotic_policy": [("substance", "drug")], "clinical_rule": [("substance", "drug_name")],
                "treatment_option": [("substance", "drug")], "hepatic_rule": [("substance", "drug")],
                "reproductive_risk": [(g("target_kind"), "target")], "interaction": [(g("a_kind"), "a"), (g("b_kind"), "b")],
                "prescribing_cascade": [(g("trigger_kind"), "trigger"), (g("cascade_kind"), "cascade")],
                "baseline_condition": [(g("target_kind"), "target")]}[kind]
    for sk, field in subjects:
        if g(field) and sk in ("substance", "class") and not resolve_subject(cur, kb, sk, g(field), class_codes):
            problems.append(f"{field} '{g(field)}' is not a known {sk}" + (" (use the generic/INN name)" if sk == "substance" else " (see drug_classes.csv)"))
    if check_person and not is_person(g("extracted_by")):
        problems.append("extracted_by must be the name of the person who read the guideline (AI/system names are not accepted)")
    ok, reason = quotes.verify_quote(cur, g("source_id"), g("source_page"), g("source_quote"))
    if not ok:
        problems.append(f"citation: {reason}")
    cur.execute("SELECT jurisdiction FROM smartrx.guideline_source WHERE source_id = %s", (g("source_id"),))
    jur = cur.fetchone()
    jurisdiction = jur[0] if jur else "Unknown"
    if kind in INDIA_ONLY_KINDS and jurisdiction != "India":
        problems.append(f"{kind} is treatment content and must cite an Indian source ({g('source_id')} is {jurisdiction})")
    if row_key(kind, r) in existing_keys:
        problems.append("a row for this subject already exists (retire or edit it instead)")
    return problems


# ------------------------------------------------------------------------------------------------- resolved identity

def _resolve(kb, kind_of_ref, ref):
    return kb.moiety_for_name(ref.strip().lower()) if kind_of_ref == "substance" else ref


def resolved_key(kb, kind, f):
    """Identity of a rule by ids (so 'paracetamol' and 'acetaminophen' are the same rule)."""
    g = lambda k: (f.get(k) or "").strip()  # noqa: E731
    if kind == "dose_limit":
        return [_resolve(kb, "substance", g("drug")), g("population")]
    if kind == "interaction":
        return sorted([[g("a_kind"), _resolve(kb, g("a_kind"), g("a"))], [g("b_kind"), _resolve(kb, g("b_kind"), g("b"))]])
    if kind == "reproductive_risk":
        return [g("target_kind"), _resolve(kb, g("target_kind"), g("target")), g("context")]
    if kind == "antibiotic_policy":
        return [_resolve(kb, "substance", g("drug"))]
    if kind == "treatment_option":
        return [_resolve(kb, "substance", g("drug")), re.sub(r"\s+", " ", g("diagnosis").lower()), g("role")]
    if kind == "hepatic_rule":
        return [_resolve(kb, "substance", g("drug")), g("condition")]
    if kind == "prescribing_cascade":
        return [g("trigger_kind"), _resolve(kb, g("trigger_kind"), g("trigger")), g("cascade_kind"), _resolve(kb, g("cascade_kind"), g("cascade"))]
    if kind == "baseline_condition":
        return [g("condition_code").lower(), g("target_kind"), _resolve(kb, g("target_kind"), g("target"))]
    return [_resolve(kb, "substance", g("drug_name")), g("category"), g("parameter").lower(), g("operator"), g("threshold")]


def _live_keys(cur, kind):
    """Keys of rules already live in the database (from CSVs or earlier approvals) that count as sourced."""
    keys = set()
    sourced = "provenance IN ('cited','verified') AND status <> 'retired'"
    if kind == "dose_limit":
        cur.execute(f"SELECT moiety_identifier, population FROM smartrx.dose_limit WHERE {sourced}")
        keys = {json.dumps([a, b]) for a, b in cur.fetchall()}
    elif kind == "interaction":
        cur.execute(f"SELECT a_kind, a_ref, b_kind, b_ref FROM smartrx.drug_interaction WHERE {sourced}")
        keys = {json.dumps(sorted([[a, b], [c, d]])) for a, b, c, d in cur.fetchall()}
    elif kind == "reproductive_risk":
        cur.execute(f"SELECT target_kind, target_ref, context FROM smartrx.reproductive_risk WHERE {sourced}")
        keys = {json.dumps([a, b, c]) for a, b, c in cur.fetchall()}
    elif kind == "antibiotic_policy":
        cur.execute(f"SELECT moiety_identifier FROM smartrx.antibiotic_policy WHERE hospital_id IS NULL AND {sourced}")
        keys = {json.dumps([a]) for (a,) in cur.fetchall()}
    elif kind == "treatment_option":
        cur.execute(f"SELECT moiety_identifier, lower(regexp_replace(diagnosis, '\\s+', ' ', 'g')), role FROM smartrx.treatment_option WHERE {sourced}")
        keys = {json.dumps(list(row)) for row in cur.fetchall()}
    elif kind == "hepatic_rule":
        cur.execute(f"SELECT moiety_identifier, condition FROM smartrx.hepatic_rule WHERE {sourced}")
        keys = {json.dumps(list(row)) for row in cur.fetchall()}
    elif kind == "prescribing_cascade":
        cur.execute(f"SELECT trigger_kind, trigger_ref, cascade_kind, cascade_ref FROM smartrx.prescribing_cascade WHERE {sourced}")
        keys = {json.dumps(list(row)) for row in cur.fetchall()}
    elif kind == "baseline_condition":
        cur.execute(f"SELECT lower(condition_code), target_kind, target_ref FROM smartrx.baseline_condition WHERE {sourced}")
        keys = {json.dumps(list(row)) for row in cur.fetchall()}
    elif kind == "clinical_rule":
        cur.execute("""SELECT m.moiety_identifier, r.category, lower(r.parameter), r.operator, r.threshold
                       FROM smartrx.clinical_rules r JOIN smartrx.rule_moiety m ON m.rule_id = r.id
                       WHERE r.provenance IN ('cited','verified') AND r.status <> 'retired'""")
        keys = {json.dumps(list(row)) for row in cur.fetchall()}
    return keys


# ------------------------------------------------------------------------------------------------- the workflow

def person_label(name, ident):
    """How a person is written on a live rule: unambiguous even when two accounts share a display name."""
    return f"{name} (#{ident})"


def _user(user):
    ident = str(user.get("id") or user.get("username") or "").strip()
    name = str(user.get("name") or user.get("full_name") or user.get("username") or "").strip()
    if not ident or len(name) < 2:
        raise ReviewError("Your account has no usable identity for signing a review.")
    return ident, name


def submit(cur, kb, user, hospital_id, kind, fields, citation):
    """Create a pending submission. Returns (id, problems); id is None when there are problems."""
    if kind not in KINDS:
        return None, [f"kind must be one of {', '.join(KINDS)}"]
    ident, name = _user(user)
    cur.execute("SELECT class_code FROM smartrx.drug_class")
    class_codes = {c for (c,) in cur.fetchall()}
    row = {k: (str(fields.get(k)).strip() if fields.get(k) is not None else "") for k in KINDS[kind]["fields"]}
    row.update({"source_id": str(citation.get("source_id") or "").strip(), "source_page": str(citation.get("source_page") or "").strip(),
                "source_quote": str(citation.get("source_quote") or "").strip(), "extracted_by": name})
    problems = validate_row(cur, kb, kind, row, class_codes, set(), check_person=False)
    if problems:
        return None, problems
    key = json.dumps(resolved_key(kb, kind, row))
    if key in _live_keys(cur, kind):
        return None, ["a sourced rule for this subject is already live (retire it first, or edit it in the knowledge files)"]
    cur.execute("SELECT jurisdiction FROM smartrx.guideline_source WHERE source_id = %s", (row["source_id"],))
    jurisdiction = (cur.fetchone() or ["Unknown"])[0]
    payload = {k: row[k] for k in KINDS[kind]["fields"]}
    cur.execute("SAVEPOINT submit_rule")
    try:
        cur.execute("""INSERT INTO smartrx.rule_submission (kind, payload, rule_key, source_id, source_page, source_quote, source_section, jurisdiction,
                           hospital_id, submitted_by, submitted_by_id)
                       VALUES (%s,%s::jsonb,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id""",
                    (kind, json.dumps(payload), key, row["source_id"], row["source_page"], row["source_quote"],
                     (citation.get("source_section") or None), jurisdiction, hospital_id, name, ident))
    except Exception as exc:  # unique violation: the same rule is already pending/approved
        cur.execute("ROLLBACK TO SAVEPOINT submit_rule")
        if getattr(exc, "pgcode", None) == "23505":
            return None, ["this rule has already been submitted (it is pending or approved)"]
        raise
    new_id = cur.fetchone()[0]
    cur.execute("RELEASE SAVEPOINT submit_rule")
    return new_id, []


def _source_label(cur, source_id, page):
    cur.execute("SELECT source_name FROM smartrx.guideline_source WHERE source_id = %s", (source_id,))
    name = (cur.fetchone() or [""])[0]
    return f"{name}, p.{page} ({source_id})"


def apply_submission(cur, kb, sub, approved_by, approved_at=None):
    """Write the live row for an approved submission (also used to re-apply approvals after a CSV ingest). Returns the live id.
    `approved_by` is the approver's person_label."""
    kind, p = sub["kind"], sub["payload"]
    g = lambda k: (p.get(k) or "").strip()  # noqa: E731
    approved_at = approved_at or datetime.now(timezone.utc)
    prov = {"status": "approved", "provenance": "verified", "source_id": sub["source_id"], "source_page": sub["source_page"],
            "source_section": sub.get("source_section"), "source_quote": sub["source_quote"],
            "extracted_by": person_label(sub["submitted_by"], sub["submitted_by_id"]),
            "reviewed_by": person_label(sub["submitted_by"], sub["submitted_by_id"]), "approved_by": approved_by, "approved_at": approved_at, "submission_id": sub["id"]}
    source = _source_label(cur, sub["source_id"], sub["source_page"])
    num = lambda k: g(k) or None  # noqa: E731
    if kind == "dose_limit":
        moiety = _resolve(kb, "substance", g("drug"))
        row = {"moiety_identifier": moiety, "population": g("population"), "max_single_mg": num("max_single_mg"), "max_daily_mg": num("max_daily_mg"),
               "max_mg_per_kg_day": num("max_mg_per_kg_day"), "max_doses_per_week": num("max_doses_per_week"), "note": g("note") or None, "source": source}
    elif kind == "interaction":
        row = {"a_kind": g("a_kind"), "a_ref": _resolve(kb, g("a_kind"), g("a")), "b_kind": g("b_kind"), "b_ref": _resolve(kb, g("b_kind"), g("b")),
               "severity": g("severity"), "mechanism": g("mechanism") or None, "message": g("message"), "recommendation": g("recommendation") or None,
               "source": source, "evidence": "curated"}
    elif kind == "reproductive_risk":
        row = {"target_kind": g("target_kind"), "target_ref": _resolve(kb, g("target_kind"), g("target")), "context": g("context"), "severity": g("severity"),
               "message": g("message"), "recommendation": g("recommendation") or None, "source": source}
    elif kind == "antibiotic_policy":
        row = {"hospital_id": None, "moiety_identifier": _resolve(kb, "substance", g("drug")), "tier": g("tier"), "restricted_to": g("restricted_to") or None,
               "requires_justification": g("requires_justification").lower() != "false", "message": g("message") or None, "source": source}
    elif kind == "treatment_option":
        row = {"diagnosis": g("diagnosis"), "keywords": g("keywords") or None, "icd10": g("icd10") or None,
               "moiety_identifier": _resolve(kb, "substance", g("drug")), "role": g("role"), "applies_to": g("applies_to") or "any",
               "note": g("note") or None, "source": source}
    elif kind == "hepatic_rule":
        row = {"moiety_identifier": _resolve(kb, "substance", g("drug")), "condition": g("condition"), "severity": g("severity"),
               "message": g("message"), "recommendation": g("recommendation") or None, "source": source}
    elif kind == "prescribing_cascade":
        row = {"trigger_kind": g("trigger_kind"), "trigger_ref": _resolve(kb, g("trigger_kind"), g("trigger")),
               "cascade_kind": g("cascade_kind"), "cascade_ref": _resolve(kb, g("cascade_kind"), g("cascade")),
               "adverse_effect": g("adverse_effect"), "severity": g("severity"),
               "message": g("message"), "recommendation": g("recommendation") or None, "source": source}
    elif kind == "baseline_condition":
        row = {"condition_code": g("condition_code").lower(), "condition_name": g("condition_name"),
               "target_kind": g("target_kind"), "target_ref": _resolve(kb, g("target_kind"), g("target")),
               "severity": g("severity"), "message": g("message"), "recommendation": g("recommendation") or None, "source": source}
    else:
        row = {"drug_name": g("drug_name"), "category": g("category"), "parameter": g("parameter"), "operator": g("operator"), "threshold": g("threshold"),
               "unit": g("unit") or None, "severity": g("severity"), "is_blocking": False, "message": g("message"), "recommendation": g("recommendation") or None,
               "source": source}
    row.update(prov)
    cols = list(row)
    cur.execute(f"INSERT INTO smartrx.{LIVE_TABLE[kind]} ({', '.join(cols)}) VALUES ({', '.join(['%s'] * len(cols))}) RETURNING id", [row[c] for c in cols])
    live_id = cur.fetchone()[0]
    if kind == "clinical_rule":
        cur.execute("INSERT INTO smartrx.rule_moiety (rule_id, moiety_identifier) VALUES (%s, %s) ON CONFLICT DO NOTHING",
                    (live_id, _resolve(kb, "substance", g("drug_name"))))
    return live_id


def bump_rule_set(cur, salt=""):
    """New rule-set version, so caches reload and every response says which knowledge produced it."""
    cur.execute("SELECT content_hash FROM smartrx.rule_set_state WHERE id = 1")
    row = cur.fetchone()
    import hashlib
    digest = hashlib.sha256(f"{row[0] if row else ''}|{salt}|{uuid.uuid4()}".encode()).hexdigest()
    cur.execute("""INSERT INTO smartrx.rule_set_state (id, version, content_hash, built_at) VALUES (1, %s, %s, NOW())
                   ON CONFLICT (id) DO UPDATE SET version = EXCLUDED.version, content_hash = EXCLUDED.content_hash, built_at = NOW()""",
                (f"{datetime.now(timezone.utc):%Y.%m.%d}-{digest[:8]}", digest))


def _fetch(cur, submission_id, lock=False):
    cur.execute("""SELECT id, kind, payload, source_id, source_page, source_quote, source_section, submitted_by, submitted_by_id, status
                   FROM smartrx.rule_submission WHERE id = %s""" + (" FOR UPDATE" if lock else ""), (submission_id,))
    r = cur.fetchone()
    if not r:
        raise ReviewError("Submission not found.")
    return dict(zip(("id", "kind", "payload", "source_id", "source_page", "source_quote", "source_section", "submitted_by", "submitted_by_id", "status"), r))


def approve(cur, kb, submission_id, user):
    ident, name = _user(user)
    sub = _fetch(cur, submission_id, lock=True)
    if sub["status"] != "pending":
        raise ReviewError(f"Only pending submissions can be approved (this one is {sub['status']}).")
    if sub["submitted_by_id"] == ident:
        raise ReviewError("You submitted this rule: a different person must approve it.")
    ok, reason = quotes.verify_quote(cur, sub["source_id"], sub["source_page"], sub["source_quote"])
    if not ok:
        raise ReviewError(f"The citation no longer verifies: {reason}")
    live_id = apply_submission(cur, kb, sub, person_label(name, ident))
    cur.execute("""UPDATE smartrx.rule_submission SET status = 'approved', approved_by = %s, approved_by_id = %s, approved_at = NOW()
                   WHERE id = %s""", (name, ident, submission_id))
    bump_rule_set(cur, f"approve:{submission_id}")
    return live_id


def reject(cur, submission_id, user, note):
    ident, name = _user(user)
    note = (note or "").strip()
    if len(note) < 5:
        raise ReviewError("Say why the rule is being rejected (at least 5 characters).")
    sub = _fetch(cur, submission_id, lock=True)
    if sub["status"] != "pending":
        raise ReviewError(f"Only pending submissions can be rejected (this one is {sub['status']}).")
    cur.execute("""UPDATE smartrx.rule_submission SET status = 'rejected', decided_by = %s, decided_by_id = %s, decided_at = NOW(), decision_note = %s
                   WHERE id = %s""", (name, ident, note[:500], submission_id))


def retire(cur, submission_id, user, note):
    """Withdraw an approved rule from use. The submission and its history are kept."""
    ident, name = _user(user)
    note = (note or "").strip()
    if len(note) < 5:
        raise ReviewError("Say why the rule is being retired (at least 5 characters).")
    sub = _fetch(cur, submission_id, lock=True)
    if sub["status"] != "approved":
        raise ReviewError(f"Only approved rules can be retired (this one is {sub['status']}).")
    cur.execute(f"UPDATE smartrx.{LIVE_TABLE[sub['kind']]} SET status = 'retired' WHERE submission_id = %s", (submission_id,))
    cur.execute("""UPDATE smartrx.rule_submission SET status = 'retired', decided_by = %s, decided_by_id = %s, decided_at = NOW(), decision_note = %s
                   WHERE id = %s""", (name, ident, note[:500], submission_id))
    bump_rule_set(cur, f"retire:{submission_id}")


def reload_approved(cur, kb):
    """Re-apply every approved submission (after the CSV ingest rebuilt the live tables). Returns (applied, skipped[(id, reason)])."""
    cur.execute("""SELECT id, kind, payload, source_id, source_page, source_quote, source_section, submitted_by, submitted_by_id, status,
                          approved_by, approved_at, approved_by_id FROM smartrx.rule_submission WHERE status = 'approved' ORDER BY id""")
    rows = cur.fetchall()
    applied, skipped = 0, []
    own_transaction = bool(getattr(cur.connection, "autocommit", False))   # savepoints need a transaction block
    if own_transaction:
        cur.execute("BEGIN")
    for r in rows:
        sub = dict(zip(("id", "kind", "payload", "source_id", "source_page", "source_quote", "source_section", "submitted_by", "submitted_by_id", "status"), r[:10]))
        cur.execute("SAVEPOINT reapply")
        try:
            apply_submission(cur, kb, sub, person_label(r[10], r[12]), r[11])
            applied += 1
            cur.execute("RELEASE SAVEPOINT reapply")
        except Exception as exc:  # a rule whose drug disappeared from the catalogue must not stop the reload
            cur.execute("ROLLBACK TO SAVEPOINT reapply")
            skipped.append((sub["id"], str(exc).splitlines()[0][:120]))
    if own_transaction:
        cur.execute("COMMIT")
    return applied, skipped
