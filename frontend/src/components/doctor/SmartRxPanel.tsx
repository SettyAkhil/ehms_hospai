import React, { useMemo, useState } from "react"
import type { SmartRxState } from "../../hooks/useSmartRx"
import {
  DETAIL_LIMITS,
  LIVER_OPTIONS,
  explainPartialReason,
  parseDetail,
  sortAlerts,
  type Acknowledgements,
  type AllergyEntry,
  type AllergySeverity,
  type BaselineOption,
  type PatientDetails,
  type SmartRxAlert,
} from "../../services/smartrx"
import AuditHistory from "./smartrx/AuditHistory"
import ClinicalAlertCard from "./smartrx/ClinicalAlertCard"
import DoctorDecisionPanel from "./smartrx/DoctorDecisionPanel"
import MedicationAnalysisCard from "./smartrx/MedicationAnalysisCard"
import PatientClinicalSummary from "./smartrx/PatientClinicalSummary"
import SafetyCheckList from "./smartrx/SafetyCheckList"
import SafetyOverview from "./smartrx/SafetyOverview"
import SmartRxHeader from "./smartrx/SmartRxHeader"
import {
  deriveSafetyChecks,
  type AuditEntry,
  type DoctorDecisionStatus,
  type MedicationDisplayMeta,
  type PatientSnapshot,
} from "./smartrx/assessmentModel"

export interface AllergySectionProps {
  entries: AllergyEntry[]
  noKnownAllergy: boolean
  busy?: boolean
  error?: string | null
  onAdd: (text: string, severity: AllergySeverity) => void
  onRemove: (entry: AllergyEntry) => void
  onNoKnownAllergy: (value: boolean) => void
}

