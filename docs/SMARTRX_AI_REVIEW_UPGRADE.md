# SmartRx AI Review: clinical intelligence upgrade

Status of the 15-step brief. **Read section 9 first: what is done, what is partial and what is not started.** Automated tests passing does not make this production-ready (section 8).

## 1. Existing implementation (audit)

The brief names FastAPI; the backend is **Flask 3** (`backend/backend`), PostgreSQL via psycopg2, Redis and Celery present (`core/celery_app.py`, `celery_worker.py`), no pgvector (embeddings are stored in-process, `utils/embeddings.py`). Pydantic is installed and was not used anywhere before this work. Frontend: React/Vite/TypeScript, Playwright configured (`tests/e2e`).

| Piece | Where |
|---|---|
| Deterministic engine, approved rules only in production | `modules/smartrx/engine.py`, `checks.py`, `knowledge.py` (`get_knowledge`) |
| Medicine to ingredient resolution | `modules/smartrx/resolver.py` |
| Clearance gate and audit | `clearance.py`, `routes.py` (`/clearance`, `/interventions`) |
| Old per-medicine AI review (kept, unchanged, 2.5 s timeout) | `routes.py` `/api/smartrx/ai-review`, `hooks/useSmartRx.ts` |
| vLLM client (OpenAI-compatible, model discovered from `/v1/models`) | `ai/vllm_provider.py` (`_chat_completion`, `is_configured`) |
| Breaker, bulkhead, timeouts | `ai/guard.py` |
| Hard-coded lists found | `lib/clinicalNote.ts` (symptom lexicon), `lib/followUpQuestions.ts` (question bank, medicine classes). Both still active as the deterministic layer; the AI review proposes its own questions on top. |
| Duplicated service | the older `/ai-review` and the new `/case-review` both call the model. They answer different questions; the old one is untouched for compatibility. |

### Request flow (before this upgrade)
Screen -> `/api/smartrx/case-review` with medicines, symptoms, free text, and **the engine's alerts as the screen had them** -> prompt -> vLLM -> JSON -> the server attached any dataset entry about the same medicine as "related" -> screen.

### Weaknesses found
1. Engine findings came from the client, so the review's picture of them was only as good as what the screen sent.
2. "Related" dataset entries looked like support when the model had cited nothing.
3. Nothing stopped a model's praise or a "high risk" label from standing without evidence.
4. Transcript text went into the prompt unfenced.
5. Reviews were not stored, so nothing tied a review to the prescription it was made for, and there was no record of what the doctor did with it.

## 2. Architecture now

```
screen --(medicines, symptoms present/denied, sheet text, + the exact safety-check request)--> POST /api/smartrx/case-review
  1. rules engine, run on the server on that request          -> deterministic findings (always returned, first)
  2. dataset lookup (case_reference.gather)                    -> numbered facts, approved + draft, each with status and source
  3. vLLM (json_mode, guarded, 40 s)                           -> proposal
  4. case_review.assemble                                      -> validated report
  5. ai_review_session row (snapshot + report), older ones for the visit become 'stale'
```
Order of authority: engine, then dataset, then model. The model cannot change (1).

## 3. Files

Backend: `modules/smartrx/case_review.py` (prompt, sanitising, validation, conclusion), `case_review_schema.py` (Pydantic shapes), `case_reference.py` (dataset facts), `routes.py` (`/case-review`, `/case-review/<id>`, `/case-review/<id>/decision`), `migrations/016_ai_review_sessions.sql`, `ai/guard.py` (`case_review_timeout`), `requirements.txt` (pydantic pinned).
Frontend: `components/doctor/AiCaseReview.tsx`, `services/smartrx.ts`, `lib/aiQuestionAnswer.ts`, `DoctorPortal.tsx` (wiring).
Tests: `backend/tests/test_smartrx_case_review.py`, `frontend/tests/case-review.test.ts`, `follow-up-questions.test.ts`.

## 4. API

