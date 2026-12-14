# Doctor Prescription: how it works and the UI plan

Status key used below: **[Built]** exists in the code today. **[Proposed]** is a suggestion, not decided or built.

Where it lives: `frontend/src/components/doctor/DoctorPortal.tsx` (the workspace and the sheet), `frontend/src/services/consultationDispatch.ts` (sending), `frontend/src/components/doctor/smartrx/` (safety checks), `frontend/src/components/PharmacyModule/pages/PrescriptionQueue.tsx` and `Dispensing.tsx` (pharmacy side).

---

## 1. The idea in one paragraph

A doctor writes **one prescription sheet** per consultation. The sheet is a single free-text page that holds the diagnosis, the medicines, the investigations and the advice. The system reads that sheet and **splits it into two halves**: medicines go to the **Pharmacy** and investigations go to **Lab or Radiology via billing**. The doctor checks what the system understood, passes a **medication safety check**, and sends. Each half is sent independently and only once. Everything is audited.

The doctor never has to fill in drug forms. They write the way they write on paper. Auto-correction (section 6) cleans up typing mistakes as they go.

---

## 2. End-to-end flow

```
Patient in queue
      |
      v
 1. Patient History & Vitals        read allergies, history, vitals
      |
      v
 2. Consultation & Notes            complaint, examination, voice note (history only)
      |
      v
 3. Prescription Sheet              type it | write it | upload it   <-- auto-correct works here
      |   Digitise the sheet
      v
 4. Review & Send                   doctor checks what was understood, fixes it
      |   Clinical Safety Check (critical alerts must be acknowledged)
      |
      +--> Medicines -----> Pharmacy queue --> verify --> prepare --> dispense
      |
      +--> Investigations -> Lab billing (reception bills first) --> Lab
      |                  \-> Radiology (scans routed by test type)
      v
 5. Unified Timeline                everything that happened in this visit
```

The five steps are the numbered bar across the top of the doctor workspace.

---

## 3. Screen plan

### 3.1 Doctor Workspace layout [Built]

```
+-----------------------------------------------------------------------------+
| Dr. <name> · <department> · Room        Waiting | In room | Unclaimed | Seen |
+-------------------+---------------------------------------------------------+
| PATIENT QUEUE     | <patient header: name, UMR, OP no, age/sex, vitals chips>|
|  search           |                                  [ Start Consultation ]  |
|  [All|Waiting|    | (1) History -- (2) Consult -- (3) Rx Sheet -- (4) Review |
|   In room|Done]   |                                       -- (5) Timeline    |
|                   +---------------------------------------------------------+
|  patient card     |   step content (see 3.2 to 3.4)                          |
|  patient card     |                                                         |
+-------------------+---------------------------------------------------------+
```

- Left: the doctor's live queue with status filters. Waiting time is shown per patient.
- Top right of the patient header: **Start Consultation** (moves the patient from Waiting to In Progress).
- Step bar: completed steps show a tick; the current step is filled.

### 3.2 Step 3: Prescription Sheet [Built]

```
+--------------------------------------------------+ +-----------------------+
| Prescription Sheet               [ AI Suggest Rx ]| | Clinical Safety Check |
| <patient> · age/sex · UMR · Dr.                   | | National Guidelines   |
|                                                   | +-----------------------+
| [ Type it ] [ Write it ] [ Upload it ]            | | Parsed Rx & Labs      |
|                                                   | |  Medicines   (n)      |
| Add Lab / Investigation [____________] [+ Add Lab]| |  Investigations (n)   |
| ORDER SETS: URI | T2 Diabetes | Hypertension | GE | |                       |
|                                                   | | [Digitise the sheet]  |
| +-----------------------------------------------+ | | [Review & send ->]    |
| | Diagnosis: ...                                | | | [Digitise & send both]|
| | Rx:                                           | | | [Clear sheet]         |
| |   Paracetamol 650mg TDS 5 days                | | +-----------------------+
| | Investigations:                               | | When you send this:   |
| |   Complete Blood Count (CBC)                  | |  Medicines -> Pharmacy|
| | Advice: ...                                   | |  Labs -> billing->Lab |
| +-----------------------------------------------+ | +-----------------------+
+--------------------------------------------------+
```