function AllergySection({ entries, noKnownAllergy, busy, error, onAdd, onRemove, onNoKnownAllergy }: AllergySectionProps) {
  const [text, setText] = useState("")
  const [severity, setSeverity] = useState<AllergySeverity>("unknown")
  const canAdd = text.trim().length >= 2 && !busy
  const submit = () => {
    if (!canAdd) return
    onAdd(text.trim(), severity)
    setText("")
  }
  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3" data-testid="smartrx-allergies">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11.5px] font-bold uppercase tracking-wide text-[#334155]">Allergies</span>
        {entries.length === 0 && !noKnownAllergy && (
          <span className="rounded-full bg-[#FEF3C7] border border-[#FDE68A] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]" data-testid="smartrx-allergy-missing">
            not recorded: the check cannot test for allergies
          </span>
        )}
        {entries.length === 0 && noKnownAllergy && (
          <span className="rounded-full bg-[#DCFCE7] border border-[#BBF7D0] px-2.5 py-0.5 text-[11px] font-semibold text-[#166534]">
            No known drug allergies (confirmed on this screen)
          </span>
        )}
        {entries.map((e) => (
          <span
            key={`${e.id ?? "local"}-${e.text}`}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium ${
              e.kind === "unmapped" || !e.saved
                ? "border-[#FCD34D] bg-[#FFFBEB] text-[#92400E]"
                : "border-[#CBD5E1] bg-white text-[#0F172A]"
            }`}
          >
            {e.text}
            {e.severity && e.severity !== "unknown" && (
              <span className="text-[10px] font-bold uppercase text-[#DC2626]">{e.severity}</span>
            )}
            <button
              type="button"
              aria-label={`Remove ${e.text}`}
              onClick={() => onRemove(e)}
              className="cursor-pointer text-[#64748B] hover:text-[#DC2626] font-bold leading-none"
            >
              ×
            </button>
          </span>
        ))}
      </div>

      {entries
        .filter((e) => e.note)
        .map((e) => (
          <p key={`note-${e.id ?? e.text}`} className="mt-1.5 text-[11px] text-[#92400E]" data-testid="smartrx-allergy-note">
            {e.text}: {e.note}
          </p>
        ))}

      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <input
          value={text}
          maxLength={300}
          placeholder="Add allergy (e.g. penicillin, sulfa, aspirin)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              submit()
            }
          }}
          className="h-8 flex-1 min-w-[14rem] rounded-md border border-[#CBD5E1] bg-white px-2.5 text-[12px] text-[#0F172A] focus:outline-none focus:border-[#0F766E]"
        />
        <select
          value={severity}
          onChange={(e) => setSeverity(e.target.value as AllergySeverity)}
          className="h-8 rounded-md border border-[#CBD5E1] bg-white px-2 text-[12px] text-[#334155]"
          aria-label="Severity"
        >
          <option value="unknown">severity?</option>
          <option value="mild">mild</option>
          <option value="moderate">moderate</option>
          <option value="severe">severe</option>
        </select>
        <button
          type="button"
          disabled={!canAdd}
          onClick={submit}
          className="h-8 rounded-md bg-[#0F766E] hover:bg-[#115E59] px-3 text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer transition-colors"
        >
          {busy ? "Saving…" : "Add"}
        </button>
        {entries.length === 0 && (
          <label className="flex cursor-pointer items-center gap-1.5 rounded-md border border-[#E2E8F0] bg-white px-2.5 h-8 text-[11.5px] font-medium text-[#334155]">
            <input type="checkbox" checked={noKnownAllergy} onChange={(e) => onNoKnownAllergy(e.target.checked)} />
            No known drug allergies
          </label>
        )}
      </div>
      {error && (
        <p className="mt-1.5 text-[11.5px] font-medium text-[#DC2626]" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export interface DetailsSectionProps {
  sex?: string
  age?: number
  values: PatientDetails
  onChange: (next: PatientDetails) => void
  baselineOptions?: BaselineOption[]
  baselineStatus?: "loading" | "ready" | "unavailable"
}

const DETAIL_FIELDS = [
  { key: "weightKg", label: "Weight (kg)", unit: "kg", why: "weight-based doses" },
  { key: "heightCm", label: "Height (cm)", unit: "cm", why: "kidney function in children" },
  { key: "creatinineMgDl", label: "Creatinine (mg/dL)", unit: "mg/dL", why: "kidney function (eGFR needs age and sex too)" },
  { key: "potassium", label: "Potassium (mEq/L)", unit: "mEq/L", why: "potassium-sensitive drugs" },
  { key: "alt", label: "ALT (U/L)", unit: "U/L", why: "hepatic enzyme safety rules" },
  { key: "ast", label: "AST (U/L)", unit: "U/L", why: "hepatic enzyme safety rules" },
  { key: "qtcMs", label: "QTc (ms)", unit: "ms", why: "QT-prolongation safety rules" },
] as const

function NumberField({
  field,
  value,
  onChange,
}: {
  field: (typeof DETAIL_FIELDS)[number]
  value?: number
  onChange: (v: number | undefined) => void
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value))
  const [min, max] = DETAIL_LIMITS[field.key]
  const invalid = text.trim() !== "" && parseDetail(text, min, max) === undefined
  return (
    <label className="flex flex-col text-[11px] font-semibold text-[#475569]" title={`Used for ${field.why}`}>
      {field.label}
      <input
        inputMode="decimal"
        value={text}
        aria-invalid={invalid}
        onChange={(e) => {
          setText(e.target.value)
          onChange(parseDetail(e.target.value, min, max))
        }}
        className={`mt-1 h-8 w-full rounded-md border bg-white px-2.5 text-[12px] font-normal text-[#0F172A] focus:outline-none focus:border-[#0F766E] ${
          invalid ? "border-[#DC2626]" : "border-[#CBD5E1]"
        }`}
      />
      {invalid && (
        <span className="mt-0.5 text-[10px] font-normal text-[#B91C1C]">
          between {min} and {max}
        </span>
      )}
    </label>
  )
}

function DetailsSection({ sex, age, values, onChange, baselineOptions = [], baselineStatus }: DetailsSectionProps) {
  const canBePregnant = /^f/i.test(sex || "") && age !== undefined && age >= 10 && age <= 55
  const child = age !== undefined && age < 18
  const given = [
    values.pregnant ? "pregnant" : "",
    values.lactating ? "breastfeeding" : "",
    values.liverDisease ? (LIVER_OPTIONS.find((o) => o.value === values.liverDisease)?.label || "").toLowerCase() : "",
    values.raisedLiverEnzymes ? "liver enzymes > 3x" : "",
    values.weightKg !== undefined ? `${values.weightKg} kg` : "",
    values.heightCm !== undefined ? `${values.heightCm} cm` : "",
    values.creatinineMgDl !== undefined ? `Cr ${values.creatinineMgDl} mg/dL` : "",
    values.potassium !== undefined ? `K+ ${values.potassium}` : "",
    values.alt !== undefined ? `ALT ${values.alt}` : "",
    values.ast !== undefined ? `AST ${values.ast}` : "",
    values.qtcMs !== undefined ? `QTc ${values.qtcMs} ms` : "",
    values.reportedSymptoms?.trim() ? `symptoms: ${values.reportedSymptoms.trim()}` : "",
    ...(values.baselineConditions || []).map((c) => baselineOptions.find((o) => o.code === c)?.label || c),
  ].filter(Boolean)

  return (
    <details
      className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5"
      data-testid="smartrx-details"
      open={given.length > 0 || canBePregnant}
    >
      <summary className="cursor-pointer text-[12px] font-bold text-[#334155] select-none">
        Patient clinical details{" "}
        <span className="font-normal text-[#64748B]" data-testid="smartrx-details-summary">
          {given.length
            ? `(${given.join(" · ")})`
            : "(optional — enter creatinine, weight, pregnancy or liver status for deeper checks)"}
        </span>
      </summary>

      <div className="mt-3 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {canBePregnant && (
            <>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#CBD5E1] bg-white px-3 py-1 text-[12px] font-medium text-[#334155]">
                <input
                  type="checkbox"
                  checked={!!values.pregnant}
                  onChange={(e) => onChange({ ...values, pregnant: e.target.checked })}
                />
                Pregnant
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#CBD5E1] bg-white px-3 py-1 text-[12px] font-medium text-[#334155]">
                <input
                  type="checkbox"
                  checked={!!values.lactating}
                  onChange={(e) => onChange({ ...values, lactating: e.target.checked })}
                />
                Breastfeeding
              </label>
            </>
          )}
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[#CBD5E1] bg-white px-3 py-1 text-[12px] font-medium text-[#334155]">
            <input
              type="checkbox"
              checked={!!values.raisedLiverEnzymes}
              onChange={(e) => onChange({ ...values, raisedLiverEnzymes: e.target.checked ? true : undefined })}
            />
            Liver enzymes &gt; 3× normal
          </label>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <label className="flex flex-col text-[11px] font-semibold text-[#475569]">
            Liver status
            <select
              aria-label="Liver status"
              value={values.liverDisease ?? ""}
              onChange={(e) =>
                onChange({ ...values, liverDisease: (e.target.value || undefined) as PatientDetails["liverDisease"] })
              }
              className="mt-1 h-8 rounded-md border border-[#CBD5E1] bg-white px-2 text-[12px] font-normal text-[#0F172A]"
            >
              <option value="">Not entered</option>
              {LIVER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          {DETAIL_FIELDS.filter((f) => f.key !== "heightCm" || child).map((f) => (
            <NumberField key={f.key} field={f} value={values[f.key]} onChange={(v) => onChange({ ...values, [f.key]: v })} />
          ))}
        </div>

        <label className="flex flex-col gap-1 border-t border-[#E2E8F0] pt-2 text-[11px] font-semibold text-[#475569]">
          Reported symptoms (to spot prescribing cascades)
          <input
            type="text"
            maxLength={400}
            aria-label="Symptoms the patient reports"
            placeholder="e.g. dry cough, ankle swelling (comma separated)"
            value={values.reportedSymptoms ?? ""}
            onChange={(e) => onChange({ ...values, reportedSymptoms: e.target.value || undefined })}
            className="h-8 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-[12px] font-normal text-[#0F172A]"
          />
        </label>

        {baselineOptions.length > 0 || baselineStatus === "unavailable" ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-2">
            <span className="text-[11px] font-semibold text-[#475569]">Congenital / baseline:</span>
            {baselineStatus === "unavailable" && (
              <span className="text-[11px] text-[#92400E]" role="alert" data-testid="smartrx-baseline-unavailable">
                The list of conditions could not be loaded, so none can be recorded now. Congenital conditions are not being checked.
              </span>
            )}
            {baselineOptions.map((opt) => {
              const checked = (values.baselineConditions || []).includes(opt.code)
              return (
                <label
                  key={opt.code}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[#E2E8F0] bg-white px-2.5 py-0.5 text-[11px] text-[#334155]"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(e) => {
                      const prev = values.baselineConditions || []
                      const next = e.target.checked ? [...prev, opt.code] : prev.filter((c) => c !== opt.code)
                      onChange({ ...values, baselineConditions: next.length ? next : undefined })
                    }}
                  />
                  {opt.label}
                </label>
              )
            })}
          </div>
        ) : null}

        {age === undefined && (
          <p className="text-[11px] text-[#92400E]">The patient's age is not on record: dose and kidney checks cannot run until it is.</p>
        )}
        {!sex && (
          <p className="text-[11px] text-[#92400E]">The patient's sex is not on record: kidney function cannot be calculated from creatinine.</p>
        )}
      </div>
    </details>
  )
}

export interface SmartRxPanelProps {
  details?: DetailsSectionProps
  diagnosis?: string
  patientInfo?: PatientSnapshot
  medicationsMeta?: MedicationDisplayMeta[]
  doctorId?: string
  readOnly?: boolean
  allergies?: AllergySectionProps
  state: SmartRxState
  acks: Acknowledgements
  onAcknowledge: (alert: SmartRxAlert, reasonCode: string, reasonText: string) => void
  /** One-click remediation: take the medicine named by the alert off the prescription. */
  onRemoveMedicine?: (alert: SmartRxAlert) => void
  busyAlertId?: string | null
  error?: string | null
  stale?: boolean
}

export default function SmartRxPanel({
  state,
  acks,
  onAcknowledge,
  onRemoveMedicine,
  busyAlertId,
  error,
  stale,
  allergies,
  details,
  diagnosis,
  patientInfo,
  medicationsMeta,
  doctorId,
  readOnly,
}: SmartRxPanelProps) {
  const [expandAll, setExpandAll] = useState(false)
  const [decision, setDecision] = useState<DoctorDecisionStatus>("pending")
  const [remarks, setRemarks] = useState("")
  const [localAudit, setLocalAudit] = useState<AuditEntry[]>([])

  const outcome = state.outcome
  const liveResult = outcome && outcome.kind === "ok" ? outcome.result : null
  const result = liveResult
  const activeAcks = acks
  const activeDetails = details?.values
  const activePatient = patientInfo
  const activeMedsMeta = medicationsMeta

  const alerts = result ? sortAlerts(result.alerts) : []
  const criticals = alerts.filter((a) => a.severity === "critical")
  const warnings = alerts.filter((a) => a.severity === "warning")
  const infos = alerts.filter((a) => a.severity === "info")
  const waiting = criticals.filter((a) => !activeAcks[a.id]).length
  const partial = !!result && result.check_status !== "complete"

  const safetyChecks = useMemo(
    () => deriveSafetyChecks(result, activeDetails, activePatient, allergies?.entries, allergies?.noKnownAllergy),
    [result, activeDetails, activePatient, allergies?.entries, allergies?.noKnownAllergy],
  )
  const passedChecksCount = safetyChecks.filter((c) => c.status === "passed").length

  let chip: { text: string; cls: string } = { text: "Waiting for medicines", cls: "bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1]" }
  if (state.status === "loading") chip = { text: "Checking…", cls: "bg-[#DBEAFE] text-[#1E40AF] border border-[#BFDBFE]" }
  else if (outcome?.kind === "unavailable") chip = { text: "Did not run", cls: "bg-[#FEE2E2] text-[#991B1B] border border-[#FCA5A5]" }
  else if (result) {
    if (criticals.length)
      chip = readOnly
        ? { text: `${criticals.length} critical`, cls: "bg-[#DC2626] text-white" }
        : waiting
          ? { text: `${waiting} critical to acknowledge`, cls: "bg-[#DC2626] text-white" }
          : { text: `${criticals.length} critical, acknowledged`, cls: "bg-[#FEF3C7] text-[#92400E] border border-[#F59E0B]" }
    else if (warnings.length) chip = { text: `${warnings.length} warning${warnings.length > 1 ? "s" : ""}`, cls: "bg-[#D97706] text-white" }
    else if (partial) chip = { text: "Partially checked", cls: "bg-[#FEF3C7] text-[#92400E] border border-[#FDE68A]" }
    else if (alerts.length) chip = { text: `${alerts.length} note${alerts.length > 1 ? "s" : ""}`, cls: "bg-[#2563EB] text-white" }
    else chip = { text: "No alerts", cls: "bg-[#DCFCE7] text-[#166534] border border-[#BBF7D0]" }
  }

  const handleAck = (alert: SmartRxAlert, code: string, text: string) => {
    const now = new Date().toLocaleString()
    setLocalAudit((prev) => [
      { id: `AUD-${Date.now()}`, timestamp: now, actor: doctorId || "Prescriber", action: `Acknowledged: ${alert.title}`, detail: text || code },
      ...prev,
    ])
    onAcknowledge(alert, code, text)
  }

  const handleDecision = (next: DoctorDecisionStatus, text: string) => {
    const now = new Date().toLocaleString()
    setDecision(next)
    setRemarks(text)
    setLocalAudit((prev) => [
      { id: `AUD-${Date.now()}`, timestamp: now, actor: doctorId || "Prescriber", action: `Decision: ${next}`, detail: text || undefined },
      ...prev,
    ])
  }

  const auditEntries = localAudit
  const itemCount = result?.items?.length || 0

  return (
    <section className="rounded-xl border border-[#CBD5E1] bg-white shadow-xs overflow-hidden" aria-label="Medication safety check" data-testid="smartrx-panel">
      <SmartRxHeader
        chip={chip}
        ruleSetVersion={result?.rule_set_version}
        engineVersion={result?.engine_version}
      />

      <div className="space-y-3 p-3">
        {state.status === "idle" && (
          <div className="rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] px-3.5 py-3 text-[12px] text-[#475569]">
            Add medicines to the sheet to automatically check <b>allergies</b>, <b>duplicates</b>, <b>interactions</b>, <b>kidney/liver dosing</b>, and <b>pregnancy safety</b>.
          </div>
        )}

        {outcome?.kind === "unavailable" && (
          <div className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-2.5 text-[12px] text-[#7F1D1D]" role="alert" data-testid="smartrx-unavailable">
            <b>The safety check did not run.</b> {outcome.message} Check allergies, duplicate drugs, interactions, kidney function and doses yourself before sending.
          </div>
        )}

        {error && (
          <div className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-2 text-[12px] text-[#7F1D1D]" role="alert">
            {error}
          </div>
        )}

        {stale && state.status === "ready" && (
          <p className="text-[11.5px] font-medium text-[#92400E]">The prescription changed: updating the check…</p>
        )}

        {/* Section 2: Prescription Safety Overview + Expand/Compact toggle */}
        {result && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B]">
                Safety Overview
              </span>
              <button
                type="button"
                onClick={() => setExpandAll((v) => !v)}
                className="text-[11px] font-semibold text-[#0F766E] hover:underline cursor-pointer"
              >
                {expandAll ? "Compact view" : "Expand all data"}
              </button>
            </div>
            <SafetyOverview
              highRisk={criticals.length}
              warnings={warnings.length}
              informational={infos.length}
              passed={passedChecksCount}
              totalMedicines={itemCount}
            />
          </div>
        )}

        {/* Section 1: Patient Information Summary */}
        {activePatient && (
          <PatientClinicalSummary key={`ps-${expandAll}`} patient={activePatient} defaultOpen={expandAll} />
        )}

        {/* Natural Clinical Assessment & Guidance Narrative */}
        {result && itemCount > 0 && (() => {
          const ctx = (result.context || {}) as Record<string, unknown>
          const historyBits: string[] = []
          if (activePatient?.age !== undefined || activePatient?.sex || details?.age !== undefined || details?.sex) {
            const a = activePatient?.age ?? details?.age
            const sx = activePatient?.sex ?? details?.sex
            historyBits.push(`${a !== undefined ? `${a}y` : ""}${sx ? ` ${sx}` : ""}`.trim())
          }
          const diagText = activePatient?.diagnosis || diagnosis
          if (diagText?.trim()) historyBits.push(`working diagnosis: ${diagText.trim()}`)
          if (allergies?.entries.length) historyBits.push(`allergies: ${allergies.entries.map((e) => e.text).join(", ")}`)
          else if (allergies?.noKnownAllergy) historyBits.push("no known drug allergies")
          if (activeDetails?.pregnant) historyBits.push("pregnant")
          if (activeDetails?.lactating) historyBits.push("breastfeeding")
          if (typeof ctx.egfr === "number") historyBits.push(`eGFR ${ctx.egfr} mL/min/1.73m²`)
          if (activeDetails?.liverDisease && activeDetails.liverDisease !== "none") {
            historyBits.push(LIVER_OPTIONS.find((o) => o.value === activeDetails.liverDisease)?.label || activeDetails.liverDisease)
          }
          if (activeDetails?.raisedLiverEnzymes) historyBits.push("liver enzymes > 3× normal")
          if (typeof ctx.current_medications_considered === "number" && ctx.current_medications_considered > 0) {
            historyBits.push(`${ctx.current_medications_considered} active medication${ctx.current_medications_considered > 1 ? "s" : ""} on record`)
          }

          const okayNames = (result.items || [])
            .filter((it) => it.assessment?.verdict === "recommended" || it.assessment?.verdict === "okay")
            .map((it) => it.input)
          const recNames = (result.items || [])
            .filter((it) => it.assessment?.verdict === "recommended")
            .map((it) => it.input)
          const avoidAlerts = [...criticals, ...warnings]
          const unmappedCount = (result.items || []).filter(
            (it) => it.assessment?.verdict === "not_covered" || it.assessment?.verdict === "unmapped",
          ).length
          const isAllGood = avoidAlerts.length === 0 && okayNames.length > 0 && unmappedCount === 0

          return (
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed space-y-1.5 ${
                criticals.length
                  ? "border-[#FCA5A5] bg-[#FEF2F2]/70"
                  : warnings.length
                    ? "border-[#FDE68A] bg-[#FFFBEB]/70"
                    : isAllGood
                      ? "border-[#BBF7D0] bg-[#F0FDF4]"
                      : "border-[#BFDBFE] bg-[#EFF6FF]/60"
              }`}
              data-testid="smartrx-clinical-narrative"
            >
              <div className="text-[11px] font-bold uppercase tracking-wide text-[#334155]">
                Clinical Assessment &amp; Guidance
              </div>
              {activeDetails?.reportedSymptoms?.trim() && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-[#0369A1]">Patient symptoms:</span>
                  {activeDetails.reportedSymptoms
                    .split(/[,;\n]/)
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .map((sym) => (
                      <span
                        key={sym}
                        className="rounded-full bg-[#FEF3C7] border border-[#FCD34D] px-2.5 py-0.5 text-[11px] font-bold text-[#92400E]"
                      >
                        ● {sym}
                      </span>
                    ))}
                </div>
              )}
              {historyBits.length > 0 && (
                <p className="text-[#334155]">
                  <span className="font-semibold text-[#0F172A]">Patient profile: </span>
                  {historyBits.join(" · ")}.
                </p>
              )}
              {avoidAlerts.length > 0 && (
                <p className="text-[#7F1D1D]">
                  <span className="font-bold">Guidance: </span>
                  Based on this patient&apos;s recorded profile, avoid or adjust{" "}
                  <b>{Array.from(new Set(avoidAlerts.map((a) => a.drug_name).filter(Boolean))).join(", ") || "flagged medicine(s)"}</b>
                  {" — "}
                  {avoidAlerts[0].recommendation || avoidAlerts[0].message}
                </p>
              )}
              {recNames.length > 0 && (
                <p className="text-[#166534]">
                  <span className="font-bold">Recommended by an approved treatment option: </span>
                  <b>{recNames.join(", ")}</b>
                  {diagText?.trim() ? ` for ${diagText.trim()}` : ""}.
                </p>
              )}
              {okayNames.length > recNames.length && (
                <p className="text-[#334155]">
                  <span className="font-bold">No rule flagged: </span>
                  <b>{okayNames.filter((n) => !recNames.includes(n)).join(", ")}</b>. This is not a clearance; no approved treatment option backs it.
                </p>
              )}
              {state.aiReview?.overall_summary && (
                <p className="text-[#1E293B] border-t border-[#E2E8F0]/80 pt-1">
                  <span className="font-semibold text-[#1D4ED8]">Clinical summary: </span>
                  {state.aiReview.overall_summary}
                </p>
              )}
            </div>
          )
        })()}

        {/* Section 5: Clinical Alerts (top-priority visibility) */}
        {result && alerts.length > 0 && (
          <ul className="space-y-2" data-testid="smartrx-alerts">
            {alerts.map((a) => (
              <ClinicalAlertCard
                key={a.id}
                alert={a}
                acks={activeAcks}
                busyId={busyAlertId}
                onAcknowledge={handleAck}
                onRemoveMedicine={onRemoveMedicine}
                readOnly={readOnly}
              />
            ))}
          </ul>
        )}

        {result && alerts.length === 0 && (
          <div className="rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3 py-2 text-[12px] text-[#166534]">
            No alerts from the rules currently in use. This is decision support, not clinical clearance: it only knows the checks it has been given.
          </div>
        )}

        {result && (result.coverage?.drugs_without_rules || []).length > 0 && (
          <div className="rounded-lg border border-[#FCD34D] bg-[#FFFBEB] px-3 py-2 text-[11.5px] text-[#92400E]" data-testid="smartrx-no-rule-banner">
            <b>No safety rule on file for: </b>
            {result.coverage!.drugs_without_rules!.join(", ")}. "No alert" for these means nothing was checked. Verify dose, interactions and kidney / liver / pregnancy status yourself.
          </div>
        )}

        {/* Section 3: Medication-wise Analysis (expandable cards) */}
        {result && (result.items?.length || ((state.aiLoading || state.aiReview?.overall_summary))) && (
          <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 space-y-2" data-testid="smartrx-med-assessments">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] font-bold uppercase tracking-wide text-[#334155]">
                Medication-wise Analysis ({itemCount})
              </span>
              {state.aiLoading && (
                <span className="rounded-full text-[10.5px] font-semibold text-[#1D4ED8] bg-[#DBEAFE] px-2.5 py-0.5">
                  Checking clinical suitability…
                </span>
              )}
            </div>
            <ul className="space-y-1.5">
              {(result.items || []).map((item) => {
                const aiMatch = state.aiReview?.items?.find(
                  (x) =>
                    x.medicine.toLowerCase() === item.input.toLowerCase() ||
                    item.input.toLowerCase().includes(x.medicine.toLowerCase()) ||
                    x.medicine.toLowerCase().includes(item.input.toLowerCase()),
                )
                const meta = activeMedsMeta?.[item.index]
                const itemAlerts = alerts.filter(
                  (a) =>
                    a.drug_name &&
                    (a.drug_name.toLowerCase().includes(item.input.toLowerCase()) ||
                      item.input.toLowerCase().includes(a.drug_name.toLowerCase())),
                )
                return (
                  <MedicationAnalysisCard
                    key={`${item.index}-${item.input}`}
                    item={item}
                    meta={meta}
                    aiMatch={aiMatch}
                    itemAlerts={itemAlerts}
                    diagnosis={activePatient?.diagnosis || diagnosis}
                  />
                )
              })}
            </ul>
          </div>
        )}

        {/* Section 4: 10 Clinical Safety Checks */}
        {safetyChecks.length > 0 && (
          <SafetyCheckList key={`sc-${expandAll}`} checks={safetyChecks} defaultOpen={expandAll} />
        )}

        {/* Optional Allergies (unit-tested) & Patient Details inputs */}
        {allergies && <AllergySection {...allergies} />}
        {details && <DetailsSection {...details} />}

        {/* Section 6: Doctor Decision & Audit History */}
        {result && itemCount > 0 && !readOnly && (
          <DoctorDecisionPanel
            key={`dd-${expandAll}`}
            doctorId={doctorId}
            decision={decision}
            remarks={remarks}
            unacknowledgedCount={waiting}
            onRecordDecision={handleDecision}
            defaultOpen={expandAll}
          />
        )}
        {auditEntries.length > 0 && <AuditHistory entries={auditEntries} />}

        {result && partial && (
          <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[11.5px] text-[#78350F]" data-testid="smartrx-partial">
            <b>Not fully checked:</b> {(result.partial_reasons || []).map(explainPartialReason).join("; ") || "some information was missing"}.
          </div>
        )}

        {result && (result.coverage?.rules_not_evaluated || []).length > 0 && (
          <details className="text-[11.5px] text-[#64748B]">
            <summary className="cursor-pointer font-medium">Checks that could not be applied ({result.coverage!.rules_not_evaluated!.length})</summary>
            <ul className="mt-1 list-disc pl-5 space-y-0.5">
              {result.coverage!.rules_not_evaluated!.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  )
}
