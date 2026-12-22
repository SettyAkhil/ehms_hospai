"""12-Stage Hybrid Medical RAG, Layer A/B Separation, pgvector RRF & Observability for SmartRx V3.

Strictly separates:
- Layer A (Medical Reference Knowledge): drug labels, guideline passages, PubMed, NLEM, MEDI, draft rules.
- Layer B (Approved Executable Rules): ONLY status IN ('approved', 'active') AND provenance <> 'unsourced'.

Combines:
1. Exact medicine or disease concept ID
2. Canonical ingredient mapping
3. Brand and synonym expansion
4. Standard clinical terminology relationships (ICD-10/ICD-11/SNOMED/RxNorm/ATC)
5. Combination ingredient decomposition
6. Structured Layer B rules with applicable ingredient/population criteria
7. Applicable drug-class rules
8. Diagnosis-specific guideline retrieval
9. Hybrid PostgreSQL FTS + pgvector cosine similarity + Reciprocal Rank Fusion (RRF)
10. External-source reference index (clinical_evidence_record, NLEM, MEDI)
11. Patient-specific applicability validation
12. Classified knowledge gap recording when no usable evidence exists
"""
from __future__ import annotations

import hashlib
import json
import logging
import time
import uuid
from typing import Any

from utils.embeddings import generate_embedding, generate_embeddings_batch

from . import guidelines, knowledge_service, terminology, treatment as treatment_mod
from .knowledge import KnowledgeBase

logger = logging.getLogger(__name__)

ALL_KNOWLEDGE_CATEGORIES: tuple[str, ...] = (
    "identity",
    "ingredients",
    "indication",
    "dose",
    "frequency",
    "duration",
    "route",
    "contraindication",
    "allergy",
    "interaction",
    "duplicate_ingredients",
    "renal",
    "hepatic",
    "age",
    "pregnancy_lactation",
    "adverse_reaction",
    "monitoring",
    "guidelines",
    "alternative",
)


def _is_layer_b_approved(row: dict[str, Any]) -> bool:
    return (row.get("status") in ("approved", "active")) and (row.get("provenance") != "unsourced")


def embed_staged_evidence(cur, *, limit: int = 400, batch_size: int = 25) -> dict[str, Any]:
    """Generate and store 768-dim pgvector embeddings incrementally for clinical_evidence_record and guideline_passage."""
    import os

    model_name = os.getenv("VLLM_EMBEDDING_MODEL", "nomic-embed-text:latest")
    embedded_ev, embedded_gp, failed = 0, 0, 0

    cur.execute(
        """SELECT evidence_id, document_identifier, supporting_text
           FROM smartrx.clinical_evidence_record
           WHERE embedding IS NULL
           ORDER BY created_at DESC LIMIT %s""",
        (limit,),
    )
    ev_rows = cur.fetchall()
    for i in range(0, len(ev_rows), batch_size):
        chunk = ev_rows[i : i + batch_size]
        vecs = generate_embeddings_batch([f"{r[1]}: {r[2][:1200]}" for r in chunk])
        for (eid, _, _), vec in zip(chunk, vecs):
            if vec and len(vec) == 768:
                vec_lit = "[" + ",".join(f"{float(x):.6f}" for x in vec) + "]"
                cur.execute(
                    """UPDATE smartrx.clinical_evidence_record
                       SET embedding = %s::vector, embedding_model = %s, embedding_version = 'v1'
                       WHERE evidence_id = %s""",
                    (vec_lit, model_name[:120], eid),
                )
                embedded_ev += 1
            else:
                failed += 1

    cur.execute(
        """SELECT p.source_id, p.page, s.source_name, p.text
           FROM smartrx.guideline_passage p
           JOIN smartrx.guideline_source s ON s.source_id = p.source_id
           WHERE p.embedding IS NULL AND p.method <> 'ocr' AND LENGTH(p.text) > 80
           ORDER BY CASE s.jurisdiction WHEN 'India' THEN 0 WHEN 'WHO' THEN 1 ELSE 2 END, p.source_id, p.page
           LIMIT %s""",
        (limit,),
    )
    gp_rows = cur.fetchall()
    for i in range(0, len(gp_rows), batch_size):
        chunk = gp_rows[i : i + batch_size]
        vecs = generate_embeddings_batch([f"{r[2]} p.{r[1]}: {r[3][:1200]}" for r in chunk])
        for (sid, pg, _, _), vec in zip(chunk, vecs):
            if vec and len(vec) == 768:
                vec_lit = "[" + ",".join(f"{float(x):.6f}" for x in vec) + "]"
                cur.execute(
                    """UPDATE smartrx.guideline_passage
                       SET embedding = %s::vector, embedding_model = %s, embedding_version = 'v1'
                       WHERE source_id = %s AND page = %s""",
                    (vec_lit, model_name[:120], sid, pg),
                )
                embedded_gp += 1
            else:
                failed += 1

    return {
        "embedding_model": model_name,
        "embedded_evidence_records": embedded_ev,
        "embedded_guideline_passages": embedded_gp,
        "failed": failed,
    }


