/**
 * SmartRx administration client: guideline search, rule submission and approval, live knowledge, metrics, formulary and antibiotic policy.
 * Every call returns {ok:true,data} or {ok:false,message,problems?}: nothing throws into a screen and nothing is faked.
 */
import { apiFetch } from "../lib/api"
import type { GuidelineHit } from "./smartrx"

export type Call<T> = { ok: true; data: T } | { ok: false; status?: number; message: string; problems?: string[] }

/** Turns whatever was thrown into a failure a screen can show; a rejected submission carries its list of problems. */
export function toFailure(error: any): { ok: false; status?: number; message: string; problems?: string[] } {
  const problems = Array.isArray(error?.payload?.problems) ? (error.payload.problems as unknown[]).map(String) : undefined
  return { ok: false, status: error?.status, message: (error && error.message) || "The request failed.", problems }
}

export async function call<T>(path: string, options: RequestInit & { timeoutMs?: number } = {}): Promise<Call<T>> {
  try {
    return { ok: true, data: await apiFetch<T>(path, options) }
  } catch (error: any) {
    return toFailure(error)
  }
}

const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) })

// ── who am I ──────────────────────────────────────────────────────────────────────────────────
export interface Me { can_review: boolean; can_approve: boolean; is_admin: boolean }
export const getMe = () => call<Me>("/api/smartrx/me")

// ── the form ─────────────────────────────────────────────────────────────────────────────────
export type RuleKind = "dose_limit" | "interaction" | "reproductive_risk" | "antibiotic_policy" | "clinical_rule" | "treatment_option" | "hepatic_rule" | "prescribing_cascade" | "baseline_condition"
export interface KindSchema { fields: string[]; required: string[]; enums: Record<string, string[]>; numeric: string[]; india_only: boolean }
export type Schema = Record<RuleKind, KindSchema> & { _engine_parameters: string[] }
export const getSchema = () => call<Schema>("/api/smartrx/review/schema")

export const KIND_LABELS: Record<RuleKind, string> = {
  dose_limit: "Dose limit",
  interaction: "Drug interaction",
  reproductive_risk: "Pregnancy / breastfeeding",
  antibiotic_policy: "Antibiotic policy tier",
  clinical_rule: "Clinical rule (kidney, pregnancy, lab, route…)",
  treatment_option: "Treatment option for a diagnosis (shown to doctors as reference)",
  hepatic_rule: "Liver impairment rule",
  prescribing_cascade: "Prescribing cascade rule (drug-induced side effect)",
  baseline_condition: "Congenital / baseline condition rule",
}

// ── guideline library ──────────────────────────────────────────────────────────────────────────
export interface SourceInfo {
  source_id: string; source_name: string; publisher: string; jurisdiction: string; version?: string
  pages: number; text_pages: number; ocr_pages: number; empty_pages: number; hash_matches_log: boolean | null; status: string; citable: boolean
}
export const listSources = (q = "") => call<{ items: SourceInfo[] }>(`/api/smartrx/guidelines/sources?q=${encodeURIComponent(q)}`)
export const findPassages = (q: string, scope: "India" | "all", excludeOcr: boolean, limit = 15) =>
  call<{ items: GuidelineHit[]; scope: string }>(`/api/smartrx/guidelines/search?${new URLSearchParams({ q, jurisdiction: scope, limit: String(limit), ...(excludeOcr ? { exclude_ocr: "1" } : {}) })}`)
export interface Passage { source_id: string; source_name: string; jurisdiction: string; page: string; method: string; verifiable: boolean; text: string; truncated: boolean }
export const getPassage = (source_id: string, page: string) => call<Passage>(`/api/smartrx/guidelines/passage?${new URLSearchParams({ source_id, page })}`)
export interface DrugMention { drug: string; source_id: string; source_name: string; page: string; sentence: string }
/** Reviewer aid: medicines named in the same sentence as the diagnosis in Indian guideline text. Candidates to read and cite, never shown to prescribers. */
export const findDrugMentions = (q: string) => call<{ items: DrugMention[] }>(`/api/smartrx/guidelines/drug-mentions?${new URLSearchParams({ q })}`)
export const verifyQuote = (source_id: string, source_page: string, source_quote: string) =>
  call<{ ok: boolean; reason: string }>("/api/smartrx/review/verify-quote", json("POST", { source_id, source_page, source_quote }))

