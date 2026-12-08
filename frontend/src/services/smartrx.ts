/**
 * SmartRx client: medication safety checks for the prescription sheet.
 *
 * Rules this file keeps:
 *  - It never invents a result. If the server cannot be reached the outcome is "unavailable", which the screen shows as
 *    "checks did not run": never as "no alerts".
 *  - It never throws into the screen: every failure becomes an outcome.
 *  - Alerts never block signing on their own; a critical alert needs the prescriber's acknowledgement with a reason, and
 *    that acknowledgement is written to the server audit trail.
 */
import { apiFetch } from "../lib/api"

export type Severity = "critical" | "warning" | "info"

export interface SmartRxAlert {
  id: string
  check: string
  drug_name: string
  severity: Severity
  title: string
  message: string
  recommendation?: string
  source?: string
  is_blocking: boolean
  knowledge_status?: string
  provenance?: "unsourced" | "cited" | "verified" | "hospital_policy" | null
  source_ref?: string | null
  source_jurisdiction?: string | null
}

export interface SmartRxItemAssessment {
  verdict: "recommended" | "okay" | "caution" | "critical" | "unmapped" | "not_covered"
  label: string
  message: string
  suggestion: string
}

export interface SmartRxAiItemReview {
  medicine: string
  verdict: "recommended" | "okay" | "caution" | "avoid"
  treats_condition: string
  alert: string | null
  suggestion: string
}

export interface SmartRxAiReview {
  status: string
  overall_summary: string
  items: SmartRxAiItemReview[]
}

export interface SmartRxResult {
  status: string
  check_status?: "complete" | "partial" | "not_run"
  partial_reasons?: string[]
  alerts: SmartRxAlert[]
  evaluated_count?: number
  rule_set_version?: string
  engine_version?: string
  mode?: string
  has_critical?: boolean
  has_warning?: boolean
  items?: {
    index: number
    input: string
    matched: boolean
    ingredients: string[]
    brand?: string | null
    generic?: string | null
    guideline_role?: string | null
    assessment?: SmartRxItemAssessment
    /** Which check areas had a rule for this drug; the areas in `no_rule_for` were NOT checked. */
    rule_coverage?: { checked: string[]; no_rule_for: string[] }
  }[]
  coverage?: { rules_not_evaluated?: string[]; drugs_without_rules?: string[] }
  context?: Record<string, unknown>
}

export type SmartRxOutcome =
  | { kind: "ok"; result: SmartRxResult }
  | { kind: "unavailable"; message: string }

/** Liver status as entered by the prescriber (never inferred): Child-Pugh class or none. */
export type LiverDisease = "none" | "child_pugh_a" | "child_pugh_b" | "child_pugh_c"
export const LIVER_OPTIONS: { value: LiverDisease; label: string }[] = [
  { value: "none", label: "No known liver disease" },
  { value: "child_pugh_a", label: "Child-Pugh A (mild)" },
  { value: "child_pugh_b", label: "Child-Pugh B (moderate)" },
  { value: "child_pugh_c", label: "Child-Pugh C (severe)" },
]

export interface SmartRxPatient {
  patientId: string
  encounterId?: string
  diagnosis?: string
  age?: number
  sex?: string
  /** Allergies as the doctor sees them on screen (also sent when they could not be saved to the record). "NKDA" = none known. */
  allergies?: string[]
  /** Details entered on screen that the kidney, dose and pregnancy checks need (none of them are guessed). */
  pregnant?: boolean
  lactating?: boolean
  liverDisease?: LiverDisease
  raisedLiverEnzymes?: boolean
  sickDay?: boolean
  weightKg?: number
  heightCm?: number
  creatinineMgDl?: number
  potassium?: number
  alt?: number
  ast?: number
  qtcMs?: number
  baselineConditions?: string[]
  /** What the patient says is wrong, as typed (comma separated). Split only when the request is built. */
  reportedSymptoms?: string
}

export interface PatientDetails {
  pregnant?: boolean
  lactating?: boolean
  liverDisease?: LiverDisease
  raisedLiverEnzymes?: boolean
  sickDay?: boolean
  weightKg?: number
  heightCm?: number
  creatinineMgDl?: number
  potassium?: number
  alt?: number
  ast?: number
  qtcMs?: number
  baselineConditions?: string[]
  /** What the patient says is wrong, as typed (comma separated). Split only when the request is built. */
  reportedSymptoms?: string
}

export interface BaselineOption {
  code: string
  label: string
  group?: string
}

