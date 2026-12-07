import assert from "node:assert/strict"

// Minimal localStorage mock for Node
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

import { BillingDatabase } from "../src/services/billingDb"

// Seed an existing unrelated Billing claim (Scenario 8)
const existingClaim = {
  id: "CLM-EXISTING-1",
  invoiceNo: "INV-EXISTING-1",
  patientId: "UMR-OLD-1",
  patientName: "Existing Patient",
  mrn: "OLD-1",
  age: 40,
  gender: "Male",
  phone: "9999999999",
  department: "Inpatient",
  carePathway: "IP Ward",
  dateOfService: "2026-12-01",
  insuranceProvider: "Self-Pay",
  policyNumber: "N/A",
  status: "Paid",
  attendingDoctor: "Dr. Rao",
  diagnosisCodes: [],
  items: [
    {
      id: "ITEM-EX-1",
      description: "Ward Bed",
      category: "Room / Bed Charges",
      cptCode: "",
      quantity: 1,
      unitPrice: 2000,
      total: 2000,
      insuranceCovered: 0,
      patientPayable: 2000,
    },
  ],
  subtotal: 2000,
  discount: 0,
  tax: 0,
  totalAmount: 2000,
  insurancePortion: 0,
  patientPortion: 2000,
  amountPaid: 2000,
  balanceDue: 0,
  payments: [
    {
      id: "PAY-EX-1",
      invoiceId: "CLM-EXISTING-1",
      receiptNo: "RCPT-EX-1",
      amount: 2000,
      paymentDate: "2026-12-01T10:00:00.000Z",
      paymentMethod: "Cash",
      collectedBy: "Cashier",
    },
  ],
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
}
store.set("hosp_billing_claims_inr_v11", JSON.stringify([existingClaim]))

// Scenario 5: Failed / Pending payment must NOT create a completed billing transaction
const failedRes = BillingDatabase.recordOpVisitPayment({
  encounterId: "ENC-FAIL-1",
  opNumber: "OP901",
  patientId: "PAT-901",
  patientName: "Failed Pay Patient",
  registrationFee: 200,
  consultationFee: 500,
  totalAmount: 700,
  paymentMethod: "UPI / Digital",
  receiptNo: "RCP-FAIL-1",
  paidAt: "2026-12-02T05:00:00.000Z",
  collectedBy: "Reception",
  status: "Failed",
})
assert.equal(failedRes, null, "Failed payment must return null")
assert.equal(
  BillingDatabase.getAllPayments().some((p) => p.patientId === "PAT-901"),
  false,
  "Failed payment must not appear in Billing payments",
)

// Scenarios 1, 2, 3, 4: Successful Registration Fee + OP Consultation Fee payment
const okRes = BillingDatabase.recordOpVisitPayment({
  encounterId: "ENC-777",
  opNumber: "OP777",
  patientId: "PAT-777",
  patientName: "Sita Devi",
  age: 34,
  gender: "Female",
  phone: "9876543210",
  dept: "General Medicine",
  assignedDoctor: "Dr. Sharma",
  registrationTime: "2026-12-02T05:10:00.000Z",
  registrationFee: 200,
  consultationFee: 500,
  totalAmount: 700,
  paymentMethod: "UPI / Digital",
  receiptNo: "RCP-OP777-123456",
  paidAt: "2026-12-02T05:15:00.000Z",
  collectedBy: "Front Desk",
  status: "Paid",
})
assert.ok(okRes, "Successful OP payment must return claim and payment")
assert.equal(okRes.claim.patientId, "PAT-777")
assert.equal(okRes.claim.encounterId, "ENC-777")
assert.equal(okRes.claim.status, "Paid")
assert.equal(okRes.claim.amountPaid, 700)
assert.equal(okRes.claim.balanceDue, 0)
assert.equal(okRes.claim.items.length, 2)
assert.equal(okRes.claim.items[0].category, "Registration")
assert.equal(okRes.claim.items[0].total, 200)
assert.equal(okRes.claim.items[1].category, "Consultation")
assert.equal(okRes.claim.items[1].total, 500)

const allPays = BillingDatabase.getAllPayments()
const sitaPays = allPays.filter((p) => p.patientId === "PAT-777")
assert.equal(sitaPays.length, 1, "Payment must appear in Billing getAllPayments()")
assert.equal(sitaPays[0].amount, 700)
assert.equal(sitaPays[0].paymentMethod, "UPI / Digital")
assert.equal(sitaPays[0].transactionRef, "RCP-OP777-123456")

