"""SmartRx HTTP API. Thin by design: authentication, validation, serialization.

All safety logic lives in engine.py / allergy.py / resolver.py and is deterministic.
"""
import hashlib
import json
import logging
import re
import time

import psycopg2
from flask import Blueprint, g, jsonify, request

from core.auth import SESSION_COOKIE_NAME, resolve_user_permissions
from core.limiter import client_address, limiter
from shared.hospital import current_hospital_id
from shared.session_auth import require_permissions
from utils.database import get_connection

from . import allergy as allergy_mod
from . import context as context_mod
from . import engine, guidelines, knowledge, quotes, review, treatment
from .config import ENGINE_VERSION
from .knowledge import KnowledgeUnavailable, get_knowledge
from .review import ReviewError
from .schemas import ValidationError, validate_allergy, validate_evaluate, validate_override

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
        conn.commit()
    return jsonify({"id": row_id, "created_at": created.isoformat(), **{k: data[k] for k in ("alert_id", "reason_code")}}), 201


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
    return cur.fetchone() is not None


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
            cur.execute(f"""SELECT COUNT(*), COUNT(*) FILTER (WHERE l.mode = 'live'), COUNT(*) FILTER (WHERE l.mode = 'shadow'),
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
    return jsonify({"integrity": integrity, "rule_set_version": kb.version, "rules": rules})
