import "./shim"
import { buildCaseReviewRequest, recordReviewDecision, requestCaseReview } from "../src/services/smartrx"
import { formatAnswer } from "../src/lib/aiQuestionAnswer"

let failed = 0
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failed++; console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail)) }
const stub = (status: number, json: unknown) => { ;(globalThis as any).fetch = async () => new Response(JSON.stringify(json), { status, headers: { "Content-Type": "application/json" } }) }

const input: any = {
  patient: { patientId: "P1", age: 40, sex: "Male", weightKg: 70, allergies: ["Penicillin"], diagnosis: "Pharyngitis", baselineConditions: ["Asthma"] },
  symptomsPresent: ["Fever"], symptomsDenied: ["Cough"], history: "3 days", examination: "throat congested", prescriptionText: "Rx: Diclofenac\nInvestigations: CBC",
  medicines: [{ name: "Diclofenac", strength: "50mg" }, { name: "  " }],
}
const req = buildCaseReviewRequest(input)
check("symptoms present and denied are sent separately", req.symptoms_present[0] === "Fever" && req.symptoms_denied[0] === "Cough")
check("the prescription text is sent as written", req.prescription_text === "Rx: Diclofenac\nInvestigations: CBC")
check("blank medicines are dropped", req.medicines.length === 1 && req.medicines[0].medicine === "Diclofenac")
check("the exact safety-check request is sent, so the server runs the rules engine itself", req.evaluation.patient_id === "P1" && req.evaluation.items?.[0]?.medicine === "Diclofenac")
check("the client no longer sends engine findings for the model to rely on", !("engine_findings" in req))
check("allergies and conditions travel with the patient", req.patient.allergies?.[0] === "Penicillin" && req.patient.conditions?.[0] === "Asthma")
check("nothing is guessed for what was not entered", req.patient.potassium === undefined && req.patient.pregnant === undefined)

async function main() {
  stub(200, { status: "ok", advisory: true, deterministic: { ran: true, alerts: [{ id: "a", severity: "critical", title: "T" }] }, summary: "s", concerns: [], gaps: ["g"], alternatives: [] })
  const got = await requestCaseReview(input)
  check("a review is returned with the engine's findings", got.gaps[0] === "g" && got.deterministic.alerts[0].severity === "critical")
  stub(200, { status: "unavailable", reason: "error", deterministic: { ran: true, alerts: [{ id: "a", severity: "critical", title: "T" }] }, summary: "", concerns: [], gaps: [], alternatives: [] })
  const down = await requestCaseReview(input)
  check("an unavailable model still carries the engine's findings", down.status === "unavailable" && down.deterministic.alerts.length === 1)
  stub(500, { error: "x" })
  check("a server error is an unavailable review", (await requestCaseReview(input)).status === "unavailable")
  ;(globalThis as any).fetch = async () => { throw new Error("offline") }
  check("a network failure is an unavailable review", (await requestCaseReview(input)).status === "unavailable")
  // asynchronous mode: the engine's findings come at once, the AI part from the stored session
  const det = { ran: true, alerts: [{ id: "a", severity: "critical", title: "T" }] }
  const pending = { status: "pending", session_id: "S1", deterministic: det, conclusion: "engine only" }
  const full = { status: "ok", advisory: true, deterministic: det, summary: "", concerns: [], gaps: ["done"], alternatives: [] }
  let polls = 0
  ;(globalThis as any).fetch = async (url: string) => {
    const body = String(url).includes("/case-review/S1") ? (++polls < 3 ? { ai_status: "pending", report: pending } : { ai_status: "ok", report: full }) : pending
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  const later = await requestCaseReview(input, { intervalMs: 1, maxPolls: 10 })
  check("a pending review is polled until the AI part is ready", later.status === "ok" && later.gaps[0] === "done" && later.session_id === "S1" && polls === 3)
  ;(globalThis as any).fetch = async (url: string) => new Response(JSON.stringify(String(url).includes("/case-review/S1") ? { ai_status: "pending", report: pending } : pending), { status: 200, headers: { "Content-Type": "application/json" } })
  const stuck = await requestCaseReview(input, { intervalMs: 1, maxPolls: 3 })
  check("a review that never finishes is unavailable and keeps the engine's findings", stuck.status === "unavailable" && stuck.deterministic.alerts.length === 1 && stuck.session_id === "S1")
  // real progress: the stages the server reports while the review runs reach the screen, in order
  let bodySent = ""
  let n = 0
  ;(globalThis as any).fetch = async (url: string, init?: any) => {
    if (!String(url).includes("/case-review/S1")) { bodySent = String(init?.body ?? ""); return new Response(JSON.stringify(pending), { status: 200, headers: { "Content-Type": "application/json" } }) }
    n++
    const stages = n === 1 ? [{ key: "engine", label: "Rules", state: "running" }] : [{ key: "engine", label: "Rules", state: "done", detail: "2 finding(s)" }, { key: "model", label: "AI", state: "running" }]
    return new Response(JSON.stringify(n < 3 ? { ai_status: "pending", report: pending, stages } : { ai_status: "ok", report: full, stages }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  const seenStages: any[][] = []
  await requestCaseReview(input, { intervalMs: 1, maxPolls: 10, onStages: (st) => seenStages.push(st) })
  check("the review is asked for asynchronously so progress can be shown", JSON.parse(bodySent).async === true)
  check("each poll hands the server's stages to the screen", seenStages.length === 3 && seenStages[0][0].state === "running" && seenStages[2][0].detail === "2 finding(s)")
  const withRecords = buildCaseReviewRequest({ ...input, records: { labs: [{ name: "Serum creatinine", value: "1.9" }], radiology: [] } }) as any
  check("lab and radiology results go with the request only when there are some", withRecords.screen_records?.labs?.length === 1 && (buildCaseReviewRequest({ ...input, records: { labs: [], radiology: [] } }) as any).screen_records === undefined)
  stub(201, { status: "ok" })
  check("a decision is recorded", (await recordReviewDecision("abc", "acknowledged", "seen")) === true)
  stub(404, { error: "not found" })
  check("a decision that could not be stored is reported", (await recordReviewDecision("abc", "dismissed")) === false)
  check("yes, no and unknown answers", formatAnswer({}, { kind: "yes" }) === "Yes" && formatAnswer({}, { kind: "no" }) === "No" && formatAnswer({}, { kind: "unknown" }) === "Not known")
  check("a number keeps its unit and rejects text", formatAnswer({ answer_type: "number", unit: "days" }, { kind: "value", value: "3" }) === "3 days" && formatAnswer({ answer_type: "number" }, { kind: "value", value: "abc" }) === null)
  check("a date must be a real date string", formatAnswer({ answer_type: "date" }, { kind: "value", value: "2026-12-01" }) === "2026-12-01" && formatAnswer({ answer_type: "date" }, { kind: "value", value: "yesterday" }) === null)
  check("free text and a blank answer", formatAnswer({ answer_type: "text" }, { kind: "value", value: " left knee " }) === "left knee" && formatAnswer({ answer_type: "text" }, { kind: "value", value: "  " }) === null)
  console.log(failed ? `\n${failed} FAILED` : "\nall passed")
  process.exit(failed ? 1 : 0)
}
main()
