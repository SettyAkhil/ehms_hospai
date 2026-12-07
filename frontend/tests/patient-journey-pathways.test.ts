import "./shim"
import { buildPatientHospitalizationJourney } from "../src/utils/claimPatientJourney"
import { PharmacyDatabase } from "../src/services/pharmacyDb"
import type { ComprehensiveClaimRecord } from "../src/types/insurance"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

function baseClaim(overrides: Partial<ComprehensiveClaimRecord>): ComprehensiveClaimRecord {
  return {
    id: "CLM-TEST",
    billingClaimId: "BILL-TEST",
    encounterId: "ADM-1",
    patientId: "PAT-1",
    patientName: "Test Patient",
    mrn: "PAT-1",
    age: 45,
    gender: "Female",
    phone: "9876543210",
    encounterType: "IP",
    department: "General Medicine",
    dateOfService: "2026-11-25T10:00:00.000Z",
    admissionDate: "2026-11-25T10:00:00.000Z",
    claimType: "Cashless",
    policy: {
      insurerId: "INS-1",
      insurerName: "Star Health",
      policyNumber: "POL-999",
      coverageType: "Individual",
      sumInsured: 500000,
      balanceSumInsured: 500000,
      coPayPercent: 0,
      deductibleAmount: 0,
      roomRentLimitPerDay: 5000,
      icuLimitPerDay: 10000,
      preAuthRequired: true,
      policyStartDate: "2026-01-01",
      policyEndDate: "2026-12-31",
    },
    totalHospitalBill: 15000,
    packageBaseAmount: 0,
    approvedPreAuthAmount: 50000,
    consumedBillAmount: 15000,
    nonPayableAmount: 0,
    patientShareAmount: 0,
    finalClaimAmount: 15000,
    status: "TREATMENT_IN_PROGRESS",
    documents: [],
    queries: [],
    auditTrail: [],
    createdAt: "2026-11-25T10:00:00.000Z",
    updatedAt: "2026-11-25T12:00:00.000Z",
    ...overrides,
  }
}

