# SmartRx: runbook

Deterministic prescription safety engine. No LLM output ever produces an alert, and no alert blocks signing.

## Set up / upgrade
```
cd backend/backend
export DATABASE_URL=postgresql://...        # same variable as the API
python smartrx_pipeline/step2_ingest_db.py  # runs pending migrations, then reloads knowledge in ONE transaction
python smartrx_pipeline/benchmark.py        # exit code 1 if search is slower than 50 ms
```
- Migrations: `modules/smartrx/migrations/NNN_*.sql`, forward-only, checksummed. Never edit an applied file; add a new one.
- Knowledge files: `SMARTRX_DATA_DIR` (default `backend/backend/smartrx_data`).
- Re-running ingest is safe; `smartrx.patient_allergy` is never truncated.
- Ingest aborts, writing nothing, if a rule or class cannot be tied to a substance (`--allow-unresolved` overrides).

## Behaviour switches
| Variable | Default | Meaning |
|---|---|---|
| `SMARTRX_INCLUDE_DRAFT` | false | Also load `draft` rules/classes/cross-reactivity (shadow-mode review). Alerts carry `knowledge_status: draft`. |
| `SMARTRX_LAB_STALE_DAYS` | 90 | Older renal results are used but flagged stale. |
| `SMARTRX_FUZZY_MIN_RATIO` | 0.86 | Minimum similarity for typo correction (always shown as "interpreted as"). |
| `SMARTRX_MAX_ITEMS` | 60 | Max lines per evaluation. |
| `SMARTRX_RULE_CACHE_SECONDS` | 60 | How often the knowledge version is re-checked. |

## API (all need a session; reads `patients.read`, allergy writes `patients.clinical.write`)
`GET /api/smartrx/health` · `GET /api/smartrx/catalog/search` · `POST /api/smartrx/evaluate` ·
`GET|POST /api/smartrx/patients/<id>/allergies` · `DELETE .../allergies/<n>` · `POST .../allergies/import-legacy`

`/evaluate` returns `check_status` (`complete` | `partial`) with `partial_reasons`; a 503 `engine_unavailable` means
checks did NOT run and the UI must say so.

## Governance
Rules and classes carry `status` (`draft`/`approved`/`retired`), `reviewed_by`, `reviewed_at`. The engine loads only `approved`
unless `SMARTRX_INCLUDE_DRAFT` is set. The `rule_set_version` (date + content hash) is returned on every evaluation.

## Running SmartRx in production (Phase 4)
**Shadow mode (rule reviewers only).** `POST /api/smartrx/evaluate` with `"shadow": true` also applies *draft* rules (never unsourced ones), so a
reviewer can see what an extracted rule would say before it is approved. It needs `pharmacy.inventory.write`; prescribers get 403. The answer is labelled
`mode: "shadow"`, uses its own cache (a preview can never leak into the live snapshot) and is logged separately.

**Monitoring.** `GET /api/smartrx/metrics?days=30` (reviewers) returns counts and timings only, no patient content: evaluations and prescriptions
checked, latency p50/p95/slowest, alerts by check and severity, the most frequent alerts, **drugs the catalogue did not recognise** (your data-quality
worklist: add synonyms or fix the catalogue), which knowledge (verified / cited / draft) is behind the alerts doctors see, how many critical alerts were
shown versus acknowledged, and the reasons given. Watch the unrecognised-drug list and the acknowledgement rate first.

**Retention.** `python smartrx_pipeline/audit_retention.py --days 730 [--apply]` trims `smartrx.evaluation_log` (a technical record). Documented overrides
(`smartrx.alert_override`) are close to clinical records: they are never purged unless `--overrides-days` is given explicitly, and that number should come from
your medical-records policy. Both refuse dangerously short periods. Schedule it once the periods are decided.

**Limits that protect the service.** Rate limits are per login session (not per IP, so workstations behind one NAT address do not throttle each other);
SmartRx request bodies are capped at 256 KB; typo-correction for unrecognised names runs for at most 8 lines per check (the rest are still reported as
unrecognised); each check and its audit record share one database connection. Set `REDIS_URL` in production: with the default in-memory limiter each
worker process counts separately.

**CI.** The `smartrx` job starts PostgreSQL, applies all migrations, loads the knowledge, validates provenance and runs the SmartRx tests, including
latency budgets (evaluate p95 under 300 ms; override with `SMARTRX_PERF_BUDGET_MS`).

### Security and privacy review (Phase 4)
Scope: every `/api/smartrx/*` route, the audit tables, the knowledge loaders, the fetch tool and the doctor-portal panel.

