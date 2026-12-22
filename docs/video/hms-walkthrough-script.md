# HospAI EHMS — Video Walkthrough Script

**Length:** about 18 minutes, 14 chapters. **Format:** each chapter has a SCREEN line (what to show) and a SAY line (what to read). Read at a calm pace; the timings assume about 140 words a minute.

## Before you record (read this first)

- **Do not record on the live app.** Anything you register or type there is real data in the live database. Record on the throwaway test stack, or a training copy, with made-up patients. Use a fresh patient (for example "Demo Patient") and delete it after.
- Keep one patient across the whole video so the story flows: register at reception, queue, nurse vitals, doctor consultation, lab, pharmacy, bill, discharge.
- Hide the browser address bar and any live link. Do not show passwords, the Cloudflare link or the admin credentials.
- Say only what the screen shows. Skip any module you have not opened yourself that day.

**The story to tell:** *Meera, 52, walks in with weakness, dizziness and thirst. She has diabetes and high blood pressure, and she reacted to Amoxicillin ten years ago.* That last fact is what makes the SmartRx chapter land.

---

## 1. Opening and login (0:45)

**SCREEN:** Login page, then the Dashboard.
**SAY:**
"This is HospAI, a hospital management system that runs a patient's whole journey in one place: reception, outpatient, emergency, inpatient, ICU, laboratory, radiology, pharmacy, billing, insurance, HR, and an AI layer on top. Each staff member signs in with their own account, and sees only the modules their role allows. I will follow one patient from the front desk to discharge, and then show the AI tools."

## 2. Dashboard (0:45)

**SCREEN:** Dashboard cards and charts.
**SAY:**
"The dashboard is the hospital at a glance: patients today, the queue, beds, and what needs attention. Every card opens the module behind it, so a manager can go from a number to the people behind it in one click. There is also a command palette for jumping straight to any screen by typing its name."

## 3. Reception: search, registration, registry, appointments (1:30)

**SCREEN:** Reception menu: Patient Search, Registration, Registry, Appointments, Patient Messages.
**SAY:**
"Reception starts with Patient Search. Type a name, phone number or UHID, and the system finds the person before anyone creates a duplicate. A new patient goes through Registration: demographics, contact, and the details a clinician needs later. The Registry lists every registered patient. Appointments lets the desk book a doctor and a time, and Patient Messages keeps communication with patients inside the record."
**SCREEN:** Register "Demo Patient", then book an appointment.
**SAY:**
"I have registered our patient and booked her with a doctor. The system now knows who she is, and she appears in the outpatient queue."

## 4. Outpatient department: OP Management, Live Queue, Nurse Station (2:00)

**SCREEN:** OP Management, then Live Queue Board, then Nurse Station.
**SAY:**
"OP Management is the outpatient desk. It tracks each visit from arrival to consultation to payment. The Live Queue Board shows who is waiting, who is with a doctor, and for how long, so the front desk and doctors see the same line."
"At the Nurse Station, the nurse records vitals: blood pressure, pulse, temperature, weight. The moment they are saved, they appear on the doctor's screen. The doctor does not retype them, and nothing is guessed."
**SCREEN:** Enter vitals, then switch to the doctor view.
**SAY:**
"Notice the doctor already sees the vitals and the reason for the visit. Doctor availability is also checked here: a patient can only be assigned to a doctor who is logged in, on duty and not on leave."
**SCREEN (brief):** OPD Minor Procedures.
**SAY:** "Small procedures done in the outpatient department are recorded here and billed with the visit."

## 5. Doctor Workspace: consultation (2:30)

**SCREEN:** Doctor Workspace, open the patient, show the consultation note.
**SAY:**
"This is the Doctor Workspace. The doctor opens the patient and sees the complaint, the vitals, the history and any reports in one view. The consultation can be typed, dictated, or recorded as a conversation. The system turns the conversation into a structured note: symptoms present, symptoms denied, history, examination, assessment, and advice."
**SCREEN:** Show a short transcript, then the note.
**SAY:**
"It understands who is speaking, and it understands negatives. If the patient says she has not had fever, fever is recorded as absent, not as a symptom. A rash from ten years ago goes into history, not into today's complaint. Everything in the note can be corrected by the doctor, and it is always rebuilt from the conversation, so the note can never drift away from what was actually said."
**SAY:**
"Follow-up questions are suggested from what is missing, and warning signs are asked first."

## 6. The prescription and SmartRx medication safety (3:00)

**SCREEN:** Prescription Sheet, type the prescription, then Review & Send.
**SAY:**
"The doctor writes the prescription as free text, a photo, or a handwritten sheet. The system reads the medicines, doses, frequencies and durations. A frequency like 'every six hours' becomes four doses a day, and the quantity for pharmacy is worked out from it."
**SCREEN:** The Clinical Safety Check and the red banner.
**SAY:**
"This is SmartRx, the medication safety check. It is a rules engine, and it uses only rules that a clinician has approved. Here the patient said in the room that she got a rash after Amoxicillin. SmartRx shows that as a reported reaction and asks the doctor to record it as an allergy. Once recorded, Amoxicillin raises a critical alert."
"If the age or weight said in the conversation does not match the record, the screen says so, and the doctor must confirm it is the right patient before medicines can be sent."
**SCREEN:** The 'Still unknown' list.
**SAY:**
"It also lists what is still unknown, in three tiers: critical, relevant and additional. It never asks for something that is already on record."
**SCREEN:** Acknowledge a critical alert with a reason.
**SAY:**
"A critical alert must be acknowledged with a written reason before the prescription can be sent, and the server checks this again on its own. Every override, swap and removal is written to an audit trail."

## 7. AI Review (1:30)

