# Doctor Prescription and SmartRx: gap analysis and implementation plan

Compared against the "Engineering Implementation Prompt" (single sheet, dual split, 10-point SmartRx gate).
Method: read the code and ran searches. **Not verified:** the three acceptance scenarios (need seeded patients and a logged-in session), so check results for those patients are unknown until Phase 1 runs them.

Legend: **Done** | **Partial** | **Missing**

## 0. Things in the spec that do not match this codebase

| Spec says | Reality | Recommendation |
|---|---|---|
| Backend is FastAPI | It is **Flask** (`backend/backend/modules/smartrx/routes.py`) | Keep Flask. Do not migrate. |
| New files `types/consultation.ts`, `services/sheetParser.ts`, `services/medicineAutoCorrect.ts`, `smartRxEngine.ts`, `SmartRxDrawer.tsx` | The same jobs already live elsewhere: types in `services/doctorPortalDb.ts` and `services/smartrx.ts`; parsing in `DoctorPortal.tsx` plus `ai/medicine_consultation_engine.py`; autocorrect in `lib/autocorrect/`; the engine is **server-side Python** (`modules/smartrx/engine.py`, `checks.py`, `dosing.py`); the drawer is `SmartRxPanel.tsx` plus `smartrx/*` | Extend what exists. Creating the named files would duplicate working code. |
| `latched_evidence_json` stores lab values in the audit table | `008_audit.sql` says the audit tables deliberately hold **identifiers and alert metadata only: no names, allergies, lab values, or free text** | **Needs your decision** (see D1). |
| Hard-stop on any HIGH_RISK | `routes.py` docstring: evaluation "never blocks signing". The UI gates only on unacknowledged *critical* alerts, and if the check cannot run, sending is **not** blocked (a deliberate choice, commented in `DoctorPortal.tsx`) | **Needs your decision** (D2, D3). |

## 1. Core invariants

| # | Requirement | Status | Notes |
|---|---|---|---|
| 1 | Single sheet, split into medicines and investigations; `DIGITAL` vs `OCR`; billing before lab/radiology | **Done** | `consultationDispatch.ts`; lab status is "Awaiting Billing" (spec calls it `PENDING_BILLING`, naming only) |
| 2 | Independent, once-only dispatch with receipts and per-half errors | **Done / Partial** | Receipts (`prescriptionId`, `labOrderId`, `radiologyOrderRef`) and per-half errors exist. No in-flight (double-click) guard found: one send view passes `sending={false}` hard-coded. |
| 3 | Orders only from the sheet; voice never creates orders; no phantom drug | **Done** | Rule is in code comments and dispatch logic |
| 4 | Hard-stop SmartRx gate: HIGH_RISK blocks; 1-click fix or audited override; override unlocks only after the audit API confirms | **Partial** | Gate exists for unacknowledged **critical alerts**, acknowledgement counts only after the audit write succeeds. Missing: tie to the 10 check statuses, 1-click remediation, server-side enforcement. |

## 2. Frontend