export type BaselineOutcome = { kind: "ok"; items: BaselineOption[] } | { kind: "unavailable"; message: string }

let baselineCache: BaselineOption[] | null = null

/** The conditions a prescriber may record. They come from the server's data file; there is deliberately no built-in fallback list. */
export async function fetchBaselineConditions(): Promise<BaselineOutcome> {
  if (baselineCache) return { kind: "ok", items: baselineCache }
  try {
    const data = await apiFetch<{ items?: BaselineOption[] }>("/api/smartrx/baseline-conditions")
    const items = Array.isArray(data.items) ? data.items.filter((o) => o && typeof o.code === "string" && typeof o.label === "string") : []
    baselineCache = items
    return { kind: "ok", items }
  } catch (error) {
    return { kind: "unavailable", message: error instanceof Error && error.message ? error.message : "The list could not be reached." }
  }
}

/** Parses a typed number; undefined when empty or outside a plausible range (so a typo can never become a lab value). */
export function parseDetail(text: string, min: number, max: number): number | undefined {
  const n = Number(String(text).trim())
  return text.trim() !== "" && Number.isFinite(n) && n >= min && n <= max ? n : undefined
}

export const DETAIL_LIMITS = {
  weightKg: [0.3, 400],
  heightCm: [30, 250],
  creatinineMgDl: [0.1, 25],
  potassium: [1, 10],
  alt: [1, 5000],
  ast: [1, 5000],
  qtcMs: [200, 800],
} as const

export interface MedicationLine {
  name: string
  strength?: string
  dosage?: string
  frequency?: string
  route?: string
  duration?: string
}

export const MAX_ITEMS = 60

/** The lines the server should check: named medicines only, trimmed, capped. */
export function medicationItems(meds: MedicationLine[]) {
  return meds
    .filter((m) => (m.name || "").trim())
    .slice(0, MAX_ITEMS)
    .map((m) => {
      const item: Record<string, string> = { medicine: m.name.trim().slice(0, 300) }
      for (const key of ["strength", "dosage", "frequency", "route", "duration"] as const) {
        const value = (m[key] || "").trim()
        if (value) item[key] = value.slice(0, 80)
      }
      return item
    })
}

/** The doctor's comma-separated symptom text as short phrases: blanks dropped, long phrases cut, at most 20. */
export function splitSymptoms(text?: string): string[] {
  return (text || "")
    .split(/[,;\n]/)
    .map((x) => x.trim().slice(0, 100))
    .filter(Boolean)
    .slice(0, 20)
}

export function buildRequest(patient: SmartRxPatient, meds: MedicationLine[], options: { shadow?: boolean } = {}) {
  const request: Record<string, unknown> = { patient_id: patient.patientId, items: medicationItems(meds) }
  if (options.shadow) request.shadow = true
  if (patient.encounterId) request.encounter_id = patient.encounterId
  if (patient.diagnosis?.trim()) request.diagnosis = patient.diagnosis.trim().slice(0, 300)
  if (Number.isFinite(patient.age)) request.patient_age = String(patient.age)
  if (patient.sex) request.patient_sex = patient.sex
  if (patient.allergies?.length) request.patient_allergies = patient.allergies.join("; ").slice(0, 2000)
  if (patient.pregnant !== undefined) request.pregnant = patient.pregnant
  if (patient.lactating !== undefined) request.lactating = patient.lactating
  if (patient.liverDisease !== undefined) request.liver_disease = patient.liverDisease
  if (patient.raisedLiverEnzymes !== undefined) request.raised_liver_enzymes = patient.raisedLiverEnzymes
  if (patient.sickDay) request.sick_day = true
  if (patient.baselineConditions?.length) request.baseline_conditions = patient.baselineConditions
  const symptoms = splitSymptoms(patient.reportedSymptoms)
  if (symptoms.length) request.reported_symptoms = symptoms
  if (patient.weightKg !== undefined) request.patient_weight_kg = String(patient.weightKg)
  if (patient.heightCm !== undefined) request.patient_height_cm = String(patient.heightCm)
  const labs: Record<string, unknown> = {}
  if (patient.creatinineMgDl !== undefined) {
    labs.creatinine = patient.creatinineMgDl
    labs.creatinine_unit = "mg/dL"
  }
  if (patient.potassium !== undefined) labs.potassium = patient.potassium
  if (patient.alt !== undefined) labs.alt = patient.alt
  if (patient.ast !== undefined) labs.ast = patient.ast
  if (patient.qtcMs !== undefined) labs.qtc_ms = patient.qtcMs
  // A value typed in now is current; the date lets the engine tell a fresh result from an old one.
  if (Object.keys(labs).length) request.labs = { ...labs, measured_at: new Date().toISOString().slice(0, 10) }
  return request
}

