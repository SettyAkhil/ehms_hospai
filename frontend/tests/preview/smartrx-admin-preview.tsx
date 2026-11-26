/**
 * Visual preview of the SmartRx administration screens against a MOCKED server (no backend needed). Not part of the app.
 *
 *   cd frontend && npx vite --port 5199
 *   http://localhost:5199/tests/preview/smartrx-admin-preview.html?tab=approvals
 *   tabs: Monitoring | Find in guidelines | Submit a rule | Approvals | Rules in use | Formulary | Preview draft rules
 */
import React from "react"
import { createRoot } from "react-dom/client"
import "../../src/index.css"
import SmartRxAdmin from "../../src/components/smartrx/SmartRxAdmin"
import schema from "./schema.json"

const QUOTE = "Reduce the dose to a maximum of 1000 mg daily when eGFR is 30-44."
const sources = [
  { source_id: "SRC_073", source_name: "MoHFW Standard Treatment Guidelines: Diabetes Mellitus Type 2", publisher: "MoHFW", jurisdiction: "India", version: "2018", pages: 64, text_pages: 64, ocr_pages: 0, empty_pages: 0, hash_matches_log: true, status: "ok", citable: true },
  { source_id: "SRC_223", source_name: "ICMR Standard Treatment Workflows: Nephrology", publisher: "ICMR", jurisdiction: "India", pages: 16, text_pages: 14, ocr_pages: 0, empty_pages: 2, hash_matches_log: true, status: "partial", citable: true },
  { source_id: "SRC_126", source_name: "NTEP Standard Treatment Workflows for Tuberculosis", publisher: "NTEP", jurisdiction: "India", pages: 20, text_pages: 0, ocr_pages: 19, empty_pages: 1, hash_matches_log: true, status: "partial", citable: false },
  { source_id: "SRC_100", source_name: "KDIGO 2022 Diabetes Management in CKD", publisher: "KDIGO", jurisdiction: "International", pages: 120, text_pages: 120, ocr_pages: 0, empty_pages: 0, hash_matches_log: true, status: "ok", citable: true },
  { source_id: "SRC_103", source_name: "KDIGO 2021 Glomerular Diseases Executive Summary", publisher: "KDIGO", jurisdiction: "International", pages: 27, text_pages: 0, ocr_pages: 0, empty_pages: 27, hash_matches_log: false, status: "partial", citable: false },
]
const hits = [
  { source_id: "SRC_073", source_name: sources[0].source_name, jurisdiction: "India", page: "25", method: "text", verifiable: true, snippet: `Contraindications: [[renal]] impairment. ${QUOTE.replace("eGFR", "[[eGFR]]")} ... Hence [[metformin]] is useful in the large majority of patients` },
  { source_id: "SRC_223", source_name: sources[1].source_name, jurisdiction: "India", page: "9", method: "text", verifiable: true, snippet: "In CKD stage 3b avoid [[metformin]] unless the [[eGFR]] is stable above 30" },
  { source_id: "SRC_126", source_name: sources[2].source_name, jurisdiction: "India", page: "7", method: "ocr", verifiable: false, snippet: "Adjust [[renal]] doses of ethambutol and pyrazinamide" },
]
const sub = (id: number, over: any = {}) => ({
  id, kind: "dose_limit", fields: { drug: "metformin", population: "adult", max_daily_mg: "1000", note: "Reduce in renal impairment" }, citation: { source_id: "SRC_073", source_page: "25", source_quote: QUOTE },
  jurisdiction: "India", status: "pending", submitted_by: "Dr Priya Nair", submitted_at: "2026-11-24T09:30:00Z", mine: false, approved_by: null, approved_at: null,
  decided_by: null, decided_at: null, decision_note: null, citation_still_verifies: true, citation_problem: null, ...over,
})
const lists: Record<string, any[]> = {
  pending: [
    sub(12),
    sub(13, { kind: "clinical_rule", fields: { drug_name: "metformin", category: "RENAL_DOSE_REDUCTION", parameter: "eGFR", operator: "<", threshold: "45", severity: "warning", message: "Limit to 1000 mg per day" }, mine: true, submitted_by: "You (Dr Anil Rao)" }),
    sub(14, { kind: "interaction", fields: { a_kind: "substance", a: "warfarin", b_kind: "class", b: "NSAID", severity: "warning", message: "Raises the risk of bleeding" }, citation_still_verifies: false, citation_problem: "quote not found on page 25 of SRC_073. The wording appears on page(s) 26." }),
  ],
  approved: [sub(9, { status: "approved", approved_by: "Dr Anil Rao", approved_at: "2026-11-23T15:00:00Z", fields: { drug: "paracetamol", population: "child", max_mg_per_kg_day: "75" } })],
  rejected: [], retired: [],
}
const metrics = {
  window_days: 30, evaluations: { total: 418, live: 410, shadow: 8, prescriptions_checked: 133, with_critical: 21, with_warning: 64, partially_checked: 47 },
  latency_ms: { p50: 24, p95: 71, slowest: 188 },
  alerts_by_check: [{ check: "allergy", severity: "critical", count: 12 }, { check: "renal", severity: "critical", count: 9 }, { check: "duplicate", severity: "warning", count: 38 }, { check: "interaction", severity: "warning", count: 17 }, { check: "dose", severity: "warning", count: 6 }],
  top_alerts: [{ check: "duplicate", severity: "warning", drug: "Augmentin 625, Amoxicillin 500", count: 14 }, { check: "renal", severity: "critical", drug: "Metformin 500mg", count: 9 }],
  unrecognised_drugs: [{ drug: "Qwertyzol 10mg", count: 6 }, { drug: "Pantop-D SR", count: 4 }, { drug: "Zincovit", count: 3 }],
  knowledge_behind_alerts: { verified: 9, cited: 61, none: 27 }, critical_alerts: { distinct_shown: 19, distinct_acknowledged: 17, acknowledgement_rate: 0.895 },
  override_reasons: { no_alternative: 8, benefit_outweighs_risk: 5, already_tolerating: 3, other: 1 },
}
const knowledge = {
  rule_set_version: "2026.11.24-3fa9c1d2",
  integrity: { verified_active: 2, unverified_but_active: 16, active_unsourced_drug_classes: 6 },
  rules: [
    { kind: "dose_limit", id: 41, subject: "Paracetamol (child)", provenance: "verified", source_ref: "SRC_067, p.10", approved_by: "Dr Anil Rao (#2)", submission_id: 9 },
    { kind: "clinical_rule", id: 1, subject: "Metformin: Renal Contraindication (eGFR)", severity: "critical", provenance: "cited", source_ref: null, approved_by: null, submission_id: null },
    { kind: "clinical_rule", id: 2, subject: "Metformin: Renal Dose Reduction (eGFR)", severity: "warning", provenance: "cited", source_ref: null, approved_by: null, submission_id: null },
    { kind: "clinical_rule", id: 5, subject: "Spironolactone: Lab Contraindication (Serum Potassium)", severity: "critical", provenance: "cited", source_ref: null, approved_by: null, submission_id: null },
  ],
}
const evaluation = {
  status: "ok", mode: "shadow", check_status: "partial", partial_reasons: ["renal_function_unknown:Metformin"], rule_set_version: "2026.11.24-3fa9c1d2+shadow", engine_version: "1.1.0", evaluated_count: 2,
  alerts: [
    { id: "allergy-0", check: "allergy", drug_name: "Augmentin 625", severity: "critical", title: "Critical Allergy Conflict: Penicillins", message: "Patient has a documented allergy to Penicillins ('penicillin').", recommendation: "Choose an alternative from a different drug class.", is_blocking: false, provenance: "cited", knowledge_status: "approved", source: "SmartRx Clinical Safety Engine" },
    { id: "dose-1", check: "dose", drug_name: "Metformin", severity: "warning", title: "Daily Dose Above Usual Maximum: Metformin", message: "Estimated 1000 mg/day exceeds the usual maximum of 500 mg/day.", recommendation: "Reduce the dose or frequency.", is_blocking: false, provenance: "cited", knowledge_status: "draft", source_ref: "SRC_073, p.25", source_jurisdiction: "India", source: "Draft rule under review" },
  ],
  coverage: { rules_not_evaluated: [] }, items: [], context: {},
}