| Item | Status | Notes |
|---|---|---|
| Auto-correction (word boundary, abbreviations/strengths untouched, Backspace undo, prose-first then drug match, live inventory) | **Done** | `lib/autocorrect/` |
| Soft highlight of a corrected word for 1.5 s | **Missing** | |
| Dual-split parser: Diagnosis, Rx fields, investigations, advice, unclassified, engine badge | **Done** | Engine badge (AI / keyword / manual) present; table-paste cleanup in dispatch; quantity computation in `utils/prescriptionQuantity.ts` |
| 10 checks with status | **Done** | `assessmentModel.ts` derives all 10 from the engine result. Statuses: passed / warning / high_risk / insufficient_data / not_applicable |
| Each check: summary + detailed rationale (why passed / why flagged) | **Partial** | A one-line `detail` per check exists; a structured "why it passed" rationale does not |
| `latchedEvidence` (lab report id, vitals, allergy, active med chips) | **Missing** | |
| `remediations` (swap drug / adjust dose / switch formulation / remove) with calculated parameters | **Missing** | Alerts carry a text `recommendation` only |
| Drawer filters: All 10 / Why flagged / Why passed; failed pinned on top | **Partial** | Drawer and a passed/flagged count exist; no filter tabs |
| Evidence chip opens source document inline | **Missing** | |
| 1-click remediation: edit Step 4 row, re-run all 10 checks, audit `ACCEPTED_SWAP` / `MODIFIED_DOSE` | **Missing** | A doctor decision panel (accept/modify/hold) and audit history exist, but they do not change the row |
| Audited override: standard reason + note, POST, unlock on 200 | **Done** | `recordOverride` and `POST /api/smartrx/overrides` |
| Step 1-2 pre-latch EHR context into SmartRx | **Done** | Patient details, allergies, vitals feed the check |
| Step 3: Type / Write / Upload, +Add Lab, built-in order sets, parsed card, safety pill | **Done** | |
| Doctor-saved order sets | **Missing** | Only 4 built-in sets |
| AI Suggest Rx filtered by latched contraindications | **Missing / unverified** | No allergy or renal filtering seen in the suggest call |
| Step 4: editable medicine and investigation tables, SmartRx banner + drawer, independent Send Medicines / Investigations / Both | **Done** | Per-half send and "Send both / all pending" |
| Step 4: live pharmacy stock and inventory-match badges per medicine | **Missing** | Matching happens only at dispatch, with no badge shown before sending |
| Step 4: Unclassified lines triage | **Partial** | Listed, but no "file as medicine / investigation / advice" actions |
| Step 5: unified audit timeline (encounter events, SmartRx swaps/overrides, pharmacy status, billing and lab/radiology status) | **Missing** | `VisitTimeline.tsx` is a **past-visits history** (visits, vitals, medicines, labs), not an event feed |

## 3. Dispatch service

| Item | Status | Notes |
|---|---|---|
| Medicines to pharmacy: inventory match, `sourceType`, Urgent on STAT, unread-sheet fallback, local queue + server sync (non-fatal), receipt | **Done** | One function `dispatchConsultation(record, doctor, targets)` instead of two named functions |
| FEFO batch allocation at dispatch | **By design elsewhere** | FEFO happens when the pharmacist dispenses, not at send |
| Investigations: modality split, pricing, billing, receipts | **Done** | |
| Server requires an override token for high-risk prescriptions | **Missing** | `/api/pharmacy/prescriptions` does not check one |

## 4. Backend

| Item | Status | Notes |
|---|---|---|
| `POST /api/smartrx/evaluate` | **Done** | Server-side; logs each evaluation |
| `POST /api/smartrx/overrides` | **Done / Partial** | Persists; returns an id, **not** a signed `overrideToken` |
| `smartrx.safety_evaluations` | **Partial** | `smartrx.evaluation_log` exists: ids, counts, alert metadata, input hash. It does not store the full 10-check results |
| `smartrx.intervention_audit_log` (SWAPPED / DOSE_ADJUSTED / REMOVED / OVERRIDDEN) | **Partial** | Split across `alert_override` (overrides) and `doctor_decision_log` (accept/modify/reject). No swap/dose/remove actions. Append-only is not enforced at the database level (not confirmed in `009_hardening.sql`). |
| Evaluate pulls live labs, active prescriptions, allergies from the database | **Partial** | Allergies yes (`smartrx.patient_allergy`). Labs and active medications mainly arrive in the request payload; confirm in Phase 1 |

## 5. Acceptance scenarios

All three are **unverified**. The engine has checks named age, dose, renal, hepatic, pregnancy, interaction, duplicate and lab, so the building blocks exist. Open questions: weight-based (mg/kg/day) dosing for infants, solid-tablet-under-2-years, the "triple whammy" rule, and whether a missing weight returns `insufficient_data`.

---

## 6. Decisions needed before coding

