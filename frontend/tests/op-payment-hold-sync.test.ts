import "./shim"
import { db, isHeldForPayment } from "../src/services/db"
import { releaseVisitHold } from "../src/services/appointmentBooking"

/**
 * The server owns the payment hold. A booking on another desk arrives here held, another desk's payment (or an authorised
 * release) lifts it, and an exception raised here is accepted only if the server agrees.
 */
let failed = 0
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`)
  if (!ok) failed++
}

let queue: any[] = []
let releaseReply: { status: number; body: any } = { status: 200, body: { status: "ok" } }
const calls: { url: string; body: any }[] = []

;(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const path = String(url)
  if (path.includes("/api/queue")) return new Response(JSON.stringify({ queue }), { status: 200, headers: { "content-type": "application/json" } })
  if (path.includes("/release-hold")) {
    calls.push({ url: path, body: JSON.parse(init.body || "{}") })
    return new Response(JSON.stringify(releaseReply.body), { status: releaseReply.status, headers: { "content-type": "application/json" } })
  }
  return new Response("{}", { status: 200, headers: { "content-type": "application/json" } })
}

const row = (over: Record<string, unknown> = {}) => ({
  id: 501, patient_id: "PAT-H1", patient_name: "Hema Rao", status: "checked_in", doctor_name: "Dr. Test Rao", department: "General Medicine",
  appointment_date: new Date().toISOString(), token_no: 7, payment_hold: 1, payment_hold_released_at: null, payment_hold_released_by: null,
  payment_hold_release_reason: null, ...over,
})
const encounter = () => db.getEncounters().find((e) => (e as any).dbAppointmentId === 501)

async function main() {
  // ---- a booking made on another desk arrives held
  queue = [row()]
  await db.syncOPVisitsWithBackend()
  let enc = encounter()
  check("a visit booked on another desk arrives", Boolean(enc))
  check("and it arrives held for payment", Boolean(enc) && isHeldForPayment(enc as any), JSON.stringify((enc as any)?.paymentHold))

  // ---- the same visit, still unpaid: nothing changes
  await db.syncOPVisitsWithBackend()
  check("still held while the server still holds it", isHeldForPayment(encounter() as any))

  // ---- another desk takes the payment: the server lifts the hold, this browser follows
  queue = [row({ payment_hold: 0, payment_hold_released_at: new Date().toISOString(), payment_hold_released_by: "payment" })]
  await db.syncOPVisitsWithBackend()
  enc = encounter()
  check("a payment taken elsewhere lifts the hold here", Boolean(enc) && !isHeldForPayment(enc as any), JSON.stringify((enc as any)?.paymentHold))
  check("and it is recorded as released by billing", (enc as any)?.paymentHoldReleasedBy === "Billing", String((enc as any)?.paymentHoldReleasedBy))

  // ---- the server's word wins over a release it never agreed to
  db.resetDatabase()
  queue = [row({ id: 504, patient_id: "PAT-H4", patient_name: "Kiran Lal" })]
  await db.syncOPVisitsWithBackend()
  const local504 = db.getEncounters().find((e) => (e as any).dbAppointmentId === 504)!
  db.releasePaymentHold(local504.id, "Reception", "released on this desk only")
  check("released on this desk only: not held here", !isHeldForPayment(db.getEncounterById(local504.id) as any))
  await db.syncOPVisitsWithBackend()
  check("the server still holds it, so the next poll holds it again", isHeldForPayment(db.getEncounterById(local504.id) as any))

  // ---- but never a visit that is already paid or being seen
  db.updateEncounter(local504.id, { paymentHold: false, billing: { status: "Paid" } as any })
  await db.syncOPVisitsWithBackend()
  check("a visit already paid here is not held again by a stale row", !isHeldForPayment(db.getEncounterById(local504.id) as any))

  // ---- an authorised release elsewhere carries its reason
  db.resetDatabase()
  queue = [row({ id: 502, patient_id: "PAT-H2", patient_name: "Ira Nair" })]
  await db.syncOPVisitsWithBackend()
  queue = [row({ id: 502, patient_id: "PAT-H2", patient_name: "Ira Nair", payment_hold: 0, payment_hold_released_at: new Date().toISOString(),
    payment_hold_released_by: "billing.supervisor", payment_hold_release_reason: "Emergency, family will pay later" })]
  await db.syncOPVisitsWithBackend()
  const exc = db.getEncounters().find((e) => (e as any).dbAppointmentId === 502) as any
  check("an exception made elsewhere is applied with who and why", !isHeldForPayment(exc) && exc.paymentHoldReleasedBy === "billing.supervisor" && exc.paymentHoldReleaseReason === "Emergency, family will pay later",
    JSON.stringify([exc?.paymentHold, exc?.paymentHoldReleasedBy, exc?.paymentHoldReleaseReason]))

  // ---- releasing from this desk goes to the server first
  db.resetDatabase()
  queue = [row({ id: 503, patient_id: "PAT-H3", patient_name: "Om Das" })]
  await db.syncOPVisitsWithBackend()
  const mine = db.getEncounters().find((e) => (e as any).dbAppointmentId === 503)!
  calls.length = 0
  releaseReply = { status: 200, body: { status: "ok" } }
  await releaseVisitHold(mine.id, "Authorised by the medical superintendent")
  check("the release is sent to the server with its reason", calls.length === 1 && calls[0].url.includes("/api/op/visits/503/release-hold") && calls[0].body.reason === "Authorised by the medical superintendent", JSON.stringify(calls))

  releaseReply = { status: 409, body: { error: "This visit is not held for payment" } }
  let threw = false
  try { await releaseVisitHold(mine.id, "Already paid elsewhere") } catch { threw = true }
  check("a visit the server was not holding is not an error", !threw)

  releaseReply = { status: 403, body: { error: "forbidden" } }
  let status: number | undefined
  try { await releaseVisitHold(mine.id, "No billing rights here") } catch (e: any) { status = e?.status }
  check("a refusal for missing billing rights is reported, not swallowed", status === 403, String(status))

  // ---- a visit the server never saw has nothing to release there
  const local = db.registerNewPatient(
    { firstName: "Local", lastName: "Only", age: 40, sex: "Male", phone: "9000000077", dept: "General Medicine", chiefComplaint: "cough" },
    { patient_id: "PAT-L1", encounter_id: "ENC-L1", op_number: "OP-L1" },
  )
  calls.length = 0
  await releaseVisitHold(local.encounter.id, "Local only visit")
  check("no server call for a visit that never reached the server", calls.length === 0, JSON.stringify(calls))

  console.log(failed ? `\n${failed} FAILED` : "\nAll checks passed")
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