Three ways to produce the sheet:

| Mode | What the doctor does | What happens next |
|---|---|---|
| **Type it** | Types in the sheet, or taps an **order set** (a ready template such as Acute URI, T2 Diabetes Review, Essential Hypertension, Acute Gastroenteritis) and edits it | The text is digitised on request |
| **Write it** | Writes with a pen or stylus on a whiteboard | The drawing is saved as an image and digitised |
| **Upload it** | Uploads a photo, scan or PDF of a paper prescription | Digitised immediately on upload; errors are shown, never swallowed |

Extras on this screen:
- **AI Suggest Rx**: suggests medicines from the diagnosis, symptoms and national guidelines. It only suggests; nothing is added without the doctor.
- **Add Lab / Investigation**: a quick box to add a test without writing it in the sheet.
- **Parsed Prescription & Labs** (right): live view of what the system has recognised so far. It is empty ("Nothing recognised yet") until the sheet is digitised.
- **Clinical Safety Check** and **National Guidelines** open in a side drawer, so the sheet stays uncluttered.

Action buttons:
- **Digitise the sheet**: read the sheet into medicines and investigations.
- **Review & send**: go to step 4.
- **Digitise & send both**: digitise and send medicines and investigations in one click.
- **Clear sheet**.

### 3.3 Step 4: Review & Send [Built]

The doctor sees what the system understood, in two lists:

- **Medicines** (green, "Pharmacy"): name, strength, dose, frequency, duration, route, instructions, quantity.
- **Investigations** (amber, "Billing to Lab"): test name, category, urgency (routine or STAT).
- **Lines it could not place** are listed separately for the doctor to file by hand. Nothing is silently guessed into an order.
- A badge shows which engine read the sheet: the AI model, a keyword fallback, or the doctor by hand.

The doctor can edit, remove or add any row. Then they send. The two halves have separate send actions, so medicines can go now and tests later.

### 3.4 Step 5: Unified Timeline [Built]

One chronological record of the visit: consultation, sheet, what was sent where, pharmacy and lab progress.

---

## 4. Medication safety (SmartRx) [Built]

When the doctor sends medicines, the system evaluates them first against the patient's record.

Ten checks: drug interaction, allergy screening, duplicate medication, dosage validation, age-based safety, renal safety, hepatic safety, pregnancy safety, diagnosis validation, vital and lab checks. Each shows as passed, warning, high risk, or insufficient data.

Rules:
- **Critical alerts block sending** until the doctor acknowledges each one **with a reason**.
- The acknowledgement counts **only after the audit trail has saved it**. If saving fails, the send stays blocked and the doctor is told to try again.
- A blocked send opens the safety drawer on its own.
- Sending **only investigations** skips the medication check.
- Every doctor decision (accept, modify, hold) and override is kept in an audit history.

Patient inputs the check uses: allergies, weight, creatinine and eGFR, liver status, pregnancy and lactation, diagnosis, existing medications.

---

## 5. After "Send": where things go [Built]

Each half is sent **once**. The record keeps a receipt (`prescriptionId`, `labOrderId`, `radiologyOrderRef`), so "send medicines now and tests later" is just two calls, and nothing goes out twice.

### 5.1 Medicines to Pharmacy
1. A prescription is created in the pharmacy queue with status **Sent To Pharmacy** and dispensing status **Waiting**.
2. Each medicine is **matched to inventory** by the medicine matcher (abbreviations like PCM, brand and generic names, small typos, strength). The matched medicine id, strength and quantity travel with it.
3. Source type is **DIGITAL** for typed sheets and **OCR** for written or uploaded ones, so the pharmacist knows to check machine-read text against the original image.
4. Priority becomes **Urgent** if any test is STAT.
5. The pharmacist sees a one-line digest: patient, age/sex, UMR, OP number, diagnosis, medicine count, prescriber, advice.
6. A hand-off notification goes to Pharmacy.
7. If the visit has a server appointment, a priced copy is also posted to the server (`/api/pharmacy/prescriptions`). A failure there is logged, not fatal.
8. **Unreadable sheet:** if an image was attached but nothing could be read, the pharmacist receives one clearly labelled item, "Unread prescription sheet - read the attached image", with substitution not allowed. It is never shown as a drug.

