# SmartRx V3 release report — 22 December 2026

## Release decision

**Not released.** Neither technical acceptance nor unrestricted clinical use is met.

- Live AI (vLLM) and the Redis/Celery queue could not be tested: both are unreachable from this machine.
- No clinician has approved any of the 802 draft rules, and the 8 clinical expected failures remain.

Nothing has been committed. The working tree already held a large uncommitted change set before this work began.

## Environment

| Item | Status | Observed |
|---|---|---|
| PostgreSQL (embedded, `backend/.pgdata`) | PASS | Was stopped; started for this work and stopped afterwards. pgvector 0.6.2 |
| Ollama embeddings (127.0.0.1:11434) | PASS | nomic-embed-text, 768 dimensions |
| vLLM (192.168.1.100:8700) | BLOCKED | TCP connection fails |
| Redis (127.0.0.1:6379) | BLOCKED | Port closed; Docker Desktop not running |
| Project database backup | PASS | `D:\HOSP AI\backups\hospai_2026-12-22_pre_smartrx.dump` (taken before any write) |

Tests ran on a clone of the project database or on a scratch cluster. The only intended change to the project database is the added embeddings.

## Test results

| Suite | Result |
|---|---|
| Backend, single role | 667 passed, 38 skipped, 8 expected failures, 0 failed (start: 665 passed, 1 failed) |
| Row-level security, tenant paths, audit partitions on a fresh two-role database | All pass after fixes (first fresh run: 54 passed, 1 failed, 1 skipped) |
| Playwright, isolated stack, one worker | 12 of 12 (7 SmartRx, 5 login/MFA) |
| Frontend test scripts (50) | 49 pass, 1 never exits (updated after the follow-up fixes) |
| Frontend production build | PASS |
| TypeScript errors | 156 (start: 165) — FAIL |
| Case-review evaluation, scripted model | 8 cases, all gates pass; critical alert recall 5/5. No live model |

The security suites were run together with `test_ai_guard.py` after the fixes: 71 passed, 6 skipped. The skips in the single-role run are mostly the two-role tests covered by the separate run.

## Defects fixed

