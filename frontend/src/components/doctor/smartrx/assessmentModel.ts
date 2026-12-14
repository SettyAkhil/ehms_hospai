import type {
  Acknowledgements,
  AllergyEntry,
  PatientDetails,
  SmartRxAlert,
  SmartRxResult,
} from "../../../services/smartrx"

export type CheckStatus = "passed" | "warning" | "high_risk" | "insufficient_data" | "not_applicable"

export interface SafetyCheckItem {
  id:
    | "drug_interaction"
    | "allergy_screening"
    | "duplicate_medication"
    | "dosage_validation"
    | "age_based_safety"
    | "renal_safety"
    | "hepatic_safety"
    | "pregnancy_safety"
    | "diagnosis_validation"
    | "vital_lab_checks"
  label: string
  status: CheckStatus
  detail: string
  /** Why the check has this status, in a sentence or two a prescriber can act on. */
  rationale: string
  /** Where the finding comes from: rule source references and the rule set version. Identifiers only, no raw lab values. */
  evidence: { label: string; kind: "source" | "rule_set" | "provenance" }[]
  /** What the prescriber can do about it: the engine's recommendations, or the missing information to supply. */
  remediations: string[]
  /** The alerts behind this status, so the screen can jump to them. */
  alertIds: string[]
}

export interface PatientSnapshot {
  patientId?: string
  patientName?: string
  age?: number
  sex?: string
  diagnosis?: string
  weightKg?: number
  allergies?: string[]
  existingMedications?: string[]
  medicalHistory?: string[]
  creatinineMgDl?: number
  egfr?: number
  liverStatus?: string
  vitals?: string
  pregnant?: boolean
  lactating?: boolean
}

export interface MedicationDisplayMeta {
  name: string
  strength?: string
  dosage?: string
  frequency?: string
  route?: string
  duration?: string
}

export type DoctorDecisionStatus = "pending" | "modify" | "accept" | "hold"

export interface AuditEntry {
  id: string
  timestamp: string
  actor: string
  action: string
  detail?: string
}

function statusFromAlerts(alerts: SmartRxAlert[]): CheckStatus {
  if (alerts.some((a) => a.severity === "critical")) return "high_risk"
  if (alerts.some((a) => a.severity === "warning")) return "warning"
  return "passed"
}

/**
 * Derives the 10 clinical safety check statuses strictly from the engine result and recorded patient data.
 * Never returns "passed" when required patient data or rules are missing.
 */
