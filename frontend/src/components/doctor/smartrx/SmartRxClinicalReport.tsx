import React, { useEffect, useMemo, useState } from "react"
import type { SmartRxState } from "../../../hooks/useSmartRx"
import { apiFetch } from "../../../lib/api"
import type {
  AllergyEntry,
  AllergySeverity,
  LiverDisease,
  PatientDetails,
  SmartRxAlert,
} from "../../../services/smartrx"

export type ClinicalOutcomeKey =
  | "appropriate"
  | "conditional"
  | "review_alternative"
  | "inappropriate"
  | "insufficient"

export type PlanDecision = "none" | "accept" | "modify" | "reject"

export interface ReportMedicationItem {
  name: string
  strength?: string
  dosage?: string
  frequency?: string
  duration?: string
  route?: string
  instructions?: string
}

export interface ReportLabItem {
  name: string
  category?: string
}

interface SmartRxClinicalReportProps {
  patientId?: string
  encounterId?: string
  diagnosis: string
  advice: string
  patientName: string
  patientAge?: number
  patientSex?: string
  medications: ReportMedicationItem[]
  labTests: ReportLabItem[]
  smartRxState: SmartRxState
  allergies: AllergyEntry[]
  noKnownAllergy: boolean
  details: PatientDetails
  currentMedsRecorded?: string[]
  onAddAllergy: (text: string, severity: AllergySeverity) => void
  onSetNoKnownAllergy: (val: boolean) => void
  onUpdateDetails: (patch: Partial<PatientDetails>) => void
  onAddCurrentMed?: (med: string) => void
  onUpdateMedication?: (index: number, patch: Partial<ReportMedicationItem>) => void
  onBackToSheet: () => void
  onSendPlan: (decision: PlanDecision, justification: string) => void
  sending?: boolean
  alreadySent?: boolean
  /** The AI review, shown inside this report so the engine's findings and the AI's read sit in one place. */
  aiReview?: React.ReactNode
}

const OUTCOME_STYLE: Record<
  ClinicalOutcomeKey,
  { label: string; bg: string; text: string; border: string }
> = {
  appropriate: {
    label: "Appropriate (recommended by approved option)",
    bg: "bg-[#E1F2E6]",
    text: "text-[#17572F]",
    border: "border-[#17572F]/25",
  },
  conditional: {
    label: "Conditionally appropriate",
    bg: "bg-[#FBF0D5]",
    text: "text-[#6E4300]",
    border: "border-[#6E4300]/25",
  },
  review_alternative: {
    label: "Review alternative",
    bg: "bg-[#E4EDFB]",
    text: "text-[#173F82]",
    border: "border-[#173F82]/25",
  },
  inappropriate: {
    label: "Potentially inappropriate",
    bg: "bg-[#FBE7E6]",
    text: "text-[#8C1F1B]",
    border: "border-[#8C1F1B]/25",
  },
  insufficient: {
    label: "Assessment incomplete",
    bg: "bg-[#E8ECF0]",
    text: "text-[#3A4452]",
    border: "border-[#3A4452]/25",
  },
}

const ANTIBIOTIC_KEYWORDS = [
  "azithromycin",
  "amoxicillin",
  "augmentin",
  "clavulanate",
  "cefixime",
  "ceftriaxone",
  "cefuroxime",
  "ciprofloxacin",
  "levofloxacin",
  "doxycycline",
  "metronidazole",
  "clarithromycin",
  "ofloxacin",
]

function isAntibioticName(name: string): boolean {
  const low = name.toLowerCase()
  return ANTIBIOTIC_KEYWORDS.some((kw) => low.includes(kw))
}

