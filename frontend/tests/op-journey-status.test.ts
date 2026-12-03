import assert from "node:assert/strict"

const store = new Map<string, string>()
;(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

import { computeOpJourneyStatus } from "../src/utils/opJourneyStatus"
import { generateJourneyReportHtml } from "../src/utils/journeyPrint"
import { BillingDatabase } from "../src/services/billingDb"

// Configure PriceMaster registration fee = 50 for new OP visits
store.set("hospai_price_master_v1", JSON.stringify({ fee: { registration_new: 50, registration_revisit: 20 } }))

const branding = { hospitalName: "Test Hospital", hospitalLogo: "", helpline: "1800-000" }
const statusOf = (enc: any, key: string) =>
  computeOpJourneyStatus(enc).milestones.find((m) => m.key === key)?.status

// Seed an unrelated claim for the SAME patient on a different encounter (must never bleed into ENC-100)
store.set(
  "hosp_billing_claims_inr_v11",
  JSON.stringify([
    {
      id: "CLM-ENC-OTHER",
      invoiceNo: "INV-ENC-OTHER",
      encounterId: "ENC-OTHER",
      patientId: "PAT-100",
      patientName: "Ravi Kumar",
      department: "Outpatient",
      totalAmount: 500,
      amountPaid: 500,
      balanceDue: 0,
      status: "Paid",
      items: [],
      payments: [{ id: "P-OLD", invoiceId: "CLM-ENC-OTHER", receiptNo: "R-OLD", amount: 500, paymentDate: "2026-12-01T10:00:00Z", paymentMethod: "Cash", collectedBy: "Cashier" }],
    },
  ]),
)

// Stage 1: Immediately after OP registration (with doctor assigned + bogus vitalsRecorded timestamp, no actual vitals)
const enc1: any = {
  id: "ENC-100",
  opNumber: "OP100",
  umr: "PAT-100",
  patientName: "Ravi Kumar",
  age: 35,
  sex: "Male",
  dept: "General Medicine",
  assignedDoctor: "Dr. Mehta",
  status: "Doctor Assigned",
  registrationTime: "2026-12-02T09:00:00Z",
  timestamps: { arrival: "09:00 AM", registration: "09:00 AM", doctorAssigned: "09:01 AM", vitalsRecorded: "09:01 AM" },
  vitals: {},
  billing: { registrationFee: 50, consultationFee: 200, total: 250, status: "Pending" },
}
assert.equal(statusOf(enc1, "registration"), "Completed")
assert.equal(statusOf(enc1, "registration_fee"), "Pending")
assert.equal(statusOf(enc1, "vitals"), "Pending", "Must not infer vitals from timestamp or doctor assignment")
assert.equal(statusOf(enc1, "consultation"), "In Progress")
assert.equal(statusOf(enc1, "consultation_fee"), "Pending")
assert.equal(statusOf(enc1, "orders"), "Pending")
assert.equal(statusOf(enc1, "billing"), "Pending", "Must not match ENC-OTHER or mark missing bill Settled")
assert.equal(statusOf(enc1, "visit_completion"), "Pending")
const html1 = generateJourneyReportHtml(enc1, branding)
assert.ok(!html1.includes("Full Payment Settled"), "Stage 1 PDF must not show Settled")

// Stage 2: After registration fee payment (partial payment: ₹50 of ₹250)
const claims = BillingDatabase.load<any[]>("hosp_billing_claims_inr_v11", [])
claims.push({
  id: "CLM-ENC-100",
  invoiceNo: "INV-ENC-100",
  encounterId: "ENC-100",
  patientId: "PAT-100",
  patientName: "Ravi Kumar",
  department: "Outpatient",
  totalAmount: 250,
  amountPaid: 50,
  balanceDue: 200,
  status: "Accepted",
  items: [
    { id: "I1", description: "Patient Registration Fee", category: "Registration", cptCode: "99201", quantity: 1, unitPrice: 50, total: 50, insuranceCovered: 0, patientPayable: 50 },
    { id: "I2", description: "OP Consultation Fee", category: "Consultation", cptCode: "99205", quantity: 1, unitPrice: 200, total: 200, insuranceCovered: 0, patientPayable: 200 },
  ],
  payments: [{ id: "P1", invoiceId: "CLM-ENC-100", receiptNo: "RCP-100-1", amount: 50, paymentDate: "2026-12-02T09:05:00Z", paymentMethod: "Cash", collectedBy: "Desk" }],
})
store.set("hosp_billing_claims_inr_v11", JSON.stringify(claims))
assert.equal(statusOf(enc1, "registration_fee"), "Paid")
assert.equal(statusOf(enc1, "consultation_fee"), "Pending")
assert.equal(statusOf(enc1, "billing"), "Partially Paid")
const html2 = generateJourneyReportHtml(enc1, branding)
assert.ok(html2.includes("Partially Paid"), "Stage 2 PDF must show Partially Paid")

// Stage 3: Before vitals are entered (already verified above: vitals === "Pending")

// Stage 4: After vitals are saved
const enc4 = { ...enc1, status: "Vitals Recorded", vitals: { bp: "120/80", pulse: "76", temp: "98.6", spo2: "99" } }
assert.equal(statusOf(enc4, "vitals"), "Completed")
assert.equal(statusOf(enc4, "consultation"), "In Progress")

// Stage 5 & 6: During consultation, before consultation fee payment
const enc5 = { ...enc4, status: "Under Consultation" }
assert.equal(statusOf(enc5, "consultation"), "In Progress")
assert.equal(statusOf(enc5, "consultation_fee"), "Pending")

// Stage 7: After consultation completed (zero orders -> Not Required) & consultation fee payment
const enc7 = {
  ...enc5,
  status: "Consultation Completed",
  diagnosis: "Viral Fever",
  timestamps: { ...enc5.timestamps, consultationEnd: "09:20 AM" },
}
assert.equal(statusOf(enc7, "consultation"), "Completed")
assert.equal(statusOf(enc7, "orders"), "Not Required", "Zero orders after consultation must be Not Required, not Completed")

// Pay remaining ₹200 consultation fee
claims[1].payments.push({ id: "P2", invoiceId: "CLM-ENC-100", receiptNo: "RCP-100-2", amount: 200, paymentDate: "2026-12-02T09:25:00Z", paymentMethod: "UPI / Digital", collectedBy: "Desk" })
claims[1].amountPaid = 250
claims[1].balanceDue = 0
claims[1].status = "Paid"
store.set("hosp_billing_claims_inr_v11", JSON.stringify(claims))
assert.equal(statusOf(enc7, "consultation_fee"), "Paid")
assert.equal(statusOf(enc7, "billing"), "Settled")

// Stage 8: After prescriptions and investigations are ordered
const enc8 = {
  ...enc7,
  prescription: [{ medicine: "Paracetamol 500mg", dosage: "1 tab", frequency: "BD", duration: "3 days" }],
  investigations: ["CBC"],
}
const j8 = computeOpJourneyStatus(enc8)
assert.equal(j8.rxCount, 1)
assert.equal(j8.totalOrdersCount, 1)
assert.equal(statusOf(enc8, "orders"), "Ordered")

// Stage 9: After final OP billing & visit completion
const enc9 = {
  ...enc8,
  status: "OP Completed",
  timestamps: { ...enc8.timestamps, billingCompleted: "09:30 AM", visitCompleted: "09:30 AM" },
}
assert.equal(statusOf(enc9, "visit_completion"), "Completed")
const html9 = generateJourneyReportHtml(enc9, branding)
assert.ok(html9.includes("Settled"), "Stage 9 PDF must show Settled")

console.log("ALL 9 OP VISIT JOURNEY STAGES PASSED")