**SCREEN:** Review & Send, the 'Review with AI' button, then the Review summary.
**SAY:**
"When the doctor asks for it, an AI model reviews the whole case. It receives the patient's data together with the rules engine's findings and the reference evidence. The result is one written summary with the key points highlighted: critical findings in red, cautions in amber, well-supported prescribing in green."
"Three rules protect the doctor. The AI is advisory: it cannot clear, block or change a prescription. Praise appears only where an approved guideline entry backs it. And the engine's findings always come first. The detail by medicine, with its evidence, is folded underneath."

## 8. Laboratory and Radiology (1:30)

**SCREEN:** Lab Dashboard, Lab Orders Directory, Lab Workbench, Lab Reports.
**SAY:**
"Investigations ordered in the consultation arrive in the laboratory. The Lab Dashboard shows the workload, the Orders Directory lists every order, and the Workbench is where results are entered and verified. Finished results go to Lab Reports, and they are visible to the doctor. Inventory, quality and configuration sit in their own screens."
**SCREEN:** Radiology: Worklist, Scanning Operations, Reporting Workspace, Finalized Reports.
**SAY:**
"Radiology follows the same pattern: the examination worklist, the scanning operations, a reporting workspace for the radiologist, and finalized reports that flow back to the doctor."

## 9. Pharmacy (1:30)

**SCREEN:** Pharmacy: Doctor Prescriptions, Dispensing & Billing.
**SAY:**
"The prescription reaches the pharmacy as soon as the doctor sends it. The pharmacist sees what was ordered, and the safety result that came with it. Dispensing checks stock by batch, and billing happens at the same screen."
**SCREEN:** Medicine Catalog, Expiry & Low Stock, GRN, Returns, Audit Log.
**SAY:**
"Behind that is a full pharmacy back office: the medicine catalog with batches, suppliers, stock entry from supplier invoices, patient returns and refunds, supplier returns, expiry and low-stock alerts, write-offs, a stock movement ledger, analytics, and an audit log."

## 10. Emergency, Inpatient and ICU (2:00)

**SCREEN:** Triage, ED Track Board.
**SAY:**
"Emergency patients are triaged by urgency and tracked on the ED board from arrival to disposition. Charges accrue automatically for the bed and the care."
**SCREEN:** Bed Board, Bed Management, Admissions, Ward Nursing.
**SAY:**
"When a patient needs admission, the Bed Board and Bed Management show which beds are free. Admissions records the stay, and Ward Nursing is where the nurses chart care, medicines and observations."
**SCREEN:** ICU screens (MICU, SICU, CCU, and the others).
**SAY:**
"Critical care has its own units: medical, surgical, cardiac, neuro and paediatric ICU, each with its own board."
**SCREEN:** Surgery, then Discharge and Readmission.
**SAY:**
"Surgery manages theatre cases, transfer to ward, and the surgical discharge. At discharge the summary is compiled from the stay, and the Readmission screen watches for patients who return."

## 11. Billing and Insurance (2:00)

**SCREEN:** Billing Dashboard, OP Billing, IP Billing, Emergency Billing, Unified Patient Bill.
**SAY:**
"Billing has a counter for each setting: outpatient, inpatient, emergency and investigations. The Unified Patient Bill brings every charge for one patient into one bill, and Payment History and Revenue & Dues give finance the whole picture."
**SCREEN:** Insurance Command Dashboard, Eligibility, Pre-Authorization, Claims, Email Hub, Settlement.
**SAY:**
"For insured patients, the Insurance module takes over: checking eligibility, requesting pre-authorization, raising claims, handling queries and denials, reading the insurer's emails in one hub, and reconciling the settlement. Payment gaps and reports show where money is stuck."

## 12. HR and Staff (1:00)

**SCREEN:** HR & Staff: Employees Master, Attendance, Duty Roster, Leave, Payroll.
**SAY:**
"The same system runs the people who run the hospital: the employee master, attendance and biometric punches, the duty roster, leave requests and approvals, and payroll with payslips. There is also recruitment, training, appraisals, and statutory reports. This duty and leave information feeds back into the clinical side, which is how the system knows which doctors are actually available."

## 13. Hosp AI tools (1:30)

**SCREEN:** Hosp AI menu.
**SAY:**
"The Hosp AI section collects the intelligence tools. Keppler OCR reads scanned documents into structured data. Symptom AI helps screen a patient's symptoms. Clinical Summaries produces readable summaries of long records. PatientReach AI finds patients by plain-language criteria, and Patient 360 pulls everything about one patient onto a single page."
**SAY:**
"All of these assist staff. They do not make clinical decisions."

## 14. Administration, security and close (1:00)

**SCREEN:** Administration, the audit log, then back to the Dashboard.
**SAY:**
"Administration manages users, roles, doctors and departments. Access is by role, every sensitive action is logged, and patient identity details are never sent to the AI model. That is the full journey: one patient, one record, from registration to discharge, with safety checks and AI support built into the doctor's workflow. Thank you for watching."

---

## Optional extras

- **30-second teaser:** use the opening line, the SmartRx allergy moment (chapter 6), and the AI summary (chapter 7).
- **Subtitles:** the SAY lines can be used as captions as they are.
- **Chapter markers for the upload:** 0:00 Intro, 0:45 Dashboard, 1:30 Reception, 3:00 Outpatient, 5:00 Doctor, 7:30 SmartRx, 10:30 AI Review, 12:00 Lab and Radiology, 13:30 Pharmacy, 15:00 Emergency/IP/ICU, 17:00 Billing and Insurance, 19:00 HR, 20:00 AI tools, 21:30 Admin. (Times add up to more than 18 minutes if every chapter runs full length; trim chapters 9–12 to stay near 18.)
