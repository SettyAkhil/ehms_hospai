import assert from "node:assert/strict"
import { InsuranceEngineService as E } from "../src/services/insuranceDb"
import { BillingDatabase } from "../src/services/billingDb"
import { BedDatabase } from "../src/services/bedDb"
import { PharmacyDatabase } from "../src/services/pharmacyDb"
import { buildClaimEmailPackage } from "../src/services/insuranceEmailTemplate"

function setupMocks() {
  const store = new Map<string, string>()
  ;(globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  }
  BillingDatabase.getDepartmentCharges = () => []
  BedDatabase.getBeds = () => []
  PharmacyDatabase.getBills = () => []
  PharmacyDatabase.getPrescriptions = () => []
}

// Scenario 1: Fully payable unsplit Billing invoice (default insuranceCovered=0, patientPayable=total) + dispensed pharmacy
{
  setupMocks()
  BillingDatabase.getClaims = () => [
    {
      id: "BILL-FULL-1",
      invoiceNo: "INV-FULL-1",
      patientId: "PAT-F1",
      patientName: "Fully Payable",
      mrn: "PAT-F1",
      encounterId: "ADM-F1",
      status: "In Review",
      totalAmount: 12000,
      items: [
        { id: "h1", category: "Consultation", description: "Specialist Consultation", quantity: 1, unitPrice: 2000, total: 2000, insuranceCovered: 0, patientPayable: 2000 },
        { id: "h2", category: "Room / Bed Charges", description: "Ward Accommodation", quantity: 2, unitPrice: 5000, total: 10000, insuranceCovered: 0, patientPayable: 10000 },
      ],
    } as any,
  ]
  PharmacyDatabase.getBills = () => [
    {
      id: "PB-F1",
      billNumber: "PH-101",
      patientId: "PAT-F1",
      patientName: "Fully Payable",
      uhid: "PAT-F1",
      encounterId: "ADM-F1",
      items: [{ medicineName: "Ceftriaxone 1g", quantity: 2, unitPrice: 500, totalAmount: 1000 }],
    } as any,
  ]

  const c: any = {
    id: "CLM-F1",
    patientId: "PAT-F1",
    patientName: "Fully Payable",
    encounterId: "ADM-F1",
    billingClaimId: "BILL-FULL-1",
    invoiceNo: "INV-FULL-1",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-F1", copayPercentage: 0 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.hospitalCharges, 12000)
  assert.equal(ledger.pharmacyCharges, 1000)
  assert.equal(ledger.totalBilledAmount, 13000)
  assert.equal(ledger.nonPayableAmount, 0)
  assert.equal(ledger.patientShare, 0)
  assert.equal(ledger.insuranceShare, 13000)
  console.log("PASS Scenario 1: fully payable unsplit invoice + pharmacy")
}

// Scenario 2: Partially payable (non-payable toiletries + 10% copay) — independent nonPayable & patientShare
{
  setupMocks()
  BillingDatabase.getClaims = () => [
    {
      id: "BILL-PART-1",
      invoiceNo: "INV-PART-1",
      patientId: "PAT-P1",
      patientName: "Partially Payable",
      mrn: "PAT-P1",
      encounterId: "ADM-P1",
      status: "In Review",
      totalAmount: 11000,
      items: [
        { id: "p1", category: "Procedure / Surgery", description: "Laparoscopy", quantity: 1, unitPrice: 10000, total: 10000, insuranceCovered: 0, patientPayable: 10000 },
        { id: "p2", category: "Consumables", description: "Patient Toiletries & Admission Kit", quantity: 1, unitPrice: 1000, total: 1000, insuranceCovered: 0, patientPayable: 1000 },
      ],
    } as any,
  ]

  const c: any = {
    id: "CLM-P1",
    patientId: "PAT-P1",
    patientName: "Partially Payable",
    encounterId: "ADM-P1",
    billingClaimId: "BILL-PART-1",
    invoiceNo: "INV-PART-1",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-P1", copayPercentage: 10 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.totalBilledAmount, 11000)
  assert.equal(ledger.nonPayableAmount, 1000)
  assert.equal(ledger.insuranceShare, 9000) // (11000 - 1000) * 0.90
  assert.equal(ledger.patientShare, 1000) // 10% copay on 10000 eligible, independent of nonPayableAmount
  assert.equal(ledger.insuranceShare, ledger.totalBilledAmount - ledger.nonPayableAmount - ledger.patientShare)
  console.log("PASS Scenario 2: partially payable with independent nonPayable & patientShare")
}

// Scenario 3: Fully non-payable (all items genuinely non-payable) -> Claim Amount = 0
{
  setupMocks()
  BillingDatabase.getClaims = () => [
    {
      id: "BILL-NON-1",
      invoiceNo: "INV-NON-1",
      patientId: "PAT-N1",
      patientName: "Non Payable",
      mrn: "PAT-N1",
      encounterId: "ADM-N1",
      status: "In Review",
      totalAmount: 2500,
      items: [
        { id: "n1", category: "Non-Payable", description: "Attendant Meals & Toiletries", quantity: 1, unitPrice: 2500, total: 2500, insuranceCovered: 0, patientPayable: 2500 },
      ],
    } as any,
  ]

  const c: any = {
    id: "CLM-N1",
    patientId: "PAT-N1",
    patientName: "Non Payable",
    encounterId: "ADM-N1",
    billingClaimId: "BILL-NON-1",
    invoiceNo: "INV-NON-1",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-N1", copayPercentage: 0 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.totalBilledAmount, 2500)
  assert.equal(ledger.nonPayableAmount, 2500)
  assert.equal(ledger.patientShare, 0)
  assert.equal(ledger.insuranceShare, 0)
  console.log("PASS Scenario 3: fully non-payable -> Claim Amount = 0")
}

// Scenario 4: Existing stale claim (finalClaimAmount=0, nonPayableAmount=1150) recalculated & persisted + Discharge Summary mapping + single Insurance Desk signature
{
  setupMocks()
  const staleClaim: any = {
    id: "CLM-STALE-1",
    patientId: "PAT-S1",
    patientName: "Pravalika Pra",
    encounterId: "ADM-S1",
    billingClaimId: "BILL-S1",
    invoiceNo: "INV-2026-0837",
    status: "FINAL_BILL_READY",
    totalHospitalBill: 1150,
    consumedBillAmount: 1150,
    nonPayableAmount: 1150,
    patientShareAmount: 0,
    finalClaimAmount: 0,
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-S1", copayPercentage: 0 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [
      { id: "doc-ds", category: "Discharge", documentType: "Discharge summary", isMandatory: true, isUploaded: true, status: "Uploaded", fileName: "INV-2026-0837-final-bill.pdf", contentHash: "h1", version: 1 },
    ],
    timeline: [],
    queries: [],
    mails: [],
  }
  ;(E as any).save(staleClaim)

  const freshBill: any = {
    id: "BILL-S1",
    invoiceNo: "INV-2026-0837",
    patientId: "PAT-S1",
    patientName: "Pravalika Pra",
    mrn: "PAT-S1",
    encounterId: "ADM-S1",
    status: "In Review",
    totalAmount: 1150,
    items: [
      { id: "b1", category: "Consultation", description: "IP Consultation", quantity: 1, unitPrice: 1150, total: 1150, insuranceCovered: 0, patientPayable: 1150 },
    ],
  }
  BillingDatabase.getClaims = () => [freshBill]

  const updated = E.recalculateClaimFinancials("CLM-STALE-1", freshBill)
  assert.equal(updated?.finalClaimAmount, 1150)
  assert.equal(updated?.nonPayableAmount, 0)
  assert.equal(updated?.patientShareAmount, 0)

  E.syncSourceDocumentHashes("CLM-STALE-1", [
    { docId: "doc-ds", contentHash: "h1", sourceModule: "HospAI Clinical Summaries", sourceRecordId: "ADM-S1" },
  ])
  const afterDocSync = E.getClaimById("CLM-STALE-1")
  const ds = afterDocSync?.documents.find((d) => d.id === "doc-ds")
  assert.equal(ds?.fileName, "discharge-summary-CLM-STALE-1.pdf")

  const pkg = buildClaimEmailPackage(afterDocSync!, "Claim", { senderName: "Insurance Desk" })
  const textSigCount = (pkg.text.match(/Insurance Desk/g) || []).length
  const htmlSigCount = (pkg.html.match(/Insurance Desk/g) || []).length
  assert.equal(textSigCount, 1)
  assert.equal(htmlSigCount, 1)
  console.log("PASS Scenario 4: stale claim recalculated, discharge filename fixed, no duplicate signature")
}

// Scenario 5: Item with insuranceCovered === total and stale patientPayable === total (uncovered = 0) + partial split
{
  setupMocks()
  BillingDatabase.getClaims = () => [
    {
      id: "BILL-COV-1",
      invoiceNo: "INV-COV-1",
      patientId: "PAT-C1",
      patientName: "Covered Patient",
      mrn: "PAT-C1",
      encounterId: "ADM-C1",
      status: "In Review",
      totalAmount: 1150,
      items: [
        { id: "c1", category: "Procedure / Surgery", description: "Laparoscopy", quantity: 1, unitPrice: 1150, total: 1150, insuranceCovered: 1150, patientPayable: 1150 },
      ],
    } as any,
  ]

  const c: any = {
    id: "CLM-COV-1",
    patientId: "PAT-C1",
    patientName: "Covered Patient",
    encounterId: "ADM-C1",
    billingClaimId: "BILL-COV-1",
    invoiceNo: "INV-COV-1",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-C1", copayPercentage: 10 },
    preAuth: { approvedAmount: 60000, requestedAmount: 60000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.totalBilledAmount, 1150)
  assert.equal(ledger.nonPayableAmount, 0)
  assert.equal(ledger.insuranceShare, 1035)
  assert.equal(ledger.patientShare, 115)

  // Real partial split: 660 total, 207 covered, 453 patientPayable (0% copay)
  BillingDatabase.getClaims = () => [
    {
      id: "BILL-COV-2",
      invoiceNo: "INV-COV-2",
      patientId: "PAT-C2",
      patientName: "Split Patient",
      mrn: "PAT-C2",
      encounterId: "ADM-C2",
      status: "In Review",
      totalAmount: 660,
      items: [
        { id: "c2", category: "Consultation", description: "Specialist", quantity: 1, unitPrice: 660, total: 660, insuranceCovered: 207, patientPayable: 453 },
      ],
    } as any,
  ]
  const c2: any = {
    id: "CLM-COV-2",
    patientId: "PAT-C2",
    patientName: "Split Patient",
    encounterId: "ADM-C2",
    billingClaimId: "BILL-COV-2",
    invoiceNo: "INV-COV-2",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-C2", copayPercentage: 0 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }
  const ledger2 = E.getPatientTreatmentExpenses(c2)
  assert.equal(ledger2.nonPayableAmount, 453)
  assert.equal(ledger2.insuranceShare, 207)
  assert.equal(ledger2.patientShare, 0)
  console.log("PASS Scenario 5: stale patientPayable capped by uncovered; partial split exact")
}