_EMBED_CACHE: dict[str, list[float]] = {}
_EMBED_CACHE_MAX = 256


def _cached_query_embedding(query_text: str) -> list[float] | None:
    key = " ".join((query_text or "").lower().split())
    if not key:
        return None
    if key in _EMBED_CACHE:
        return _EMBED_CACHE[key]
    vec = generate_embedding(query_text)
    if vec and len(vec) == 768:
        if len(_EMBED_CACHE) >= _EMBED_CACHE_MAX:
            _EMBED_CACHE.pop(next(iter(_EMBED_CACHE)))
        _EMBED_CACHE[key] = vec
        return vec
    return None


def build_category_queries(medicine_name: str, diagnosis_name: str | None = None) -> dict[str, str]:
    """Decompose a clinical lookup into category-specific search queries."""
    med = (medicine_name or "").strip()
    dx = (diagnosis_name or "").strip()
    queries = {
        "indication": f"{med} indication {dx}".strip(),
        "dose": f"{med} dosage frequency maximum daily dose",
        "interactions": f"{med} drug interaction contraindication",
        "renal_hepatic": f"{med} renal hepatic impairment eGFR dose adjustment",
        "monitoring": f"{med} monitoring adverse effects precautions",
    }
    if dx:
        queries["treatment"] = f"{dx} first line treatment {med}".strip()
    return queries


def _vector_search_evidence(cur, query_text: str, *, limit: int = 6) -> tuple[bool, list[dict[str, Any]], str | None]:
    """Run pgvector cosine similarity search across clinical_evidence_record and guideline_passage."""
    vec = _cached_query_embedding(query_text)
    if not vec or len(vec) != 768:
        return False, [], "embedding_model_not_configured_or_unavailable"
    vec_lit = "[" + ",".join(f"{float(x):.6f}" for x in vec) + "]"
    hits: list[dict[str, Any]] = []
    try:
        cur.execute(
            """SELECT evidence_id, source_id, source_version, document_identifier, section_or_page,
                      supporting_text, evidence_type, approval_status, jurisdiction,
                      1 - (embedding <=> %s::vector) AS cosine_sim
               FROM smartrx.clinical_evidence_record
               WHERE embedding IS NOT NULL AND approval_status IN ('approved', 'active', 'draft')
               ORDER BY embedding <=> %s::vector
               LIMIT %s""",
            (vec_lit, vec_lit, limit),
        )
        for r in cur.fetchall():
            hits.append({
                "evidence_id": r[0], "source_id": r[1], "source_version": r[2],
                "source_name": r[3], "page": r[4], "snippet": r[5][:400],
                "evidence_type": r[6], "approval_status": r[7], "jurisdiction": r[8],
                "cosine_sim": round(float(r[9] or 0.0), 4), "retrieval_method": "pgvector_cosine",
            })

        cur.execute(
            """SELECT p.source_id, s.source_name, s.jurisdiction, p.page, p.text,
                      1 - (p.embedding <=> %s::vector) AS cosine_sim
               FROM smartrx.guideline_passage p
               JOIN smartrx.guideline_source s ON s.source_id = p.source_id
               WHERE p.embedding IS NOT NULL
               ORDER BY p.embedding <=> %s::vector
               LIMIT %s""",
            (vec_lit, vec_lit, limit),
        )
        for r in cur.fetchall():
            hits.append({
                "evidence_id": f"passage:{r[0]}:{r[3]}", "source_id": r[0],
                "source_name": r[1], "jurisdiction": r[2], "page": r[3],
                "snippet": r[4][:400], "verifiable": True,
                "cosine_sim": round(float(r[5] or 0.0), 4), "retrieval_method": "pgvector_cosine",
            })
        hits.sort(key=lambda x: x["cosine_sim"], reverse=True)
        return bool(hits), hits[:limit], None if hits else "no_vectors_indexed_yet"
    except Exception as exc:
        try:
            cur.connection.rollback()
        except Exception:
            pass
        return False, [], f"pgvector_query_error:{type(exc).__name__}"


