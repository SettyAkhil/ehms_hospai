import "./shim"
import React from "react"
import { renderToString } from "react-dom/server"
import SmartRxPanel from "../src/components/doctor/SmartRxPanel"
import { GuidelineReferenceView, medicineLookupNames, medicineSearchTerm } from "../src/components/doctor/GuidelineReference"
import { buildRequest, splitSymptoms, type SmartRxAlert, type SmartRxOutcome } from "../src/services/smartrx"

let failed = 0
const results: string[] = []
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  results.push((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
// React's server renderer separates adjacent text pieces with <!-- --> markers; they are invisible in a browser
const html = (node: React.ReactElement) => renderToString(node).replace(/<!-- -->/g, "")
const ok = (alerts: SmartRxAlert[], extra: Record<string, unknown> = {}): SmartRxOutcome => ({
  kind: "ok", result: { status: "ok", check_status: "complete", partial_reasons: [], alerts, rule_set_version: "2026.12.01-abc", engine_version: "1.1.0", ...extra },
})
const panel = (state: any) => html(<SmartRxPanel state={state} acks={{}} onAcknowledge={() => {}} />)
const item = (over: Record<string, unknown>) => ({ index: 0, input: "Diclofenac 50 mg", matched: true, ingredients: ["Diclofenac"], ...over })
const notCovered = { verdict: "not_covered", label: "No rule on file · verify manually", message: "nothing was checked", suggestion: "Check it yourself" }
const withDrug = (assessment: Record<string, unknown>, extra: Record<string, unknown> = {}, ai?: unknown) =>
  panel({ status: "ready", aiReview: ai, outcome: ok([], { items: [item({ assessment })], coverage: { drugs_without_rules: ["Diclofenac 50 mg"] }, ...extra }) })

// ── a recognised drug with no rule must never read as "checked and safe" ──────────────────────────
const noRule = withDrug(notCovered)
check("a drug with no rule gets a banner naming it", /data-testid="smartrx-no-rule-banner"/.test(noRule) && /No safety rule on file for:/.test(noRule) && /Diclofenac 50 mg/.test(noRule))
check("a drug with no rule is not shown as safe", /No rule on file · verify/.test(noRule) && !/Passed \/ Safe/.test(noRule))

const aiOkay = withDrug(notCovered, {}, { status: "ok", overall_summary: "", items: [{ medicine: "Diclofenac 50 mg", verdict: "okay", treats_condition: "pain", alert: null, suggestion: "" }] })
check("the AI review cannot turn a no-rule drug green", /No rule on file · verify/.test(aiOkay) && !/Passed \/ Safe/.test(aiOkay))

const aiAvoid = withDrug(notCovered, {}, { status: "ok", overall_summary: "", items: [{ medicine: "Diclofenac 50 mg", verdict: "avoid", treats_condition: "pain", alert: "kidney", suggestion: "" }] })
check("a warning from the AI review is still shown for a no-rule drug", /High Risk \/ Avoid/.test(aiAvoid))

const partly = panel({ status: "ready", outcome: ok([], {
  items: [item({ input: "Metformin 500", assessment: { verdict: "okay", label: "No alerts · partly covered", message: "m", suggestion: "s" } })],
  coverage: { drugs_without_rules: [] },
}) })
check("no banner when every drug has some rule", !/smartrx-no-rule-banner/.test(partly))
check("a partly covered drug is not called plainly safe", /partly checked/.test(partly) && !/Passed \/ Safe/.test(partly))

const fullyCovered = panel({ status: "ready", outcome: ok([], {
  items: [item({ input: "Metformin 500", assessment: { verdict: "okay", label: "Okay · No safety alerts", message: "m", suggestion: "s" } })],
  coverage: { drugs_without_rules: [] },
}) })
check("a drug covered in every area may still be shown as okay", /Passed \/ Safe/.test(fullyCovered))

const critical = panel({ status: "ready", outcome: ok([], {
  items: [item({ input: "Metformin 500", assessment: { verdict: "critical", label: "Renal Safety Alert", message: "eGFR 20", suggestion: "stop" } })],
  coverage: { drugs_without_rules: [] },
}) })
check("a real alert is unaffected", /High Risk \/ Avoid/.test(critical))

// ── guideline lookup for the prescribed medicines ─────────────────────────────────────────────────
check("a typed medicine is reduced to its name", medicineSearchTerm("Tab Telmisartan 40 mg") === "telmisartan", medicineSearchTerm("Tab Telmisartan 40 mg"))
const names = medicineLookupNames(["Tab Amlodipine 5 mg", "amlodipine 10mg", "Inj Ceftriaxone 1 g", "Cap Omeprazole 20 mg", "Tab Metformin 500", ""])
check("duplicates and empty lines are dropped, and at most three medicines are looked up", names.length === 3 && names[0] === "amlodipine" && names.includes("ceftriaxone"), JSON.stringify(names))
check("no medicines gives no lookups", medicineLookupNames(undefined).length === 0 && medicineLookupNames([]).length === 0)

const hit = { source_id: "SRC_1", source_name: "ICMR Treatment Guidelines", jurisdiction: "India", page: "12", method: "text", verifiable: true, snippet: "use [[amlodipine]] first", match: "partial" as const }
const view = html(
  <GuidelineReferenceView query="" scope="India" onScope={() => {}} state={{
    status: "ready",
    medicines: [
      { name: "amlodipine", outcome: { kind: "ok", scope: "India", items: [hit] } },
      { name: "ivermectin", outcome: { kind: "ok", scope: "India", items: [] } },
    ],
  }} />,
)
check("medicine lookups render without a diagnosis, with their source and page", /data-testid="guideline-medicine"/.test(view) && /ICMR Treatment Guidelines/.test(view) && /p\.12/.test(view))
check("a partial match is labelled", /partial match/.test(view))
check("a medicine with no passage says that is not a finding of safety", /No guideline passage found for ivermectin/.test(view) && /safe or unsafe/.test(view))
check("nothing renders when there is neither a diagnosis nor a medicine", html(<GuidelineReferenceView query="" scope="India" onScope={() => {}} state={{ status: "idle" }} />) === "")

// ── baseline conditions are offered from the server's list, never from a list built into the screen ──────────────
const detailsPanel = (details: Record<string, unknown>) =>
  html(<SmartRxPanel state={{ status: "idle" }} acks={{}} onAcknowledge={() => {}} details={{ sex: "M", age: 30, values: {}, onChange: () => {}, ...details } as any} />)

const served = [
  { code: "haemophilia", label: "Haemophilia A/B", group: "Blood" },
  { code: "phenylketonuria", label: "Phenylketonuria", group: "Metabolic" },
]
const withOptions = detailsPanel({ baselineOptions: served, baselineStatus: "ready" })
check("every served condition is offered as a checkbox", /Haemophilia A\/B/.test(withOptions) && /Phenylketonuria/.test(withOptions))
check("nothing is offered that the server did not send", !/G6PD/.test(withOptions) && !/Long QT/.test(withOptions))
const none = detailsPanel({ baselineOptions: [], baselineStatus: "ready" })
check("an empty list offers no condition", !/Haemophilia/.test(none) && !/G6PD/.test(none) && !/smartrx-baseline-unavailable/.test(none))
const down = detailsPanel({ baselineOptions: [], baselineStatus: "unavailable" })
check("when the list cannot be loaded the doctor is told conditions are not being checked", /smartrx-baseline-unavailable/.test(down) && /not being checked/.test(down))
const chosen = detailsPanel({ baselineOptions: served, baselineStatus: "ready", values: { baselineConditions: ["phenylketonuria"] } })
check("a recorded condition shows by its name in the summary", /data-testid="smartrx-details-summary"[^>]*>[^<]*Phenylketonuria/.test(chosen))
const unknownCode = detailsPanel({ baselineOptions: served, baselineStatus: "ready", values: { baselineConditions: ["some_code"] } })
check("a recorded code the list no longer has still shows, so it is not hidden", /some_code/.test(unknownCode))

// ── symptoms the patient reports ──────────────────────────────────────────────────────────────────────────────
check("symptom text is split into short phrases", JSON.stringify(splitSymptoms("dry cough, ankle swelling; fever\n")) === JSON.stringify(["dry cough", "ankle swelling", "fever"]))
check("blank symptom text gives none", splitSymptoms(undefined).length === 0 && splitSymptoms("  , ;").length === 0)
check("symptoms are capped at 20 phrases of 100 characters", splitSymptoms(Array.from({ length: 30 }, (_, i) => "s" + i).join(",")).length === 20 && splitSymptoms("x".repeat(300))[0].length === 100)
check("symptoms are sent only when entered", !("reported_symptoms" in (buildRequest({ patientId: "P1" }, [{ name: "Metformin" }]) as any)))
check("entered symptoms are sent as a list", JSON.stringify((buildRequest({ patientId: "P1", reportedSymptoms: "dry cough, fever" }, [{ name: "Metformin" }]) as any).reported_symptoms) === JSON.stringify(["dry cough", "fever"]))
const symptomPanel = detailsPanel({ values: { reportedSymptoms: "dry cough" } })
check("the panel has a symptom field and summarises what was entered", /aria-label="Symptoms the patient reports"/.test(symptomPanel) && /symptoms: dry cough/.test(symptomPanel))

console.log(results.join("\n"))
console.log(failed ? `${failed} FAILED` : "ALL SMARTRX COVERAGE CHECKS PASSED")
process.exit(failed ? 1 : 0)
