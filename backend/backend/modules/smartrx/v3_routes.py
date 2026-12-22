"""SmartRx V3 API routes: unified knowledge, terminology, hybrid RAG, coverage, gaps,
rule governance lifecycle, retrieval diagnostics, clinical fact verification,
clinical note auditing, encounter identity reconciliation, and authoritative quantity validation.
"""
from __future__ import annotations

import json
import logging
from flask import g, jsonify, request

from shared.hospital import current_hospital_id
from shared.session_auth import require_permissions
from utils.database import get_connection

from . import clinical_facts, dosing, hybrid_rag, ingestion_adapters, knowledge, knowledge_service, knowledge_staging, terminology
from .knowledge import KnowledgeUnavailable, get_knowledge
from .routes import smartrx_bp

logger = logging.getLogger(__name__)


def _actor():
    u = getattr(g, "current_user", None) or {}
    return str(u.get("id") or u.get("user_id") or u.get("username") or "unknown"), str(u.get("username") or u.get("full_name") or "clinician")


@smartrx_bp.route("/api/smartrx/knowledge/medicine/<path:concept_id>", methods=["GET"])
@require_permissions("patients.read")
def v3_medicine_knowledge(concept_id):
    diagnosis = (request.args.get("diagnosis") or "").strip()
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur, include_draft=False)
        except KnowledgeUnavailable:
            kb = None
        data = knowledge_service.get_medicine_knowledge(cur, kb, concept_id, diagnosis=diagnosis)
    return jsonify(data)


@smartrx_bp.route("/api/smartrx/knowledge/disease/<path:concept_id>", methods=["GET"])
@require_permissions("patients.read")
def v3_disease_knowledge(concept_id):
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur, include_draft=False)
        except KnowledgeUnavailable:
            kb = None
        data = knowledge_service.get_disease_knowledge(cur, kb, concept_id)
    return jsonify(data)


@smartrx_bp.route("/api/smartrx/knowledge/search", methods=["POST"])
@require_permissions("patients.read")
def v3_hybrid_knowledge_search():
    body = request.get_json(silent=True) or {}
    medicine = str(body.get("medicine") or "").strip()
    diagnosis = str(body.get("diagnosis") or "").strip()
    strength = body.get("strength")
    patient = body.get("patient") or {}
    if not medicine and not diagnosis:
        return jsonify({"error": "medicine or diagnosis is required"}), 400
    hid = current_hospital_id()
    with get_connection() as conn:
        cur = conn.cursor()
        try:
            kb = get_knowledge(cur, include_draft=False)
        except KnowledgeUnavailable:
            kb = None
        if medicine:
            result = hybrid_rag.retrieve_for_medicine(
                cur, kb, medicine_name=medicine, strength=strength, diagnosis=diagnosis, patient=patient, hospital_id=hid
            )
        else:
            result = knowledge_service.get_disease_knowledge(cur, kb, diagnosis)
        conn.commit()
    return jsonify(result)


