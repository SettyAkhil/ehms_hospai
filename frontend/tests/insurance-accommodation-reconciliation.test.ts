import assert from "node:assert/strict"
import { InsuranceEngineService as E } from "../src/services/insuranceDb"
import { BillingDatabase } from "../src/services/billingDb"
import { BedDatabase } from "../src/services/bedDb"
import { PharmacyDatabase } from "../src/services/pharmacyDb"
import { getBillingSourceSnapshot } from "../src/utils/insuranceSourceDocs"

function setupStorageMock() {
  const store = new Map<string, string>()
  ;(globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  }
  PharmacyDatabase.getBills = () => []
  PharmacyDatabase.getPrescriptions = () => []
}

// Test 1: Duplicate accommodation across Billing, Department Charges, and BedDatabase
{
  setupStorageMock()
  const encounterId = "ADM-1001"
  const patientId = "PAT-1001"

  BillingDatabase.getClaims = () => [
    {
      id: "BILL-1001",
      invoiceNo: "INV-1001",
      patientId,
      patientName: "Test Patient",
      mrn: patientId,
      encounterId,
      department: "Inpatient",
      attendingDoctor: "Dr. Rao",
      dateOfService: "2026-12-01T10:00:00Z",
      insuranceProvider: "Kalpra Tech",
      policyNumber: "POL-1",
      status: "Paid",
      totalAmount: 5000,
      discount: 0,
      tax: 0,
      amountPaid: 5000,
      balanceDue: 0,
      patientPortion: 0,
      items: [
        {
          id: "item-ip-bed-12",
          code: "IP-BED",
          category: "Room / Bed Charges",
          description: "ICU - Bed 12 Accommodation (2 days)",
          quantity: 2,
          unitPrice: 2500,
          total: 5000,
          insuranceCovered: 5000,
          patientPayable: 0,
          date: "2026-12-01T10:00:00Z",
        },
      ],
      payments: [],
      createdAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    } as any,
  ]

  BillingDatabase.getDepartmentCharges = () => [
    {
      id: "DEPT-CHG-1",
      patientId,
      patientName: "Test Patient",
      mrn: patientId,
      encounterId,
      department: "ICU",
      dateOfService: "2026-12-01T10:00:00Z",
      items: [
        {
          id: "BED-12",
          code: "IP-BED",
          category: "ICU Charges",
          description: "ICU Bed 12 Stay",
          quantity: 2,
          unitPrice: 2500,
          total: 5000,
          insuranceCovered: 5000,
          patientPayable: 0,
          date: "2026-12-01T10:00:00Z",
        },
      ],
    } as any,
  ]

  BedDatabase.getBeds = () => [
    {
      id: 12,
      bed_no: "12",
      ward: "ICU",
      room_no: "ICU-1",
      bed_type: "ICU",
      status: "Occupied",
      patient_id: patientId,
      patient_name: "Test Patient",
      allocation_id: 1012,
      daily_rate: 2500,
      room_charges_so_far: 5000,
      admission_date: "2026-12-01T10:00:00Z",
      allocated_at: "2026-12-01T10:00:00Z",
    } as any,
  ]

  const c: any = {
    id: "CLM-TEST-ACC-1",
    patientId,
    patientName: "Test Patient",
    mrn: patientId,
    encounterId,
    billingClaimId: "BILL-1001",
    invoiceNo: "INV-1001",
    admissionDate: "2026-12-01T10:00:00Z",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-1", copayPercentage: 0 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.hospitalItems.length, 1)
  assert.equal(ledger.hospitalCharges, 5000)
  assert.equal(ledger.totalBilledAmount, 5000)
  assert.equal(ledger.insuranceShare, 5000)
  assert.equal(ledger.patientShare, 0)
  console.log("PASS Test 1: duplicate accommodation prevented")
}

// Test 2: Legitimate separate accommodation periods and ward-to-ICU transfers
{
  setupStorageMock()
  const encounterId = "ADM-2002"
  const patientId = "PAT-2002"

  BillingDatabase.getClaims = () => [
    {
      id: "BILL-2002",
      invoiceNo: "INV-2002",
      patientId,
      patientName: "Transfer Patient",
      mrn: patientId,
      encounterId,
      department: "Inpatient",
      attendingDoctor: "Dr. Nair",
      dateOfService: "2026-11-28T10:00:00Z",
      insuranceProvider: "Kalpra Tech",
      policyNumber: "POL-2",
      status: "In Review",
      totalAmount: 10500,
      discount: 0,
      tax: 0,
      amountPaid: 0,
      balanceDue: 10500,
      patientPortion: 0,
      items: [
        {
          id: "item-ip-bed-1",
          allocationId: 1001,
          code: "IP-BED",
          category: "Room / Bed Charges",
          description: "General Ward - Bed 1 Accommodation (2 days)",
          quantity: 2,
          unitPrice: 1500,
          total: 3000,
          insuranceCovered: 3000,
          patientPayable: 0,
          periodStart: "2026-11-28",
          periodEnd: "2026-11-30",
          date: "2026-11-28T10:00:00Z",
        },
        {
          id: "item-ip-bed-9",
          allocationId: 1009,
          code: "IP-BED",
          category: "ICU Charges",
          description: "ICU - Bed 9 Accommodation (1 day)",
          quantity: 1,
          unitPrice: 7500,
          total: 7500,
          insuranceCovered: 7500,
          patientPayable: 0,
          periodStart: "2026-11-30",
          periodEnd: "2026-12-01",
          date: "2026-11-30T10:00:00Z",
        },
      ],
      payments: [],
      createdAt: "2026-11-28T10:00:00Z",
      updatedAt: "2026-12-01T10:00:00Z",
    } as any,
  ]
  BillingDatabase.getDepartmentCharges = () => []
  BedDatabase.getBeds = () => []

  const c: any = {
    id: "CLM-TEST-ACC-2",
    patientId,
    patientName: "Transfer Patient",
    mrn: patientId,
    encounterId,
    billingClaimId: "BILL-2002",
    invoiceNo: "INV-2002",
    admissionDate: "2026-11-28T10:00:00Z",
    status: "FINAL_BILL_READY",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-2", copayPercentage: 10 },
    preAuth: { approvedAmount: 50000, requestedAmount: 50000 },
    documents: [],
  }

  const ledger = E.getPatientTreatmentExpenses(c)
  assert.equal(ledger.hospitalItems.length, 2)
  assert.equal(ledger.hospitalCharges, 10500)
  assert.equal(ledger.insuranceShare, 9450)
  assert.equal(ledger.patientShare, 1050)
  console.log("PASS Test 2: separate accommodation periods & transfers preserved")
}

// Test 3: Final Bill source hash stability across payment status changes
{
  setupStorageMock()
  const claimBase: any = {
    id: "BILL-3003",
    invoiceNo: "INV-3003",
    patientId: "PAT-3003",
    patientName: "Hash Patient",
    mrn: "PAT-3003",
    encounterId: "ADM-3003",
    department: "Inpatient",
    attendingDoctor: "Dr. Sen",
    dateOfService: "2026-12-01T09:00:00Z",
    insuranceProvider: "Kalpra Tech",
    policyNumber: "POL-3",
    status: "In Review",
    totalAmount: 660,
    discount: 0,
    tax: 0,
    amountPaid: 0,
    balanceDue: 660,
    patientPortion: 453,
    items: [
      { id: "i1", description: "Consultation", category: "Consultation", quantity: 1, unitPrice: 660, total: 660, insuranceCovered: 207, patientPayable: 453 },
    ],
    payments: [],
    createdAt: "2026-12-01T09:00:00Z",
    updatedAt: "2026-12-01T09:00:00Z",
  }

  BillingDatabase.getClaims = () => [claimBase]
  const c: any = { id: "CLM-3003", patientId: "PAT-3003", patientName: "Hash Patient", encounterId: "ADM-3003", billingClaimId: "BILL-3003", invoiceNo: "INV-3003" }
  const snapBefore = getBillingSourceSnapshot(c)

  BillingDatabase.getClaims = () => [{ ...claimBase, status: "Paid", amountPaid: 660, balanceDue: 0 }]
  const snapAfter = getBillingSourceSnapshot(c)
  assert.equal(snapAfter.finalBillHash, snapBefore.finalBillHash)
  assert.equal(snapAfter.itemisedBillHash, snapBefore.itemisedBillHash)
  console.log("PASS Test 3: Final Bill source hash stable across payment status changes")
}
