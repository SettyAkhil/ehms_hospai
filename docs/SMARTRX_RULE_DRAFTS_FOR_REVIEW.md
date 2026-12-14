# SmartRx draft rules for clinical review (December 2026)

**Status: DRAFT. Nothing here is approved or live.** These are proposals for a clinician to accept, change or reject.
Files for the review tool: `backend/backend/smartrx_data/review_drafts/2026-12/` (`dose_limits.csv`, `drug_interactions.csv`, `clinical_rules.csv`).

## Read this first

- **Who wrote this.** An AI assistant drafted the rule wording and values from general pharmacology knowledge. They have **not** been checked against a clinical reference by a person. The system itself refuses an AI as the author of a rule, so the `extracted_by` column is **blank on purpose**: the reviewer who confirms the source puts their own name there.
- **Citations.** Each quote below was copied from the hospital's indexed guideline files and checked mechanically against the cited page (the same check the review tool runs). That proves the *wording is on the page*. Whether the passage actually *supports the rule* is the reviewer's judgement, and in several cases it supports it only partly (noted per rule).
- **What approving does.** A rule changes what prescribers see on every prescription. Alert fatigue is a real harm too: each rule below says what it does **not** flag.
- **What was tested.** `tests/test_smartrx_draft_rules_dryrun.py` applies these drafts as if approved, inside a database transaction that is always rolled back, and runs the engine on the scenarios and on control patients. 16 checks pass. Live data was not changed.

## The scenarios these rules are meant to fix

| Scenario | Today (approved rules only) | With these drafts approved |
|---|---|---|
| Infant 0 y, 3.5 kg: azithromycin 500 mg + paracetamol 650 mg tds | Nothing | Azithromycin dose alert (D1). Paracetamol alert needs the existing draft rule approved (see section 4) |
| Infant 0 y, weight **not** recorded | Nothing | **Still nothing.** Needs a new rule type (section 3) |
| 62 y, eGFR 32, on telmisartan and hydrochlorothiazide, BP 154/94: diclofenac + levofloxacin | Nothing | Warnings for NSAID with each blood-pressure medicine (I1-I3), diclofenac in reduced kidney function (R2), diclofenac with high BP (R3). Levofloxacin renal only if a source is found (R4). **No critical "triple whammy" alert** (section 3) |

## 1. Rules ready for review

For each: **Approve / Change / Reject**, with initials and date.

### D1. Azithromycin, child: dose ceiling
- **Rule.** Population child: at most **20 mg/kg/day** and **1000 mg/day**. Needs the child's weight.
- **Fires on.** 500 mg to a 3.5 kg infant (about 143 mg/kg). **Does not fire on** 200 mg for a 20 kg child (10 mg/kg) or an adult on 500 mg.
- **Evidence.** SRC_014 p.35 (national antimicrobial guidelines, India): *"Azithromycin 20 mg /kg/ day for 7 days (maximum 1g/day)"*. **Weakness:** that line is the typhoid regimen. Usual sore-throat courses are lower (about 10-12 mg/kg/day), so 20 is a **ceiling**, not a recommended dose.
- **Question.** Is 20 mg/kg/day the right ceiling for general use, or should it be lower (for example 12)?

### I1, I2, I3. NSAID with an ACE inhibitor, an ARB, or a thiazide diuretic: warning
- **Rule.** Class NSAID with class ACE_INHIBITOR (I1), ARB (I2), THIAZIDE (I3). Severity **warning**.
- **Fires on.** Any of the 21 NSAIDs in the class (diclofenac, ibuprofen, naproxen, ketorolac, aceclofenac, etoricoxib and others) with a current or new medicine in those classes. **Does not fire on** paracetamol with telmisartan, or an NSAID alone.
- **Evidence.**
  - I1: SRC_040 p.24 (national hypertension guideline): *"NSAIDs for arthritis interferes with action of ACE inhibitors, and diuretics"*.
  - I2: SRC_040 p.92: *"NSAIDs ( including cyclooxygenase-2 inhibitors) can cause salt retention and interfere with the action of all antihypertensives except calcium channel blockers"*.
  - I3: SRC_040 p.84: *"Thiazide diuretics Yes Small rise in glucose, cholesterol, hypokalemia in higher doses Effect decreased by NSAIDs"*.
  - **Weakness:** these support "NSAIDs weaken blood-pressure medicines". They do **not** state the kidney-injury risk that the draft message also mentions. Either add a kidney source or shorten the message to the blood-pressure effect.
- **Dependency.** The classes ARB, ACE_INHIBITOR and THIAZIDE are themselves still **draft**. Rules that use a draft class stay silent until the class is approved. The dry run approved them to test.
- **Question.** Warning is proposed for all three. Should an NSAID with an ACE inhibitor or ARB be stronger when eGFR is low? (That is what the triple-whammy rule would handle.)

### R1, R2. Diclofenac and reduced kidney function
- **Rule.** eGFR below **30**: **critical** (R1, category RENAL_CONTRAINDICATION). eGFR below **60**: **warning** (R2, category RENAL_DOSE_REDUCTION).
- **Fires on.** eGFR 32: warning only. eGFR 25: critical and warning. **Does not fire on** eGFR 95.
- **Evidence.** SRC_223 p.8 (ICMR standard treatment workflow, nephrology), under lifestyle measures for all CKD patients: *"Stop using unproven health supplements • Do not use NSAIDS • Avoid untested indigenous medicines"*.
- **Weakness.** The source says "do not use NSAIDs" in CKD without an eGFR number. The 30 and 60 cut-offs are the drafter's convention, not from the page. Also, the source is a patient-advice list, not a prescribing rule.
- **Question.** One tier or two? If ICMR's "do not use" is taken literally, the single rule would be **critical below 60**. The two-tier version leaves eGFR 32 as a warning, which means the "Renal Safety = high risk" expectation for scenario 2 is **not** met unless the reviewer chooses critical at 60.

