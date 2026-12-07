import type { ComprehensiveClaimRecord } from "../types/insurance"
import { ErDatabase, type ErVisitRecord } from "../services/erDb"
import { db, type DBOPEncounter } from "../services/db"
import { BedDatabase } from "../services/bedDb"
import { PharmacyDatabase } from "../services/pharmacyDb"
import { LabOrderDatabase } from "../services/labOrdersDb"
import { RadiologyDatabase } from "../services/radiologyWorkflowDb"
import { fetchBackendEmr } from "../services/dischargeSummaryCompiler"
import { API_BASE } from "../lib/constants"
import { getHospitalCode } from "../lib/api"

export type EntryPathway = "Emergency (ER)" | "Outpatient (OP)" | "Direct Inpatient"

export type JourneyCategory =
  | "ER"
  | "OP"
  | "Inpatient"
  | "Transfer"
  | "Clinical"
  | "Investigation"
  | "Procedure"
  | "Medication"
  | "Insurance"
  | "Billing"
  | "Discharge"
  | "Settlement"

export interface JourneyEvent {
  id: string
  timestamp?: string
  sortKey: number
  seq: number
  category: JourneyCategory
  department: string
  title: string
  subtitle: string
  status: "completed" | "current" | "upcoming" | "missing"
  badge?: string
  meta?: Array<{ label: string; value: string }>
}

export interface PatientHospitalizationJourney {
  entryPathway: EntryPathway
  entryDepartment: string
  patientId: string
  patientName: string
  encounterId?: string
  events: JourneyEvent[]
  medications: {
    prescribed: Array<{ name: string; detail?: string; at?: string; department: string }>
    dispensed: Array<{ name: string; detail?: string; at?: string; department: string }>
    administered: Array<{ name: string; detail?: string; at?: string; department: string }>
  }
  missingIndicators: string[]
  emrAvailable: boolean
}

type FullBackendEmr = Record<string, any>

function norm(s?: string | null): string {
  return (s || "").trim().toLowerCase()
}

function hasTimePart(iso?: string | null): boolean {
  return !!iso && /[T\s]\d{2}:\d{2}/.test(iso)
}

function toMs(iso?: string | null): number {
  if (!iso) return NaN
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? NaN : t
}

/**
 * Compute chronological sort key without altering the displayed timestamp.
 * Date-only strings ("YYYY-MM-DD") lack a time-of-day; for end-of-stay events
 * (e.g. discharge_date), sort at end of that local calendar day rather than 00:00 UTC.
 */
function toSortMs(iso?: string | null, boundary: "start" | "end" = "start"): number {
  if (!iso) return NaN
  const trimmed = iso.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const suffix = boundary === "end" ? "T23:59:59.999" : "T00:00:00.000"
    const t = new Date(`${trimmed}${suffix}`).getTime()
    return Number.isNaN(t) ? NaN : t
  }
  return toMs(trimmed)
}

async function fetchFullEmr(patientId: string): Promise<FullBackendEmr | null> {
  if (!patientId) return null
  try {
    // Reuse fetchBackendEmr first, or direct fetch to get full EMR arrays (bed_history, pharmacy_sales, icu_*, etc.)
    const res = await fetch(`${API_BASE}/api/emr/${encodeURIComponent(patientId)}`, {
      credentials: "include",
      headers: { "X-Hospital-Code": getHospitalCode() },
    })
    if (res.ok) {
      const data = await res.json()
      if (data?.patient?.patient_id) return data
    }
  } catch { }
  try {
    const basic = await fetchBackendEmr(patientId)
    return basic as unknown as FullBackendEmr | null
  } catch {
    return null
  }
}

