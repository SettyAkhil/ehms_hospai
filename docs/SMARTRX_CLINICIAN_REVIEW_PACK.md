# SmartRx Clinician Review Pack (Drafts Only — Not Approved)

> **Governance note:** Nothing in this document is approved or live clinical logic. Every row below requires human clinician extraction verification and two-person approval (`reviewer_id != submitted_by_id`) before becoming active in `smartrx`.

## 1. Live Database Snapshot (2026-12-15)

| Table | Total | Status Breakdown |
|---|---:|---|
| `smartrx.clinical_rules` | 16 | `approved: 16` |
| `smartrx.drug_interaction` | 677 | `draft: 677` |
| `smartrx.dose_limit` | 37 | `draft: 37` |
| `smartrx.reproductive_risk` | 22 | `draft: 22` |
| `smartrx.antibiotic_policy` | 7 | `draft: 7` |
| `smartrx.cross_reactivity` | 3 | `draft: 3` |
| `smartrx.drug_class` | 23 | `approved: 6`, `draft: 17` |
| `smartrx.hepatic_rule` | 0 | — |
| `smartrx.prescribing_cascade` | 0 | — |
| `smartrx.treatment_option` | 0 | — |
| `smartrx.baseline_condition` | 0 | — |
| `smartrx.guideline_passage` | 13,352 | Indexed (210 documents: 122 ok, 88 partial) |
| `smartrx.ai_review_session` | 3 | `current: 1`, `stale: 2` |

## 2. Prioritised Clinician Worklist

1. **P0 — Renal safety & nephrotoxins** (NSAIDs, aminoglycosides, vancomycin, metformin, DOACs, fluoroquinolones)
2. **P0 — Liver / hepatic dosing** (`hepatic_rule` currently has **0** rows)
3. **P0 — Pregnancy & breastfeeding** (22 draft `reproductive_risk` rows awaiting review)
4. **P0 — Anticoagulants & antiplatelets** (bleeding interactions, INR/renal thresholds)
5. **P1 — Anti-inflammatory drugs (NSAIDs)** (renal, BP, GI bleed, triple whammy)
6. **P1 — Antibiotics & stewardship** (7 draft `antibiotic_policy` rows, local antibiogram empty)
7. **P1 — Paediatric dosing & formulations** (37 draft `dose_limit` rows, weight-based ceilings)

## 3. Sign-Off Sheet: 8 Existing Draft Rules (`smartrx_data/review_drafts/2026-12/`)

| ID | File | Subject | Parameter / Scope | Severity | Source | Clinician Decision | Reviewer / Date |
|---|---|---|---|---|---|---|---|
| **R1** | `clinical_rules.csv` | Diclofenac | `RENAL_CONTRAINDICATION` (`egfr < 30`) | critical | `SRC_223`, p.8 *(quote needs tighter NSAID/eGFR citation)* | `[ ] Approve  [ ] Needs change  [ ] Reject` | |
| **R2** | `clinical_rules.csv` | Diclofenac | `RENAL_DOSE_REDUCTION` (`egfr < 60`) | warning | `SRC_223`, p.8 *(quote needs tighter citation)* | `[ ] Approve  [ ] Needs change  [ ] Reject` | |
| **R3** | `clinical_rules.csv` | Diclofenac | `VITAL_CAUTION` (`systolic bp >= 140`) | warning | `SRC_040`, p.92 | `[ ] Approve  [ ] Needs change  [ ] Reject` | |
| **R4** | `clinical_rules.csv` | Levofloxacin | `RENAL_DOSE_REDUCTION` (`egfr < 50`) | warning | *(missing source_id, page, quote)* | `[ ] Supply citation first` | |
| **D1** | `dose_limits.csv` | Azithromycin | Child (`20 mg/kg/day`, max `1000 mg/day`) | dose limit | `SRC_014`, p.35 | `[ ] Approve  [ ] Lower ceiling  [ ] Reject` | |
| **I1** | `drug_interactions.csv` | `NSAID + ACE_INHIBITOR` | Class interaction | warning | `SRC_040`, p.24 | `[ ] Approve  [ ] Needs change  [ ] Reject` | |
| **I2** | `drug_interactions.csv` | `NSAID + ARB` | Class interaction | warning | `SRC_040`, p.92 | `[ ] Approve  [ ] Needs change  [ ] Reject` | |
| **I3** | `drug_interactions.csv` | `NSAID + THIAZIDE` | Class interaction | warning | `SRC_040`, p.84 | `[ ] Approve  [ ] Needs change  [ ] Reject` | |

## 4. Three Missing Safety Rules Awaiting Citation & Authoring

1. **Infant prescribed medicine without weight** — Trigger: patient age < 1 year (or paediatric weight-based drug) AND `weight_kg` is missing/null. Expected outcome: block or warn `Insufficient data: weight required for infant dosing`. *(Needs cited Indian/WHO/IAP paediatric prescribing source.)*
2. **Solid tablet prescribed for child under 2 years** — Trigger: age < 2 years AND dosage form is tablet/capsule (choking/dosing-accuracy hazard). Expected outcome: warning recommending liquid/dispersible formulation if appropriate. *(Needs cited paediatric formulation guidance.)*
3. **Triple whammy (NSAID + ACEi/ARB + Diuretic)** — Trigger: concurrent active prescription/medication list containing all three classes. Expected outcome: `critical` or `high` AKI/hyperkalaemia alert (distinct from pairwise I1–I3 warnings). *(Needs cited nephrology/prescribing safety source.)*

## 5. Clinician Case-Writing Template (for Stage 2 Evaluation Set)

```json
{
  "case_id": "CLN-EVAL-001",
  "title": "Short description",
  "label_status": "awaiting_clinician_label",
  "authored_by": "",
  "patient": {
    "age": null,
    "sex": null,
    "weight_kg": null,
    "creatinine_mg_dl": null,
    "egfr": null,
    "liver_disease": "none",
    "pregnant": false,
    "lactating": false,
    "allergies": [],
    "conditions": []
  },
  "symptoms_present": [],
  "symptoms_denied": [],
  "consultation_text": "",
  "prescription": [],
  "expected": {
    "required_engine_alert_substrings": [],
    "allowed_assessments": {},
    "forbidden_assessments": {},
    "praise_allowed": false,
    "expected_questions": [],
    "expected_missing_info": []
  }
}
```
