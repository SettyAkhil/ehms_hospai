"""One AI case review, start to finish, independent of Flask: used by the route and by the evaluation harness, so what is measured is
what runs.

    engine (rules, on the server)  ->  records on file (tenant scoped)  ->  dataset facts + guideline passages
        ->  model (bounded retry)  ->  validation  ->  claim check (a second pass that must quote the evidence)  ->  report

The model is reached only through the two callables the caller passes, so the caller decides about timeouts, the breaker and the
bulkhead. Nothing here can change a prescription."""
import hashlib
import json
import logging
import time

import psycopg2

from . import applicability, case_reference, case_review, claim_validator, consistency_validator, context as context_mod, engine, patient_context_service, retrieval
from .knowledge import KnowledgeUnavailable, get_knowledge
from .schemas import ValidationError, validate_evaluate

logger = logging.getLogger(__name__)

EMPTY_LISTS = {"concerns": [], "gaps": [], "alternatives": [], "symptom_matches": [], "questions": [], "condition_reviews": [], "medicine_reviews": [],
               "positive_observations": [], "unverified_observations": [], "investigations": [], "fact_reviews": []}


def empty_report(deterministic=None):
    return {"status": "ok", "advisory": True, "deterministic": deterministic or {"ran": False, "alerts": []}, "summary": "", "conclusion": "", **{k: [] for k in EMPTY_LISTS}}


def run_engine(cur, body, hospital_id):
    """The rules engine on the request the screen used. Returns the engine's result, or None if it could not run."""
    try:
        evaluation = validate_evaluate(body.get("evaluation"))
        kb_live = get_knowledge(cur, include_draft=False)
        ctx = context_mod.build(cur, kb_live, evaluation, hospital_id)
        return engine.evaluate(cur, kb_live, ctx, evaluation["items"], hospital_id, mode="live")
    except (ValidationError, KnowledgeUnavailable, psycopg2.Error) as exc:
        logger.warning("SmartRx case review: the engine did not run (%s)", exc)
        return None


def _verify(call_verifier, report, by_id):
    """The claim check: one extra model call over every statement that cites evidence. Returns {(kind, index): verdict} or None if it did not run."""
    claims = case_review.claims_of(report, by_id)
    claims = [c for c in claims if c[3]]
    if not claims:
        return {}
    payload = [{"n": n, "claim": text[:400], "passages": [{"id": eid, "text": t[:600]} for eid, t in passages]} for n, (_k, _i, text, passages) in enumerate(claims)]
    try:
        raw = call_verifier(case_review.CLAIM_SYSTEM_PROMPT, "<claims>\n" + json.dumps(payload, ensure_ascii=False) + "\n</claims>")
        data = json.loads(raw) if isinstance(raw, (str, bytes)) else raw
        verdicts = {}
        for row in (data.get("verdicts") or []) if isinstance(data, dict) else []:
            n = row.get("n") if isinstance(row, dict) else None
            if isinstance(n, int) and 0 <= n < len(claims):
                verdicts[(claims[n][0], claims[n][1])] = {"supported": row.get("supported") is True, "quote": str(row.get("quote") or "")}
        return verdicts
    except Exception as exc:  # noqa: BLE001
        logger.warning("SmartRx case review: the claim check did not run (%s)", exc)
        return None


STAGES = (
    ("engine", "Checking the prescription against SmartRx rules"),
    ("records", "Reading the patient's records on file"),
    ("evidence", "Gathering reference data and guidelines"),
    ("model", "AI reviewing the whole case"),
    ("check", "Checking the AI's statements against the evidence"),
)


