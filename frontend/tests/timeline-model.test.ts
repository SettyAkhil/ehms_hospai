import { buildTimeline } from "../src/lib/timelineModel"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const rows = buildTimeline(
  [{ id: 1, event_type: "registered", description: "Visit booked", actor: "Reception", created_at: "2026-12-16T09:00:00Z" }, { id: 2, event_type: "pharmacy_dispatch", description: "RX-1 sent", actor: "Dr A", created_at: "2026-12-16T09:40:00Z" }],
  [{ at: "2026-12-16T09:20:00Z", kind: "FACT_REJECTED", actor: "Dr A", drug_name: "(consultation fact)", detail: "symptom: fever" }, { at: "2026-12-16T09:25:00Z", kind: "EVALUATED", actor: "Dr A", version: "2026.12-abc", detail: "1 critical, 0 warning" }, { at: "2026-12-16T09:30:00Z", kind: "CONTEXT_CORRECTED", actor: "Dr A", drug_name: "(patient context)", detail: "age: use_consultation 52" }, { at: "2026-12-16T09:35:00Z", kind: "AI_DECISION", actor: "Dr A", version: "2026.12-abc", detail: "acknowledged" }],
)
check("sorted oldest first", rows.map((r) => r.at).join() === [...rows.map((r) => r.at)].sort().join())
check("order transmission is its own category", rows.find((r) => r.title === "Pharmacy dispatch")?.category === "Orders")
check("a rejected fact is a consultation event with who and what", rows.some((r) => r.category === "Consultation" && r.title.includes("rejected") && r.actor === "Dr A" && r.detail === "symptom: fever"))
check("the safety check row carries its rule-set version", rows.find((r) => r.title === "Safety check run")?.version === "2026.12-abc")
check("a patient-check correction reads as such, without a fake drug name", rows.some((r) => r.category === "Patient check" && !r.detail.includes("(patient context)")))
check("the doctor's decision on the AI review is a Decision", rows.some((r) => r.category === "Decision" && r.title.includes("AI review")))
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