const ok = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } })
const realFetch = window.fetch.bind(window)
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href)
  const at = url.pathname.indexOf("/api/smartrx")          // the app prefixes API calls (e.g. /hms-api)
  if (at < 0) return realFetch(input as any, init)
  const p = url.pathname.slice(at), method = (init?.method || "GET").toUpperCase()
  await new Promise((r) => setTimeout(r, 40))
  if (p === "/api/smartrx/me") return ok({ can_review: true, can_approve: true, is_admin: true })
  if (p === "/api/smartrx/review/schema") return ok(schema)
  if (p === "/api/smartrx/guidelines/sources") return ok({ items: sources })
  if (p === "/api/smartrx/guidelines/search") return ok({ items: hits, scope: url.searchParams.get("jurisdiction") })
  if (p === "/api/smartrx/guidelines/passage") return ok({ source_id: "SRC_073", source_name: sources[0].source_name, jurisdiction: "India", page: "25", method: "text", verifiable: true, truncated: false,
    text: `Metformin\nDose: 500 mg twice daily with meals.\nContraindications: renal impairment, liver failure.\n${QUOTE}\nMonitor renal function every 3 months in patients on long-term therapy.` })
  if (p === "/api/smartrx/review/verify-quote") return ok({ ok: true, reason: "ok" })
  if (p === "/api/smartrx/review/submissions" && method === "GET") return ok({ items: lists[url.searchParams.get("status") || "pending"] || [] })
  if (p === "/api/smartrx/review/approvers") return ok({ items: [{ username: "dr.rao", display_name: "Dr Anil Rao", added_by: "admin", added_at: "2026-11-20T10:00:00Z", note: null }], administrators_can_always_approve: true })
  if (p === "/api/smartrx/review/knowledge") return ok(knowledge)
  if (p === "/api/smartrx/metrics") return ok(metrics)
  if (p === "/api/smartrx/hospital/formulary") return ok({ items: [
    { id: 1, drug: "Pantoprazole", status: "restricted", note: "Gastro team approval", alternative: "Omeprazole" },
    { id: 2, drug: "Meropenem", status: "restricted", note: "Culture result required", alternative: null },
    { id: 3, drug: "Rosuvastatin", status: "non_formulary", note: null, alternative: "Atorvastatin" }] })
  if (p === "/api/smartrx/evaluate") return ok(evaluation)
  return new Response(JSON.stringify({ error: "not mocked: " + p }), { status: 404, headers: { "Content-Type": "application/json" } })
}) as typeof window.fetch