| Finding | Status |
|---|---|
| Rate limits keyed by IP address: one prescriber's typing could be throttled by colleagues behind the same NAT address, making the check show "did not run" | Fixed: keyed by login session |
| Request bodies up to the app-wide 200 MB were parsed by SmartRx endpoints | Fixed: 256 KB cap, answered 413 before parsing |
| Typo-correction ran for every unrecognised name: a page of unknown names could make one request slow | Fixed: budget of 8 per check |
| Each evaluation used two database connections (check, then audit), doubling pool pressure | Fixed: one connection |
| Draft rules could only be previewed by switching the whole server to draft mode | Fixed: per-request shadow mode for reviewers, separate cache |

Checked and sound: every SQL statement is parameterised (table names in f-strings are fixed constants); every route has authentication and a permission;
patient reads and all writes are scoped to the caller's hospital; full-text queries are built from sanitised tokens; error responses never include database
text; the panel renders alert text through React's escaping (tested with hostile input); state-changing routes sit behind the app's CSRF check; the audit
tables hold identifiers and alert metadata only (no allergy text, lab values or prescription free text); `fetch_source.py` is a command-line tool and is
not reachable over HTTP.

Accepted, for your decision:
- Acknowledging a critical alert needs `patients.read` (any prescriber), and any user with `patients.read` can read acknowledgements for patients in their hospital: the same exposure as other patient data.
- The free-text part of an acknowledgement (up to 500 characters) can contain whatever a doctor types: treat `alert_override` as part of the clinical record.
- `evaluation_log` keeps the patient identifier: use the retention tool and restrict direct database access.
- The panel is covered by rendering tests and a visual check in a real browser (`frontend/tests/preview/`), but there is no automated end-to-end test of the whole portal workflow.

## Adding sources, and the doctor-workspace alert panel
```
python smartrx_pipeline/fetch_source.py smartrx_data/source_manifest_2026-11_india.csv --dry-run   # then without --dry-run
python smartrx_pipeline/fetch_source.py --retry-failed                                              # register rows that failed on a transient error
python smartrx_pipeline/step4_index_guidelines.py                                                   # index what was fetched
```
`fetch_source.py` accepts only real PDFs (file signature, not file name), enforces a size limit, never bypasses a login/licence/CAPTCHA, skips a URL or a
file (SHA-256) already registered, and writes the file, its SHA-256, a `Source_Log.csv` row and a jurisdiction. The downloaded PDFs are **not committed**
(size, and some carry a "no reproduction without permission" notice): only the register, manifest and jurisdiction rows are.

The panel (`frontend/src/components/doctor/SmartRxPanel.tsx`, hook `useSmartRx`, client `services/smartrx.ts`) checks the sheet as the doctor types.
- **Never a made-up answer:** if the server cannot be reached it says *the check did not run* (and does not block sending). `/api/smartrx/*` is excluded
  from the browser mock store for this reason.
- **Critical alerts need an acknowledgement with a reason** before the prescription is sent; the acknowledgement is saved to `smartrx.alert_override`
  and restored after a reload. Warnings and notes never block.
- Every alert shows how well-sourced it is (verified / cited / draft / hospital policy), the document and page, and the source's jurisdiction.
- `smartrx.evaluation_log` records each evaluation (alert ids, severities, rule-set version, input hash) with no free-text or clinical values.
- Frontend tests: `cd frontend && npm run test:smartrx`.

## Review workflow in the app (Pharmacy > Medication Safety)
Reviewers no longer need CSV files or the command line. In the app, under **Pharmacy > Medication Safety (SmartRx)**:

| Screen | What it is for |
|---|---|
| Monitoring | traffic, response time, unrecognised medicines (your data-quality to-do list), acknowledgement rate, knowledge behind alerts |
| Find in guidelines | search the indexed guidelines (Indian sources by default), read the full page, start a rule from a passage |
| Submit a rule | pick the kind of rule, enter the values, cite guideline + page + exact words; "Check the quote" verifies it against the page before submitting |
| Approvals | pending / approved / rejected / retired; approve, reject (with a reason) or retire; **name the approvers** (administrators) |
| Rules in use | what is live, how well each rule is sourced, who approved it |
| Formulary & antibiotic policy | this hospital's own formulary status and stewardship tiers |
| Preview draft rules | run a made-up patient through the checks *including draft rules* (shadow mode); prescribers never see this |

