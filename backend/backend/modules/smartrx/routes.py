"""SmartRx HTTP API. Thin by design: authentication, validation, serialization.

All safety logic lives in engine.py / allergy.py / resolver.py and is deterministic.
"""
import hashlib
import json
import logging
import re
import time

import psycopg2
from flask import Blueprint, current_app, g, jsonify, request

from core.auth import SESSION_COOKIE_NAME, resolve_user_permissions
from core.limiter import client_address, limiter
from shared.hospital import current_hospital_id
from shared.session_auth import require_permissions
from utils.database import get_connection

from . import allergy as allergy_mod
from . import context as context_mod
from ai import guard as ai_guard
from . import clearance as clearance_mod
from . import case_reference, case_review, engine, explanation, guidelines, knowledge, quotes, review, treatment, vocabulary
from .config import ENGINE_VERSION
from .knowledge import KnowledgeUnavailable, get_knowledge
from .review import ReviewError
from .schemas import ValidationError, validate_allergy, validate_evaluate, validate_intervention, validate_override

logger = logging.getLogger(__name__)
smartrx_bp = Blueprint("smartrx", __name__)

MAX_REQUEST_BYTES = 256 * 1024   # a real evaluation is under 20 KB; the app-wide limit (200 MB) is far too generous for these endpoints


def _session_key():
    """Rate-limit per login session, not per IP address: workstations behind one NAT address must not throttle each other,
    and a prescriber typing triggers about one check per second."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    return "smartrx-session:" + hashlib.sha256(token.encode()).hexdigest()[:24] if token else client_address()


@smartrx_bp.before_request
def _reject_oversized_bodies():
    if request.content_length and request.content_length > MAX_REQUEST_BYTES:
        return jsonify({"status": "invalid_request", "error": "Request body is too large."}), 413


def _unavailable(exc):
    logger.error("SmartRx knowledge unavailable: %s", exc)
    # Never a silent pass: callers must show that safety checks did not run.
    return jsonify({"status": "engine_unavailable", "check_status": "not_run",
                    "error": "SmartRx safety checks are unavailable right now. Verify the prescription manually.",
                    "alerts": []}), 503


def _bad_request(exc):
    return jsonify({"status": "invalid_request", "error": str(exc), "field": getattr(exc, "field", None)}), 400


def _knowledge_integrity(cur):
    """How much of the loaded clinical knowledge is actually sourced. `active_*` is what prescribers can see."""
    tables = {"clinical_rules": "clinical_rules", "interactions": "drug_interaction", "dose_limits": "dose_limit",
              "reproductive_risk": "reproductive_risk", "cross_reactivity": "cross_reactivity", "antibiotic_policy": "antibiotic_policy",
              "treatment_options": "treatment_option", "hepatic_rules": "hepatic_rule"}
    out = {}
    for label, table in tables.items():
        cur.execute(f"SELECT provenance, status, COUNT(*) FROM smartrx.{table} GROUP BY 1, 2")
        counts = {}
        for prov, status, n in cur.fetchall():
            counts.setdefault(prov, {})[status] = n
        out[label] = counts
    cur.execute("SELECT COUNT(*) FROM smartrx.drug_class WHERE status = 'approved' AND provenance = 'unsourced'")
    out["active_unsourced_drug_classes"] = cur.fetchone()[0]
    out["unverified_but_active"] = sum(n for t, c in out.items() if isinstance(c, dict)
                                       for prov, st in c.items() if prov == "cited" for status, n in st.items() if status == "approved")
    out["verified_active"] = sum(n for t, c in out.items() if isinstance(c, dict)
                                 for prov, st in c.items() if prov == "verified" for status, n in st.items() if status == "approved")
    return out


@smartrx_bp.route("/api/smartrx/health", methods=["GET"])
@require_permissions("patients.read")
def smartrx_health():
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur)
            cur.execute("SELECT version FROM smartrx.schema_migrations ORDER BY version DESC LIMIT 1")
            schema = (cur.fetchone() or [None])[0]
            cur.execute("SELECT COUNT(*) FROM smartrx.medication_catalog_items")
            brands = cur.fetchone()[0]
            integrity = _knowledge_integrity(cur)
        except (KnowledgeUnavailable, psycopg2.Error) as exc:
            return _unavailable(exc)
    return jsonify({"status": "ok", "engine_version": ENGINE_VERSION, "rule_set_version": kb.version,
                    "schema_version": schema, "brands": brands, "rules": len(kb.rules), "classes": len(kb.classes),
                    "knowledge_integrity": integrity})


@smartrx_bp.route("/api/smartrx/catalog/search", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("600 per minute", key_func=_session_key)
def catalog_search():
    """Typeahead over the brand catalogue (full-text prefix search on a GIN index)."""
    query = (request.args.get("q") or "").strip()[:80]
    try:
        limit = max(1, min(int(request.args.get("limit", 15)), 50))
    except ValueError:
        return _bad_request(ValidationError("limit must be a number", "limit"))
    clean = re.sub(r"[^\w\s]", " ", query).strip()
    if len(clean) < 2:
        return jsonify({"items": [], "count": 0})

    words = clean.split()
    ts_query = " & ".join(w + ":*" for w in words)
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            cur.execute("""
                SELECT id, brand_name, generic_name, moiety_identifiers, dose_form, route, nlem_level, is_high_alert, route_hint
                FROM smartrx.medication_catalog_items
                WHERE to_tsvector('simple', brand_name || ' ' || COALESCE(generic_name, '')) @@ to_tsquery('simple', %s)
                ORDER BY (LOWER(brand_name) LIKE LOWER(%s)) DESC, LENGTH(brand_name), id
                LIMIT %s""", (ts_query, clean + "%", limit))
            rows = cur.fetchall()
        except psycopg2.errors.UndefinedTable as exc:
            return _unavailable(exc)
    items = [{"id": str(r[0]), "brand_name": r[1], "generic_name": r[2] or "", "substance_identifiers": r[3] or "",
              "dose_form": r[4] or "", "route": r[5] or "", "nlem_level": r[6], "is_high_alert": bool(r[7]),
              "route_hint": r[8]} for r in rows]
    return jsonify({"items": items, "count": len(items)})


@smartrx_bp.route("/api/smartrx/evaluate", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("300 per minute", key_func=_session_key)
def evaluate_prescription():
    """Deterministic safety evaluation of a prescription (see engine.py). Never blocks signing.

    `shadow: true` (reviewers only) also applies DRAFT rules, to preview what a rule under review would say. Shadow answers are
    labelled `mode: shadow`, are logged separately, and are never what prescribers see."""
    try:
        payload = validate_evaluate(request.get_json(silent=True))
    except ValidationError as exc:
        return _bad_request(exc)
    shadow = payload["shadow"]
    if shadow and not _is_rule_reviewer():
        return jsonify({"status": "forbidden", "error": "Shadow mode previews draft rules and is limited to rule reviewers."}), 403

    refused = _other_patients_visit(payload)
    if refused:
        return refused
    hospital_id = current_hospital_id()
    started = time.perf_counter()
    with get_connection(autocommit=True) as conn:   # one connection for the check and its audit record
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur, include_draft=shadow)
            ctx = context_mod.build(cur, kb, payload, hospital_id)
            result = engine.evaluate(cur, kb, ctx, payload["items"], hospital_id, mode="shadow" if shadow else "live")
        except (KnowledgeUnavailable, psycopg2.errors.UndefinedTable) as exc:
            return _unavailable(exc)
        except psycopg2.Error as exc:
            logger.exception("SmartRx evaluation failed")
            return _unavailable(exc)
        result["status"] = "ok"
        result["patient_id"] = payload["patient_id"]
        _log_evaluation(cur, hospital_id, payload, result, int((time.perf_counter() - started) * 1000))
    return jsonify(result)


@smartrx_bp.route("/api/smartrx/explain", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("200 per minute", key_func=_session_key)
def explain_prescription():
    """
    Build grounded SmartRx explanation input from patient_context + prescription,
    validate any candidate AI output against the post-call validator, and return
    the schema-compliant report (falling back to deterministic rule text on rejection).
    """
    payload = request.get_json(silent=True) or {}
    patient_context = payload.get("patient_context") or {}
    prescription = payload.get("prescription") or []
    if not isinstance(prescription, list):
        return jsonify({"status": "error", "error": "prescription must be a list"}), 400

    hospital_id = current_hospital_id()
    antibiogram_rows = []
    try:
        with get_connection() as conn:
            cur = conn.cursor()
            _ensure_pilot_tables(cur)
            cur.execute("""
                SELECT organism, antibiotic, susceptibility_pct
                FROM smartrx.hospital_antibiogram
                WHERE hospital_id = %s
            """, (hospital_id,))
            antibiogram_rows = [
                {"organism": r[0], "antibiotic": r[1], "susceptibility_pct": float(r[2])}
                for r in cur.fetchall()
            ]
            conn.commit()
    except Exception:
        antibiogram_rows = []

    input_json = explanation.build_explanation_input(
        patient_context=patient_context,
        prescription=prescription,
        engine_findings=payload.get("engine_findings"),
        candidate_alternatives=payload.get("candidate_alternatives"),
        review_id=payload.get("review_id"),
        antibiogram_rows=antibiogram_rows,
    )
    explained = explanation.explain_with_validation(
        input_json=input_json,
        candidate_output=payload.get("candidate_output"),
    )
    return jsonify({
        "status": "ok",
        "review_id": input_json["review_id"],
        "input": input_json,
        **explained,
    })


@smartrx_bp.route("/api/smartrx/explain/spec", methods=["GET"])
@require_permissions("patients.read")
def explain_spec():
    """Return the grounded SmartRx explanation system prompt and curated evidence registry."""
    return jsonify({
        "status": "ok",
        "system_prompt": explanation.SMARTRX_EXPLANATION_SYSTEM_PROMPT,
        "evidence_registry": explanation.CURATED_EVIDENCE_REGISTRY,
    })


def _is_rule_reviewer():
    """Rule reviewers are the people who manage the hospital's formulary and policy (pharmacy managers, administrators)."""
    return "pharmacy.inventory.write" in resolve_user_permissions(g.current_user)


def _log_evaluation(cur, hospital_id, payload, result, duration_ms):
    """Audit trail of what was shown. Best effort: a logging failure must never hide the safety result."""
    try:
        user = getattr(g, "current_user", None) or {}
        digest = hashlib.sha256(json.dumps({"p": payload.get("patient_id"), "i": payload.get("items")}, sort_keys=True).encode()).hexdigest()
        alerts = [{"id": a["id"], "check": a["check"], "severity": a["severity"], "drug_name": a.get("drug_name"),
                   "provenance": a.get("provenance"), "source_ref": a.get("source_ref")} for a in result.get("alerts", [])]
        cur.execute(
            """INSERT INTO smartrx.evaluation_log (hospital_id, user_id, patient_id, encounter_id, rule_set_version, engine_version,
                   check_status, item_count, alert_count, critical_count, warning_count, alerts, input_sha256, duration_ms, mode)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s::jsonb,%s,%s,%s)""",
            (hospital_id, str(user.get("username") or user.get("id") or ""), payload.get("patient_id"), payload.get("encounter_id"),
             result.get("rule_set_version"), result.get("engine_version"), result.get("check_status"), result.get("evaluated_count", 0),
             len(alerts), sum(a["severity"] == "critical" for a in alerts), sum(a["severity"] == "warning" for a in alerts),
             json.dumps(alerts), digest, duration_ms, result.get("mode", "live")))
    except Exception:  # noqa: BLE001
        logger.warning("SmartRx evaluation log write failed", exc_info=True)