/** Identifies one exact question, so an answer is only ever shown for the prescription it was computed for. */
export function requestSignature(patient: SmartRxPatient, meds: MedicationLine[]): string {
  return JSON.stringify(buildRequest(patient, meds))
}

function isResult(value: unknown): value is SmartRxResult {
  return !!value && typeof value === "object" && Array.isArray((value as SmartRxResult).alerts) && (value as SmartRxResult).status === "ok"
}

export async function evaluatePrescription(
  patient: SmartRxPatient,
  meds: MedicationLine[],
  signal?: AbortSignal,
  options: { shadow?: boolean } = {},
): Promise<SmartRxOutcome> {
  try {
    const result = await apiFetch<unknown>("/api/smartrx/evaluate", {
      method: "POST",
      body: JSON.stringify(buildRequest(patient, meds, options)),
      signal,
      timeoutMs: 15000,
    })
    if (!isResult(result)) return { kind: "unavailable", message: "The safety service returned an unexpected answer." }
    return { kind: "ok", result }
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : "The safety service could not be reached."
    return { kind: "unavailable", message }
  }
}

export async function fetchSmartRxAiReview(
  patient: SmartRxPatient,
  meds: MedicationLine[],
): Promise<SmartRxAiReview | null> {
  const items = medicationItems(meds)
  if (!items.length) return null
  try {
    const res = await apiFetch<SmartRxAiReview>("/api/smartrx/ai-review", {
      method: "POST",
      body: JSON.stringify({
        patient_id: patient.patientId,
        diagnosis: patient.diagnosis,
        age: patient.age,
        sex: patient.sex,
        allergies: patient.allergies,
        pregnant: patient.pregnant,
        lactating: patient.lactating,
        liver_disease: patient.liverDisease,
        creatinine_mg_dl: patient.creatinineMgDl,
        items,
      }),
      timeoutMs: 25000,
    })
    return res && res.status === "ok" && Array.isArray(res.items) ? res : null
  } catch {
    return null
  }
}

// ── acknowledging critical alerts ─────────────────────────────────────────────────────────────

export const OVERRIDE_REASONS = [
  { code: "benefit_outweighs_risk", label: "Benefit outweighs the risk for this patient" },
  { code: "already_tolerating", label: "Patient already takes it and tolerates it" },
  { code: "no_alternative", label: "No suitable alternative available" },
  { code: "dose_adjusted", label: "Dose or frequency adjusted for this patient" },
  { code: "monitoring_planned", label: "Monitoring arranged" },
  { code: "other", label: "Other (describe)" },
] as const

export interface Acknowledgement {
  reasonCode: string
  reasonText?: string
  at: string
  by?: string
}
export type Acknowledgements = Record<string, Acknowledgement>

export function reasonIsValid(code: string, text: string): boolean {
  if (!OVERRIDE_REASONS.some((r) => r.code === code)) return false
  return code !== "other" || text.trim().length >= 5
}

const SEVERITY_ORDER: Record<string, number> = { critical: 0, warning: 1, info: 2 }

export function sortAlerts(alerts: SmartRxAlert[]): SmartRxAlert[] {
  return [...alerts].sort((a, b) => (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3))
}

/** Critical alerts the prescriber has not yet acknowledged: what must be cleared before the prescription is sent. */
export function unacknowledgedCriticals(outcome: SmartRxOutcome | undefined, acks: Acknowledgements): SmartRxAlert[] {
  if (!outcome || outcome.kind !== "ok") return []
  return outcome.result.alerts.filter((a) => a.severity === "critical" && !acks[a.id])
}

export async function recordOverride(
  patient: SmartRxPatient,
  alert: SmartRxAlert,
  ack: Pick<Acknowledgement, "reasonCode" | "reasonText">,
  ruleSetVersion?: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await apiFetch("/api/smartrx/overrides", {
      method: "POST",
      body: JSON.stringify({
        patient_id: patient.patientId,
        encounter_id: patient.encounterId,
        alert_id: alert.id,
        check: alert.check,
        severity: alert.severity,
        drug_name: alert.drug_name,
        rule_set_version: ruleSetVersion,
        reason_code: ack.reasonCode,
        reason_text: ack.reasonText?.trim() || undefined,
      }),
    })
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof Error && error.message ? error.message : "The acknowledgement could not be saved." }
  }
}