export default function SmartRxClinicalReport({
  patientId,
  encounterId,
  diagnosis,
  advice,
  patientAge,
  patientSex,
  medications,
  labTests,
  smartRxState,
  allergies,
  noKnownAllergy,
  details,
  currentMedsRecorded = [],
  onAddAllergy,
  onSetNoKnownAllergy,
  onUpdateDetails,
  onAddCurrentMed,
  onUpdateMedication,
  onBackToSheet,
  onSendPlan,
  sending = false,
  alreadySent = false,
  aiReview,
}: SmartRxClinicalReportProps) {
  const [decision, setDecision] = useState<PlanDecision>("none")
  const [justification, setJustification] = useState("")
  const [activeDrawer, setActiveDrawer] = useState<
    null | "allergy" | "weight" | "creatinine" | "lft" | "meds" | "centor" | "icd10" | "recent_abx" | "cardiac"
  >(null)
  const [icd10Code, setIcd10Code] = useState("")
  const [diagCertainty, setDiagCertainty] = useState<"suspected" | "confirmed">("suspected")
  const [recentAbxStatus, setRecentAbxStatus] = useState<"unknown" | "confirmed_none" | "reported">("unknown")
  const [recentAbxText, setRecentAbxText] = useState("")
  const [cardiacStatus, setCardiacStatus] = useState<"unknown" | "confirmed_none" | "risk_present">("unknown")
  const [qtcMs, setQtcMs] = useState("")
  const [fieldTimestamps, setFieldTimestamps] = useState<Record<string, string>>({})
  const stampField = (label: string) => {
    const nowStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    setFieldTimestamps((prev) => ({ ...prev, [label]: nowStr }))
  }
  const [centorRecorded, setCentorRecorded] = useState(false)
  const [centorCriteria, setCentorCriteria] = useState({
    fever: false,
    exudates: false,
    nodes: false,
    noCough: false,
  })
  const centorScore = centorRecorded
    ? Number(centorCriteria.fever) +
      Number(centorCriteria.exudates) +
      Number(centorCriteria.nodes) +
      Number(centorCriteria.noCough)
    : null
  const [explainedReport, setExplainedReport] = useState<{
    validated?: boolean
    fallback_used?: boolean
    report?: any
  } | null>(null)

  // Drawer local inputs
  const [allergyInput, setAllergyInput] = useState("")
  const [allergySev, setAllergySev] = useState<AllergySeverity>("moderate")
  const [weightInput, setWeightInput] = useState(
    details.weightKg !== undefined ? String(details.weightKg) : "",
  )
  const [creatInput, setCreatInput] = useState(
    details.creatinineMgDl !== undefined ? String(details.creatinineMgDl) : "",
  )
  const [lftInput, setLftInput] = useState<LiverDisease>(details.liverDisease || "none")
  const [currentMedInput, setCurrentMedInput] = useState("")
  const [localCurrentMeds, setLocalCurrentMeds] = useState<string[]>([])
  const effectiveCurrentMeds = useMemo(
    () => Array.from(new Set([...currentMedsRecorded, ...localCurrentMeds])),
    [currentMedsRecorded, localCurrentMeds],
  )

  // Inline Modify medication state
  const [editingMedIdx, setEditingMedIdx] = useState<number | null>(null)
  const [medDraft, setMedDraft] = useState<ReportMedicationItem | null>(null)

  const allergyConfirmed = allergies.length > 0 || noKnownAllergy
  useEffect(() => {
    if (details.weightKg !== undefined) setWeightInput(String(details.weightKg))
  }, [details.weightKg])
  const hasWeight = details.weightKg !== undefined && details.weightKg > 0
  const hasCreatinine = details.creatinineMgDl !== undefined && details.creatinineMgDl > 0
  const hasLft = details.liverDisease !== undefined
  const hasCurrentMeds = effectiveCurrentMeds.length > 0

  const missingItems = useMemo(() => {
    const items: Array<{
      key: "allergy" | "weight" | "creatinine" | "lft" | "meds" | "centor" | "icd10" | "recent_abx" | "cardiac"
      label: string
    }> = []
    if (!allergyConfirmed) items.push({ key: "allergy", label: "Allergy confirmation" })
    if (!hasWeight) items.push({ key: "weight", label: "Weight" })
    if (!hasCreatinine) items.push({ key: "creatinine", label: "Creatinine / Renal function" })
    if (!hasLft) items.push({ key: "lft", label: "Liver function (LFT)" })
    if (!hasCurrentMeds) items.push({ key: "meds", label: "Current medications" })
    if (!icd10Code.trim()) items.push({ key: "icd10", label: "Coded ICD-10 diagnosis" })
    if (medications.some((m) => m.name.trim() && isAntibioticName(m.name))) {
      if (centorScore === null) items.push({ key: "centor", label: "Centor clinical score (ICMR J02)" })
      if (recentAbxStatus === "unknown") items.push({ key: "recent_abx", label: "Antibiotic use (last 3 months)" })
      if (
        medications.some((m) => m.name.toLowerCase().includes("azithromycin") || m.name.toLowerCase().includes("clarithromycin")) &&
        cardiacStatus === "unknown"
      ) {
        items.push({ key: "cardiac", label: "Cardiac / QTc history" })
      }
    }
    return items
  }, [allergyConfirmed, hasWeight, hasCreatinine, hasLft, hasCurrentMeds, icd10Code, medications, centorScore, recentAbxStatus, cardiacStatus])

  useEffect(() => {
    const rxItems = medications
      .filter((m) => m.name.trim())
      .map((m, idx) => ({
        item_id: `rx${idx + 1}`,
        name: m.name,
        strength: m.strength,
        frequency: m.frequency,
        duration: m.duration,
        indication: diagnosis || undefined,
      }))
    if (rxItems.length === 0) {
      setExplainedReport(null)
      return
    }
    let cancelled = false
    apiFetch<any>("/api/smartrx/explain", {
      method: "POST",
      body: JSON.stringify({
        patient_context: {
          age: patientAge ?? null,
          sex: patientSex ?? null,
          weight_kg: hasWeight ? details.weightKg : null,
          creatinine_mg_dl: hasCreatinine ? details.creatinineMgDl : null,
          allergy_status: allergyConfirmed ? "confirmed" : "unconfirmed",
          egfr: { value: null, date: null },
          lft: { value: hasLft ? details.liverDisease : null, date: null },
          current_medications: {
            status: hasCurrentMeds ? "confirmed" : "not_recorded",
            items: currentMedsRecorded,
          },
          diagnosis: {
            text: diagnosis || "Consultation",
            coded: icd10Code.trim() || null,
            certainty: diagCertainty,
            mapping_confirmed: Boolean(diagnosis.trim() && icd10Code.trim()),
          },
          clinical_score: centorScore,
          recent_antibiotics_3m: {
            status: recentAbxStatus,
            agents: recentAbxText.trim() ? [recentAbxText.trim()] : [],
          },
          cardiac_qtc: {
            status: cardiacStatus,
            qtc_ms: qtcMs ? Number(qtcMs) : null,
          },
          rapid_test: null,
        },
        prescription: rxItems,
      }),
    })
      .then((res) => {
        if (!cancelled) setExplainedReport(res)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [
    medications,
    diagnosis,
    patientAge,
    patientSex,
    hasWeight,
    hasCreatinine,
    hasLft,
    hasCurrentMeds,
    allergyConfirmed,
    centorScore,
    icd10Code,
    diagCertainty,
    recentAbxStatus,
    recentAbxText,
    cardiacStatus,
    qtcMs,
    details.weightKg,
    details.creatinineMgDl,
    details.liverDisease,
  ])

  // Engine verdicts per entered medicine; "recommended" is the only verdict backed by an approved treatment option.
  const liveItems = useMemo(() => {
    if (smartRxState.outcome?.kind === "ok") {
      return smartRxState.outcome.result.items || []
    }
    return []
  }, [smartRxState])

  const liveAlerts: SmartRxAlert[] = useMemo(() => {
    if (smartRxState.outcome?.kind === "ok") {
      return smartRxState.outcome.result.alerts || []
    }
    return []
  }, [smartRxState])

  const isLoading = smartRxState.status === "loading"
  const engineUnavailable =
    smartRxState.outcome?.kind === "unavailable" || (smartRxState.outcome as { kind?: string } | undefined)?.kind === "error"

  const validMeds = medications.filter((m) => m.name.trim())
  const hasAntibiotic = validMeds.some((m) => isAntibioticName(m.name))

  const medicineCards = useMemo(() => {
    return validMeds.map((med, idx) => {
      const medLow = med.name.toLowerCase()
      const medAlerts = liveAlerts.filter((a) => {
        const alertDrug = (a.drug_name || (a as any).medicine || "").trim().toLowerCase()
        const alertTitle = (a.title || "").trim().toLowerCase()
        return (
          (Boolean(alertDrug) && (alertDrug.includes(medLow) || medLow.includes(alertDrug))) ||
          (Boolean(medLow) && alertTitle.includes(medLow))
        )
      })

      const hasCritical = medAlerts.some((a) => a.severity === "critical")
      const hasHighOrWarning = medAlerts.some(
        (a) => (a.severity as string) === "high" || a.severity === "warning",
      )
      const isAbx = isAntibioticName(med.name)
      const isParacetamol = medLow.includes("paracetamol") || medLow.includes("acetaminophen")

      const liveItem = liveItems.find(
        (it) => (it.input || "").trim().toLowerCase() === medLow,
      )
      const medVerdict = liveItem?.assessment?.verdict
      // Nothing backs a positive verdict unless an approved treatment option recommends it.
      // "No alert fired" is not the same as "appropriate".
      let outcome: ClinicalOutcomeKey = "insufficient"
      if (medVerdict === "recommended" && medAlerts.length === 0 && missingItems.length === 0) {
        outcome = "appropriate"
      } else if (medVerdict === "okay" && medAlerts.length === 0 && liveItem?.statuses?.clinical_assessment_status === "CONDITIONALLY_SUPPORTED") {
        outcome = "conditional"
      }
      if (hasCritical) {
        outcome = "inappropriate"
      } else if (hasHighOrWarning || (isAbx && !allergyConfirmed)) {
        outcome = "review_alternative"
      } else if (missingItems.length > 0 || isParacetamol) {
        outcome = "conditional"
      }

      const topAlert = medAlerts[0]
      const safetyAlertTag = topAlert
        ? `${topAlert.severity.charAt(0).toUpperCase() + topAlert.severity.slice(1)}: ${topAlert.title}`
        : isAbx && !allergyConfirmed
          ? "Medium, allergy not confirmed"
          : "none active"

      const doseSummary = [med.strength, med.dosage, med.frequency, med.duration, med.instructions]
        .filter(Boolean)
        .join(" · ")

      return {
        idx,
        med,
        liveItem,
        outcome,
        safetyAlertTag,
        doseSummary: doseSummary || "Dose not entered",
        isAbx,
        isParacetamol,
        medAlerts,
      }
    })
  }, [validMeds, liveAlerts, liveItems, allergyConfirmed, missingItems.length])

  const overallNeedsReview =
    medicineCards.some((c) => c.outcome === "inappropriate" || c.outcome === "review_alternative") ||
    missingItems.length > 0 ||
    engineUnavailable

  const justificationRequired = decision === "modify" || decision === "reject"
  const canSend =
    !alreadySent &&
    !sending &&
    decision !== "none" &&
    (!justificationRequired || justification.trim().length >= 3)

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
      {/* Main Column */}
      <div className="xl:col-span-8 space-y-4">
        {/* Header Card */}
        <section className="bg-white border border-[#E2E6ED] rounded-2xl p-5 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11.5px] font-bold tracking-wider uppercase text-[#475569]">
              SmartRx · Clinical Reasoning &amp; Treatment Recommendation
            </div>
            {isLoading && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                <span className="w-2 h-2 rounded-full bg-blue-600 animate-pulse" />
                Evaluating rules…
              </span>
            )}
            {engineUnavailable && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 border border-amber-300 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                Rule engine offline — manual review
              </span>
            )}
          </div>

          <h2 className="text-[21px] font-bold text-[#0F172A] mt-1.5">
            {overallNeedsReview ? "Review needed before this plan is sent" : "Plan ready to send"}
          </h2>
          <p className="text-[13.5px] text-[#475569] mt-1">
            {diagnosis || "Consultation"} · {patientAge ?? "—"} y {patientSex || "Patient"} ·{" "}
            {validMeds.length} medicine{validMeds.length === 1 ? "" : "s"} · {labTests.length}{" "}
            investigation{labTests.length === 1 ? "" : "s"}. Rules and guidelines decide; the AI
            only words their findings.
          </p>

          <p className="text-[14px] leading-relaxed text-[#0F172A] mt-3 max-w-3xl">
            <strong className="font-bold">Clinical assessment.</strong>{" "}
            {validMeds.length === 0
              ? "No medicines are on the sheet yet."
              : `The patient has been prescribed ${validMeds.length} medicine${validMeds.length === 1 ? "" : "s"} for ${diagnosis || "the current complaint"}. `}
            {hasAntibiotic &&
              "Antibiotics are normally reserved for a likely bacterial cause; confirm clinical or lab justification. "}
            {missingItems.length > 0 &&
              `${missingItems.map((m) => m.label).join(", ")} ${missingItems.length === 1 ? "is" : "are"} missing, so parts of the review cannot be completed.`}
          </p>

          {/* 5-Outcome Legend */}
          <div className="flex flex-wrap gap-1.5 mt-3">
            {(Object.keys(OUTCOME_STYLE) as ClinicalOutcomeKey[]).map((key) => {
              const s = OUTCOME_STYLE[key]
              return (
                <span
                  key={key}
                  className={`rounded-full px-2.5 py-1 text-[11.5px] font-semibold border ${s.bg} ${s.text} ${s.border}`}
                >
                  {s.label}
                </span>
              )
            })}
          </div>
        </section>

        {/* The AI review leads: one summary of this prescription, then a short card per medicine. */}
        {aiReview}

        {/* Per-Medicine cards: the headline first, every check folded underneath */}
        {medicineCards.map(({ idx, med, liveItem, outcome, safetyAlertTag, doseSummary, isAbx, isParacetamol, medAlerts }) => {
          const pill = OUTCOME_STYLE[outcome]
          const isEditing = editingMedIdx === idx && medDraft
          const genericLabel = liveItem?.generic || (liveItem?.ingredients?.length ? liveItem.ingredients.join(" + ") : null)
          const guidelineRole = liveItem?.guideline_role
          const statuses = liveItem?.statuses
          const doseChecked = Boolean(liveItem?.rule_coverage?.checked?.includes("dose_limit"))
          return (
            <article
              key={`${med.name}-${idx}`}
              className="bg-white border border-[#E2E6ED] rounded-2xl overflow-hidden shadow-2xs"
            >
              <div className="bg-[#F6F8FB] px-5 py-3.5 border-b border-[#E2E6ED] flex flex-wrap items-center justify-between gap-2.5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-[17px] font-bold text-[#0F172A]">{med.name}</strong>
                    {genericLabel && genericLabel.toLowerCase() !== med.name.toLowerCase() && (
                      <span className="text-[13px] font-medium text-[#475569]">({genericLabel})</span>
                    )}
                    {statuses?.medicine_identity_status && (
                      <span className="rounded bg-white border border-[#CBD5E1] px-2 py-0.5 text-[10.5px] font-semibold text-[#334155]">
                        {statuses.medicine_identity_status === "IDENTIFIED"
                          ? "Identity verified"
                          : statuses.medicine_identity_status === "AMBIGUOUS"
                            ? "Ambiguous identity"
                            : "Identity unmapped"}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[12.5px] text-[#475569] mt-0.5">
                    {doseSummary}
                    {med.route || liveItem?.route_hint ? ` · ${med.route || liveItem?.route_hint}` : ""}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-3 py-1 text-[12px] font-bold border ${pill.bg} ${pill.text} ${pill.border}`}
                  >
                    Outcome: {pill.label}
                  </span>
                  <span className="rounded-full bg-white border border-[#AEB7C2] px-3 py-1 text-[12px] font-semibold text-[#334155]">
                    Safety alert: {safetyAlertTag}
                  </span>
                  {onUpdateMedication && !alreadySent && (
                    <button
                      type="button"
                      onClick={() => {
                        if (isEditing) {
                          setEditingMedIdx(null)
                          setMedDraft(null)
                        } else {
                          setEditingMedIdx(idx)
                          setMedDraft({ ...med })
                        }
                      }}
                      className="rounded-full border border-[#CBD5E1] bg-white px-3 py-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      {isEditing ? "Cancel Edit" : "Edit Dose"}
                    </button>
                  )}
                </div>
              </div>

              {isEditing && medDraft && (
                <div className="bg-blue-50/60 border-b border-blue-200 px-5 py-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <input
                    value={medDraft.strength || ""}
                    onChange={(e) => setMedDraft({ ...medDraft, strength: e.target.value })}
                    placeholder="Strength (e.g. 500mg)"
                    className="h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <input
                    value={medDraft.frequency || ""}
                    onChange={(e) => setMedDraft({ ...medDraft, frequency: e.target.value })}
                    placeholder="Frequency (e.g. OD)"
                    className="h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <input
                    value={medDraft.duration || ""}
                    onChange={(e) => setMedDraft({ ...medDraft, duration: e.target.value })}
                    placeholder="Duration (e.g. 3 days)"
                    className="h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateMedication?.(idx, medDraft)
                      setEditingMedIdx(null)
                      setMedDraft(null)
                    }}
                    className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white hover:bg-[#1740B4] cursor-pointer"
                  >
                    Save Dose
                  </button>
                </div>
              )}

              <div className="px-5 py-3 text-[13px] text-[#0F172A] space-y-1">
                <p>
                  <b>Finding:</b>{" "}
                  {medAlerts[0]
                    ? (medAlerts[0].title || medAlerts[0].message)
                    : statuses?.status_explanation ||
                      liveItem?.assessment?.message ||
                      "Evaluation complete; see per-domain details below."}
                </p>
                <p>
                  <b>Action:</b>{" "}
                  {medAlerts[0]?.recommendation ||
                    liveItem?.assessment?.suggestion ||
                    (isParacetamol && !hasWeight
                      ? "Record weight and liver function so the daily dose can be checked."
                      : !allergyConfirmed
                        ? "Confirm the allergy status."
                        : "None needed from SmartRx.")}
                </p>
              </div>
              <details className="border-t border-[#E2E6ED]">
              <summary className="px-5 py-2 text-[12px] font-semibold text-[#475569] cursor-pointer">All checks for this medicine</summary>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-3.5 px-5 py-4">
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Clinical indication
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {diagnosis ? `Entered for ${diagnosis}.` : "No primary diagnosis recorded."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Diagnosis match
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {guidelineRole && guidelineRole !== "no_guideline"
                      ? `Guideline position: ${guidelineRole.replace(/_/g, " ")} for ${diagnosis || "this diagnosis"}.`
                      : isAbx
                        ? "Antibiotics are normally reserved for a likely bacterial cause; verify clinical justification."
                        : liveItem?.matched
                          ? `Medicine identity verified (${genericLabel || med.name}); no diagnosis-specific approved treatment rule matched.`
                          : "Medicine identity not mapped; diagnosis match requires manual verification."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Patient suitability
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    Age {patientAge ?? "—"}.{" "}
                    {allergyConfirmed
                      ? noKnownAllergy
                        ? "No known drug allergies confirmed."
                        : `Allergies: ${allergies.map((a) => a.text).join(", ")}.`
                      : 'Allergy status is "None recorded", not confirmed.'}{" "}
                    {!hasLft && "Liver function is not documented."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Treatment position
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {medAlerts[0]?.message ||
                      (guidelineRole && guidelineRole !== "no_guideline"
                        ? `Listed as ${guidelineRole.replace(/_/g, " ")} in approved national guidelines.`
                        : isAbx
                          ? "Review first-line vs. alternative pathway position in clinical guidelines."
                          : "No approved national guideline treatment option on file for this medicine-diagnosis pair.")}
                  </p>
                </div>

                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                      Dose assessment
                    </span>
                    {(!hasWeight || !hasLft || (isParacetamol && !hasCurrentMeds)) && (
                      <span className="rounded bg-[#E8ECF0] px-2 py-0.5 text-[10.5px] font-bold text-[#3A4452]">
                        Patient data required
                      </span>
                    )}
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    Entered: {doseSummary || "Not specified"}.{" "}
                    {isParacetamol && !hasWeight
                      ? "Total daily dose check needs weight, liver function, and any other paracetamol-containing medicines."
                      : medAlerts.some((a) => a.check === "dose" || a.check === "dose_limit")
                        ? "See the alert above for the dose rule that fired."
                        : doseChecked
                          ? "Checked against approved dose-limit rules; within maximum daily/single dose limits."
                          : "No approved executable dose-limit rule on file for this formulation; verify dose manually."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Benefit assessment
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {guidelineRole && guidelineRole !== "no_guideline" && guidelineRole !== "avoid"
                      ? `Supported by approved guideline option (${guidelineRole.replace(/_/g, " ")}) for ${diagnosis || "recorded diagnosis"}.`
                      : isAbx
                        ? "Antibiotic: treats bacterial infection only; indication is the doctor's to confirm."
                        : "Benefit depends on clinical indication; no approved treatment-option rule scored this pair."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Risk assessment
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {medAlerts[0]?.recommendation ||
                      medAlerts[0]?.message ||
                      (!hasLft || !hasCreatinine
                        ? "Renal and liver risk cannot be fully assessed until creatinine/LFT are documented."
                        : "No organ-function rule fired with the values entered. This is not a clearance.")}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Alternatives
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {allergyConfirmed
                      ? "Alternative options can be compared directly against confirmed allergy profile."
                      : "Narrower first-line or allergy-safe alternatives are compared once allergy status is confirmed."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Monitoring
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {advice ? `Follow-up per sheet advice (${advice}).` : "Review clinical response and adverse effects at follow-up."}
                  </p>
                </div>

                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569]">
                    Evidence &amp; Rule Coverage
                  </div>
                  <p className="text-[13.5px] text-[#0F172A] mt-0.5">
                    {medAlerts[0]?.source ||
                      (liveItem?.rule_coverage?.checked?.length
                        ? `SmartRx approved rules checked: ${liveItem.rule_coverage.checked.join(", ")}.`
                        : "No approved executable safety rule matched this medicine; see AI review & guideline passages.")}
                  </p>
                </div>
              </div>

              {(() => {
                const backendMed = explainedReport?.report?.medicines?.[idx]
                const changes = backendMed?.what_would_change_this || []
                const questions = backendMed?.questions_for_prescriber || []
                if (changes.length === 0 && questions.length === 0) return null
                return (
                  <div className="border-t border-[#E2E6ED] bg-[#FAFBFC] px-5 py-3 grid grid-cols-1 md:grid-cols-2 gap-4 text-[12.5px]">
                    {changes.length > 0 && (
                      <div>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] mb-1">
                          What would change this
                        </div>
                        <ul className="space-y-1 text-[#334155]">
                          {changes.map((c: any, ci: number) => (
                            <li key={ci}>
                              • If <strong>{c.if}</strong>: {c.then}{" "}
                              <span className="font-mono text-[10.5px] text-[#64748B]">
                                [{(c.evidence_ids || []).join(", ")}]
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {questions.length > 0 && (
                      <div>
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] mb-1">
                          Questions for prescriber
                        </div>
                        <ul className="space-y-1 text-[#334155]">
                          {questions.map((q: string, qi: number) => (
                            <li key={qi}>• {q}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )
              })()}
              </details>
            </article>
          )
        })}

        {/* Whole-Plan Review (4 checks) */}
        <section className="bg-white border border-[#E2E6ED] rounded-2xl p-5 shadow-2xs">
          <h3 className="text-[16px] font-bold text-[#0F172A]">Whole-plan review</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mt-3">
            <div className="rounded-xl border border-[#E2E6ED] px-4 py-3">
              <strong className="text-[13.5px] font-bold text-[#0F172A]">Diagnosis mapping</strong>
              <p className="text-[13px] text-[#334155] mt-1">
                {diagnosis
                  ? `Diagnosis "${diagnosis}" is recorded on the sheet. Confirm it before sending.`
                  : "No diagnosis entered yet — add a clinical diagnosis above."}
              </p>
            </div>
            <div className="rounded-xl border border-[#E2E6ED] px-4 py-3">
              <strong className="text-[13.5px] font-bold text-[#0F172A]">Antibiotic justification</strong>
              <p className="text-[13px] text-[#334155] mt-1">
                {hasAntibiotic
                  ? "Antibiotic included — ensure bacterial cause, test, or severity is documented."
                  : "No systemic antibiotic on this prescription sheet."}
              </p>
            </div>
            <div className="rounded-xl border border-[#E2E6ED] px-4 py-3">
              <strong className="text-[13.5px] font-bold text-[#0F172A]">Allergy status</strong>
              <p className="text-[13px] text-[#334155] mt-1">
                {allergyConfirmed
                  ? noKnownAllergy
                    ? "Confirmed: No known drug allergies."
                    : `Confirmed allergies: ${allergies.map((a) => a.text).join(", ")}.`
                  : "Allergy status is unconfirmed — confirm below before sending."}
              </p>
            </div>
            <div className="rounded-xl border border-[#E2E6ED] px-4 py-3">
              <strong className="text-[13.5px] font-bold text-[#0F172A]">Investigations</strong>
              <p className="text-[13px] text-[#334155] mt-1">
                {labTests.length > 0
                  ? `${labTests.map((t) => t.name).join(", ")} ordered (results pending).`
                  : "No investigations ordered on this sheet."}
              </p>
            </div>
          </div>
        </section>

        {/* Treatment Alternatives & Missing Information with Add Drawers */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <section className="bg-white border border-[#E2E6ED] rounded-2xl p-5 shadow-2xs">
            <h3 className="text-[15.5px] font-bold text-[#0F172A]">Treatment alternatives</h3>
            {allergyConfirmed ? (
              <p className="text-[13px] text-[#334155] mt-2">
                Allergy status is confirmed. Review any flagged medicine card above or click{" "}
                <strong>Edit Dose</strong> to adjust regimen before sending.
              </p>
            ) : (
              <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-[12.5px] text-amber-900">
                <strong>Locked:</strong> Confirm patient allergy status to unlock alternative comparison.
              </div>
            )}
          </section>

          <section className="bg-white border border-[#E2E6ED] rounded-2xl p-5 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[15.5px] font-bold text-[#0F172A]">Missing information</h3>
              <span className="text-[11.5px] font-semibold text-[#64748B]">
                {missingItems.length === 0 ? "Profile complete" : `${missingItems.length} needed`}
              </span>
            </div>

            {missingItems.length === 0 ? (
              <p className="text-[13px] text-emerald-700 font-medium mt-2">
                All key clinical safety inputs (allergy, weight, creatinine, LFT, medications) are recorded.
              </p>
            ) : (
              <div className="mt-2.5 space-y-2">
                {missingItems.map((item) => (
                  <div
                    key={item.key}
                    className="flex items-center justify-between rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[12.5px]"
                  >
                    <span className="font-medium text-[#334155]">{item.label}</span>
                    <button
                      type="button"
                      onClick={() => setActiveDrawer(activeDrawer === item.key ? null : item.key)}
                      className="rounded border border-blue-300 bg-white px-2.5 py-0.5 text-[11.5px] font-bold text-[#1D4ED8] hover:bg-blue-50 cursor-pointer"
                    >
                      {activeDrawer === item.key ? "Close" : "+ Add"}
                    </button>
                  </div>
                ))}
              </div>
            )}

            {Object.keys(fieldTimestamps).length > 0 && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-[#475569]">
                <span className="font-bold text-[#0F172A]">Recorded timestamps: </span>
                {Object.entries(fieldTimestamps)
                  .map(([k, t]) => `${k} (${t})`)
                  .join(" · ")}
              </div>
            )}

            {/* Inline Add Data Drawers */}
            {activeDrawer === "allergy" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                <div className="text-[12px] font-bold text-[#0F172A]">Confirm Allergy Status</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={allergyInput}
                    onChange={(e) => setAllergyInput(e.target.value)}
                    placeholder="Allergen (e.g. Penicillin)"
                    className="flex-1 min-w-[140px] h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <select
                    value={allergySev}
                    onChange={(e) => setAllergySev(e.target.value as AllergySeverity)}
                    className="h-8 rounded border border-slate-300 bg-white px-2 text-[12px]"
                  >
                    <option value="mild">Mild</option>
                    <option value="moderate">Moderate</option>
                    <option value="severe">Severe</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (allergyInput.trim().length < 2) return
                      onAddAllergy(allergyInput.trim(), allergySev)
                      stampField("Allergy")
                      setAllergyInput("")
                      setActiveDrawer(null)
                    }}
                    className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                  >
                    Save
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onSetNoKnownAllergy(true)
                    stampField("Allergy (NKDA)")
                    setActiveDrawer(null)
                  }}
                  className="text-[11.5px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                >
                  ✓ Confirm No Known Drug Allergies (NKDA)
                </button>
              </div>
            )}

            {activeDrawer === "weight" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 flex items-center gap-2">
                <input
                  type="number"
                  step="0.1"
                  value={weightInput}
                  onChange={(e) => setWeightInput(e.target.value)}
                  placeholder="Weight in kg (e.g. 68)"
                  className="flex-1 h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const num = Number(weightInput)
                    if (num > 0) {
                      onUpdateDetails({ weightKg: num })
                      stampField("Weight")
                      setActiveDrawer(null)
                    }
                  }}
                  className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                >
                  Save Weight
                </button>
              </div>
            )}

            {activeDrawer === "creatinine" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 flex items-center gap-2">
                <input
                  type="number"
                  step="0.01"
                  value={creatInput}
                  onChange={(e) => setCreatInput(e.target.value)}
                  placeholder="Serum Creatinine mg/dL (e.g. 1.0)"
                  className="flex-1 h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    const num = Number(creatInput)
                    if (num > 0) {
                      onUpdateDetails({ creatinineMgDl: num })
                      stampField("Creatinine")
                      setActiveDrawer(null)
                    }
                  }}
                  className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                >
                  Save Creatinine
                </button>
              </div>
            )}

            {activeDrawer === "lft" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 flex items-center gap-2">
                <select
                  value={lftInput}
                  onChange={(e) => setLftInput(e.target.value as LiverDisease)}
                  className="flex-1 h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                >
                  <option value="none">Normal / No hepatic impairment</option>
                  <option value="child_pugh_a">Child-Pugh A (Mild)</option>
                  <option value="child_pugh_b">Child-Pugh B (Moderate)</option>
                  <option value="child_pugh_c">Child-Pugh C (Severe)</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateDetails({ liverDisease: lftInput })
                    stampField("LFT")
                    setActiveDrawer(null)
                  }}
                  className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                >
                  Save LFT
                </button>
              </div>
            )}

            {activeDrawer === "meds" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 flex items-center gap-2">
                <input
                  value={currentMedInput}
                  onChange={(e) => setCurrentMedInput(e.target.value)}
                  placeholder="Existing medication or 'None'"
                  className="flex-1 h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (currentMedInput.trim()) {
                      const val = currentMedInput.trim()
                      setLocalCurrentMeds((prev) => (prev.includes(val) ? prev : [...prev, val]))
                      onAddCurrentMed?.(val)
                      stampField("Current Meds")
                      setCurrentMedInput("")
                      setActiveDrawer(null)
                    }
                  }}
                  className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                >
                  Save
                </button>
              </div>
            )}

            {activeDrawer === "centor" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                <div className="text-[12px] font-bold text-[#0F172A]">
                  Modified Centor Score (ICMR STW Pharyngitis J02)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[12px] text-[#334155]">
                  {[
                    { key: "fever", label: "Fever > 38°C (+1)" },
                    { key: "exudates", label: "Tonsillar exudates / swelling (+1)" },
                    { key: "nodes", label: "Tender anterior cervical nodes (+1)" },
                    { key: "noCough", label: "Absence of cough (+1)" },
                  ].map((c) => (
                    <label key={c.key} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={centorCriteria[c.key as keyof typeof centorCriteria]}
                        onChange={(e) =>
                          setCentorCriteria((prev) => ({
                            ...prev,
                            [c.key]: e.target.checked,
                          }))
                        }
                        className="h-3.5 w-3.5 accent-[#1D4ED8]"
                      />
                      <span>{c.label}</span>
                    </label>
                  ))}
                </div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11.5px] font-semibold text-[#475569]">
                    Score:{" "}
                    {Number(centorCriteria.fever) +
                      Number(centorCriteria.exudates) +
                      Number(centorCriteria.nodes) +
                      Number(centorCriteria.noCough)}{" "}
                    / 4
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setCentorRecorded(true)
                      stampField("Centor Score")
                      setActiveDrawer(null)
                    }}
                    className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                  >
                    Save Centor Score
                  </button>
                </div>
              </div>
            )}

            {activeDrawer === "icd10" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                <div className="text-[12px] font-bold text-[#0F172A]">Coded Diagnosis (ICD-10)</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={icd10Code}
                    onChange={(e) => setIcd10Code(e.target.value)}
                    placeholder="e.g. J02.9"
                    className="w-28 h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px] font-mono"
                  />
                  <select
                    value={diagCertainty}
                    onChange={(e) => setDiagCertainty(e.target.value as "suspected" | "confirmed")}
                    className="h-8 rounded border border-slate-300 bg-white px-2 text-[12px]"
                  >
                    <option value="suspected">Suspected</option>
                    <option value="confirmed">Confirmed</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => setActiveDrawer(null)}
                    className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                  >
                    Save ICD-10
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { code: "J02.9", label: "J02.9 Pharyngitis" },
                    { code: "J06.9", label: "J06.9 Acute URI" },
                    { code: "E11.9", label: "E11.9 T2 Diabetes" },
                    { code: "I10", label: "I10 Hypertension" },
                  ].map((p) => (
                    <button
                      key={p.code}
                      type="button"
                      onClick={() => setIcd10Code(p.code)}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {activeDrawer === "recent_abx" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                <div className="text-[12px] font-bold text-[#0F172A]">Antibiotic Use in Last 3 Months</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={recentAbxText}
                    onChange={(e) => setRecentAbxText(e.target.value)}
                    placeholder="Prior antibiotic name (if any)"
                    className="flex-1 min-w-[140px] h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (recentAbxText.trim()) {
                        setRecentAbxStatus("reported")
                        setActiveDrawer(null)
                      }
                    }}
                    className="h-8 rounded bg-[#1D4ED8] px-3 text-[12px] font-bold text-white cursor-pointer"
                  >
                    Save
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setRecentAbxStatus("confirmed_none")
                    setRecentAbxText("")
                    setActiveDrawer(null)
                  }}
                  className="text-[11.5px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                >
                  ✓ Confirm No Antibiotics in Last 3 Months
                </button>
              </div>
            )}

            {activeDrawer === "cardiac" && (
              <div className="mt-3 rounded-xl border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                <div className="text-[12px] font-bold text-[#0F172A]">Cardiac / QTc Rhythm History</div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="number"
                    value={qtcMs}
                    onChange={(e) => setQtcMs(e.target.value)}
                    placeholder="QTc (ms) if ECG done"
                    className="flex-1 min-w-[140px] h-8 rounded border border-slate-300 bg-white px-2.5 text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setCardiacStatus("risk_present")
                      setActiveDrawer(null)
                    }}
                    className="h-8 rounded bg-amber-600 px-3 text-[12px] font-bold text-white cursor-pointer"
                  >
                    Flag Risk / QTc
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCardiacStatus("confirmed_none")
                    setActiveDrawer(null)
                  }}
                  className="text-[11.5px] font-semibold text-emerald-700 hover:underline cursor-pointer"
                >
                  ✓ Confirm No Cardiac / Arrhythmia History
                </button>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Side Column: Decision Panel & Send */}
      <aside className="xl:col-span-4 space-y-4">
        <section className="bg-white border border-[#E2E6ED] rounded-2xl p-5 shadow-2xs space-y-3.5">
          <h3 className="text-[16px] font-bold text-[#0F172A]">Doctor decision</h3>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { key: "accept", label: "Accept", activeCls: "border-emerald-600 bg-emerald-50 text-emerald-800" },
                { key: "modify", label: "Modify", activeCls: "border-amber-600 bg-amber-50 text-amber-900" },
                { key: "reject", label: "Reject", activeCls: "border-rose-600 bg-rose-50 text-rose-800" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                disabled={alreadySent}
                onClick={() => setDecision(opt.key)}
                className={`rounded-xl border px-3 py-2 text-[12.5px] font-bold transition-colors cursor-pointer ${
                  decision === opt.key
                    ? opt.activeCls
                    : "border-[#CBD5E1] bg-white text-[#334155] hover:bg-slate-50"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div>
            <label className="block text-[11.5px] font-bold text-[#475569] mb-1">
              Clinical Justification {justificationRequired ? "(Required for Modify / Reject)" : "(Optional)"}
            </label>
            <textarea
              rows={2}
              disabled={alreadySent}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              placeholder="Document clinical rationale or override justification..."
              className="w-full rounded-xl border border-[#DDE2EC] px-3 py-2 text-[12.5px] focus:border-[#1D4ED8] focus:outline-none"
            />
          </div>

          {decision !== "none" && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-[12px] font-medium text-blue-900">
              Decision recorded: <strong>{decision.toUpperCase()}</strong>
              {justificationRequired && justification.trim().length < 3
                ? " — enter justification above to enable Send."
                : "."}
            </div>
          )}

          <p className="text-[11px] text-[#64748B] leading-snug">
            Clinical decision-support only. The attending physician retains final prescribing authority; all decisions are saved to the audit trail.
          </p>

          <div className="rounded-xl border border-[#E2E6ED] bg-[#F8FAFC] p-3 text-[12px] text-[#334155] space-y-1">
            <div className="font-bold text-[#0F172A]">When you send this:</div>
            <div>• Medicines → Pharmacy dispensing queue</div>
            <div>• Investigations → Reception billing → Laboratory / Radiology</div>
            <div>• Visit marked Consultation Completed &amp; logged to audit trail</div>
          </div>

          <button
            type="button"
            disabled={!canSend}
            onClick={() => {
              void apiFetch("/api/smartrx/decisions", {
                method: "POST",
                body: JSON.stringify({
                  review_id: explainedReport?.report?.review_id || (explainedReport as { review_id?: string } | null)?.review_id,
                  patient_id: patientId || "unknown",
                  encounter_id: encounterId || null,
                  decision,
                  justification: justification.trim() || null,
                  missing_data: missingItems.map((m) => m.key),
                  diagnosis: diagnosis || null,
                  icd10_code: icd10Code.trim() || null,
                }),
              }).catch(() => {})
              onSendPlan(decision, justification)
            }}
            className={`w-full rounded-xl px-4 py-2.5 text-[13px] font-bold transition-colors ${
              alreadySent
                ? "bg-emerald-600 text-white cursor-default"
                : canSend
                  ? "bg-[#1D4ED8] hover:bg-[#1740B4] text-white cursor-pointer shadow-xs"
                  : "bg-slate-200 text-slate-500 cursor-not-allowed"
            }`}
          >
            {alreadySent
              ? "Sent to Pharmacy & Lab"
              : sending
                ? "Sending..."
                : decision === "none"
                  ? "Record your SmartRx decision to send"
                  : justificationRequired && justification.trim().length < 3
                    ? "Enter justification to send"
                    : "Send to pharmacy and lab"}
          </button>

          <button
            type="button"
            onClick={onBackToSheet}
            className="w-full rounded-xl border border-[#CBD5E1] bg-white px-4 py-2 text-[12.5px] font-semibold text-[#334155] hover:bg-slate-50 cursor-pointer"
          >
            ← Back to Prescription Sheet
          </button>
        </section>
      </aside>
    </div>
  )
}