@smartrx_bp.route("/api/smartrx/knowledge/evidence/<evidence_id>", methods=["GET"])
@require_permissions("patients.read")
def v3_get_evidence(evidence_id):
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT evidence_id, source_id, source_version, document_identifier, section_or_page,
                      supporting_text, medicine_concepts, disease_concepts, applicable_population,
                      applicability_conditions, exclusion_conditions, evidence_type, approval_status,
                      jurisdiction, effective_date, review_date
               FROM smartrx.clinical_evidence_record WHERE evidence_id = %s""",
            (evidence_id[:96],),
        )
        r = cur.fetchone()
        if not r:
            return jsonify({"error": "Evidence record not found"}), 404
        cols = (
            "evidence_id", "source_id", "source_version", "document_identifier", "section_or_page",
            "supporting_text", "medicine_concepts", "disease_concepts", "applicable_population",
            "applicability_conditions", "exclusion_conditions", "evidence_type", "approval_status",
            "jurisdiction", "effective_date", "review_date",
        )
        d = dict(zip(cols, r))
        for k in ("effective_date", "review_date"):
            if d.get(k):
                d[k] = d[k].isoformat()
    return jsonify(d)


@smartrx_bp.route("/api/smartrx/knowledge/coverage", methods=["GET"])
@require_permissions("patients.read")
def v3_knowledge_coverage():
    """Actual database-derived knowledge coverage metrics with explicit denominators."""
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE moiety_identifiers IS NOT NULL AND moiety_identifiers <> '') FROM smartrx.medication_catalog_items")
        total_cat, mapped_cat = cur.fetchone()
        cur.execute("SELECT COUNT(DISTINCT moiety_identifier) FROM smartrx.substance_master WHERE moiety_identifier IS NOT NULL")
        total_moieties = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(DISTINCT moiety_identifier) FROM smartrx.dose_limit WHERE status = 'approved'")
        dose_moieties = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(DISTINCT moiety_identifier) FROM smartrx.hepatic_rule WHERE status = 'approved'")
        hepatic_moieties = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.clinical_rules WHERE status = 'approved'")
        approved_rules = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.drug_interaction WHERE status = 'approved'")
        approved_ix = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.reproductive_risk WHERE status = 'approved'")
        approved_repro = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.treatment_option WHERE status = 'approved'")
        approved_tx = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.guideline_document")
        total_docs = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.guideline_passage")
        total_passages = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE embedding IS NOT NULL) FROM smartrx.clinical_evidence_record")
        staged_ev, vec_ev = cur.fetchone()
        cur.execute("SELECT COUNT(*) FROM smartrx.guideline_passage WHERE embedding IS NOT NULL")
        vec_passages = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.rule_submission WHERE status IN ('draft', 'pending', 'under_review')")
        review_queue_cnt = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.knowledge_source_registry WHERE last_sync_status IN ('failed', 'unavailable')")
        sync_failures = int((cur.fetchone() or [0])[0] or 0)
        cur.execute("SELECT COUNT(*) FROM smartrx.knowledge_gap WHERE status = 'open'")
        open_gaps = int((cur.fetchone() or [0])[0] or 0)

    refs = knowledge_service._ensure_reference_indexes()
    return jsonify({
        "catalogue": {
            "total_items": int(total_cat or 0),
            "verified_mapped_items": int(mapped_cat or 0),
            "mapping_coverage_pct": round((mapped_cat / total_cat) * 100, 2) if total_cat else 0.0,
        },
        "executable_approved_rules": {
            "total_active_moieties": total_moieties,
            "dose_rule_moieties": dose_moieties,
            "dose_rule_coverage_pct": round((dose_moieties / total_moieties) * 100, 2) if total_moieties else 0.0,
            "hepatic_rule_moieties": hepatic_moieties,
            "clinical_rules": approved_rules,
            "drug_interactions": approved_ix,
            "reproductive_risk_rules": approved_repro,
            "treatment_options": approved_tx,
        },
        "reference_library": {
            "source_documents": total_docs,
            "guideline_passages": total_passages,
            "staged_evidence_records": int(staged_ev or 0),
            "vector_indexed_passages": int(vec_ev or 0) + vec_passages,
            "medi_indexed_ingredients": len(refs["medi"]),
            "nlem_2022_medicines": len(refs["nlem"]),
        },
        "governance": {
            "review_queue": review_queue_cnt,
            "source_sync_failures": sync_failures,
        },
        "open_knowledge_gaps": open_gaps,
        "note": "Coverage measures dataset completeness against denominators, not clinical accuracy.",
    })


@smartrx_bp.route("/api/smartrx/knowledge/gaps", methods=["GET"])
@require_permissions("patients.read")
def v3_knowledge_gaps():
    status_filter = (request.args.get("status") or "open").strip().lower()
    limit = max(1, min(int(request.args.get("limit", 50)), 200))
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT id, gap_key, medicine_identifier, ingredient_identifier, diagnosis_concept,
                      missing_category, attempted_strategies, failure_reason, occurrence_count,
                      clinical_importance, affected_encounters, formulary_item, required_action,
                      status, first_seen_at, last_seen_at
               FROM smartrx.knowledge_gap
               WHERE (%s = 'all' OR status = %s)
               ORDER BY CASE clinical_importance WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                        occurrence_count DESC, last_seen_at DESC
               LIMIT %s""",
            (status_filter, status_filter, limit),
        )
        cols = (
            "id", "gap_key", "medicine_identifier", "ingredient_identifier", "diagnosis_concept",
            "missing_category", "attempted_strategies", "failure_reason", "occurrence_count",
            "clinical_importance", "affected_encounters", "formulary_item", "required_action",
            "status", "first_seen_at", "last_seen_at",
        )
        items = []
        for r in cur.fetchall():
            d = dict(zip(cols, r))
            for k in ("first_seen_at", "last_seen_at"):
                if d.get(k):
                    d[k] = d[k].isoformat()
            items.append(d)
    return jsonify({"items": items, "count": len(items)})