// ── submissions ─────────────────────────────────────────────────────────────────────────────────
export interface Citation { source_id: string; source_page: string; source_quote: string; source_section?: string }
export interface Submission {
  id: number; kind: RuleKind; fields: Record<string, string>; citation: Citation; jurisdiction: string; status: "pending" | "approved" | "rejected" | "retired"
  submitted_by: string; submitted_at: string; mine: boolean; approved_by: string | null; approved_at: string | null
  decided_by: string | null; decided_at: string | null; decision_note: string | null; citation_still_verifies: boolean | null; citation_problem: string | null
}
export const submitRule = (kind: RuleKind, fields: Record<string, string>, citation: Citation) =>
  call<{ id: number }>("/api/smartrx/review/submissions", json("POST", { kind, fields, citation }))
export const listSubmissions = (status: string) => call<{ items: Submission[] }>(`/api/smartrx/review/submissions?status=${status}`)
export const decide = (id: number, action: "approve" | "reject" | "retire", note?: string) =>
  call<{ status: string }>(`/api/smartrx/review/submissions/${id}/${action}`, json("POST", note === undefined ? {} : { note }))

// ── approvers ─────────────────────────────────────────────────────────────────────────────────
export interface Approver { username: string; display_name: string | null; added_by: string; added_at: string; note: string | null }
export const listApprovers = () => call<{ items: Approver[] }>("/api/smartrx/review/approvers")
export const addApprover = (username: string, display_name: string) => call<{ username: string }>("/api/smartrx/review/approvers", json("POST", { username, display_name }))
export const removeApprover = (username: string) => call<{ removed: boolean }>(`/api/smartrx/review/approvers/${encodeURIComponent(username)}`, json("DELETE"))

// ── what is live ──────────────────────────────────────────────────────────────────────────────
export interface LiveRule { kind: RuleKind; id: number; subject: string; severity?: string; provenance: string; source_ref: string | null; approved_by: string | null; submission_id: number | null }
export interface Integrity { verified_active: number; unverified_but_active: number; active_unsourced_drug_classes: number; [table: string]: unknown }
export const getKnowledge = () => call<{ integrity: Integrity; rule_set_version: string; rules: LiveRule[] }>("/api/smartrx/review/knowledge")

// ── monitoring ──────────────────────────────────────────────────────────────────────────────────
export interface Metrics {
  window_days: number
  evaluations: { total: number; live: number; shadow: number; prescriptions_checked: number; with_critical: number; with_warning: number; partially_checked: number }
  latency_ms: { p50: number | null; p95: number | null; slowest: number | null }
  alerts_by_check: { check: string; severity: string; count: number }[]
  top_alerts: { check: string; severity: string; drug: string; count: number }[]
  unrecognised_drugs: { drug: string; count: number }[]
  knowledge_behind_alerts: Record<string, number>
  critical_alerts: { distinct_shown: number; distinct_acknowledged: number; acknowledgement_rate: number | null }
  override_reasons: Record<string, number>
}
export const getMetrics = (days: number) => call<Metrics>(`/api/smartrx/metrics?days=${days}`)

// ── hospital formulary and antibiotic policy ──────────────────────────────────────────────────────
export interface FormularyRow { id: number; drug: string; status: "formulary" | "restricted" | "non_formulary"; note: string | null; alternative: string | null }
export const listFormulary = () => call<{ items: FormularyRow[] }>("/api/smartrx/hospital/formulary")
export const setFormulary = (drug: string, status: string, note: string, alternative: string) =>
  call<{ id: number }>("/api/smartrx/hospital/formulary", json("PUT", { drug, status, note, alternative }))
export const deleteFormulary = (id: number) => call<{ removed: boolean }>(`/api/smartrx/hospital/formulary/${id}`, json("DELETE"))
export const setAntibioticPolicy = (drug: string, tier: string, restricted_to: string) =>
  call<{ drug: string }>("/api/smartrx/hospital/antibiotic-policy", json("PUT", { drug, tier, restricted_to, requires_justification: true }))

// ── same-class duplicate therapy policy (UC-1.2) ─────────────────────────────────────────────────
export interface DrugClassPolicyRow {
  class_code: string
  class_name: string
  kind: string
  status: string
  alert_on_duplicate: boolean
  duplicate_severity: "critical" | "warning" | "info"
  duplicate_note: string | null
  member_count: number
}
export const listDrugClasses = () => call<{ items: DrugClassPolicyRow[] }>("/api/smartrx/classes")
export const setClassDuplicatePolicy = (
  class_code: string,
  body: { alert_on_duplicate: boolean; duplicate_severity?: "critical" | "warning" | "info"; duplicate_note?: string | null },
) => call<DrugClassPolicyRow>(`/api/smartrx/classes/${encodeURIComponent(class_code)}/duplicate-policy`, json("PATCH", body))