Rules of the workflow (enforced by the server, not just the screen):
- submitting needs `pharmacy.inventory.write`; **approving, rejecting and retiring need an administrator or a named approver**, and nobody can approve a rule they submitted (checked on the account id, so two people with the same display name are still two people);
- the quote must still be on the cited page at approval time; treatment content (clinical rules, antibiotic policy) must cite an Indian source; a rule already live for the same subject is refused;
- approval writes the live rule and gives it a new rule-set version immediately; retiring withdraws it and keeps its history;
- approved submissions are stored in `smartrx.rule_submission` and **re-applied by every ingest**, so rebuilding the knowledge tables from the CSVs never loses a web-approved rule (the CSVs still carry the legacy and seed rules; `knowledge_review.py` remains for batch work);
- knowledge is **global**: in a multi-hospital deployment a rule approved here applies to every hospital, so name approvers accordingly. Formulary and antibiotic-tier overrides are per hospital.

What doctors get on the prescription sheet, beyond the alert panel: **patient details** (pregnant, breastfeeding, weight, height for children, creatinine, potassium: nothing is assumed when blank, and the check says what is missing) and a **guideline reference** for the diagnosis they type (Indian guidelines first, with source and page; other countries' sources are opt-in). The guideline reference is deliberately not a drug suggester: treatment content comes from Indian guidelines only, so it shows passages, not recommendations.

## Reviewer workflow (Step 3, command line): from guideline to live rule
```
python smartrx_pipeline/step5_build_worklist.py --drug metformin --drug "valproic acid"     # or no args: every drug the seed rules mention
   -> <knowledge root>/08_Reviewer_Worklists/<date>/worklist.html   (read this), worklist.csv, coverage.csv, missing_sources.csv

python smartrx_pipeline/knowledge_review.py template --kind dose_limit                      # columns for the extraction sheet
python smartrx_pipeline/knowledge_review.py submit extractions.csv                          # validate (dry run)
python smartrx_pipeline/knowledge_review.py submit extractions.csv --apply                  # append as draft + cited (inactive)
python smartrx_pipeline/knowledge_review.py list                                            # rows waiting for a second person
python smartrx_pipeline/knowledge_review.py approve --row-id ab12cd34 --reviewer "Dr A" --approver "Dr B"
python smartrx_pipeline/step2_ingest_db.py                                                  # the rule goes live
```
1. **Find.** The worklist shows, per drug and topic (dose, renal, hepatic, pregnancy, contraindication, interaction, stewardship), the guideline sentences that
   mention it: Indian sources first, drug names highlighted, OCR pages and hash-mismatched files flagged. `coverage.csv` shows where the library has *nothing*.
2. **Extract.** A named person copies the wording into a sheet row (kind, subject, severity, message, `source_id`, page, exact quote, their name).
   `submit` rejects: unknown drugs/classes, invalid values, rules the engine cannot evaluate, a quote that is not on that page, OCR or tampered sources,
   duplicates, and **treatment content (clinical rules, antibiotic policy) citing a non-Indian source**.
3. **Approve.** A second person re-reads the page and runs `approve`. It re-verifies the quote and enforces reviewer != approver and approver != extractor.
   AI/system names are refused. Only then is the row `approved` + `verified`.
Source jurisdiction (India / WHO / International / US) comes from `smartrx_data/source_jurisdiction.csv` (reviewable), is stored on `guideline_source`,
and appears on every alert as `source_jurisdiction`.

## Provenance: no clinical advice without a citation
Every rule row has `provenance`: `unsourced` (never loads, not even in shadow mode), `cited` (legacy / label-level citation, active only if
approved, always reported as unverified) or `verified` (source_id from `Source_Log.csv` + page + verbatim quote, extracted by one person and
approved by a different person). The database itself refuses an `approved` row that is `unsourced`. Every alert carries `provenance` and,
for verified rules, `source_ref` (for example `SRC_012, p.34`). `/api/smartrx/health` -> `knowledge_integrity` shows how much is verified.

```
python smartrx_pipeline/validate_knowledge.py --worklist   # CI check; writes unsourced_worklist.csv (what still needs a guideline citation)
```
To source a rule: fill `provenance=verified, source_id, source_page, source_quote, extracted_by, reviewed_by, approved_by, approved_at`
and `status=approved` in its CSV row. `SMARTRX_ALLOW_UNSOURCED=true` is a development/test switch only; never set it in a deployment.

## Guideline index and quote verification (Step 2)
Every registered guideline (148 PDFs, HTML pages and the LactMed archive) is indexed page by page, so a reviewer can find the passage and the system
can prove a citation is real.

```
python smartrx_pipeline/step4_index_guidelines.py          # ~45 s for the whole library; incremental (unchanged files are skipped)
python smartrx_pipeline/step4_index_guidelines.py --ocr    # also OCR pages with no text layer (slow; needs: pip install rapidocr-onnxruntime)
python smartrx_pipeline/search_guidelines.py "metformin eGFR" --exclude-ocr
```
- A rule marked `verified` must cite `source_id` + `source_page` + a verbatim `source_quote`. Ingest checks the quote really appears on that page
  (case, typography and line-break hyphens are ignored; **digits and units must match exactly**). It rejects the rule otherwise, and says which page the wording is on.
- Citations cannot rest on **OCR** pages (OCR can misread digits) or on a document whose **file hash differs from `Source_Log.csv`**.
- Each file's SHA-256 is compared with the register on every run; mismatches are reported and recorded in `smartrx.guideline_document`.
- LactMed is parsed straight from the `.tar.gz` (entities and network access disabled); nothing is extracted to disk.
- If OCR libraries were installed with `pip --target`, point `SMARTRX_OCR_LIBS` at that folder.

## Phase 2 knowledge (interactions, dose limits, pregnancy/lactation, antibiotic policy, formulary)
The CSVs in `smartrx_data/` are the **source of truth**; ingest reloads them. Clinical review = edit the row in the CSV
(`status` -> `approved`, add `reviewed_by` and `reviewed_at` columns) and commit: git is the audit trail.

| File | Content | Shipped status |
|---|---|---|
| `drug_interactions.csv` | 47 curated high-severity pairs (class or substance) | `draft` |
| `interaction_label_candidates.csv` | ~630 mention-level pairs mined from label text; `info` only, quotes the label sentence | `draft` |
| `dose_limits.csv` | adult / child max single, daily, mg/kg/day, doses/week | `draft` |
| `reproductive_risk.csv` | pregnancy / lactation by drug or class | `draft` |
| `antibiotic_policy.csv` | global Reserve-tier list | `draft` |
| `drug_classes.csv` | therapeutic classes used by the above | `draft` |
| `drug_synonyms.csv` | INN/BAN <-> USAN names (paracetamol = acetaminophen) and combination names | n/a |

Nothing marked `draft` reaches prescribers unless `SMARTRX_INCLUDE_DRAFT=true` (shadow mode).
Regenerate label candidates after a GenericMaster refresh: `python smartrx_pipeline/step3_mine_label_interactions.py`.

Hospital-specific data lives in `smartrx.hospital_formulary` and `smartrx.antibiotic_policy (hospital_id = N)`; it is runtime data and is
never touched by ingest. Manage via `GET|PUT /api/smartrx/hospital/formulary`, `DELETE .../formulary/<id>`,
`PUT /api/smartrx/hospital/antibiotic-policy` (write needs `pharmacy.inventory.write`).

Request additions to `/evaluate`: `lactating` (bool), `current_medications` (list of names, max 40). Recent prescriptions in
`pharmacy_prescriptions` (last `SMARTRX_ACTIVE_MED_DAYS`, default 14) are also treated as current: that table has no duration or
frequency, so "current" is a recency heuristic.

Known limits: dose checks apply only to single-ingredient lines with a mass strength (mg/g/mcg) and need the patient's age;
combination products, liquids (mg/5 ml) and bare numbers ("500") are reported as "not checked", never guessed. Hepatic-impairment
rules are not implemented: there is no structured liver-function source.

## Treatment options and liver rules (migration 011)
Two more kinds go through the same submit, cite, two-person-approval workflow. Neither has seed data or a CSV: **a fresh install lists nothing and applies no liver rule until people have cited and approved some**.

- **Treatment option** (diagnosis, optional alternative names and ICD-10, medicine, role: first-line / alternative / add-on / avoid, adults or children, note). Must cite an **Indian** source, like every treatment rule. Doctors see approved options for the diagnosis they type, grouped by role with source and page, labelled "listed in the national guideline, not a prescription". There is no button to add one to a prescription. Matching is by whole words (label, listed alternative names, ICD-10), so "diabetes" alone does not match "Type 2 diabetes mellitus".
- **Reviewer aid**: in *Find in guidelines*, "Medicines named with this" lists medicines that appear in the same sentence as the diagnosis in Indian text (`GET /api/smartrx/guidelines/drug-mentions`). They are candidates with the exact sentence; a mention is not a recommendation (it may say to avoid the medicine), so the reviewer reads the page and chooses the role. Prescribers cannot call it.
- **Liver rule** (medicine, condition: any impairment / moderate or severe / severe / raised enzymes, severity, message). Any registered source may support it, like dose limits. The doctor enters **liver status on the sheet** (none, or Child-Pugh A/B/C; liver enzymes above 3x normal). Nothing is inferred from lab data. If a liver rule exists for a prescribed medicine and status was not entered, the check says so in "rules not evaluated" instead of staying silent.
- Approved rows are stored in `smartrx.treatment_option` / `smartrx.hepatic_rule` and re-applied by every ingest (the tables are emptied and rebuilt only from approvals).

## Tests
`python -m pytest tests/test_smartrx_api.py` — pure tests always run; database tests skip unless the knowledge is loaded.
