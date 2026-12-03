import type { ComprehensiveClaimRecord } from "../types/insurance"
import { BillingDatabase, type ClaimRecord } from "../services/billingDb"
import { getHospitalCode } from "../lib/api"
import { API_BASE } from "../lib/constants"
import {
  compileDischargeSummary,
  fetchBackendEmr,
  recordBasedNarrative,
  type BackendEmr,
  type DischargeNarrative,
  type DischargeSummaryData,
  type SummaryReview,
} from "../services/dischargeSummaryCompiler"

export interface HospAiDischargeSummarySource {
  data: DischargeSummaryData
  narrative: DischargeNarrative
  review: SummaryReview | null
  sourceRecordId: string
  contentHash: string
}

export interface BillingSourceSnapshot {
  bill: ClaimRecord
  invoiceNo: string
  sourceRecordId: string
  finalBillHash: string
  itemisedBillHash: string
}

/** Deterministic FNV-1a hex hash for structured source payloads (browser & Node safe). */
export function computeSourceHash(payload: unknown): string {
  const json = JSON.stringify(payload, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {}
      for (const key of Object.keys(v).sort()) {
        sorted[key] = (v as Record<string, unknown>)[key]
      }
      return sorted
    }
    return v
  })
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < json.length; i++) {
    const ch = json.charCodeAt(i)
    h1 ^= ch
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= ch + i
    h2 = Math.imul(h2, 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`
}

function readStoredSummaryReview(c: ComprehensiveClaimRecord, data: DischargeSummaryData): SummaryReview | null {
  try {
    if (typeof localStorage === "undefined") return null
    const keys = [
      data.episode?.id ? `hospai_discharge_summary:${data.episode.id}` : "",
      c.encounterId ? `hospai_discharge_summary:${c.encounterId}` : "",
      c.patientId ? `hospai_discharge_summary:${c.patientId}` : "",
      c.mrn ? `hospai_discharge_summary:${c.mrn}` : "",
    ].filter(Boolean)
    for (const k of keys) {
      const raw = localStorage.getItem(k)
      if (!raw) continue
      const parsed = JSON.parse(raw)
      if (parsed?.by && parsed?.at) return { by: String(parsed.by), at: String(parsed.at) }
    }
  } catch { }
  return null
}

/**
 * Fetch the complete, original discharge summary directly from HospAI -> Clinical Summaries
 * for the selected patient UHID and admission/encounter ID.
 * Throws if unavailable or if the admission does not match.
 */
export async function fetchHospAiDischargeSummarySource(
  c: ComprehensiveClaimRecord,
): Promise<HospAiDischargeSummarySource> {
  const patientKey = c.patientId || c.mrn || ""
  if (!patientKey) {
    throw new Error("Cannot fetch HospAI Discharge Summary: patient UHID/MRN is missing on this claim.")
  }

  let emr: BackendEmr | null = null
  try {
    emr = await fetchBackendEmr(patientKey)
  } catch {
    emr = null
  }

  // If the claim holds a synthetic ENC-... id (e.g. ENC-IP-PAT-100009), try to resolve
  // the matching ADM-<id> from EMR admissions by admissionDate / invoiceNo before compiling.
  let targetEpisodeId: string | undefined = c.encounterId || undefined
  const isSyntheticEncounterId = Boolean(c.encounterId && /^ENC-/i.test(c.encounterId.trim()))
  if (isSyntheticEncounterId) {
    const invAdm = /INV-IP-(\d+)/i.exec(c.invoiceNo || "")?.[1]
    if (invAdm) {
      targetEpisodeId = `ADM-${invAdm}`
    } else if (emr?.admissions?.length) {
      const claimAdmitDay = (c.admissionDate || c.dateOfService || "").slice(0, 10)
      const matchedAdm =
        (claimAdmitDay && emr.admissions.find((a) => String(a.admission_date || "").slice(0, 10) === claimAdmitDay)) ||
        emr.admissions[0]
      if (matchedAdm?.id != null) {
        targetEpisodeId = `ADM-${matchedAdm.id}`
      }
    }
  }

  const data = compileDischargeSummary(`id:${patientKey}`, {
    episodeId: targetEpisodeId,
    scope: "stay",
    emr,
  })

  if (!data.episode) {
    throw new Error(
      `HospAI Clinical Summary is unavailable for patient ${c.patientName} (${patientKey}) and admission ${c.encounterId || "—"}.`,
    )
  }

  const isExplicitEpisodeId = Boolean(c.encounterId && /^(?:ADM|BED|ER|OP)-/i.test(c.encounterId.trim()))
  if (isExplicitEpisodeId && data.episode.id !== c.encounterId) {
    throw new Error(
      `HospAI admission mismatch: claim expects ${c.encounterId}, but HospAI Clinical Summaries resolved ${data.episode.id}.`,
    )
  }

  const narrative = recordBasedNarrative(data)
  const review = readStoredSummaryReview(c, data)

  const sourceRecordId = data.episode.id
  const contentHash = computeSourceHash({
    patientIds: data.patient.ids,
    patientName: data.patient.name,
    episode: data.episode,
    diagnoses: data.diagnoses,
    complaints: data.complaints,
    arrival: data.arrival,
    procedures: data.procedures,
    investigations: data.investigations,
    vitals: data.vitals,
    treatments: data.treatments,
    dischargeMedications: data.dischargeMedications,
    advice: data.advice,
    notes: data.notes,
    hospitalCourse: narrative.hospitalCourse,
    followUp: narrative.followUp,
    warningSigns: narrative.warningSigns,
    review,
  })

  return {
    data,
    narrative,
    review,
    sourceRecordId,
    contentHash,
  }
}

/**
 * Fetch the original finalized invoice and itemised line items directly from the Billing module
 * for the selected patient UHID and admission/encounter ID, and verify reconciliation.
 */
export function getBillingSourceSnapshot(
  c: ComprehensiveClaimRecord,
  overrideInvoiceNo?: string,
): BillingSourceSnapshot {
  const claims = BillingDatabase.getClaims()
  const norm = (s?: string) => (s || "").trim().toLowerCase()
  const patientMatches = (b: ClaimRecord) =>
    (!!c.patientId && norm(b.patientId) === norm(c.patientId)) ||
    (!!c.mrn && norm(b.mrn) === norm(c.mrn))

  const targetInvoice = overrideInvoiceNo || c.invoiceNo
  const bill =
    (c.billingClaimId ? claims.find((b) => b.id === c.billingClaimId) : undefined) ??
    (targetInvoice ? claims.find((b) => b.invoiceNo === targetInvoice && patientMatches(b)) : undefined) ??
    (c.encounterId ? claims.find((b) => b.encounterId === c.encounterId && patientMatches(b)) : undefined)

  if (!bill) {
    throw new Error(
      `Original finalized Billing invoice is unavailable for patient ${c.patientName} (${c.patientId || c.mrn || "—"}, admission ${c.encounterId || "—"}).`,
    )
  }

  if (c.encounterId && bill.encounterId && norm(bill.encounterId) !== norm(c.encounterId)) {
    throw new Error(
      `Billing admission mismatch: claim expects ${c.encounterId}, but Billing invoice ${bill.invoiceNo} belongs to ${bill.encounterId}.`,
    )
  }

  const invoiceNo = bill.invoiceNo || targetInvoice || ""
  if (!invoiceNo) {
    throw new Error(`Billing record ${bill.id} does not have an invoice number yet.`)
  }

  const items = bill.items || []
  if (items.length === 0) {
    throw new Error(`Original itemised bill is unavailable: Billing invoice ${invoiceNo} has no line items.`)
  }

  const itemsSum = items.reduce((s, it) => s + Number(it.total || 0), 0)
  const expectedTotal = itemsSum - Number(bill.discount || 0) + Number(bill.tax || 0)
  if (Math.round(expectedTotal * 100) !== Math.round(Number(bill.totalAmount || 0) * 100)) {
    throw new Error(
      `Billing reconciliation error on invoice ${invoiceNo}: itemised sum minus discount plus tax (₹${expectedTotal.toLocaleString("en-IN")}) does not match invoice total (₹${Number(bill.totalAmount || 0).toLocaleString("en-IN")}).`,
    )
  }

  const sourceRecordId = bill.id
  const finalBillHash = computeSourceHash({
    invoiceNo,
    totalAmount: Number(bill.totalAmount || 0),
    discount: Number(bill.discount || 0),
    tax: Number(bill.tax || 0),
  })

  const itemisedBillHash = computeSourceHash({
    invoiceNo,
    items: items.map((it) => ({
      description: it.description,
      category: it.category,
      cptCode: it.cptCode,
      quantity: Number(it.quantity || 1),
      unitPrice: Number(it.unitPrice || 0),
      total: Number(it.total || 0),
    })),
    totalAmount: Number(bill.totalAmount || 0),
  })

  return {
    bill,
    invoiceNo,
    sourceRecordId,
    finalBillHash,
    itemisedBillHash,
  }
}

/**
 * Async Billing source lookup: checks local BillingDatabase first, then falls back
 * read-only to GET /api/billing/umr-ledger/<patientId> for backend-persisted invoices.
 */
export async function fetchBillingSourceSnapshot(
  c: ComprehensiveClaimRecord,
  overrideInvoiceNo?: string,
): Promise<BillingSourceSnapshot> {
  try {
    return getBillingSourceSnapshot(c, overrideInvoiceNo)
  } catch (localErr) {
    const patientKey = c.patientId || c.mrn || ""
    if (!patientKey || typeof fetch === "undefined") throw localErr

    let ledgerData: any = null
    try {
      const res = await fetch(`${API_BASE}/api/billing/umr-ledger/${encodeURIComponent(patientKey)}`, {
        credentials: "include",
        headers: { "X-Hospital-Code": getHospitalCode() },
      })
      if (res.ok) ledgerData = await res.json()
    } catch {
      ledgerData = null
    }

    const invoices: any[] = Array.isArray(ledgerData?.invoices) ? ledgerData.invoices : []
    const targetInv = overrideInvoiceNo || c.invoiceNo
    const matched =
      (targetInv ? invoices.find((inv) => inv.invoice_no === targetInv) : undefined) ??
      (c.encounterId
        ? invoices.find((inv) => inv.encounter_id != null && String(inv.encounter_id) === String(c.encounterId).replace(/^ADM-/i, ""))
        : undefined) ??
      invoices.find((inv) => String(inv.module || "").toUpperCase() === "IP") ??
      invoices[0]

    if (!matched) {
      throw localErr
    }

    const totalAmount = Number(matched.total_amount || 0)
    const discount = Number(matched.discount || 0)
    const tax = Number(matched.tax || 0)
    const rawItems: any[] = Array.isArray(matched.items) ? matched.items : []
    const items =
      rawItems.length > 0
        ? rawItems.map((it: any, idx: number) => ({
            id: String(it.id ?? `ITEM-${idx + 1}`),
            description: String(it.description || it.category || "Hospital Service"),
            category: String(it.category || matched.module || "Hospital"),
            cptCode: it.cpt_code || undefined,
            quantity: Number(it.quantity || 1),
            unitPrice: Number(it.unit_price || it.total || 0),
            total: Number(it.total || 0),
            insuranceCovered: Number(it.insurance_covered || 0),
            patientPayable: Number(it.patient_payable ?? it.total ?? 0),
          }))
        : totalAmount > 0
          ? [
              {
                id: `INV-SUMMARY-${matched.id || matched.invoice_no}`,
                description: `Inpatient Charges (${matched.invoice_no})`,
                category: String(matched.module === "IP" ? "Room / Bed Charges" : matched.module || "Hospital"),
                quantity: 1,
                unitPrice: totalAmount,
                total: totalAmount,
                insuranceCovered: 0,
                patientPayable: totalAmount,
              },
            ]
          : []

    if (items.length === 0) {
      throw localErr
    }
    const itemsSum = items.reduce((s: number, it: { total: number }) => s + it.total, 0)
    const expectedTotal = itemsSum - discount + tax
    if (Math.round(expectedTotal * 100) !== Math.round(totalAmount * 100)) {
      throw new Error(
        `Billing reconciliation error on invoice ${matched.invoice_no}: itemised sum minus discount plus tax (₹${expectedTotal.toLocaleString("en-IN")}) does not match invoice total (₹${totalAmount.toLocaleString("en-IN")}).`,
      )
    }

    const bill: ClaimRecord = {
      id: String(matched.id || matched.invoice_no),
      invoiceNo: String(matched.invoice_no),
      patientId: patientKey,
      patientName: c.patientName,
      mrn: c.mrn || patientKey,
      age: c.age,
      gender: (c.gender as ClaimRecord["gender"]) || "Other",
      phone: c.phone || "",
      encounterId: c.encounterId,
      department: (matched.module === "IP" ? "Inpatient" : matched.module || "Inpatient") as ClaimRecord["department"],
      attendingDoctor: matched.doctor_name || c.attendingDoctor || "",
      dateOfService: String(matched.created_at || c.admissionDate || c.dateOfService),
      insuranceProvider: c.policy.insurerName,
      policyNumber: c.policy.policyNumber,
      status: Number(matched.due_amount || 0) <= 0 ? "Paid" : "In Review",
      totalAmount,
      discount,
      tax,
      amountPaid: Number(matched.paid_amount || 0),
      balanceDue: Number(matched.due_amount || 0),
      patientPortion: Number(matched.due_amount || 0),
      items,
      payments: [],
      createdAt: String(matched.created_at || c.createdAt),
      updatedAt: String(matched.created_at || c.updatedAt),
    }

    const sourceRecordId = bill.id
    const finalBillHash = computeSourceHash({
      invoiceNo: bill.invoiceNo,
      totalAmount: Number(bill.totalAmount || 0),
      discount: Number(bill.discount || 0),
      tax: Number(bill.tax || 0),
    })
    const itemisedBillHash = computeSourceHash({
      invoiceNo: bill.invoiceNo,
      items: items.map((it: any) => ({
        description: it.description,
        category: it.category,
        cptCode: it.cptCode,
        quantity: Number(it.quantity || 1),
        unitPrice: Number(it.unitPrice || 0),
        total: Number(it.total || 0),
      })),
      totalAmount: Number(bill.totalAmount || 0),
    })

    return {
      bill,
      invoiceNo: bill.invoiceNo,
      sourceRecordId,
      finalBillHash,
      itemisedBillHash,
    }
  }
}
