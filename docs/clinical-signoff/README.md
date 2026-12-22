# SmartRx clinician sign-off pack

Written for: the clinicians and the governance owner who must approve SmartRx before it is used on real patients.

Three jobs only a clinician can do. Software can't do them, and the system is designed so that it won't pretend to.

| # | Job | File | Who |
|---|-----|------|-----|
| 1 | Enter and approve guideline treatment options | `01_treatment_options_worksheet.csv`, steps below | One clinician enters, a **different** clinician approves |
| 2 | Label the three open evaluation cases | `02_case_labelling_sheet.md` | A senior clinician |
| 3 | Decide whether SmartRx is safe to switch on | `03_governance_signoff_checklist.md` | The governance owner (with the clinical lead) |

## Job 1: how to enter treatment options

Until a treatment option is approved, "Suggest Rx" lists nothing and no medicine can be called "recommended". That is deliberate.

1. Open the SmartRx admin screen. Use **Find in guidelines** to locate the page, then **Submit a rule** and choose the kind **treatment_option**. A second person approves it under **Approvals**.
2. For each row of the worksheet, pick a guideline from `suggested_sources_already_loaded` (all are already indexed in the system) and find the page that lists the medicine for that diagnosis.
3. Fill in: `drug`, `role`, `applies_to`, a short `note_for_doctor`, `source_id`, `source_page`, and `source_quote`.
4. `source_quote` must be the **exact words** on that page. The system checks the quote against the indexed text of that page and refuses a quote it cannot find. It also refuses scanned (OCR) pages, so if a document is marked `partial`, pick a page the check accepts.
5. Submit. A **different** person then opens it under **Approvals**, reads the page, and approves or rejects it. You cannot approve your own submission.
6. Only Indian national sources are accepted for treatment content.

Rules for the clinician:
- Enter only what the cited page says. Do not add a medicine from memory. If a page doesn't list one, leave the row empty.
- Use `avoid` for a medicine the guideline says not to use.
- No doses are entered here. The list is reference; the doctor writes the dose.
- The worksheet's diagnoses are a starting list drawn from the diagnoses the app already recognises. Add, remove or reorder them as the hospital's case mix requires. The ICD-10 codes are suggestions: please check them.

## Job 2 and 3
See the two files named in the table. When done, tell the developer: the evaluation set is updated and re-run, and the sign-off is recorded.