// Scenarios 6 & 7: Retrying payment or refreshing does NOT create duplicates
const retryRes = BillingDatabase.recordOpVisitPayment({
  encounterId: "ENC-777",
  opNumber: "OP777",
  patientId: "PAT-777",
  patientName: "Sita Devi",
  registrationFee: 200,
  consultationFee: 500,
  totalAmount: 700,
  paymentMethod: "UPI / Digital",
  receiptNo: "RCP-OP777-123456",
  paidAt: "2026-12-02T05:15:00.000Z",
  collectedBy: "Front Desk",
  status: "Paid",
})
assert.ok(retryRes)
assert.equal(
  BillingDatabase.getAllPayments().filter((p) => p.patientId === "PAT-777").length,
  1,
  "Retry must not create duplicate payment",
)
assert.equal(
  BillingDatabase.getClaims().filter((c) => c.patientId === "PAT-777").length,
  1,
  "Retry must not create duplicate claim",
)

// Scenario 8: Existing Billing transaction remains unchanged
const oldPay = BillingDatabase.getAllPayments().find((p) => p.id === "PAY-EX-1")
assert.ok(oldPay, "Existing payment must remain intact")
assert.equal(oldPay.amount, 2000)

// Scenario 9: Two different OP encounters sharing the same opNumber (e.g. OP001) must NOT collide
store.set(
  "hospai_db_encounters_v1",
  JSON.stringify([
    {
      id: "ENC-1",
      opNumber: "OP001",
      umr: "PAT-100007",
      patientName: "Patient One",
      age: 30,
      sex: "Male",
      dept: "General Medicine",
      assignedDoctor: "Dr. Praveen",
      status: "Consultation Completed",
      registrationTime: "2026-12-01T09:00:00.000Z",
      billing: { registrationFee: 20, consultationFee: 200, labFee: 0, total: 220, status: "Paid", mode: "Cash" },
    },
    {
      id: "ENC-2",
      opNumber: "OP001",
      umr: "PAT-100009",
      patientName: "Patient Two",
      age: 28,
      sex: "Female",
      dept: "General Medicine",
      assignedDoctor: "Dr. Praveen",
      status: "Doctor Assigned",
      registrationTime: "2026-12-02T09:00:00.000Z",
      billing: { registrationFee: 20, consultationFee: 200, labFee: 0, total: 220, status: "Pending", mode: "Card" },
    },
  ]),
)
const opClaims = BillingDatabase.getClaims().filter((c) => c.department === "Outpatient")
const enc2Claim = opClaims.find((c) => c.encounterId === "ENC-2")
assert.ok(enc2Claim, "ENC-2 must appear in OP Billing even when ENC-1 shares OP001")
assert.equal(enc2Claim.patientId, "PAT-100009")
assert.notEqual(enc2Claim.status, "Paid", "Pending ENC-2 must not inherit Paid status from ENC-1")

// Scenario 10: Already-paid ₹20 registration fee must appear as a separate line item on an OP bill with investigations
store.set("hospai_price_master_v1", JSON.stringify({ fee: { registration_new: 20, registration_revisit: 20 } }))
store.set(
  "hosp_billing_claims_inr_v11",
  JSON.stringify([
    {
      id: "CLM-ENC-2",
      invoiceNo: "INV-OP001",
      encounterId: "ENC-2",
      patientId: "PAT-100009",
      patientName: "Patient Two",
      department: "Outpatient",
      totalAmount: 4150,
      amountPaid: 220,
      balanceDue: 3930,
      status: "Draft",
      items: [
        {
          id: "ITEM-CONSULT-ENC-2",
          description: "Physician Consultation Fee (Dr. Praveen)",
          category: "Consultation",
          cptCode: "99205",
          quantity: 1,
          unitPrice: 200,
          total: 200,
          insuranceCovered: 0,
          patientPayable: 200,
        },
      ],
      payments: [
        {
          id: "PAY-REG-CON",
          invoiceId: "CLM-ENC-2",
          receiptNo: "RCPT-1",
          amount: 220,
          paymentDate: "2026-12-02T05:50:28.900Z",
          paymentMethod: "UPI / Digital",
          collectedBy: "Central Cashier Desk",
        },
      ],
    },
  ]),
)
store.set(
  "hospai_lab_orders_v2",
  JSON.stringify([
    {
      id: "LAB-2026-00002",
      encounterId: "ENC-2",
      umr: "PAT-100009",
      tests: [{ name: "CBC", price: 3950 }],
      billing: { status: "Pending" },
    },
  ]),
)
const updatedEnc2 = BillingDatabase.getClaims().find((c) => c.id === "CLM-ENC-2")
assert.ok(updatedEnc2)
const regItem = updatedEnc2.items.find((it) => it.category === "Registration")
assert.ok(regItem, "Registration fee line item must be present")
assert.equal(regItem.total, 20)
assert.equal(updatedEnc2.totalAmount, 4170)
assert.equal(updatedEnc2.amountPaid, 220)
assert.equal(updatedEnc2.balanceDue, 3950)
assert.equal(updatedEnc2.payments.length, 1, "Must not duplicate payments")

console.log("ALL 10 OP-TO-BILLING FRONTEND SCENARIOS PASSED")
