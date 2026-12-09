import "./shim"
import React from "react"
import { renderToString } from "react-dom/server"
import SmartRxPanel from "../src/components/doctor/SmartRxPanel"
import { TreatmentOptionsView } from "../src/components/doctor/TreatmentOptions"
import { KnowledgeView } from "../src/components/smartrx/KnowledgeTab"
import { buildRequest, fetchTreatmentOptions, type TreatmentOption } from "../src/services/smartrx"
import { KIND_LABELS } from "../src/services/smartrxAdmin"

let failed = 0
const results: string[] = []
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  results.push((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const html = (node: React.ReactElement) => renderToString(node).replace(/<!-- -->/g, "")

const option = (over: Partial<TreatmentOption> = {}): TreatmentOption => ({
  drug: "Artemether-lumefantrine", role: "first_line", diagnosis: "Uncomplicated falciparum malaria", applies_to: "any", note: "Three-day course.",
  source_id: "SRC_126", source_name: "National Guidelines for Malaria", source_page: "21", provenance: "verified", ...over,
})
const ready = (items: TreatmentOption[]) => ({ status: "ready" as const, outcome: { kind: "ok" as const, items, disclaimer: "Listed in the cited national guideline. This is reference material, not a prescription or a recommendation for this patient." } })

async function main() {
  // ---- liver status entered on the sheet
  const panel = (values: any) => html(<SmartRxPanel state={{ status: "idle" }} acks={{}} onAcknowledge={() => {}} details={{ sex: "M", age: 50, values, onChange: () => {} }} />)
  check("the sheet asks for liver status and leaves it 'Not entered' by default", /aria-label="Liver status"/.test(panel({})) && /Not entered/.test(panel({})))
  const entered = panel({ liverDisease: "child_pugh_b", raisedLiverEnzymes: true })
  check("entered liver status is summarised so the doctor can see what the check used", /child-pugh b \(moderate\)/.test(entered) && /liver enzymes &gt; 3x|liver enzymes > 3x/.test(entered))
  check("an empty sheet does not claim liver status", !/liver enzymes above/.test(panel({})) && !/child-pugh/i.test(panel({}).replace(/Child-Pugh [ABC] \(/g, "")))

  const base = { patientId: "P1" }
  const none = buildRequest(base, [{ name: "Metformin" }]) as any
  check("liver fields are not sent unless the doctor entered them", !("liver_disease" in none) && !("raised_liver_enzymes" in none))
  const sent = buildRequest({ ...base, liverDisease: "child_pugh_c", raisedLiverEnzymes: true }, [{ name: "Metformin" }]) as any
  check("entered liver fields are sent exactly", sent.liver_disease === "child_pugh_c" && sent.raised_liver_enzymes === true)
  const clear = buildRequest({ ...base, liverDisease: "none", raisedLiverEnzymes: false }, [{ name: "Metformin" }]) as any
  check("'no liver disease' is an answer and is sent (it is not the same as not entered)", clear.liver_disease === "none" && clear.raised_liver_enzymes === false)

  // ---- treatment options on the doctor screen
  check("nothing shows for a too-short diagnosis", html(<TreatmentOptionsView query="ab" state={ready([option()])} />) === "")
  check("nothing flashes while the first lookup is pending", html(<TreatmentOptionsView query="malaria" state={{ status: "loading" }} />) === "")
  const listing = html(<TreatmentOptionsView query="falciparum malaria" state={ready([option(), option({ drug: "Primaquine", role: "adjunct", applies_to: "adult", note: null }), option({ drug: "Chloroquine", role: "avoid", note: "Resistance reported." })])} />)
  check("options are grouped by role with the cited source and page", /First-line/.test(listing) && /Add-on/.test(listing) && /Guideline advises against/.test(listing) && /National Guidelines for Malaria, p\.21/.test(listing))
  check("first-line is listed before 'advises against'", listing.indexOf("First-line") < listing.indexOf("Guideline advises against"))
  check("verified listings say so; the population is shown", /Guideline-verified/.test(listing) && /adults/.test(listing))
  check("it is labelled reference, not a prescription", /not a prescription/.test(listing))
  check("a listing offers no way to add the medicine to a prescription", !/<button/.test(listing) && !/Add to prescription/i.test(listing))
  check("no listing is stated plainly, without implying there is no guidance", /No approved national-guideline medicine listing/.test(html(<TreatmentOptionsView query="falciparum malaria" state={ready([])} />)) && /does not mean no guidance exists/.test(html(<TreatmentOptionsView query="falciparum malaria" state={ready([])} />)))
  check("an unreachable listing service is reported, not hidden", /could not be loaded/.test(html(<TreatmentOptionsView query="malaria" state={{ status: "ready", outcome: { kind: "unavailable", message: "offline" } }} />)))
  check("guideline text is escaped", !/<script>/.test(html(<TreatmentOptionsView query="malaria" state={ready([option({ note: "<script>alert(1)</script>" })])} />)))

  const short = await fetchTreatmentOptions("ab")
  check("a too-short diagnosis is not looked up", short.kind === "ok" && short.items.length === 0)
  check("an unreachable service is reported as unavailable", (await fetchTreatmentOptions("falciparum malaria")).kind === "unavailable")

  // ---- reviewer side
  check("both new rule kinds have plain labels for reviewers", /Treatment option/.test(KIND_LABELS.treatment_option) && /Liver/.test(KIND_LABELS.hepatic_rule))
  const live = html(<KnowledgeView data={{ integrity: { verified_active: 2, unverified_but_active: 0, active_unsourced_drug_classes: 0 }, rule_set_version: "v1", rules: [
    { kind: "treatment_option", id: 1, subject: "Malaria: Primaquine (adjunct)", provenance: "verified", source_ref: "SRC_126, p.21", approved_by: "Dr Rao", submission_id: 3 },
    { kind: "hepatic_rule", id: 2, subject: "Metformin (moderate or severe)", severity: "critical", provenance: "verified", source_ref: "SRC_073, p.25", approved_by: "Dr Rao", submission_id: 4 }] }} />)
  check("live knowledge lists treatment options and liver rules by their labels", /Treatment option/.test(live) && /Liver impairment rule/.test(live) && /Primaquine/.test(live))

  console.log(results.join("\n"))
  console.log(failed ? `${failed} FAILED` : "ALL SMARTRX TREATMENT CHECKS PASSED")
  process.exit(failed ? 1 : 0)
}

main()
