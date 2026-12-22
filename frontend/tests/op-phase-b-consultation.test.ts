import assert from "node:assert/strict"
import { db } from "../src/services/db"
import { DoctorPortalDatabase } from "../src/services/doctorPortalDb"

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
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

const calls: { url: string; method: string; body: any }[] = []

;(globalThis as any).fetch = async (url: string, init?: RequestInit) => {
  const method = init?.method || "GET"
  const body = init?.body ? JSON.parse(String(init.body)) : undefined
  calls.push({ url, method, body })

  if (url.endsWith("/consultation") && method === "PUT") {
    if (body?.smartrx_unacknowledged_criticals?.length) {
      return new Response(
        JSON.stringify({
          error: "smartrx_ack_required",
          message: "Critical SmartRx medication alerts must be acknowledged before sending",
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      )
    }
    return new Response(
      JSON.stringify({ status: "ok", op_status: "completed", consultation_id: 77, prescription_id: 88 }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/further-action") && method === "POST") {
    if (body?.action === "admit" && !body?.concern_doctor) {
      return new Response(
        JSON.stringify({ error: "concern_doctor_required", message: "Concern doctor is required when admitting a patient" }),
        { status: 422, headers: { "Content-Type": "application/json" } },
      )
    }
    return new Response(
      JSON.stringify({ status: "ok", further_action: body?.action || "none" }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/timeline") && method === "GET") {
    return new Response(
      JSON.stringify({
        timeline: [
          { id: 1, event_type: "Registered", description: "OP Visit Registered", actor: "frontdesk", created_at: "2026-11-26T10:00:00Z" },
          { id: 2, event_type: "Consultation Completed", description: "Diagnosis: Viral Fever", actor: "dr.mehta", created_at: "2026-11-26T10:20:00Z" },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
}

async function run() {
  // 1. Seed a local encounter with dbAppointmentId and a local consultation
  store.set(
    "hospai_db_op_encounters_v1",
    JSON.stringify([
      {
        id: "ENC-PB-1",
        dbAppointmentId: 501,
        umr: "UMR-PB-1",
        opNumber: "OP-PB-1",
        patientName: "Phase B Patient",
        age: 34,
        sex: "Female",
        phone: "9999999999",
        dept: "General Medicine",
        assignedDoctor: "Dr. Mehta",
        status: "Under Consultation",
        registrationTime: "2026-11-26T10:00:00Z",
        chiefComplaint: "Fever",
        symptoms: ["Fever"],
        vitals: { bp: "120/80", pulse: "78", temp: "100.4", spo2: "98", weight: "60", notes: "" },
        timestamps: { arrival: "10:00 AM" },
      },
    ]),
  )

  const record: any = {
    id: "CONS-1",
    encounterId: "ENC-PB-1",
    umr: "UMR-PB-1",
    patientName: "Phase B Patient",
    opNumber: "OP-PB-1",
    doctorId: "DOC-1",
    doctorName: "Dr. Mehta",
    department: "General Medicine",
    createdAt: "2026-11-26T10:15:00Z",
    updatedAt: "2026-11-26T10:15:00Z",
    rawText: "Paracetamol 500mg",
    aiEngine: "manual",
    diagnosis: "Viral Fever",
    advice: "Rest and fluids",
    summary: "Acute viral fever",
    medications: [{ name: "Paracetamol", strength: "500mg", dosage: "1 Tab", frequency: "TID", duration: "3 days", route: "Oral" }],
    labTests: [],
    unclassified: [],
    dispatch: "Draft",
  }

  // 2. Unacknowledged critical alert blocks server sync
  const blocked = await DoctorPortalDatabase.syncConsultationToServer(record, { dbAppointmentId: 501, chiefComplaint: "Fever" }, {
    smartrxUnacknowledgedCriticals: ["ALERT-1"],
  })
  assert.equal(blocked.ok, false)
  assert.match(blocked.error || "", /acknowledged/i)
  console.log("PASS  unacknowledged SmartRx critical alert blocks consultation save")

  // 3. Acknowledged SmartRx + SOAP saves consultation & Rx on server
  const saved = await DoctorPortalDatabase.syncConsultationToServer(record, { dbAppointmentId: 501, chiefComplaint: "Fever" }, {
    soap: { subjective: "Fever", objective: "100.4F", assessment: "Viral Fever", plan: "Paracetamol" },
    smartrxChecked: true,
    smartrxAcks: { "ALERT-1": { reasonCode: "clinical_judgment" } },
  })
  assert.equal(saved.ok, true)
  assert.equal(saved.consultationId, 77)
  assert.equal(saved.prescriptionId, 88)
  console.log("PASS  consultation SOAP and prescription saved on server")

  // 4. Admit disposition requires concern doctor, succeeds with concern_doctor + bed_request
  const badAdmit = await DoctorPortalDatabase.saveDispositionToServer(501, { action: "admit" })
  assert.equal(badAdmit.ok, false)
  const goodAdmit = await DoctorPortalDatabase.saveDispositionToServer(501, {
    action: "admit",
    concern_doctor: "Dr. Rao",
    bed_request: { ward: "ICU" },
    notes: "Monitor vitals",
  })
  assert.equal(goodAdmit.ok, true)
  console.log("PASS  finish disposition validates admit concern doctor and bed request")

  // 5. Unified timeline fetches server events
  const timeline = await DoctorPortalDatabase.fetchVisitTimeline(501)
  assert.equal(timeline.length, 2)
  assert.equal(timeline[1].event_type, "Consultation Completed")
  console.log("PASS  unified timeline loads server events")

  // 6. Browser-only consultations are never uploaded: the server is the only record, so the migration is a deliberate no-op
  store.set("hospai_doctor_consultations_v1", JSON.stringify([record]))
  const before = calls.length
  const mig = await DoctorPortalDatabase.migrateLocalConsultationsToServer()
  assert.equal(mig.migrated, 0)
  assert.equal(mig.retired, true)
  assert.equal(calls.length, before, "nothing is sent to the server")
  console.log("PASS  legacy browser consultations are not uploaded")

  assert.equal(db.getEncounters().length, 0, "no demo encounters are seeded; the test only exercises the server calls")
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
