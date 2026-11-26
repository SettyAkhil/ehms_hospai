import "./shim"
import { db } from "../src/services/db"

/**
 * The server records each step of an OP visit. This browser follows it forward (never back), saves vitals on the server
 * first, and tells the server when a visit is called or a consultation starts and ends.
 */
let failed = 0
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  -> " + detail}`)
  if (!ok) failed++
}

let queue: any[] = []
const calls: { url: string; body: any }[] = []
let replies: Record<string, { status: number; body: any }> = {}

;(globalThis as any).fetch = async (url: string, init: any = {}) => {
  const path = String(url)
  if (path.includes("/api/queue")) return new Response(JSON.stringify({ queue }), { status: 200, headers: { "content-type": "application/json" } })
  calls.push({ url: path, body: init.body ? JSON.parse(init.body) : undefined })
  const key = Object.keys(replies).find((k) => path.includes(k))
  const r = key ? replies[key] : { status: 200, body: { status: "ok" } }
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json" } })
}
const settle = () => new Promise((r) => setTimeout(r, 30))

const row = (over: Record<string, unknown> = {}) => ({
  id: 601, patient_id: "PAT-S1", patient_name: "Sana Iyer", status: "checked_in", op_status: "doctor_assigned", doctor_name: "Dr. Test Rao",
  department: "General Medicine", appointment_date: new Date().toISOString(), token_no: 3, payment_hold: 0, payment_hold_released_at: null, ...over,
})
const visit = (id = 601) => db.getEncounters().find((e) => (e as any).dbAppointmentId === id) as any

