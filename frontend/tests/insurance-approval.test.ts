import "./shim"
import { InsuranceEngineService as E } from "../src/services/insuranceDb"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

function assertThrows(fn: () => unknown, msg: string) {
  let threw = false
  try {
    fn()
  } catch {
    threw = true
  }
  if (!threw) throw new Error(msg)
}

const policy: any = {
  insurerName: "Care Health Insurance",
  tpaName: "Medi Assist TPA",
  policyNumber: "POL-APP-101",
  memberId: "MEM-101",
  sumInsured: 500000,
  balanceAvailable: 500000,
  roomRentPerDay: 5000,
  icuRentPerDay: 10000,
  copayPercentage: 10,
}

// 1. Completing intake / doc upload leaves case pending (never auto-eligible or auto-approved)
const c1 = E.openEncounterCase(
  {
    patientId: "UMR-APP-1",
    patientName: "Test Intake Patient",
    encounterType: "IP",
    department: "General Medicine",
  },
  policy,
)
assert(c1.status === "ELIGIBILITY_PENDING", `Expected ELIGIBILITY_PENDING, got ${c1.status}`)
assert(c1.approvedPreAuthAmount === 0, "Expected approvedPreAuthAmount === 0 after intake")

// Uploading & verifying docs does not auto-approve
c1.documents.forEach((d) => {
  if (d.isMandatory) {
    E.uploadDocument(c1.id, d.id, "tpa-card.jpg")
    E.verifyDocument(c1.id, d.id, true)
  }
})
assert(E.getClaimById(c1.id)!.status === "ELIGIBILITY_PENDING", "Doc upload/OCR must not mark case eligible or approved")
assertThrows(
  () => E.recordPreAuthResponse(c1.id, { outcome: "Approved", amount: 50000, approvalCode: "AUTH-1", note: "ok" }),
  "Must not approve before eligibility & pre-auth submission",
)

// 2. Submitting pre-auth (e.g. email dispatch) keeps case pending insurer response
E.recordEligibility(c1.id, { status: "Eligible", balanceAvailable: 500000, inNetwork: true } as any)
E.savePreAuthDraft(c1.id, {
  diagnosis: "Acute Appendicitis",
  clinicalSummary: "Needs laparoscopic appendectomy",
  treatingDoctor: "Dr. Rao",
  admissionType: "Planned",
  procedureCodes: [],
  estimatedOtherCharges: 80000,
  estimatedHospitalStayDays: 3,
})
E.sendInsurerEmail(c1.id, {
  purpose: "Pre-Auth",
  to: "preauth@carehealth.example",
  subject: "Pre-Auth Request",
  body: "Attached pre-auth",
  attachmentIds: [],
})
assert(E.getClaimById(c1.id)!.status === "PREAUTH_SUBMITTED", "Email dispatch must leave case in PREAUTH_SUBMITTED")
assert(E.getClaimById(c1.id)!.approvedPreAuthAmount === 0, "Email dispatch must not set approvedPreAuthAmount")

// 3a. Query requires details, keeps case pending/queried, preserves history, allows resubmit
assertThrows(
  () => E.recordPreAuthResponse(c1.id, { outcome: "Query", note: "   " }),
  "Query without details must be rejected",
)
E.recordPreAuthResponse(c1.id, { outcome: "Query", note: "Provide USG abdomen report", respondedAt: "2026-11-27" })
const afterQuery = E.getClaimById(c1.id)!
assert(afterQuery.status === "PREAUTH_QUERY", `Expected PREAUTH_QUERY, got ${afterQuery.status}`)
assert(afterQuery.approvedPreAuthAmount === 0, "Query must keep approvedPreAuthAmount === 0")
assert(afterQuery.preAuth?.responseHistory?.length === 1, "Query must be recorded in responseHistory")

// Resubmit after query
E.submitPreAuth(c1.id, "Email", "MAIL-TEST-2")
assert(E.getClaimById(c1.id)!.status === "PREAUTH_SUBMITTED", "Resubmit after query must move back to PREAUTH_SUBMITTED")

// 3b. Rejection requires reason, keeps case unapproved, preserves history
const c2 = E.openEncounterCase(
  {
    patientId: "UMR-APP-2",
    patientName: "Rejected Patient",
    encounterType: "IP",
    department: "Surgery",
  },
  policy,
)
c2.documents.forEach((d) => {
  if (d.isMandatory) {
    E.uploadDocument(c2.id, d.id, "doc.pdf")
    E.verifyDocument(c2.id, d.id, true)
  }
})
E.recordEligibility(c2.id, { status: "Eligible", balanceAvailable: 500000, inNetwork: true } as any)
E.savePreAuthDraft(c2.id, {
  diagnosis: "Cosmetic procedure",
  clinicalSummary: "Elective",
  treatingDoctor: "Dr. Sen",
  admissionType: "Planned",
  procedureCodes: [],
  estimatedOtherCharges: 60000,
  estimatedHospitalStayDays: 2,
})
E.submitPreAuth(c2.id, "Email", "MAIL-REJ-1")
assertThrows(
  () => E.recordPreAuthResponse(c2.id, { outcome: "Rejected", note: "" }),
  "Rejection without reason must be rejected",
)
E.recordPreAuthResponse(c2.id, { outcome: "Rejected", note: "Excluded under policy clause 4.2", respondedAt: "2026-11-27" })
const afterReject = E.getClaimById(c2.id)!
assert(afterReject.status === "PREAUTH_REJECTED", `Expected PREAUTH_REJECTED, got ${afterReject.status}`)
assert(afterReject.approvedPreAuthAmount === 0, "Rejected case must remain unapproved")
assert(afterReject.preAuth?.responseHistory?.[0]?.note === "Excluded under policy clause 4.2", "Rejection reason must be preserved")

// 4. Only recorded approval with required code & amount enables approved state and preserves history across reload
assertThrows(
  () => E.recordPreAuthResponse(c1.id, { outcome: "Approved", amount: 75000, approvalCode: "", note: "ok" }),
  "Approval without code must fail",
)
assertThrows(
  () => E.recordPreAuthResponse(c1.id, { outcome: "Approved", amount: 0, approvalCode: "AUTH-999", note: "ok" }),
  "Approval without positive amount must fail",
)
E.recordPreAuthResponse(c1.id, {
  outcome: "Approved",
  amount: 75000,
  approvalCode: "AUTH-CARE-999",
  note: "Approved with 10% co-pay",
  respondedAt: "2026-11-27",
  allowedRoomCategory: "Semi-Private",
})

// Re-read from localStorage (simulating page refresh)
const reloaded = E.getClaimById(c1.id)!
assert(reloaded.status === "TREATMENT_IN_PROGRESS", `Expected TREATMENT_IN_PROGRESS, got ${reloaded.status}`)
assert(reloaded.approvedPreAuthAmount === 75000, "Approved amount must persist")
assert(reloaded.preAuth?.approvalCode === "AUTH-CARE-999", "Approval code must persist")
assert(reloaded.preAuth?.respondedAt === "2026-11-27", "Response date must persist")
assert(reloaded.preAuth?.allowedRoomCategory === "Semi-Private", "Allowed room category must persist")
assert((reloaded.preAuth?.responseHistory?.length ?? 0) === 2, `Expected 2 history entries (Approved + prior Query), got ${reloaded.preAuth?.responseHistory?.length}`)

console.log("PASS  All insurer approval handling checks passed!")
process.exit(0)