Pharmacy statuses: Sent To Pharmacy → Received → Verification Pending → Verified → Approved → Preparing → Ready For Dispensing → Dispensed (or Rejected / Cancelled). Stock is allocated first-expiry-first-out. If only some items are in stock, the pharmacist can **Dispense Available Items** and complete the rest later.

### 5.2 Investigations to Lab and Radiology
1. Tests are split: scans (X-ray, CT, MRI, ultrasound, etc.) are routed to **Radiology** with a modality and room; the rest go to **Laboratory**.
2. The order is priced and goes to **reception billing first**. **The lab cannot see it until it is billed.**
3. Pasted tables are cleaned: only the first column is the test name.
4. Receipts on the record stop duplicates.

### 5.3 Partial failure
The result of a send lists what went where and any errors per half. A failure in one half does not hide or undo the other.

---

## 6. Auto-correction in the sheet [Built]

The sheet runs in **medicine mode**, because it mixes prose and drug names.

- Fires when the doctor **finishes a word** (space, Enter or punctuation).
- **Order:** ordinary and clinical words are fixed first; a drug-name match is the fallback. So `patint complaning` becomes `patient complaining`, not an obscure brand.
- **Drug names** are corrected only to a known drug (about 60,000 generics and brands, plus this hospital's pharmacy stock), and only when **exactly one** drug is the closest match. Capitalisation is kept.
- **Never touched:** capitalised abbreviations (OD, TDS, BD), numbers and strengths, words already spelled correctly, anything ambiguous.
- **Undo:** Backspace straight after a correction restores exactly what was typed, and that word is not corrected again in the session.
- Examples: `Paracitamol 650mg` → `Paracetamol 650mg`; `Amoxicilin 500 twise dayly` → `Amoxicillin 500 twice daily`.

Limits are listed in section 9.

---

## 7. Data model (what is saved) [Built]

`ConsultationRecord` holds, per visit: patient and encounter ids, doctor, department, the raw sheet text, the sheet image (written) or attachment (uploaded), `diagnosis`, `advice`, `summary`, the lists `medications` and `labTests`, `unclassified` lines, the engine that read it, the voice note (history only, never a source of orders), and the receipts for what was sent.

Design rules that came out of earlier bugs:
- **Orders come from the sheet and nowhere else.** The spoken consultation is kept as history and never turned into orders.
- A lab-only sheet never creates a phantom drug in the pharmacy queue.
- A failure is reported, never swallowed.

---

## 8. Roles

| Role | What they do with the prescription |
|---|---|
| Doctor | Writes, reviews, acknowledges safety alerts, sends |
| Pharmacist | Verifies, substitutes if allowed, prepares, dispenses |
| Reception / billing | Bills investigations so the lab or radiology can see them |
| Lab / Radiology staff | Perform the billed orders |
| Nurse | Sees the visit on the timeline; administers inpatient medicines (inpatient flow is separate) |
| Admin | Oversees doctors and patient assignment; can inspect a doctor's workspace ("Super Admin Mode") |

---

## 9. Limits and open items

**Limits**
- Auto-correction cannot be 100% accurate. It leaves a word alone rather than guess between two drugs.
- Digitising a handwritten or photographed sheet depends on image quality; unreadable lines go to the "could not place" list.
- Auto-correction is English only.

**Proposed (not built, for discussion)**
- **[Proposed]** Show corrections visibly in the sheet for a moment (a soft highlight) so the doctor notices a change.
- **[Proposed]** At Review, flag any medicine that did not match pharmacy inventory, before sending.
- **[Proposed]** Show stock availability beside each medicine in Review, so the doctor can choose an available brand.
- **[Proposed]** Favourites: each doctor saves their own order sets, not only the built-in four.
- **[Proposed]** Print or share a patient-friendly prescription copy after sending.