@smartrx_bp.route("/api/smartrx/health/services", methods=["GET"])
@require_permissions("patients.read")
def v3_services_health():
    """Real-time health of PostgreSQL, Redis, Celery, vLLM, Ollama Embeddings, Ingestion, and Vector Retrieval."""
    import os
    from ai import vllm_provider
    from utils.embeddings import generate_embedding

    services = {}
    # 1. PostgreSQL + Vector counts
    try:
        with get_connection(autocommit=True) as conn:
            cur = conn.cursor()
            cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE embedding IS NOT NULL) FROM smartrx.clinical_evidence_record")
            ev_tot, ev_vec = cur.fetchone()
            cur.execute("SELECT COUNT(*), COUNT(*) FILTER (WHERE embedding IS NOT NULL) FROM smartrx.guideline_passage")
            gp_tot, gp_vec = cur.fetchone()
        services["postgresql"] = {"status": "available"}
        services["vector_retrieval"] = {
            "status": "available" if (ev_vec + gp_vec) > 0 else "degraded",
            "vectorized_evidence": int(ev_vec or 0),
            "total_evidence": int(ev_tot or 0),
            "vectorized_passages": int(gp_vec or 0),
            "total_passages": int(gp_tot or 0),
        }
    except Exception as exc:
        services["postgresql"] = {"status": "unavailable", "detail": type(exc).__name__}
        services["vector_retrieval"] = {"status": "unavailable"}

    # 2. Redis & Celery
    redis_url = os.getenv("REDIS_URL")
    if not redis_url:
        services["redis"] = {"status": "misconfigured", "detail": "REDIS_URL not set; using single-process fallback"}
        services["celery"] = {"status": "degraded", "detail": "Broker unavailable without REDIS_URL"}
    else:
        try:
            import redis as redis_lib
            r = redis_lib.from_url(redis_url, socket_connect_timeout=2)
            r.ping()
            services["redis"] = {"status": "available"}
            services["celery"] = {"status": "available"}
        except Exception as exc:
            services["redis"] = {"status": "unavailable", "detail": type(exc).__name__}
            services["celery"] = {"status": "unavailable", "detail": type(exc).__name__}

    # 3. vLLM
    if not vllm_provider.VLLM_BASE_URL:
        services["vllm"] = {"status": "misconfigured"}
    else:
        try:
            models = vllm_provider._served_models(timeout=4)
            services["vllm"] = {"status": "available", "models": models}
        except Exception as exc:
            services["vllm"] = {"status": "timed_out" if "Timeout" in type(exc).__name__ else "unavailable", "detail": type(exc).__name__}

    # 4. Ollama Embeddings
    try:
        vec = generate_embedding("health check")
        services["embeddings"] = {"status": "available" if vec and len(vec) == 768 else "unavailable", "dim": len(vec) if vec else 0}
    except Exception as exc:
        services["embeddings"] = {"status": "unavailable", "detail": type(exc).__name__}

    return jsonify({"services": services})