- **D1 - Evidence storage:** store lab values and report ids in the audit table (spec), or keep ids only (current privacy design)? Recommend: store **report ids and value references**, not raw values, and resolve values from the lab record when viewing.
- **D2 - What blocks sending:** gate on the 10-check `high_risk` status (spec), or keep gating on critical alerts? Recommend: gate on `high_risk`.
- **D3 - Check could not run:** keep "does not block" (today), or block medicines until it runs? Recommend: block medicines, allow investigations, with an audited "override: engine unavailable".
- **D4 - Server enforcement:** is a signed override token required by the pharmacy API? Recommend yes; a UI-only gate can be bypassed.

## 7. Implementation plan (in order of clinical risk)

**Phase 1 - Verify the engine on the three scenarios (S).** Write fixture tests that call the engine with the three patients and assert expected statuses. This tells us which clinical rules are missing before building UI on top. Output: a list of failing rules.

**Phase 2 - Close rule gaps found in Phase 1 (M-L, size depends on findings).** Likely: pediatric mg/kg/day dosing, solid forms under 2 years, interaction rules (NSAID + ARB + diuretic; warfarin + fluoroquinolone), renal cut-offs from latched eGFR, `insufficient_data` for missing weight. Rules need clinical reviewer sign-off through the existing rule-review workflow.

**Phase 3 - Richer check results (M).** Backend returns per check: status, summary, rationale (including why it passed), `latchedEvidence` references, and `remediations` with calculated parameters. Frontend types updated. Depends on D1.

**Phase 4 - Audit and enforcement (M).** Migration `015`: `intervention_audit_log` (append-only, no update/delete grants) with swap/dose/remove/override actions, and the full-result evaluation snapshot. Overrides return a signed, short-lived token bound to the evaluation hash; `/api/pharmacy/prescriptions` requires it when high-risk flags exist. Depends on D2, D4.

**Phase 5 - Drawer UI (M).** Filter tabs, failed cards pinned, passed checks expandable, evidence chips opening an inline source viewer, 1-click remediation that edits the Step 4 row, re-runs all 10 checks and writes the audit entry.

**Phase 6 - Gate rule (S).** Switch the send gate to `high_risk` and handle "check could not run" per D3. Add an in-flight guard against double-click.

**Phase 7 - Step 4 improvements (M).** Stock and inventory-match badges per medicine; unclassified-line triage actions.

**Phase 8 - Step 5 timeline (M).** Event feed merging encounter events, SmartRx swaps/overrides, pharmacy queue status and billing / lab / radiology status.

**Phase 9 - Smaller items (S each).** Autocorrect highlight (1.5 s); doctor-saved order sets; AI Suggest Rx filtered by allergies and renal status.

**Phase 10 - End-to-end tests (M).** The three acceptance scenarios, including double-click and reload idempotency, run against the real stack.

Suggested start: D1-D4 decisions, then Phase 1.

---

## 8. Decisions taken (2026-12-14)

D1 store report ids and value references, not raw lab values. D2 gate on the 10-check `high_risk` status. D3 block medicines when the check cannot run (investigations still allowed, with an audited "engine unavailable" override). D4 the pharmacy API requires a signed override token.

## 9. Phase 1 result: engine run on the scenarios

Tests: `backend/backend/tests/test_smartrx_acceptance_scenarios.py` (4 pass, 8 strict expected-failures, each carrying its reason). Run with `DATABASE_URL=... python -m pytest tests/test_smartrx_acceptance_scenarios.py`.

**Finding 1 (biggest): production knowledge is almost empty.** The engine loads only clinically *approved* rows. In this database, 677 drug interactions, 37 dose limits, 22 pregnancy rules and 3 cross-reactivity rules are all `draft`; the hepatic rule table is empty; only 16 `clinical_rules` are approved (metformin, enoxaparin, nitrofurantoin, dabigatran, spironolactone, telmisartan/valproate/methotrexate in pregnancy, high-alert and stewardship drugs). With approved-only knowledge **every scenario returns zero alerts**. Closing this is a clinical review task (the existing rule-review workflow), not coding.

