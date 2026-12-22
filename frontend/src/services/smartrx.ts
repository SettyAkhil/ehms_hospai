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

export interface SmartRxItemStatuses {
  medicine_identity_status: "IDENTIFIED" | "AMBIGUOUS" | "NOT_MAPPED"
  patient_fact_status: "VERIFIED" | "PATIENT_REPORTED" | "CLINICIAN_REPORTED" | "MISSING" | "CONFLICTING" | "REJECTED"
  clinical_knowledge_status:
    | "APPROVED_EVIDENCE_FOUND"
    | "REFERENCE_FOUND_NOT_APPROVED"
    | "EVIDENCE_NOT_APPLICABLE"
    | "NO_MATCHING_EVIDENCE"
    | "SOURCE_UNAVAILABLE"
    | "RETRIEVAL_FAILED"
  rule_execution_status:
    | "PASS"
    | "ALERT"
    | "NOT_APPLICABLE"
    | "PATIENT_DATA_REQUIRED"
    | "APPROVED_RULE_UNAVAILABLE"
    | "EXECUTION_FAILED"
  clinical_assessment_status:
    | "SUPPORTED"
    | "CONDITIONALLY_SUPPORTED"
    | "CLINICAL_REVIEW_REQUIRED"
    | "POTENTIALLY_INAPPROPRIATE"
    | "ASSESSMENT_INCOMPLETE"
  status_explanation?: string
}

export interface SmartRxMissingInfoItem {
  key: string
  category: string
  label: string
  reason: string
  affected_medicines: string[]
}

export interface SmartRxIntelligentQuestion {
  id: string
  question: string
  reason: string
  affected_medicines: string[]
  concern: string
  supporting_evidence: string
  expected_response_type: string
  allowed_answers?: string[]
  unit?: string
  potential_effect: string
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
    method?: string
    confidence?: number
    ambiguous?: boolean
    ingredients: string[]
    brand?: string | null
    generic?: string | null
    nlem_level?: string | null
    route_hint?: string | null
    strengths?: string[]
    guideline_role?: string | null
    assessment?: SmartRxItemAssessment
    statuses?: SmartRxItemStatuses
    /** Which check areas had a rule for this drug; the areas in `no_rule_for` were NOT checked. */
    rule_coverage?: { checked: string[]; no_rule_for: string[] }
  }[]
  missing_info?: SmartRxMissingInfoItem[]
  intelligent_questions?: SmartRxIntelligentQuestion[]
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
  /** Vital signs as the nurse recorded them (free text). Read, never guessed: see `vitalsForRequest`. */
  vitals?: VitalsInput
}