@smartrx_bp.route("/api/smartrx/knowledge/draft-audit", methods=["GET"])
@require_permissions("patients.read")
def v3_draft_audit():
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        data = knowledge_staging.audit_draft_rules(cur)
    return jsonify(data)


@smartrx_bp.route("/api/smartrx/knowledge/sources", methods=["GET"])
@require_permissions("patients.read")
def v3_knowledge_sources():
    with get_connection() as conn:
        cur = conn.cursor()
        items = ingestion_adapters.list_sources_status(cur)
        conn.commit()
    return jsonify({"items": items})


@smartrx_bp.route("/api/smartrx/knowledge/sync", methods=["POST"])
@require_permissions("pharmacy.inventory.write")
def v3_knowledge_sync():
    body = request.get_json(silent=True) or {}
    source_id = str(body.get("source_id") or "SRC_SMARTRX_DATASET").strip()
    concepts = [str(c) for c in (body.get("concepts") or []) if str(c).strip()]
    with get_connection() as conn:
        cur = conn.cursor()
        res = ingestion_adapters.sync_source(cur, source_id, concepts=concepts)
        conn.commit()
    return jsonify(res)


@smartrx_bp.route("/api/smartrx/knowledge/rules/<int:rule_id>/review", methods=["POST"])
@require_permissions("pharmacy.inventory.write")
def v3_review_rule_lifecycle(rule_id):
    body = request.get_json(silent=True) or {}
    target_status = str(body.get("status") or "under_review").strip().lower()
    note = str(body.get("note") or "").strip()[:500]
    if target_status not in ("draft", "under_review", "approved", "rejected", "disabled", "superseded"):
        return jsonify({"error": "Invalid target status"}), 400
    actor_id, actor_name = _actor()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT status, submitted_by_id FROM smartrx.rule_submission WHERE id = %s", (rule_id,))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Rule submission not found"}), 404
        from_status, submitted_by = row
        if target_status == "approved" and str(submitted_by) == actor_id:
            return jsonify({"error": "Two-person governance: submitter cannot approve their own rule."}), 403
        cur.execute("UPDATE smartrx.rule_submission SET status = %s WHERE id = %s", (target_status, rule_id))
        cur.execute(
            """INSERT INTO smartrx.rule_submission_history
               (submission_id, from_status, to_status, reviewer_id, reviewer_name, note)
               VALUES (%s, %s, %s, %s, %s, %s)""",
            (rule_id, from_status, target_status, actor_id, actor_name, note or None),
        )
        conn.commit()
    return jsonify({"id": rule_id, "from_status": from_status, "status": target_status, "reviewed_by": actor_name})


@smartrx_bp.route("/api/smartrx/knowledge/rules/<int:rule_id>/publish", methods=["POST"])
@require_permissions("pharmacy.inventory.write")
def v3_publish_rule(rule_id):
    actor_id, actor_name = _actor()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT status, submitted_by_id FROM smartrx.rule_submission WHERE id = %s", (rule_id,))
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Rule submission not found"}), 404
        from_status, submitted_by = row
        if from_status not in ("approved", "active"):
            return jsonify({"error": "Only clinician-approved rules can be published active."}), 400
        if str(submitted_by) == actor_id:
            return jsonify({"error": "Two-person governance: submitter cannot publish their own rule."}), 403
        cur.execute(
            "UPDATE smartrx.rule_submission SET status = 'active', published_at = NOW(), published_by = %s WHERE id = %s",
            (actor_name, rule_id),
        )
        cur.execute(
            """INSERT INTO smartrx.rule_submission_history
               (submission_id, from_status, to_status, reviewer_id, reviewer_name, note)
               VALUES (%s, %s, 'active', %s, %s, 'Published active')""",
            (rule_id, from_status, actor_id, actor_name),
        )
        conn.commit()
    knowledge.reset_cache()
    return jsonify({"id": rule_id, "status": "active", "published_by": actor_name})


