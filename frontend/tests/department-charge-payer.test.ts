/** A department charge with no payer must not acquire an invented insurer or become self-pay. */
import "./shim"
import assert from "node:assert/strict"
import { BillingDatabase } from "../src/services/billingDb"

const item = { id: "i1", code: "IP-BED", description: "Room", category: "Room / Bed Charges" as const, cptCode: "99231", quantity: 1, unitPrice: 1000, total: 1000, insuranceCovered: 0, patientPayable: 1000 }
const base = { patientId: "UMR900001", mrn: "900001", patientName: "Synthetic Patient", encounterId: "ADM-900001", items: [item] }

// no payer supplied
const created = BillingDatabase.createDepartmentCharge(base)
assert.equal(created.insuranceProvider, "")
assert.equal(created.policyNumber, "")

const ledger = BillingDatabase.getUmrLedger("UMR900001")
assert.equal(ledger.insuranceProvider, "")
assert.equal(ledger.policyNumber, "")

// cannot be invoiced as self-pay or as insured until someone records the payer
assert.throws(() => BillingDatabase.convertDepartmentChargeToInvoice(created.id, "Tester"), /Payer not recorded/)
assert.throws(() => BillingDatabase.consolidateHospitalStayInvoices("ADM-900001", "Tester"), /Payer not recorded/)

// a recorded payer is kept, including across a later update that carries none
BillingDatabase.createDepartmentCharge({ ...base, insuranceProvider: "Synthetic TPA", policyNumber: "P-1" })
const updated = BillingDatabase.createDepartmentCharge({ ...base, insuranceProvider: undefined })
assert.equal(updated.insuranceProvider, "Synthetic TPA")
assert.equal(updated.policyNumber, "P-1")

// no assumed 80% cover: only the coverage recorded on the item counts
const claim = BillingDatabase.consolidateHospitalStayInvoices("ADM-900001", "Tester")
assert.equal(claim.insurancePortion, 0)
assert.equal(claim.patientPortion, 1000)

console.log("PASS department charge payer")
process.exit(0)
