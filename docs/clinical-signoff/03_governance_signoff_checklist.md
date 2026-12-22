# SmartRx governance sign-off checklist

For: the governance owner and the clinical lead. Passing the automated tests is not a safety decision, and nothing here is ticked by software.

Do not switch SmartRx on for real patients until every box is ticked, or the reason it is not ticked is written down and accepted.

## A. Clinical content
- [ ] Treatment options for the priority diagnoses are entered and approved by a second clinician (worksheet 01). Number approved: ____
- [ ] Each approved row was spot-checked against the cited page by someone who did not enter it.
- [ ] The existing rules (dose limits, interactions, pregnancy, antibiotic policy) have a named clinical owner and a review date.
- [ ] The three open evaluation cases are labelled (sheet 02) and the evaluation was re-run.
- [ ] A clinician read at least 30 real AI reviews (de-identified, from the live model) and recorded any wrong or unsafe wording: ____ of ____ were wrong.

## B. What the system will and won't do
- [ ] The team understands: the rules engine decides; the AI only explains and asks questions.
- [ ] The team understands: "no alert" is not "safe". The screen says "Not assessed" or "not a clearance" unless an approved treatment option recommends the medicine.
- [ ] Doctors know a patient with no recorded allergy status is shown as "not confirmed", never as "no allergies".
- [ ] Doctors know they must write the dose, frequency and duration themselves. The system fills in none.

## C. When things fail
- [ ] If the AI model is down, the doctor still sees the rules engine's findings. Tested on: ____
- [ ] If the guideline database is down, Suggest Rx says so and suggests nothing. Tested on: ____
- [ ] Who is called when SmartRx is unavailable at night: ______________
- [ ] The doctor's override of a critical alert is audited, and someone reviews the overrides monthly: ______________

## D. Privacy and operations
- [ ] Patient names, UHID, phone and email are not sent to the AI model (verified by a developer, date ____).
- [ ] The AI model runs inside the hospital network.
- [ ] Review sessions are deleted after the retention period set by the hospital: ____ days.
- [ ] A scheduler (celery-beat) runs exactly once, so stuck reviews are cleaned up.
- [ ] Backups of the database include the SmartRx tables.

## E. Decision
- [ ] Approved for: [ ] pilot with named doctors  [ ] full use  [ ] not approved
- Conditions or limits: ______________________________________________

Clinical lead: ______________ Date: ________
Governance owner: ______________ Date: ________