`POST /api/smartrx/case-review` (permission `patients.read`, 30/min). Body: `patient_id, encounter_id, diagnosis, patient{...}, symptoms_present[], symptoms_denied[], history, examination, prescription_text, medicines[], evaluation{...the /evaluate body...}`. Without `evaluation` the engine cannot run and the response says `deterministic.ran = false`.
Response: `status ok|unavailable`, `deterministic{ran, check_status, partial_reasons, alerts[]}`, `conclusion` (server-written), `summary` (model's wording, `summary_validated:false`), `condition_reviews`, `medicine_reviews` (assessment + basis), `positive_observations`, `concerns` (supported only), `unverified_observations`, `gaps`, `investigations`, `alternatives`, `symptom_matches`, `questions` (typed), `fact_reviews`, `evidence{id: fact}`, `dataset{...}`, `session_id`. `unavailable` still carries `deterministic` and a conclusion.
`GET /api/smartrx/case-review/<id>` (tenant scoped; `status` current|stale). `POST /api/smartrx/case-review/<id>/decision` `{decision: acknowledged|accepted_suggestion|modified_prescription|dismissed, note}`; append only.

## 5. Evidence rules (what "supported" means)

A concern, citation or praise counts only if the cited id **exists** in the facts given, the model **itself judged it to apply** to this patient (`fact_reviews`), and it is **about that medicine** (token overlap with the medicine or its resolved ingredients). Otherwise the item moves to "observations the dataset does not support" and is never shown as a finding. Related entries are no longer attached as support.
Praise (`positive_observations`) additionally needs an **approved** `guideline_option` entry that is not an "avoid" entry, no engine finding on that medicine, and a safety check that ran. A medicine with an engine critical finding is `high_risk` whatever the model says; `appropriate_within_scope` needs a complete engine check; no approved evidence gives `insufficient_evidence`, shown grey and labelled "not a pass". The conclusion paragraph is built from these validated findings, not from the model's text.

## 6. Security

Free text is stripped of control characters and tag-like text, wrapped in `<patient_data>`, and the system prompt says it is data. A transcript cannot close the block or pose as the system (tested). No name, UHID or contact detail is put in the prompt; `patient_id` is stored only in our own session row. The model is reached only through the authenticated backend and `ai_guard`. Sessions are tenant scoped. Retention: sessions keep a prompt snapshot with clinical details; set a purge policy (section 9).

## 7. Deploy

Run migrations (016 applies at bootstrap). `VLLM_BASE_URL`, `VLLM_MODEL`, `AI_PROVIDER=vllm` are existing settings; `AI_CASE_REVIEW_TIMEOUT_SECONDS` (default 40) is new. Staging: load the SmartRx knowledge, open a visit, add medicines, press "Review with AI", check the engine block appears even with vLLM stopped.

## 8. Clinical validation plan (not yet done)

Needs clinicians: a reference set of 50+ cases (appropriate and inappropriate prescribing, CKD, liver disease, pregnancy, children, elderly, multimorbidity, allergies, interactions, missing data, conflicting records) each with an agreed expected result; measure critical-alert recall (must be 100% since the engine owns it), unsupported-praise rate (must be 0), citation validity, false-positive rate, question relevance (clinician-rated) and latency. Re-run on each model or dataset change. Until then the review is for clinician evaluation only.

## 9. Status of the 15 steps (updated after the wiring pass)

| Step | Status |
|---|---|
| 1 Audit | Done (above) |
| 2 Unified patient context | **Partly done.** `patient_context_service.py` reads, tenant scoped and each item with its source table and state: `patients` and `medical_history` (allergies, existing and chronic diseases, past surgeries, family history), `diagnosis_records`, `patient_vitals`, `icu_lab_results`, `pharmacy_prescriptions` (last 30 days). Allergy conflicts across tables are flagged. A domain with no rows is `unknown`, never "normal". **Lab orders and radiology reports live in the browser's synced data, not in Postgres**, so the doctor's screen sends them with the request (`screen_records`: resulted lab values and radiology impressions only, size-limited, no identifiers). The server merges them into the snapshot labelled `lab_module_on_screen` / `radiology_module_on_screen` (a non-final radiology report is `suspected`); it cannot verify them against a server store. Without them, radiology reads "none on file (unknown)". |
| 3 Knowledge base expansion and ingestion/approval pipeline | Tables (migration 017) and the draft-ingest script exist. **Content is empty until clinicians extract and approve it.** No AI-authored rule can go live. |
| 4 Retrieval | **Full text over 13,352 guideline passages is wired** (`retrieval.py` fixed: the earlier version queried columns that do not exist and returned nothing). Bibliography pages are skipped; each passage carries its source version. **No pgvector** (not installed). Passage ranking is keyword based and noisy, which is why the claim check below exists. |
| 5 vLLM integration | Done, with one bounded retry on invalid JSON (`claim_validator.call_with_bounded_retry`). |
| 6 Senior reasoning | Partial: condition and medicine reviews, labelled by their support. Quality depends on the dataset. |
| 7 Positive observations | Done and gated: approved evidence, a complete engine check, **and a verified quote** from the cited text. |
| 8 Concerns, symptoms, dynamic questions | Done. Lab-result selection as an answer type is not done. |
| 9 Evidence validation | Existence, applicability, subject, approval status, **and a second model pass (claim check)** that must quote the cited text; a quote that is not verbatim in the evidence is discarded and the statement moves to "unverified". If the claim check cannot run, concerns are kept but marked "not re-checked" and praise is dropped. The check is itself a model and is not a substitute for clinician review. |
| 10 Orchestration | Done: `case_review_pipeline.run_review` is the one path used by the route and the evaluation harness. Engine on the server first; records snapshot stored with the session (`context_snapshot`); versioned sessions; stale handling. **Asynchronous mode** (`async: true` or `SMARTRX_ASYNC_REVIEW=true`) returns the engine's findings at once and the AI part is read from the stored session, so every web worker answers alike. It runs as a Celery task when `SMARTRX_ASYNC_BACKEND=celery` and a broker exists, else on a thread; stuck `pending` sessions are reaped to `error` by the scheduled maintenance task (`celery beat`). |
| 11 Frontend | Done, including "what this review was based on", passage evidence with source version, the verified quote, and polling for pending reviews. |
| 12 Database and APIs | Done: migrations 016 to 019; session, decision, fetch, job, metrics. |
| 13 Security | Done: injection fencing, no identifiers to the model, tenant scope. Retention is `async_review.purge_expired_sessions`, run by the scheduled `smartrx.maintenance` task (needs `celery beat`). |
| 14 Testing | Backend and frontend unit and route tests; an evaluation harness that runs the real pipeline, engine and database (section 11). **Browser end-to-end of the doctor workflow is not done**: it needs a seeded doctor account and encounter, and this project's rule is no demo data in the live database. The Playwright spec only checks that the button appears and is skipped without staging credentials. |
| 15 Deliverables | This document, the operations runbook and the pilot governance document. |

## 10. Known limitations and evidence gaps

- The local dataset: 16 approved clinical rules, 677 draft interactions, no approved liver, cascade, treatment-option or baseline-condition rows. Most medicines will be `insufficient_evidence`. That is the system being honest about the dataset, not a fault in the review.
- The model (qwen3-vl-8b) often ignores citation instructions; the per-line verdicts compensate but cost output length.
- Condition progression and complication text without dataset support is the model's general knowledge and is labelled so; it is not validated medicine.
- Draft dataset rows are shown to the model and labelled draft; none are treated as approved evidence for praise.

## 11. Evaluation (what is measured and what is not)

`python smartrx_pipeline/case_review_eval.py [--model scripted|live]` runs each case through `case_review_pipeline.run_review` with the real rules engine and database. It replaced a harness that scored mock alerts and was circular.

Measured: engine-critical recall (the medicines named in `engine_critical_for` must still come out critical), false criticals on control cases, unsupported praise, citations not in the report's evidence, forbidden assessments, prompt-injection resistance, graceful degradation when the model is down or returns garbage, latency. Last run with the live vLLM (8 scored cases): recall 5 of 5, no false critical on the control, no unsupported praise, no fabricated citation, 0 injection failures, 2 of 2 degraded cases kept the engine's findings, p50 about 85 ms and p95 about 6.4 s (the two unscripted cases call the model).

**Not measured: assessment agreement and question relevance.** They need clinician-labelled cases; three are listed as `awaiting_clinician_label`. Eight scored cases is a smoke test, not clinical validation.