**Finding 2: rules that do not exist even as drafts.**
- Infant, no weight: no alert for 500 mg azithromycin or 650 mg paracetamol tablets (no adult-strength-to-infant rule, no age-under-2 solid-tablet rule).
- Azithromycin has no weight-based pediatric limit.
- Diclofenac and levofloxacin have no renal rule. The NSAID + ARB + diuretic "triple whammy" is not modelled; NSAID + telmisartan appears only as an *info (unreviewed)* label interaction.

**Finding 3: vital signs never reach the engine.** The evaluation request has no BP, pulse or SpO2, so the Vital and Lab check cannot use them.

**What already works (draft knowledge):** a 3.5 kg infant on paracetamol 650 mg TDS is flagged critical, and a missing weight is reported as "weight-based dose not checked" rather than silently passed.

**Effect on Phase 2:** the work is (a) get existing draft rules clinically reviewed and approved, (b) write and review the missing rules above, (c) add vitals to the evaluation payload. Rules must be signed off by a clinician before they go live; code alone cannot make them safe.

## 10. Phase 2, item 3 done: vitals in the evaluation request (2026-12-14)

- **Request:** `/api/smartrx/evaluate` accepts `vitals` (`bp` as "154/94", or `systolic_bp`, `diastolic_bp`, `pulse`, `spo2`, `temp_c`, `resp_rate`, `measured_at`). Readings outside a plausible human range, or unreadable, are dropped and listed in the result as `vital_unusable:<name>`; they never fail the call. Vitals are returned in `context.vitals` and are **not** written to the audit log (identifiers and alert metadata only).
- **Engine:** a clinical rule may now test `systolic bp`, `diastolic bp`, `pulse`, `spo2`, `temperature` or `respiratory rate` (alert type `vital`). A rule whose vital was not sent is reported as "not on record", never assumed normal. The rule-review upload accepts these parameter names.
- **Doctor workspace:** the vitals the nurse recorded are sent automatically. A weight typed on the check panel wins; otherwise the nurse's weight is used (so a 3.5 kg infant no longer needs the weight retyped). Temperature is converted from Fahrenheit only when the unit is clear; an ambiguous value is left out.
- **Check 10 (Vital and laboratory):** names which vitals/labs were reviewed; a child under 12 with no weight is **Insufficient data**, never Passed; a `vital` alert flags the check.
- **Still open:** no approved or draft rule uses a vital yet (BP 154/94 still raises nothing). That needs a clinically reviewed rule; the engine is now ready for it.
- **Tests:** `tests/test_smartrx_vitals.py` (17, incl. the real HTTP route), `frontend/tests/smartrx-vitals.test.ts`. `test:smartrx-coverage` has 3 failures that existed before this change (same result with the original files).

## 11. Phase 2, item 1-2: draft rules prepared for clinical review (2026-12-14)

Delivered for a clinician to decide: `docs/SMARTRX_RULE_DRAFTS_FOR_REVIEW.md` plus CSVs in `backend/backend/smartrx_data/review_drafts/2026-12/`. Nothing is approved or live; `extracted_by` is blank because the review tool rejects an AI as author.

- **Drafted (8 rows):** azithromycin child ceiling; NSAID with ACE inhibitor / ARB / thiazide (warning); diclofenac with eGFR < 30 (critical), eGFR < 60 (warning) and systolic BP >= 140 (warning); levofloxacin eGFR < 50. Quotes verified against the guideline index.
- **Blocked on evidence:** levofloxacin renal (no Indian source in the index), NSAID + fluoroquinolone, warfarin + fluoroquinolone.
- **Blocked on engine design (not built):** infant population in dose limits, age + dosage-form conditions, three-way "triple whammy" interaction. Proposals are in section 3 of the review document.
- **Existing draft needing a decision:** paracetamol child 75 mg/kg/day (references and indexed sources disagree).
- **Code change made:** `VITAL_CAUTION` added to the allowed rule categories so a vital-sign rule can be submitted. No clinical content in code.
- **Test:** `tests/test_smartrx_draft_rules_dryrun.py` (16) applies the drafts inside a rolled-back transaction and checks what fires and what does not. Live data unchanged (verified).