export function deriveSafetyChecks(
  result: SmartRxResult | null,
  details?: PatientDetails,
  snapshot?: PatientSnapshot,
  allergyEntries?: AllergyEntry[],
  noKnownAllergy?: boolean,
): SafetyCheckItem[] {
  if (!result) {
    return []
  }

  const alerts = result.alerts || []
  const partial = result.partial_reasons || []
  const notEval = result.coverage?.rules_not_evaluated || []
  const ctx = (result.context || {}) as Record<string, unknown>

  const byCheck = (names: string[]) => alerts.filter((a) => names.includes(a.check))
  const hasPartialPrefix = (p: string) => partial.some((r) => r.startsWith(p))

  // 1. Drug interaction
  const ixAlerts = byCheck(["interaction"])
  const ixCovered = (result.items || []).some((it) => it.rule_coverage?.checked?.includes("interactions"))
  const ixStatus: CheckStatus = ixAlerts.length
    ? statusFromAlerts(ixAlerts)
    : ixCovered
      ? "passed"
      : "insufficient_data"

  // 2. Allergy screening
  const alAlerts = byCheck(["allergy"])
  const allergyMissing =
    hasPartialPrefix("allergy_status_not_recorded") ||
    hasPartialPrefix("allergy_not_interpreted") ||
    (!noKnownAllergy && !(allergyEntries?.length || snapshot?.allergies?.length || ctx.no_known_allergy || Number(ctx.allergies_considered) > 0))
  const alStatus: CheckStatus = alAlerts.length
    ? statusFromAlerts(alAlerts)
    : allergyMissing
      ? "insufficient_data"
      : "passed"

  // 3. Duplicate medication
  const dupAlerts = byCheck(["duplicate", "same_class_duplicate"])
  const dupStatus: CheckStatus = dupAlerts.length
    ? statusFromAlerts(dupAlerts)
    : (result.items || []).every((i) => i.matched)
      ? "passed"
      : "insufficient_data"

  // 4. Dosage validation
  const doseAlerts = byCheck(["dose", "dose_limit"])
  const doseCovered = (result.items || []).some((it) => it.rule_coverage?.checked?.includes("dose_limit"))
  const doseMissing = notEval.some((n) => n.toLowerCase().includes("dose"))
  const doseStatus: CheckStatus = doseAlerts.length
    ? statusFromAlerts(doseAlerts)
    : doseCovered && !doseMissing
      ? "passed"
      : "insufficient_data"

  // 5. Age-based safety
  const ageAlerts = byCheck(["age"])
  const hasAge = snapshot?.age !== undefined || typeof ctx.age_years === "number"
  const ageStatus: CheckStatus = ageAlerts.length
    ? statusFromAlerts(ageAlerts)
    : !hasAge
      ? "insufficient_data"
      : "passed"

  // 6. Renal safety
  const renalAlerts = byCheck(["renal"]).filter((a) => !a.id.startsWith("renal-unknown-"))
  const renalUnknown = hasPartialPrefix("renal_function_unknown") || hasPartialPrefix("egfr_not_computed") || typeof ctx.egfr !== "number"
  const renalCovered = (result.items || []).some((it) => it.rule_coverage?.checked?.includes("renal"))
  const renalStatus: CheckStatus = renalAlerts.length
    ? statusFromAlerts(renalAlerts)
    : renalUnknown
      ? "insufficient_data"
      : renalCovered
        ? "passed"
        : "insufficient_data"

  // 7. Hepatic safety
  const hepAlerts = byCheck(["hepatic"])
  const hepKnown = !!details?.liverDisease || details?.raisedLiverEnzymes !== undefined || !!snapshot?.liverStatus
  const hepCovered = (result.items || []).some((it) => it.rule_coverage?.checked?.includes("liver"))
  const hepStatus: CheckStatus = hepAlerts.length
    ? statusFromAlerts(hepAlerts)
    : hepKnown && hepCovered
      ? "passed"
      : "insufficient_data"

  // 8. Pregnancy-related safety
  const pregAlerts = byCheck(["pregnancy", "lactation"])
  const isFemaleReproAge =
    /^f/i.test(snapshot?.sex || String(ctx.sex || "")) &&
    (snapshot?.age ?? Number(ctx.age_years ?? 0)) >= 10 &&
    (snapshot?.age ?? Number(ctx.age_years ?? 0)) <= 55
  const pregKnown = details?.pregnant !== undefined || details?.lactating !== undefined || snapshot?.pregnant !== undefined
  const pregStatus: CheckStatus = pregAlerts.length
    ? statusFromAlerts(pregAlerts)
    : !isFemaleReproAge && !pregKnown
      ? "not_applicable"
      : !pregKnown
        ? "insufficient_data"
        : "passed"

  // 9. Diagnosis-based validation
  const diagAlerts = byCheck(["guideline", "baseline_condition"])
  const hasDiag = !!(snapshot?.diagnosis || "").trim()
  const diagStatus: CheckStatus = diagAlerts.length
    ? statusFromAlerts(diagAlerts)
    : hasDiag
      ? "passed"
      : "insufficient_data"

  // 10. Vital and laboratory checks
  const labAlerts = byCheck(["lab", "vital"])
  const vitalsSent = Object.keys((ctx.vitals as Record<string, unknown> | undefined) || {}).filter((k) => k !== "measured_at")
  const hasLabs =
    typeof ctx.egfr === "number" ||
    details?.potassium !== undefined ||
    details?.alt !== undefined ||
    details?.ast !== undefined ||
    details?.qtcMs !== undefined
  const age = snapshot?.age ?? (ctx.age_years === undefined || ctx.age_years === null ? undefined : Number(ctx.age_years))
  const weightKnown = (details?.weightKg ?? snapshot?.weightKg) !== undefined
  // A child's dose depends on weight: without it the weight-based checks did not run, so this is never "passed".
  const childWithoutWeight = age !== undefined && age < 12 && !weightKnown
  const labStatus: CheckStatus = labAlerts.length
    ? statusFromAlerts(labAlerts)
    : childWithoutWeight
      ? "insufficient_data"
      : hasLabs || vitalsSent.length || !!snapshot?.vitals
        ? "passed"
        : "insufficient_data"
  const labDetail = labAlerts.length
    ? `${labAlerts.length} vital/lab-triggered alert(s)`
    : childWithoutWeight
      ? "Weight not recorded: weight-based dosing could not be checked"
      : labStatus === "passed"
        ? `Reviewed: ${[hasLabs ? "labs" : "", vitalsSent.length ? `vitals (${vitalsSent.join(", ").replace(/_/g, " ")})` : ""].filter(Boolean).join(" and ") || "recorded vitals"}`
        : "No relevant vitals or lab values recorded"

  const base: Omit<SafetyCheckItem, "rationale" | "evidence" | "remediations" | "alertIds">[] = [
    {
      id: "drug_interaction",
      label: "Drug interaction",
      status: ixStatus,
      detail: ixAlerts.length
        ? `${ixAlerts.length} interaction alert(s) detected`
        : ixStatus === "passed"
          ? "No active interaction alerts"
          : "No interaction rules on file for all items",
    },
    {
      id: "allergy_screening",
      label: "Allergy screening",
      status: alStatus,
      detail: alAlerts.length
        ? `${alAlerts.length} allergy conflict(s) detected`
        : alStatus === "passed"
          ? "Checked against documented allergy status"
          : "Allergy status missing or uninterpreted",
    },
    {
      id: "duplicate_medication",
      label: "Duplicate medication",
      status: dupStatus,
      detail: dupAlerts.length
        ? `${dupAlerts.length} duplication alert(s) detected`
        : dupStatus === "passed"
          ? "No ingredient or therapeutic duplicates"
          : "Unmapped drug name limits duplicate check",
    },
    {
      id: "dosage_validation",
      label: "Dosage validation",
      status: doseStatus,
      detail: doseAlerts.length
        ? `${doseAlerts.length} dosing alert(s) detected`
        : doseStatus === "passed"
          ? "Within configured dose limits"
          : "Insufficient dosing data or no rule on file",
    },
    {
      id: "age_based_safety",
      label: "Age-based safety",
      status: ageStatus,
      detail: ageAlerts.length
        ? `${ageAlerts.length} age-related alert(s) detected`
        : hasAge
          ? "No age-based contraindications triggered"
          : "Patient age not on record",
    },
    {
      id: "renal_safety",
      label: "Renal safety",
      status: renalStatus,
      detail: renalAlerts.length
        ? `${renalAlerts.length} renal alert(s) (eGFR ${ctx.egfr ?? snapshot?.egfr ?? "?"})`
        : renalStatus === "passed"
          ? `Checked against eGFR ${ctx.egfr ?? snapshot?.egfr}`
          : "Kidney function (eGFR/creatinine) or renal rule missing",
    },
    {
      id: "hepatic_safety",
      label: "Hepatic safety",
      status: hepStatus,
      detail: hepAlerts.length
        ? `${hepAlerts.length} hepatic alert(s) detected`
        : hepStatus === "passed"
          ? "Checked against recorded liver status"
          : "Liver status or hepatic rules not available",
    },
    {
      id: "pregnancy_safety",
      label: "Pregnancy-related safety",
      status: pregStatus,
      detail: pregAlerts.length
        ? `${pregAlerts.length} pregnancy/lactation alert(s)`
        : pregStatus === "not_applicable"
          ? "Not applicable for patient profile"
          : pregStatus === "passed"
            ? "No pregnancy/lactation conflicts"
            : "Pregnancy/breastfeeding status not recorded",
    },
    {
      id: "diagnosis_validation",
      label: "Diagnosis-based validation",
      status: diagStatus,
      detail: diagAlerts.length
        ? `${diagAlerts.length} diagnosis/guideline alert(s)`
        : hasDiag
          ? "Checked against working diagnosis"
          : "Working diagnosis not entered",
    },
    {
      id: "vital_lab_checks",
      label: "Vital and laboratory checks",
      status: labStatus,
      detail: labDetail,
    },
  ]
  return base.map((c) => enrich(c, alerts, result.rule_set_version))
}