// scripted interaction, so each screen can be photographed in a realistic state
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const find = (sel: string) => document.querySelector(sel) as HTMLElement | null
function setValue(el: HTMLElement | null, value: string) {
  if (!el) return
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }))
}
const click = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label))?.click()

createRoot(document.getElementById("root")!).render(<div style={{ height: "100vh" }}><SmartRxAdmin /></div>)

;(async () => {
  const tab = new URLSearchParams(location.search).get("tab")
  if (!tab) return
  await wait(600)
  click(tab)
  await wait(500)
  if (tab === "Find in guidelines") {
    setValue(find('[aria-label="Search the guidelines"]'), "metformin renal")
    await wait(100)
    click("Search")
    await wait(500)
    ;[...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Read the page")?.click()
  }
  if (tab === "Submit a rule") {
    setValue(find('[aria-label="Drug"]'), "metformin")
    setValue(find('[aria-label="Population"]'), "adult")
    setValue(find('[aria-label="Max Daily Mg"]'), "1000")
    setValue(find('[aria-label="Note"]'), "Reduce in renal impairment")
    await wait(100)
    setValue(find('[aria-label="Guideline"]'), "SRC_073")
    setValue(find('[aria-label="Page"]'), "25")
    setValue(find('[aria-label="Exact words from the page"]'), QUOTE)
    await wait(200)
    click("Check the quote")
    await wait(300)
    click("Read the page")
  }
  if (tab === "Preview draft rules") {
    await wait(200)
    click("Run the checks")
  }
  if (tab === "Approvals") {
    await wait(200)
  }
})()