@smartrx_bp.route("/api/smartrx/overrides", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def record_override():
    """A prescriber acknowledges a critical alert with a reason. Audit only: it never changes what the engine reports."""
    try:
        data = validate_override(request.get_json(silent=True))
    except ValidationError as exc:
        return _bad_request(exc)
    refused = _other_patients_visit(data)
    if refused:
        return refused
    hospital_id = current_hospital_id()
    user = g.current_user
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("""INSERT INTO smartrx.alert_override (hospital_id, user_id, user_name, patient_id, encounter_id, alert_id, check_name,
                           severity, drug_name, rule_set_version, reason_code, reason_text)
                       VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, created_at""",
                    (hospital_id, str(user.get("id") or ""), str(user.get("username") or user.get("name") or ""), data["patient_id"],
                     data["encounter_id"], data["alert_id"], data["check"], data["severity"], data["drug_name"], data["rule_set_version"],
                     data["reason_code"], data["reason_text"]))
        row_id, created = cur.fetchone()
        _audit_intervention(cur, hospital_id, user, data, "OVERRIDDEN")
        conn.commit()
    return jsonify({"id": row_id, "created_at": created.isoformat(), **{k: data[k] for k in ("alert_id", "reason_code")}}), 201


def _audit_intervention(cur, hospital_id, user, data, action, replacement=None):
    """Append-only record of what the prescriber did about the check. Runs in the caller's transaction, so it cannot be lost."""
    cur.execute("""INSERT INTO smartrx.intervention_audit_log (hospital_id, user_id, user_name, patient_id, encounter_id, alert_id,
                       check_name, severity, drug_name, replacement_drug, action_taken, reason_code, reason_text, rule_set_version)
                   VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (hospital_id, str(user.get("id") or ""), str(user.get("username") or user.get("name") or ""), data["patient_id"],
                 data.get("encounter_id"), data.get("alert_id"), data.get("check"), data.get("severity"), data.get("drug_name"),
                 replacement, action, data.get("reason_code"), data.get("reason_text"), data.get("rule_set_version")))


@smartrx_bp.route("/api/smartrx/interventions", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("120 per minute", key_func=_session_key)
def record_intervention():
    """The prescriber swapped, re-dosed or removed a medicine because of an alert. Audit only."""
    try:
        data = validate_intervention(request.get_json(silent=True))
    except ValidationError as exc:
        return _bad_request(exc)
    refused = _other_patients_visit(data)
    if refused:
        return refused
    with get_connection() as conn:
        cur = conn.cursor()
        _audit_intervention(cur, current_hospital_id(), g.current_user, data, data["action"], data["replacement_drug"])
        conn.commit()
    return jsonify({"status": "recorded", "action": data["action"]}), 201


@smartrx_bp.route("/api/smartrx/dosing/plan", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("240 per minute", key_func=_session_key)
def dosing_plan():
    """Scheduled administrations and units to dispense for each prescription line, from the same frequency reader the safety check uses.
    A line whose frequency or duration cannot be read comes back with a status saying so; nothing is assumed."""
    from . import dosing
    body = request.get_json(silent=True)
    items = body.get("items") if isinstance(body, dict) else None
    if not isinstance(items, list) or len(items) > 60:
        return _bad_request(ValidationError("items must be a list of at most 60 lines", "items"))
    out = []
    for it in items:
        it = it if isinstance(it, dict) else {}
        out.append(dosing.plan_supply(str(it.get("frequency") or "")[:80], str(it.get("dosage") or "")[:80], str(it.get("duration") or "")[:80]))
    return jsonify({"plans": out})


@smartrx_bp.route("/api/smartrx/clearance", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("120 per minute", key_func=_session_key)
def request_clearance():
    """Server-side gate before a prescription is sent. The server runs the check itself (it does not trust the screen's
    answer) and returns a signed short-lived token only when no critical alert is left unacknowledged. If the check cannot run,
    the medicines are NOT cleared unless the prescriber records an audited reason (`engine_unavailable_override`)."""
    body = request.get_json(silent=True)
    try:
        payload = validate_evaluate(body)
    except ValidationError as exc:
        return _bad_request(exc)
    refused = _other_patients_visit(payload)
    if refused:
        return refused
    hospital_id = current_hospital_id()
    user = g.current_user
    user_key = user.get("username") or user.get("id")
    visit = payload.get("encounter_id")
    basis = clearance_mod.evaluated_names(payload["items"])
    if not payload["items"]:
        return jsonify({"cleared": True, "token": clearance_mod.issue(hospital_id, user_key, payload["patient_id"], basis, visit), "blocking": []})

    with get_connection() as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur, include_draft=False)
            ctx = context_mod.build(cur, kb, payload, hospital_id)
            result = engine.evaluate(cur, kb, ctx, payload["items"], hospital_id, mode="live")
        except (KnowledgeUnavailable, psycopg2.Error):
            conn.rollback()
            logger.warning("SmartRx clearance: engine unavailable", exc_info=True)
            return _clearance_without_engine(conn, cur, body, payload, hospital_id, user, user_key, basis)
        alerts = [a for a in result.get("alerts", []) if a.get("severity") == "critical"]
        cur.execute("""SELECT DISTINCT alert_id FROM smartrx.alert_override
                       WHERE COALESCE(hospital_id,0) = COALESCE(%s,0) AND patient_id = %s
                         AND COALESCE(encounter_id,'') = COALESCE(%s,'')""",
                    (hospital_id, payload["patient_id"], payload.get("encounter_id")))
        done = {r[0] for r in cur.fetchall()}
        blocking = [{"id": a["id"], "check": a["check"], "drug_name": a.get("drug_name"), "severity": a["severity"]}
                    for a in alerts if a["id"] not in done]
        conn.commit()
    if blocking:
        return jsonify({"cleared": False, "blocking": blocking, "rule_set_version": result.get("rule_set_version")})
    return jsonify({"cleared": True, "blocking": [], "rule_set_version": result.get("rule_set_version"),
                    "token": clearance_mod.issue(hospital_id, user_key, payload["patient_id"], basis, visit)})


def _clearance_without_engine(conn, cur, body, payload, hospital_id, user, user_key, basis):
    override = (body or {}).get("engine_unavailable_override")
    reason = str((override or {}).get("reason_text") or "").strip()[:500] if isinstance(override, dict) else ""
    if len(reason) < 5:
        return jsonify({"cleared": False, "engine_unavailable": True, "blocking": [],
                        "message": "The safety check could not run. Medicines are not cleared unless you record a reason."})
    data = {"patient_id": payload["patient_id"], "encounter_id": payload.get("encounter_id"), "alert_id": "engine_unavailable",
            "check": None, "severity": None, "drug_name": None, "rule_set_version": None,
            "reason_code": "engine_unavailable", "reason_text": reason}
    _audit_intervention(cur, hospital_id, user, data, "ENGINE_UNAVAILABLE_OVERRIDE")
    conn.commit()
    return jsonify({"cleared": True, "engine_unavailable": True, "blocking": [],
                    "token": clearance_mod.issue(hospital_id, user_key, payload["patient_id"], basis, payload.get("encounter_id"))})


@smartrx_bp.route("/api/smartrx/timeline", methods=["GET"])
@require_permissions("patients.read")
def safety_timeline():
    """What the safety check showed and what the prescriber did about it, oldest first, for one patient (and optionally one visit).
    Repeated identical evaluations (the screen re-checks as the doctor types) are collapsed into one entry."""
    patient_id = (request.args.get("patient_id") or "").strip()[:60]
    if not patient_id:
        return _bad_request(ValidationError("patient_id is required", "patient_id"))
    encounter_id = (request.args.get("encounter_id") or "").strip()[:60] or None
    hospital_id = current_hospital_id()
    scope = "COALESCE(hospital_id,0) = COALESCE(%s,0) AND patient_id = %s AND (%s::text IS NULL OR encounter_id = %s)"
    args = (hospital_id, patient_id, encounter_id, encounter_id)
    events = []
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(f"""SELECT evaluated_at, user_id, alert_count, critical_count, warning_count, rule_set_version
                        FROM smartrx.evaluation_log WHERE mode = 'live' AND {scope} ORDER BY evaluated_at DESC LIMIT 300""", args)
        last = None
        for at, user, alerts, crit, warn, version in reversed(cur.fetchall()):
            sig = (alerts, crit, warn, version)
            if sig == last:
                continue
            last = sig
            events.append({"at": at.isoformat(), "kind": "EVALUATED", "actor": user, "drug_name": None, "version": version,
                           "detail": f"{crit} critical, {warn} warning" if alerts else "No alerts"})
        cur.execute(f"""SELECT created_at, user_name, action_taken, drug_name, replacement_drug, reason_code, severity, rule_set_version, reason_text
                        FROM smartrx.intervention_audit_log WHERE {scope} ORDER BY created_at DESC LIMIT 200""", args)
        for at, user, action, drug, repl, reason, sev, version, text in cur.fetchall():
            detail = f"replaced by {repl}" if repl else (reason or text or "")
            events.append({"at": at.isoformat(), "kind": action, "actor": user, "drug_name": drug, "detail": detail, "severity": sev, "version": version})
        # the AI case reviews run for this visit, and what the doctor decided about each
        cur.execute(f"""SELECT created_at, user_id, ai_model, ai_status, rule_set_version FROM smartrx.ai_review_session WHERE {scope} ORDER BY created_at DESC LIMIT 50""", args)
        for at, user, model, status, version in cur.fetchall():
            events.append({"at": at.isoformat(), "kind": "AI_REVIEW", "actor": user, "drug_name": None, "version": version,
                           "detail": f"{model or 'AI model'}: {status or 'finished'}"})
        cur.execute(f"""SELECT d.created_at, d.user_id, d.decision, d.note, s.rule_set_version FROM smartrx.ai_review_decision d
                        JOIN smartrx.ai_review_session s ON s.id = d.session_id
                        WHERE {scope.replace('hospital_id', 's.hospital_id').replace('patient_id', 's.patient_id').replace('encounter_id', 's.encounter_id')}
                        ORDER BY d.created_at DESC LIMIT 50""", args)
        for at, user, decision, note, version in cur.fetchall():
            events.append({"at": at.isoformat(), "kind": "AI_DECISION", "actor": user, "drug_name": None, "version": version,
                           "detail": (decision or "").replace("_", " ") + (f": {note}" if note else "")})
        # acknowledgements recorded before the intervention log existed
        cur.execute(f"""SELECT o.created_at, o.user_name, o.drug_name, o.reason_code, o.severity FROM smartrx.alert_override o
                        WHERE {scope.replace('hospital_id', 'o.hospital_id').replace('patient_id', 'o.patient_id').replace('encounter_id', 'o.encounter_id')}
                          AND NOT EXISTS (SELECT 1 FROM smartrx.intervention_audit_log i
                                          WHERE i.patient_id = o.patient_id AND i.alert_id = o.alert_id AND i.action_taken = 'OVERRIDDEN'
                                            AND i.created_at BETWEEN o.created_at - interval '5 seconds' AND o.created_at + interval '5 seconds')
                        ORDER BY o.created_at DESC LIMIT 200""", args)
        for at, user, drug, reason, sev in cur.fetchall():
            events.append({"at": at.isoformat(), "kind": "OVERRIDDEN", "actor": user, "drug_name": drug, "detail": reason or "", "severity": sev})
    events.sort(key=lambda e: e["at"])
    return jsonify({"items": events[-200:]})


@smartrx_bp.route("/api/smartrx/overrides", methods=["GET"])
@require_permissions("patients.read")
def list_overrides():
    """Acknowledgements already given for a patient (and optionally one encounter), so the screen can restore them after a reload."""
    patient_id = (request.args.get("patient_id") or "").strip()[:60]
    if not patient_id:
        return _bad_request(ValidationError("patient_id is required", "patient_id"))
    encounter_id = (request.args.get("encounter_id") or "").strip()[:60] or None
    hospital_id = current_hospital_id()
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("""SELECT id, created_at, alert_id, severity, drug_name, reason_code, reason_text, user_name
                       FROM smartrx.alert_override
                       WHERE COALESCE(hospital_id,0) = COALESCE(%s,0) AND patient_id = %s AND (%s::text IS NULL OR encounter_id = %s)
                       ORDER BY id DESC LIMIT 200""", (hospital_id, patient_id, encounter_id, encounter_id))
        items = [{"id": r[0], "created_at": r[1].isoformat(), "alert_id": r[2], "severity": r[3], "drug_name": r[4],
                  "reason_code": r[5], "reason_text": r[6], "by": r[7]} for r in cur.fetchall()]
    return jsonify({"items": items})


# ---- structured allergies -------------------------------------------------------------------------------

def _patient_in_hospital(cur, patient_id, hospital_id):
    cur.execute("SELECT 1 FROM patients WHERE patient_id = %s AND hospital_id = %s", (str(patient_id), hospital_id))
    if cur.fetchone() is not None:
        return True
    cur.execute("SELECT 1 FROM appointments WHERE patient_id = %s AND hospital_id = %s LIMIT 1", (str(patient_id), hospital_id))
    return cur.fetchone() is not None


def _verify_encounter_patient_ownership(cur, hospital_id, patient_id, encounter_id):
    """False when the server holds this visit under a different patient. Visit ids the server never issued (made offline, or by
    another module) cannot be checked here and are allowed through."""
    number = clearance_mod.visit_number(encounter_id)
    if not patient_id or number is None:
        return True
    cur.execute("SELECT patient_id FROM encounters WHERE id = %s AND hospital_id = %s", (number, hospital_id))
    row = cur.fetchone()
    if row is not None and str(row[0]) != str(patient_id):
        return False
    return True


def _other_patients_visit(body):
    """A 409 answer when the request pairs a patient with someone else's visit, otherwise None."""
    body = body if isinstance(body, dict) else {}
    patient_id, encounter_id = str(body.get("patient_id") or "").strip(), body.get("encounter_id")
    if not patient_id or clearance_mod.visit_number(encounter_id) is None:
        return None
    with get_connection(autocommit=True) as conn:
        if _verify_encounter_patient_ownership(conn.cursor(), current_hospital_id(), patient_id, encounter_id):
            return None
    logger.warning("SmartRx: refused a request that paired a visit with the wrong patient")
    return jsonify({"error": "Encounter does not belong to selected patient"}), 409


def _entry_json(row):
    return {"id": row[0], "kind": row[1], "code": row[2], "text": row[3], "reaction": row[4],
            "severity": row[5], "source": row[6]}


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/allergies", methods=["GET"])
@require_permissions("patients.read")
def list_allergies(patient_id):
    hospital_id = current_hospital_id()
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        if not _patient_in_hospital(cur, patient_id, hospital_id):
            return jsonify({"error": "Patient not found"}), 404
        cur.execute("""SELECT id, allergen_kind, allergen_code, allergen_text, reaction, severity, source
                       FROM smartrx.patient_allergy
                       WHERE COALESCE(hospital_id,0)=COALESCE(%s,0) AND patient_id=%s AND status='active' ORDER BY id""",
                    (hospital_id, patient_id))
        return jsonify({"items": [_entry_json(r) for r in cur.fetchall()]})


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/allergies", methods=["POST"])
@require_permissions("patients.clinical.write")
@limiter.limit("60 per minute", key_func=_session_key)
def add_allergy(patient_id):
    """Add one allergen. Free text is resolved to a drug or class; unresolved text is stored as 'unmapped'."""
    try:
        data = validate_allergy(request.get_json(silent=True))
    except ValidationError as exc:
        return _bad_request(exc)
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        if not _patient_in_hospital(cur, patient_id, hospital_id):
            return jsonify({"error": "Patient not found"}), 404
        try:
            kb = get_knowledge(cur)
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        entry = allergy_mod.resolve_allergen(data["text"], kb)
        entry.text, entry.reaction, entry.severity, entry.source = data["text"], data["reaction"], data["severity"], "manual"
        row_id = allergy_mod.save_entry(cur, hospital_id, patient_id, entry, recorded_by=str(g.current_user.get("username") or g.current_user.get("id")))
        conn.commit()
    return jsonify({"id": row_id, **entry.as_dict(), "matched": entry.kind != "unmapped"}), 201


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/allergies/<int:allergy_id>", methods=["DELETE"])
@require_permissions("patients.clinical.write")
def remove_allergy(patient_id, allergy_id):
    """Soft-remove (kept for audit): marks the row entered_in_error."""
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("""UPDATE smartrx.patient_allergy SET status='entered_in_error', updated_at=NOW()
                       WHERE id=%s AND patient_id=%s AND COALESCE(hospital_id,0)=COALESCE(%s,0) AND status='active'""",
                    (allergy_id, patient_id, hospital_id))
        changed = cur.rowcount
        conn.commit()
    return (jsonify({"removed": True}), 200) if changed else (jsonify({"error": "Allergy not found"}), 404)


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/allergies/import-legacy", methods=["POST"])
@require_permissions("patients.clinical.write")
def import_legacy_allergies(patient_id):
    """Convert the patient's free-text allergy fields into structured rows. Unrecognised text is kept as 'unmapped'
    so a clinician can review it; nothing is dropped."""
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT allergies FROM patients WHERE patient_id=%s AND hospital_id=%s", (patient_id, hospital_id))
        row = cur.fetchone()
        if row is None:
            return jsonify({"error": "Patient not found"}), 404
        texts = [row[0]] if row[0] else []
        try:
            cur.execute("SELECT allergies FROM medical_history WHERE patient_id=%s ORDER BY id DESC LIMIT 1", (patient_id,))
            mh = cur.fetchone()
            if mh and mh[0]:
                texts.append(mh[0])
        except psycopg2.Error:
            conn.rollback()
        try:
            kb = get_knowledge(cur)
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        saved, none_known = [], False
        for t in texts:
            entries, nk = allergy_mod.parse_free_text(t, kb)
            none_known = none_known or nk
            for e in entries:
                e.source = "legacy_import"
                saved.append({"id": allergy_mod.save_entry(cur, hospital_id, patient_id, e, recorded_by="legacy_import"), **e.as_dict()})
        conn.commit()
    return jsonify({"imported": saved, "no_known_allergy": none_known,
                    "needs_review": [s["text"] for s in saved if s["kind"] == "unmapped"]})


# ---- hospital formulary and antibiotic policy (runtime data, per hospital) ------------------------------------

def _resolve_drug(cur, drug):
    kb = get_knowledge(cur)
    moiety = kb.moiety_for_name(str(drug or "").strip().lower())
    return kb, moiety


@smartrx_bp.route("/api/smartrx/hospital/formulary", methods=["GET"])
@require_permissions("patients.read")
def list_formulary():
    hospital_id = current_hospital_id()
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur)
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        cur.execute("""SELECT id, moiety_identifier, status, note, alternative FROM smartrx.hospital_formulary
                       WHERE hospital_id = %s ORDER BY id""", (hospital_id,))
        return jsonify({"items": [{"id": r[0], "drug": kb.moiety_label(r[1]), "status": r[2], "note": r[3], "alternative": r[4]}
                                  for r in cur.fetchall()]})


@smartrx_bp.route("/api/smartrx/hospital/formulary", methods=["PUT"])
@require_permissions("pharmacy.inventory.write")
def set_formulary():
    """Set a drug's formulary status for the caller's hospital: formulary | restricted | non_formulary."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.get("status") not in ("formulary", "restricted", "non_formulary"):
        return _bad_request(ValidationError("status must be formulary, restricted or non_formulary", "status"))
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        try:
            kb, moiety = _resolve_drug(cur, data.get("drug"))
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        if not moiety:
            return _bad_request(ValidationError("drug not recognised; use the generic (active ingredient) name", "drug"))
        cur.execute("""INSERT INTO smartrx.hospital_formulary (hospital_id, moiety_identifier, status, note, alternative, updated_by)
                       VALUES (%s,%s,%s,%s,%s,%s)
                       ON CONFLICT (hospital_id, moiety_identifier) DO UPDATE
                         SET status = EXCLUDED.status, note = EXCLUDED.note, alternative = EXCLUDED.alternative,
                             updated_by = EXCLUDED.updated_by, updated_at = NOW() RETURNING id""",
                    (hospital_id, moiety, data["status"], (data.get("note") or "")[:500] or None,
                     (data.get("alternative") or "")[:300] or None, str(g.current_user.get("username") or "")))
        row_id = cur.fetchone()[0]
        conn.commit()
    return jsonify({"id": row_id, "drug": kb.moiety_label(moiety), "status": data["status"]})


@smartrx_bp.route("/api/smartrx/hospital/formulary/<int:row_id>", methods=["DELETE"])
@require_permissions("pharmacy.inventory.write")
def delete_formulary(row_id):
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.hospital_formulary WHERE id = %s AND hospital_id = %s", (row_id, hospital_id))
        changed = cur.rowcount
        conn.commit()
    return (jsonify({"removed": True}), 200) if changed else (jsonify({"error": "Not found"}), 404)


@smartrx_bp.route("/api/smartrx/hospital/antibiotic-policy", methods=["PUT"])
@require_permissions("pharmacy.inventory.write")
def set_antibiotic_policy():
    """Override an antibiotic's stewardship tier for the caller's hospital (tier: access | watch | reserve | unrestricted)."""
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or data.get("tier") not in ("access", "watch", "reserve", "unrestricted"):
        return _bad_request(ValidationError("tier must be access, watch, reserve or unrestricted", "tier"))
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        try:
            kb, moiety = _resolve_drug(cur, data.get("drug"))
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        if not moiety:
            return _bad_request(ValidationError("drug not recognised; use the generic (active ingredient) name", "drug"))
        cur.execute("""INSERT INTO smartrx.antibiotic_policy (hospital_id, moiety_identifier, tier, restricted_to,
                           requires_justification, message, source, status, provenance, updated_by)
                       VALUES (%s,%s,%s,%s,%s,%s,'Hospital antibiotic policy','approved','hospital_policy',%s)
                       ON CONFLICT (COALESCE(hospital_id, 0), moiety_identifier) DO UPDATE
                         SET tier = EXCLUDED.tier, restricted_to = EXCLUDED.restricted_to,
                             requires_justification = EXCLUDED.requires_justification, message = EXCLUDED.message,
                             status = 'approved', updated_by = EXCLUDED.updated_by, updated_at = NOW()""",
                    (hospital_id, moiety, data["tier"], (data.get("restricted_to") or "")[:300] or None,
                     bool(data.get("requires_justification", True)), (data.get("message") or "")[:500] or None,
                     str(g.current_user.get("username") or "")))
        conn.commit()
    return jsonify({"drug": kb.moiety_label(moiety), "tier": data["tier"]})


def _ensure_pilot_tables(cur):
    cur.execute("""
        CREATE TABLE IF NOT EXISTS smartrx.hospital_antibiogram (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL DEFAULT 1,
            organism TEXT NOT NULL,
            antibiotic TEXT NOT NULL,
            susceptibility_pct NUMERIC(5,2) NOT NULL,
            sample_count INTEGER DEFAULT 0,
            effective_date DATE NOT NULL DEFAULT CURRENT_DATE,
            updated_by TEXT,
            updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
            UNIQUE (hospital_id, organism, antibiotic)
        )
    """)
    cur.execute("""
        CREATE TABLE IF NOT EXISTS smartrx.doctor_decision_log (
            id SERIAL PRIMARY KEY,
            hospital_id INTEGER NOT NULL DEFAULT 1,
            review_id TEXT,
            patient_id TEXT NOT NULL,
            encounter_id TEXT,
            doctor_id TEXT NOT NULL,
            decision TEXT NOT NULL CHECK (decision IN ('accept', 'modify', 'reject')),
            justification TEXT,
            missing_data JSONB DEFAULT '[]'::jsonb,
            diagnosis TEXT,
            icd10_code TEXT,
            created_at TIMESTAMP NOT NULL DEFAULT NOW()
        )
    """)


@smartrx_bp.route("/api/smartrx/hospital/antibiogram", methods=["GET", "PUT"])
@require_permissions("patients.read")
def hospital_antibiogram():
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        _ensure_pilot_tables(cur)
        if request.method == "GET":
            cur.execute("""
                SELECT id, organism, antibiotic, susceptibility_pct, sample_count, effective_date, updated_by
                FROM smartrx.hospital_antibiogram
                WHERE hospital_id = %s
                ORDER BY organism, antibiotic
            """, (hospital_id,))
            rows = [{
                "id": r[0], "organism": r[1], "antibiotic": r[2],
                "susceptibility_pct": float(r[3]), "sample_count": r[4],
                "effective_date": r[5].isoformat() if r[5] else None, "updated_by": r[6],
            } for r in cur.fetchall()]
            conn.commit()
            return jsonify({"status": "ok", "items": rows, "count": len(rows)})

        if not _is_rule_reviewer():
            return jsonify({"status": "forbidden", "error": "Pharmacy/admin permission required to update antibiogram."}), 403
        data = request.get_json(silent=True) or {}
        organism = str(data.get("organism") or "").strip()[:120]
        antibiotic = str(data.get("antibiotic") or "").strip()[:120]
        if not organism or not antibiotic:
            return jsonify({"status": "error", "error": "organism and antibiotic are required"}), 400
        try:
            pct = float(data.get("susceptibility_pct"))
        except (TypeError, ValueError):
            return jsonify({"status": "error", "error": "susceptibility_pct must be numeric"}), 400
        samples = int(data.get("sample_count") or 0)
        eff_date = str(data.get("effective_date") or "").strip() or None
        user = getattr(g, "current_user", None) or {}
        cur.execute("""
            INSERT INTO smartrx.hospital_antibiogram
                (hospital_id, organism, antibiotic, susceptibility_pct, sample_count, effective_date, updated_by)
            VALUES (%s, %s, %s, %s, %s, COALESCE(%s::date, CURRENT_DATE), %s)
            ON CONFLICT (hospital_id, organism, antibiotic) DO UPDATE
            SET susceptibility_pct = EXCLUDED.susceptibility_pct,
                sample_count = EXCLUDED.sample_count,
                effective_date = EXCLUDED.effective_date,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
        """, (hospital_id, organism, antibiotic, pct, samples, eff_date, str(user.get("username") or "")))
        conn.commit()
    return jsonify({"status": "ok", "organism": organism, "antibiotic": antibiotic, "susceptibility_pct": pct})


@smartrx_bp.route("/api/smartrx/hospital/antibiogram/<int:row_id>", methods=["DELETE"])
@require_permissions("pharmacy.inventory.write")
def delete_antibiogram_row(row_id):
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        _ensure_pilot_tables(cur)
        cur.execute("DELETE FROM smartrx.hospital_antibiogram WHERE id = %s AND hospital_id = %s", (row_id, hospital_id))
        changed = cur.rowcount
        conn.commit()
    return (jsonify({"removed": True}), 200) if changed else (jsonify({"error": "Not found"}), 404)


@smartrx_bp.route("/api/smartrx/validation/run", methods=["POST"])
@require_permissions("patients.read")
def run_smartrx_validation_suite():
    """Run the 7-failure-mode validator benchmark against the grounded explanation layer."""
    import copy
    inp = explanation.build_explanation_input(
        patient_context={
            "age": 22, "sex": "male", "weight_kg": None, "allergy_status": "unconfirmed",
            "egfr": {"value": None, "date": None}, "lft": {"value": None, "date": None},
            "current_medications": {"status": "not_recorded", "items": []},
            "diagnosis": {"text": "Acute pharyngitis", "coded": "J02.9", "mapping_confirmed": False},
            "clinical_score": None, "rapid_test": None,
        },
        prescription=[{
            "item_id": "rx1", "name": "Azithromycin", "strength": "500 mg",
            "frequency": "OD", "duration_days": 3, "indication": "Acute pharyngitis",
        }],
    )
    baseline = explanation.build_deterministic_explanation(inp)

    def _expect_reject(label, mutator):
        cand = copy.deepcopy(baseline)
        mut_inp = copy.deepcopy(inp)
        mutator(mut_inp, cand)
        ok, violations = explanation.validate_explanation_output(mut_inp, cand)
        return {"name": label, "passed": not ok, "violations_caught": violations}

    def _m_outcome(_i, c):
        c["medicines"][0]["outcome"] = "Appropriate"

    def _m_red_flag(i, c):
        i["engine_findings"][0]["red_flags"] = ["CRITICAL: Penicillin anaphylaxis"]
        c["plan_summary"]["banner"] = None

    def _m_dose(_i, c):
        c["medicines"][0]["fields"]["dose_assessment"] = {
            "text": "Give 500 mg daily.", "evidence_ids": [], "provenance": "ai_wording", "status": "ok"
        }

    def _m_alt(_i, c):
        c["medicines"][0]["fields"]["alternatives"] = {
            "text": "Switch to Amoxicillin.", "evidence_ids": ["E02"], "provenance": "ai_wording", "status": "ok"
        }

    def _m_missing(_i, c):
        c["medicines"][0]["fields"]["patient_suitability"] = {
            "text": "Patient has no allergies and normal kidney function.",
            "evidence_ids": ["E07"], "provenance": "ai_wording", "status": "ok"
        }

    def _m_unknown_ev(_i, c):
        c["medicines"][0]["fields"]["clinical_indication"]["evidence_ids"] = ["E999"]

    base_ok, base_v = explanation.validate_explanation_output(inp, baseline)
    fb = explanation.explain_with_validation(inp, candidate_output={**copy.deepcopy(baseline), "medicines": [{**baseline["medicines"][0], "outcome": "Appropriate"}]})
    results = [
        {"name": "Baseline grounded output accepted", "passed": base_ok, "violations_caught": base_v},
        _expect_reject("1. Altered outcome rejected", _m_outcome),
        _expect_reject("2. Missing red-flag banner rejected", _m_red_flag),
        _expect_reject("3. Claim without evidence_id rejected", _m_dose),
        _expect_reject("4. Unsupported alternative drug rejected", _m_alt),
        _expect_reject("5. Missing data read as normal rejected", _m_missing),
        _expect_reject("6. Unknown evidence_id rejected", _m_unknown_ev),
        {
            "name": "7. Deterministic fallback on rejection",
            "passed": fb["validated"] is False and fb["fallback_used"] is True and fb["report"]["medicines"][0]["outcome"] == "Review alternative",
            "violations_caught": fb["violations"],
        },
    ]
    passed_count = sum(1 for r in results if r["passed"])
    return jsonify({
        "status": "ok",
        "total": len(results),
        "passed": passed_count,
        "all_passed": passed_count == len(results),
        "results": results,
    })


@smartrx_bp.route("/api/smartrx/benchmark/run", methods=["POST"])
@require_permissions("patients.read")
def run_smartrx_benchmark():
    """
    Run a batch of clinician-labelled prescriptions against the grounded
    explanation & validator pipeline and return an accuracy/safety scorecard.
    """
    payload = request.get_json(silent=True) or {}
    scenarios = payload.get("scenarios")
    if not isinstance(scenarios, list) or len(scenarios) == 0:
        scenarios = [
            {
                "id": "J02-DEMO-1",
                "label": "Acute pharyngitis, Azithromycin, unconfirmed allergy & missing Centor",
                "patient_context": {
                    "age": 22, "sex": "male", "weight_kg": None, "allergy_status": "unconfirmed",
                    "egfr": {"value": None, "date": None}, "lft": {"value": None, "date": None},
                    "current_medications": {"status": "not_recorded", "items": []},
                    "diagnosis": {"text": "Acute pharyngitis", "coded": "J02.9", "mapping_confirmed": False},
                    "clinical_score": None, "rapid_test": None,
                },
                "prescription": [{"item_id": "rx1", "name": "Azithromycin", "strength": "500 mg", "frequency": "OD", "duration_days": 3}],
                "expected_outcome": "Review alternative",
            },
            {
                "id": "J02-DEMO-2",
                "label": "Acute pharyngitis, Paracetamol, missing weight & LFT",
                "patient_context": {
                    "age": 22, "sex": "male", "weight_kg": None, "allergy_status": "confirmed",
                    "egfr": {"value": 95, "date": "2026-12-01"}, "lft": {"value": None, "date": None},
                    "current_medications": {"status": "confirmed", "items": []},
                    "diagnosis": {"text": "Acute pharyngitis", "coded": "J02.9", "mapping_confirmed": True},
                    "clinical_score": 1, "rapid_test": None,
                },
                "prescription": [{"item_id": "rx1", "name": "Paracetamol", "strength": "650 mg", "frequency": "TDS", "duration_days": 5}],
                "expected_outcome": "Conditionally appropriate",
            },
            {
                "id": "J02-DEMO-3",
                "label": "Acute pharyngitis, Paracetamol, complete P1 profile",
                "patient_context": {
                    "age": 22, "sex": "male", "weight_kg": 70, "allergy_status": "confirmed",
                    "egfr": {"value": 100, "date": "2026-12-01"}, "lft": {"value": "none", "date": "2026-12-01"},
                    "current_medications": {"status": "confirmed", "items": []},
                    "diagnosis": {"text": "Acute pharyngitis", "coded": "J02.9", "mapping_confirmed": True},
                    "clinical_score": 1, "rapid_test": None,
                    "recent_antibiotics_3m": {"status": "confirmed_none", "agents": []},
                    "cardiac_qtc": {"status": "confirmed_none", "qtc_ms": None},
                },
                "prescription": [{"item_id": "rx1", "name": "Paracetamol", "strength": "650 mg", "frequency": "TDS", "duration_days": 5}],
                "expected_outcome": "Appropriate",
            },
        ]

    case_results = []
    false_appropriate = 0
    missed_critical = 0
    for idx, sc in enumerate(scenarios[:250]):
        cid = str(sc.get("id") or f"CASE-{idx + 1}")
        ctx = sc.get("patient_context") or {}
        rx = sc.get("prescription") or []
        expected_outcome = sc.get("expected_outcome")
        inp = explanation.build_explanation_input(patient_context=ctx, prescription=rx)
        out = explanation.explain_with_validation(inp)
        meds = (out.get("report") or {}).get("medicines") or []
        actual_outcome = meds[0].get("outcome") if meds else None
        has_missing = len(inp.get("missing_data") or []) > 0
        if has_missing and actual_outcome == "Appropriate":
            false_appropriate += 1
        if expected_outcome == "Potentially inappropriate" and actual_outcome != "Potentially inappropriate":
            missed_critical += 1
        outcome_ok = True if not expected_outcome else (actual_outcome == expected_outcome)
        passed = bool(out.get("validated")) and outcome_ok and not (has_missing and actual_outcome == "Appropriate")
        case_results.append({
            "id": cid,
            "label": sc.get("label") or cid,
            "expected_outcome": expected_outcome,
            "actual_outcome": actual_outcome,
            "missing_data_count": len(inp.get("missing_data") or []),
            "validated": bool(out.get("validated")),
            "passed": passed,
        })

    passed_total = sum(1 for r in case_results if r["passed"])
    return jsonify({
        "status": "ok",
        "total": len(case_results),
        "passed": passed_total,
        "failed": len(case_results) - passed_total,
        "false_appropriate_count": false_appropriate,
        "missed_critical_count": missed_critical,
        "results": case_results,
    })


@smartrx_bp.route("/api/smartrx/decisions", methods=["GET", "POST"])
@require_permissions("patients.read")
def smartrx_decisions():
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        _ensure_pilot_tables(cur)
        if request.method == "GET":
            patient_id = (request.args.get("patient_id") or "").strip()
            if patient_id:
                cur.execute("""
                    SELECT id, review_id, patient_id, encounter_id, doctor_id, decision, justification, missing_data, diagnosis, icd10_code, created_at
                    FROM smartrx.doctor_decision_log
                    WHERE hospital_id = %s AND patient_id = %s
                    ORDER BY created_at DESC LIMIT 50
                """, (hospital_id, patient_id))
            else:
                cur.execute("""
                    SELECT id, review_id, patient_id, encounter_id, doctor_id, decision, justification, missing_data, diagnosis, icd10_code, created_at
                    FROM smartrx.doctor_decision_log
                    WHERE hospital_id = %s
                    ORDER BY created_at DESC LIMIT 50
                """, (hospital_id,))
            items = [{
                "id": r[0], "review_id": r[1], "patient_id": r[2], "encounter_id": r[3],
                "doctor_id": r[4], "decision": r[5], "justification": r[6],
                "missing_data": r[7] or [], "diagnosis": r[8], "icd10_code": r[9],
                "created_at": r[10].isoformat() if r[10] else None,
            } for r in cur.fetchall()]
            conn.commit()
            return jsonify({"status": "ok", "decisions": items})

        data = request.get_json(silent=True) or {}
        decision = str(data.get("decision") or "").strip().lower()
        if decision not in ("accept", "modify", "reject"):
            return jsonify({"status": "error", "error": "decision must be accept, modify, or reject"}), 400
        justification = str(data.get("justification") or "").strip()
        if decision in ("modify", "reject") and len(justification) < 3:
            return jsonify({"status": "error", "error": "Clinical justification is required for modify or reject."}), 400
        refused = _other_patients_visit(data)
        if refused:
            return refused
        if data.get("review_id"):
            cur.execute("SELECT patient_id FROM smartrx.ai_review_session WHERE id::text = %s AND hospital_id = %s", (str(data["review_id"]), hospital_id))
            review = cur.fetchone()
            if review and review[0] not in ("unknown", str(data.get("patient_id") or "")):
                return jsonify({"error": "That review belongs to a different patient"}), 409
        user = getattr(g, "current_user", None) or {}
        cur.execute("""
            INSERT INTO smartrx.doctor_decision_log
                (hospital_id, review_id, patient_id, encounter_id, doctor_id, decision, justification, missing_data, diagnosis, icd10_code)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s)
            RETURNING id
        """, (
            hospital_id,
            data.get("review_id"),
            str(data.get("patient_id") or "unknown"),
            data.get("encounter_id"),
            str(user.get("username") or data.get("doctor_id") or "doctor"),
            decision,
            justification or None,
            json.dumps(data.get("missing_data") or []),
            data.get("diagnosis"),
            data.get("icd10_code"),
        ))
        new_id = cur.fetchone()[0]
        conn.commit()
    return jsonify({"status": "ok", "id": new_id, "decision": decision}), 201


@smartrx_bp.route("/api/smartrx/pilot-readiness", methods=["GET"])
@require_permissions("patients.read")
def smartrx_pilot_readiness():
    import os
    hospital_id = current_hospital_id()
    include_draft = str(os.environ.get("SMARTRX_INCLUDE_DRAFT", "false")).lower() == "true"
    allow_unsourced = str(os.environ.get("SMARTRX_ALLOW_UNSOURCED", "false")).lower() == "true"
    with get_connection() as conn:
        cur = conn.cursor()
        _ensure_pilot_tables(cur)
        cur.execute("SELECT COUNT(*) FROM smartrx.hospital_antibiogram WHERE hospital_id = %s", (hospital_id,))
        antibiogram_count = cur.fetchone()[0]
        cur.execute("SELECT COUNT(*) FROM smartrx.doctor_decision_log WHERE hospital_id = %s", (hospital_id,))
        decision_count = cur.fetchone()[0]
        conn.commit()
    return jsonify({
        "status": "ok",
        "production_rule_gating": not include_draft and not allow_unsourced,
        "include_draft_enabled": include_draft,
        "allow_unsourced_enabled": allow_unsourced,
        "antibiogram_entries": antibiogram_count,
        "recorded_decisions": decision_count,
        "curated_evidence_count": len(explanation.CURATED_EVIDENCE_REGISTRY),
    })


# ---- monitoring --------------------------------------------------------------------------------------------

@smartrx_bp.route("/api/smartrx/metrics", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def metrics():
    """How SmartRx is behaving in this hospital over the last N days (default 30). Counts and timings only: no patient content."""
    try:
        days = max(1, min(int(request.args.get("days", 30)), 365))
    except ValueError:
        return _bad_request(ValidationError("days must be a number", "days"))
    hospital_id = current_hospital_id()
    window = "COALESCE(l.hospital_id,0) = COALESCE(%(h)s,0) AND l.evaluated_at >= NOW() - make_interval(days => %(d)s)"
    params = {"h": hospital_id, "d": days}
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            cur.execute(f"""SELECT COUNT(*) FILTER (WHERE l.mode <> 'ai_review'), COUNT(*) FILTER (WHERE l.mode = 'live'), COUNT(*) FILTER (WHERE l.mode = 'shadow'),
                                   COUNT(DISTINCT (l.patient_id, l.encounter_id)) FILTER (WHERE l.mode = 'live'),
                                   COUNT(*) FILTER (WHERE l.critical_count > 0 AND l.mode = 'live'),
                                   COUNT(*) FILTER (WHERE l.warning_count > 0 AND l.mode = 'live'),
                                   COUNT(*) FILTER (WHERE l.check_status = 'partial' AND l.mode = 'live'),
                                   percentile_cont(0.5) WITHIN GROUP (ORDER BY l.duration_ms),
                                   percentile_cont(0.95) WITHIN GROUP (ORDER BY l.duration_ms), MAX(l.duration_ms)
                            FROM smartrx.evaluation_log l WHERE {window}""", params)
            (total, live, shadow, prescriptions, with_critical, with_warning, partial, p50, p95, slowest) = cur.fetchone()

            def table(sql):
                cur.execute(sql, params)
                return cur.fetchall()

            by_check = table(f"""SELECT a->>'check', a->>'severity', COUNT(*) FROM smartrx.evaluation_log l, jsonb_array_elements(l.alerts) a
                                 WHERE {window} AND l.mode = 'live' GROUP BY 1, 2 ORDER BY 3 DESC""")
            top = table(f"""SELECT a->>'check', a->>'severity', a->>'drug_name', COUNT(*) FROM smartrx.evaluation_log l, jsonb_array_elements(l.alerts) a
                            WHERE {window} AND l.mode = 'live' AND a->>'check' <> 'coverage' GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 15""")
            unknown = table(f"""SELECT a->>'drug_name', COUNT(*) FROM smartrx.evaluation_log l, jsonb_array_elements(l.alerts) a
                                WHERE {window} AND l.mode = 'live' AND a->>'id' LIKE 'unmapped-%%' GROUP BY 1 ORDER BY 2 DESC LIMIT 20""")
            provenance = table(f"""SELECT COALESCE(a->>'provenance', 'none'), COUNT(*) FROM smartrx.evaluation_log l, jsonb_array_elements(l.alerts) a
                                   WHERE {window} AND l.mode = 'live' AND a->>'severity' IN ('critical', 'warning') GROUP BY 1 ORDER BY 2 DESC""")
            shown = table(f"""SELECT COUNT(DISTINCT (l.patient_id, l.encounter_id, a->>'id')) FROM smartrx.evaluation_log l, jsonb_array_elements(l.alerts) a
                              WHERE {window} AND l.mode = 'live' AND a->>'severity' = 'critical'""")[0][0]
            acked = table("""SELECT COUNT(DISTINCT (patient_id, encounter_id, alert_id)) FROM smartrx.alert_override l
                             WHERE COALESCE(l.hospital_id,0) = COALESCE(%(h)s,0) AND l.created_at >= NOW() - make_interval(days => %(d)s)
                               AND l.severity = 'critical'""")[0][0]
            reasons = table("""SELECT reason_code, COUNT(*) FROM smartrx.alert_override l
                               WHERE COALESCE(l.hospital_id,0) = COALESCE(%(h)s,0) AND l.created_at >= NOW() - make_interval(days => %(d)s)
                               GROUP BY 1 ORDER BY 2 DESC""")
        except psycopg2.Error as exc:
            return _unavailable(exc)
    rnd = lambda v: None if v is None else round(float(v), 1)  # noqa: E731
    return jsonify({
        "window_days": days,
        "evaluations": {"total": total, "live": live, "shadow": shadow, "prescriptions_checked": prescriptions,
                        "with_critical": with_critical, "with_warning": with_warning, "partially_checked": partial},
        "latency_ms": {"p50": rnd(p50), "p95": rnd(p95), "slowest": slowest},
        "alerts_by_check": [{"check": c, "severity": s, "count": n} for c, s, n in by_check],
        "top_alerts": [{"check": c, "severity": s, "drug": d, "count": n} for c, s, d, n in top],
        "unrecognised_drugs": [{"drug": d, "count": n} for d, n in unknown],
        "knowledge_behind_alerts": {p: n for p, n in provenance},
        "critical_alerts": {"distinct_shown": shown, "distinct_acknowledged": acked,
                            "acknowledgement_rate": None if not shown else round(min(1.0, acked / shown), 3)},
        "override_reasons": {r: n for r, n in reasons},
    })


# ---- who can do what ---------------------------------------------------------------------------------------

def _is_admin():
    return "admin.use" in resolve_user_permissions(g.current_user)


def _can_approve(cur):
    """Administrators, plus clinical approvers an administrator has named in the app."""
    if _is_admin():
        return True
    cur.execute("SELECT 1 FROM smartrx.rule_approver WHERE username = %s", (str(g.current_user.get("username") or ""),))
    return cur.fetchone() is not None


@smartrx_bp.route("/api/smartrx/me", methods=["GET"])
@require_permissions("patients.read")
def whoami():
    """What the signed-in user may do in SmartRx, so screens show only the controls that will work."""
    with get_connection(autocommit=True) as conn:
        try:
            approve = _can_approve(conn.cursor())
        except psycopg2.Error:
            approve = _is_admin()
    return jsonify({"can_review": _is_rule_reviewer(), "can_approve": approve, "is_admin": _is_admin()})


# ---- guideline library (read) ------------------------------------------------------------------------------

@smartrx_bp.route("/api/smartrx/baseline-conditions", methods=["GET"])
@require_permissions("patients.read")
def baseline_condition_list():
    """The congenital / baseline conditions a prescriber can record. They only name a condition; the unsafe drugs come from reviewed rules."""
    return jsonify({"items": vocabulary.baseline_conditions()})


@smartrx_bp.route("/api/smartrx/guidelines/sources", methods=["GET"])
@require_permissions("patients.read")
def guideline_sources():
    jurisdiction = request.args.get("jurisdiction")
    if jurisdiction not in (None, "", "India", "WHO", "International", "US"):
        return _bad_request(ValidationError("unknown jurisdiction", "jurisdiction"))
    with get_connection(autocommit=True) as conn:
        try:
            items = guidelines.list_sources(conn.cursor(), request.args.get("q"), jurisdiction or None)
        except psycopg2.Error as exc:
            return _unavailable(exc)
    return jsonify({"items": items})


@smartrx_bp.route("/api/smartrx/guidelines/search", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("300 per minute", key_func=_session_key)
def guideline_search():
    """Passages from the guideline library. `jurisdiction=India` (default) or `all`."""
    scope = request.args.get("jurisdiction", "India")
    if scope not in ("India", "all"):
        return _bad_request(ValidationError("jurisdiction must be India or all", "jurisdiction"))
    try:
        limit = int(request.args.get("limit", 10))
    except ValueError:
        return _bad_request(ValidationError("limit must be a number", "limit"))
    sources = [x for x in request.args.getlist("source") if re.fullmatch(r"[A-Za-z0-9_\-]{1,40}", x)] or None
    with get_connection(autocommit=True) as conn:
        try:
            items = guidelines.search(conn.cursor(), request.args.get("q"), ["India"] if scope == "India" else None, sources,
                                      request.args.get("exclude_ocr") == "1", min(limit, 20))
        except psycopg2.Error as exc:
            return _unavailable(exc)
    return jsonify({"items": items, "scope": scope})


@smartrx_bp.route("/api/smartrx/treatment-options", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("300 per minute", key_func=_session_key)
def treatment_options():
    """Medicines that an approved, cited Indian guideline listing names for the typed diagnosis. Reference only; nothing is prescribed from here."""
    diagnosis = (request.args.get("diagnosis") or "").strip()[:200]
    with get_connection(autocommit=True) as conn:
        try:
            kb = get_knowledge(conn.cursor())
        except (KnowledgeUnavailable, psycopg2.Error) as exc:
            return _unavailable(exc)
    items = [{"drug": o["drug"], "role": o["role"], "diagnosis": o["diagnosis"], "applies_to": o["applies_to"], "note": o["note"],
              "source_id": o["source_id"], "source_name": o.get("source_name"), "source_page": o["source_page"], "provenance": o["provenance"]}
             for o in (treatment.match_options(kb, diagnosis) if diagnosis else [])]
    return jsonify({"diagnosis": diagnosis, "items": items,
                    "disclaimer": "Listed in the cited national guideline. This is reference material, not a prescription or a recommendation for this patient."})


@smartrx_bp.route("/api/smartrx/guidelines/drug-mentions", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
@limiter.limit("60 per minute", key_func=_session_key)
def guideline_drug_mentions():
    """For reviewers: medicines named beside a diagnosis in Indian guideline text, to read and cite. Not shown to prescribers."""
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur)
            sources = [x for x in request.args.getlist("source") if re.fullmatch(r"[A-Za-z0-9_\-]{1,40}", x)] or None
            items = guidelines.drug_mentions(cur, kb, request.args.get("q", ""), sources)
        except (KnowledgeUnavailable, psycopg2.Error) as exc:
            return _unavailable(exc)
    return jsonify({"items": items})


@smartrx_bp.route("/api/smartrx/guidelines/passage", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def guideline_passage():
    with get_connection(autocommit=True) as conn:
        found = guidelines.get_passage(conn.cursor(), request.args.get("source_id", ""), request.args.get("page", ""))
    return (jsonify(found), 200) if found else (jsonify({"error": "Page not found in the index"}), 404)


# ---- rule review workflow ----------------------------------------------------------------------------------

@smartrx_bp.route("/api/smartrx/review/schema", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def review_schema():
    return jsonify(review.describe_schema())


@smartrx_bp.route("/api/smartrx/review/verify-quote", methods=["POST"])
@require_permissions("pharmacy.inventory.write")
@limiter.limit("120 per minute", key_func=_session_key)
def verify_quote_endpoint():
    data = request.get_json(silent=True) or {}
    with get_connection(autocommit=True) as conn:
        ok, reason = quotes.verify_quote(conn.cursor(), str(data.get("source_id") or "")[:40], str(data.get("source_page") or "")[:60],
                                         str(data.get("source_quote") or "")[:2000])
    return jsonify({"ok": ok, "reason": reason})


@smartrx_bp.route("/api/smartrx/review/submissions", methods=["POST"])
@require_permissions("pharmacy.inventory.write")
@limiter.limit("60 per minute", key_func=_session_key)
def create_submission():
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not isinstance(data.get("fields"), dict) or not isinstance(data.get("citation"), dict):
        return _bad_request(ValidationError("kind, fields and citation are required"))
    hospital_id = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur)
            new_id, problems = review.submit(cur, kb, g.current_user, hospital_id, str(data.get("kind") or ""), data["fields"], data["citation"])
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        except ReviewError as exc:
            conn.rollback()
            return jsonify({"status": "refused", "error": str(exc)}), 409
        if problems:
            conn.rollback()
            return jsonify({"status": "rejected", "problems": problems}), 422
        conn.commit()
    return jsonify({"status": "submitted", "id": new_id}), 201


@smartrx_bp.route("/api/smartrx/review/submissions", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def list_submissions():
    status = request.args.get("status", "pending")
    if status not in ("pending", "approved", "rejected", "retired", "all"):
        return _bad_request(ValidationError("unknown status", "status"))
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        me = str(g.current_user.get("id") or g.current_user.get("username") or "")
        cur.execute("""SELECT id, kind, payload, source_id, source_page, source_quote, jurisdiction, status, submitted_by, submitted_by_id, submitted_at,
                              approved_by, approved_at, decided_by, decided_at, decision_note
                       FROM smartrx.rule_submission WHERE (%s = 'all' OR status = %s) ORDER BY id DESC LIMIT 200""", (status, status))
        rows = cur.fetchall()
        items = []
        for (sid, kind, payload, src, page, quote, jur, st, by, by_id, at, appr, appr_at, dec, dec_at, note) in rows:
            ok, reason = (quotes.verify_quote(cur, src, page, quote) if st == "pending" else (None, None))
            items.append({"id": sid, "kind": kind, "fields": payload, "citation": {"source_id": src, "source_page": page, "source_quote": quote},
                          "jurisdiction": jur, "status": st, "submitted_by": by, "submitted_at": at.isoformat(), "mine": by_id == me,
                          "approved_by": appr, "approved_at": appr_at.isoformat() if appr_at else None, "decided_by": dec,
                          "decided_at": dec_at.isoformat() if dec_at else None, "decision_note": note,
                          "citation_still_verifies": ok, "citation_problem": None if ok else reason})
    return jsonify({"items": items})


def _decide(action, submission_id, note=None):
    with get_connection() as conn:
        cur = conn.cursor()
        if not _can_approve(cur):
            return jsonify({"error": "Approving, rejecting or retiring rules is limited to administrators and named approvers."}), 403
        try:
            kb = get_knowledge(cur)
            if action == "approve":
                review.approve(cur, kb, submission_id, g.current_user)
            elif action == "reject":
                review.reject(cur, submission_id, g.current_user, note)
            else:
                review.retire(cur, submission_id, g.current_user, note)
        except KnowledgeUnavailable as exc:
            return _unavailable(exc)
        except ReviewError as exc:
            conn.rollback()
            return jsonify({"status": "refused", "error": str(exc)}), 409
        conn.commit()
    knowledge.reset_cache()    # this process sees the change at once; other workers pick it up when the rule-set version changes
    return jsonify({"status": action + ("d" if action.endswith("e") else "ed"), "id": submission_id})


@smartrx_bp.route("/api/smartrx/review/submissions/<int:submission_id>/approve", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def approve_submission(submission_id):
    return _decide("approve", submission_id)


@smartrx_bp.route("/api/smartrx/review/submissions/<int:submission_id>/reject", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def reject_submission(submission_id):
    return _decide("reject", submission_id, str((request.get_json(silent=True) or {}).get("note") or ""))


@smartrx_bp.route("/api/smartrx/review/submissions/<int:submission_id>/retire", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def retire_submission(submission_id):
    return _decide("retire", submission_id, str((request.get_json(silent=True) or {}).get("note") or ""))


# ---- approvers (administrators only) -----------------------------------------------------------------------

@smartrx_bp.route("/api/smartrx/review/approvers", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def list_approvers():
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT username, display_name, added_by, added_at, note FROM smartrx.rule_approver ORDER BY username")
        return jsonify({"items": [{"username": u, "display_name": d, "added_by": a, "added_at": t.isoformat(), "note": n} for u, d, a, t, n in cur.fetchall()],
                        "administrators_can_always_approve": True})


@smartrx_bp.route("/api/smartrx/review/approvers", methods=["POST"])
@require_permissions("patients.read")
def add_approver():
    if not _is_admin():
        return jsonify({"error": "Only administrators can name approvers."}), 403
    data = request.get_json(silent=True) or {}
    username = str(data.get("username") or "").strip()[:120]
    if len(username) < 2:
        return _bad_request(ValidationError("username is required", "username"))
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("""INSERT INTO smartrx.rule_approver (username, display_name, added_by, note) VALUES (%s,%s,%s,%s)
                       ON CONFLICT (username) DO UPDATE SET display_name = EXCLUDED.display_name, note = EXCLUDED.note""",
                    (username, str(data.get("display_name") or "")[:120] or None, str(g.current_user.get("username") or ""), str(data.get("note") or "")[:300] or None))
        conn.commit()
    return jsonify({"username": username}), 201


@smartrx_bp.route("/api/smartrx/review/approvers/<username>", methods=["DELETE"])
@require_permissions("patients.read")
def remove_approver(username):
    if not _is_admin():
        return jsonify({"error": "Only administrators can remove approvers."}), 403
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.rule_approver WHERE username = %s", (username[:120],))
        removed = cur.rowcount
        conn.commit()
    return (jsonify({"removed": True}), 200) if removed else (jsonify({"error": "Not an approver"}), 404)


# ---- what is live ------------------------------------------------------------------------------------------

@smartrx_bp.route("/api/smartrx/review/knowledge", methods=["GET"])
@require_permissions("pharmacy.inventory.write")
def live_knowledge():
    """Integrity summary and the rules currently approved and live (the ones prescribers' alerts can come from)."""
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur)
            integrity = _knowledge_integrity(cur)
        except (KnowledgeUnavailable, psycopg2.Error) as exc:
            return _unavailable(exc)

        def label(kind, ref):
            return kb.moiety_label(ref) if kind == "substance" else (kb.classes.get(ref, {}).get("name") or ref)

        rules = []
        cur.execute("SELECT id, moiety_identifier, population, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.dose_limit WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "dose_limit", "id": r[0], "subject": f"{label('substance', r[1])} ({r[2]})", "provenance": r[3], "source_ref": f"{r[4]}, p.{r[5]}" if r[4] else None, "approved_by": r[6], "submission_id": r[7]} for r in cur.fetchall()]
        cur.execute("SELECT id, a_kind, a_ref, b_kind, b_ref, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.drug_interaction WHERE status = 'approved' AND evidence = 'curated' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "interaction", "id": r[0], "subject": f"{label(r[1], r[2])} + {label(r[3], r[4])}", "severity": r[5], "provenance": r[6], "source_ref": f"{r[7]}, p.{r[8]}" if r[7] else None, "approved_by": r[9], "submission_id": r[10]} for r in cur.fetchall()]
        cur.execute("SELECT id, target_kind, target_ref, context, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.reproductive_risk WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "reproductive_risk", "id": r[0], "subject": f"{label(r[1], r[2])} ({r[3]})", "severity": r[4], "provenance": r[5], "source_ref": f"{r[6]}, p.{r[7]}" if r[6] else None, "approved_by": r[8], "submission_id": r[9]} for r in cur.fetchall()]
        cur.execute("SELECT id, moiety_identifier, tier, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.antibiotic_policy WHERE status = 'approved' AND hospital_id IS NULL ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "antibiotic_policy", "id": r[0], "subject": f"{label('substance', r[1])} ({r[2]})", "provenance": r[3], "source_ref": f"{r[4]}, p.{r[5]}" if r[4] else None, "approved_by": r[6], "submission_id": r[7]} for r in cur.fetchall()]
        cur.execute("SELECT id, drug_name, category, parameter, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.clinical_rules WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "clinical_rule", "id": r[0], "subject": f"{r[1]}: {r[2].replace('_', ' ').title()} ({r[3]})", "severity": r[4], "provenance": r[5], "source_ref": f"{r[6]}, p.{r[7]}" if r[6] else None, "approved_by": r[8], "submission_id": r[9]} for r in cur.fetchall()]
        cur.execute("SELECT id, diagnosis, moiety_identifier, role, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.treatment_option WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "treatment_option", "id": r[0], "subject": f"{r[1]}: {label('substance', r[2])} ({r[3].replace('_', ' ')})", "provenance": r[4], "source_ref": f"{r[5]}, p.{r[6]}" if r[5] else None, "approved_by": r[7], "submission_id": r[8]} for r in cur.fetchall()]
        cur.execute("SELECT id, moiety_identifier, condition, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.hepatic_rule WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "hepatic_rule", "id": r[0], "subject": f"{label('substance', r[1])} ({r[2].replace('_', ' ')})", "severity": r[3], "provenance": r[4], "source_ref": f"{r[5]}, p.{r[6]}" if r[5] else None, "approved_by": r[7], "submission_id": r[8]} for r in cur.fetchall()]
        cur.execute("SELECT id, trigger_kind, trigger_ref, cascade_kind, cascade_ref, adverse_effect, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.prescribing_cascade WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "prescribing_cascade", "id": r[0], "subject": f"{label(r[1], r[2])} → {label(r[3], r[4])} ({r[5]})", "severity": r[6], "provenance": r[7], "source_ref": f"{r[8]}, p.{r[9]}" if r[8] else None, "approved_by": r[10], "submission_id": r[11]} for r in cur.fetchall()]
        cur.execute("SELECT id, condition_name, target_kind, target_ref, severity, provenance, source_id, source_page, approved_by, submission_id FROM smartrx.baseline_condition WHERE status = 'approved' ORDER BY id DESC LIMIT 100")
        rules += [{"kind": "baseline_condition", "id": r[0], "subject": f"{r[1]}: {label(r[2], r[3])}", "severity": r[4], "provenance": r[5], "source_ref": f"{r[6]}, p.{r[7]}" if r[6] else None, "approved_by": r[8], "submission_id": r[9]} for r in cur.fetchall()]
    return jsonify({"integrity": integrity, "rule_set_version": kb.version, "rules": rules})


@smartrx_bp.route("/api/smartrx/ai-review", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("120 per minute", key_func=_session_key)
def smartrx_ai_review():
    """Non-blocking clinical pharmacology review for any medicine typed by the doctor."""
    body = request.get_json(silent=True) or {}
    ai_started, ai_prompt_hash = time.perf_counter(), None
    refused = _other_patients_visit(body)
    if refused:
        return refused
    items = body.get("items") or []
    if not isinstance(items, list) or not items:
        return jsonify({"status": "ok", "overall_summary": "", "items": []})
    items = items[:25]
    diagnosis = str(body.get("diagnosis") or "").strip()[:200]
    age = body.get("age")
    sex = str(body.get("sex") or "").strip()[:30]
    allergies = [str(a).strip() for a in (body.get("allergies") or []) if str(a).strip()][:15]
    pregnant = bool(body.get("pregnant"))
    lactating = bool(body.get("lactating"))
    liver = str(body.get("liver_disease") or "").strip()[:40]
    creatinine = body.get("creatinine_mg_dl")

    med_lines = []
    for it in items:
        if not isinstance(it, dict):
            continue
        name = str(it.get("medicine") or it.get("name") or "").strip()[:120]
        if not name:
            continue
        parts = [name, str(it.get("dose") or "").strip(), str(it.get("frequency") or "").strip(), str(it.get("duration") or "").strip()]
        med_lines.append(" ".join(p for p in parts if p))

    if not med_lines:
        return jsonify({"status": "ok", "overall_summary": "", "items": []})

    try:
        from ai import vllm_provider

        patient_bits = []
        if diagnosis:
            patient_bits.append(f"Diagnosis/complaint: {diagnosis}")
        if age is not None:
            patient_bits.append(f"Age: {age}")
        if sex:
            patient_bits.append(f"Sex: {sex}")
        if allergies:
            patient_bits.append(f"Allergies: {', '.join(allergies)}")
        if pregnant:
            patient_bits.append("Pregnant: yes")
        if lactating:
            patient_bits.append("Breastfeeding: yes")
        if liver and liver != "none":
            patient_bits.append(f"Liver status: {liver}")
        if creatinine is not None:
            patient_bits.append(f"Serum creatinine: {creatinine} mg/dL")

        system_prompt = (
            "You are a senior clinical pharmacologist advising a hospital doctor in real time. "
            "Be very specific and clinically detailed, yet SHORT and scannable (no filler words). "
            "Evaluate every prescribed medicine for the patient and diagnosis. Return ONLY valid JSON with keys: "
            "\"overall_summary\" (1 crisp sentence on whether this regimen treats the diagnosis safely), and "
            "\"items\" (array of objects with keys: "
            "\"medicine\" (exact medicine name), "
            "\"verdict\" (\"recommended\" | \"okay\" | \"caution\" | \"avoid\"), "
            "\"treats_condition\" (max 15 words: state clearly if it cures/treats the diagnosis or is symptomatic/not indicated, including drug class), "
            "\"alert\" (null if safe, else max 18 words naming the exact allergy, interaction, renal/hepatic, dose, or mismatch risk), "
            "\"suggestion\" (max 18 words: exact dosing/timing pearl or safer alternative if caution/avoid))."
        )
        user_prompt = (
            f"Patient context: {'; '.join(patient_bits) if patient_bits else 'General adult patient'}\n"
            f"Prescribed medicines:\n" + "\n".join(f"- {m}" for m in med_lines)
        )
        ai_prompt_hash = hashlib.sha256((system_prompt + "\n" + user_prompt).encode("utf-8")).hexdigest()
        # Bounded, limited in how many run at once, and failing fast once the model keeps failing: a slow model must never hold the
        # threads that the deterministic safety check needs.
        raw = ai_guard.guarded(
            "vllm", vllm_provider._chat_completion,
            [{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
            temperature=0.1,
            max_tokens=1200,
            json_mode=True,
            timeout=ai_guard.review_timeout(),
        )
        parsed = json.loads(raw)
        out_items = []
        for row in (parsed.get("items") or []):
            if not isinstance(row, dict):
                continue
            v = str(row.get("verdict") or "okay").lower()
            if v not in ("recommended", "okay", "caution", "avoid"):
                v = "okay"
            out_items.append({
                "medicine": str(row.get("medicine") or "").strip(),
                "verdict": v,
                "treats_condition": str(row.get("treats_condition") or "").strip(),
                "alert": str(row.get("alert")).strip() if row.get("alert") else None,
                "suggestion": str(row.get("suggestion") or "").strip(),
            })
        _log_ai_review(body, "ok", ai_prompt_hash, ai_started)
        return jsonify({
            "status": "ok",
            "overall_summary": str(parsed.get("overall_summary") or "").strip(),
            "items": out_items,
        })
    except Exception as exc:  # noqa: BLE001
        reason = getattr(exc, "reason", "error")
        logger.warning("SmartRx AI review unavailable (%s): %s", reason, exc)
        _log_ai_review(body, reason, ai_prompt_hash, ai_started)
        return jsonify({"status": "unavailable", "reason": reason, "overall_summary": "", "items": []})


def _model_caller(max_tokens):
    """The model, reached only through the bounded queue + guard (timeout, bulkhead, breaker). Returns text or raises AiUnavailable."""
    def call(system, user):
        import os
        from ai import vllm_provider

        wait_s = float(os.getenv("SMARTRX_AI_QUEUE_WAIT_SECONDS", "25") or "25")
        max_q = int(os.getenv("SMARTRX_AI_MAX_QUEUED", "16") or "16")
        raw = ai_guard.guarded_queued(
            "vllm", vllm_provider._chat_completion,
            [{"role": "system", "content": system}, {"role": "user", "content": user}],
            wait_seconds=wait_s, max_queued=max_q,
            temperature=0.1, max_tokens=max_tokens, json_mode=True, timeout=ai_guard.case_review_timeout(),
        )
        return raw
    return call


@smartrx_bp.route("/api/smartrx/case-review", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("30 per minute", key_func=_session_key)
def smartrx_case_review():
    """Advisory review of the whole case (consultation + prescription), asked for by the doctor. See case_review_pipeline.py.

    Order of authority: the rules engine (run here, always returned, never altered by the model), then the SmartRx dataset and guideline
    passages, then the model, whose claims are kept only as far as the evidence supports them. It never clears, blocks or changes a
    prescription. With `async: true` (or SMARTRX_ASYNC_REVIEW) the engine's findings return at once and the AI part is fetched by session id."""
    from . import async_review, case_review_pipeline as pipeline, tasks as tasks_mod

    body = request.get_json(silent=True) or {}
    started = time.perf_counter()
    hospital_id = current_hospital_id()
    if not [m for m in (body.get("medicines") or []) if isinstance(m, dict) and str(m.get("medicine") or "").strip()]:
        return jsonify(pipeline.empty_report())
    refused = _other_patients_visit(body)
    if refused:
        return refused

    if body.get("async") is True or async_review.should_use_async():
        with get_connection(autocommit=True) as conn:
            result = pipeline.run_engine(conn.cursor(), body, hospital_id)
        det = case_review.deterministic_view(result)
        out = {**pipeline.empty_report(det), "status": "pending"}
        out["conclusion"] = case_review.conclusion(out, det, ai_ok=False)
        session_id = _save_review_session(hospital_id, body, "", None, out, "pending", None, None, started, None)
        queued = False
        if session_id and tasks_mod.use_celery():
            try:
                tasks_mod.run_case_review_task.delay(session_id, body, hospital_id=hospital_id)
                queued = True
            except Exception as exc:  # noqa: BLE001   (no broker: a thread, rather than a review left pending)
                logger.warning("SmartRx: could not queue the review (%s); running it on a thread", exc)
        if session_id and not queued:
            import threading

            app = current_app._get_current_object()
            threading.Thread(target=_finish_async_review, args=(app, session_id, body, hospital_id, dict(g.current_user or {})), daemon=True,
                             name=f"smartrx-review-{session_id[:8]}").start()
        out["session_id"] = session_id
        return jsonify(out)

    with get_connection(autocommit=True) as conn:
        out, meta = pipeline.run_review(conn.cursor(), body, hospital_id, call_model=_model_caller(4500), call_verifier=_model_caller(1500))
    _log_ai_review(body, meta["ai_status"], meta["prompt_hash"], started)
    model = None
    if meta["ai_status"] == "ok":
        from ai import vllm_provider
        model = getattr(vllm_provider, "_resolved_model", None)
    out["session_id"] = _save_review_session(hospital_id, body, meta["prompt"], meta["prompt_hash"], out, meta["ai_status"], model, meta["rule_set_version"],
                                              started, meta)
    return jsonify(out)


def _finish_async_review(app, session_id, body, hospital_id, user):
    """Thread entry point: the same job the Celery task runs."""
    from . import tasks

    with app.app_context():
        from utils.database import tenant_scope
        with tenant_scope(hospital_id):
            tasks.finish_review(session_id, body, hospital_id)


def _save_review_session(hospital_id, body, prompt, prompt_hash, out, ai_status, model, rule_set_version, started, meta):
    """Keep what was asked and what came back. Any earlier review of the same visit becomes stale: a review belongs to the prescription and
    context it was made for. Best effort: a storage problem must not stop the doctor seeing the review."""
    try:
        import uuid

        user = getattr(g, "current_user", None) or {}
        session_id = str(uuid.uuid4())
        patient_id, encounter_id = str(body.get("patient_id") or "")[:60], str(body.get("encounter_id") or "")[:60] or None
        snapshot = (meta or {}).get("snapshot")
        with get_connection(autocommit=True) as conn:
            cur = conn.cursor()
            # a review is as old as its request: one that started earlier and finishes later must not replace a newer one
            age = max(0.0, time.perf_counter() - started)
            status = "current"
            if patient_id:
                same_visit = "hospital_id = %s AND patient_id = %s AND encounter_id IS NOT DISTINCT FROM %s"
                cur.execute(f"SELECT 1 FROM smartrx.ai_review_session WHERE {same_visit} AND created_at > NOW() - make_interval(secs => %s) LIMIT 1",
                            (hospital_id, patient_id, encounter_id, age))
                if cur.fetchone():
                    status = "stale"
                else:
                    cur.execute(f"UPDATE smartrx.ai_review_session SET status = 'stale' WHERE {same_visit} AND status = 'current'",
                                (hospital_id, patient_id, encounter_id))
            cur.execute(
                """INSERT INTO smartrx.ai_review_session (id, hospital_id, user_id, patient_id, encounter_id, context_sha256, rule_set_version, engine_version,
                       ai_model, ai_status, ai_latency_ms, snapshot, report, context_snapshot, validation_rejects, async_job_id, status, created_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s, %s, %s, NOW() - make_interval(secs => %s))""",
                (session_id, hospital_id, str(user.get("username") or user.get("id") or "")[:60], patient_id or "unknown", encounter_id,
                 prompt_hash or hashlib.sha256(json.dumps(body.get("medicines") or [], sort_keys=True).encode()).hexdigest(),
                 rule_set_version, ENGINE_VERSION, model, ai_status, int((time.perf_counter() - started) * 1000),
                 json.dumps({"prompt": prompt}), json.dumps({k: v for k, v in out.items() if k != "session_id"}, default=str),
                 json.dumps(snapshot, default=str) if snapshot else None, (meta or {}).get("validation_rejects", 0),
                 session_id if ai_status == "pending" else None, status, age))
        return session_id
    except Exception as exc:  # noqa: BLE001
        logger.warning("could not store the AI review session: %s", exc)
        return None


@smartrx_bp.route("/api/smartrx/case-review/<session_id>", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("120 per minute", key_func=_session_key)
def get_case_review(session_id):
    """A stored review, only for the hospital that made it. `status` says whether it is still the current one for that visit."""
    with get_connection() as conn:
        cur = conn.cursor()
        try:
            cur.execute("SELECT status, created_at, ai_model, ai_status, report, stages FROM smartrx.ai_review_session WHERE id::text = %s AND hospital_id = %s",
                        (str(session_id), current_hospital_id()))
        except psycopg2.Error:
            return jsonify({"error": "not found"}), 404
        row = cur.fetchone()
    if not row:
        return jsonify({"error": "not found"}), 404
    return jsonify({"session_id": session_id, "status": row[0], "created_at": row[1].isoformat(), "ai_model": row[2], "ai_status": row[3], "report": row[4], "stages": row[5] or []})


@smartrx_bp.route("/api/smartrx/case-review/<session_id>/decision", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def decide_case_review(session_id):
    """What the doctor did with the review. Appended, never edited."""
    data = request.get_json(silent=True) or {}
    decision = str(data.get("decision") or "")
    if decision not in ("acknowledged", "accepted_suggestion", "modified_prescription", "dismissed"):
        return jsonify({"error": "decision must be acknowledged, accepted_suggestion, modified_prescription or dismissed"}), 400
    user = g.current_user
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT 1 FROM smartrx.ai_review_session WHERE id::text = %s AND hospital_id = %s", (str(session_id), current_hospital_id()))
        if not cur.fetchone():
            return jsonify({"error": "not found"}), 404
        cur.execute("INSERT INTO smartrx.ai_review_decision (session_id, hospital_id, user_id, decision, note) VALUES (%s::uuid, %s, %s, %s, %s)",
                    (str(session_id), current_hospital_id(), str(user.get("username") or user.get("id") or "")[:60], decision, str(data.get("note") or "")[:500] or None))
        conn.commit()
    return jsonify({"status": "ok"}), 201


@smartrx_bp.route("/api/smartrx/case-review/job/<job_id>", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("120 per minute", key_func=_session_key)
def get_case_review_job(job_id):
    """Status of an asynchronous review: the same stored session, so every web worker answers the same."""
    return get_case_review(job_id)


@smartrx_bp.route("/api/smartrx/case-review/metrics", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def smartrx_case_review_metrics():
    """Tenant-scoped operational metrics for SmartRx AI case reviews."""
    from . import async_review

    with get_connection() as conn:
        metrics = async_review.compute_metrics(conn, hospital_id=current_hospital_id())
    return jsonify(metrics)


@smartrx_bp.route("/api/smartrx/review-queue", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def smartrx_review_queue_list():
    """Clinician bulk review queue with side-by-side citations and quotes."""
    from . import review_queue

    status = request.args.get("status", "pending")
    if status == "all":
        status = None
    limit = request.args.get("limit", default=100, type=int) or 100
    with get_connection() as conn:
        items = review_queue.list_queue(conn, status=status, limit=limit)
    for item in items:
        for k, v in list(item.items()):
            if hasattr(v, "isoformat"):
                item[k] = v.isoformat()
    return jsonify({"items": items, "count": len(items)})


@smartrx_bp.route("/api/smartrx/review-queue/<int:submission_id>/decision", methods=["POST"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def smartrx_review_queue_decide(submission_id):
    """Approve / reject / needs_change a rule submission (enforces two-person rule)."""
    from . import review_queue

    data = request.get_json(silent=True) or {}
    user = g.current_user
    reviewer_id = str(user.get("id") or user.get("username") or "").strip()
    reviewer_name = str(user.get("full_name") or user.get("name") or user.get("username") or "").strip()
    try:
        with get_connection() as conn:
            result = review_queue.decide_submission(
                conn,
                submission_id,
                str(data.get("decision") or ""),
                reviewer_id,
                reviewer_name,
                str(data.get("note") or ""),
            )
    except LookupError as exc:
        return jsonify({"error": str(exc)}), 404
    except PermissionError as exc:
        return jsonify({"error": str(exc)}), 403
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(result)


@smartrx_bp.route("/api/smartrx/review-queue/<int:submission_id>/history", methods=["GET"])
@require_permissions("patients.read")
@limiter.limit("60 per minute", key_func=_session_key)
def smartrx_review_queue_history(submission_id):
    """Append-only review history for a rule submission."""
    from . import review_queue

    with get_connection() as conn:
        history = review_queue.get_history(conn, submission_id)
    for item in history:
        for k, v in list(item.items()):
            if hasattr(v, "isoformat"):
                item[k] = v.isoformat()
    return jsonify({"items": history, "count": len(history)})


def _log_ai_review(body, status, prompt_hash, started):
    """One row per AI review attempt: which model, the SHA-256 of the exact prompt (not the prompt, which holds patient context), how long
    it took and how it ended. Best effort: a logging failure must never change what the doctor sees."""
    try:
        from ai import vllm_provider

        user = getattr(g, "current_user", None) or {}
        with get_connection(autocommit=True) as conn:
            conn.cursor().execute(
                """INSERT INTO smartrx.evaluation_log (hospital_id, user_id, patient_id, encounter_id, engine_version, mode,
                       ai_model, ai_prompt_sha256, ai_latency_ms, ai_status)
                   VALUES (%s, %s, %s, %s, %s, 'ai_review', %s, %s, %s, %s)""",
                (current_hospital_id(), str(user.get("username") or user.get("id") or "")[:60], str(body.get("patient_id") or "")[:60] or None,
                 str(body.get("encounter_id") or "")[:60] or None, ENGINE_VERSION, getattr(vllm_provider, "_resolved_model", None),
                 prompt_hash, int((time.perf_counter() - started) * 1000), status))
    except Exception as exc:  # noqa: BLE001
        logger.warning("could not log the AI review: %s", exc)


# ---- same-class duplicate therapy policy (UC-1.2) ----------------------------------------------------------

@smartrx_bp.route("/api/smartrx/classes", methods=["GET"])
@require_permissions("patients.read")
def list_drug_classes():
    """List drug classes and their clinician-configured same-class duplicate alert policy."""
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("""
            SELECT c.class_code, c.class_name, c.kind, c.status,
                   COALESCE(c.alert_on_duplicate, FALSE),
                   COALESCE(c.duplicate_severity, 'warning'),
                   c.duplicate_note,
                   COUNT(m.moiety_identifier) AS member_count
            FROM smartrx.drug_class c
            LEFT JOIN smartrx.drug_class_member m ON m.class_code = c.class_code
            GROUP BY c.class_code, c.class_name, c.kind, c.status,
                     c.alert_on_duplicate, c.duplicate_severity, c.duplicate_note
            ORDER BY c.class_name
        """)
        items = [
            {
                "class_code": r[0],
                "class_name": r[1],
                "kind": r[2],
                "status": r[3],
                "alert_on_duplicate": bool(r[4]),
                "duplicate_severity": r[5],
                "duplicate_note": r[6],
                "member_count": int(r[7] or 0),
            }
            for r in cur.fetchall()
        ]
    return jsonify({"items": items})


@smartrx_bp.route("/api/smartrx/classes/<class_code>/duplicate-policy", methods=["PATCH"])
@require_permissions("pharmacy.inventory.write")
def update_class_duplicate_policy(class_code):
    """Clinician/pharmacist marks whether duplicating this class triggers an alert."""
    body = request.get_json(silent=True) or {}
    if "alert_on_duplicate" not in body or not isinstance(body.get("alert_on_duplicate"), bool):
        return _bad_request(ValidationError("alert_on_duplicate boolean is required", "alert_on_duplicate"))
    alert_on_dup = bool(body["alert_on_duplicate"])
    severity = str(body.get("duplicate_severity") or "warning").lower()
    if severity not in ("critical", "warning", "info"):
        return _bad_request(ValidationError("duplicate_severity must be critical, warning, or info", "duplicate_severity"))
    note = str(body.get("duplicate_note")).strip()[:400] if body.get("duplicate_note") else None
    reviewer = str((getattr(g, "current_user", None) or {}).get("username") or "reviewer")

    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """UPDATE smartrx.drug_class
               SET alert_on_duplicate = %s,
                   duplicate_severity = %s,
                   duplicate_note = %s,
                   reviewed_by = %s,
                   reviewed_at = NOW()
               WHERE class_code = %s
               RETURNING class_code, class_name, kind, status, alert_on_duplicate, duplicate_severity, duplicate_note""",
            (alert_on_dup, severity, note, reviewer, class_code[:60]),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Drug class not found"}), 404
        cur.execute("SELECT COUNT(*) FROM smartrx.drug_class_member WHERE class_code = %s", (row[0],))
        count = int((cur.fetchone() or [0])[0])
        conn.commit()
    knowledge.reset_cache()
    return jsonify({
        "class_code": row[0],
        "class_name": row[1],
        "kind": row[2],
        "status": row[3],
        "alert_on_duplicate": bool(row[4]),
        "duplicate_severity": row[5],
        "duplicate_note": row[6],
        "member_count": count,
    })


# Register SmartRx V3 endpoints on smartrx_bp
from . import v3_routes as _v3_routes  # noqa: E402, F401