/** Acknowledgements already given for this visit, so a page reload does not make the doctor repeat them. */
export async function loadOverrides(patient: SmartRxPatient): Promise<Acknowledgements> {
  try {
    const query = new URLSearchParams({ patient_id: patient.patientId })
    if (patient.encounterId) query.set("encounter_id", patient.encounterId)
    const data = await apiFetch<{ items?: { alert_id: string; reason_code: string; reason_text?: string; created_at: string; by?: string }[] }>(
      `/api/smartrx/overrides?${query.toString()}`,
    )
    const acks: Acknowledgements = {}
    for (const row of [...(data.items || [])].reverse()) {
      acks[row.alert_id] = { reasonCode: row.reason_code, reasonText: row.reason_text, at: row.created_at, by: row.by }
    }
    return acks
  } catch {
    return {}
  }
}

export function describeProvenance(alert: SmartRxAlert): { label: string; tone: "good" | "caution" | "muted" } {
  if (alert.knowledge_status === "draft") return { label: "Draft rule, under review", tone: "muted" }
  if (alert.provenance === "verified") return { label: "Guideline-verified", tone: "good" }
  if (alert.provenance === "hospital_policy") return { label: "Hospital policy", tone: "good" }
  if (alert.provenance === "cited") return { label: "Cited, not yet verified", tone: "caution" }
  return { label: "Source not verified", tone: "muted" }
}

/** Plain-language form of the engine's partial_reasons codes (e.g. "renal_function_unknown:Metformin"). */
export function explainPartialReason(code: string): string {
  const [kind, detail = ""] = code.split(/:(.*)/s)
  switch (kind) {
    case "unrecognised_drug": return `${detail} was not found in the drug catalogue`
    case "no_ingredient_mapping": return `${detail} has no active-ingredient data`
    case "ambiguous_drug": return `${detail} matches more than one product`
    case "spelling_corrected": return `${detail} was read as a similar name: please confirm`
    case "renal_function_unknown": return `no recent kidney function on record for ${detail}`
    case "allergy_status_not_recorded": return "allergy status is not recorded"
    case "allergy_not_interpreted": return `allergy "${detail}" could not be matched to a drug`
    default:
      if (kind.startsWith("egfr_not_computed")) return `kidney function could not be calculated (${detail || kind.split(":").pop()})`
      return code.replace(/_/g, " ")
  }
}

// ── allergies ───────────────────────────────────────────────────────────────────────────────

export type AllergySeverity = "mild" | "moderate" | "severe" | "unknown"

export interface AllergyEntry {
  /** Server row id; absent for an entry that only exists on this screen. */
  id?: number
  text: string
  severity?: AllergySeverity
  /** substance / class: the server understood it; unmapped: stored as text but NOT checked against prescriptions. */
  kind?: "substance" | "class" | "unmapped"
  /** True when it is saved on the patient's record; false = this screen only (lost on reload). */
  saved: boolean
  note?: string
}

export const NO_KNOWN_ALLERGY = "NKDA"

/** The allergy strings to send with a check. */
export function allergyTexts(entries: AllergyEntry[], noKnownAllergy: boolean): string[] {
  const texts = entries.map((e) => e.text.trim()).filter(Boolean)
  return texts.length ? texts : noKnownAllergy ? [NO_KNOWN_ALLERGY] : []
}

export async function loadAllergies(patientId: string): Promise<AllergyEntry[]> {
  try {
    const data = await apiFetch<{ items?: { id: number; kind: AllergyEntry["kind"]; text: string; severity?: AllergySeverity }[] }>(
      `/api/smartrx/patients/${encodeURIComponent(patientId)}/allergies`,
    )
    return (data.items || []).map((r) => ({ id: r.id, text: r.text, kind: r.kind, severity: r.severity, saved: true }))
  } catch {
    return []
  }
}

/** Saves an allergy to the record. On any failure the caller keeps it on screen (saved: false) so the check still uses it. */
export async function addAllergy(patientId: string, text: string, severity: AllergySeverity): Promise<AllergyEntry> {
  const clean = text.trim().slice(0, 300)
  try {
    const row = await apiFetch<{ id: number; kind: AllergyEntry["kind"]; text: string; severity?: AllergySeverity; matched?: boolean }>(
      `/api/smartrx/patients/${encodeURIComponent(patientId)}/allergies`,
      { method: "POST", body: JSON.stringify({ text: clean, severity }) },
    )
    return {
      id: row.id,
      text: row.text || clean,
      kind: row.kind,
      severity: row.severity || severity,
      saved: true,
      note: row.kind === "unmapped" ? "Saved, but not recognised as a drug or drug class, so it will not be checked against prescriptions." : undefined,
    }
  } catch (error) {
    const why = error instanceof Error && error.message ? error.message : "the server could not be reached"
    return { text: clean, severity, saved: false, note: `Not saved to the patient record (${why}). It is used for this check only and will be lost on reload.` }
  }
}