;(async () => {
  // 1. ER Entry Patient (Ananya Sharma)
  localStorage.setItem(
    "hospai_er_visits_v8",
    JSON.stringify([
      {
        id: 101,
        visit_no: "ER-2026-101",
        patient_id: "PAT-ER-101",
        arrival_mode: "Ambulance",
        brought_by: "Family",
        condition_at_arrival: "Acute Chest Pain",
        consciousness: "Alert",
        arrival_at: "2026-11-25T06:00:00.000Z",
        status: "Admitted",
        assigned_doctor_name: "Dr. Meera Nair",
        assigned_specialty: "Emergency Medicine",
        triage_category: "Red - Immediate",
        triage_bed_label: "Resus Bay 1",
        complaints: [{ complaint: "Chest pain radiating to left arm" }],
        vitals: [{ id: 1, bp: "150/95", pulse: "104", spo2: "95%", recorded_at: "2026-11-25T06:05:00.000Z" }],
        triage: { triage_category: "Red - Immediate", assessed_at: "2026-11-25T06:03:00.000Z" },
        clinical_notes: [{ id: 1, note_type: "ER Assessment", note_text: "ECG & Troponin ordered", created_at: "2026-11-25T06:10:00.000Z" }],
        investigations: [
          { id: 1, test_name: "12-Lead ECG", status: "Completed", result: "ST depression", reported_at: "2026-11-25T06:15:00.000Z" },
          { id: 2, test_name: "Pending Echo", status: "Ordered" },
        ],
        treatments: [
          { id: 1, treatment_type: "Medication", medication_name: "Aspirin 325mg", dose: "325mg", route: "PO", administered_at: "2026-11-25T06:12:00.000Z" },
          { id: 2, treatment_type: "Procedure", treatment_name: "IV Cannulation", performed_at: "2026-11-25T06:08:00.000Z" },
        ],
        disposition: { disposition_type: "Admitted to CCU", admitted_ward: "Cardiac ICU", decided_at: "2026-11-25T07:30:00.000Z" },
        bed_requests: [],
        consents: [],
      },
    ]),
  )
  const erJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-ER-101",
      patientId: "PAT-ER-101",
      patientName: "Ananya Sharma",
      encounterId: "ADM-101",
      department: "Cardiology",
      admissionDate: "2026-11-25T08:00:00.000Z",
    }),
  )
  assert(erJourney.entryPathway === "Emergency (ER)", `Expected ER entry, got ${erJourney.entryPathway}`)
  assert(erJourney.events.some((e) => e.title.includes("ER Registration")), "Missing ER registration")
  assert(erJourney.events.some((e) => e.title.includes("12-Lead ECG")), "Missing completed ER investigation")
  assert(!erJourney.events.some((e) => e.title.includes("Pending Echo")), "Uncompleted investigation must NOT appear")
  assert(erJourney.medications.administered.some((m) => m.name.includes("Aspirin")), "Missing administered ER medication")
  assert(erJourney.events[0].category === "ER", `Expected ER event first, got ${erJourney.events[0].category}`)

  // 2. OP Entry Patient (Rohan Verma) + unrelated old OP visit excluded
  localStorage.setItem("hospai_er_visits_v8", "[]")
  localStorage.setItem(
    "hospai_db_encounters_v1",
    JSON.stringify([
      {
        id: "ENC-OLD",
        umr: "PAT-OP-202",
        opNumber: "OP-001",
        patientName: "Rohan Verma",
        dept: "Dermatology",
        createdAt: "2026-09-01T10:00:00.000Z",
        chiefComplaint: "Unrelated skin rash",
        symptoms: [],
        diagnosis: "Dermatitis",
        icd10: "L30",
        prescription: [],
        investigations: [],
        advice: "",
        vitals: { bp: "120/80", pulse: "72", temp: "98.4", spo2: "99%" },
      },
      {
        id: "ENC-OP-202",
        umr: "PAT-OP-202",
        opNumber: "OP-202",
        patientName: "Rohan Verma",
        dept: "Orthopedics",
        assignedDoctor: "Dr. Arvind Rao",
        createdAt: "2026-11-24T11:00:00.000Z",
        chiefComplaint: "Right knee instability after fall",
        symptoms: ["Swelling", "Pain"],
        diagnosis: "ACL Tear",
        icd10: "S83.5",
        prescription: [{ medicine: "Aceclofenac 100mg", dosage: "100mg", frequency: "BD", duration: "5d" }],
        investigations: [],
        advice: "Admit for arthroscopic reconstruction",
        vitals: { bp: "122/78", pulse: "76", temp: "98.6", spo2: "99%" },
      },
    ]),
  )
  const opJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-OP-202",
      patientId: "PAT-OP-202",
      patientName: "Rohan Verma",
      encounterId: "ADM-202",
      department: "Orthopedics",
      admissionDate: "2026-11-25T09:00:00.000Z",
    }),
  )
  assert(opJourney.entryPathway === "Outpatient (OP)", `Expected OP entry, got ${opJourney.entryPathway}`)
  assert(opJourney.entryDepartment === "Orthopedics", `Expected Orthopedics, got ${opJourney.entryDepartment}`)
  assert(opJourney.events.some((e) => e.title.includes("OP-202")), "Expected OP-202 visit")
  assert(!opJourney.events.some((e) => e.title.includes("OP-001")), "Unrelated older OP visit must NOT be mixed in")
  assert(opJourney.medications.prescribed.some((m) => m.name.includes("Aceclofenac")), "Expected prescribed OP medication")

  // 3. Direct Inpatient Entry Patient (Kavitha Devi)
  localStorage.setItem("hospai_db_encounters_v1", "[]")
  const ipJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-IP-303",
      patientId: "PAT-IP-303",
      patientName: "Kavitha Devi",
      encounterId: "ADM-303",
      department: "Obstetrics & Gynecology",
      admissionDate: "2026-11-26T08:00:00.000Z",
    }),
  )
  assert(ipJourney.entryPathway === "Direct Inpatient", `Expected Direct Inpatient, got ${ipJourney.entryPathway}`)
  assert(ipJourney.events.some((e) => e.title.includes("Direct Inpatient Admission")), "Expected Direct Inpatient Admission event")
  assert(ipJourney.missingIndicators.length > 0, "Expected explicit missing-information indicators when clinical events absent")

  // 4. Pharmacy Dispensed vs Prescribed & Bed Allocation
  PharmacyDatabase.saveBills([
    {
      id: "PB-404",
      billNumber: "PH-2026-404",
      invoiceNo: "PH-2026-404",
      umr: "PAT-TR-404",
      patientName: "Suresh Babu",
      createdAt: "2026-11-26T14:00:00.000Z",
      items: [{ medicineName: "Ceftriaxone 1g IV", quantity: 2, unitPrice: 120, total: 240 }],
    } as any,
  ])
  const trJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-TR-404",
      patientId: "PAT-TR-404",
      patientName: "Suresh Babu",
      encounterId: "ADM-404",
      department: "Pulmonology",
      admissionDate: "2026-11-26T10:00:00.000Z",
    }),
  )
  assert(trJourney.medications.dispensed.some((m) => m.name.includes("Ceftriaxone")), "Expected dispensed pharmacy medication")

  // 5. Same-day date-only discharge vs timestamped ER & Admission + Previous admission isolation
  localStorage.setItem(
    "hospai_er_visits_v8",
    JSON.stringify([
      {
        id: 505,
        visit_no: "ER-2026-505",
        patient_id: "PAT-SAME-505",
        arrival_at: "2026-11-30 08:15:00",
        status: "Admitted",
        complaints: [{ complaint: "Abdominal pain" }],
        vitals: [],
        triage: null,
        clinical_notes: [],
        treatments: [],
        bed_requests: [],
        consents: [],
        disposition: { disposition_type: "Admitted to IP", decided_at: "2026-11-30 08:50:00" },
      },
    ]),
  )
  const sameDayJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-SAME-505",
      patientId: "PAT-SAME-505",
      patientName: "Meena Kumari",
      encounterId: "ADM-505",
      department: "General Surgery",
      admissionDate: "2026-11-30 09:03:18",
      dischargeDate: "2026-11-30",
    }),
  )
  const erIdx = sameDayJourney.events.findIndex((e) => e.category === "ER")
  const admIdx = sameDayJourney.events.findIndex((e) => e.category === "Inpatient")
  const disIdx = sameDayJourney.events.findIndex((e) => e.category === "Discharge")
  assert(erIdx >= 0 && admIdx > erIdx && disIdx > admIdx, `Expected ER (${erIdx}) < Admission (${admIdx}) < Discharge (${disIdx})`)

  // Unassociated earlier discharge timestamp before admission must be excluded and flagged
  const badDisJourney = await buildPatientHospitalizationJourney(
    baseClaim({
      id: "CLM-BAD-506",
      patientId: "PAT-BAD-506",
      patientName: "Arjun Rao",
      encounterId: "ADM-506",
      admissionDate: "2026-11-30 09:03:18",
      dischargeDate: "2026-11-20T10:00:00.000Z",
    }),
  )
  assert(!badDisJourney.events.some((e) => e.category === "Discharge"), "Earlier admission discharge must NOT appear on new admission")
  assert(badDisJourney.missingIndicators.some((m) => m.includes("Excluded unassociated discharge")), "Expected association warning")

  console.log("PASS  Patient journey pathways & chronological ordering tests (6/6)")
})()