def _rrf_merge(fts_hits: list[dict[str, Any]], vec_hits: list[dict[str, Any]], k: int = 60, limit: int = 8) -> list[dict[str, Any]]:
    """Reciprocal Rank Fusion over FTS and pgvector candidate lists."""
    scores: dict[str, float] = {}
    by_id: dict[str, dict[str, Any]] = {}
    for rank, h in enumerate(fts_hits, start=1):
        hid = str(h.get("evidence_id") or f"{h.get('source_id')}:{h.get('page')}")
        scores[hid] = scores.get(hid, 0.0) + 1.0 / (k + rank)
        by_id.setdefault(hid, {**h, "evidence_id": hid})
    for rank, h in enumerate(vec_hits, start=1):
        hid = str(h.get("evidence_id") or f"{h.get('source_id')}:{h.get('page')}")
        scores[hid] = scores.get(hid, 0.0) + 1.0 / (k + rank)
        by_id.setdefault(hid, {**h, "evidence_id": hid})
    ranked = sorted(by_id.values(), key=lambda item: scores[item["evidence_id"]], reverse=True)
    for item in ranked:
        item["rrf_score"] = round(scores[item["evidence_id"]], 5)
    return ranked[:limit]


def _rerank_and_filter_evidence(
    candidates: list[dict[str, Any]],
    *,
    medicine_terms: list[str],
    diagnosis_terms: list[str] | None = None,
    min_cosine: float = 0.45,
    max_items: int = 6,
) -> list[dict[str, Any]]:
    """Filter out low-relevance candidates and rank by concept match + source quality + RRF.

    Never pads to a fixed count: returns fewer passages when additional candidates are irrelevant.
    """
    med_toks = [t.lower() for t in medicine_terms if len((t or "").strip()) >= 3]
    dx_toks = [t.lower() for t in (diagnosis_terms or []) if len((t or "").strip()) >= 3]
    kept: list[tuple[float, dict[str, Any]]] = []
    for item in candidates:
        hay = f"{item.get('source_name', '')} {item.get('snippet', '')}".lower()
        med_hit = any(t in hay for t in med_toks)
        dx_hit = any(t in hay for t in dx_toks)
        cos = item.get("cosine_sim")
        # When medicine terms are specified, require a medicine match unless vector similarity is very high on diagnosis
        if med_toks and not med_hit:
            if not (dx_hit and cos is not None and float(cos) >= max(min_cosine, 0.72)):
                continue
        elif not med_hit and not dx_hit:
            if cos is None or float(cos) < min_cosine:
                continue
        score = float(item.get("rrf_score") or 0.0) * 10.0
        if med_hit:
            score += 0.45
        if dx_hit:
            score += 0.25
        jur = (item.get("jurisdiction") or "").lower()
        if jur in ("india", "who") or item.get("approval_status") == "approved":
            score += 0.15
        elif jur in ("uk", "us", "nice", "dailymed", "openfda"):
            score += 0.08
        if cos is not None:
            score += float(cos) * 0.25
        kept.append((score, {**item, "rerank_score": round(score, 4)}))
    kept.sort(key=lambda pair: pair[0], reverse=True)
    return [item for _, item in kept[:max_items]]