const CHECK_ALERTS: Record<SafetyCheckItem["id"], string[]> = {
  drug_interaction: ["interaction"],
  allergy_screening: ["allergy"],
  duplicate_medication: ["duplicate", "same_class_duplicate"],
  dosage_validation: ["dose", "dose_limit"],
  age_based_safety: ["age"],
  renal_safety: ["renal"],
  hepatic_safety: ["hepatic"],
  pregnancy_safety: ["pregnancy", "lactation"],
  diagnosis_validation: ["guideline", "baseline_condition"],
  vital_lab_checks: ["lab", "vital"],
}

/** What to record so a check that could not run can run. */
const MISSING_INFO: Record<SafetyCheckItem["id"], string> = {
  drug_interaction: "Pick each medicine from the catalogue so it can be matched against interaction rules.",
  allergy_screening: "Record the patient's allergies, or confirm there are none known.",
  duplicate_medication: "Pick each medicine from the catalogue so duplicates can be detected.",
  dosage_validation: "Enter strength, dose and frequency for each medicine.",
  age_based_safety: "Record the patient's age.",
  renal_safety: "Enter the serum creatinine (and weight) so kidney function can be estimated.",
  hepatic_safety: "Record liver status (Child-Pugh class or none) or raised liver enzymes.",
  pregnancy_safety: "Record pregnancy and breastfeeding status.",
  diagnosis_validation: "Enter the working diagnosis.",
  vital_lab_checks: "Record vitals at the nurse station; for a child, enter the weight.",
}