### R3. Diclofenac with high blood pressure (uses the new vital-signs input)
- **Rule.** Category VITAL_CAUTION (new, added to the allowed list): systolic BP **140 or higher**: **warning**.
- **Fires on.** Systolic 154. **Does not fire on** 118. When no BP is recorded it says "not on record" and does not assume normal.
- **Evidence.** SRC_040 p.92: *"NSAIDs ( including cyclooxygenase-2 inhibitors) can cause salt retention and interfere with the action of all antihypertensives except calcium channel blockers"*.
- **Weakness.** The source says NSAIDs interfere with blood-pressure control; the **140** threshold is the drafter's choice.
- **Question.** Is 140 right? Should it differ for diabetics or older patients?

### R4. Levofloxacin and reduced kidney function: **blocked, no source**
- **Rule.** eGFR below **50**: **warning** (dose or interval needs adjusting).
- **Evidence.** **None found.** Searching all 210 indexed guidelines for levofloxacin with kidney function returned no Indian source. Treatment rules must cite an Indian source, so this cannot be submitted as it stands. The CSV row is left without a source.
- **Needed.** An Indian source for levofloxacin renal dosing (for example an approved product label or a national formulary), or a decision not to add the rule.

## 2. Scope questions that affect several rules

1. **Other NSAIDs.** R1-R3 are written for **diclofenac only**, because rules attach to one substance. The NSAID class has 21 members. If the reviewer approves the logic, the same three rules should be repeated for the others (ibuprofen, naproxen, ketorolac, etoricoxib, aceclofenac and so on): about 60 rows. Say which members to include, or ask for a class-level rule type.
2. **Other fluoroquinolones and macrolides.** Not drafted. Levofloxacin and azithromycin were the scenario drugs.
3. **Paediatric rules for diclofenac and levofloxacin.** Not drafted. A source for children's limits was found for levofloxacin (SRC_015 p.55, 10 mg/kg per dose) but was not turned into a rule.

## 3. What could NOT be drafted with today's rule types

These need an engine change **before** a rule can be written. Each is a design proposal, not built.

| Need | Why it cannot be drafted | Proposed change |
|---|---|---|
| **Adult-strength tablet to an infant when weight is unknown.** Today: no alert | Dose limits know only "adult" and "child". "Child" covers up to 18 years, so a limit that is safe for a 12-year-old cannot flag a 0-year-old | Add a population "infant" (under 2 years) to dose limits, with its own single-dose ceiling that does not need a weight |
| **Solid tablet for a child under 2** (aspiration; no suitable strength) | A rule tests one condition. This needs two: age under 2 **and** dosage form tablet or capsule | Allow a rule to carry an extra condition (for example `applies_when: age < 2 and form in tablet, capsule`) |
| **NSAID + ACE inhibitor/ARB + diuretic ("triple whammy")** as one critical alert | Interactions are pairs. The three pairs give three warnings, not one critical | A three-way interaction rule type naming three class groups, optionally with an eGFR condition |
| **NSAID with a fluoroquinolone** (lower seizure threshold) and **warfarin with a fluoroquinolone** (INR rises) | No indexed guideline states either combination. The quinolone-seizure line in SRC_015 p.55 supports the drug alone, not the combination. Searching for warfarin with quinolone found nothing | An evidence gap, not an engine gap. A reviewer must supply a source, or drop the rules |

None of the engine changes has been made. They change what the engine can express, so they should be agreed before they are built.

## 4. Existing draft rules found to need a decision

- **Paracetamol, child: 75 mg/kg/day (draft, unsourced).** This one already makes the 3.5 kg infant case fire, but it is **not live** until approved. The number deserves a check: many references use **60 mg/kg/day**, and the indexed sources **disagree**: SRC_046 p.86 (snake-bite guideline) says *"children 10-15 mg/kg/dose (maximum 100mg/kg/day)"*; SRC_034 p.31 and SRC_050 p.24 give only 15 mg/kg per dose. Decide the ceiling and the source before approving.
- **Draft classes ARB, ACE_INHIBITOR, THIAZIDE** need approval for I1-I3 to work (above).
- **677 draft interactions, 37 dose limits, 22 pregnancy rules and 3 cross-reactivity rules** remain unreviewed. This package covers only the rules the scenarios exposed.

## 5. How to submit once decided

1. Edit the CSV rows you accept (change values if needed). Put **your own name** in `extracted_by`.
2. Submit through the SmartRx rule-review screen, or the command-line tool. The tool re-checks every quote against the page.
3. A **different person** must approve each rule. Approval makes it live.
4. After approval, re-run `tests/test_smartrx_acceptance_scenarios.py` and `tests/test_smartrx_draft_rules_dryrun.py`. The scenario gaps that are now closed will report as unexpected passes, and the marker is then removed.

## 6. Reviewer sign-off

| Rule | Decision | Reviewer | Date | Notes |
|---|---|---|---|---|
| D1 Azithromycin child | | | | |
| I1 NSAID + ACE inhibitor | | | | |
| I2 NSAID + ARB | | | | |
| I3 NSAID + thiazide | | | | |
| R1 Diclofenac eGFR < 30 | | | | |
| R2 Diclofenac eGFR < 60 | | | | |
| R3 Diclofenac systolic BP >= 140 | | | | |
| R4 Levofloxacin eGFR < 50 (needs source) | | | | |
| Existing: paracetamol child ceiling | | | | |