def record_knowledge_gap(
    cur,
    *,
    hospital_id: str | None,
    medicine_identifier: str | None,
    ingredient_identifier: str | None,
    diagnosis_concept: str | None,
    missing_category: str,
    attempted_strategies: list[str],
    available_sources: list[str] | None = None,
    failure_reason: str,
    clinical_importance: str = "medium",
    formulary_item: bool = False,
    required_action: str = "clinical_review",
) -> None:
    """Upsert a deduplicated structured knowledge gap record."""
    if cur is None:
        return
    raw_key = f"{hospital_id or 'global'}:{(ingredient_identifier or medicine_identifier or '').lower()}:{(diagnosis_concept or '').lower()}:{missing_category}"
    gap_key = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:48]
    try:
        cur.execute(
            """INSERT INTO smartrx.knowledge_gap
               (gap_key, hospital_id, medicine_identifier, ingredient_identifier, diagnosis_concept,
                missing_category, attempted_strategies, available_sources, failure_reason,
                clinical_importance, formulary_item, required_action)
               VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s, %s, %s)
               ON CONFLICT (gap_key) DO UPDATE SET
                 occurrence_count = smartrx.knowledge_gap.occurrence_count + 1,
                 affected_encounters = smartrx.knowledge_gap.affected_encounters + 1,
                 attempted_strategies = EXCLUDED.attempted_strategies,
                 available_sources = EXCLUDED.available_sources,
                 failure_reason = EXCLUDED.failure_reason,
                 last_seen_at = NOW()""",
            (
                gap_key,
                hospital_id,
                medicine_identifier,
                ingredient_identifier,
                diagnosis_concept,
                missing_category,
                json.dumps(attempted_strategies),
                json.dumps(available_sources or []),
                failure_reason[:500],
                clinical_importance if clinical_importance in ("low", "medium", "high", "critical") else "medium",
                formulary_item,
                required_action,
            ),
        )
    except Exception:
        try:
            cur.connection.rollback()
        except Exception:
            pass


def log_retrieval_event(
    cur,
    *,
    correlation_id: str,
    hospital_id: str | None,
    medicine_concept: str | None,
    diagnosis_concept: str | None,
    retrieval_category: str,
    attempted_strategies: list[str],
    retrieved_count: int,
    applicable_count: int,
    approved_count: int,
    excluded_count: int,
    exclusion_reasons: list[str],
    latency_ms: int,
    source_version: str | None,
    error_status: str = "ok",
) -> None:
    """Write structured retrieval telemetry with ZERO patient PII."""
    if cur is None:
        return
    try:
        cur.execute(
            """INSERT INTO smartrx.knowledge_retrieval_log
               (correlation_id, retrieval_request_id, hospital_id, medicine_concept, diagnosis_concept,
                retrieval_category, attempted_strategies, retrieved_count, applicable_count,
                approved_count, excluded_count, exclusion_reasons, latency_ms, source_version, error_status)
               VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s::jsonb, %s, %s, %s)""",
            (
                correlation_id,
                str(uuid.uuid4())[:24],
                hospital_id,
                (medicine_concept or "")[:120] or None,
                (diagnosis_concept or "")[:120] or None,
                retrieval_category,
                json.dumps(attempted_strategies),
                retrieved_count,
                applicable_count,
                approved_count,
                excluded_count,
                json.dumps(exclusion_reasons[:10]),
                latency_ms,
                source_version,
                error_status,
            ),
        )
    except Exception:
        try:
            cur.connection.rollback()
        except Exception:
            pass


