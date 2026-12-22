import assert from "node:assert/strict"
import { db } from "../src/services/db"

const store = new Map<string, string>()
;(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

let queue: any[] = []
;(globalThis as any).fetch = async (url: string) => {
  if (url.endsWith("/api/queue")) return new Response(JSON.stringify({ queue }), { status: 200, headers: { "Content-Type": "application/json" } })
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } })
}

const row = (extra: any = {}) => ({
  id: 7, appointment_id: 7, patient_id: "PAT-1", patient_name: "Test Patient", status: "checked_in", op_status: "doctor_assigned",
  doctor_name: "Dr. Rao", department: "General Medicine", appointment_date: "2026-12-16", chief_complaint: "", ...extra,
})

async function run() {
  // 1. The visit first reaches this browser at booking: no vitals, no complaint yet.
  queue = [row()]
  await db.syncOPVisitsWithBackend()
  let enc = db.getEncounters().find((e) => e.umr === "PAT-1")!
  assert.ok(enc, "the visit is created")
  assert.equal(enc.chiefComplaint, "", "an unrecorded complaint is blank, not 'OP Visit'")
  assert.equal(enc.vitals?.bp ?? "", "")
  console.log("PASS  a booked visit has no invented complaint or vitals")

  // 2. The nurse (another desk) records vitals and the complaint is entered: the next poll must update the visit this browser already has.
  queue = [row({ op_status: "vitals_done", chief_complaint: "Fever for two days", vitals: { bp: "128/84", pulse: "88", temperature: "100.4", spo2: "97", weight: "62", notes: "", recorded_by: "Nurse A", recorded_at: "2026-12-16T10:05:00" } })]
  await db.syncOPVisitsWithBackend()
  enc = db.getEncounters().find((e) => e.umr === "PAT-1")!
  assert.equal(enc.vitals?.bp, "128/84")
  assert.equal(enc.vitals?.pulse, "88")
  assert.equal(enc.vitals?.temp, "100.4")
  assert.equal(enc.vitals?.spo2, "97")
  assert.equal(enc.timestamps?.vitalsBy, "Nurse A")
  assert.ok(enc.timestamps?.vitalsRecorded)
  assert.equal(enc.chiefComplaint, "Fever for two days")
  assert.equal(enc.status, "In Queue")
  console.log("PASS  vitals and complaint recorded elsewhere reach a visit already held")

  // 3. A complaint the doctor already has is not overwritten, and a later poll without vitals does not wipe the ones held.
  queue = [row({ op_status: "vitals_done", chief_complaint: "Something else", vitals: undefined })]
  await db.syncOPVisitsWithBackend()
  enc = db.getEncounters().find((e) => e.umr === "PAT-1")!
  assert.equal(enc.chiefComplaint, "Fever for two days")
  assert.equal(enc.vitals?.bp, "128/84")
  console.log("PASS  existing complaint and vitals are kept")
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