async function main() {
  // ---- the server's step moves the visit forward, never back
  queue = [row()]
  await db.syncOPVisitsWithBackend()
  check("a booked visit shows as Doctor Assigned", visit()?.status === "Doctor Assigned", visit()?.status)

  queue = [row({ op_status: "vitals_done" })]
  await db.syncOPVisitsWithBackend()
  check("vitals taken on another desk move it to In Queue", visit()?.status === "In Queue", visit()?.status)

  queue = [row({ op_status: "called" })]
  await db.syncOPVisitsWithBackend()
  check("a call from another desk moves it to Awaiting Consultation", visit()?.status === "Awaiting Consultation", visit()?.status)

  queue = [row({ op_status: "paid" })]
  await db.syncOPVisitsWithBackend()
  check("an older step never moves it back", visit()?.status === "Awaiting Consultation", visit()?.status)

  queue = [row({ status: "in_consultation", op_status: "in_consultation" })]
  await db.syncOPVisitsWithBackend()
  check("the doctor starting elsewhere shows as Under Consultation", visit()?.status === "Under Consultation", visit()?.status)

  queue = [row({ op_status: "called" })]
  await db.syncOPVisitsWithBackend()
  check("a stale 'checked in' row does not pull a consulting patient back to the queue", visit()?.status === "Under Consultation", visit()?.status)

  // ---- vitals are saved on the server first
  db.resetDatabase()
  queue = [row({ id: 602, patient_id: "PAT-S2", patient_name: "Tara Sen" })]
  await db.syncOPVisitsWithBackend()
  const v602 = visit(602)
  calls.length = 0
  replies = {}
  await db.recordVitals(v602.id, { bp: "120/80", pulse: "76", temp: "98.6", spo2: "98", weight: "60", notes: "" } as any, "Nurse A")
  check("vitals go to the visit's own endpoint", calls.some((c) => c.url.includes("/api/op/visits/602/vitals") && c.body.pulse === 76 && c.body.bp === "120/80"), JSON.stringify(calls))
  check("and not the older patient-level one", !calls.some((c) => c.url.includes("/api/patients/")), JSON.stringify(calls))
  check("the visit then moves to In Queue", visit(602)?.status === "In Queue", visit(602)?.status)

  // ---- the server refuses vitals while the bill is unpaid: nothing changes here
  db.resetDatabase()
  queue = [row({ id: 603, patient_id: "PAT-S3", patient_name: "Uma Rao", payment_hold: 1 })]
  await db.syncOPVisitsWithBackend()
  const v603 = visit(603)
  replies = { "/vitals": { status: 409, body: { error: "payment_pending", message: "The consultation bill is unpaid; vitals cannot be taken yet" } } }
  let message = ""
  try { await db.recordVitals(v603.id, { bp: "110/70", pulse: "70", temp: "", spo2: "", weight: "", notes: "" } as any, "Nurse A") } catch (e: any) { message = e?.message || "" }
  check("an unpaid visit's vitals are refused with the server's reason", /unpaid/i.test(message), message)
  check("and the visit did not move or keep the vitals", visit(603)?.status !== "In Queue" && !visit(603)?.timestamps?.vitalsRecorded, JSON.stringify(visit(603)?.timestamps))

  // ---- calling through, starting and finishing a consultation tell the server
  db.resetDatabase()
  replies = {}
  queue = [row({ id: 604, patient_id: "PAT-S4", patient_name: "Vik Das", op_status: "vitals_done" })]
  await db.syncOPVisitsWithBackend()
  const v604 = visit(604)
  calls.length = 0
  db.callToDoctor(v604.id, "OP Desk")
  await settle()
  check("calling a visit through tells the server", calls.some((c) => c.url.includes("/api/op/visits/604/call")), JSON.stringify(calls))

  calls.length = 0
  db.updateEncounter(v604.id, { status: "Under Consultation" })
  await settle()
  check("starting the consultation tells the server", calls.some((c) => c.url.includes("/api/op/visits/604/status") && c.body.status === "in_consultation"), JSON.stringify(calls))

  calls.length = 0
  db.updateEncounter(v604.id, { status: "Consultation Completed" })
  await settle()
  check("finishing the consultation tells the server", calls.some((c) => c.url.includes("/api/op/visits/604/status") && c.body.status === "completed"), JSON.stringify(calls))

  calls.length = 0
  db.updateEncounter(v604.id, { chiefComplaint: "cough" })
  await settle()
  check("an update that changes no step tells the server nothing", calls.length === 0, JSON.stringify(calls))

  // ---- a held visit is not called through, here or on the server
  db.resetDatabase()
  queue = [row({ id: 605, patient_id: "PAT-S5", patient_name: "Wen Pai", payment_hold: 1, op_status: "awaiting_payment" })]
  await db.syncOPVisitsWithBackend()
  const v605 = visit(605)
  calls.length = 0
  db.callToDoctor(v605.id, "OP Desk")
  await settle()
  check("a held visit is not called through and the server is not asked", calls.length === 0 && !visit(605)?.timestamps?.calledToDoctor, JSON.stringify(calls))

  // ---- a refusal from the server never throws into the screen that raised it
  db.resetDatabase()
  replies = { "/status": { status: 409, body: { error: "payment_pending" } } }
  queue = [row({ id: 606, patient_id: "PAT-S6", patient_name: "Xia Ong" })]
  await db.syncOPVisitsWithBackend()
  let threw = false
  try { db.updateEncounter(visit(606).id, { status: "Under Consultation" }); await settle() } catch { threw = true }
  check("a server refusal of a step does not break the screen", !threw)

  // ---- a visit the server never saw is left alone
  db.resetDatabase()
  replies = {}
  const local = db.registerNewPatient(
    { firstName: "Local", lastName: "Only", age: 40, sex: "Male", phone: "9000000088", dept: "General Medicine", chiefComplaint: "cough" },
    { patient_id: "PAT-L2", encounter_id: "ENC-L2", op_number: "OP-L2" },
  )
  calls.length = 0
  db.updateEncounter(local.encounter.id, { status: "Under Consultation" })
  db.callToDoctor(local.encounter.id, "OP Desk")
  await settle()
  check("no server calls for a visit that never reached the server", calls.length === 0, JSON.stringify(calls))

  console.log(failed ? `\n${failed} FAILED` : "\nAll checks passed")
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