| # | Status | Defect and root cause | Change | Verified by | Release impact |
|---|---|---|---|---|---|
| 1 | PARTIAL | Fresh production install fails. Images lack pgvector; the non-superuser owner cannot create the extension; the role script needs a `smartrx` schema that does not exist yet | `deploy/db/01_runtime_role.sql` creates both; compose files and `ci.yml` use `pgvector/pgvector:pg16` | Fresh install on the embedded cluster. Containers **not** run | Blocker |
| 2 | PASS | `OPWorkflow.tsx` used `useRef` without importing it, so the screen would crash on render | Import added | Type check, build | High |
| 3 | PASS | Held (unpaid) patients could be called to the nurse station; only the doctor call checked the hold | Guard in `services/db.ts` and five screens | `test:appt-billing` hold check (the script's earlier failure is resolved) | Billing integrity |
| 4 | PASS | Discharged, LAMA and DAMA emergency visits still counted as active, because an object was compared to a string | `isActiveErVisit` in `services/erDb.ts` | New `test:er-active-visit` | Patient/encounter integrity |
| 5 | PASS | Audit log listing returned 500 with any filter (unescaped `%`) and hid users whose names contain alex, manoj, vikram, parijatham or demo | Parameterised; name exclusions removed | New `tests/test_audit_log_listing.py` | Audit integrity |
| 6 | PASS | An unmatched WhatsApp reply crashed outside a request context | Module logger, plain return, phone number masked | `test_tenantless_paths.py` | Medium |
| 7 | PASS | A short AI review budget could be overrun by a fixed 5 s connect timeout; some private address ranges went through the proxy | Connect timeout capped at the budget (`VLLM_CONNECT_TIMEOUT_SECONDS`); private-address detection corrected | `test_ai_guard.py` | Medium |
| 8 | PASS | Booking screen could show "0 doctors on roster" because it never redrew when the roster arrived | `Appointments.tsx` subscribes and refreshes | E2E booking | High |
| 9 | PASS | Embedding run stopped on one slow batch and exited 0 as if complete | Longer timeout, bounded retries, exit 1 if rows remain | Full run: 0 failed, 0 pending | Medium |
| 10 | PASS | E2E specs collided when run in parallel | `workers: 1` | 12 of 12 | Test reliability |

## Medical knowledge

| Item | Count |
|---|---|
| Medicine catalogue items | 93,911 |
| Substance master / generic master | 3,283 / 10,305 |
| NLEM entries | 701 |
| Evidence records embedded | 3,955 of 3,955 |
| Eligible guideline passages embedded | 12,644 of 12,644 (start: 2,850) |
| Approved executable rules | 16 |
| Draft rules (inactive) | 802 |

Draft rules are exported to `docs/clinical_review_drafts.json`. The previously reported `clinical_review_packages_802.json` was not found in the repository or its parent folder.

| Draft table | Total | Quote stored, not yet checked | Source verification required |
|---|---|---|---|
| Drug interactions | 677 | 630 | 47 |
| Dose limits | 37 | 0 | 37 |
| Drug indications | 33 | 33 | 0 |
| Reproductive risks | 22 | 0 | 22 |
| Hepatic rules | 17 | 17 | 0 |
| Antibiotic policies | 7 | 0 | 7 |
| Treatment options | 6 | 6 | 0 |
| Cross-reactivity | 3 | 0 | 3 |

This split only records whether a quote is stored. It does not check that the quote supports the claim, or find duplicates or outdated entries.

## Follow-up: the six failing frontend scripts

All six now pass. Playwright was not re-run after these changes.

| Script | Cause | Change |
|---|---|---|
| `test:treatment` | Fixtures written to `localStorage`, which billing no longer reads, with no encounter, invoice or visit links; also expected auto-verified bills | Test updated. **Product defect fixed:** the engine's own "billed" stamp was read as a billing-counter hand-over, moving the case to claim-ready with unverified documents |
| `test:dedup` | Seeded `localStorage`; never exited | Test updated |
| `test:insurance`, `test:insurance:sync` | Seeded or read `localStorage` | Test updated |
| `test:ipcare` | Seeded the doctor roster in `localStorage` | Test updated |
| `test:access` | Expected lab roles to open investigation billing, removed from that role on 3 December | Test updated to the current rule; reverse it if lab staff should bill |

`test:queue-vitals` passes its checks but never exits.

Admission billing scope to confirm: once a stay has a final invoice, pharmacy bills and department charges count only if they carry that invoice, encounter, admission or inpatient visit. Unlinked records are left out of the insurance total.

The 8 clinical expected failures: paediatric paracetamol weight-based dose (rule still draft), adult strength to an infant with unknown weight, solid tablet under 2 years, paediatric azithromycin, triple-whammy interaction, diclofenac renal, levofloxacin renal, and blood-pressure warning. Each needs a clinically approved rule.

## Not tested or not done

| Area | Status | Reason |
|---|---|---|
| Live inference, AI narrative checks against a real model, concurrent review timing | BLOCKED | vLLM unreachable |
| Distributed review queue, Celery, multi-worker behaviour | BLOCKED | No Redis. Its implementation was not reviewed |
| Retrieval precision and recall | NOT TESTED | No benchmark found in the repository, so the reported 41% / 70% could not be reproduced |
| Laboratory and radiology through to verified report, doctor visibility and timeline | NOT TESTED | E2E stops at laboratory entry |
| Payment edge cases, server-side idempotency under concurrency | NOT TESTED beyond existing tests | |
| Patient-context isolation audit, clinical reconciliation, fact verification, Knowledge Centre, interface items (phases B–I) | NOT TESTED beyond existing tests | Not reviewed or extended |
| 250-user load test | NOT TESTED | |
| Physician evaluation | BLOCKED | Needs qualified clinicians |

## Actions needed

| Who | Action | Then rerun |
|---|---|---|
| Infrastructure | Start or restore the vLLM server at 192.168.1.100:8700 | Models and completion checks, SmartRx review in the browser, concurrency timing |
| Infrastructure | Start Docker Desktop or provide Redis; set `REDIS_URL` | Queue, Celery and multi-worker tests |
| Infrastructure | Run the changed compose stack and CI once | Fresh install and security suites |
| Data owner | The project database holds leftover test doctors (usernames such as `dradc6845`) that appear in the booking roster. Decide whether to remove them | Booking roster check |
| Developers | Fix the 156 type errors (most in `billingDb.ts`, the radiology report modal and `OPWorkflow.tsx`) | Frontend suites |
| Clinical leads | Review drafts; two-person approval | Acceptance scenarios |

Audit listing still hides entries from accounts renamed `removed_…`. Confirm that this is intended.

## Deployment and rollback

- **Before upgrading:** take `pg_dump -Fc`.
- **Database image:** change primary and replica together to `pgvector/pgvector:pg16`. It is the same PostgreSQL major version; check the logs for a collation version warning on first start.
- **Order:** database, `db-roles`, `migrate`, `db-rls`, then the application.
- **Embeddings:** `python smartrx_pipeline/embed_corpus.py --batch-size 50` from `backend/backend`. It resumes and exits 1 if rows remain.
- **Rollback:** revert the application images. SmartRx migrations are forward-only, so restore the dump if the schema must go back. The added embeddings are additive and need no rollback.

## Addendum: invented payer on department charges

**PASS** (frontend tests). A department charge with no payer was saved as "Star Health", policy "SH-POL-2026"; the patient ledger summary and the surgery form had similar defaults.

- A missing payer is now stored blank (not recorded), and a later update without a payer keeps the recorded one.
- A charge or stay with no recorded payer cannot be converted to an invoice.
- Stay consolidation no longer assumes 80% insurance cover.
- Regression test: `npm run test:department-charge-payer`. 51 frontend scripts run, 50 passed; `test:e2e` (Playwright) failed 4, skipped 8, with no test stack running. `test:queue-vitals` not run. TypeScript errors unchanged at 156; build passes.
- **NOT TESTED:** the browser tests against this change.

**Open:** records already saved with the invented values are not corrected. The consultation screens (`ConsultationCharges.tsx`, `DoctorWorkflow.tsx`) still record "Self-Pay" when the payer is unknown. The bed release screen sends no payer, so its charges stay blank even if the patient has a recorded insurer.

**Follow-up:** the two consultation screens no longer write "Self-Pay" on department charge records; the payer is left blank. OP invoices are still Self-Pay under the existing OP billing rule. This replaces the consultation item under "Open" above. Not tested in the browser.

A read-only scan of the local project database and current shared-data file found no "SH-POL-2026" or "SH-9921045" records.

## Addendum: patient-context isolation

**PARTIAL.** Reviewed the SmartRx routes and the doctor screen. New `tests/test_patient_context_isolation.py` (23 tests; 17 fail on the previous code). Backend on a fresh database: 685 passed, 44 skipped, 7 expected failures.

| Fault | Fix |
|---|---|
| Changing a clinical fact never made old AI reviews stale (wrong column and status, error swallowed) | Reviews are marked stale; a failure is raised |
| AI review failed on every real visit ID (`ENC-<number>`) | Ownership is checked against the visits table |
| Safety check, clearance, overrides, interventions, case review and decisions accepted another patient's visit | Refused with 409 |
| A prescription could be billed to another patient's appointment; clearance was not tied to a visit | Both refused |
| A review finishing late replaced a newer one | It is stored as stale |
| Fact writes needed only read access and could cross patients | Needs clinical write access; patient, visit and fact are checked |
| Facts, identity correction, note history and review diagnostics failed (type and column mismatches) | Fixed |
| Doctor screen: late sheet reading, transcript, safety result, acknowledgement or send could land on the next patient opened | Tied to the visit they started on |

**NOT TESTED:** the screen changes (type check, build and 50 frontend scripts pass, none exercises patient switching); two browser tabs; these routes under the two-role database.

**Open:** AI review, intervention, decision, fact, note and identity tables have no row-level security, so hospital separation there rests on the queries. Visit IDs the server did not issue (offline, ER) cannot be checked. Billing, pharmacy, laboratory and radiology screens were not reviewed.