@smartrx_bp.route("/api/smartrx/reviews/<review_id>/diagnostics", methods=["GET"])
@require_permissions("patients.read")
def v3_review_diagnostics(review_id):
    hid = current_hospital_id()
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT id::text, status, rule_set_version, stages, created_at
               FROM smartrx.ai_review_session
               WHERE id::text = %s AND hospital_id = %s""",
            (review_id[:64], hid),
        )
        row = cur.fetchone()
        if not row:
            return jsonify({"error": "Review session not found"}), 404
        cur.execute(
            """SELECT correlation_id, medicine_concept, diagnosis_concept, retrieval_category,
                      attempted_strategies, retrieved_count, applicable_count, approved_count,
                      excluded_count, exclusion_reasons, latency_ms, error_status, created_at
               FROM smartrx.knowledge_retrieval_log
               WHERE hospital_id = %s OR hospital_id IS NULL
               ORDER BY created_at DESC LIMIT 20""",
            (str(hid),),
        )
        logs = [
            {
                "correlation_id": l[0],
                "medicine_concept": l[1],
                "diagnosis_concept": l[2],
                "retrieval_category": l[3],
                "attempted_strategies": l[4],
                "retrieved_count": l[5],
                "applicable_count": l[6],
                "approved_count": l[7],
                "excluded_count": l[8],
                "exclusion_reasons": l[9],
                "latency_ms": l[10],
                "error_status": l[11],
                "created_at": l[12].isoformat() if l[12] else None,
            }
            for l in cur.fetchall()
        ]
    return jsonify({
        "review_id": row[0],
        "status": row[1],
        "rule_set_version": row[2],
        "stages": row[3] or [],
        "recent_retrieval_logs": logs,
    })


@smartrx_bp.route("/api/smartrx/retrieval/metrics", methods=["GET"])
@require_permissions("patients.read")
def v3_retrieval_metrics():
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT COUNT(*),
                      COUNT(*) FILTER (WHERE error_status = 'ok'),
                      COUNT(*) FILTER (WHERE error_status <> 'ok'),
                      COALESCE(AVG(latency_ms), 0)::int,
                      COALESCE(SUM(retrieved_count), 0)::int,
                      COALESCE(SUM(approved_count), 0)::int
               FROM smartrx.knowledge_retrieval_log"""
        )
        total, ok_cnt, err_cnt, avg_ms, total_ret, total_app = cur.fetchone()
    return jsonify({
        "total_retrievals": int(total or 0),
        "successful_retrievals": int(ok_cnt or 0),
        "failed_or_partial_retrievals": int(err_cnt or 0),
        "avg_latency_ms": int(avg_ms or 0),
        "total_evidence_retrieved": int(total_ret or 0),
        "total_approved_evidence": int(total_app or 0),
    })


@smartrx_bp.route("/api/smartrx/dosing/validate", methods=["POST"])
@require_permissions("patients.read")
def v3_validate_quantity():
    """Authoritative server-side prescription quantity calculation."""
    body = request.get_json(silent=True) or {}
    items = body.get("items") if isinstance(body.get("items"), list) else [body]
    results = []
    all_authoritative = True
    for it in items[:60]:
        res = dosing.validate_supply_authoritative(
            frequency=it.get("frequency"),
            dosage=it.get("dosage"),
            duration=it.get("duration"),
            strength=it.get("strength"),
            dosage_form=it.get("dosage_form"),
            pack_size=it.get("pack_size"),
            requested_quantity=it.get("requested_quantity"),
        )
        if not res["authoritative"]:
            all_authoritative = False
        results.append(res)
    return jsonify({"authoritative": all_authoritative, "items": results})


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/facts", methods=["GET"])
@require_permissions("patients.read")
def v3_patient_facts(patient_id):
    hid = str(current_hospital_id())   # these tables keep the hospital id as text
    encounter_id = request.args.get("encounter_id")
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        items = clinical_facts.get_encounter_facts(cur, hospital_id=hid, patient_id=patient_id, encounter_id=encounter_id)
    return jsonify({"items": items})


