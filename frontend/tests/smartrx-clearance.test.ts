import "./shim"
import { requestClearance, recordIntervention } from "../src/services/smartrx"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}

let last: { url: string; body: any } | null = null
function stub(status: number, json: unknown) {
  ;(globalThis as any).fetch = async (url: string, init: any) => {
    last = { url: String(url), body: init?.body ? JSON.parse(init.body) : null }
    return new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } })
  }
}
const patient = { patientId: "P1", encounterId: "E1", age: 40, sex: "Male" }
const meds = [{ name: "Paracetamol", strength: "500mg" }] as any

async function main() {
  stub(200, { cleared: true, token: "tok" })
  let r = await requestClearance(patient, meds)
  check("a cleared answer carries the token", r.kind === "cleared" && r.token === "tok", JSON.stringify(r))
  check("it asks the clearance endpoint", !!last && last.url.includes("/api/smartrx/clearance") && last.body.patient_id === "P1")
  check("no engine override is sent by default", !("engine_unavailable_override" in last!.body))

  stub(200, { cleared: false, blocking: [{ id: "a1", check: "allergy" }] })
  r = await requestClearance(patient, meds)
  check("unacknowledged criticals are reported as blocked", r.kind === "blocked" && r.blocking.length === 1)

  stub(200, { cleared: false, engine_unavailable: true, message: "down" })
  r = await requestClearance(patient, meds)
  check("an engine that could not run blocks medicines", r.kind === "engine_unavailable")

  stub(200, { cleared: true, token: "t2", engine_unavailable: true })
  r = await requestClearance(patient, meds, "Emergency, engine offline")
  check("a written reason is sent for the audited override", last!.body.engine_unavailable_override?.reason_text === "Emergency, engine offline")
  check("and the token comes back", r.kind === "cleared" && r.token === "t2")

  ;(globalThis as any).fetch = async () => {
    throw new Error("network down")
  }
  r = await requestClearance(patient, meds)
  check("a network failure never counts as cleared", r.kind === "engine_unavailable", JSON.stringify(r))

  stub(201, { status: "recorded" })
  const ok = await recordIntervention(patient, "SWAPPED", { drugName: "Augmentin", replacementDrug: "Azithromycin" })
  check("a swap is recorded", ok && last!.body.action === "SWAPPED" && last!.body.replacement_drug === "Azithromycin")

  if (failed) process.exit(1)
}
main()
