import { buildNarrative } from "../src/lib/reviewNarrative"
import { buildCaseReviewRequest } from "../src/services/smartrx"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const base: any = { status: "ok", conclusion: "", summary: "", condition_reviews: [], medicine_reviews: [], positive_observations: [], concerns: [], unverified_observations: [], gaps: [], investigations: [], alternatives: [], symptom_matches: [], questions: [], fact_reviews: [] }
const withAlert: any = { ...base, deterministic: { ran: true, check_status: "complete", alerts: [{ id: "a", severity: "critical", title: "Penicillin allergy", drug_name: "Amoxicillin", message: "Recorded allergy.", recommendation: "Choose another antibiotic." }] },
  medicine_reviews: [{ medicine: "Amoxicillin", assessment: "high_risk", benefit_for_patient: "" }, { medicine: "Paracetamol", assessment: "appropriate_within_scope", benefit_for_patient: "Relieves fever." }], gaps: ["creatinine"] }
const n = buildNarrative(withAlert)
check("the critical allergy is first and marked danger", n[0].title === "Critical safety findings" && n[0].segs.some((s) => s.mark === "danger" && /Amoxicillin/.test(s.text)))
check("medicines are described together, not one block each", n.filter((p) => p.title === "The prescription as a whole").length === 1)
check("gaps are listed as not known", n.some((p) => p.title === "Not known yet"))
const clean = buildNarrative({ ...base, deterministic: { ran: true, check_status: "complete", alerts: [] } })
check("no alerts is not described as a clearance", clean[0].segs.some((s) => /not a clearance/.test(s.text)))
const none = buildNarrative({ ...base, deterministic: { ran: false, alerts: [] } })
check("an engine that did not run is said plainly", /did not run/.test(none[0].segs[0].text))
const req: any = buildCaseReviewRequest({ patient: { patientId: "P1", diagnosis: "Type 2 diabetes", weightKg: 72, allergies: ["Amoxicillin"] }, symptomsPresent: [], symptomsDenied: [], vitals: "BP 148/92, Weight 72 kg", investigations: ["HbA1c"], medicines: [{ name: "Metformin", frequency: "BD" }] } as any)
check("the AI request carries the diagnosis, weight, vitals and ordered investigations", req.diagnosis === "Type 2 diabetes" && req.patient.weight_kg === 72 && /72 kg/.test(req.vitals) && req.investigations[0] === "HbA1c", JSON.stringify(req))
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
