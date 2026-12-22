/**
 * One visit timeline from the server's visit milestones and the SmartRx audit trail. Pure: sorting, grouping and wording only.
 * Every row carries who did it, when, and (where there is one) the rule-set version it was judged against.
 */
export type TimelineCategory = "Visit" | "Consultation" | "Prescription" | "SmartRx" | "Decision" | "Orders" | "Patient check"
export interface TimelineRow { key: string; at: string; category: TimelineCategory; title: string; detail: string; actor: string; version: string; severity?: string | null }

export interface VisitEventLike { id: number | string; event_type: string; description: string; actor?: string | null; created_at: string }
export interface SmartRxEventLike { at: string; kind: string; actor?: string | null; drug_name?: string | null; detail?: string; severity?: string | null; version?: string | null }

const SMARTRX_KIND: Record<string, { category: TimelineCategory; title: string }> = {
  EVALUATED: { category: "SmartRx", title: "Safety check run" },
  OVERRIDDEN: { category: "Decision", title: "Critical alert acknowledged" },
  ENGINE_UNAVAILABLE_OVERRIDE: { category: "Decision", title: "Sent without a safety check (reason recorded)" },
  SWAPPED: { category: "Prescription", title: "Medicine swapped" },
  DOSE_ADJUSTED: { category: "Prescription", title: "Dose changed" },
  REMOVED: { category: "Prescription", title: "Medicine removed" },
  ALLERGY_FROM_CONSULT: { category: "Consultation", title: "Allergy recorded from the consultation" },
  REACTION_DISMISSED: { category: "Consultation", title: "Reported reaction dismissed" },
  FACT_VERIFIED: { category: "Consultation", title: "Fact from the conversation verified" },
  FACT_REJECTED: { category: "Consultation", title: "Fact from the conversation rejected" },
  FACT_EDITED: { category: "Consultation", title: "Fact from the conversation edited" },
  CONTEXT_CONFIRMED: { category: "Patient check", title: "Patient context confirmed" },
  CONTEXT_CORRECTED: { category: "Patient check", title: "Patient context corrected for this visit" },
  CONTEXT_UNCERTAIN: { category: "Patient check", title: "Patient context marked uncertain" },
  AI_REVIEW: { category: "SmartRx", title: "AI review run" },
  AI_DECISION: { category: "Decision", title: "Doctor's decision on the AI review" },
}

export function categoryOfVisitEvent(type: string): TimelineCategory {
  const t = type.toLowerCase()
  if (/dispatch|pharmacy|lab_?order|radiology|prescription_sent|order/.test(t)) return "Orders"
  if (/consult|note|diagnos|vitals/.test(t)) return "Consultation"
  return "Visit"
}

const pretty = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())

export function buildTimeline(visit: VisitEventLike[], smartrx: SmartRxEventLike[]): TimelineRow[] {
  const rows: TimelineRow[] = []
  for (const v of visit) rows.push({ key: `v:${v.id}`, at: v.created_at, category: categoryOfVisitEvent(v.event_type), title: pretty(v.event_type), detail: v.description || "", actor: v.actor || "", version: "" })
  smartrx.forEach((e, i) => {
    const m = SMARTRX_KIND[e.kind] ?? { category: "SmartRx" as TimelineCategory, title: pretty(e.kind) }
    rows.push({ key: `s:${i}:${e.at}`, at: e.at, category: m.category, title: m.title, detail: [e.drug_name && e.drug_name !== "(patient context)" && e.drug_name !== "(consultation fact)" ? e.drug_name : "", (e.detail || "").replace(/_/g, " ")].filter(Boolean).join(": "), actor: e.actor || "", version: e.version || "", severity: e.severity })
  })
  return rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0))
}
