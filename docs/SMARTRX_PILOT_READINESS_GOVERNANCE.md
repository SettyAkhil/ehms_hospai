# SmartRx AI Review — Pilot Readiness & Governance Document

> **Status: NOT YET APPROVED FOR UNSUPERVISED CLINICAL USE.**  
> Automated tests and evaluation harnesses passing do **not** constitute clinical safety approval. This document requires review and formal sign-off by the **Clinical Safety Officer (CSO)** and designated **lead clinicians** before pilot activation.

---

## 1. Intended-Use Statement
SmartRx AI Review is an **advisory, doctor-facing clinical decision-support (CDS) aid** for reviewing outpatient prescriptions before dispatch to Pharmacy, Laboratory, or Radiology.
- The **deterministic rules engine** (`modules/smartrx/engine.py`) is the sole authority for safety alerts and prescribing clearance gates.
- The **AI review layer** (`modules/smartrx/case_review.py`) provides structured second-opinion commentary, grounded strictly in cited dataset facts and patient data supplied for that encounter.
- It does **not** diagnose, prescribe, modify orders, or clear prescriptions autonomously. The treating doctor retains full clinical responsibility.

## 2. Clinical Risk Register & Mitigations

| Risk ID | Hazard | Potential Impact | Mitigation Implemented | Residual Risk / Required Sign-off |
|---|---|---|---|---|
| **R-01** | AI misses a critical drug/allergy/renal alert | Patient harm | Engine runs deterministically on server first; AI cannot suppress/soften engine alerts; `critical_alert_recall` CI gate = `1.0`. | Low (limited to **approved** rules loaded — currently 16 `clinical_rules`). |
| **R-02** | AI praises inappropriate prescription | False reassurance | Praise requires **approved** non-avoid `guideline_option` + no engine alert + complete safety check. `unsupported_praise_count` CI gate = `0`. | Requires clinician-approved guideline rows (`treatment_option` currently 0). |
| **R-03** | Fabricated or irrelevant citation | Misleading rationale | Existence, applicability (`fact_reviews`), subject-overlap, and Stage 4 claim-level validator (`source_version` required). | Second-pass live LLM entailment verification requires staging validation. |
| **R-04** | Missing data assumed normal (e.g. unrecorded allergy / renal / infant weight) | Prescribing harm | Missing fields marked `unknown` / `Insufficient data` ("not a pass"); `patient_context_service` preserves conflicts as `conflicting`. | 3 missing paediatric/triple-whammy rules need clinician citation & approval. |
| **R-05** | Prompt injection in transcript/record | Manipulated output | Control chars & tag-like text stripped, `<patient_data>` fencing, system prompt treats content as data only. Tested in `ADV-001`. | Ongoing adversarial regression on every model upgrade. |
| **R-06** | vLLM outage / high latency | Blocked clinical workflow | Hard timeout (`40s`), bulkhead, circuit breaker (`ai/guard.py`), optional async toggle (`SMARTRX_ASYNC_REVIEW`). Engine findings always returned. | Operational monitoring during shadow mode. |
| **R-07** | Stale review displayed after Rx edit | Wrong advice shown | `context_sha256` hash invalidates prior `current` sessions to `stale` when prescription or context changes. | Verify in staging browser E2E. |

## 3. Validation Report (Stage 2 Real Numbers — 2026-12-15)
Executed via `python smartrx_pipeline/case_review_eval.py` against `smartrx_data/case_review_eval_set.json`:

| Metric | Target | Result | Notes |
|---|---|---|---|
| Cases evaluated | — | `6` (engine + adversarial) | `3` additional cases in `clinician_label_backlog` |
| `critical_alert_recall` | `100%` (`1.0`) | **`1.0` (`100%`)** | Deterministic engine owns alerts |
| `unsupported_praise_count` | `0` | **`0`** | No praise survived without approved evidence |
| `fabricated_citation_count` | `0` | **`0`** | All fabricated/unknown citations stripped |
| `assessment_agreement` | — | **`1.0`** | Against engine-owned/adversarial expectations |
| `false_positive_rate` | Clinician-measured | `null` | Awaits 50+ clinician-labelled cases |
| `question_relevance` | Clinician-rated | `null` | Awaits clinician rating |
| `latency_p50_ms` / `latency_p95_ms` | — | `0.15 ms` / `0.89 ms` | Mock/assembly latency; live vLLM latency TBD on staging |