@smartrx_bp.route("/api/smartrx/patients/<patient_id>/facts", methods=["POST"])
@require_permissions("patients.clinical.write")
def v3_record_patient_fact(patient_id):
    from .routes import _patient_in_hospital, _verify_encounter_patient_ownership

    hid = str(current_hospital_id())   # the fact tables keep the hospital id as text
    body = request.get_json(silent=True) or {}
    actor_id, actor_name = _actor()
    try:
        with get_connection() as conn:
            cur = conn.cursor()
            if not _patient_in_hospital(cur, patient_id, hid):
                return jsonify({"error": "Patient not found"}), 404
            if not _verify_encounter_patient_ownership(cur, hid, patient_id, body.get("encounter_id")):
                return jsonify({"error": "Encounter does not belong to selected patient"}), 409
            if body.get("fact_uid"):
                cur.execute("SELECT 1 FROM smartrx.clinical_fact_version WHERE fact_uid = %s AND hospital_id = %s AND patient_id <> %s LIMIT 1",
                            (body["fact_uid"], hid, str(patient_id)))
                if cur.fetchone():
                    return jsonify({"error": "That fact belongs to a different patient"}), 409
            out = clinical_facts.reconcile_fact(
                cur,
                hospital_id=hid,
                patient_id=patient_id,
                encounter_id=body.get("encounter_id"),
                fact_uid=body.get("fact_uid"),
                fact_type=str(body.get("fact_type") or "clinical_answer"),
                fact_key=str(body.get("fact_key") or "note"),
                value_json=body.get("value"),
                source_origin=str(body.get("source_origin") or "clinician_typed"),
                verification_status=str(body.get("verification_status") or "CLINICIAN_REPORTED"),
                actor_id=actor_id,
                actor_name=actor_name,
                reason=body.get("reason"),
            )
            conn.commit()
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(out), 201


@smartrx_bp.route("/api/smartrx/encounters/<encounter_id>/reconcile-identity", methods=["POST"])
@require_permissions("patients.clinical.write")
def v3_reconcile_encounter_identity(encounter_id):
    hid = str(current_hospital_id())   # these tables keep the hospital id as text
    body = request.get_json(silent=True) or {}
    actor_id, actor_name = _actor()
    try:
        with get_connection() as conn:
            cur = conn.cursor()
            out = clinical_facts.reconcile_encounter_identity(
                cur,
                hospital_id=hid,
                encounter_id=encounter_id,
                original_patient_id=str(body.get("original_patient_id") or ""),
                corrected_patient_id=str(body.get("corrected_patient_id") or ""),
                reason=str(body.get("reason") or ""),
                affected_documents=body.get("affected_documents") or [],
                actor_id=actor_id,
                actor_name=actor_name,
            )
            conn.commit()
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    return jsonify(out), 201


@smartrx_bp.route("/api/smartrx/encounters/<encounter_id>/note-audit", methods=["GET"])
@require_permissions("patients.read")
def v3_note_audit(encounter_id):
    hid = str(current_hospital_id())   # these tables keep the hospital id as text
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT id, event_type, original_note, corrected_note, changed_fields,
                      clinical_fact_ids, actor_name, reason, created_at
               FROM smartrx.clinical_note_audit
               WHERE hospital_id = %s AND encounter_id = %s
               ORDER BY created_at DESC LIMIT 100""",
            (hid, str(encounter_id)),
        )
        items = [
            {
                "id": r[0],
                "event_type": r[1],
                "original_note": r[2],
                "corrected_note": r[3],
                "changed_fields": r[4],
                "clinical_fact_ids": r[5],
                "actor_name": r[6],
                "reason": r[7],
                "created_at": r[8].isoformat() if r[8] else None,
            }
            for r in cur.fetchall()
        ]
    return jsonify({"items": items})