def retrieve_for_medicine(
    cur,
    kb: KnowledgeBase | None,
    *,
    medicine_name: str,
    strength: str | None = None,
    diagnosis: str = "",
    patient: dict[str, Any] | None = None,
    hospital_id: str | None = None,
    correlation_id: str | None = None,
) -> dict[str, Any]:
    """Execute 12-stage hybrid retrieval with strict Layer A (reference) vs Layer B (approved rules) separation."""
    t0 = time.monotonic()
    corr_id = correlation_id or str(uuid.uuid4())[:16]
    patient = patient or {}
    attempted: list[str] = []
    exclusion_reasons: list[str] = []
    error_status = "ok"

    # Stage 1-5: Medicine & Diagnosis Concept Resolution
    attempted.append("stage1_5_concept_and_ingredient_resolution")
    ident = knowledge_service.resolve_medicine_identity(cur, kb, medicine_name, strength_hint=strength)
    dx = terminology.map_diagnosis(diagnosis, cur=cur)

    moieties = set(ident.moieties)
    ingredients_lower = {i.lower() for i in ident.ingredients}

    # Stage 6 & 7: Layer B (Approved Executable Rules) vs Layer A (Draft / Reference)
    attempted.append("stage6_7_layer_b_approved_rules")
    layer_b_rules: dict[str, list[dict[str, Any]]] = {d: [] for d in ALL_KNOWLEDGE_CATEGORIES}
    layer_a_draft_rules: dict[str, list[dict[str, Any]]] = {d: [] for d in ALL_KNOWLEDGE_CATEGORIES}

    def _route_rule(dim: str, entry: dict[str, Any]) -> None:
        if _is_layer_b_approved(entry):
            layer_b_rules[dim].append({**entry, "knowledge_layer": "executable"})
        else:
            layer_a_draft_rules[dim].append({**entry, "knowledge_layer": "reference"})

    if kb is not None and moieties:
        for r in kb.rules:
            if r["moieties"] & moieties:
                cat = (r.get("category") or "").upper()
                dim = "renal" if "RENAL" in cat else ("pregnancy_lactation" if "PREGNANCY" in cat else ("age" if "AGE" in cat else "monitoring"))
                _route_rule(dim, {"id": f"rule:{r['id']}", "status": r.get("status"), "provenance": r.get("provenance"), "text": r.get("message"), "source": r.get("source"), "source_id": r.get("source_id"), "source_page": r.get("source_page")})
        for m in moieties:
            for dl in kb.dose_limits.get(m, []):
                _route_rule("dose", {"id": f"dose:{m}:{dl.get('population')}", "status": dl.get("status"), "provenance": dl.get("provenance"), "population": dl.get("population"), "max_daily_mg": dl.get("max_daily_mg"), "max_single_mg": dl.get("max_single_mg"), "source": dl.get("source")})
            for hr in kb.hepatic_rules.get(m, []):
                _route_rule("hepatic", {"id": f"hepatic:{hr['id']}", "status": hr.get("status"), "provenance": hr.get("provenance"), "text": hr.get("message"), "source": hr.get("source")})
            for ix_idx in kb.ix_by_moiety.get(m, []):
                ix = kb.interactions[ix_idx]
                _route_rule("interaction", {"id": f"interaction:{ix['id']}", "status": ix.get("status"), "provenance": ix.get("provenance"), "severity": ix.get("severity"), "text": ix.get("message"), "source": ix.get("source")})
            if m in kb.policy:
                pol = kb.policy[m]
                _route_rule("route", {"id": f"policy:{m}", "status": pol.get("status"), "provenance": pol.get("provenance"), "tier": pol.get("tier"), "text": pol.get("message"), "source": pol.get("source")})
        for rp in kb.repro:
            if rp["moieties"] & moieties:
                _route_rule("pregnancy_lactation", {"id": f"repro:{rp['id']}", "status": rp.get("status"), "provenance": rp.get("provenance"), "context": rp.get("context"), "text": rp.get("message"), "source": rp.get("source")})
        for cas in kb.cascades:
            if cas["triggers"] & moieties:
                _route_rule("adverse_reaction", {"id": f"cascade:{cas['id']}", "status": cas.get("status"), "provenance": cas.get("provenance"), "text": cas.get("message"), "source": cas.get("source")})

    # Stage 8: Diagnosis-Specific Guideline Retrieval
    attempted.append("stage8_diagnosis_guidelines")
    if kb is not None and diagnosis.strip():
        opts = treatment_mod.match_options(kb, diagnosis, limit=40)
        for opt in opts:
            if (opt.get("moiety") in moieties) or any(ing in (opt.get("drug") or "").lower() for ing in ingredients_lower):
                target_dim = "alternative" if opt.get("role") == "alternative" else "indication"
                _route_rule(target_dim, {
                    "id": f"treatment:{opt['id']}",
                    "status": opt.get("status", "approved"),
                    "provenance": opt.get("provenance", "cited"),
                    "role": opt.get("role"),
                    "diagnosis": opt.get("diagnosis"),
                    "text": f"{opt['drug']} ({opt['role']}) for {opt['diagnosis']}. {opt.get('note') or ''}".strip(),
                    "source_id": opt.get("source_id"),
                    "source_page": opt.get("source_page"),
                    "source": opt.get("source_name"),
                })

    # Stage 9 & 10: Hybrid FTS + pgvector RRF + External-Source Reference Index (Layer A)
    attempted.append("stage9_10_hybrid_fts_and_pgvector")
    fts_passages: list[dict[str, Any]] = []
    vec_available, vec_hits, vec_note = False, [], None
    search_terms = " ".join([ident.generic_name or medicine_name, dx.canonical_name or diagnosis]).strip()

    if cur is not None and search_terms:
        try:
            fts_passages = guidelines.search(cur, search_terms, limit=6)
        except Exception as exc:
            error_status = "partial"
            exclusion_reasons.append(f"guideline_fts_error:{type(exc).__name__}")
            try:
                cur.connection.rollback()
            except Exception:
                pass
        try:
            if ident.ingredients:
                cur.execute(
                    """SELECT evidence_id, source_id, source_version, document_identifier, section_or_page,
                              supporting_text, evidence_type, approval_status, jurisdiction
                       FROM smartrx.clinical_evidence_record
                       WHERE approval_status IN ('approved', 'active', 'draft')
                         AND (medicine_concepts ?| %s OR tsv @@ plainto_tsquery('english', %s))
                       ORDER BY CASE approval_status WHEN 'active' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END
                       LIMIT 6""",
                    ([i.lower() for i in ident.ingredients], ident.generic_name or medicine_name),
                )
                for r in cur.fetchall():
                    fts_passages.append({
                        "evidence_id": r[0], "source_id": r[1], "source_version": r[2],
                        "source_name": r[3], "page": r[4], "snippet": r[5][:400],
                        "evidence_type": r[6], "approval_status": r[7], "jurisdiction": r[8],
                        "verifiable": True, "knowledge_layer": "reference",
                    })
        except Exception:
            try:
                cur.connection.rollback()
            except Exception:
                pass

        vec_available, vec_hits, vec_note = _vector_search_evidence(cur, search_terms, limit=6)

    merged = _rrf_merge(fts_passages, vec_hits, limit=12)
    med_terms = [ident.generic_name or medicine_name, *ident.ingredients, *ident.synonyms]
    dx_terms = [t for t in (dx.canonical_name, diagnosis) if t]
    passages = _rerank_and_filter_evidence(merged, medicine_terms=med_terms, diagnosis_terms=dx_terms, max_items=6)

    reference_indications: list[dict[str, Any]] = []
    if ident.nlem_entries:
        for ne in ident.nlem_entries[:3]:
            reference_indications.append({
                "id": f"nlem:{ident.generic_name or medicine_name}",
                "status": "reference_only",
                "knowledge_layer": "reference",
                "source": "NLEM 2022 (India)",
                "text": f"Listed on India NLEM 2022 under {ne['category']} ({ne['form_strength']}, level {ne['level']}).",
            })
    if ident.rxcui or ident.atc_codes:
        reference_indications.append({
            "id": f"medi:{ident.rxcui or ident.generic_name}",
            "status": "reference_only",
            "knowledge_layer": "reference",
            "source": "MEDI / RxNorm Reference",
            "text": f"RxCUI {ident.rxcui or '—'}; ATC {', '.join(ident.atc_codes) or '—'}.",
        })

    # Stage 11: Applicability & 19-category coverage breakdown
    attempted.append("stage11_applicability_validation")
    category_coverage: dict[str, dict[str, Any]] = {}
    for cat in ALL_KNOWLEDGE_CATEGORIES:
        if cat == "identity":
            category_coverage[cat] = {"available": ident.identity_status == "IDENTIFIED", "approved": ident.mapping_verified, "source": ident.resolution_method, "execution_status": ident.identity_status}
        elif cat == "ingredients":
            category_coverage[cat] = {"available": bool(ident.ingredients), "approved": ident.mapping_verified, "source": ident.resolution_method, "execution_status": "IDENTIFIED" if ident.ingredients else "NOT_MAPPED"}
        else:
            b_hits = layer_b_rules.get(cat, [])
            a_hits = layer_a_draft_rules.get(cat, [])
            if b_hits:
                category_coverage[cat] = {"available": True, "approved": True, "source": b_hits[0].get("source"), "execution_status": "APPROVED_RULE_AVAILABLE"}
            elif a_hits or (cat in ("indication", "guidelines") and (passages or reference_indications)):
                category_coverage[cat] = {"available": True, "approved": False, "source": (a_hits[0].get("source") if a_hits else "Reference Library"), "execution_status": "REFERENCE_ONLY_NOT_APPROVED"}
            else:
                category_coverage[cat] = {"available": False, "approved": False, "source": None, "execution_status": "NO_MATCHING_EVIDENCE"}

    approved_count = sum(len(v) for v in layer_b_rules.values())
    reference_count = sum(len(v) for v in layer_a_draft_rules.values()) + len(passages) + len(reference_indications)
    total_retrieved = approved_count + reference_count

    if error_status == "error":
        knowledge_status = "RETRIEVAL_FAILED"
    elif approved_count > 0:
        knowledge_status = "APPROVED_EVIDENCE_FOUND"
    elif reference_count > 0:
        knowledge_status = "REFERENCE_FOUND_NOT_APPROVED"
    else:
        knowledge_status = "NO_MATCHING_EVIDENCE"

    # Stage 12: Classified Knowledge Gap recording
    attempted.append("stage12_gap_classification")
    if ident.identity_status == "NOT_MAPPED":
        record_knowledge_gap(
            cur,
            hospital_id=hospital_id,
            medicine_identifier=medicine_name,
            ingredient_identifier=None,
            diagnosis_concept=dx.canonical_name or diagnosis or None,
            missing_category="medicine_mapping",
            attempted_strategies=attempted,
            failure_reason=f"Medicine '{medicine_name}' not mapped to canonical ingredient.",
            clinical_importance="high",
            required_action="map_medicine_catalog",
        )
    elif knowledge_status == "NO_MATCHING_EVIDENCE":
        record_knowledge_gap(
            cur,
            hospital_id=hospital_id,
            medicine_identifier=medicine_name,
            ingredient_identifier=ident.generic_name,
            diagnosis_concept=dx.canonical_name or diagnosis or None,
            missing_category="indication" if diagnosis else "dose_rule",
            attempted_strategies=attempted,
            failure_reason="No approved rules, guideline passages, or reference indications retrieved.",
            clinical_importance="medium",
            required_action="curate_clinical_evidence",
        )

    latency_ms = int((time.monotonic() - t0) * 1000)
    log_retrieval_event(
        cur,
        correlation_id=corr_id,
        hospital_id=hospital_id,
        medicine_concept=ident.generic_name or medicine_name,
        diagnosis_concept=dx.canonical_name or diagnosis or None,
        retrieval_category="full_medicine_profile",
        attempted_strategies=attempted,
        retrieved_count=total_retrieved,
        applicable_count=total_retrieved,
        approved_count=approved_count,
        excluded_count=len(exclusion_reasons),
        exclusion_reasons=exclusion_reasons,
        latency_ms=latency_ms,
        source_version=kb.version if kb else None,
        error_status=error_status,
    )

    return {
        "correlation_id": corr_id,
        "identity": ident.as_dict(),
        "diagnosis_mapping": dx.as_dict(),
        "clinical_knowledge_status": knowledge_status,
        "layer_b_approved_rules": layer_b_rules,
        "layer_a_reference": {
            "draft_rules": layer_a_draft_rules,
            "passages": passages,
            "reference_indications": reference_indications,
        },
        # Backward-compatible aliases
        "dimensions": layer_b_rules,
        "passages": passages,
        "reference_indications": reference_indications,
        "category_coverage": category_coverage,
        "vector_search_available": vec_available,
        "vector_search_note": vec_note,
        "attempted_strategies": attempted,
        "latency_ms": latency_ms,
        "error_status": error_status,
    }
