import "./shim"
import React from "react"
import { renderToString } from "react-dom/server"
import SmartRxPanel from "../src/components/doctor/SmartRxPanel"
import { GuidelineReferenceView } from "../src/components/doctor/GuidelineReference"
import { SubmissionCard } from "../src/components/smartrx/ApprovalsTab"
import { locateQuote, quoteFromSnippet } from "../src/components/smartrx/FindTab"
import { KnowledgeView } from "../src/components/smartrx/KnowledgeTab"
import { MetricsView } from "../src/components/smartrx/OverviewTab"
import { parseLines } from "../src/components/smartrx/PreviewTab"
import { buildRequest, parseDetail, searchGuidelines, splitHighlights, type GuidelineHit } from "../src/services/smartrx"
import { call, toFailure, type Me, type Metrics, type Submission } from "../src/services/smartrxAdmin"

let failed = 0
const results: string[] = []
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  results.push((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
// React's server renderer separates adjacent text pieces with <!-- --> markers; they are invisible in a browser
const html = (node: React.ReactElement) => renderToString(node).replace(/<!-- -->/g, "")

const approver: Me = { can_review: true, can_approve: true, is_admin: true }
const reviewer: Me = { can_review: true, can_approve: false, is_admin: false }
const sub = (over: Partial<Submission> = {}): Submission => ({
  id: 7, kind: "dose_limit", fields: { drug: "metformin", population: "adult", max_daily_mg: "1000" },
  citation: { source_id: "SRC_073", source_page: "25", source_quote: "Reduce the dose to a maximum of 1000 mg daily when eGFR is 30-44." },
  jurisdiction: "India", status: "pending", submitted_by: "Dr Priya Nair", submitted_at: "2026-11-24T10:00:00Z", mine: false,
  approved_by: null, approved_at: null, decided_by: null, decided_at: null, decision_note: null, citation_still_verifies: true, citation_problem: null, ...over,
})

async function main() {
  // ── errors and calls ─────────────────────────────────────────────────────
  const f = toFailure({ message: "Rejected", status: 422, payload: { problems: ["quote not found on page 3", 42] } })
  check("a rejected submission carries its list of problems", f.ok === false && f.status === 422 && f.problems?.join("|") === "quote not found on page 3|42")
  check("an unknown failure still produces a readable message", toFailure(undefined).message === "The request failed." && toFailure({}).problems === undefined)
  const unreachable = await call("/api/smartrx/me")
  check("an unreachable server is a failure, never fake data", unreachable.ok === false && !!(unreachable as any).message)

  // ── request building: pregnancy, weight, kidney values ───────────────────
  const req = buildRequest({ patientId: "U1", age: 30, sex: "Female", pregnant: true, lactating: false, weightKg: 58, creatinineMgDl: 1.4, potassium: 5.2 }, [{ name: "Enalapril" }]) as any
  check("pregnancy, breastfeeding and weight are sent exactly as entered", req.pregnant === true && req.lactating === false && req.patient_weight_kg === "58")
  check("creatinine is sent with its unit and the date it was entered", req.labs.creatinine === 1.4 && req.labs.creatinine_unit === "mg/dL" && req.labs.potassium === 5.2 && /^\d{4}-\d{2}-\d{2}$/.test(req.labs.measured_at))
  const bare = buildRequest({ patientId: "U1" }, [{ name: "X" }]) as any
  check("nothing is assumed: unset details are not sent", !("pregnant" in bare) && !("labs" in bare) && !("patient_weight_kg" in bare))
  check("a shadow preview asks for shadow mode, a normal check never does", (buildRequest({ patientId: "P" }, [{ name: "X" }], { shadow: true }) as any).shadow === true && !("shadow" in bare))
  check("typed numbers are range-checked, so a typo cannot become a lab value",
    parseDetail("1.4", 0.1, 25) === 1.4 && parseDetail("", 0.1, 25) === undefined && parseDetail("140", 0.1, 25) === undefined && parseDetail("abc", 0.1, 25) === undefined && parseDetail("0", 0.1, 25) === undefined)

  // ── snippets and quotes ──────────────────────────────────────────────────
  const parts = splitHighlights("Use [[metformin]] with care when [[eGFR]] is low")
  check("snippet markers become highlighted pieces", parts.length === 5 && parts[1].hit && parts[1].text === "metformin" && !parts[0].hit && parts[3].text === "eGFR")
  check("a quote is taken from the first contiguous piece of a snippet, without markers", quoteFromSnippet("the [[dose]] is 500 mg daily ... another [[dose]] piece") === "the dose is 500 mg daily")
  const page = "Reduce the dose to a maximum\nof 1000 mg daily (see Table 2.1) when eGFR is 30-44."
  const at = locateQuote(page, "maximum of 1000 mg daily (see Table 2.1)")
  check("a quote is found on the page even when line breaks differ, and punctuation is not treated as a pattern", !!at && page.slice(at[0], at[1]).startsWith("maximum") && page.slice(at[0], at[1]).endsWith("2.1)"))
  check("words that are not on the page are reported as not found", locateQuote(page, "maximum of 2000 mg daily") === null && locateQuote(page, "   ") === null)
  check("medicine lines are parsed, blanks skipped",
    parseLines("Augmentin 625 | 625mg | 1 tablet | BD | 5 days\n\n  \nMetformin").map((m) => `${m.name}/${m.strength}/${m.frequency}`).join(",") === "Augmentin 625/625mg/BD,Metformin//")

  // ── approvals ────────────────────────────────────────────────────────────
  const pending = html(<SubmissionCard s={sub()} me={approver} onChanged={() => {}} />)
  check("a pending rule shows its fields, exact quote and that the quote still verifies",
    /Dose limit/.test(pending) && /metformin/.test(pending) && /Max daily mg/.test(pending) && /SRC_073, page 25/.test(pending) && /Reduce the dose to a maximum of 1000 mg/.test(pending) && /still on that page/.test(pending))
  check("the source's jurisdiction is shown", /India source/.test(pending))
  check("an approver can approve someone else's rule", !/<button[^>]*disabled=""[^>]*>Approve<\/button>/.test(pending) && /Approve/.test(pending) && /Reject/.test(pending))
  const mine = html(<SubmissionCard s={sub({ mine: true })} me={approver} onChanged={() => {}} />)
  check("you cannot approve your own rule, and the screen says why", /a different person must approve it/.test(mine) && /<button[^>]*disabled=""[^>]*>Approve<\/button>/.test(mine))
  const plain = html(<SubmissionCard s={sub()} me={reviewer} onChanged={() => {}} />)
  check("a reviewer who is not an approver is told only administrators and named approvers can approve", /Only administrators and named approvers can approve/.test(plain) && /<button[^>]*disabled=""[^>]*>Approve<\/button>/.test(plain))
  const stale = html(<SubmissionCard s={sub({ citation_still_verifies: false, citation_problem: "quote not found on page 25 of SRC_073." })} me={approver} onChanged={() => {}} />)
  check("a citation that no longer verifies is flagged and approval is blocked", /quote not found on page 25/.test(stale) && /The citation no longer verifies/.test(stale) && /<button[^>]*disabled=""[^>]*>Approve<\/button>/.test(stale))
  const approved = html(<SubmissionCard s={sub({ status: "approved", approved_by: "Dr Anil Rao", approved_at: "2026-11-24T11:00:00Z" })} me={approver} onChanged={() => {}} />)
  check("an approved rule shows who approved it and offers retirement to approvers", /Approved by Dr Anil Rao/.test(approved) && /Retire/.test(approved))
  check("retirement is not offered to people who cannot approve", !/Retire/.test(html(<SubmissionCard s={sub({ status: "approved", approved_by: "Dr Anil Rao" })} me={reviewer} onChanged={() => {}} />)))
  const rejected = html(<SubmissionCard s={sub({ status: "rejected", decided_by: "Dr Anil Rao", decision_note: "Applies to renal impairment only." })} me={approver} onChanged={() => {}} />)
  check("a rejected rule shows who rejected it and why", /Rejected by Dr Anil Rao/.test(rejected) && /renal impairment only/.test(rejected))
  const hostile = html(<SubmissionCard s={sub({ citation: { source_id: "S", source_page: "1", source_quote: "<script>alert(1)</script>" }, fields: { drug: "<img src=x onerror=alert(1)>" } })} me={approver} onChanged={() => {}} />)
  check("rule text is escaped, never injected", !/<script>alert/.test(hostile) && !/<img src=x/.test(hostile) && /&lt;script&gt;/.test(hostile))

  // ── monitoring and knowledge ─────────────────────────────────────────────
  const metrics: Metrics = {
    window_days: 30,
    evaluations: { total: 120, live: 118, shadow: 2, prescriptions_checked: 40, with_critical: 9, with_warning: 21, partially_checked: 14 },
    latency_ms: { p50: 22, p95: 61, slowest: 140 },
    alerts_by_check: [{ check: "allergy", severity: "critical", count: 6 }, { check: "renal", severity: "critical", count: 3 }, { check: "duplicate", severity: "warning", count: 11 }],
    top_alerts: [{ check: "duplicate", severity: "warning", drug: "Augmentin 625, Amoxicillin 500", count: 11 }],
    unrecognised_drugs: [{ drug: "Qwertyzol 10mg", count: 4 }],
    knowledge_behind_alerts: { verified: 3, cited: 12, none: 5 },
    critical_alerts: { distinct_shown: 7, distinct_acknowledged: 6, acknowledgement_rate: 0.857 },
    override_reasons: { no_alternative: 4, benefit_outweighs_risk: 2 },
  }
  const mv = html(<MetricsView m={metrics} />)
  check("monitoring shows the headline numbers", /40/.test(mv) && />86%</.test(mv) && /61 ms/.test(mv) && /6 of 7 distinct alerts/.test(mv))
  check("unrecognised medicines are listed as the data-quality to-do list", /Qwertyzol 10mg/.test(mv) && /4×/.test(mv) && /Your data-quality to-do list/.test(mv))
  check("it says how well-sourced the alerts doctors see are", /Verified: 3/.test(mv) && /Cited: 12/.test(mv) && /No source: 5/.test(mv))
  check("partly checked prescriptions are called out and override reasons are readable", /14 checks were only partly done/.test(mv) && /No alternative available/.test(mv))
  check("a slow service is flagged", /Slower than the 300 ms target/.test(html(<MetricsView m={{ ...metrics, latency_ms: { p50: 200, p95: 450, slowest: 900 } }} />)))
  check("an empty period shows dashes, not zeros that look like data", /—/.test(html(<MetricsView m={{ ...metrics, critical_alerts: { distinct_shown: 0, distinct_acknowledged: 0, acknowledgement_rate: null } }} />)))

  const kv = html(<KnowledgeView data={{ rule_set_version: "2026.11.24-abc", integrity: { verified_active: 2, unverified_but_active: 16, active_unsourced_drug_classes: 6 }, rules: [
    { kind: "dose_limit", id: 1, subject: "Metformin (adult)", provenance: "verified", source_ref: "SRC_073, p.25", approved_by: "Dr Anil Rao (#2)", submission_id: 7 },
    { kind: "clinical_rule", id: 2, subject: "Metformin: Renal Contraindication (eGFR)", severity: "critical", provenance: "cited", source_ref: null, approved_by: null, submission_id: null }] }} />)
  check("rules in use are listed with how well each is sourced", /Guideline-verified/.test(kv) && /Cited, not verified/.test(kv) && /SRC_073, p\.25/.test(kv) && /Metformin \(adult\)/.test(kv))
  check("the unverified and unsourced counts are visible, not hidden", /Rules in use with a citation but not verified/.test(kv) && />16</.test(kv) && />6</.test(kv))
  check("with no approved rules the screen explains what prescribers still get", /No approved rules yet/.test(html(<KnowledgeView data={{ rule_set_version: "v", integrity: { verified_active: 0, unverified_but_active: 0, active_unsourced_drug_classes: 0 }, rules: [] }} />)))

  // ── patient details in the doctor's panel ────────────────────────────────
  const panel = (details: any) => html(<SmartRxPanel state={{ status: "idle" }} acks={{}} onAcknowledge={() => {}} details={details} />)
  const woman = panel({ sex: "Female", age: 30, values: {}, onChange: () => {} })
  check("pregnancy and breastfeeding are asked only where they can apply", /Pregnant/.test(woman) && /Breastfeeding/.test(woman) && !/Pregnant/.test(panel({ sex: "Male", age: 30, values: {}, onChange: () => {} })) && !/Pregnant/.test(panel({ sex: "Female", age: 70, values: {}, onChange: () => {} })))
  check("weight, creatinine and potassium are asked for; height only for a child", /Weight \(kg\)/.test(woman) && /Creatinine \(mg\/dL\)/.test(woman) && /Potassium/.test(woman) && !/Height \(cm\)/.test(woman) && /Height \(cm\)/.test(panel({ sex: "Male", age: 6, values: {}, onChange: () => {} })))
  check("with nothing entered the panel says what will be missing", /optional — enter creatinine/.test(woman))
  check("entered values are summarised", /pregnant · 58 kg · Cr 1.4 mg\/dL/.test(panel({ sex: "Female", age: 30, values: { pregnant: true, weightKg: 58, creatinineMgDl: 1.4 }, onChange: () => {} })))
  check("a missing age or sex is called out because it blocks the kidney and dose checks", /age is not on record/.test(panel({ sex: "Male", values: {}, onChange: () => {} })) && /sex is not on record/.test(panel({ age: 40, values: {}, onChange: () => {} })))
  const preview = html(<SmartRxPanel readOnly state={{ status: "ready", outcome: { kind: "ok", result: { status: "ok", check_status: "complete", alerts: [{ id: "a", check: "allergy", drug_name: "X", severity: "critical", title: "T", message: "m", is_blocking: false }] } } }} acks={{}} onAcknowledge={() => {}} />)
  check("a reviewer's preview shows critical alerts but offers no acknowledgement", /Preview only/.test(preview) && !/smartrx-ack-form/.test(preview))

  // ── guideline reference in the doctor's panel ────────────────────────────
  const hit = (over: Partial<GuidelineHit> = {}): GuidelineHit => ({ source_id: "SRC_041", source_name: "MoHFW STG Cardiology", jurisdiction: "India", page: "50", method: "text", verifiable: true,
    snippet: "Do not use [[enalapril]] in pregnancy: risk of oligohydramnios", ...over })
  const ready = (items: GuidelineHit[]) => ({ status: "ready" as const, outcome: { kind: "ok" as const, items, scope: "India" as const } })
  check("nothing is shown until the diagnosis is long enough to search", html(<GuidelineReferenceView query="ht" state={{ status: "idle" }} scope="India" onScope={() => {}} />) === "")
  const gr = html(<GuidelineReferenceView query="Hypertension" state={ready([hit(), hit({ page: "51", method: "ocr", snippet: "scanned text [[hypertension]]" })])} scope="India" onScope={() => {}} />)
  check("guideline passages show source, page, jurisdiction and highlighted matches", /MoHFW STG Cardiology/.test(gr) && /p\.50/.test(gr) && /India/.test(gr) && /<mark[^>]*>enalapril<\/mark>/.test(gr))
  check("a scanned page is marked as needing a check against the original", /scanned page: check the original/.test(gr))
  check("it is explicitly reference material, not advice", /not a prescription or a recommendation/.test(gr))
  check("an empty result says that is not proof that no guidance exists", /does not mean no guidance exists/.test(html(<GuidelineReferenceView query="Hypertension" state={ready([])} scope="India" onScope={() => {}} />)))
  check("other countries' sources are opt-in and described as informing, not replacing", /Also search other countries/.test(gr) && /do not replace Indian guidance/.test(gr))
  check("an unreachable library is reported", /could not be searched/.test(html(<GuidelineReferenceView query="Hypertension" state={{ status: "ready", outcome: { kind: "unavailable", message: "offline" } }} scope="India" onScope={() => {}} />)))
  check("guideline text is escaped", !/<script>/.test(html(<GuidelineReferenceView query="Hypertension" state={ready([hit({ snippet: "<script>alert(1)</script> [[bp]]" })])} scope="India" onScope={() => {}} />)))
  const none = await searchGuidelines("ab")
  check("a too-short diagnosis is not searched at all", none.kind === "ok" && (none as any).items.length === 0)
  const down = await searchGuidelines("hypertension")
  check("an unreachable guideline library is reported as unavailable", down.kind === "unavailable")

  console.log(results.join("\n"))
  console.log(failed ? `${failed} FAILED` : "ALL SMARTRX ADMIN CHECKS PASSED")
  process.exit(failed ? 1 : 0)
}

main()