## 12. Track B steps 1 and 2: send gate and server enforcement (done)

**Send gate (doctor screen)**
- Medicines are blocked when the server finds an unacknowledged critical alert (the 10-check `high_risk` status is exactly "has a critical alert").
- If the check cannot run (engine, database or network), medicines are **blocked**. A dialog offers "Send investigations only", or "Send medicines with reason" (at least 5 characters). The reason is written to the audit log as `ENGINE_UNAVAILABLE_OVERRIDE`.
- One send at a time: a lock stops a double click or a second button creating two prescriptions, and the send buttons are disabled while one is in flight.

**Server enforcement**
- Migration `015_intervention_audit.sql`: append-only `smartrx.intervention_audit_log` (a trigger refuses UPDATE and DELETE). Actions: `SWAPPED`, `DOSE_ADJUSTED`, `REMOVED`, `OVERRIDDEN`, `ENGINE_UNAVAILABLE_OVERRIDE`. Identifiers and alert metadata only.
- `POST /api/smartrx/overrides` now also writes `OVERRIDDEN` here, in the same transaction. `POST /api/smartrx/interventions` records swap, dose change and removal (client helper `recordIntervention` exists; the drawer buttons that call it come with the drawer work).
- `POST /api/smartrx/clearance`: the server runs the check itself, looks at its own override records, and returns a signed token (HMAC, 15 minutes, bound to hospital, prescriber and patient) only when nothing critical is open.
- `POST /api/pharmacy/prescriptions` requires `clearance_token` for a doctor's prescription (409 `smartrx_clearance_required` otherwise). Scanned paper prescriptions (`doc_id`) are exempt. `SMARTRX_CLEARANCE_MODE=enforce|warn|off` (default enforce). Secret: `SMARTRX_TOKEN_SECRET`, falling back to `SESSION_PEPPER`; production refuses to start without one.

**Honest limits**
- The pharmacy queue the pharmacist works from is client-side data (browser storage, synced). Server enforcement protects the server copy and the invoice created from it; it cannot stop a modified browser from writing its own local queue entry. Closing that needs the pharmacy queue to move server-side (a separate piece of work).
- (Superseded by 12.5.) The token was first bound to patient and prescriber only.
- Swap, dose and remove are audited only once the drawer buttons call `recordIntervention`.

Tests: `tests/test_smartrx_clearance.py` (8, backend), `tests/smartrx-clearance.test.ts` (9, frontend).

### 12.1 Intervention audit is now wired
- `services/interventionTracker.ts` compares the prescription before and after each check. A medicine that had a warning or critical alert and is then removed (`REMOVED`), replaced by exactly one new medicine (`SWAPPED`), or has its strength, dose, frequency, duration or route changed (`DOSE_ADJUSTED`) is written to `smartrx.intervention_audit_log` through `/api/smartrx/interventions`. It sees hand edits as well as button clicks.
- Each warning or critical alert card has a one-click "Remove <drug> from the prescription" button.
- Limits: two or more new medicines at once is recorded as a removal, not a swap (no guessing). Recording is best effort and never blocks the doctor. Tests: `tests/intervention-tracker.test.ts` (10).