function enrich(
  c: Omit<SafetyCheckItem, "rationale" | "evidence" | "remediations" | "alertIds">,
  allAlerts: SmartRxAlert[],
  ruleSetVersion?: string,
): SafetyCheckItem {
  const mine = allAlerts.filter((a) => CHECK_ALERTS[c.id].includes(a.check) && !a.id.startsWith("renal-unknown-"))
  const evidence: SafetyCheckItem["evidence"] = []
  const seen = new Set<string>()
  for (const a of mine) {
    if (a.source_ref && !seen.has(a.source_ref)) {
      seen.add(a.source_ref)
      evidence.push({ label: a.source_ref, kind: "source" })
    }
    if (a.provenance && !seen.has("p:" + a.provenance)) {
      seen.add("p:" + a.provenance)
      evidence.push({ label: a.provenance.replace(/_/g, " "), kind: "provenance" })
    }
  }
  if (mine.length && ruleSetVersion) evidence.push({ label: `Rule set ${ruleSetVersion}`, kind: "rule_set" })

  const remediations = [...new Set(mine.map((a) => a.recommendation).filter((r): r is string => !!r))]
  let rationale: string
  if (mine.length) {
    rationale = mine.slice(0, 3).map((a) => a.message).join(" ")
  } else if (c.status === "insufficient_data") {
    rationale = `${c.detail}. This check did not run, so it is not shown as passed.`
    remediations.push(MISSING_INFO[c.id])
  } else if (c.status === "not_applicable") {
    rationale = c.detail
  } else {
    rationale = `${c.detail}. This only reflects the rules currently in use; it is decision support, not clearance.`
  }
  return { ...c, rationale, evidence, remediations, alertIds: mine.map((a) => a.id) }
}