export async function removeAllergy(patientId: string, entry: AllergyEntry): Promise<boolean> {
  if (!entry.saved || entry.id === undefined) return true
  try {
    await apiFetch(`/api/smartrx/patients/${encodeURIComponent(patientId)}/allergies/${entry.id}`, { method: "DELETE" })
    return true
  } catch {
    return false
  }
}

// ── guideline lookup by diagnosis (Indian sources first) ──────────────────────────────────────

export interface GuidelineHit {
  source_id: string
  source_name: string
  jurisdiction: string
  page: string
  method: string
  verifiable: boolean
  /** Match markers are [[ ]]: never HTML. */
  snippet: string
  rank?: number
  /** "partial": not every word the doctor typed appears on this page. */
  match?: "partial"
}

export type GuidelineOutcome = { kind: "ok"; items: GuidelineHit[]; scope: "India" | "all" } | { kind: "unavailable"; message: string }

export const MIN_GUIDELINE_QUERY = 4

export async function searchGuidelines(query: string, scope: "India" | "all" = "India", limit = 6): Promise<GuidelineOutcome> {
  const q = query.trim().slice(0, 200)
  if (q.length < MIN_GUIDELINE_QUERY) return { kind: "ok", items: [], scope }
  try {
    const data = await apiFetch<{ items?: GuidelineHit[] }>(
      `/api/smartrx/guidelines/search?${new URLSearchParams({ q, jurisdiction: scope, limit: String(limit) }).toString()}`,
    )
    return { kind: "ok", items: Array.isArray(data.items) ? data.items : [], scope }
  } catch (error) {
    return { kind: "unavailable", message: error instanceof Error && error.message ? error.message : "The guideline library could not be reached." }
  }
}

/** Splits a snippet on its [[ ]] markers so a screen can highlight matches without ever rendering document text as HTML. */
export function splitHighlights(snippet: string): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = []
  const pattern = /\[\[(.*?)\]\]/gs
  let last = 0
  for (const m of snippet.matchAll(pattern)) {
    if (m.index! > last) parts.push({ text: snippet.slice(last, m.index), hit: false })
    parts.push({ text: m[1], hit: true })
    last = m.index! + m[0].length
  }
  if (last < snippet.length) parts.push({ text: snippet.slice(last), hit: false })
  return parts
}

// ── medicines a national guideline lists for a diagnosis (approved, cited, two-person reviewed) ──────

export type TreatmentRole = "first_line" | "alternative" | "adjunct" | "avoid"

export interface TreatmentOption {
  drug: string
  role: TreatmentRole
  diagnosis: string
  applies_to: "any" | "adult" | "child"
  note?: string | null
  source_id: string
  source_name?: string | null
  source_page: string
  provenance: string
}

export type TreatmentOutcome = { kind: "ok"; items: TreatmentOption[]; disclaimer: string } | { kind: "unavailable"; message: string }

export const ROLE_LABELS: Record<TreatmentRole, string> = {
  first_line: "First-line",
  alternative: "Alternative",
  adjunct: "Add-on",
  avoid: "Guideline advises against",
}
export const ROLE_ORDER: TreatmentRole[] = ["first_line", "alternative", "adjunct", "avoid"]

export const TREATMENT_DISCLAIMER = "Listed in the cited national guideline. This is reference material, not a prescription or a recommendation for this patient."

export async function fetchTreatmentOptions(diagnosis: string): Promise<TreatmentOutcome> {
  const q = diagnosis.trim().slice(0, 200)
  if (q.length < MIN_GUIDELINE_QUERY) return { kind: "ok", items: [], disclaimer: TREATMENT_DISCLAIMER }
  try {
    const data = await apiFetch<{ items?: TreatmentOption[]; disclaimer?: string }>(`/api/smartrx/treatment-options?${new URLSearchParams({ diagnosis: q }).toString()}`)
    return { kind: "ok", items: Array.isArray(data.items) ? data.items : [], disclaimer: data.disclaimer || TREATMENT_DISCLAIMER }
  } catch (error) {
    return { kind: "unavailable", message: error instanceof Error && error.message ? error.message : "The treatment listings could not be reached." }
  }
}