### 12.2 Richer check results (done)
Each of the 10 checks now carries `rationale` (why it has this status), `evidence` (rule source references, provenance and rule set version; identifiers only, never raw lab values), `remediations` (the engine's recommendations, or what to record when the check could not run) and `alertIds`. The Clinical Safety Checks list expands each row to show them. Tests are in `tests/smartrx-vitals.test.ts`.
Not done: filters in the drawer, "jump to alert" from a check row, stock badges, the timeline, order sets.

### 12.3 Stock badges and unclassified triage (done)
Under each medicine name in the Review table: In stock (N), Only N in stock (need M), Out of stock, or Not in the pharmacy catalogue. For the last three, up to three close catalogue names (in-stock alternatives, or closest matches) are one-click replacements. Information only: it never blocks a send, and it does not change any safety rule. Logic in `services/stockStatus.ts` (7 tests in `tests/stock-status.test.ts`); it reuses the existing inventory matcher. Not done: the timeline, order sets, AI Suggest Rx filtering, end-to-end acceptance tests.

### 12.4 End-to-end acceptance test (done, API level)
`test_end_to_end_doctor_journey_from_alert_to_pharmacy` walks the whole chain through the real API and database: critical alert shown, clearance refused, pharmacy create refused, reasoned override, clearance granted, pharmacy create accepted, the same token refused for another patient, and the evaluation, override and intervention records all present. Not covered: a browser-driven run of the doctor screen (needs a signed-in doctor with a patient; the dispatch buttons and dialogs are covered by unit tests and typecheck only).

## 13. Remaining open items (done as far as is possible without a human decision)

| Item | Status |
|---|---|
| Safety timeline | Done. `GET /api/smartrx/timeline` merges what was shown (identical re-checks collapsed) with swaps, dose changes, removals, acknowledgements and "sent without check". Shown under the safety check in the drawer. |
| Doctor-saved order sets | Done. "+ Save this sheet as my set" next to the built-in order sets; per doctor; refuses a sheet that contains the patient's name or ID. `services/doctorOrderSets.ts`, 10 tests. |
| AI Suggest Rx filtering | Done. Each suggestion is run through the safety check with what is already prescribed. A new critical alert removes the one-click add; a new warning shows a caution; a check that could not run says so. `screenSuggestions`, 4 tests. |
| Pharmacy queue on the server | **Partly.** The pharmacy module is built entirely on browser-side data (stock, dispensing and billing all work from it), and no pharmacy screen uses the server's prescription endpoints. Moving it is a rewrite of that module, not a change to this feature, and it would put live dispensing at risk. What was done instead: each local prescription now records whether the server holds its own copy (`recorded`, `refused`, `failed`, `not_sent`), and the pharmacist's queue shows a red "No server safety record" banner when it does not. This shows gaps; it does not prevent a modified browser from creating a local entry. |
| Clinician sign-off of the 8 draft rules | **Not done: needs people.** See `SMARTRX_RULE_DRAFTS_FOR_REVIEW.md`. Nothing goes live without it. |
| Engine rules for infant-without-weight, solid tablet under 2 years, triple whammy | **Not done: needs a clinician to agree the rule and an engine change.** The 8 strict-xfail acceptance tests mark them. |

Existing prescriptions created before this change have no server record, so the banner also appears on them in the queue.


### 12.5 Token bound to the evaluated medicines; softer banner (done)
- The signed token now carries the medicine names the server evaluated. The pharmacy API refuses a prescription with **more medicines than were checked** (`extra_medicines`, always on). A dispensed name must also share a drug word with an evaluated name (strengths and forms are ignored, so "Paracetamol 500mg Tablet IP" matches "Paracetamol 500mg", and "Amoxicillin 500mg" does not match "Paracetamol 500mg"). `SMARTRX_CLEARANCE_NAME_MATCH=warn` (default) logs a swapped medicine; `enforce` refuses it (`medicine_not_checked`); `off` disables it.
- Why the default is `warn`: the pharmacy's own name can be a brand or synonym with no shared word (for example "PCM" typed, "Paracetamol" stored), and enforcing would refuse a legitimate server copy. Set `enforce` once real prescriptions show no false mismatches in the log.
- Found and fixed along the way: the first fingerprint read the wrong field and was empty for every prescription.
- The red "No server safety record" banner now shows only when the server actually refused or could not store the prescription. Prescriptions sent before server records were kept show a small grey note instead. Tests: 3 added to `tests/test_smartrx_clearance.py`.