/** Vital signs as typed at the nurse station: every field is text, and may be empty or in either unit. */
export interface VitalsInput {
  bp?: string
  pulse?: string
  temp?: string
  spo2?: string
  respiratoryRate?: string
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

/**
 * What the engine is told about the patient's vital signs. Only values that can be read with certainty are sent: a blank, a word, or a
 * temperature that could be either Celsius or Fahrenheit is left out (the engine then says the vital is "not on record" rather than
 * assuming a normal one). The server applies its own plausibility ranges as well.
 */
export function vitalsForRequest(v: VitalsInput | undefined): Record<string, unknown> | undefined {
  if (!v) return undefined
  const out: Record<string, unknown> = {}
  const num = (text?: string): number | undefined => {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(?:%|bpm|\/min)?\s*$/i.exec(text ?? "")
    return m ? Number(m[1]) : undefined
  }
  if (v.bp?.trim()) out.bp = v.bp.trim()
  const pulse = num(v.pulse)
  if (pulse !== undefined) out.pulse = pulse
  const spo2 = num(v.spo2)
  if (spo2 !== undefined) out.spo2 = spo2
  const rr = num(v.respiratoryRate)
  if (rr !== undefined) out.resp_rate = rr
  const raw = /^\s*(\d+(?:\.\d+)?)\s*(?:°|º)?\s*([cf])?\s*$/i.exec(v.temp ?? "")
  if (raw) {
    const t = Number(raw[1])
    const unit = raw[2]?.toLowerCase()
    if (unit === "f" || (!unit && t >= 80 && t <= 115)) out.temp_c = Math.round(((t - 32) * 5) / 9 * 10) / 10
    else if (unit === "c" || (!unit && t >= 25 && t <= 45)) out.temp_c = t
  }
  return Object.keys(out).length ? out : undefined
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
  const vitals = vitalsForRequest(patient.vitals)
  if (vitals) request.vitals = vitals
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

export type SuggestionScreen =
  | { verdict: "clear" }
  | { verdict: "caution"; alerts: SmartRxAlert[] }
  | { verdict: "blocked"; alerts: SmartRxAlert[] }
  | { verdict: "unchecked"; message: string }

/**
 * Runs each suggested medicine through the safety check together with what is already prescribed, so an AI suggestion that
 * would raise a new critical alert is not offered as a one-click add. Only alerts the suggestion adds count: anything already
 * raised by the current prescription is excluded. A suggestion that could not be checked is labelled, never shown as safe.
 */
export async function screenSuggestions(
  patient: SmartRxPatient,
  existing: MedicationLine[],
  candidates: MedicationLine[],
): Promise<SuggestionScreen[]> {
  let baseline = new Set<string>()
  if (medicationItems(existing).length) {
    const base = await evaluatePrescription(patient, existing)
    if (base.kind === "ok") baseline = new Set(base.result.alerts.map((a) => a.id))
  }
  const out: SuggestionScreen[] = []
  for (const candidate of candidates) {
    const outcome = await evaluatePrescription(patient, [...existing, candidate])
    if (outcome.kind !== "ok") {
      out.push({ verdict: "unchecked", message: outcome.message })
      continue
    }
    const added = outcome.result.alerts.filter((a) => !baseline.has(a.id) && (a.severity === "critical" || a.severity === "warning"))
    out.push(
      added.some((a) => a.severity === "critical")
        ? { verdict: "blocked", alerts: added }
        : added.length
          ? { verdict: "caution", alerts: added }
          : { verdict: "clear" },
    )
  }
  return out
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

import type { ScreenRecords } from "../lib/reviewRecords"

// ── AI case review (advisory) ───────────────────────────────────────────────────────────────

export interface DatasetFact {
  kind: string
  medicine: string | null
  text: string
  severity: string | null
  source: string | null
  source_version?: string | null
  /** "approved", or "draft": in the dataset but not yet signed off by a clinician. */
  status: string
}

export type Assessment = "appropriate_within_scope" | "conditionally_appropriate" | "requires_review" | "high_risk" | "insufficient_evidence"

export interface ReviewQuestion {
  text: string
  symptom: string
  why: string
  answer_type?: "yes_no" | "number" | "date" | "text" | "choice"
  choices?: string[]
  unit?: string
  evidence: string[]
}

/** The rules engine's findings, computed on the server for this review. The AI cannot change them. */
export interface DeterministicFindings {
  ran: boolean
  check_status?: string | null
  partial_reasons?: string[]
  rule_set_version?: string | null
  alerts: { id: string; severity: string; title: string; message?: string; drug_name?: string; recommendation?: string; source?: string; is_blocking?: boolean }[]
}

export interface CaseReview {
  status: "ok" | "unavailable" | "pending"
  reason?: string
  session_id?: string | null
  /** What the review was based on: each kind of record, with its state and what is on file. */
  context?: Record<string, { state: string; items?: { value: string; source?: string; state?: string }[] }>
  /** "run": the claim check ran. */
  claim_check?: string
  deterministic: DeterministicFindings
  /** Written by the server from validated findings only. */
  conclusion: string
  /** The model's own opening paragraph: shown labelled as unverified. */
  summary: string
  summary_validated?: boolean
  condition_reviews: { condition: string; current_situation: string; progression: string; possible_complications: string[]; monitoring: string[]; evidence: string[]; from_dataset: boolean }[]
  medicine_reviews: { medicine: string; indication: string; purpose: string; benefit_for_patient: string; assessment: Assessment; assessment_basis: string[]; monitoring: string[]; evidence: string[]; ingredients?: string[] }[]
  positive_observations: { medicine: string; observation: string; benefit: string; evidence: string[]; assessment: Assessment; claim_check?: "verified"; quote?: string }[]
  rejected_positive_count?: number
  /** Supported concerns only: each cites a dataset entry that exists, that the model judged to apply, and that is about the medicine. */
  concerns: { medicine: string | null; severity: "info" | "watch" | "important"; title: string; detail: string; evidence: string[]; evidence_status?: "approved" | "draft"; claim_check?: "verified" | "not_run"; quote?: string }[]
  /** The model's other observations: kept visible, never shown as findings. */
  unverified_observations: { medicine: string | null; title: string; detail: string; reason: string }[]
  gaps: string[]
  investigations: { test: string; reason: string }[]
  alternatives: { instead_of: string; option: string; reason: string; evidence: string[] }[]
  symptom_matches: { symptom: string; note: string; evidence: string[] }[]
  questions: ReviewQuestion[]
  /** One verdict per dataset line the model was given: does it bear on THIS patient, and how. */
  fact_reviews: { id: string; applies: boolean; why: string }[]
  /** Every dataset line shown or cited above, by id. */
  evidence?: Record<string, DatasetFact>
  dataset?: {
    available: boolean
    facts_given: number
    facts_cited: number
    facts_judged?: number
    facts_applying?: number
    passages_given?: number
    resolved: Record<string, string[]>
    /** Medicines that could not be matched to an active ingredient, so the dataset could say nothing about them. */
    unmatched?: string[]
  }
}

export interface CaseReviewInput {
  patient: SmartRxPatient
  /** Terms the patient has, and terms the patient was asked about and does not have. Anything else is "not mentioned" and is not sent. */
  symptomsPresent: string[]
  symptomsDenied: string[]
  history?: string
  examination?: string
  /** The nurse's readings as text (BP, pulse, temperature, SpO2, weight), the same ones the doctor sees. */
  vitals?: string
  /** Investigations ordered on this prescription. */
  investigations?: string[]
  /** The prescription sheet as the doctor wrote it: diagnosis, medicines, investigations, advice. */
  prescriptionText?: string
  /** Lab results and radiology reports held on this screen (their stores are in the browser, not the SmartRx database). */
  records?: ScreenRecords
  medicines: MedicationLine[]
}

/** The request body: what the model may read, plus the exact request the safety check uses, so the server runs the rules engine itself. */
export function buildCaseReviewRequest(input: CaseReviewInput) {
  const p = input.patient
  return {
    patient_id: p.patientId,
    encounter_id: p.encounterId,
    diagnosis: p.diagnosis,
    patient: {
      age: p.age, sex: p.sex, weight_kg: p.weightKg, creatinine_mg_dl: p.creatinineMgDl, potassium: p.potassium, alt: p.alt, ast: p.ast,
      qtc_ms: p.qtcMs, pregnant: p.pregnant, lactating: p.lactating, liver_disease: p.liverDisease, allergies: p.allergies,
      conditions: p.baselineConditions,
    },
    symptoms_present: input.symptomsPresent,
    symptoms_denied: input.symptomsDenied,
    history: input.history,
    examination: input.examination,
    vitals: input.vitals?.slice(0, 300) || undefined,
    investigations: (input.investigations ?? []).map((x) => x.trim().slice(0, 120)).filter(Boolean).slice(0, 30),
    prescription_text: input.prescriptionText?.trim().slice(0, 2500) || undefined,
    medicines: medicationItems(input.medicines),
    screen_records: input.records && (input.records.labs.length || input.records.radiology.length) ? input.records : undefined,
    evaluation: buildRequest(p, input.medicines),
  }
}

export type ReviewDecision = "acknowledged" | "accepted_suggestion" | "modified_prescription" | "dismissed"

/** What the doctor did with a review. Stored by the server and never edited. Returns false if it could not be stored. */
export async function recordReviewDecision(sessionId: string, decision: ReviewDecision, note?: string): Promise<boolean> {
  try {
    await apiFetch(`/api/smartrx/case-review/${encodeURIComponent(sessionId)}/decision`, { method: "POST", body: JSON.stringify({ decision, note }), timeoutMs: 8000 })
    return true
  } catch {
    return false
  }
}

const UNAVAILABLE: CaseReview = {
  status: "unavailable", deterministic: { ran: false, alerts: [] }, conclusion: "", summary: "", condition_reviews: [], medicine_reviews: [],
  positive_observations: [], concerns: [], unverified_observations: [], gaps: [], investigations: [], alternatives: [], symptom_matches: [],
  questions: [], fact_reviews: [],
}

const isReport = (res: any): res is CaseReview => !!res && (res.status === "ok" || res.status === "unavailable") && Array.isArray(res.concerns) && !!res.deterministic

export interface ReviewStage { key: string; label: string; state: "running" | "done" | "skipped" | "failed"; at?: number; detail?: string | null }
export interface ReviewPolling { intervalMs?: number; maxPolls?: number; onStages?: (stages: ReviewStage[]) => void }

/** Asks for the review. If the server answers "pending" (asynchronous mode) the engine's findings are already in that answer; the AI part is fetched
 *  from the stored session until it is ready. A review that never finishes comes back as unavailable with the engine's findings kept. */
export async function requestCaseReview(input: CaseReviewInput, polling: ReviewPolling = {}): Promise<CaseReview> {
  const { intervalMs = 1200, maxPolls = 60, onStages } = polling
  try {
    const res = await apiFetch<CaseReview>("/api/smartrx/case-review", {
      method: "POST",
      body: JSON.stringify({ ...buildCaseReviewRequest(input), async: true }),
      timeoutMs: 60000,
    })
    if (res && res.status === "pending" && res.session_id && res.deterministic) {
      for (let i = 0; i < maxPolls; i++) {
        await new Promise((r) => setTimeout(r, intervalMs))
        let got: { ai_status?: string; report?: CaseReview; stages?: ReviewStage[] } | undefined
        try {
          got = await apiFetch<{ ai_status?: string; report?: CaseReview; stages?: ReviewStage[] }>(`/api/smartrx/case-review/${encodeURIComponent(res.session_id)}`, { timeoutMs: 8000 })
        } catch { continue }
        if (got?.stages && onStages) onStages(got.stages)
        if (got && got.ai_status && got.ai_status !== "pending" && isReport(got.report)) return { ...got.report, session_id: res.session_id }
      }
      return { ...UNAVAILABLE, deterministic: res.deterministic, reason: "timeout", session_id: res.session_id, conclusion: res.conclusion || "" }
    }
    return isReport(res) ? res : UNAVAILABLE
  } catch {
    return UNAVAILABLE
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

export type ClearanceOutcome =
  | { kind: "cleared"; token: string; engineUnavailable?: boolean }
  | { kind: "blocked"; blocking: { id: string; check: string; drug_name?: string }[] }
  | { kind: "engine_unavailable"; message: string }
  | { kind: "error"; message: string }

/**
 * Asks the server to clear a prescription for sending. The server runs the check itself and returns a short-lived signed token
 * only when no critical alert is left unacknowledged. If the check cannot run, medicines are not cleared unless the prescriber
 * gives a reason, which is written to the audit trail.
 */
export async function requestClearance(
  patient: SmartRxPatient,
  meds: MedicationLine[],
  engineUnavailableReason?: string,
): Promise<ClearanceOutcome> {
  try {
    const body: Record<string, unknown> = buildRequest(patient, meds)
    if (engineUnavailableReason?.trim()) body.engine_unavailable_override = { reason_text: engineUnavailableReason.trim() }
    const res = await apiFetch<{
      cleared: boolean
      token?: string
      engine_unavailable?: boolean
      message?: string
      blocking?: { id: string; check: string; drug_name?: string }[]
    }>("/api/smartrx/clearance", { method: "POST", body: JSON.stringify(body) })
    if (res.cleared && res.token) return { kind: "cleared", token: res.token, engineUnavailable: res.engine_unavailable }
    if (res.engine_unavailable) return { kind: "engine_unavailable", message: res.message || "The safety check could not run." }
    return { kind: "blocked", blocking: res.blocking || [] }
  } catch (error) {
    // The server could not be reached or refused: treat as "check could not run" so medicines are never sent unchecked.
    return { kind: "engine_unavailable", message: error instanceof Error && error.message ? error.message : "The safety check could not run." }
  }
}

/** Audit record of a swap, dose change or removal made because of an alert. Best effort: it never blocks the doctor. */
export async function recordIntervention(
  patient: SmartRxPatient,
  action: "SWAPPED" | "DOSE_ADJUSTED" | "REMOVED" | "ALLERGY_FROM_CONSULT" | "REACTION_DISMISSED" | "CONTEXT_CONFIRMED" | "CONTEXT_CORRECTED" | "CONTEXT_UNCERTAIN" | "FACT_VERIFIED" | "FACT_REJECTED" | "FACT_EDITED",
  detail: { drugName: string; reasonText?: string; replacementDrug?: string; alert?: SmartRxAlert; ruleSetVersion?: string },
): Promise<boolean> {
  try {
    await apiFetch("/api/smartrx/interventions", {
      method: "POST",
      body: JSON.stringify({
        patient_id: patient.patientId,
        encounter_id: patient.encounterId,
        action,
        drug_name: detail.drugName,
        replacement_drug: detail.replacementDrug,
        alert_id: detail.alert?.id,
        check: detail.alert?.check,
        severity: detail.alert?.severity,
        rule_set_version: detail.ruleSetVersion,
        reason_text: detail.reasonText,
      }),
    })
    return true
  } catch {
    return false
  }
}

export interface TimelineEvent {
  at: string
  kind: string
  version?: string | null
  actor?: string | null
  drug_name?: string | null
  detail?: string
  severity?: string | null
}

/** What the safety check showed and what the prescriber did about it, for this patient and visit. Empty when it cannot be loaded. */
export async function loadTimeline(patient: Pick<SmartRxPatient, "patientId" | "encounterId">): Promise<TimelineEvent[]> {
  try {
    const query = new URLSearchParams({ patient_id: patient.patientId })
    if (patient.encounterId) query.set("encounter_id", patient.encounterId)
    const res = await apiFetch<{ items?: TimelineEvent[] }>(`/api/smartrx/timeline?${query.toString()}`)
    return res.items || []
  } catch {
    return []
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


/** The server's calculation of scheduled administrations and units to dispense for each line. Null when it could not be reached. */
export async function fetchSupplyPlans(lines: { dosage?: string; frequency?: string; duration?: string }[]) {
  try {
    const res = await apiFetch<{ plans?: any[] }>("/api/smartrx/dosing/plan", {
      method: "POST",
      body: JSON.stringify({ items: lines.map((l) => ({ dosage: l.dosage ?? "", frequency: l.frequency ?? "", duration: l.duration ?? "" })) }),
      timeoutMs: 8000,
    })
    if (!Array.isArray(res?.plans) || res.plans.length !== lines.length) return null
    return res.plans.map((p) => ({
      status: p.status,
      administrationsPerDay: p.administrations_per_day ?? null,
      unitsPerDose: p.units_per_dose ?? null,
      durationDays: p.duration_days ?? null,
      totalAdministrations: p.total_administrations ?? null,
      dispensingUnits: p.dispensing_units ?? null,
      assumptions: p.assumptions ?? [],
      source: "server" as const,
    }))
  } catch {
    return null
  }
}