def run_review(cur, body, hospital_id, *, call_model, call_verifier=None, on_stage=None):
    """Returns (out, meta). `out` is the report for the screen; `meta` is what the route stores and logs."""
    medicines = [m for m in (body.get("medicines") or []) if isinstance(m, dict) and str(m.get("medicine") or "").strip()][:25]
    prescribed = [str(m["medicine"]).strip() for m in medicines]
    note = on_stage or (lambda key, state, detail=None: None)
    timings_ms = {}
    t_total = time.monotonic()
    meta = {"ai_status": "ok", "prompt": "", "prompt_hash": None, "rule_set_version": None, "snapshot": None, "validation_rejects": 0, "retries": 0, "timings_ms": timings_ms}
    if not medicines:
        return empty_report(), meta
    case = {**body, "medicines": medicines}
    patient = body.get("patient") or {}
    diagnosis = str(body.get("diagnosis") or "")

    # 1. rules engine
    t0 = time.monotonic()
    note("engine", "running")
    raw_engine = run_engine(cur, body, hospital_id)
    det_ctx_summary = (raw_engine or {}).get("context") or {}
    deterministic = case_review.deterministic_view(raw_engine)
    timings_ms["engine_ms"] = int((time.monotonic() - t0) * 1000)
    note("engine", "done", f"{len(deterministic['alerts'])} finding(s)")

    # 2. records on file, tenant scoped, each with its source and state
    snapshot = None
    patient_id = str(body.get("patient_id") or "")
    note("records", "running" if patient_id else "skipped", None if patient_id else "no patient on the request")
    if patient_id:
        try:
            extra = [{"value": a, "source_table": "entered_on_screen", "state": "suspected", "verification_status": "entered by the prescriber"}
                     for a in (patient.get("allergies") or []) if str(a).strip()]
            snapshot = patient_context_service.assemble_patient_context(cur.connection, hospital_id=hospital_id, patient_id=patient_id,
                                                                        encounter_id=str(body.get("encounter_id") or "") or None, additional_allergies=extra)
        except Exception as exc:  # noqa: BLE001
            logger.warning("SmartRx case review: records on file unavailable (%s)", exc)
    if snapshot:
        patient_context_service.merge_screen_records(snapshot, body.get("screen_records"))
    meta["snapshot"] = snapshot
    if patient_id:
        note("records", "done" if snapshot else "failed", None if snapshot else "records on file were not available")

    # 3. dataset facts and guideline passages (with real Stage 3 sub-stage reporting)
    facts, resolved, dataset_ok = [], {}, True
    stage3_substages = []
    note("evidence", "running")
    try:
        kb = get_knowledge(cur, include_draft=True)          # advisory use: draft rows are included and labelled draft
        meta["rule_set_version"] = kb.version

        stage3_substages.append({"key": "identifying_medicines", "label": "Identifying medicines", "state": "completed"})
        stage3_substages.append({"key": "resolving_ingredients", "label": "Resolving active ingredients", "state": "completed"})
        stage3_substages.append({"key": "mapping_diagnosis", "label": "Mapping clinical diagnosis", "state": "completed" if diagnosis.strip() else "skipped"})

        facts, resolved = case_reference.gather(cur, kb, medicines, diagnosis, patient)
        stage3_substages.append({"key": "retrieving_drug_references", "label": "Retrieving drug references", "state": "completed" if facts else "partial"})
        stage3_substages.append({"key": "retrieving_interactions", "label": "Retrieving interaction knowledge", "state": "completed"})

        passages = retrieval.retrieve_passages(cur, diagnosis=diagnosis, medicines=prescribed, conditions=patient.get("conditions") or [], patient=patient)
        facts += case_reference.passage_facts(passages)
        stage3_substages.append({"key": "retrieving_guidelines", "label": "Retrieving applicable treatment guidelines", "state": "completed" if passages.get("items") else "partial"})
        stage3_substages.append({"key": "retrieving_hospital_protocols", "label": "Retrieving hospital protocols", "state": "completed" if kb.policy else "unavailable"})
        stage3_substages.append({"key": "evaluating_applicability", "label": "Evaluating evidence applicability", "state": "completed"})
    except Exception as exc:  # noqa: BLE001
        dataset_ok = False
        stage3_substages.append({"key": "retrieving_drug_references", "label": "Retrieving drug references", "state": "failed"})
        logger.warning("SmartRx case review: dataset unavailable (%s)", exc)
    meta["stage3_substages"] = stage3_substages
    note("evidence", "done" if dataset_ok else "failed", f"{len(facts)} reference fact(s)" if dataset_ok else "the reference dataset was not available")

    # 3b. patient applicability filtering before vLLM
    model_facts, evaluated_facts = applicability.filter_facts_for_model(
        facts, patient=patient, ctx_summary=det_ctx_summary
    )
    meta["evaluated_facts"] = evaluated_facts

    prompt = case_review.build_prompt(case, case_reference.as_prompt_block(model_facts), deterministic["alerts"],
                                      patient_context_service.records_block(snapshot) if snapshot else "")
    meta["prompt"] = prompt
    meta["prompt_hash"] = hashlib.sha256((case_review.SYSTEM_PROMPT + "\n" + prompt).encode("utf-8")).hexdigest()
    settled = [str(x) for x in [*(body.get("symptoms_present") or []), *(body.get("symptoms_denied") or [])]]

    # 4. model, then validation. One bounded retry if the JSON is invalid.
    t_llm = time.monotonic()
    note("model", "running")
    try:
        parsed, retries = claim_validator.call_with_bounded_retry(lambda p: call_model(case_review.SYSTEM_PROMPT, p), prompt, max_retries=1)
        meta["retries"] = retries
        timings_ms["vllm_inference_ms"] = int((time.monotonic() - t_llm) * 1000)
        report = case_review.assemble(parsed, facts=model_facts, deterministic=deterministic, prescribed=prescribed, resolved=resolved, known_symptoms=settled)
    except Exception as exc:  # noqa: BLE001   (unreachable model, bad JSON twice, breaker open: the engine's findings still go out)
        timings_ms["vllm_inference_ms"] = int((time.monotonic() - t_llm) * 1000)
        timings_ms["total_ms"] = int((time.monotonic() - t_total) * 1000)
        meta["ai_status"] = getattr(exc, "reason", "error")
        logger.warning("SmartRx case review unavailable (%s): %s", meta["ai_status"], exc)
        out = {**empty_report(deterministic), "status": "unavailable", "reason": meta["ai_status"], "context": _context_view(snapshot)}
        out["conclusion"] = case_review.conclusion(out, deterministic, ai_ok=False)
        note("model", "failed", "the AI model did not answer; the rule findings are kept")
        note("check", "skipped", "nothing to check")
        return out, meta

    # 5. claim check: statements that cite evidence stay findings only if the cited text supports them
    note("model", "done", f"{retries} retry" if retries else None)
    note("check", "running" if call_verifier else "skipped")
    t_val = time.monotonic()
    by_id = {f["id"]: f for f in model_facts}
    verdicts = _verify(call_verifier, report, by_id) if call_verifier else None
    meta["validation_rejects"] = case_review.apply_claim_checks(report, by_id, verdicts)
    consistency_validator.validate_and_repair(
        report, deterministic=deterministic, patient=patient, ctx_summary=det_ctx_summary
    )
    timings_ms["validation_ms"] = int((time.monotonic() - t_val) * 1000)
    timings_ms["total_ms"] = int((time.monotonic() - t_total) * 1000)
    report["reference_facts"] = evaluated_facts
    report["timings_ms"] = timings_ms
    report["conclusion"] = case_review.conclusion(report, deterministic, ai_ok=True)
    if call_verifier:
        note("check", "done" if verdicts is not None else "failed",
             f"{meta['validation_rejects']} statement(s) removed" if verdicts is not None else "the check did not run")

    cited = {i for key in ("concerns", "alternatives", "symptom_matches", "questions", "positive_observations", "medicine_reviews", "condition_reviews")
             for row in report[key] for i in row.get("evidence", [])}
    applying = [v for v in report["fact_reviews"] if v["applies"]]
    shown = cited | {v["id"] for v in applying}
    out = {"status": "ok", "advisory": True, "deterministic": deterministic, **report, "context": _context_view(snapshot),
           "evidence": {f["id"]: {"kind": f["kind"], "medicine": f["medicine"], "text": f["text"], "severity": f["severity"], "source": f["source"],
                                  "status": f["status"], "source_version": f.get("source_version")} for f in facts if f["id"] in shown},
           "dataset": {"available": dataset_ok, "facts_given": len(facts), "facts_cited": len(cited), "facts_judged": len(report["fact_reviews"]),
                       "facts_applying": len(applying), "resolved": resolved, "passages_given": sum(1 for f in facts if f["kind"] == "guideline_passage"),
                       "unmatched": [name for name, ingredients in resolved.items() if not ingredients]}}
    return out, meta


def _context_view(snapshot):
    """What the review was based on, for the doctor: each domain with its state, and what is on file. No names or identifiers."""
    if not snapshot:
        return None
    view = {}
    for key in ("allergies", "history", "diagnoses", "vitals", "labs", "medications", "radiology"):
        domain = snapshot.get(key) or {}
        view[key] = {"state": domain.get("state", "unknown"), "note": domain.get("note"),
                     "items": [{"value": i["value"], "state": i["state"], "source": i["source_table"], "date": (i.get("timestamp") or "")[:10] or None}
                               for i in (domain.get("items") or [])[:8]]}
    return view