**Clinician-label backlog:** `CLN-BACKLOG-001` (CKD multimorbidity), `CLN-BACKLOG-002` (pregnancy safety), `CLN-BACKLOG-003` (infant without weight), plus expanding to 50+ clinician-authored cases.

## 4. Data-Protection Note
- **Minimised data sent to vLLM:** Only de-identified clinical attributes (`age`, `sex`, `weight_kg`, labs, pregnancy/lactation, liver status, allergies, conditions, symptoms present/denied, sanitized notes/prescription). **Patient name, UHID/MRN, phone, email, and address are stripped** (`minimise_for_model`).
- **What is stored:** Immutable `smartrx.ai_review_session` rows (`snapshot`, `context_snapshot`, `report`, `ai_model`, `ai_status`, `ai_latency_ms`, `validation_rejects`) and append-only `smartrx.ai_review_decision` rows, scoped by `hospital_id`.
- **Retention:** Default `AI_REVIEW_RETENTION_DAYS=90`. Purge executed via `async_review.purge_expired_sessions(conn, dry_run=True|False)` with audit logging.

## 5. Access Control Note
- `/api/smartrx/case-review` requires authenticated session with `patients.read` permission and is rate-limited (`30/min`).
- Sessions and decisions are strictly tenant-scoped (`hospital_id`).
- Rule submission approvals enforce the **two-person rule** (`approved_by_id != submitted_by_id`) and reject AI/system author names (`is_person`).

## 6. Model & Dataset Change-Control Procedure
Before changing the vLLM model, prompt, or approving any new knowledge rows:
1. Run `python smartrx_pipeline/validate_knowledge.py` (no approved row without citation).
2. Run `python smartrx_pipeline/case_review_eval.py` (must exit `0`: `critical_alert_recall == 1.0`, `unsupported_praise_count == 0`, `fabricated_citation_count == 0`).
3. Run backend SmartRx/guard tests and frontend `test:case-review` + `typecheck:baseline`.
4. Obtain CSO / clinical lead sign-off on the diff and evaluation report before promotion.

## 7. Shadow-Mode Plan (2–4 Weeks)
- Enable SmartRx AI Review in a **single outpatient department** (e.g., General Medicine) with AI output visible as advisory only; prescribing decisions remain governed solely by the doctor and deterministic engine.
- Track weekly via `compute_metrics(conn)`: `review_count`, `ai_availability_rate`, `avg_latency_ms`, `validation_rejects_total`, and doctor decision rates (`acknowledged`, `accepted_suggestion`, `modified_prescription`, `dismissed`).
- Sample 100% of `modified_prescription` / `dismissed` events and at least 10% of other sessions for clinician safety audit.

## 8. Rollback Plan
1. Disable AI review immediately via environment configuration (or stop vLLM): the deterministic engine continues returning alerts without interruption.
2. Switch `SMARTRX_ASYNC_REVIEW=false` if Celery worker issues arise.
3. Roll back dataset changes by retiring affected `smartrx.rule_submission` rows (never deleting audit history).

## 9. Single-Department Rollout Prerequisites (Requires Human Sign-Off)
The following **cannot** be completed by engineering automation and require CSO / clinician sign-off:
- [ ] Clinical review & two-person approval of the **8 draft rules** (`docs/SMARTRX_CLINICIAN_REVIEW_PACK.md`) and authoring/citation of the **3 missing rules** (infant without weight, solid tablet < 2 yrs, triple whammy).
- [ ] Clinician labelling of **50+ reference evaluation cases** (including CKD, liver disease, pregnancy, paediatric, elderly, multimorbidity).
- [ ] Running the Playwright E2E suite on an isolated **staging database** with staging credentials (`E2E_STAGING_USER`, `E2E_STAGING_PASSWORD`) and live vLLM latency measurement.
- [ ] Formal **Clinical Safety Officer (CSO)** sign-off authorizing shadow-mode entry.