export async function buildPatientHospitalizationJourney(
  c: ComprehensiveClaimRecord,
): Promise<PatientHospitalizationJourney> {
  const pid = c.patientId || c.mrn || ""
  const pName = c.patientName
  const idSet = new Set([norm(c.patientId), norm(c.mrn)].filter(Boolean))

  const matchesPatient = (candidateId?: string | null, candidateMrn?: string | null, candidateName?: string | null) => {
    const cid = norm(candidateId)
    const cmrn = norm(candidateMrn)
    if (cid && idSet.has(cid)) return true
    if (cmrn && idSet.has(cmrn)) return true
    if (!cid && !cmrn && candidateName && norm(candidateName) === norm(pName)) return true
    return false
  }

  const emr = await fetchFullEmr(pid)
  const emrAvailable = !!emr

  // 1. Identify the target admission & hospitalization time window strictly
  const admissions: any[] = Array.isArray(emr?.admissions) ? emr!.admissions : []
  const admNumMatch = (c.encounterId || "").match(/^ADM-(\d+)$/i)
  const targetAdmId = admNumMatch ? Number(admNumMatch[1]) : null
  const targetAdm =
    targetAdmId != null
      ? admissions.find((a) => Number(a.id) === targetAdmId)
      : (c.admissionDate
          ? admissions.find((a) => String(a.admission_date || "").slice(0, 10) === String(c.admissionDate).slice(0, 10))
          : undefined) ?? (admissions.length === 1 ? admissions[0] : undefined)

  // Prefer the timestamped admission/discharge values over date-only strings
  const resolvedAdmIso = hasTimePart(targetAdm?.admission_date)
    ? targetAdm.admission_date
    : hasTimePart(c.admissionDate)
      ? c.admissionDate
      : targetAdm?.admission_date || c.admissionDate || c.dateOfService || c.createdAt

  const resolvedDisIso = hasTimePart(c.dischargeDate)
    ? c.dischargeDate
    : hasTimePart(targetAdm?.discharge_date)
      ? targetAdm.discharge_date
      : targetAdm?.discharge_date || c.dischargeDate

  const admStartMs = toSortMs(resolvedAdmIso, "start")
  const disEndMs = toSortMs(resolvedDisIso, "end")
  const DAY = 86_400_000
  const winStart = Number.isNaN(admStartMs) ? -Infinity : admStartMs - 3 * DAY
  const winEnd = Number.isNaN(disEndMs) ? Infinity : disEndMs + DAY

  const inWindow = (iso?: string | null): boolean => {
    const t = toSortMs(iso, "start")
    if (Number.isNaN(t)) return true
    return t >= winStart && t <= winEnd
  }

  // 2. Match ER visits & OP encounters scoped strictly to this patient and hospitalization
  const erVisitsAll = (() => {
    try {
      return ErDatabase.getVisits("all") || []
    } catch {
      return []
    }
  })()

  const linkedErVisit: ErVisitRecord | undefined =
    targetAdm?.er_visit_id != null
      ? erVisitsAll.find((v) => Number(v.id) === Number(targetAdm.er_visit_id))
      : erVisitsAll.find(
          (v) =>
            matchesPatient(v.patient_id, undefined, v.patient_name) &&
            (v.visit_no === c.encounterId ||
              (targetAdm == null &&
                inWindow(v.arrival_at) &&
                (Number.isNaN(admStartMs) || (toSortMs(v.arrival_at, "start") || 0) <= admStartMs + DAY))),
        )

  const opEncountersAll = (() => {
    try {
      return db.getEncounters() || []
    } catch {
      return []
    }
  })()

  const linkedOpEncounters: DBOPEncounter[] = opEncountersAll.filter(
    (e) =>
      matchesPatient(e.umr, undefined, e.patientName) &&
      (e.id === c.encounterId || (inWindow(e.createdAt || e.date) && (Number.isNaN(admStartMs) || (toMs(e.createdAt || e.date) || 0) <= admStartMs + DAY))),
  )

  const emrEncounters: any[] = (Array.isArray(emr?.encounters) ? emr!.encounters : []).filter((e) =>
    inWindow(e.created_at || e.visit_date),
  )

  // Determine dynamic original entry pathway
  const erTime = toMs(linkedErVisit?.arrival_at)
  const firstOp = [...linkedOpEncounters].sort(
    (a, b) => (toMs(a.createdAt || a.date) || Infinity) - (toMs(b.createdAt || b.date) || Infinity),
  )[0]
  const opTime = toMs(firstOp?.createdAt || firstOp?.date || emrEncounters[0]?.created_at)

  let entryPathway: EntryPathway = "Direct Inpatient"
  let entryDepartment = c.department || "Inpatient"
  if (linkedErVisit && (Number.isNaN(opTime) || Number.isNaN(erTime) || erTime <= opTime || targetAdm?.er_visit_id != null)) {
    entryPathway = "Emergency (ER)"
    entryDepartment = linkedErVisit.assigned_specialty || "Emergency (ER)"
  } else if (firstOp || emrEncounters.length > 0 || c.encounterType === "OP") {
    entryPathway = "Outpatient (OP)"
    entryDepartment = firstOp?.dept || emrEncounters[0]?.department || c.department || "Outpatient"
  } else if (c.encounterType === "ER") {
    entryPathway = "Emergency (ER)"
    entryDepartment = "Emergency (ER)"
  }

  const events: JourneyEvent[] = []
  const associationIssues: string[] = []
  let seq = 0
  const push = (ev: Omit<JourneyEvent, "sortKey" | "seq">, boundary: "start" | "end" = "start") => {
    const t = toSortMs(ev.timestamp, boundary)
    events.push({
      ...ev,
      sortKey: Number.isNaN(t) ? (admStartMs || Date.now()) : t,
      seq: seq++,
    })
  }

  const prescribedMeds: PatientHospitalizationJourney["medications"]["prescribed"] = []
  const dispensedMeds: PatientHospitalizationJourney["medications"]["dispensed"] = []
  const administeredMeds: PatientHospitalizationJourney["medications"]["administered"] = []

  // 3A. Emergency (ER) Pathway Events
  if (linkedErVisit) {
    push({
      id: `er-reg-${linkedErVisit.id}`,
      timestamp: linkedErVisit.arrival_at || undefined,
      category: "ER",
      department: "Emergency (ER)",
      title: `ER Registration & Arrival (${linkedErVisit.visit_no})`,
      subtitle: [
        linkedErVisit.arrival_mode ? `Mode: ${linkedErVisit.arrival_mode}` : "",
        linkedErVisit.brought_by ? `Brought by: ${linkedErVisit.brought_by}` : "",
        linkedErVisit.condition_at_arrival ? `Condition: ${linkedErVisit.condition_at_arrival}` : "",
        linkedErVisit.consciousness ? `Consciousness: ${linkedErVisit.consciousness}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || "Patient arrived at Emergency Department",
      status: "completed",
      badge: "ER Entry",
    })

    if (linkedErVisit.complaints?.length) {
      push({
        id: `er-complaints-${linkedErVisit.id}`,
        timestamp: linkedErVisit.arrival_at || undefined,
        category: "ER",
        department: "Emergency (ER)",
        title: "ER Presenting Complaints",
        subtitle: linkedErVisit.complaints.map((cp: any) => cp.complaint || cp.text || cp.description).filter(Boolean).join("; "),
        status: "completed",
      })
    }

    if (linkedErVisit.triage || linkedErVisit.triage_category) {
      const tr: any = linkedErVisit.triage || {}
      push({
        id: `er-triage-${linkedErVisit.id}`,
        timestamp: tr.assessed_at || tr.created_at || linkedErVisit.arrival_at || undefined,
        category: "ER",
        department: "Emergency (ER)",
        title: "ER Triage Assessment",
        subtitle: `Triage: ${tr.triage_category || linkedErVisit.triage_category || "Recorded"}${linkedErVisit.triage_bed_label ? ` · ${linkedErVisit.triage_bed_label}` : ""}`,
        status: "completed",
        badge: tr.triage_category || linkedErVisit.triage_category || "Triaged",
      })
    }

    for (const v of linkedErVisit.vitals || []) {
      const vt: any = v
      const parts = [
        vt.bp ? `BP ${vt.bp}` : "",
        vt.pulse || vt.hr ? `HR ${vt.pulse || vt.hr}` : "",
        vt.temp || vt.temperature ? `Temp ${vt.temp || vt.temperature}` : "",
        vt.spo2 ? `SpO2 ${vt.spo2}` : "",
      ].filter(Boolean)
      if (parts.length) {
        push({
          id: `er-vitals-${vt.id || seq}`,
          timestamp: vt.recorded_at || vt.created_at || linkedErVisit.arrival_at || undefined,
          category: "ER",
          department: "Emergency (ER)",
          title: "ER Vitals Recorded",
          subtitle: parts.join(" · "),
          status: "completed",
        })
      }
    }

    for (const n of linkedErVisit.clinical_notes || []) {
      const note: any = n
      push({
        id: `er-note-${note.id || seq}`,
        timestamp: note.created_at || linkedErVisit.doctor_accepted_at || undefined,
        category: "ER",
        department: "Emergency (ER)",
        title: note.note_type || "ER Clinical Assessment",
        subtitle: note.note_text || note.notes || "Clinical assessment recorded",
        status: "completed",
        meta: note.author_name ? [{ label: "Clinician", value: String(note.author_name) }] : undefined,
      })
    }

    for (const inv of linkedErVisit.investigations || []) {
      const item: any = inv
      const st = norm(item.status)
      if (st === "completed" || st === "reported" || item.result) {
        push({
          id: `er-inv-${item.id || seq}`,
          timestamp: item.reported_at || item.created_at || undefined,
          category: "Investigation",
          department: "Emergency (ER)",
          title: `ER Investigation Completed: ${item.test_name || item.name || "Diagnostic"}`,
          subtitle: item.result ? `Result: ${item.result}` : `Status: ${item.status}`,
          status: "completed",
          badge: "Completed",
        })
      }
    }

    for (const tr of linkedErVisit.treatments || []) {
      const tItem: any = tr
      const tType = norm(tItem.treatment_type || tItem.category)
      const isMed = tType.includes("med") || tType.includes("drug") || !!tItem.medication_name
      const name = tItem.medication_name || tItem.treatment_name || tItem.description || "Treatment"
      if (isMed) {
        administeredMeds.push({
          name,
          detail: [tItem.dose, tItem.route, tItem.notes].filter(Boolean).join(" · "),
          at: tItem.administered_at || tItem.created_at,
          department: "Emergency (ER)",
        })
        push({
          id: `er-med-${tItem.id || seq}`,
          timestamp: tItem.administered_at || tItem.created_at || undefined,
          category: "Medication",
          department: "Emergency (ER)",
          title: `ER Medication Administered: ${name}`,
          subtitle: [tItem.dose, tItem.route, tItem.notes].filter(Boolean).join(" · ") || "Administered in ER",
          status: "completed",
          badge: "Administered",
        })
      } else if (!tType || norm(tItem.status) !== "cancelled") {
        push({
          id: `er-proc-${tItem.id || seq}`,
          timestamp: tItem.performed_at || tItem.created_at || undefined,
          category: "Procedure",
          department: "Emergency (ER)",
          title: `ER Procedure / Treatment: ${name}`,
          subtitle: tItem.notes || "Performed in Emergency Department",
          status: "completed",
          badge: "Completed",
        })
      }
    }

    if (linkedErVisit.disposition) {
      const disp: any = linkedErVisit.disposition
      push({
        id: `er-disp-${linkedErVisit.id}`,
        timestamp: disp.decided_at || linkedErVisit.closed_at || undefined,
        category: "ER",
        department: "Emergency (ER)",
        title: `ER Disposition: ${disp.disposition_type || "Admitted / Transferred"}`,
        subtitle: [disp.admitted_ward, disp.transfer_to, disp.notes].filter(Boolean).join(" · ") || "Transferred to Inpatient care",
        status: "completed",
        badge: disp.disposition_type || "Disposition",
      })
    }
  }

  // 3B. Outpatient (OP) Pathway Events
  for (const op of linkedOpEncounters) {
    const opDept = op.dept || "Outpatient"
    push({
      id: `op-reg-${op.id}`,
      timestamp: op.createdAt || op.date || undefined,
      category: "OP",
      department: opDept,
      title: `Outpatient Registration & Consultation (${op.opNumber || op.id})`,
      subtitle: [
        op.assignedDoctor ? `Consultant: ${op.assignedDoctor}` : "",
        op.chiefComplaint ? `Complaint: ${op.chiefComplaint}` : "",
        op.symptoms?.length ? `Symptoms: ${op.symptoms.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(" · ") || "Outpatient consultation",
      status: "completed",
      badge: entryPathway === "Outpatient (OP)" ? "OP Entry" : "OP Visit",
    })

    if (op.vitals && (op.vitals.bp || op.vitals.pulse || op.vitals.temp || op.vitals.spo2)) {
      push({
        id: `op-vitals-${op.id}`,
        timestamp: op.createdAt || op.date || undefined,
        category: "OP",
        department: opDept,
        title: "OP Vitals & Initial Assessment",
        subtitle: [
          op.vitals.bp ? `BP ${op.vitals.bp}` : "",
          op.vitals.pulse ? `Pulse ${op.vitals.pulse}` : "",
          op.vitals.temp ? `Temp ${op.vitals.temp}` : "",
          op.vitals.spo2 ? `SpO2 ${op.vitals.spo2}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        status: "completed",
      })
    }

    if (op.diagnosis || op.assessment) {
      push({
        id: `op-dx-${op.id}`,
        timestamp: op.createdAt || op.date || undefined,
        category: "OP",
        department: opDept,
        title: `OP Assessment & Diagnosis`,
        subtitle: [
          op.diagnosis ? `${op.diagnosis}${op.icd10 ? ` (${op.icd10})` : ""}` : "",
          op.assessment || "",
        ]
          .filter(Boolean)
          .join(" · "),
        status: "completed",
      })
    }

    for (const rx of op.prescription || []) {
      prescribedMeds.push({
        name: rx.medicine,
        detail: [rx.dosage, rx.frequency, rx.duration].filter(Boolean).join(" · "),
        at: op.createdAt || op.date,
        department: opDept,
      })
    }
    if (op.prescription?.length) {
      push({
        id: `op-rx-${op.id}`,
        timestamp: op.createdAt || op.date || undefined,
        category: "Medication",
        department: opDept,
        title: `OP Medications Prescribed (${op.prescription.length})`,
        subtitle: op.prescription.map((r) => `${r.medicine}${r.dosage ? ` (${r.dosage})` : ""}`).join(", "),
        status: "completed",
        badge: "Prescribed",
      })
    }

    if (op.advice) {
      push({
        id: `op-advice-${op.id}`,
        timestamp: op.createdAt || op.date || undefined,
        category: "OP",
        department: opDept,
        title: "OP Follow-Up / Referral Advice",
        subtitle: op.advice,
        status: "completed",
      })
    }
  }

  // 3C. Inpatient Admission Event (Direct Inpatient or Post-ER/OP Admission)
  if (targetAdm || c.admissionDate || c.encounterType !== "OP") {
    const admDept = c.department || "Inpatient"
    push({
      id: `ip-adm-${targetAdm?.id || c.encounterId || c.id}`,
      timestamp: resolvedAdmIso,
      category: "Inpatient",
      department: admDept,
      title: entryPathway === "Direct Inpatient" ? "Direct Inpatient Admission" : `Inpatient Admission (${c.encounterId || "IP"})`,
      subtitle: [
        `Department: ${admDept}`,
        c.attendingDoctor || c.preAuth?.treatingDoctor ? `Attending: ${c.attendingDoctor || c.preAuth?.treatingDoctor}` : "",
        targetAdm?.notes ? `Notes: ${targetAdm.notes}` : "",
      ]
        .filter(Boolean)
        .join(" · "),
      status: "completed",
      badge: entryPathway === "Direct Inpatient" ? "Direct IP Entry" : "Admitted",
    })
  }

  // 4. Department, Ward & ICU Transfers (chronological)
  const bedHistory: any[] = Array.isArray(emr?.bed_history) ? emr!.bed_history : []
  const scopedBeds = targetAdm
    ? bedHistory.filter((b) => b.admission_id == null || Number(b.admission_id) === Number(targetAdm.id))
    : bedHistory

  const seenBedKeys = new Set<string>()
  for (const b of scopedBeds) {
    const key = `${b.ward}|${b.room_no}|${b.bed_no}|${b.allocated_at || b.created_at || ""}`
    if (seenBedKeys.has(key)) continue
    seenBedKeys.add(key)
    const ward = b.ward || "Inpatient Ward"
    const isIcu = /icu|ccu|nicu|picu|hdu/i.test(ward)
    push({
      id: `transfer-bed-${b.id || seq}`,
      timestamp: b.allocated_at || b.created_at || targetAdm?.admission_date || c.admissionDate,
      category: "Transfer",
      department: ward,
      title: isIcu ? `ICU Transfer / Allocation: ${ward}` : `Ward / Bed Allocation: ${ward}`,
      subtitle: [
        b.room_no ? `Room ${b.room_no}` : "",
        b.bed_no ? `Bed ${b.bed_no}` : "",
        b.released_at ? `Transferred/Released: ${new Date(b.released_at).toLocaleString("en-IN")}` : "Active / Stay bed",
      ]
        .filter(Boolean)
        .join(" · "),
      status: "completed",
      badge: isIcu ? "ICU Transfer" : "Ward Transfer",
    })
  }

  // Also check local BedDatabase active/discharged beds for this patient if EMR bed_history had none
  if (scopedBeds.length === 0) {
    try {
      const localBeds = BedDatabase.getBeds().filter((b) => b.status === "Occupied" && matchesPatient(b.patient_id ? String(b.patient_id) : undefined, undefined, b.patient_name))
      for (const b of localBeds) {
        push({
          id: `local-bed-${b.id}`,
          timestamp: b.allocated_at || b.admission_date || c.admissionDate,
          category: "Transfer",
          department: b.ward || "Inpatient Ward",
          title: `Ward / Bed Allocation: ${b.ward}`,
          subtitle: `Room ${b.room_no} · Bed ${b.bed_no} (${b.bed_type})`,
          status: "completed",
          badge: b.bed_type === "ICU" ? "ICU" : "Ward",
        })
      }
    } catch { }
  }

  // 5. Clinical Diagnoses, Notes, Vitals, Completed Investigations, Medications (Prescribed vs Dispensed vs Administered)
  for (const dx of Array.isArray(emr?.diagnoses) ? emr!.diagnoses : []) {
    if (!inWindow(dx.created_at)) continue
    push({
      id: `dx-${dx.id || seq}`,
      timestamp: dx.created_at,
      category: "Clinical",
      department: c.department || "Clinical",
      title: `Diagnosis Recorded: ${dx.diagnosis_name}`,
      subtitle: dx.icd_code ? `ICD-10: ${dx.icd_code}` : "Recorded in EMR",
      status: "completed",
    })
  }

  for (const obs of Array.isArray(emr?.observation_notes) ? emr!.observation_notes : []) {
    if (!inWindow(obs.created_at)) continue
    push({
      id: `obs-${obs.id || seq}`,
      timestamp: obs.created_at,
      category: "Clinical",
      department: obs.role || c.department || "Inpatient",
      title: `Clinical Note${obs.doctor_name ? ` (${obs.doctor_name})` : ""}`,
      subtitle: [obs.note, obs.treatment_plan ? `Plan: ${obs.treatment_plan}` : ""].filter(Boolean).join(" · "),
      status: "completed",
    })
  }

  // Completed Investigations (EMR labs + LabOrderDatabase + RadiologyWorkflowDatabase)
  const completedLabKeys = new Set<string>()
  for (const lab of Array.isArray(emr?.labs) ? emr!.labs : []) {
    if (!inWindow(lab.reported_at || lab.created_at)) continue
    const st = norm(lab.status || lab.order_status)
    if (st === "completed" || st === "reported" || st === "verified" || !!lab.reported_at) {
      completedLabKeys.add(norm(lab.test_name))
      push({
        id: `lab-emr-${lab.id || seq}`,
        timestamp: lab.reported_at || lab.created_at,
        category: "Investigation",
        department: "Laboratory / Diagnostics",
        title: `Investigation Completed: ${lab.test_name}`,
        subtitle: `Status: ${lab.status || lab.order_status || "Completed"}`,
        status: "completed",
        badge: "Completed",
      })
    }
  }
  try {
    for (const order of LabOrderDatabase.getOrders()) {
      if (!matchesPatient(order.umr, undefined, order.patientName)) continue
      if (!inWindow(order.processingCompletedAt || order.createdAt)) continue
      if (norm(order.status) !== "completed" && !order.processingCompletedAt) continue
      for (const t of order.tests || []) {
        if (completedLabKeys.has(norm(t.name))) continue
        completedLabKeys.add(norm(t.name))
        push({
          id: `lab-local-${order.id}-${t.name}`,
          timestamp: order.processingCompletedAt || order.createdAt,
          category: "Investigation",
          department: "Laboratory",
          title: `Lab Investigation Completed: ${t.name}`,
          subtitle: t.result ? `Result: ${t.result}` : "Completed",
          status: "completed",
          badge: "Completed",
        })
      }
    }
  } catch { }
  try {
    for (const rad of RadiologyDatabase.getStudies()) {
      if (!matchesPatient(rad.patientId, undefined, rad.patientName)) continue
      if (!inWindow(rad.reportedAt || rad.createdAt)) continue
      const st = norm(rad.status)
      if (st !== "completed" && st !== "reported" && !rad.reportedAt) continue
      push({
        id: `rad-${rad.id}`,
        timestamp: rad.reportedAt || rad.createdAt,
        category: "Investigation",
        department: "Radiology",
        title: `Radiology Completed: ${rad.studyName || rad.modality || "Imaging"}`,
        subtitle: rad.findings || rad.impression || "Report finalized",
        status: "completed",
        badge: "Completed",
      })
    }
  } catch { }

  // Medications: Prescribed vs Dispensed vs Administered
  for (const rx of Array.isArray(emr?.prescriptions) ? emr!.prescriptions : []) {
    if (!inWindow(rx.created_at)) continue
    prescribedMeds.push({
      name: rx.medicine_name,
      detail: rx.dosage || undefined,
      at: rx.created_at,
      department: c.department || "Clinical",
    })
  }
  try {
    for (const p of PharmacyDatabase.getPrescriptions()) {
      if (!matchesPatient(p.umr, undefined, p.patientName) || !inWindow(p.createdAt)) continue
      for (const item of p.items || []) {
        prescribedMeds.push({
          name: item.medicineName,
          detail: `${item.quantity || 1} units`,
          at: p.createdAt,
          department: "Pharmacy / Clinical",
        })
      }
    }
    for (const b of PharmacyDatabase.getBills()) {
      if (!matchesPatient(b.umr, undefined, b.patientName) || !inWindow(b.createdAt)) continue
      for (const item of b.items || []) {
        dispensedMeds.push({
          name: item.medicineName,
          detail: `Qty ${item.quantity} · ₹${Number(item.total || 0).toLocaleString("en-IN")} (${b.invoiceNo})`,
          at: b.createdAt,
          department: "Pharmacy (Dispensed)",
        })
      }
    }
  } catch { }
  for (const sale of Array.isArray(emr?.pharmacy_sales) ? emr!.pharmacy_sales : []) {
    if (!inWindow(sale.created_at)) continue
    dispensedMeds.push({
      name: sale.medicine_name || sale.item_name || "Pharmacy Item",
      detail: sale.quantity ? `Qty ${sale.quantity}` : undefined,
      at: sale.created_at,
      department: "Pharmacy (Dispensed)",
    })
  }
  for (const ms of Array.isArray(emr?.medication_schedules) ? emr!.medication_schedules : []) {
    if (!inWindow(ms.schedule_time)) continue
    if (ms.administered) {
      administeredMeds.push({
        name: ms.medicine_name,
        detail: ms.dosage || undefined,
        at: ms.schedule_time,
        department: "Inpatient Nursing / Ward",
      })
    }
  }

  if (prescribedMeds.length > 0) {
    push({
      id: "meds-prescribed-summary",
      timestamp: prescribedMeds[0].at,
      category: "Medication",
      department: prescribedMeds[0].department,
      title: `Medications Prescribed (${prescribedMeds.length})`,
      subtitle: prescribedMeds.slice(0, 4).map((m) => m.name).join(", ") + (prescribedMeds.length > 4 ? ` +${prescribedMeds.length - 4} more` : ""),
      status: "completed",
      badge: "Prescribed",
    })
  }
  if (dispensedMeds.length > 0) {
    push({
      id: "meds-dispensed-summary",
      timestamp: dispensedMeds[0].at,
      category: "Medication",
      department: "Pharmacy",
      title: `Medications Dispensed by Pharmacy (${dispensedMeds.length})`,
      subtitle: dispensedMeds.slice(0, 4).map((m) => `${m.name}${m.detail ? ` (${m.detail})` : ""}`).join(", "),
      status: "completed",
      badge: "Dispensed",
    })
  }
  if (administeredMeds.length > 0) {
    push({
      id: "meds-administered-summary",
      timestamp: administeredMeds[0].at,
      category: "Medication",
      department: "Nursing / ER / ICU",
      title: `Medications Administered (${administeredMeds.length})`,
      subtitle: administeredMeds.slice(0, 4).map((m) => m.name).join(", ") + (administeredMeds.length > 4 ? ` +${administeredMeds.length - 4} more` : ""),
      status: "completed",
      badge: "Administered",
    })
  }

  // 6. Insurance, Discharge, Billing, Claim Submission, Adjudication & Settlement
  const el = c.eligibility
  const pa = c.preAuth
  const sett = c.settlement

  const elDone = (!!el && el.status === "Eligible") || c.approvedPreAuthAmount > 0 || !!pa?.approvalCode
  push({
    id: "ins-eligibility",
    timestamp: el?.verifiedAt || c.createdAt,
    category: "Insurance",
    department: "Insurance Desk",
    title: "Insurance Policy & Eligibility Verification",
    subtitle: `${c.policy.insurerName}${c.policy.tpaName ? ` (${c.policy.tpaName})` : ""} · Policy ${c.policy.policyNumber || "—"}`,
    status: elDone ? "completed" : "current",
    badge: elDone ? "Eligible" : el?.status || "Pending",
  })

  if (pa?.submittedAt) {
    push({
      id: "ins-preauth-sub",
      timestamp: pa.submittedAt,
      category: "Insurance",
      department: "Insurance Desk",
      title: "Cashless Pre-Authorization Submitted",
      subtitle: `Requested ₹${(pa.requestedAmount || 0).toLocaleString("en-IN")}${pa.diagnosis ? ` · ${pa.diagnosis}` : ""}`,
      status: "completed",
      badge: `Requested ₹${(pa.requestedAmount || 0).toLocaleString("en-IN")}`,
    })
  }

  if (c.approvedPreAuthAmount > 0 || c.status === "PREAUTH_REJECTED") {
    push({
      id: "ins-preauth-dec",
      timestamp: pa?.updatedAt,
      category: "Insurance",
      department: "Insurance / TPA",
      title: c.status === "PREAUTH_REJECTED" ? "Pre-Authorization Rejected" : "Pre-Authorization Sanctioned",
      subtitle:
        c.status === "PREAUTH_REJECTED"
          ? pa?.responseNote || "Rejected by insurer"
          : `Approved ₹${c.approvedPreAuthAmount.toLocaleString("en-IN")}${pa?.approvalCode ? ` · Auth Code: ${pa.approvalCode}` : ""}`,
      status: "completed",
      badge: c.status === "PREAUTH_REJECTED" ? "Rejected" : `Sanctioned ₹${c.approvedPreAuthAmount.toLocaleString("en-IN")}`,
    })
  }

  if (resolvedDisIso) {
    const disSortMs = toSortMs(resolvedDisIso, "end")
    const entryStartMs = !Number.isNaN(erTime) ? erTime : !Number.isNaN(admStartMs) ? admStartMs : NaN
    if (!Number.isNaN(disSortMs) && !Number.isNaN(entryStartMs) && disSortMs < entryStartMs - 60_000) {
      associationIssues.push(
        `Excluded unassociated discharge timestamp (${resolvedDisIso}) because it precedes the hospitalization entry (${new Date(entryStartMs).toISOString()}).`,
      )
    } else {
      push(
        {
          id: "discharge-event",
          timestamp: resolvedDisIso,
          category: "Discharge",
          department: c.department || "Inpatient",
          title: "Clinical Discharge",
          subtitle: c.dischargeSummaryRecorded ? "Patient discharged · Discharge summary recorded" : "Patient discharged",
          status: "completed",
          badge: "Discharged",
        },
        "end",
      )
    }
  }

  if (c.invoiceNo || c.totalHospitalBill > 0) {
    push({
      id: "billing-final",
      timestamp: c.updatedAt,
      category: "Billing",
      department: "Billing",
      title: `Final Billing Consolidated${c.invoiceNo ? ` (${c.invoiceNo})` : ""}`,
      subtitle: `Total Bill: ₹${c.totalHospitalBill.toLocaleString("en-IN")} · Insurance Share: ₹${c.finalClaimAmount.toLocaleString("en-IN")} · Patient Share: ₹${c.patientShareAmount.toLocaleString("en-IN")}`,
      status: c.invoiceNo ? "completed" : "current",
      badge: c.invoiceNo || "Billing",
    })
  }

  if (c.submittedAt || ["CLAIM_SUBMITTED", "APPROVED", "PARTIALLY_APPROVED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"].includes(c.status)) {
    push({
      id: "claim-submitted",
      timestamp: c.submittedAt || c.updatedAt,
      category: "Insurance",
      department: "Insurance Desk",
      title: "Final Insurance Claim Submitted",
      subtitle: `Claimed ₹${(c.finalClaimAmount || c.totalHospitalBill).toLocaleString("en-IN")}`,
      status: "completed",
      badge: "Submitted",
    })
  }

  if (sett && sett.receivedAmount > 0) {
    push({
      id: "claim-settlement",
      timestamp: sett.paymentDate,
      category: "Settlement",
      department: "Insurance / Finance",
      title: "Claim Adjudication & Settlement",
      subtitle: `Settled ₹${sett.receivedAmount.toLocaleString("en-IN")}${sett.paymentReferenceNo ? ` · Ref: ${sett.paymentReferenceNo}` : ""}`,
      status: "completed",
      badge: `Settled ₹${sett.receivedAmount.toLocaleString("en-IN")}`,
    })
  }

  events.sort((a, b) => (a.sortKey !== b.sortKey ? a.sortKey - b.sortKey : a.seq - b.seq))

  const missingIndicators: string[] = [...associationIssues]
  if (!emrAvailable && !linkedErVisit && linkedOpEncounters.length === 0) {
    missingIndicators.push("Live EMR clinical records unavailable for this patient/stay; showing recorded claim & local encounter data.")
  }
  if (!events.some((e) => e.category === "Investigation")) {
    missingIndicators.push("No completed investigations recorded for this hospitalization.")
  }
  if (prescribedMeds.length === 0 && dispensedMeds.length === 0 && administeredMeds.length === 0) {
    missingIndicators.push("No prescribed, dispensed, or administered medications recorded for this stay.")
  }

  return {
    entryPathway,
    entryDepartment,
    patientId: pid,
    patientName: pName,
    encounterId: c.encounterId,
    events,
    medications: {
      prescribed: prescribedMeds,
      dispensed: dispensedMeds,
      administered: administeredMeds,
    },
    missingIndicators,
    emrAvailable,
  }
}
