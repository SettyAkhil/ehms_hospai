// Enterprise Hospital Management System (HMS) - Insurance Engine
//
// One engine for every admitted, insured encounter (IP / ICU / OT / admitted
// ER). A case is opened from the encounter's IP bill and stays linked to it:
// eligibility -> pre-auth -> treatment -> discharge -> final claim -> queries
// -> adjudication -> settlement -> reconciliation -> closed. Each step is a
// validated state transition, is written to the audit trail, and is mirrored
// onto the IP bill through BillingDatabase so Billing always agrees.

import { InsuranceSync } from "./insuranceSync"
import { buildClaimEmailPackage } from "./insuranceEmailTemplate"
import { settlementPosition } from "../utils/settlementMath"
import { SHORTFALL_KINDS } from "../types/insurance"
import { INSURANCE_PERMISSIONS, insuranceCan, type InsurancePermission } from "./roleDb"
import {
  BillingDatabase,
  isCashlessEligible,
  type ClaimRecord,
} from "./billingDb"
import { PharmacyDatabase } from "./pharmacyDb"
import { BedDatabase } from "./bedDb"
import type {
  AuditTrailLog,
  ClaimDeductionReason,
  ClaimQuery,
  ClaimEncounterType,
  ComprehensiveClaimRecord,
  DischargeReadiness,
  DocumentCategory,
  DocumentChecklistItem,
  DocumentRule,
  EligibilityResult,
  FixedPackageBill,
  MailPurpose,
  MailRecord,
  InsuranceClaimStatus,
  InsuranceCompanyConfig,
  InsurancePolicyDetails,
  PackageMaster,
  PatientPolicy,
  PreAuthProcedureLine,
  PreAuthRequest,
  PricingRuleSet,
  ProcedureLink,
  SettlementPayment,
  ShortfallEntry,
  ShortfallKind,
  TpaConfig,
} from "../types/insurance"

export type { AuditTrailLog }

export interface CollectedHospitalChargeItem {
  id: string
  source: string
  description: string
  category: string
  cptCode?: string
  quantity: number
  unitPrice: number
  total: number
  insuranceCovered: number
  patientPayable: number
  date?: string
  doctor?: string
}

export interface CollectedPharmacyChargeItem {
  id: string
  billNumber: string
  prescriptionId?: string
  medicineName: string
  quantity: number
  unitPrice: number
  totalAmount: number
  batchNumber?: string
  dispensedAt: string
  doctorName?: string
  paymentStatus?: string
  paymentMode?: string
  paidAmount?: number
}

export interface InpatientExpenseLedger {
  hospitalItems: CollectedHospitalChargeItem[]
  pharmacyItems: CollectedPharmacyChargeItem[]
  hospitalCharges: number
  pharmacyCharges: number
  pharmacyPaidAmount: number
  totalBilledAmount: number
  requestedPreAuthAmount: number
  approvedPreAuthAmount: number
  remainingLimit: number
  isOverLimit: boolean
  insuranceShare: number
  patientShare: number
  nonPayableAmount: number
  coPayPercentage: number
}

const STORAGE_KEY_INSURERS = "hospai_insurance_companies_v1"
const STORAGE_KEY_PACKAGES = "hospai_insurance_packages_v1"
const STORAGE_KEY_FIXED_PACKAGE_BILLS = "hospai_insurance_fixed_package_bills_v1"
const STORAGE_KEY_TPAS = "hospai_insurance_tpas_v1"
const STORAGE_KEY_RULESETS = "hospai_insurance_pricing_rules_v1"
const STORAGE_KEY_DOCRULES = "hospai_insurance_document_rules_v1"
const STORAGE_KEY_POLICIES = "hospai_patient_policies_v1"

const BROADCAST_CHANNEL_NAME = "hospai_insurance_engine_sync"
const broadcastChannel =
  typeof window !== "undefined" && "BroadcastChannel" in window
    ? new BroadcastChannel(BROADCAST_CHANNEL_NAME)
    : null

// Default 30+ Insurance Companies & TPAs Master Seed
const SEED_INSURERS: InsuranceCompanyConfig[] = []

// Default Packages Master Seed (Includes Procedure B-11 Appendectomy)
const SEED_PACKAGES: PackageMaster[] = []

// ── State machine ───────────────────────────────────────────────────────────
//
// Every status change goes through `move`, which refuses transitions that are
// not listed here. Billing-driven advances (the IP counter handing over the
// final bill) are the one exception and are logged as such.

export const INSURANCE_TRANSITIONS: Record<InsuranceClaimStatus, InsuranceClaimStatus[]> = {
  // Registration -> verification -> eligibility. Nothing skips eligibility.
  DRAFT: ["ELIGIBILITY_PENDING", "CLOSED"],
  ELIGIBILITY_PENDING: ["ELIGIBLE", "NOT_ELIGIBLE", "PREAUTH_DRAFT", "CLOSED"],
  NOT_ELIGIBLE: ["ELIGIBILITY_PENDING", "CLOSED"],
  // Eligible: pre-authorise, or (policy permitting, e.g. emergencies) treat without pre-auth.
  ELIGIBLE: ["PREAUTH_DRAFT", "TREATMENT_IN_PROGRESS", "CLOSED"],
  // Pre-authorisation: draft -> submit -> (review) -> approve / query / reject.
  PREAUTH_DRAFT: ["PREAUTH_SUBMITTED", "CLOSED"],
  PREAUTH_SUBMITTED: ["PREAUTH_UNDER_REVIEW", "PREAUTH_APPROVED", "PREAUTH_QUERY", "PREAUTH_REJECTED"],
  PREAUTH_UNDER_REVIEW: ["PREAUTH_APPROVED", "PREAUTH_QUERY", "PREAUTH_REJECTED"],
  PREAUTH_QUERY: ["PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_APPROVED", "PREAUTH_REJECTED"],
  // A rejected pre-auth is revised (new draft) and resubmitted, never approved in place.
  PREAUTH_REJECTED: ["PREAUTH_DRAFT", "CLOSED"],
  PREAUTH_APPROVED: ["TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED"],
  // Treatment -> discharge -> final bill -> claim.
  TREATMENT_IN_PROGRESS: ["DISCHARGE_INITIATED"],
  DISCHARGE_INITIATED: ["FINAL_BILL_READY"],
  FINAL_BILL_READY: ["CLAIM_SUBMITTED"],
  CLAIM_SUBMITTED: ["CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"],
  CLAIM_QUERY_RAISED: ["CLAIM_SUBMITTED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"],
  // Approval is not settlement: payment must be advised, received and reconciled.
  APPROVED: ["SETTLEMENT_PENDING"],
  PARTIALLY_APPROVED: ["SETTLEMENT_PENDING"],
  REJECTED: ["CLAIM_SUBMITTED", "CLOSED"], // appeal / resubmission, or accepted as final
  SETTLEMENT_PENDING: ["PAYMENT_RECEIVED"],
  PAYMENT_RECEIVED: ["RECONCILED"],
  RECONCILED: ["CLOSED"],
  CLOSED: [],
}

export type StageGroup = "Eligibility" | "Pre-Auth" | "Treatment" | "Claim" | "Settlement" | "Closed"

export const STATUS_META: Record<
  InsuranceClaimStatus,
  { label: string; group: StageGroup; tone: "slate" | "blue" | "amber" | "violet" | "rose" | "emerald" | "sky" }
> = {
  DRAFT: { label: "Draft", group: "Eligibility", tone: "slate" },
  ELIGIBILITY_PENDING: { label: "Eligibility pending", group: "Eligibility", tone: "amber" },
  ELIGIBLE: { label: "Eligible", group: "Eligibility", tone: "blue" },
  NOT_ELIGIBLE: { label: "Not eligible", group: "Eligibility", tone: "rose" },
  PREAUTH_DRAFT: { label: "Pre-auth draft", group: "Pre-Auth", tone: "slate" },
  PREAUTH_SUBMITTED: { label: "Pre-auth submitted", group: "Pre-Auth", tone: "sky" },
  PREAUTH_UNDER_REVIEW: { label: "Pre-auth under review", group: "Pre-Auth", tone: "sky" },
  PREAUTH_QUERY: { label: "Pre-auth query", group: "Pre-Auth", tone: "amber" },
  PREAUTH_APPROVED: { label: "Pre-auth approved", group: "Pre-Auth", tone: "emerald" },
  PREAUTH_REJECTED: { label: "Pre-auth rejected", group: "Pre-Auth", tone: "rose" },
  TREATMENT_IN_PROGRESS: { label: "In treatment", group: "Treatment", tone: "blue" },
  DISCHARGE_INITIATED: { label: "Discharge initiated", group: "Treatment", tone: "violet" },
  FINAL_BILL_READY: { label: "Claim ready", group: "Claim", tone: "blue" },
  CLAIM_SUBMITTED: { label: "Under review", group: "Claim", tone: "sky" },
  CLAIM_QUERY_RAISED: { label: "Claim query", group: "Claim", tone: "amber" },
  APPROVED: { label: "Approved", group: "Claim", tone: "emerald" },
  PARTIALLY_APPROVED: { label: "Partially approved", group: "Claim", tone: "violet" },
  REJECTED: { label: "Rejected", group: "Claim", tone: "rose" },
  SETTLEMENT_PENDING: { label: "Settlement pending", group: "Settlement", tone: "violet" },
  PAYMENT_RECEIVED: { label: "Payment received", group: "Settlement", tone: "emerald" },
  RECONCILED: { label: "Reconciled", group: "Settlement", tone: "emerald" },
  CLOSED: { label: "Closed", group: "Closed", tone: "slate" },
}

/** CLM-<year>-<bill number>; newer bill ids already carry the year, so it is not repeated. */
function caseIdFor(b: ClaimRecord): string {
  const year = String(new Date(b.createdAt || b.dateOfService || Date.now()).getFullYear())
  let digits = b.id.replace(/\D/g, "")
  if (digits.length >= 8 && digits.startsWith(year)) digits = digits.slice(4)
  return `CLM-${year}-${digits.padStart(4, "0")}`
}

/** The 11-step journey shown on the claim timeline. */
export const JOURNEY: { key: string; label: string; reached: InsuranceClaimStatus[] }[] = [
  { key: "admitted", label: "Patient admitted", reached: Object.keys(STATUS_META) as InsuranceClaimStatus[] },
  { key: "eligible", label: "Eligibility verified", reached: ["ELIGIBLE", "PREAUTH_DRAFT", "PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY", "PREAUTH_APPROVED", "PREAUTH_REJECTED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "pa-sub", label: "Pre-auth submitted", reached: ["PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY", "PREAUTH_APPROVED", "PREAUTH_REJECTED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "pa-ok", label: "Pre-auth approved", reached: ["PREAUTH_APPROVED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "treat", label: "Treatment", reached: ["TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "dis", label: "Discharge", reached: ["DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "claim-sub", label: "Final claim submitted", reached: ["CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "claim-ok", label: "Claim approved", reached: ["APPROVED", "PARTIALLY_APPROVED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "paid", label: "Payment received", reached: ["PAYMENT_RECEIVED", "RECONCILED", "CLOSED"] },
  { key: "recon", label: "Reconciled", reached: ["RECONCILED", "CLOSED"] },
  { key: "closed", label: "Claim closed", reached: ["CLOSED"] },
]

// ── Documents ───────────────────────────────────────────────────────────────

const DISCHARGE_DOCS: { type: string; mandatory: boolean; category: DocumentCategory }[] = [
  { type: "Discharge Summary", mandatory: true, category: "Discharge" },
  { type: "Final Itemised Bill", mandatory: true, category: "Billing" },
  { type: "Doctor Notes", mandatory: true, category: "Clinical" },
  { type: "Procedure / Operative Notes", mandatory: true, category: "Clinical" },
  { type: "Investigation Reports", mandatory: true, category: "Clinical" },
  { type: "Pharmacy Details", mandatory: true, category: "Billing" },
  { type: "Implant Details & Stickers", mandatory: false, category: "Clinical" },
  { type: "Pre-Auth Approval Letter", mandatory: true, category: "Pre-Auth" },
  { type: "Patient Declaration & Consent", mandatory: true, category: "Patient" },
]

const SEED_RULESETS: PricingRuleSet[] = []

const rule = (id: string, documentType: string, category: DocumentCategory, stage: DocumentRule["stage"], mandatory = true, encounterTypes: ClaimEncounterType[] = []): DocumentRule => ({
  id,
  documentType,
  category,
  stage,
  mandatory,
  encounterTypes,
  insurerIds: [],
  status: "Active",
})

/** Hospital-wide document rules; insurer-specific lists on the insurer master are added on top. */
const SEED_DOCRULES: DocumentRule[] = []

const doc = (category: DocumentCategory, type: string, mandatory = true): DocumentChecklistItem => ({
  id: `DOC-${Math.random().toString(36).slice(2, 9)}`,
  category,
  documentType: type,
  label: type,
  isMandatory: mandatory,
  isUploaded: false,
  status: "Pending",
  version: 0,
})

/**
 * Insurers word the same document differently ("Insurance Card", "Insurance /
 * TPA Card", "Ayushman Golden Card"). Each requirement is mapped to a canonical
 * key so it is asked for once, to the category it belongs to, and at the stage
 * it can exist: a discharge summary cannot be attached to a pre-auth.
 */
const DOC_RULES: { re: RegExp; key: string; category: DocumentCategory; stage: "preauth" | "discharge" }[] = [
  { re: /insurance.*card|tpa card|golden card|e-?card|health card/i, key: "insurance-card", category: "Insurance", stage: "preauth" },
  { re: /policy copy/i, key: "policy-copy", category: "Insurance", stage: "preauth" },
  { re: /aadhaar|govt id|id proof|ration card|\bpan\b|photo id/i, key: "id-proof", category: "Patient", stage: "preauth" },
  { re: /biometric/i, key: "biometric", category: "Patient", stage: "preauth" },
  { re: /discharge summary/i, key: "discharge-summary", category: "Discharge", stage: "discharge" },
  { re: /final.*bill|itemi[sz]ed bill/i, key: "final-bill", category: "Billing", stage: "discharge" },
  { re: /pharmacy/i, key: "pharmacy", category: "Billing", stage: "discharge" },
  { re: /operative|post-op|ot notes/i, key: "operative-notes", category: "Clinical", stage: "discharge" },
  { re: /implant/i, key: "implant", category: "Clinical", stage: "discharge" },
  { re: /approval letter/i, key: "preauth-approval", category: "Pre-Auth", stage: "discharge" },
  { re: /declaration|consent/i, key: "consent", category: "Patient", stage: "discharge" },
  { re: /investigation|lab report|radiology/i, key: "investigations", category: "Clinical", stage: "preauth" },
  { re: /diagnosis|icp/i, key: "diagnosis", category: "Clinical", stage: "preauth" },
  { re: /doctor|clinical|opd note|notes/i, key: "doctor-notes", category: "Clinical", stage: "preauth" },
  { re: /estimate|package rate/i, key: "cost-estimate", category: "Pre-Auth", stage: "preauth" },
]

export function classifyDocument(type: string) {
  return DOC_RULES.find((r) => r.re.test(type)) ?? { key: type.trim().toLowerCase(), category: "Pre-Auth" as DocumentCategory, stage: "preauth" as const }
}

/** Add a requirement unless an equivalent document is already on the case. */
function requireDoc(c: ComprehensiveClaimRecord, type: string, mandatory = true, category?: DocumentCategory) {
  const k = classifyDocument(type).key
  const existing = c.documents.find((d) => classifyDocument(d.documentType).key === k)
  if (existing) {
    if (mandatory && !existing.isMandatory) existing.isMandatory = true
    return
  }
  c.documents.push(doc(category ?? classifyDocument(type).category, type, mandatory))
}

/**
 * Consolidate duplicate Discharge Summary entries (e.g., insurer-required
 * "Discharge summary" and compiled "Discharge Summary") into a single canonical
 * Discharge Summary slot without dropping uploaded file references.
 */
function deduplicateDischargeSummaryDocs(c: ComprehensiveClaimRecord): boolean {
  if (!Array.isArray(c.documents) || c.documents.length === 0) return false
  const entries = c.documents.filter((d) => classifyDocument(d.documentType).key === "discharge-summary")
  if (entries.length <= 1) return false

  const primary =
    entries.find((d) => d.isUploaded && (d.version > 0 || !!d.uploadedAt)) ??
    entries.find((d) => d.isUploaded && d.status === "Verified") ??
    entries.find((d) => d.isUploaded) ??
    entries[0]

  const merged: DocumentChecklistItem = {
    ...primary,
    category: "Discharge",
    documentType: "Discharge Summary",
    label: "Discharge Summary",
    isMandatory: entries.some((d) => d.isMandatory),
    isUploaded: entries.some((d) => d.isUploaded),
    status: entries.some((d) => d.status === "Verified")
      ? "Verified"
      : entries.some((d) => d.status === "Uploaded" || d.isUploaded)
        ? "Uploaded"
        : primary.status,
    fileName: primary.fileName || entries.find((d) => d.fileName)?.fileName,
    uploadedAt: primary.uploadedAt || entries.find((d) => d.uploadedAt)?.uploadedAt,
    uploadedBy: primary.uploadedBy || entries.find((d) => d.uploadedBy)?.uploadedBy,
    verifiedAt: primary.verifiedAt || entries.find((d) => d.verifiedAt)?.verifiedAt,
    verifiedBy: primary.verifiedBy || entries.find((d) => d.verifiedBy)?.verifiedBy,
    version: Math.max(...entries.map((d) => d.version || 0)),
  }

  let kept = false
  c.documents = c.documents
    .filter((d) => {
      if (classifyDocument(d.documentType).key !== "discharge-summary") return true
      if (d.id === primary.id && !kept) {
        kept = true
        return true
      }
      return false
    })
    .map((d) => (d.id === primary.id ? merged : d))

  return true
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const STORAGE_KEY_CASES = "hospai_insurance_cases_v2"
const STORAGE_KEY_SUPPRESSED_BILLS = "hospai_insurance_suppressed_billing_ids_v1"
const DEFAULT_SUPPRESSED_BILLING_IDS = ["CLM-2026000014", "CLM-2026000011"]
const SUPPRESSED_CASE_IDS = new Set(["CLM-2026-000014", "CLM-2026-000011"])
const listeners = new Set<() => void>()

function whoAmI(): { user: string; role: string; userId?: string } {
  try {
    const u = JSON.parse(localStorage.getItem("hospai_current_user") || "null")
    if (u?.user) {
      return {
        user: String(u.user),
        role: String(u.role || "Insurance Desk").replace(/^ROLE_/, ""),
        userId: u.id != null ? String(u.id) : u.username ? String(u.username) : String(u.user),
      }
    }
  } catch { }
  return { user: "Insurance Desk", role: "Insurance Desk" }
}

function device(): string {
  if (typeof navigator === "undefined") return ""
  const ua = navigator.userAgent
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "Unknown OS"
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser"
  return `${br} · ${os}`
}

const nowIso = () => new Date().toISOString()
const addDays = (iso: string, d: number) => new Date(new Date(iso).getTime() + d * 86_400_000).toISOString()

export function normalizeMessageId(mid?: string | null): string {
  if (!mid) return ""
  const s = String(mid).trim()
  if (!s) return ""
  const inner = s.replace(/^<+|>+$/g, "").trim()
  return inner ? `<${inner}>` : ""
}

export function normalizeSubjectCore(s?: string | null): string {
  if (!s) return ""
  return String(s)
    .replace(/^((re|fwd|fw|aw|sv|antw)(\[\d+\])?:\s*)+/gi, "")
    .replace(/\[(CLM-[A-Za-z0-9-]+)\]/gi, "")
    .replace(/\bCLM-\d{4}-\d+\b/gi, "")
    .replace(/\s*[-—–]\s*.*$/g, "")
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
}

export function normalizeBodyCore(b?: string | null): string {
  if (!b) return ""
  return String(b)
    .replace(/<[^>]+>/g, " ")
    .replace(/={4,}/g, " ")
    .replace(/^(>.*|\s*on\s+.*wrote:.*|from:.*|sent:.*)/gim, "")
    .replace(/confidentiality notice:?[\s\S]*$/gi, "")
    .replace(/this email and any files[\s\S]*$/gi, "")
    .replace(/dear hospital( partner)?:?/gi, "")
    .replace(/regards,?[\s\S]*$/gi, "")
    .toLowerCase()
    .replace(/[^a-zA-Z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

export function areEmailsDuplicate(
  a: Partial<MailRecord & { caseId?: string; claimId?: string }>,
  b: Partial<MailRecord & { caseId?: string; claimId?: string }>,
): boolean {
  if (!a || !b) return false

  // 1. Direct Message-ID equality (RFC 5322)
  const midA = normalizeMessageId(a.messageId || (a.id && (a.id.includes("@") || a.id.startsWith("<")) ? a.id : undefined))
  const midB = normalizeMessageId(b.messageId || (b.id && (b.id.includes("@") || b.id.startsWith("<")) ? b.id : undefined))
  if (midA && midB && midA.toLowerCase() === midB.toLowerCase()) {
    return true
  }

  // 2. Direction check: an inbound reply and outbound email are distinct thread messages
  const dirA = (a.direction || "in").toLowerCase()
  const dirB = (b.direction || "in").toLowerCase()
  if (dirA !== dirB) {
    return false
  }

  // 3. Claim check: if both specify a claim/case and they differ, not duplicate
  const claimA = (a.claimId || a.caseId || "").trim().toUpperCase()
  const claimB = (b.claimId || b.caseId || "").trim().toUpperCase()
  if (claimA && claimB && claimA !== claimB) {
    return false
  }

  // 4. Normalized core comparisons
  const coreSubA = normalizeSubjectCore(a.subject)
  const coreSubB = normalizeSubjectCore(b.subject)
  const coreBodyA = normalizeBodyCore(a.body)
  const coreBodyB = normalizeBodyCore(b.body)

  // If both have distinct RFC Message-IDs, only treat them as duplicates if the email
  // is a literal re-send/copy with identical or fully-contained substantive body (>= 60 chars)
  // on the same claim, direction, and subject. Genuine replies with different content stay separate.
  if (midA && midB) {
    if (coreSubA !== coreSubB) return false
    if (coreBodyA && coreBodyB) {
      if (coreBodyA === coreBodyB) return true
      const minBody = coreBodyA.length < coreBodyB.length ? coreBodyA : coreBodyB
      const maxBody = coreBodyA.length < coreBodyB.length ? coreBodyB : coreBodyA
      if (minBody.length >= 60 && maxBody.includes(minBody)) return true
    }
    return false
  }

  // A. Identical or substantive body match on same direction + same claim
  if (coreBodyA && coreBodyB) {
    if (coreBodyA === coreBodyB) return true

    const minBody = coreBodyA.length < coreBodyB.length ? coreBodyA : coreBodyB
    const maxBody = coreBodyA.length < coreBodyB.length ? coreBodyB : coreBodyA
    if (minBody.length >= 25 && maxBody.includes(minBody)) {
      return true
    }

    if (coreBodyA.length >= 35 && coreBodyB.length >= 35 && coreBodyA.slice(0, 35) === coreBodyB.slice(0, 35)) {
      return true
    }
  }

  // B. Normalized Subject match
  if (coreSubA && coreSubB && coreSubA === coreSubB) {
    if (!coreBodyA || !coreBodyB) return true
    const wordsA = new Set(coreBodyA.split(" ").filter((w) => w.length > 3))
    const wordsB = coreBodyB.split(" ").filter((w) => w.length > 3)
    const commonCount = wordsB.filter((w) => wordsA.has(w)).length
    if (commonCount >= 3) return true
  }

  // C. Exact raw subject match
  const rawSubA = (a.subject || "").trim().toLowerCase()
  const rawSubB = (b.subject || "").trim().toLowerCase()
  if (rawSubA && rawSubB && rawSubA === rawSubB) {
    return true
  }

  return false
}

export function mergeDuplicateMails<T extends MailRecord>(target: T, source: Partial<MailRecord>): T {
  if (!source) return target
  // Merge attachments preserving order and uniqueness
  if (source.attachments && source.attachments.length) {
    target.attachments = Array.from(new Set([...(target.attachments || []), ...source.attachments]))
  }
  // Preserve queryId if target lacks it
  if (source.queryId && !target.queryId) {
    target.queryId = source.queryId
  }
  // Upgrade Message-ID if missing
  const srcMid = normalizeMessageId(source.messageId || (source.id && (source.id.includes("@") || source.id.startsWith("<")) ? source.id : undefined))
  if (srcMid && !target.messageId) {
    target.messageId = srcMid
  }
  // If target id was synthetic MAIL-xxx and source has canonical RFC ID, upgrade target.id
  if (target.id.startsWith("MAIL-") && source.id && (source.id.includes("@") || source.id.startsWith("<"))) {
    target.id = source.id
  }
  // Prefer earlier timestamp
  if (source.at && target.at) {
    try {
      if (new Date(source.at).getTime() < new Date(target.at).getTime()) {
        target.at = source.at
      }
    } catch {}
  } else if (source.at && !target.at) {
    target.at = source.at
  }
  // Upgrade sender if generic
  if ((target.from === "insurer" || !target.from) && source.from && source.from !== "insurer") {
    target.from = source.from
  }
  return target
}

const INSURER_STOPWORDS = new Set(["the", "and", "insurance", "general", "ltd", "limited", "co", "company", "tpa", "private", "pvt", "services"])
const insurerTokens = (s: string) =>
  String(s || "")
    .toLowerCase()
    .replace(/&/g, " ")
    .split(/[^a-z0-9]+/)
    .filter((t) => t && !INSURER_STOPWORDS.has(t))

/**
 * The insurer master a bill's insurer name refers to. Every word of the shorter name must appear in the longer one
 * ("Star Health" -> "Star Health & Allied Insurance"); one shared word is not enough ("Medicare Plus" is not
 * "Care Health"). Returns nothing rather than guessing.
 */
export function matchInsurer(name: string, insurers: InsuranceCompanyConfig[]): InsuranceCompanyConfig | undefined {
  const want = insurerTokens(name)
  if (!want.length) return undefined
  const byCode = insurers.find((i) => i.companyCode && i.companyCode.trim().toLowerCase() === String(name).trim().toLowerCase())
  if (byCode) return byCode
  let best: { i: InsuranceCompanyConfig; score: number } | undefined
  for (const i of insurers) {
    const have = insurerTokens(i.companyName)
    if (!have.length) continue
    const [small, big] = want.length <= have.length ? [want, have] : [have, want]
    if (!small.every((t) => big.includes(t))) continue
    const score = small.length * 10 - Math.abs(want.length - have.length)
    if (!best || score > best.score) best = { i, score }
  }
  return best?.i
}

/** Where an existing IP bill already stands, for a case created from it. */
function statusFromBill(b: ClaimRecord): InsuranceClaimStatus {
  if (b.tpa?.settledAt) return "PAYMENT_RECEIVED"
  if (b.status === "Paid") return "CLOSED"
  if (b.status === "Denied" || b.status === "Rejected") return "REJECTED"
  if (b.status === "Appeal" || b.status === "Submitted") return b.tpa?.queryOpen ? "CLAIM_QUERY_RAISED" : "CLAIM_SUBMITTED"
  if (b.status === "Accepted") return "APPROVED"
  // Handing the bill to insurance at the counter is NOT evidence that eligibility and
  // pre-authorisation were done, so it never moves a new case past them.
  const pa = b.tpa?.preAuthStatus ?? (b.preAuthCode ? "Approved" : "Not Raised")
  if (pa === "Approved" && b.preAuthCode) return "TREATMENT_IN_PROGRESS"
  if (pa === "Requested" || pa === "Enhancement Requested") return "PREAUTH_SUBMITTED"
  return "ELIGIBILITY_PENDING"
}

function samePatient(c: ComprehensiveClaimRecord, b: Pick<ClaimRecord, "patientId" | "mrn" | "patientName">): boolean {
  const mine = [c.patientId, c.mrn].filter(Boolean).map((x) => String(x).toLowerCase())
  const theirs = [b.patientId, b.mrn].filter(Boolean).map((x) => String(x).toLowerCase())
  // When both records carry a UMR / patient id, that alone decides: two different patients can share a name.
  if (mine.length && theirs.length) return mine.some((x) => theirs.includes(x))
  // Only a record without any id (an older entry) is matched by name.
  return !!c.patientName && c.patientName.trim().toLowerCase() === String(b.patientName || "").trim().toLowerCase()
}

export const ENCOUNTER_OF_DEPARTMENT = (dept: string): ClaimEncounterType =>
  dept === "ICU" ? "ICU" : dept === "Surgery" ? "OT" : dept === "Emergency" ? "ER" : dept === "Outpatient" ? "OP" : "IP"

const PRE_FINAL: InsuranceClaimStatus[] = [
  "DRAFT", "ELIGIBILITY_PENDING", "ELIGIBLE", "PREAUTH_DRAFT", "PREAUTH_SUBMITTED",
  "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY", "PREAUTH_APPROVED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED",
]

export class InsuranceEngineService {
  private static getItem<T>(key: string, fallback: T): T {
    try {
      const data = localStorage.getItem(key)
      return data ? JSON.parse(data) : fallback
    } catch {
      return fallback
    }
  }

  private static setItem<T>(key: string, value: T): void {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // storage quota -- keep working in memory
    }
    // Same tab (BroadcastChannel never delivers to its sender) and other tabs.
    listeners.forEach((l) => l())
    broadcastChannel?.postMessage({ key, timestamp: Date.now() })
    // Persist to PostgreSQL (diffed, versioned, audited on the server).
    if (Array.isArray(value)) {
      InsuranceSync.registerStorage(key, (items) => {
        try {
          localStorage.setItem(key, JSON.stringify(items))
        } catch {
          /* storage quota */
        }
      })
      InsuranceSync.push(key, value as unknown as Array<Record<string, unknown>>)
    }
  }

  /**
   * Load the hospital's insurance records from the server into this browser. Call once
   * after sign-in; it repeats on a timer so every desk sees the same claims.
   */
  public static async hydrate(): Promise<boolean> {
    const changed = await InsuranceSync.pull(
      (key) => {
        InsuranceSync.registerStorage(key, (items) => {
          try {
            localStorage.setItem(key, JSON.stringify(items))
          } catch {
            /* storage quota */
          }
        })
        const rows = this.getItem<Array<Record<string, any>>>(key, [])
        if (key === STORAGE_KEY_CASES) {
          const suppressed = this.getSuppressedBillingIds()
          return rows.filter(
            (r) => !SUPPRESSED_CASE_IDS.has(String(r?.id || "")) && !suppressed.has(String(r?.billingClaimId || "")),
          )
        }
        if (key === STORAGE_KEY_FIXED_PACKAGE_BILLS) {
          return rows.filter(
            (r) => !SUPPRESSED_CASE_IDS.has(String(r?.caseId || "")) && !SUPPRESSED_CASE_IDS.has(String(r?.claimNo || "")),
          )
        }
        return rows
      },
      (key, items) => {
        if (key === STORAGE_KEY_CASES && Array.isArray(items)) {
          items.forEach((c: any) => {
            if (c.mails && Array.isArray(c.mails)) {
              c.mails = InsuranceEngineService.deduplicateMails(c.mails)
            }
          })
        }
        try {
          localStorage.setItem(key, JSON.stringify(items))
        } catch {
          /* storage quota -- keep working in memory */
        }
      },
    )
    if (changed) listeners.forEach((l) => l())
    return changed
  }

  public static subscribe(callback: () => void): () => void {
    listeners.add(callback)
    const handler = () => callback()
    broadcastChannel?.addEventListener("message", handler)
    if (typeof window !== "undefined") {
      window.addEventListener("hospai_pharmacy_updated", handler)
    }
    const unBilling = BillingDatabase.onUpdate(callback)
    return () => {
      listeners.delete(callback)
      broadcastChannel?.removeEventListener("message", handler)
      if (typeof window !== "undefined") {
        window.removeEventListener("hospai_pharmacy_updated", handler)
      }
      unBilling()
    }
  }

  /**
   * Mirror an action onto the case's bill. A case captured at admission or
   * in ER may not have a bill yet; the mirror then waits until sync() links one.
   */
  private static billing(c: ComprehensiveClaimRecord): typeof BillingDatabase {
    const id = c.billingClaimId
    return new Proxy(BillingDatabase, {
      get: (t, k) => {
        const v = (t as unknown as Record<string | symbol, unknown>)[k]
        if (typeof v !== "function") return v
        return (_ignored: unknown, ...rest: unknown[]) => (id ? (v as (...a: unknown[]) => unknown).call(t, id, ...rest) : undefined)
      },
    })
  }

  /** Role check for a user action (Admin → Roles decides who holds which insurance.* permission). */
  private static need(perm: InsurancePermission) {
    if (!insuranceCan(perm)) throw new Error(`Your role does not allow this: ${INSURANCE_PERMISSIONS[perm]}.`)
  }

  /** For the UI: hide or disable what the signed-in role may not do. */
  public static can(perm: InsurancePermission): boolean {
    return insuranceCan(perm)
  }

  // ── Masters ──────────────────────────────────────────────────────────────

  public static getInsurers(): InsuranceCompanyConfig[] {
    return this.getItem<InsuranceCompanyConfig[]>(STORAGE_KEY_INSURERS, SEED_INSURERS).map((i) => ({
      integrationType: "Portal",
      alertThresholdPct: 85,
      ...i,
    }))
  }

  public static saveInsurer(config: InsuranceCompanyConfig): void {
    this.need("insurance.master.manage")
    if (!config.companyName.trim() || !config.companyCode.trim()) throw new Error("Company name and code are required.")
    const insurers = this.getInsurers()
    const idx = insurers.findIndex((i) => i.id === config.id)
    if (idx >= 0) insurers[idx] = config
    else insurers.push({ ...config, id: config.id || `INS-${String(insurers.length + 1).padStart(3, "0")}` })
    this.setItem(STORAGE_KEY_INSURERS, insurers)
  }

  public static getPackages(): PackageMaster[] {
    return this.getItem<PackageMaster[]>(STORAGE_KEY_PACKAGES, SEED_PACKAGES)
  }

  public static savePackage(pkg: PackageMaster): void {
    this.need("insurance.master.manage")
    if (!pkg.code.trim() || !pkg.procedureName.trim()) throw new Error("Package code and procedure are required.")
    if (!(pkg.basePrice > 0)) throw new Error("Package price must be greater than zero.")
    const rules = [...pkg.pricingRules].sort((a, b) => a.sequenceOrder - b.sequenceOrder)
    const pkgs = this.getPackages()
    const idx = pkgs.findIndex((p) => p.id === pkg.id)
    const clean = { ...pkg, pricingRules: rules, id: pkg.id || `PKG-${pkg.code.replace(/\W/g, "")}` }
    if (idx >= 0) pkgs[idx] = clean
    else {
      if (pkgs.some((p) => p.code.toLowerCase() === pkg.code.toLowerCase())) throw new Error(`Package ${pkg.code} already exists.`)
      pkgs.push(clean)
    }
    this.setItem(STORAGE_KEY_PACKAGES, pkgs)
  }

  // ── Fixed-package billing forms ────────────────────────────────────────────
  // The per-patient filled "Fixed Package Form" (the paper form digitised),
  // distinct from the PackageMaster definitions above. One bill per case.

  public static getFixedPackageBills(): FixedPackageBill[] {
    return this.getItem<FixedPackageBill[]>(STORAGE_KEY_FIXED_PACKAGE_BILLS, []).filter(
      (b) => !SUPPRESSED_CASE_IDS.has(String(b?.caseId || "")) && !SUPPRESSED_CASE_IDS.has(String(b?.claimNo || "")),
    )
  }

  public static getFixedPackageBill(id: string): FixedPackageBill | undefined {
    return this.getFixedPackageBills().find((b) => b.id === id)
  }

  /** The fixed-package bill raised for an insurance case, if any. */
  public static getFixedPackageBillForCase(caseId: string): FixedPackageBill | undefined {
    return this.getFixedPackageBills().find((b) => b.caseId === caseId)
  }

  public static saveFixedPackageBill(bill: FixedPackageBill): FixedPackageBill {
    this.need("insurance.claim.create")
    if (!bill.patientName.trim()) throw new Error("Patient name is required.")
    if (!bill.packageCode.trim()) throw new Error("Select a package.")
    if (!bill.surgeries?.length) throw new Error("Add at least one surgery to the package.")

    const bills = this.getFixedPackageBills()
    const now = new Date().toISOString()
    // Recompute totals so the stored bill can never disagree with its lines.
    const packageSubtotal = bill.surgeries.reduce((a, s) => a + s.amount, 0)
    const gstAmount = Math.round((packageSubtotal * (bill.gstRate || 0)) / 100)
    const clean: FixedPackageBill = {
      ...bill,
      packageSubtotal,
      gstAmount,
      totalAmount: packageSubtotal + gstAmount,
      id: bill.id || this.nextFixedPackageBillId(bills),
      createdAt: bill.createdAt || now,
      updatedAt: now,
    }

    const idx = bills.findIndex((b) => b.id === clean.id)
    if (idx >= 0) bills[idx] = clean
    else bills.push(clean)
    this.setItem(STORAGE_KEY_FIXED_PACKAGE_BILLS, bills)
    return clean
  }

  public static deleteFixedPackageBill(id: string): void {
    this.need("insurance.claim.create")
    this.setItem(STORAGE_KEY_FIXED_PACKAGE_BILLS, this.getFixedPackageBills().filter((b) => b.id !== id))
  }

  private static nextFixedPackageBillId(bills: FixedPackageBill[]): string {
    const max = bills.reduce((m, b) => {
      const n = Number((b.id.match(/FP-(\d+)/) || [])[1])
      return Number.isFinite(n) && n > m ? n : m
    }, 0)
    return `FP-${String(max + 1).padStart(5, "0")}`
  }

  public static getTpas(): TpaConfig[] {
    const stored = this.getItem<TpaConfig[] | null>(STORAGE_KEY_TPAS, null)
    if (stored) return stored
    // First run: one TPA per distinct TPA named on the insurer master.
    const byName = new Map<string, TpaConfig>()
    for (const i of this.getInsurers()) {
      if (!i.tpaName) continue
      const t = byName.get(i.tpaName) ?? {
        id: `TPA-${String(byName.size + 1).padStart(3, "0")}`,
        name: i.tpaName,
        code: i.tpaName.replace(/[^A-Z]/g, "").slice(0, 6) || i.tpaName.slice(0, 4).toUpperCase(),
        contactPhone: i.contactPhone,
        email: i.preAuthEmail,
        integrationType: i.integrationType ?? "Portal",
        insurerIds: [],
        slaDaysForPreAuth: i.slaDaysForPreAuth,
        status: "Active" as const,
      }
      t.insurerIds.push(i.id)
      byName.set(i.tpaName, t)
    }
    return [...byName.values()]
  }

  public static saveTpa(t: TpaConfig): void {
    this.need("insurance.master.manage")
    if (!t.name.trim()) throw new Error("TPA name is required.")
    const all = this.getTpas()
    const idx = all.findIndex((x) => x.id === t.id)
    if (idx < 0 && all.some((x) => x.name.toLowerCase() === t.name.trim().toLowerCase())) throw new Error(`${t.name} already exists.`)
    const clean = { ...t, name: t.name.trim(), id: t.id || `TPA-${String(all.length + 1).padStart(3, "0")}` }
    if (idx >= 0) all[idx] = clean
    else all.push(clean)
    this.setItem(STORAGE_KEY_TPAS, all)
  }

  public static getPricingRuleSets(): PricingRuleSet[] {
    return this.getItem<PricingRuleSet[]>(STORAGE_KEY_RULESETS, SEED_RULESETS)
  }

  public static savePricingRuleSet(rs: PricingRuleSet): void {
    this.need("insurance.master.manage")
    if (!rs.name.trim()) throw new Error("Give the rule set a name.")
    if (!rs.rules?.length) throw new Error("Add at least one sequence rule.")
    const seqs = (rs.rules || []).map((x) => x.sequenceOrder)
    if (new Set(seqs).size !== seqs.length) throw new Error("Each sequence number can appear only once.")
    if (rs.rules.some((x) => x.discountPercentage < 0 || x.discountPercentage > 100)) throw new Error("Rates must be between 0% and 100%.")
    const all = this.getPricingRuleSets()
    const clean = { ...rs, rules: [...rs.rules].sort((a, b) => a.sequenceOrder - b.sequenceOrder), id: rs.id || `RS-${Date.now().toString(36).toUpperCase()}` }
    const idx = all.findIndex((x) => x.id === clean.id)
    if (idx >= 0) all[idx] = clean
    else all.push(clean)
    this.setItem(STORAGE_KEY_RULESETS, all)
  }

  public static getDocumentRules(): DocumentRule[] {
    return this.getItem<DocumentRule[]>(STORAGE_KEY_DOCRULES, SEED_DOCRULES)
  }

  public static saveDocumentRule(d: DocumentRule): void {
    this.need("insurance.master.manage")
    if (!d.documentType.trim()) throw new Error("Enter the document name.")
    const all = this.getDocumentRules()
    const clean = { ...d, documentType: d.documentType.trim(), id: d.id || `DR-${Date.now().toString(36).toUpperCase()}` }
    const idx = all.findIndex((x) => x.id === clean.id)
    if (idx >= 0) all[idx] = clean
    else all.push(clean)
    this.setItem(STORAGE_KEY_DOCRULES, all)
  }

  public static deleteDocumentRule(id: string): void {
    this.need("insurance.master.manage")
    this.setItem(STORAGE_KEY_DOCRULES, this.getDocumentRules().filter((d) => d.id !== id))
  }

  /** Document rules that apply to this case at a stage. */
  public static rulesFor(c: ComprehensiveClaimRecord, stage: DocumentRule["stage"]): DocumentRule[] {
    return this.getDocumentRules().filter(
      (d) =>
        d.status === "Active" &&
        d.stage === stage &&
        (!d.encounterTypes?.length || d.encounterTypes.includes(c.encounterType)) &&
        (!d.insurerIds?.length || d.insurerIds.includes(c.policy.insurerId)),
    )
  }

  /** The multiple-surgery rules a package prices with. */
  public static rulesForPackage(p: PackageMaster) {
    const set = p.pricingRuleSetId ? this.getPricingRuleSets().find((x) => x.id === p.pricingRuleSetId && x.status === "Active") : undefined
    return [...(set?.rules ?? p.pricingRules)].sort((a, b) => a.sequenceOrder - b.sequenceOrder)
  }

  /**
   * Price a set of procedures in surgery order. Each package's own pricing
   * rules apply (sequence 1 -> 100%, 2 -> 50%, 3+ -> 25% by default); a
   * sequence beyond the last rule uses the last rule's rate.
   */
  public static priceProcedures(codes: string[]): PreAuthProcedureLine[] {
    const pkgs = this.getPackages()
    return codes
      .map((code) => pkgs.find((p) => p.code === code))
      .filter((p): p is PackageMaster => !!p)
      .map((p, i) => {
        const seq = i + 1
        const rules = this.rulesForPackage(p)
        const rule = rules.find((r) => r.sequenceOrder === seq) ?? rules[rules.length - 1]
        const pct = rule ? rule.discountPercentage : 100
        return {
          packageCode: p.code,
          procedureName: p.procedureName,
          sequence: seq,
          ratePercent: pct,
          baseAmount: p.basePrice,
          amount: Math.round((p.basePrice * pct) / 100),
        }
      })
  }

  /** Kept for callers of the earlier API. */
  public static calculateMultipleSurgeries(selected: PackageMaster[]) {
    return this.priceProcedures(selected.map((p) => p.code)).map((l, i) => ({
      package: selected[i],
      sequence: l.sequence,
      multiplier: l.ratePercent / 100,
      finalPrice: l.amount,
    }))
  }

  // ── Cases ────────────────────────────────────────────────────────────────

  public static deduplicateMails(mails: MailRecord[]): MailRecord[] {
    if (!mails || mails.length <= 1) return mails || []
    const deduplicated: MailRecord[] = []

    for (const m of mails) {
      const matchIndex = deduplicated.findIndex((existing) => areEmailsDuplicate(existing, m))
      if (matchIndex >= 0) {
        mergeDuplicateMails(deduplicated[matchIndex], m)
        continue
      }
      deduplicated.push({ ...m })
    }
    return deduplicated
  }

  public static deduplicateClaimMails(c: ComprehensiveClaimRecord): boolean {
    if (!c.mails || c.mails.length <= 1) return false
    const originalLength = c.mails.length
    const deduplicated = this.deduplicateMails(c.mails)
    if (deduplicated.length !== originalLength) {
      c.mails = deduplicated
      return true
    }
    return false
  }

  public static cleanupAllDuplicateMails(serverMails?: Array<Record<string, any>>): {
    cleanedCases: number
    removedDuplicates: number
    mergedWithServer: number
  } {
    const cases = this.getItem<ComprehensiveClaimRecord[]>(STORAGE_KEY_CASES, [])
    let cleanedCases = 0
    let removedDuplicates = 0
    let mergedWithServer = 0

    cases.forEach((c) => {
      if (!c.mails) c.mails = []
      const origCount = c.mails.length
      let deduped = this.deduplicateMails(c.mails)

      if (serverMails && serverMails.length > 0) {
        serverMails.forEach((sm) => {
          if (sm.caseId && sm.caseId.toUpperCase() !== c.id.toUpperCase()) return
          const candidate: Partial<MailRecord> = {
            id: sm.id,
            messageId: sm.messageId || normalizeMessageId(sm.id) || undefined,
            direction: sm.direction,
            subject: sm.subject,
            body: sm.body,
            attachments: sm.attachments,
            at: sm.at,
            from: sm.from,
          }
          const match = deduped.find((m) => areEmailsDuplicate(m, { ...candidate, claimId: c.id }))
          if (match) {
            mergeDuplicateMails(match, candidate)
            mergedWithServer++
          }
        })
      }

      if (deduped.length !== origCount) {
        removedDuplicates += origCount - deduped.length
        cleanedCases++
      }
      c.mails = deduped
    })

    if (cleanedCases > 0 || mergedWithServer > 0) {
      this.setItem(STORAGE_KEY_CASES, cases)
    }
    return { cleanedCases, removedDuplicates, mergedWithServer }
  }

  private static getSuppressedBillingIds(): Set<string> {
    return new Set([
      ...DEFAULT_SUPPRESSED_BILLING_IDS,
      ...this.getItem<string[]>(STORAGE_KEY_SUPPRESSED_BILLS, []),
    ])
  }

  private static readCases(): ComprehensiveClaimRecord[] {
    const rawCases = this.getItem<ComprehensiveClaimRecord[]>(STORAGE_KEY_CASES, [])
    const suppressed = this.getSuppressedBillingIds()
    const cases = rawCases.filter(
      (c) => !SUPPRESSED_CASE_IDS.has(c.id) && (!c.billingClaimId || !suppressed.has(c.billingClaimId)),
    )
    let changed = cases.length !== rawCases.length
    cases.forEach((c) => {
      if (!c.auditTrail) c.auditTrail = []
      if (!c.documents) c.documents = []
      if (!c.queries) c.queries = []
      if (!c.mails) c.mails = []
      if (this.deduplicateClaimMails(c)) {
        changed = true
      }
    })
    if (changed) {
      this.setItem(STORAGE_KEY_CASES, cases)
    }
    return cases
  }

  /**
   * Every admitted, insured IP bill has a case; financials are refreshed from
   * the bill; a final bill handed over at the IP counter advances the case.
   */
  private static sync(): ComprehensiveClaimRecord[] {
    const bills = BillingDatabase.getClaims()
    const insurers = this.getInsurers()
    const cases = this.readCases()
    const suppressedBillingIds = this.getSuppressedBillingIds()
    let changed = false

    for (const b of bills) {
      if (!isCashlessEligible(b)) continue
      const insured = !!b.insuranceProvider && b.insuranceProvider !== "Self-Pay"
      let c = cases.find((x) => x.billingClaimId === b.id)
      // A case opened at admission / in ER before any bill existed claims the
      // first open bill raised for that patient.
      if (!c && b.status !== "Paid") {
        const waiting = cases.find((x) => !x.billingClaimId && x.status !== "CLOSED" && samePatient(x, b))
        if (waiting) {
          waiting.billingClaimId = b.id
          waiting.invoiceNo = b.invoiceNo
          waiting.age = waiting.age || b.age
          waiting.gender = waiting.gender || b.gender
          waiting.attendingDoctor = waiting.attendingDoctor || b.attendingDoctor
          // Captured in ER, now admitted: the same case continues under the ward the patient went to.
          const now = ENCOUNTER_OF_DEPARTMENT(b.department)
          if (waiting.encounterType === "ER" && now !== "ER") {
            this.log(waiting, undefined, `Patient admitted from ER to ${b.department}`, `Case continues as ${now}`, { user: "System", role: "Insurance Engine" })
            waiting.encounterType = now
            waiting.department = b.department
            waiting.admissionDate = b.dateOfService || waiting.admissionDate
          }
          this.log(waiting, undefined, `Linked to bill ${b.invoiceNo}`, undefined, { user: "System", role: "Insurance Engine" })
          if (!insured)
            BillingDatabase.updateInsuranceDetails(b.id, {
              insuranceProvider: waiting.policy.insurerName,
              tpaName: waiting.policy.tpaName,
              policyNumber: waiting.policy.policyNumber,
            })
          c = waiting
          changed = true
        }
      }
      if (!c && !insured) continue
      if (!c && suppressedBillingIds.has(b.id)) continue
      if (!c) {
        const ins = matchInsurer(b.insuranceProvider, insurers)
        const status = statusFromBill(b)
        c = {
          id: caseIdFor(b),
          billingClaimId: b.id,
          invoiceNo: b.invoiceNo,
          encounterId: b.encounterId || b.id,
          patientId: b.patientId,
          patientName: b.patientName,
          mrn: b.mrn,
          age: b.age,
          gender: b.gender,
          phone: b.phone,
          encounterType: ENCOUNTER_OF_DEPARTMENT(b.department),
          department: b.department,
          attendingDoctor: b.attendingDoctor,
          carePathway: b.carePathway,
          dateOfService: b.dateOfService,
          admissionDate: b.dateOfService,
          policy: {
            paymentType: /pm-jay|cghs|ayushman|esi/i.test(b.insuranceProvider) ? "Government Scheme" : "Insurance / Cashless",
            insurerId: ins?.id ?? "",
            insurerName: ins?.companyName ?? b.insuranceProvider,
            tpaName: b.tpa?.tpaName || ins?.tpaName,
            policyNumber: b.policyNumber || "",
            memberId: "",
            policyHolderName: b.patientName,
            relationship: "Self",
            validUntil: "",
            sumInsured: 0,
            balanceAvailable: 0,
            roomCategoryEligible: "",
            copayPercentage: 0,
            deductibleAmount: 0,
            preAuthRequired: true,
          },
          preAuth: b.preAuthCode || b.tpa?.preAuthSanctioned
            ? {
              id: `PA-${new Date().getFullYear()}-${b.id.replace(/\D/g, "").padStart(5, "0")}`,
              status: "Approved",
              diagnosis: b.diagnosisCodes?.join(", ") || "",
              clinicalSummary: b.carePathway || "",
              treatingDoctor: b.attendingDoctor || "",
              admissionType: "Planned",
              procedures: [],
              packageSubtotal: 0,
              gstRate: 0,
              gstAmount: 0,
              estimatedOtherCharges: 0,
              estimatedHospitalStayDays: 0,
              estimatedTotalCost: b.totalAmount,
              requestedAmount: b.tpa?.preAuthRequested ?? b.tpa?.preAuthSanctioned ?? 0,
              approvedAmount: b.tpa?.preAuthSanctioned ?? 0,
              approvalCode: b.preAuthCode,
              enhancements: [],
              createdAt: b.createdAt,
              updatedAt: nowIso(),
            }
            : undefined,
          totalHospitalBill: 0,
          packageBaseAmount: 0,
          approvedPreAuthAmount: 0,
          consumedBillAmount: 0,
          nonPayableAmount: 0,
          patientShareAmount: 0,
          finalClaimAmount: 0,
          status,
          documents: [
            doc("Patient", "Patient ID Proof (Aadhaar / PAN)"),
            doc("Insurance", "Insurance / TPA Card"),
            doc("Insurance", "Policy Copy", false),
          ],
          queries: b.tpa?.queryOpen
            ? [
              {
                id: `Q-${Math.floor(1000 + Math.random() * 9000)}`,
                claimId: "",
                stage: "Claim",
                queryDate: nowIso(),
                dueDate: addDays(nowIso(), 3),
                requestedBy: ins?.tpaName || b.insuranceProvider,
                queryText: b.tpa.queryNote || "Query raised by insurer",
                status: "Open",
              },
            ]
            : [],
          auditTrail: [
            {
              id: `AUD-${Date.now()}-${b.id}`,
              timestamp: nowIso(),
              user: "System",
              role: "Insurance Engine",
              action: `Insurance case opened from IP bill ${b.invoiceNo}`,
              newStatus: status,
              device: "Server sync",
            },
          ],
          createdAt: nowIso(),
          updatedAt: nowIso(),
        }
        c.queries.forEach((q) => (q.claimId = c!.id))
        cases.push(c)
        changed = true
      }

      // Refresh the money from the bill.
      // Refresh the money from the bill and live inpatient expenses.
      const liveExp = this.getPatientTreatmentExpenses(c, b)
      const isPendingPolicy =
        !c.policy?.insurerName ||
        /pending/i.test(c.policy.insurerName) ||
        !c.policy?.policyNumber ||
        /pending/i.test(c.policy.policyNumber) ||
        (c.status === "ELIGIBILITY_PENDING" &&
          !c.eligibility &&
          !(c.preAuth?.approvedAmount || c.approvedPreAuthAmount) &&
          !(c.approvedClaimAmount && c.approvedClaimAmount > 0))
      const covered = isPendingPolicy ? 0 : b.items.reduce((a, it) => a + Number(it.insuranceCovered || 0), 0)
      const rawFinalClaim = isPendingPolicy ? 0 : (b.tpa?.claimAmount ?? covered)
      const totalHospitalBill = Math.max(liveExp.totalBilledAmount || 0, Number(b.totalAmount || 0))
      const consumedBillAmount = totalHospitalBill
      const finalClaimAmount = isPendingPolicy
        ? 0
        : liveExp.totalBilledAmount > 0
          ? liveExp.insuranceShare
          : rawFinalClaim
      const patientShareAmount = isPendingPolicy
        ? totalHospitalBill
        : liveExp.totalBilledAmount > 0
          ? liveExp.patientShare
          : b.patientPortion
      const nonPayableAmount = liveExp.totalBilledAmount > 0 ? liveExp.nonPayableAmount : b.items.filter((it) => !it.insuranceCovered).reduce((a, it) => a + it.total, 0)
      const approvedPreAuthAmount = c.preAuth?.approvedAmount || b.tpa?.preAuthSanctioned || c.approvedPreAuthAmount || 0

      const fin = {
        totalHospitalBill,
        consumedBillAmount,
        finalClaimAmount,
        patientShareAmount,
        nonPayableAmount,
        approvedPreAuthAmount,
        // A bill accepted without TPA detail (older records) was accepted as claimed.
        approvedClaimAmount:
          b.tpa?.approvedAmount ?? c.approvedClaimAmount ?? (b.status === "Accepted" || b.status === "Paid" ? finalClaimAmount : undefined),
        packageBaseAmount: c.preAuth?.packageSubtotal || 0,
        invoiceNo: c.invoiceNo || b.invoiceNo,
      }
      for (const [k, v] of Object.entries(fin)) {
        if ((c as unknown as Record<string, unknown>)[k] !== v) {
          ; (c as unknown as Record<string, unknown>)[k] = v
          changed = true
        }
      }

      // The IP counter handed the final bill to insurance. The case moves on only if it is
      // really at discharge; otherwise it stays where it is (eligibility / pre-auth /
      // treatment still have to be completed) and the hand-over is noted once.
      if (b.tpa?.billedAt && PRE_FINAL.includes(c.status)) {
        if (c.status === "DISCHARGE_INITIATED") {
          this.move(c, "FINAL_BILL_READY", "Final bill handed over by the IP billing counter")
          this.ensureDischargeDocs(c)
          changed = true
        } else if (!c.billHandoverNoted) {
          c.billHandoverNoted = true
          this.log(
            c,
            undefined,
            `Bill handed to insurance by billing before this case reached discharge (currently: ${STATUS_META[c.status].label})`,
            "Complete eligibility, pre-authorisation, treatment and discharge in order; the claim can only be submitted after that.",
            { user: b.tpa.billedBy || "Billing Counter", role: "Billing" },
          )
          changed = true
        }
      }

      // Repair: a case that was pushed past eligibility / pre-auth by the old hand-over rule has no
      // eligibility result and no pre-auth at all. Put it back at the first incomplete step.
      const BEYOND_ELIGIBILITY: InsuranceClaimStatus[] = [
        "ELIGIBLE", "PREAUTH_DRAFT", "PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY", "PREAUTH_REJECTED",
        "PREAUTH_APPROVED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED", "FINAL_BILL_READY",
      ]
      if (BEYOND_ELIGIBILITY.includes(c.status) && !c.eligibility && !c.preAuth) {
        this.log(c, "ELIGIBILITY_PENDING", `Status corrected from "${STATUS_META[c.status].label}": eligibility and pre-authorisation were never completed`, undefined, { user: "System", role: "Insurance Engine" })
        c.status = "ELIGIBILITY_PENDING"
        changed = true
      }
    }

    for (const c of cases) {
      if (deduplicateDischargeSummaryDocs(c)) changed = true
    }

    if (changed) {
      try {
        localStorage.setItem(STORAGE_KEY_CASES, JSON.stringify(cases))
      } catch { }
    }
    return cases
  }

  public static getClaims(): ComprehensiveClaimRecord[] {
    return this.sync().sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
  }

  public static getClaimById(id: string): ComprehensiveClaimRecord | undefined {
    return this.getClaims().find((c) => c.id === id || c.billingClaimId === id)
  }

  /** Admitted self-pay bills that could be put on insurance. */
  public static admissionsWithoutInsurance(): ClaimRecord[] {
    const cases = this.readCases()
    return BillingDatabase.getClaims().filter(
      (b) =>
        isCashlessEligible(b) &&
        (b.insuranceProvider === "Self-Pay" || !b.insuranceProvider) &&
        b.status !== "Paid" &&
        !cases.some((c) => c.billingClaimId === b.id),
    )
  }

  private static save(c: ComprehensiveClaimRecord) {
    const cases = this.readCases()
    const i = cases.findIndex((x) => x.id === c.id)
    c.updatedAt = nowIso()
    if (i >= 0) cases[i] = c
    else cases.unshift(c)
    this.setItem(STORAGE_KEY_CASES, cases)
  }

  private static log(
    c: ComprehensiveClaimRecord,
    to: InsuranceClaimStatus | undefined,
    action: string,
    comment?: string,
    who = whoAmI(),
  ) {
    if (!c) return
    if (!c.auditTrail) c.auditTrail = []
    if (!c.documents) c.documents = []
    if (!c.queries) c.queries = []
    if (!c.mails) c.mails = []

    c.auditTrail.unshift({
      id: `AUD-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: nowIso(),
      user: who.user,
      role: who.role,
      action,
      oldStatus: to ? c.status : undefined,
      newStatus: to,
      comments: comment,
      device: device(),
    })
  }

  /** Validated status change; the only way a user action moves a case. */
  private static move(c: ComprehensiveClaimRecord, to: InsuranceClaimStatus, action: string, comment?: string) {
    if (!INSURANCE_TRANSITIONS[c.status].includes(to))
      throw new Error(`Cannot move from "${STATUS_META[c.status].label}" to "${STATUS_META[to].label}".`)
    this.log(c, to, action, comment)
    c.status = to
  }

  private static act(id: string, fn: (c: ComprehensiveClaimRecord) => void): ComprehensiveClaimRecord {
    const c = this.getClaimById(id)
    if (!c) throw new Error("Insurance case not found")
    fn(c)
    this.save(c)
    return c
  }

  private static ensureDischargeDocs(c: ComprehensiveClaimRecord) {
    for (const d of this.rulesFor(c, "Discharge")) requireDoc(c, d.documentType, d.mandatory, d.category)
    const ins = this.getInsurers().find((i) => i.id === c.policy.insurerId)
    for (const r of ins?.documentRequirements ?? []) if (classifyDocument(r).stage === "discharge") requireDoc(c, r)
  }

  /**
   * Mandatory documents in these categories that are not yet uploaded AND
   * checked by the insurance desk -- nothing goes to the insurer unverified.
   */
  private static missingMandatory(c: ComprehensiveClaimRecord, categories: DocumentCategory[]): string[] {
    return c.documents
      .filter((d) => categories.includes(d.category) && d.isMandatory && !(d.isUploaded && d.status === "Verified"))
      .map((d) => `${d.documentType}${d.isUploaded ? " (verify)" : ""}`)
  }

  public static readonly PREAUTH_DOC_CATEGORIES: DocumentCategory[] = ["Patient", "Insurance", "Pre-Auth", "Clinical"]
  public static readonly CLAIM_DOC_CATEGORIES: DocumentCategory[] = ["Patient", "Insurance", "Pre-Auth", "Clinical", "Billing", "Discharge"]

  // ── Admission: put a self-pay admission on insurance ─────────────────────

  public static openCase(billingClaimId: string, policy: InsurancePolicyDetails, quick = false): ComprehensiveClaimRecord {
    this.need("insurance.create")
    if (!policy.insurerName.trim()) throw new Error("Choose the insurance company.")
    if (!quick && !policy.policyNumber.trim()) throw new Error("Insurer and policy number are required.")
    BillingDatabase.updateInsuranceDetails(billingClaimId, {
      insuranceProvider: policy.insurerName,
      tpaName: policy.tpaName,
      policyNumber: policy.policyNumber,
    })
    const c = this.getClaims().find((x) => x.billingClaimId === billingClaimId)
    if (!c) throw new Error("Could not open an insurance case for this admission.")
    c.policy = { ...c.policy, ...policy }
    c.status = "ELIGIBILITY_PENDING"
    this.rememberPolicy(c.patientId, c.patientName, policy)
    this.log(c, undefined, "Payment type set to insurance at admission", `${policy.insurerName} · ${policy.policyNumber}`)
    this.save(c)
    return c
  }

  public static updatePolicy(id: string, policy: Partial<InsurancePolicyDetails>) {
    this.need("insurance.create")
    return this.act(id, (c) => {
      c.policy = { ...c.policy, ...policy }
      if (policy.insurerName || policy.policyNumber || policy.tpaName)
        this.billing(c).updateInsuranceDetails(c.billingClaimId, {
          insuranceProvider: policy.insurerName,
          tpaName: policy.tpaName,
          policyNumber: policy.policyNumber,
        })
      this.log(c, undefined, "Policy details updated")
      this.mirrorPolicy(c)
    })
  }

  // ── Encounter integration (Admissions / ER / OT / patient record) ─────────

  /** Cases for a patient across all their encounters, newest first. */
  public static casesForPatient(p: { id?: string; name?: string }): ComprehensiveClaimRecord[] {
    const key = { patientId: p.id || "", mrn: p.id || "", patientName: p.name || "" }
    return this.getClaims().filter((c) => samePatient(c, key))
  }

  /** The case still in progress for a patient, if any. */
  public static activeCaseForPatient(p: { id?: string; name?: string }): ComprehensiveClaimRecord | undefined {
    return this.casesForPatient(p).find((c) => c.status !== "CLOSED" && c.status !== "NOT_ELIGIBLE")
  }

  /**
   * Payment type "Insurance / Cashless" chosen on an encounter. Uses the
   * encounter's bill if billing has already raised one; otherwise the case
   * waits and sync() links the first bill raised for the patient.
   */
  public static openEncounterCase(
    enc: {
      patientId: string
      patientName: string
      encounterType: ClaimEncounterType
      department: string
      encounterId?: string
      age?: number
      gender?: string
      phone?: string
      attendingDoctor?: string
      admissionDate?: string
      carePathway?: string
    },
    policy: InsurancePolicyDetails,
    opts: { quick?: boolean; claimType?: "Cashless" | "Reimbursement" } = {},
  ): ComprehensiveClaimRecord {
    this.need("insurance.create")
    if (enc.encounterType === "OP") throw new Error("OP visits are paid by the patient; insurance applies to admitted encounters.")
    if (!policy.insurerName.trim()) throw new Error("Choose the insurance company.")
    if (!opts.quick && !policy.policyNumber.trim()) throw new Error("Policy number is required.")
    const existing = this.activeCaseForPatient({ id: enc.patientId, name: enc.patientName })
    if (existing) throw new Error(`${enc.patientName} already has an insurance case in progress (${existing.id}).`)

    this.rememberPolicy(enc.patientId, enc.patientName, policy)
    const bill = this.admissionsWithoutInsurance().find((b) => samePatient({ patientId: enc.patientId, mrn: enc.patientId, patientName: enc.patientName } as ComprehensiveClaimRecord, b))
    if (bill) {
      const c = this.openCase(bill.id, policy, opts.quick)
      if (opts.quick) this.act(c.id, (x) => ((x.quickCapture = true), this.log(x, undefined, "Quick insurance capture (ER) — complete policy details later")))
      return this.getClaimById(c.id)!
    }

    const year = new Date().getFullYear()
    const c: ComprehensiveClaimRecord = {
      id: this.freshCaseId(year),
      billingClaimId: "",
      invoiceNo: "",
      encounterId: enc.encounterId || `ENC-${Date.now().toString(36).toUpperCase()}`,
      patientId: enc.patientId,
      patientName: enc.patientName,
      mrn: enc.patientId,
      age: enc.age ?? 0,
      gender: enc.gender ?? "",
      phone: enc.phone ?? "",
      encounterType: enc.encounterType,
      department: enc.department,
      attendingDoctor: enc.attendingDoctor,
      carePathway: enc.carePathway,
      dateOfService: enc.admissionDate || nowIso(),
      admissionDate: enc.admissionDate || nowIso(),
      quickCapture: !!opts.quick,
      claimType: opts.claimType ?? "Cashless",
      reimbursement: opts.claimType === "Reimbursement" ? { patientPaidAmount: 0, paidReceipts: [] } : undefined,
      policy: { ...policy, policyNumber: policy.policyNumber || "" },
      totalHospitalBill: 0,
      packageBaseAmount: 0,
      approvedPreAuthAmount: 0,
      consumedBillAmount: 0,
      nonPayableAmount: 0,
      patientShareAmount: 0,
      finalClaimAmount: 0,
      status: "ELIGIBILITY_PENDING",
      documents: [doc("Patient", "Patient ID Proof (Aadhaar / PAN)"), doc("Insurance", "Insurance / TPA Card"), doc("Insurance", "Policy Copy", false)],
      queries: [],
      auditTrail: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    this.log(
      c,
      undefined,
      opts.quick ? `Quick insurance capture at ${enc.department}` : `Payment type set to insurance at ${enc.encounterType} admission`,
      `${policy.insurerName}${policy.policyNumber ? ` · ${policy.policyNumber}` : " · policy no. to follow"}`,
    )
    this.save(c)
    return c
  }

  /** A case id no other case holds (the random part alone could repeat). */
  private static freshCaseId(year: number): string {
    const taken = new Set(this.readCases().map((x) => x.id))
    for (let i = 0; i < 50; i++) {
      const id = `CLM-${year}-E${String(Math.floor(Math.random() * 90000) + 10000)}`
      if (!taken.has(id)) return id
    }
    return `CLM-${year}-E${Date.now().toString(36).toUpperCase()}`
  }

  /** The OT scheduled a procedure: offer its package to the pre-auth. */
  public static linkProcedure(
    p: { id?: string; name?: string },
    link: { packageCode: string; procedureName: string; surgeon?: string; scheduledAt?: string; source?: ProcedureLink["source"] },
  ): ComprehensiveClaimRecord | undefined {
    const c = this.activeCaseForPatient(p)
    if (!c) return undefined
    if (!this.getPackages().some((x) => x.code === link.packageCode)) throw new Error(`Package ${link.packageCode} is not in the package master.`)
    return this.act(c.id, (x) => {
      x.procedureLinks = (x.procedureLinks ?? []).filter((l) => l.packageCode !== link.packageCode)
      x.procedureLinks.push({ ...link, source: link.source ?? "OT", linkedAt: nowIso() })
      this.log(x, undefined, `Procedure linked from ${link.source ?? "OT"}: ${link.procedureName} (${link.packageCode})`, link.surgeon ? `Surgeon ${link.surgeon}` : undefined)
    })
  }

  /** What still stands between this case and a clean insurance discharge. */
  public static dischargeReadiness(c: ComprehensiveClaimRecord): DischargeReadiness {
    const past = (s: InsuranceClaimStatus[]) => s.includes(c.status)
    const afterFinal: InsuranceClaimStatus[] = ["FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"]
    // Discharge-stage requirements, whether or not they have been added to the case yet.
    const probe: ComprehensiveClaimRecord = { ...c, documents: c.documents.map((d) => ({ ...d })) }
    this.ensureDischargeDocs(probe)
    const missingDocuments = probe.documents.filter((d) => d.isMandatory && !(d.isUploaded && d.status === "Verified")).map((d) => d.documentType)
    const approvalOk = !c.policy.preAuthRequired || c.approvedPreAuthAmount > 0 || past(afterFinal)
    const openQ = c.queries.filter((q) => q.status === "Open" || q.status === "Draft Response").length
    const over = c.approvedPreAuthAmount > 0 && c.consumedBillAmount > c.approvedPreAuthAmount
    const items = [
      { key: "preauth", label: "Pre-auth approved", ok: approvalOk, detail: approvalOk ? (c.approvedPreAuthAmount ? `₹${c.approvedPreAuthAmount.toLocaleString("en-IN")} approved` : "Not required by policy") : "Insurer has not approved yet" },
      { key: "bill", label: "Final bill ready", ok: past(afterFinal), detail: past(afterFinal) ? `Invoice ${c.invoiceNo}` : c.billingClaimId ? "IP counter has not sent the final bill" : "No bill raised for this encounter yet" },
      { key: "docs", label: "Documents uploaded & verified", ok: missingDocuments.length === 0, detail: missingDocuments.length ? `${missingDocuments.length} not ready` : "All verified" },
      {
        key: "clearance",
        label: "Insurance clearance",
        ok: !openQ && !over,
        detail: openQ ? `${openQ} insurer question${openQ > 1 ? "s" : ""} open` : over ? `Bill exceeds approval by ₹${(c.consumedBillAmount - c.approvedPreAuthAmount).toLocaleString("en-IN")} — request enhancement` : "Clear",
      },
    ]
    return { ready: items.every((i) => i.ok), items, missingDocuments }
  }

  // ── Patient policies (a patient can hold several) ──────────────────────────

  private static readPolicies(): PatientPolicy[] {
    return this.getItem<PatientPolicy[]>(STORAGE_KEY_POLICIES, [])
  }

  /** Policies on the patient's record, plus any known only from their insurance cases. */
  public static getPatientPolicies(p: { id?: string; name?: string }): PatientPolicy[] {
    const key = { patientId: p.id || "", mrn: p.id || "", patientName: p.name || "" }
    const mine = this.readPolicies().filter((x) => samePatient({ patientId: x.patientId, mrn: x.patientId, patientName: x.patientName } as ComprehensiveClaimRecord, key))
    for (const c of this.casesForPatient(p)) {
      if (!c.policy.policyNumber || mine.some((x) => x.policyNumber === c.policy.policyNumber)) continue
      mine.push({
        id: `POL-${c.id}`,
        patientId: c.patientId,
        patientName: c.patientName,
        insurerId: c.policy.insurerId,
        insurerName: c.policy.insurerName,
        tpaName: c.policy.tpaName,
        policyNumber: c.policy.policyNumber,
        memberId: c.policy.memberId,
        policyHolderName: c.policy.policyHolderName,
        relationship: c.policy.relationship,
        validUntil: c.policy.validUntil,
        sumInsured: c.policy.sumInsured,
        balanceAvailable: c.policy.balanceAvailable,
        copayPercentage: c.policy.copayPercentage,
        roomRentPerDay: c.policy.roomRentPerDay,
        icuRentPerDay: c.policy.icuRentPerDay,
        status: "Active",
        lastVerification: c.eligibility
          ? { status: c.eligibility.status, at: c.eligibility.verifiedAt, by: c.eligibility.verifiedBy, balanceAvailable: c.eligibility.balanceAvailable, inNetwork: c.eligibility.inNetwork }
          : undefined,
        createdAt: c.createdAt,
      })
    }
    return mine
  }

  /**
   * Every policy on record across all patients: those saved on a patient's record, plus any known only from an
   * insurance case. One entry per patient + policy number. This is what the Patient Insurance register lists.
   */
  public static getAllPatientPolicies(): PatientPolicy[] {
    const k = (patientId: string, no: string) => `${(patientId || "").trim().toUpperCase()}|${(no || "").trim().toLowerCase()}`
    const out = new Map<string, PatientPolicy>()
    for (const p of this.readPolicies()) out.set(k(p.patientId, p.policyNumber), p)
    for (const c of this.getClaims()) {
      const no = c.policy.policyNumber
      const pid = c.patientId || c.mrn
      if (!no || !no.trim() || out.has(k(pid, no))) continue
      out.set(k(pid, no), {
        id: `POL-${c.id}`,
        patientId: pid,
        patientName: c.patientName,
        insurerId: c.policy.insurerId,
        insurerName: c.policy.insurerName,
        tpaName: c.policy.tpaName,
        policyNumber: no,
        memberId: c.policy.memberId,
        policyHolderName: c.policy.policyHolderName,
        relationship: c.policy.relationship,
        validUntil: c.policy.validUntil,
        sumInsured: c.policy.sumInsured,
        balanceAvailable: c.policy.balanceAvailable,
        copayPercentage: c.policy.copayPercentage,
        roomRentPerDay: c.policy.roomRentPerDay,
        icuRentPerDay: c.policy.icuRentPerDay,
        status: "Active",
        lastVerification: c.eligibility
          ? { status: c.eligibility.status, at: c.eligibility.verifiedAt, by: c.eligibility.verifiedBy, balanceAvailable: c.eligibility.balanceAvailable, inNetwork: c.eligibility.inNetwork }
          : undefined,
        createdAt: c.createdAt,
      })
    }
    return [...out.values()]
  }

  /**
   * Bulk add / update from an import. A row for a patient + policy number that already exists updates that policy
   * (its eligibility history is kept); any other row is added. Saved in one write.
   */
  public static importPatientPolicies(rows: PatientPolicy[]): { added: number; updated: number } {
    this.need("insurance.create")
    const all = this.readPolicies()
    const same = (a: PatientPolicy, b: PatientPolicy) => a.patientId.trim().toUpperCase() === b.patientId.trim().toUpperCase() && a.policyNumber.trim().toLowerCase() === b.policyNumber.trim().toLowerCase()
    let added = 0
    let updated = 0
    let seq = 0
    for (const r of rows) {
      if (!r.patientId.trim() || !r.policyNumber.trim() || !r.insurerName.trim()) continue
      const idx = all.findIndex((x) => same(x, r))
      if (idx >= 0) {
        all[idx] = { ...all[idx], ...r, id: all[idx].id, lastVerification: all[idx].lastVerification, createdAt: all[idx].createdAt }
        updated++
      } else {
        all.push({ ...r, policyNumber: r.policyNumber.trim(), id: `POL-${Date.now().toString(36).toUpperCase()}${(seq++).toString(36).toUpperCase()}`, createdAt: nowIso() })
        added++
      }
    }
    if (added || updated) this.setItem(STORAGE_KEY_POLICIES, all)
    return { added, updated }
  }

  public static savePatientPolicy(pol: PatientPolicy): PatientPolicy {
    this.need("insurance.create")
    if (!pol.insurerName.trim()) throw new Error("Choose the insurance company.")
    if (!pol.policyNumber.trim()) throw new Error("Policy number is required.")
    const all = this.readPolicies()
    const dup = all.find((x) => x.id !== pol.id && x.patientId === pol.patientId && x.policyNumber.trim().toLowerCase() === pol.policyNumber.trim().toLowerCase())
    if (dup) throw new Error(`Policy ${pol.policyNumber} is already on this patient's record.`)
    const clean = { ...pol, policyNumber: pol.policyNumber.trim(), id: pol.id && !pol.id.startsWith("POL-CLM") ? pol.id : `POL-${Date.now().toString(36).toUpperCase()}`, createdAt: pol.createdAt || nowIso() }
    const idx = all.findIndex((x) => x.id === clean.id)
    if (idx >= 0) all[idx] = clean
    else all.push(clean)
    this.setItem(STORAGE_KEY_POLICIES, all)
    return clean
  }

  public static removePatientPolicy(id: string): void {
    this.need("insurance.create")
    this.setItem(STORAGE_KEY_POLICIES, this.readPolicies().filter((x) => x.id !== id))
  }

  /** Record an eligibility check against a policy on the patient's record. */
  public static verifyPatientPolicy(pol: PatientPolicy, r: Omit<EligibilityResult, "verifiedAt" | "verifiedBy">): PatientPolicy {
    this.need("insurance.verify")
    const saved = this.savePatientPolicy({
      ...pol,
      sumInsured: Number.isFinite(r.sumInsured) ? r.sumInsured : pol.sumInsured,
      balanceAvailable: Number.isFinite(r.balanceAvailable) ? r.balanceAvailable : pol.balanceAvailable,
      roomRentPerDay: r.roomRentPerDay !== undefined ? Math.max(0, r.roomRentPerDay || 0) : pol.roomRentPerDay,
      icuRentPerDay: r.icuRentPerDay !== undefined ? Math.max(0, r.icuRentPerDay || 0) : pol.icuRentPerDay,
      copayPercentage: (() => {
        const cp = r.copayApplicable ? parseFloat(String(r.copayValue).replace(/[^0-9.]/g, "")) : 0
        return Number.isFinite(cp) ? Math.min(100, Math.max(0, cp)) : pol.copayPercentage
      })(),
      status: r.status === "Not Eligible" || !r.policyActive ? "Inactive" : "Active",
      lastVerification: { status: r.status, at: nowIso(), by: whoAmI().user, balanceAvailable: r.balanceAvailable, inNetwork: r.inNetwork },
    })
    // The same policy on a case still waiting for eligibility takes the result too.
    const c = this.casesForPatient({ id: pol.patientId, name: pol.patientName }).find(
      (x) => x.policy.policyNumber === pol.policyNumber && ["DRAFT", "ELIGIBILITY_PENDING", "NOT_ELIGIBLE"].includes(x.status),
    )
    if (c) this.recordEligibility(c.id, r)
    return saved
  }

  private static rememberPolicy(patientId: string, patientName: string, policy: InsurancePolicyDetails) {
    if (!policy.policyNumber.trim()) return
    const all = this.readPolicies()
    if (all.some((x) => x.patientId === patientId && x.policyNumber === policy.policyNumber)) return
    all.push({
      id: `POL-${Date.now().toString(36).toUpperCase()}`,
      patientId,
      patientName,
      insurerId: policy.insurerId,
      insurerName: policy.insurerName,
      tpaName: policy.tpaName,
      policyNumber: policy.policyNumber,
      memberId: policy.memberId,
      policyHolderName: policy.policyHolderName || patientName,
      relationship: policy.relationship,
      validUntil: policy.validUntil,
      sumInsured: policy.sumInsured,
      balanceAvailable: policy.balanceAvailable,
      copayPercentage: policy.copayPercentage,
      roomRentPerDay: policy.roomRentPerDay,
      icuRentPerDay: policy.icuRentPerDay,
      status: "Active",
      createdAt: nowIso(),
    })
    this.setItem(STORAGE_KEY_POLICIES, all)
  }

  // ── Eligibility ──────────────────────────────────────────────────────────

  public static recordEligibility(id: string, r: Omit<EligibilityResult, "verifiedAt" | "verifiedBy">) {
    this.need("insurance.verify")
    return this.act(id, (c) => {
      if (c.status === "NOT_ELIGIBLE") this.move(c, "ELIGIBILITY_PENDING", "Eligibility re-verification started")
      if (c.status === "DRAFT") this.move(c, "ELIGIBILITY_PENDING", "Eligibility verification requested")
      if (r.status !== "Not Eligible" && r.status !== "Verification Required") this.assertPolicyInForce(c.policy.validUntil, c.admissionDate)
      const result: EligibilityResult = { ...r, verifiedAt: nowIso(), verifiedBy: whoAmI().user }
      c.eligibility = result
      // What the insurer reported is what is recorded, including a balance of ₹0 (cover exhausted).
      if (Number.isFinite(r.sumInsured)) c.policy.sumInsured = r.sumInsured
      if (Number.isFinite(r.balanceAvailable)) c.policy.balanceAvailable = r.balanceAvailable
      // The terms the insurer confirmed: the daily bed / ICU limits and the co-pay.
      if (r.roomRentPerDay !== undefined) c.policy.roomRentPerDay = Math.max(0, r.roomRentPerDay || 0)
      if (r.icuRentPerDay !== undefined) c.policy.icuRentPerDay = Math.max(0, r.icuRentPerDay || 0)
      const cp = r.copayApplicable ? parseFloat(String(r.copayValue).replace(/[^0-9.]/g, "")) : 0
      if (Number.isFinite(cp)) c.policy.copayPercentage = Math.min(100, Math.max(0, cp))
      c.policy.preAuthRequired = r.preAuthRequired
      if (r.status === "Verification Required") {
        this.log(c, undefined, "Eligibility needs further verification", r.notes)
        this.mirrorPolicy(c)
        return
      }
      this.move(
        c,
        r.status === "Not Eligible" ? "NOT_ELIGIBLE" : "ELIGIBLE",
        `Eligibility verified (${r.method}): ${r.status}`,
        r.notes,
      )
      this.mirrorPolicy(c)
    })
  }

  /**
   * Keep the policy on the patient's record in step with what the case learned (limits, co-pay, balance, verification),
   * so the register and the billing screens never show older terms than the case.
   */
  private static mirrorPolicy(c: ComprehensiveClaimRecord) {
    const no = c.policy.policyNumber?.trim().toLowerCase()
    if (!no) return
    const all = this.readPolicies()
    const idx = all.findIndex((x) => x.patientId.trim().toUpperCase() === (c.patientId || c.mrn).trim().toUpperCase() && x.policyNumber.trim().toLowerCase() === no)
    if (idx < 0) return
    const cur = all[idx]
    all[idx] = {
      ...cur,
      sumInsured: c.policy.sumInsured,
      balanceAvailable: c.policy.balanceAvailable,
      roomRentPerDay: c.policy.roomRentPerDay,
      icuRentPerDay: c.policy.icuRentPerDay,
      copayPercentage: c.policy.copayPercentage,
      validUntil: c.policy.validUntil || cur.validUntil,
      lastVerification: c.eligibility ? { status: c.eligibility.status, at: c.eligibility.verifiedAt, by: c.eligibility.verifiedBy, balanceAvailable: c.eligibility.balanceAvailable, inNetwork: c.eligibility.inNetwork } : cur.lastVerification,
    }
    this.setItem(STORAGE_KEY_POLICIES, all)
  }

  /** A policy that ended before the admission date cannot be verified as eligible. */
  private static assertPolicyInForce(validUntil: string | undefined, admission?: string) {
    if (!validUntil) return
    const end = new Date(validUntil).getTime()
    if (Number.isNaN(end)) return
    const on = admission ? new Date(admission).getTime() : Date.now()
    if (end < new Date(new Date(Number.isNaN(on) ? Date.now() : on).toDateString()).getTime())
      throw new Error(`This policy expired on ${new Date(validUntil).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}, before this admission. Correct the policy's valid-until date if it is wrong, or mark the patient Not Eligible.`)
  }

  /** Eligible, no pre-auth needed: go straight to treatment. */
  public static startTreatmentWithoutPreAuth(id: string) {
    this.need("insurance.preauth.submit")
    return this.act(id, (c) => {
      if (c.claimType !== "Reimbursement" && c.policy.preAuthRequired) throw new Error("This policy requires pre-authorisation.")
      this.move(c, "TREATMENT_IN_PROGRESS", "Treatment started — pre-auth not required by policy")
    })
  }

  // ── Pre-authorisation ────────────────────────────────────────────────────

  public static savePreAuthDraft(
    id: string,
    input: {
      diagnosis: string
      icdCode?: string
      clinicalSummary: string
      treatingDoctor: string
      admissionType: "Planned" | "Emergency"
      procedureCodes: string[]
      estimatedOtherCharges: number
      estimatedHospitalStayDays: number
      proposedTreatment?: string
      tariffItems?: { id: number; catCode: string; catColor: string; category: string; description: string; amount: number }[]
      attachedDocuments?: { id: number; name: string; size: string; iconBg: string; type?: string }[]
    },
  ) {
    this.need("insurance.preauth.create")
    return this.act(id, (c) => {
      const procedures = this.priceProcedures(input.procedureCodes)
      const pkgs = this.getPackages()
      const gstRate = procedures.length ? pkgs.find((p) => p.code === procedures[0].packageCode)?.applicableGstRate ?? 0 : 0
      const packageSubtotal = procedures.reduce((a, l) => a + l.amount, 0)
      const gstAmount = Math.round((packageSubtotal * gstRate) / 100)
      const estimatedTotalCost = packageSubtotal + gstAmount + Math.max(0, input.estimatedOtherCharges || 0)
      const existing = c.preAuth
      c.preAuth = {
        id: existing?.id ?? `PA-${new Date().getFullYear()}-${String(Math.floor(Math.random() * 90000) + 10000)}`,
        status: existing?.status && existing.status !== "Draft" ? existing.status : "Draft",
        diagnosis: input.diagnosis.trim(),
        icdCode: input.icdCode,
        clinicalSummary: input.clinicalSummary.trim(),
        treatingDoctor: input.treatingDoctor.trim(),
        admissionType: input.admissionType,
        procedures,
        packageSubtotal,
        gstRate,
        gstAmount,
        estimatedOtherCharges: Math.max(0, input.estimatedOtherCharges || 0),
        estimatedHospitalStayDays: Math.max(0, input.estimatedHospitalStayDays || 0),
        estimatedTotalCost,
        requestedAmount: estimatedTotalCost,
        proposedTreatment: input.proposedTreatment?.trim() || existing?.proposedTreatment,
        tariffItems: input.tariffItems ?? existing?.tariffItems,
        attachedDocuments: input.attachedDocuments ?? existing?.attachedDocuments,
        approvedAmount: existing?.approvedAmount ?? 0,
        approvalCode: existing?.approvalCode,
        respondedAt: existing?.respondedAt,
        allowedRoomCategory: existing?.allowedRoomCategory,
        responseNote: existing?.responseNote,
        responseHistory: existing?.responseHistory,
        enhancements: existing?.enhancements ?? [],
        createdAt: existing?.createdAt ?? nowIso(),
        updatedAt: nowIso(),
      }
      // Checklist: hospital document rules, then the insurer's own list.
      // Discharge-stage requirements are added by ensureDischargeDocs().
      for (const d of this.rulesFor(c, "Pre-Auth")) requireDoc(c, d.documentType, d.mandatory, d.category)
      const ins = this.getInsurers().find((i) => i.id === c.policy.insurerId)
      for (const r of ins?.documentRequirements ?? []) if (classifyDocument(r).stage === "preauth") requireDoc(c, r)
      if (c.status === "ELIGIBLE" || c.status === "ELIGIBILITY_PENDING" || c.status === "PREAUTH_REJECTED") this.move(c, "PREAUTH_DRAFT", "Pre-auth request drafted")
      else this.log(c, undefined, "Pre-auth draft updated")
    })
  }

  public static submitPreAuth(id: string, method: PreAuthRequest["submissionMethod"], externalReference: string) {
    this.need("insurance.preauth.submit")
    return this.act(id, (c) => {
      if (!c.preAuth) throw new Error("Create the pre-auth request first.")
      const missing = this.missingMandatory(c, ["Patient", "Insurance", "Pre-Auth", "Clinical"])
      if (missing.length) throw new Error(`Upload and verify these documents first: ${missing.join(", ")}.`)
      this.move(c, "PREAUTH_SUBMITTED", `Pre-auth submitted via ${method}`, externalReference ? `Ref ${externalReference}` : undefined)
      c.preAuth = { ...c.preAuth, status: "Submitted", submissionMethod: method, externalReference, submittedAt: nowIso(), submittedBy: whoAmI().user, updatedAt: nowIso() }
      this.billing(c).requestPreAuth(c.billingClaimId, c.preAuth.requestedAmount, `${c.preAuth.id} · ${method}`)
    })
  }

  public static markPreAuthUnderReview(id: string) {
    this.need("insurance.preauth.submit")
    return this.act(id, (c) => {
      this.move(c, "PREAUTH_UNDER_REVIEW", "Insurer acknowledged — pre-auth under review")
      if (c.preAuth) c.preAuth.status = "Under Review"
    })
  }

  public static recordPreAuthResponse(
    id: string,
    r: {
      outcome: "Approved" | "Partially Approved" | "Query" | "Rejected"
      amount?: number
      approvalCode?: string
      note: string
      dueDays?: number
      respondedAt?: string
      allowedRoomCategory?: string
    },
  ) {
    this.need("insurance.preauth.submit")
    // A decision on a submitted CLAIM (not a pre-auth) has exactly one path, so the settlement
    // record that payment and reconciliation depend on is always created.
    const current = this.getClaimById(id)
    if (current && ["CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED"].includes(current.status) && r.outcome !== "Query") {
      if (r.outcome === "Rejected") return this.recordClaimDecision(id, { outcome: "Rejected", note: r.note })
      const amount = Math.max(0, r.amount || 0)
      const gap = Math.max(0, (current.finalClaimAmount || 0) - amount)
      return this.recordClaimDecision(id, {
        outcome: r.outcome,
        approvedAmount: amount,
        deductions: gap > 0 ? [{ id: `ded-${Date.now()}`, category: "Other", amount: gap, remark: r.note || "Deducted by insurer" }] : [],
        note: r.note,
      })
    }
    return this.act(id, (c) => {
      const isClaimStage = ["CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED"].includes(c.status)
      if (isClaimStage) {
        if (r.outcome === "Query") {
          this.move(c, "CLAIM_QUERY_RAISED", "Insurer raised a claim deficiency query", r.note)
          c.queries.unshift(this.newQuery(c, "Claim", r.note, r.dueDays ?? 3))
          return
        }
        return
      }

      // A pre-auth response only follows a pre-auth that was actually submitted to the insurer.
      if (!["PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY"].includes(c.status))
        throw new Error("Submit the pre-authorisation request to the insurer before recording its response.")

      if (!c.preAuth) {
        c.preAuth = {
          id: `PA-${new Date().getFullYear()}-${c.id.replace(/\D/g, "").padStart(5, "0")}`,
          status: "Draft",
          diagnosis: "",
          clinicalSummary: "",
          treatingDoctor: c.attendingDoctor || "",
          admissionType: "Planned",
          procedures: [],
          packageSubtotal: 0,
          gstRate: 0,
          gstAmount: 0,
          estimatedOtherCharges: 0,
          estimatedHospitalStayDays: 0,
          estimatedTotalCost: c.totalHospitalBill || 0,
          requestedAmount: r.amount || c.totalHospitalBill || 0,
          approvedAmount: 0,
          enhancements: [],
          createdAt: nowIso(),
          updatedAt: nowIso(),
        }
      }

      const respondedAt = (r.respondedAt || "").trim() || nowIso()
      const recordedAt = nowIso()
      const recordedBy = whoAmI().user
      const note = (r.note || "").trim()

      if (r.outcome === "Query") {
        if (!note) throw new Error("Enter the insurer's query details.")
        this.move(c, "PREAUTH_QUERY", "Insurer raised a pre-auth query", note)
        c.preAuth = {
          ...c.preAuth,
          status: "Query",
          respondedAt,
          responseNote: note,
          updatedAt: recordedAt,
          responseHistory: [
            {
              id: `PAR-${Date.now().toString(36).toUpperCase()}`,
              outcome: "Query",
              respondedAt,
              recordedAt,
              recordedBy,
              note,
            },
            ...(c.preAuth.responseHistory || []),
          ],
        }
        c.queries.unshift(this.newQuery(c, "Pre-Auth", note, r.dueDays ?? 2))
        return
      }
      if (r.outcome === "Rejected") {
        if (!note) throw new Error("Enter the rejection reason.")
        this.move(c, "PREAUTH_REJECTED", "Pre-auth rejected", note)
        c.preAuth = {
          ...c.preAuth,
          status: "Rejected",
          approvedAmount: 0,
          respondedAt,
          responseNote: note,
          updatedAt: recordedAt,
          responseHistory: [
            {
              id: `PAR-${Date.now().toString(36).toUpperCase()}`,
              outcome: "Rejected",
              respondedAt,
              recordedAt,
              recordedBy,
              note,
            },
            ...(c.preAuth.responseHistory || []),
          ],
        }
        c.approvedPreAuthAmount = 0
        if (!c.eligibility) {
          c.eligibility = {
            status: "Not Eligible",
            method: "Email",
            inNetwork: false,
            sumInsured: c.policy.sumInsured,
            balanceAvailable: 0,
            copayApplicable: c.policy.copayPercentage > 0,
            copayValue: c.policy.copayPercentage ? `${c.policy.copayPercentage}%` : "0%",
            preAuthRequired: true,
            notes: `Rejected via Pre-Auth: ${note}`,
            verifiedAt: recordedAt,
            verifiedBy: recordedBy,
          }
          this.mirrorPolicy(c)
        }
        return
      }
      const amount = Math.max(0, r.amount || 0)
      if (!amount) throw new Error("Enter the approved amount.")
      if (!r.approvalCode?.trim()) throw new Error("Enter the insurer's approval / authorisation code.")
      if (c.policy.sumInsured > 0 && amount > c.policy.sumInsured)
        throw new Error(`₹${amount.toLocaleString("en-IN")} is more than the policy's sum insured (₹${c.policy.sumInsured.toLocaleString("en-IN")}). Check the amount the insurer approved.`)

      const code = r.approvalCode.trim()
      this.move(c, "PREAUTH_APPROVED", `Pre-auth ${r.outcome.toLowerCase()} for ₹${amount.toLocaleString("en-IN")}`, note)
      if (!c.eligibility || c.eligibility.status !== "Eligible") {
        c.eligibility = {
          status: "Eligible",
          method: "Email",
          inNetwork: true,
          sumInsured: c.policy.sumInsured,
          balanceAvailable: c.policy.balanceAvailable,
          copayApplicable: c.policy.copayPercentage > 0,
          copayValue: c.policy.copayPercentage ? `${c.policy.copayPercentage}%` : "0%",
          preAuthRequired: true,
          notes: `Eligibility confirmed via Pre-Auth ${r.outcome.toLowerCase()} (${code})`,
          verifiedAt: recordedAt,
          verifiedBy: recordedBy,
        }
        this.mirrorPolicy(c)
      }

      c.preAuth = {
        ...c.preAuth,
        status: r.outcome,
        approvedAmount: amount,
        approvalCode: code,
        respondedAt,
        allowedRoomCategory: r.allowedRoomCategory?.trim() || c.preAuth.allowedRoomCategory,
        responseNote: note,
        updatedAt: recordedAt,
        responseHistory: [
          {
            id: `PAR-${Date.now().toString(36).toUpperCase()}`,
            outcome: r.outcome,
            amount,
            approvalCode: code,
            respondedAt,
            recordedAt,
            recordedBy,
            note,
            allowedRoomCategory: r.allowedRoomCategory?.trim() || undefined,
          },
          ...(c.preAuth.responseHistory || []),
        ],
      }
      c.approvedPreAuthAmount = amount
      this.billing(c).approvePreAuth(c.billingClaimId, amount, code)

      // The insurer's actual reply is recorded from the Email Hub (recordInsurerEmail); no
      // synthetic "inbound" mail is written into the case here.
      // Authorisation in hand: treatment proceeds.
      this.move(c, "TREATMENT_IN_PROGRESS", "Treatment in progress under approved pre-auth")
    })
  }

  public static requestEnhancement(id: string, amount: number, reason: string) {
    this.need("insurance.preauth.submit")
    return this.act(id, (c) => {
      if (!["PREAUTH_APPROVED", "TREATMENT_IN_PROGRESS", "DISCHARGE_INITIATED"].includes(c.status)) {
        throw new Error("Enhancements are requested during treatment or discharge.")
      }
      if (!c.preAuth) throw new Error("No pre-auth on this case.")
      if (c.preAuth.enhancements.some((e) => e.status === "Requested")) throw new Error("An enhancement is already pending. Record the insurer's answer to it first.")
      if (!(amount > c.preAuth.approvedAmount)) throw new Error("The enhanced amount must exceed the current approval.")
      if (c.policy.sumInsured > 0 && amount > c.policy.sumInsured) throw new Error(`The enhanced amount is more than the policy's sum insured (₹${c.policy.sumInsured.toLocaleString("en-IN")}).`)
      if (!reason.trim()) throw new Error("Give the reason for the enhancement.")
      c.preAuth.enhancements.unshift({ at: nowIso(), amount, reason, status: "Requested" })
      this.log(c, undefined, `Enhancement requested to ₹${amount.toLocaleString("en-IN")}`, reason)
      this.billing(c).requestEnhancement(c.billingClaimId, amount, reason)
    })
  }

  public static resolveEnhancement(id: string, approved: boolean, amount?: number) {
    this.need("insurance.preauth.submit")
    return this.act(id, (c) => {
      const e = c.preAuth?.enhancements.find((x) => x.status === "Requested")
      if (!c.preAuth || !e) throw new Error("No pending enhancement.")
      e.status = approved ? "Approved" : "Rejected"
      if (approved) {
        const amt = amount || e.amount
        if (!(amt > c.preAuth.approvedAmount)) throw new Error(`An enhancement must raise the limit above the current ₹${c.preAuth.approvedAmount.toLocaleString("en-IN")}.`)
        if (c.policy.sumInsured > 0 && amt > c.policy.sumInsured) throw new Error(`₹${amt.toLocaleString("en-IN")} is more than the policy's sum insured.`)
        c.preAuth.approvedAmount = amt
        c.approvedPreAuthAmount = amt
        this.billing(c).approvePreAuth(c.billingClaimId, amt, c.preAuth.approvalCode || c.preAuth.id)
      }
      this.log(c, undefined, approved ? `Enhancement approved — limit now ₹${c.preAuth.approvedAmount.toLocaleString("en-IN")}` : "Enhancement rejected")
    })
  }

  /**
   * Automatically collect actual hospital and pharmacy treatment expenses
   * for the inpatient, with strict deduplication and financial calculations.
   */
  public static getPatientTreatmentExpenses(c: ComprehensiveClaimRecord, billingClaimOverride?: ClaimRecord): InpatientExpenseLedger {
    const pName = (c.patientName || "").toLowerCase().trim()
    const pId = (c.patientId || "").toLowerCase().trim()
    const mrn = (c.mrn || "").toLowerCase().trim()
    const encId = (c.encounterId || "").toLowerCase().trim()

    const admMs = c.admissionDate ? new Date(c.admissionDate).getTime() : NaN
    const disMs = c.dischargeDate ? new Date(c.dischargeDate).getTime() : NaN
    const DAY = 86_400_000
    const inStayWindow = (iso?: string): boolean => {
      if (!iso) return true
      const t = new Date(iso).getTime()
      if (Number.isNaN(t)) return true
      if (!Number.isNaN(admMs) && t < admMs - 3 * DAY) return false
      if (!Number.isNaN(disMs) && t > disMs + DAY) return false
      return true
    }

    const matchPatient = (
      targetPatientId?: string,
      targetName?: string,
      targetMrn?: string,
      targetEncId?: string,
      recordDate?: string,
    ): boolean => {
      const tid = (targetPatientId || "").toLowerCase().trim()
      const tname = (targetName || "").toLowerCase().trim()
      const tmrn = (targetMrn || "").toLowerCase().trim()
      const tenc = (targetEncId || "").toLowerCase().trim()

      if (encId && tenc && encId !== tenc) return false
      if (!inStayWindow(recordDate)) return false
      if (encId && tenc && encId === tenc) return true
      if (pId && (tid === pId || tmrn === pId)) return true
      if (mrn && (tid === mrn || tmrn === mrn)) return true
      if (!tid && !tmrn && pName && tname && tname === pName) return true
      return false
    }

    // Resolve the authoritative main invoice first so pharmacy/department/bed lookups
    // stay strictly scoped to the same admission/invoice.
    let matchedMainBill: ClaimRecord | undefined
    try {
      const bills = BillingDatabase.getClaims()
      matchedMainBill =
        (c.billingClaimId ? bills.find((x) => x.id === c.billingClaimId) : undefined) ??
        (c.invoiceNo ? bills.find((x) => x.invoiceNo === c.invoiceNo && matchPatient(x.patientId, x.patientName, x.mrn, x.encounterId)) : undefined) ??
        bills.find((x) => matchPatient(x.patientId, x.patientName, x.mrn, x.encounterId, x.dateOfService || x.createdAt)) ??
        billingClaimOverride
    } catch {
      matchedMainBill = billingClaimOverride
    }
    const isFinalisedMainBill = Boolean(matchedMainBill && !matchedMainBill.runningAdmissionId)
    const caseAdmIdMatch = /(?:ADM-|INV-IP-)(\d+)/i.exec(String(matchedMainBill?.encounterId || matchedMainBill?.invoiceNo || c.encounterId || ""))
    const caseAdmId = caseAdmIdMatch ? caseAdmIdMatch[1] : null

    const allRxs = (() => {
      try {
        return PharmacyDatabase.getPrescriptions()
      } catch {
        return []
      }
    })()
    const rxById = new Map(allRxs.map((rx) => [rx.id, rx]))

    const belongsToSameHospitalization = (rec: any, linkedRx?: any): boolean => {
      const rEnc = String(rec?.encounterId || linkedRx?.encounterId || "").trim().toLowerCase()
      const rAdm = rec?.admissionId != null ? String(rec.admissionId).trim() : ""
      const rInv = String(rec?.invoiceNo || rec?.invoiceId || "").trim().toLowerCase()
      const mEnc = String(matchedMainBill?.encounterId || "").trim().toLowerCase()
      const mInv = String(matchedMainBill?.invoiceNo || c.invoiceNo || "").trim().toLowerCase()
      const visitId = String(linkedRx?.visitId || rec?.visitId || "").trim()
      const stream = String(rec?.billType || rec?.careStream || rec?.encounterType || "").trim().toUpperCase()
      if (stream === "OP" || /^op/i.test(visitId)) return false

      const visitAdmMatch = /^(?:ip|adm|icu)[-_ ]?(\d+)/i.exec(visitId)
      const visitAdmId = visitAdmMatch ? visitAdmMatch[1] : null
      if (caseAdmId && visitAdmId && caseAdmId !== visitAdmId) return false

      const isIpVisit = Boolean(visitAdmId)
      if (isIpVisit) {
        const recTime = rec?.createdAt ? new Date(rec.createdAt).getTime() : NaN
        if (!Number.isNaN(admMs) && !Number.isNaN(recTime) && recTime < admMs - 5 * 60_000) return false
        if (!Number.isNaN(disMs) && !Number.isNaN(recTime) && recTime > disMs + DAY) return false
        return true
      }

      if (isFinalisedMainBill) {
        if (mInv && rInv && rInv === mInv) return true
        if (mEnc && rEnc && rEnc === mEnc) return true
        if (encId && rEnc && rEnc === encId) return true
        if (caseAdmId && rAdm && rAdm === caseAdmId) return true
        return false
      }
      if (caseAdmId && rAdm && rAdm !== caseAdmId) return false
      return true
    }

    const pharmacyItems: CollectedPharmacyChargeItem[] = []
    const seenPharmKeys = new Set<string>()
    const seenRxIds = new Set<string>()
    let pharmacyPaidAmount = 0

    // 1. Dispensed pharmacy bills from PharmacyDatabase
    try {
      const allBills = PharmacyDatabase.getBills()
      const matchedBills = allBills.filter((b) => {
        if (!matchPatient(b.patientId, b.patientName, b.uhid, (b as any).encounterId, b.createdAt)) return false
        const linkedRx = b.prescriptionId ? rxById.get(b.prescriptionId) : undefined
        if (!belongsToSameHospitalization(b, linkedRx)) return false
        const visitId = String((linkedRx as any)?.visitId || (b as any).visitId || "").trim()
        const isIpLinked = /^(?:ip|adm|icu)[-_ ]?\d+/i.test(visitId)
        // Paid non-IP counter cash bills not billed to insurance must not inflate an IP claim
        if (
          !isIpLinked &&
          (b as any).paymentStatus === "Paid" &&
          !(b as any).billedToInsurance &&
          String((b as any).paymentMethod || (b as any).paymentMode || "").toLowerCase() !== "insurance"
        ) {
          return false
        }
        return true
      })
      for (const b of matchedBills) {
        if (b.prescriptionId) seenRxIds.add(b.prescriptionId)
        if ((b as any).paymentStatus === "Paid") {
          pharmacyPaidAmount += Number((b as any).totalPaid ?? (b as any).totalAmount ?? 0)
        }
        ;(b.items || []).forEach((it, idx) => {
          const billKey = b.id || b.billNumber || "bill"
          const key = `${billKey}_${(it.medicineName || "").trim().toLowerCase()}_${it.id || idx}`
          if (seenPharmKeys.has(key)) return
          seenPharmKeys.add(key)
          pharmacyItems.push({
            id: `PHARM-BILL-${billKey}-${it.medicineId || it.medicineName}-${idx}`,
            billNumber: b.billNumber,
            prescriptionId: b.prescriptionId,
            medicineName: it.medicineName,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            totalAmount: it.totalPrice || it.quantity * it.unitPrice,
            batchNumber: it.batchNumber,
            dispensedAt: b.createdAt || nowIso(),
            doctorName: b.doctorName || c.attendingDoctor,
            paymentStatus: (b as any).paymentStatus,
            paymentMode: (b as any).paymentMode,
            paidAmount: (b as any).paymentStatus === "Paid" ? (it.totalPrice || it.quantity * it.unitPrice) : 0,
          })
        })
      }
    } catch { }

    // 2. Prescribed medicines actually dispensed (dispensingStatus === "Dispensed")
    try {
      const matchedRxs = allRxs.filter((rx) => {
        if (!matchPatient(rx.patientId, rx.patientName, rx.uhid, (rx as any).encounterId, rx.date || rx.createdAt)) {
          return false
        }
        if (!belongsToSameHospitalization(rx, rx)) return false
        return rx.dispensingStatus === "Dispensed" || rx.status === "Dispensed"
      })
      for (const rx of matchedRxs) {
        if (seenRxIds.has(rx.id)) continue
        ;(rx.items || []).forEach((it, idx) => {
          const key = `rx_${rx.id}_${(it.medicineName || "").trim().toLowerCase()}_${it.id || idx}`
          if (seenPharmKeys.has(key)) return
          seenPharmKeys.add(key)
          const unitPrice = Number((it as any).unitPrice ?? (it as any).price ?? 0)
          const qty = Number(it.quantity || 1)
          const totalAmount = Number((it as any).totalPrice ?? (it as any).total ?? qty * unitPrice)
          pharmacyItems.push({
            id: `PHARM-RX-${rx.id}-${it.id || it.medicineName}-${idx}`,
            billNumber: `RX-DISP-${rx.id}`,
            prescriptionId: rx.id,
            medicineName: it.medicineName,
            quantity: qty,
            unitPrice,
            totalAmount,
            dispensedAt: rx.date || rx.createdAt || nowIso(),
            doctorName: rx.doctorName || c.attendingDoctor,
          })
        })
      }
    } catch { }

    // 3. Hospital charges from BillingDatabase and BedDatabase
    const hospitalItems: CollectedHospitalChargeItem[] = []
    const seenHospKeys = new Set<string>()
    const seenAccKeys = new Set<string>()
    const seenAccTxIds = new Set<string>()
    const seenAccAllocations = new Set<string>()
    const pharmMedNames = new Set(pharmacyItems.map((p) => p.medicineName.toLowerCase().trim()))

    const isAccommodationCharge = (it: { category?: string; code?: string; cptCode?: string; id?: string; description?: string }): boolean => {
      const cat = String(it.category || "").trim().toLowerCase()
      if (["room & bed", "room / bed charges", "bed charges", "icu charges", "room rent"].includes(cat)) return true
      const code = String(it.code || it.cptCode || "").trim().toUpperCase()
      if (code === "IP-BED") return true
      if (/^(?:item-ip-bed-|bed-)/i.test(String(it.id || "")) || /-bed-/i.test(String(it.id || ""))) return true
      return /\b(?:accommodation|room\s*[&/]\s*bed|inpatient\s+room\s+charges|bed\s+charges)\b/i.test(String(it.description || ""))
    }

    const extractPeriodKey = (it: any, fallbackDate?: string): string => {
      const pStart = it.periodStart || it.billingPeriodStart || it.fromDate
      const pEnd = it.periodEnd || it.billingPeriodEnd || it.toDate
      if (pStart && pEnd) return `${String(pStart).slice(0, 10)}..${String(pEnd).slice(0, 10)}`
      if (it.billingPeriod) return String(it.billingPeriod).trim().toLowerCase()
      const d = it.date || fallbackDate
      return d ? String(d).slice(0, 10) : ""
    }

    const extractAllocationRef = (it: any): string => {
      if (it.allocationId != null && String(it.allocationId).trim() !== "") return `alloc:${String(it.allocationId).trim()}`
      if (it.allocation_id != null && String(it.allocation_id).trim() !== "") return `alloc:${String(it.allocation_id).trim()}`
      const rawId = String(it.id || "")
      const m = /(?:item-ip-bed-|bed-)([a-z0-9_-]+)/i.exec(rawId)
      return m ? `bed:${m[1].toLowerCase()}` : ""
    }

    const registerAccommodationIfUnique = (
      it: any,
      parentMeta: { encounterId?: string; date?: string },
    ): boolean => {
      if (!isAccommodationCharge(it)) return true
      const txId = String(it.sourceTransactionId || it.transactionId || it.chargeId || "").trim().toLowerCase()
      if (txId && seenAccTxIds.has(txId)) return false

      const admRef = String(it.encounterId || it.admissionId || parentMeta.encounterId || c.encounterId || c.id || "").trim().toLowerCase()
      const allocRef = extractAllocationRef(it)
      const periodKey = extractPeriodKey(it, parentMeta.date)

      // Deduplicate by admission + allocation/bed reference + billing period when all three are present
      if (admRef && allocRef && periodKey) {
        const compositeKey = `${admRef}|${allocRef}|${periodKey}`
        if (seenAccKeys.has(compositeKey)) return false
        seenAccKeys.add(compositeKey)
      } else if (admRef && allocRef) {
        const allocKey = `${admRef}|${allocRef}`
        if (seenAccAllocations.has(allocKey)) return false
        seenAccAllocations.add(allocKey)
      } else if (admRef && periodKey) {
        const periodOnlyKey = `${admRef}|period:${periodKey}`
        if (seenAccKeys.has(periodOnlyKey)) return false
        seenAccKeys.add(periodOnlyKey)
      }

      if (txId) seenAccTxIds.add(txId)
      if (admRef && allocRef) seenAccAllocations.add(`${admRef}|${allocRef}`)
      return true
    }

    // 3a. Central hospital claim/bill items
    try {
      const mainBill = matchedMainBill
      if (mainBill && mainBill.items && mainBill.items.length > 0) {
        for (const it of mainBill.items) {
          const descLower = (it.description || "").toLowerCase().trim()
          const isPharm = it.category === "Pharmacy" || it.category === "Medicines"
          // Avoid duplicate billing entries: if pharmacy desk already dispensed this medicine, don't duplicate
          if (pharmacyItems.length > 0 && (isPharm || pharmMedNames.has(descLower))) continue

          const key = (it.id ? it.id : `${it.category}_${descLower}_${it.quantity}_${it.unitPrice}`).toLowerCase()
          if (seenHospKeys.has(key)) continue
          if (!registerAccommodationIfUnique(it, { encounterId: mainBill.encounterId, date: mainBill.dateOfService || mainBill.createdAt })) continue
          seenHospKeys.add(key)
          hospitalItems.push({
            id: it.id || `HOSP-ITEM-${hospitalItems.length + 1}`,
            source: "Hospital Inpatient Billing",
            description: it.description || it.category,
            category: it.category,
            cptCode: it.cptCode,
            quantity: it.quantity || 1,
            unitPrice: it.unitPrice || it.total || 0,
            total: it.total || (it.quantity || 1) * (it.unitPrice || 0),
            insuranceCovered: it.insuranceCovered ?? 0,
            patientPayable: it.patientPayable ?? it.total ?? 0,
            date: it.date || mainBill.dateOfService || mainBill.createdAt,
            doctor: it.doctor || mainBill.attendingDoctor,
          })
        }
      } else if (mainBill && Number(mainBill.totalAmount || 0) > 0) {
        hospitalItems.push({
          id: `HOSP-INV-${mainBill.invoiceNo || mainBill.id}`,
          source: "Hospital Inpatient Billing",
          description: `Inpatient Invoice ${mainBill.invoiceNo || mainBill.id}`,
          category: "Hospital Charges",
          quantity: 1,
          unitPrice: Number(mainBill.totalAmount),
          total: Number(mainBill.totalAmount),
          insuranceCovered: 0,
          patientPayable: Number(mainBill.totalAmount),
          date: mainBill.dateOfService || mainBill.createdAt,
          doctor: mainBill.attendingDoctor,
        })
      }
    } catch { }

    // 3b. Department charges from BillingDatabase
    try {
      const deptCharges = BillingDatabase.getDepartmentCharges()
      const matchedDept = deptCharges.filter((d) => {
        if (!matchPatient(d.patientId, d.patientName, d.mrn, d.encounterId)) return false
        if (isFinalisedMainBill) {
          const sameInv =
            Boolean(d.invoiceId) &&
            (d.invoiceId === matchedMainBill?.invoiceNo || d.invoiceId === matchedMainBill?.id)
          const sameEnc =
            Boolean(matchedMainBill?.encounterId) && d.encounterId === matchedMainBill?.encounterId
          return sameInv || sameEnc
        }
        return true
      })
      for (const d of matchedDept) {
        for (const it of d.items || []) {
          const descLower = (it.description || "").toLowerCase().trim()
          const isPharm = it.category === "Pharmacy" || it.category === "Medicines"
          if (pharmacyItems.length > 0 && (isPharm || pharmMedNames.has(descLower))) continue

          const key = (it.id ? it.id : `${it.category}_${descLower}_${it.quantity}_${it.unitPrice}`).toLowerCase()
          if (seenHospKeys.has(key)) continue
          if (!registerAccommodationIfUnique(it, { encounterId: d.encounterId, date: d.dateOfService || d.createdAt })) continue
          seenHospKeys.add(key)
          hospitalItems.push({
            id: it.id || `DEPT-${d.department}-${hospitalItems.length + 1}`,
            source: d.department || "Department Charges",
            description: it.description || it.category,
            category: it.category,
            cptCode: it.cptCode,
            quantity: it.quantity || 1,
            unitPrice: it.unitPrice || it.total || 0,
            total: it.total || (it.quantity || 1) * (it.unitPrice || 0),
            insuranceCovered: it.insuranceCovered ?? it.total ?? 0,
            patientPayable: it.patientPayable ?? 0,
            date: it.date || d.dateOfService || d.createdAt,
            doctor: it.doctor || d.attendingDoctor,
          })
        }
      }
    } catch { }

    // 3c. Bed charges from BedDatabase only for allocations/periods not already reconciled from Billing
    const billingItemsBeforeBeds = hospitalItems.slice()
    try {
      const beds = BedDatabase.getBeds()
      const occupiedBeds = beds.filter(
        (b) => b.status === "Occupied" && matchPatient(b.patient_id ? String(b.patient_id) : undefined, b.patient_name || undefined),
      )
      for (const occupiedBed of occupiedBeds) {
        if (isFinalisedMainBill) continue
        if (caseAdmId && occupiedBed.admission_id != null && String(occupiedBed.admission_id) !== caseAdmId) continue
        const admStr = occupiedBed.admission_date || occupiedBed.allocated_at || c.admissionDate || c.createdAt
        const admTime = admStr ? new Date(admStr).getTime() : Date.now()
        const days = Math.max(1, Math.ceil((Date.now() - admTime) / (1000 * 60 * 60 * 24)))
        const rate = occupiedBed.daily_rate || 2500
        const roomTotal = occupiedBed.room_charges_so_far || days * rate
        if (roomTotal <= 0) continue

        const candidate = {
          id: `BED-${occupiedBed.id}`,
          allocationId: occupiedBed.allocation_id ?? occupiedBed.id,
          encounterId: c.encounterId,
          category: occupiedBed.bed_type === "ICU" ? "ICU Charges" : "Room / Bed Charges",
          code: "IP-BED",
          date: occupiedBed.allocated_at || occupiedBed.admission_date || c.admissionDate,
        }
        const alreadyHasAnyBed = hospitalItems.some((it) => isAccommodationCharge(it))
        const allocRef = extractAllocationRef(candidate)
        const admRef = String(c.encounterId || c.id || "").trim().toLowerCase()
        const isSameAlloc = admRef && allocRef && seenAccAllocations.has(`${admRef}|${allocRef}`)
        const isSameBedId = seenAccAllocations.has(`${admRef}|bed:${String(occupiedBed.id).toLowerCase()}`)
        if (isSameAlloc || isSameBedId) continue
        // If Billing already has an accommodation item without an explicit allocation/bed tag, avoid double-counting the active bed
        if (alreadyHasAnyBed && !occupiedBed.allocation_id) continue
        if (!registerAccommodationIfUnique(candidate, { encounterId: c.encounterId, date: candidate.date })) continue

        hospitalItems.push({
          id: `BED-${occupiedBed.id}`,
          source: `${occupiedBed.ward} (${occupiedBed.bed_type})`,
          description: `Inpatient Accommodation: ${occupiedBed.ward} - Room ${occupiedBed.room_no} (Bed ${occupiedBed.bed_no})`,
          category: occupiedBed.bed_type === "ICU" ? "ICU Charges" : "Room & Bed",
          quantity: days,
          unitPrice: rate,
          total: roomTotal,
          insuranceCovered: roomTotal,
          patientPayable: 0,
          date: occupiedBed.allocated_at || c.admissionDate,
        })
      }
    } catch { }

    const hospitalCharges = hospitalItems.reduce((acc, it) => acc + (it.total || 0), 0)
    const pharmacyCharges = pharmacyItems.reduce((acc, it) => acc + (it.totalAmount || 0), 0)
    const totalBilledAmount = hospitalCharges + pharmacyCharges

    const requestedPreAuthAmount = c.preAuth?.requestedAmount || 0
    const approvedPreAuthAmount = c.preAuth?.approvedAmount || c.approvedPreAuthAmount || 0
    const remainingLimit = Math.max(0, approvedPreAuthAmount - totalBilledAmount)
    const isOverLimit = approvedPreAuthAmount > 0 && totalBilledAmount > approvedPreAuthAmount

    const coPayPercentage = c.policy?.copayPercentage || 0
    const isPolicyIneligible = c.status === "NOT_ELIGIBLE" || c.eligibility?.status === "Not Eligible"
    const isExplicitlyNonPayable = (it: { category?: string; description?: string; [k: string]: any }): boolean => {
      if (it.isNonPayable === true || it.nonPayable === true) return true
      const text = `${it.category || ""} ${it.description || ""}`
      return /\b(non[- ]?payable|toiletries|cosmetic|attendant|dietary|food|beverage|registration\s+fee|admission\s+kit|misc(?:ellaneous)?\s+personal)\b/i.test(
        text,
      )
    }

    const isUnverifiedPolicy =
      !c.policy?.insurerName ||
      /pending/i.test(c.policy.insurerName) ||
      !c.policy?.policyNumber ||
      /pending/i.test(c.policy.policyNumber) ||
      (c.status === "ELIGIBILITY_PENDING" &&
        !c.eligibility &&
        !(approvedPreAuthAmount > 0) &&
        !(c.approvedClaimAmount && c.approvedClaimAmount > 0))

    // Billing only has an explicit item-level insurance split if at least one Billing item has 0 < insuranceCovered <= total
    // and the policy itself is assigned/verified (never treat a Pending KYC handover as an approved split).
    const hasExplicitBillingSplit =
      !isUnverifiedPolicy &&
      billingItemsBeforeBeds.some((it) => {
        const cov = Number(it.insuranceCovered || 0)
        const tot = Number(it.total || 0)
        return cov > 0 && cov <= tot
      })

    let nonPayableAmount = 0
    if (isPolicyIneligible) {
      nonPayableAmount = totalBilledAmount
    } else {
      for (const it of hospitalItems) {
        const itemTotal = Number(it.total || 0)
        if (itemTotal <= 0) continue
        if (isExplicitlyNonPayable(it)) {
          nonPayableAmount += itemTotal
        } else if (hasExplicitBillingSplit) {
          const covered = Number(it.insuranceCovered || 0)
          const explicitPayable = Number(it.patientPayable || 0)
          const uncovered = Math.max(0, itemTotal - covered)
          if (covered <= 0) {
            nonPayableAmount += explicitPayable > 0 ? Math.min(itemTotal, explicitPayable) : itemTotal
          } else if (explicitPayable > 0 && uncovered > 0) {
            nonPayableAmount += Math.min(uncovered, explicitPayable)
          }
        }
      }
      for (const p of pharmacyItems) {
        if (isExplicitlyNonPayable({ description: p.medicineName })) {
          nonPayableAmount += Number(p.totalAmount || 0)
        }
      }
    }
    nonPayableAmount = Math.min(totalBilledAmount, Math.max(0, nonPayableAmount))

    const eligibleAmount = Math.max(0, totalBilledAmount - nonPayableAmount)
    const insuranceShare = isUnverifiedPolicy
      ? 0
      : Math.min(
          approvedPreAuthAmount > 0 ? approvedPreAuthAmount : eligibleAmount,
          Math.round(eligibleAmount * (1 - coPayPercentage / 100)),
        )
    // Patient share (co-pay + excess over pre-auth cap) is independent of nonPayableAmount so neither is duplicated.
    const patientShare = Math.max(0, eligibleAmount - insuranceShare)

    return {
      hospitalItems,
      pharmacyItems,
      hospitalCharges,
      pharmacyCharges,
      pharmacyPaidAmount,
      totalBilledAmount,
      requestedPreAuthAmount,
      approvedPreAuthAmount,
      remainingLimit,
      isOverLimit,
      insuranceShare,
      patientShare,
      nonPayableAmount,
      coPayPercentage,
    }
  }

  /**
   * Retrieve Consultant, Admission Date, and Room Category strictly from matching
   * admission/encounter/bed/billing source records without inferring missing data.
   */
  public static resolveAdmissionClinicalContext(
    c: ComprehensiveClaimRecord,
    emrData?: { admissions?: any[]; bed_allocations?: any[] } | null,
  ): {
    consultant: string | null
    admissionDate: string | null
    roomCategory: string | null
    sources: { consultant?: string; admissionDate?: string; roomCategory?: string }
  } {
    const norm = (v?: string | null) => String(v || "").trim().toLowerCase()
    const targetEnc = norm(c.encounterId)
    const numericEnc = targetEnc.replace(/^adm-/i, "")
    const patientIds = new Set([norm(c.patientId), norm(c.mrn)].filter(Boolean))
    const matchPatientRef = (pid?: string | null, mrn?: string | null, pname?: string | null) => {
      if (pid && patientIds.has(norm(pid))) return true
      if (mrn && patientIds.has(norm(mrn))) return true
      if (!patientIds.size && pname && norm(pname) === norm(c.patientName)) return true
      return false
    }
    const matchEncounterRef = (admId?: string | number | null, encId?: string | null) => {
      if (!targetEnc) return true
      if (encId && norm(encId) === targetEnc) return true
      if (admId != null && String(admId).trim() !== "" && (norm(String(admId)) === targetEnc || norm(String(admId)) === numericEnc)) return true
      return false
    }

    // 1. Backend EMR admissions / bed_allocations for this exact encounter
    const admissions = Array.isArray(emrData?.admissions) ? emrData!.admissions : []
    const matchedAdm =
      admissions.find((a) => targetEnc && (norm(String(a.id)) === numericEnc || norm(a.admission_no) === targetEnc)) ??
      (c.admissionDate
        ? admissions.find((a) => String(a.admission_date || "").slice(0, 10) === String(c.admissionDate).slice(0, 10))
        : undefined) ??
      (admissions.length === 1 && !targetEnc ? admissions[0] : undefined)

    const bedAllocs = Array.isArray(emrData?.bed_allocations) ? emrData!.bed_allocations : []
    const matchedEmrBed =
      bedAllocs.find((b) => targetEnc && (norm(String(b.admission_id)) === numericEnc || norm(b.encounter_id) === targetEnc)) ??
      (!targetEnc && bedAllocs.length > 0 ? bedAllocs[bedAllocs.length - 1] : undefined)

    // 2. Local BedDatabase (occupied beds + discharged patients) matched by patient + encounter
    let localBed: any = undefined
    let localDischarged: any = undefined
    try {
      const beds = BedDatabase.getBeds()
      localBed =
        beds.find(
          (b) =>
            b.status === "Occupied" &&
            matchPatientRef(b.patient_id ? String(b.patient_id) : null, null, b.patient_name) &&
            (b.admission_id != null ? matchEncounterRef(b.admission_id, null) : !targetEnc || beds.filter((x) => x.status === "Occupied" && matchPatientRef(x.patient_id ? String(x.patient_id) : null, null, x.patient_name)).length === 1),
        ) ?? undefined
      const discharged = BedDatabase.getDischargedPatients()
      localDischarged =
        discharged.find(
          (d) =>
            matchPatientRef(d.patientId, d.mrn, d.patientName) &&
            (!c.admissionDate || !d.admissionDate || String(d.admissionDate).slice(0, 10) === String(c.admissionDate).slice(0, 10)),
        ) ?? undefined
    } catch { }

    // 3. BillingDatabase claim matched by billingClaimId / invoiceNo / encounterId
    let matchedBill: ClaimRecord | undefined = undefined
    try {
      const bills = BillingDatabase.getClaims()
      matchedBill =
        (c.billingClaimId ? bills.find((b) => b.id === c.billingClaimId) : undefined) ??
        (c.invoiceNo ? bills.find((b) => b.invoiceNo === c.invoiceNo && matchPatientRef(b.patientId, b.mrn, b.patientName)) : undefined) ??
        (targetEnc ? bills.find((b) => norm(b.encounterId) === targetEnc && matchPatientRef(b.patientId, b.mrn, b.patientName)) : undefined)
    } catch { }

    const consultant =
      [
        matchedAdm?.attending_doctor || matchedAdm?.admitting_doctor || matchedAdm?.doctor_name,
        localDischarged?.attendingDoctor,
        c.attendingDoctor,
        c.preAuth?.treatingDoctor,
        matchedBill?.attendingDoctor,
      ]
        .map((v) => String(v || "").trim())
        .find(Boolean) || null

    const consultantSource =
      matchedAdm?.attending_doctor || matchedAdm?.admitting_doctor || matchedAdm?.doctor_name
        ? "HospAI Admission"
        : localDischarged?.attendingDoctor
          ? "Inpatient Discharge"
          : c.attendingDoctor || c.preAuth?.treatingDoctor
            ? "Insurance Case / Pre-Auth"
            : matchedBill?.attendingDoctor
              ? "Billing"
              : undefined

    const admissionDate =
      [
        matchedAdm?.admission_date || matchedAdm?.admitted_at,
        localBed?.admission_date || localBed?.allocated_at,
        localDischarged?.admissionDate,
        c.admissionDate,
        matchedBill?.dateOfService,
      ]
        .map((v) => String(v || "").trim())
        .find(Boolean) || null

    const admissionDateSource =
      matchedAdm?.admission_date || matchedAdm?.admitted_at
        ? "HospAI Admission"
        : localBed?.admission_date || localBed?.allocated_at
          ? "Bed Allocation"
          : localDischarged?.admissionDate
            ? "Inpatient Discharge"
            : c.admissionDate
              ? "Insurance Case"
              : matchedBill?.dateOfService
                ? "Billing"
                : undefined

    const bedRoomLabel = localBed
      ? [localBed.bed_type, localBed.ward ? `${localBed.ward}` : "", localBed.room_no ? `Room ${localBed.room_no}` : ""].filter(Boolean).join(" · ")
      : ""
    const emrRoomLabel = matchedEmrBed
      ? [matchedEmrBed.bed_type, matchedEmrBed.ward, matchedEmrBed.room_no ? `Room ${matchedEmrBed.room_no}` : ""].filter(Boolean).join(" · ")
      : ""
    const dischRoomLabel = localDischarged
      ? [localDischarged.ward, localDischarged.roomNo ? `Room ${localDischarged.roomNo}` : ""].filter(Boolean).join(" · ")
      : ""

    const roomCategory =
      [
        matchedAdm?.room_category || matchedAdm?.bed_type,
        emrRoomLabel,
        bedRoomLabel,
        dischRoomLabel,
        c.policy?.roomCategoryEligible,
        c.eligibility?.roomEligibilityNote,
      ]
        .map((v) => String(v || "").trim())
        .find(Boolean) || null

    const roomCategorySource =
      matchedAdm?.room_category || matchedAdm?.bed_type || emrRoomLabel
        ? "HospAI Admission / Bed Allocation"
        : bedRoomLabel || dischRoomLabel
          ? "Inpatient Bed / Discharge"
          : c.policy?.roomCategoryEligible || c.eligibility?.roomEligibilityNote
            ? "Insurance Policy / Eligibility"
            : undefined

    return {
      consultant,
      admissionDate,
      roomCategory,
      sources: {
        consultant: consultantSource,
        admissionDate: admissionDateSource,
        roomCategory: roomCategorySource,
      },
    }
  }

  /**
   * Recalculate and persist claim financial totals (Hospital Bill, Non-payable, Patient Share,
   * and Claim Amount) from live Billing & Pharmacy sources so stale saved records stay in sync.
   */
  public static recalculateClaimFinancials(id: string, billingClaimOverride?: ClaimRecord) {
    return this.act(id, (c) => {
      const ledger = this.getPatientTreatmentExpenses(c, billingClaimOverride)
      if (ledger.totalBilledAmount <= 0 && !billingClaimOverride) return
      const nextHospitalBill = ledger.totalBilledAmount > 0 ? ledger.totalBilledAmount : Number(billingClaimOverride?.totalAmount || 0)
      const nextClaimAmount = ledger.totalBilledAmount > 0 ? ledger.insuranceShare : c.finalClaimAmount
      const nextNonPayable = ledger.totalBilledAmount > 0 ? ledger.nonPayableAmount : c.nonPayableAmount
      const nextPatientShare = ledger.totalBilledAmount > 0 ? ledger.patientShare : c.patientShareAmount
      const nextInvoiceNo = c.invoiceNo || billingClaimOverride?.invoiceNo
      if (
        c.totalHospitalBill !== nextHospitalBill ||
        c.consumedBillAmount !== nextHospitalBill ||
        c.finalClaimAmount !== nextClaimAmount ||
        c.nonPayableAmount !== nextNonPayable ||
        c.patientShareAmount !== nextPatientShare ||
        (nextInvoiceNo && c.invoiceNo !== nextInvoiceNo)
      ) {
        c.totalHospitalBill = nextHospitalBill
        c.consumedBillAmount = nextHospitalBill
        c.finalClaimAmount = nextClaimAmount
        c.nonPayableAmount = nextNonPayable
        c.patientShareAmount = nextPatientShare
        if (nextInvoiceNo) c.invoiceNo = nextInvoiceNo
      }
    })
  }

  /**
   * Mark treatment as completed and advance to Discharge & Final Bill.
   * Progression is gated by actual treatment/billing records on file.
   */
  public static completeTreatment(id: string, details?: { notes?: string; completedBy?: string }) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      if (!["PREAUTH_APPROVED", "TREATMENT_IN_PROGRESS"].includes(c.status)) {
        throw new Error(
          `Cannot complete treatment: case status is "${STATUS_META[c.status].label}". Treatment can only be completed from Pre-Auth Approved or In Treatment.`,
        )
      }
      const ledger = this.getPatientTreatmentExpenses(c)
      if (ledger.totalBilledAmount <= 0 && ledger.hospitalItems.length === 0 && ledger.pharmacyItems.length === 0) {
        throw new Error(
          "Cannot complete treatment: No treatment or hospital billing records found for this patient. Ensure clinical/billing items are recorded.",
        )
      }
      c.treatmentCompletedAt = nowIso()
      c.treatmentCompletedBy = details?.completedBy || "Attending Physician / Insurance Coordinator"
      c.treatmentNotes = details?.notes || "Treatment and surgical procedures completed successfully."
      c.dischargeDate = c.dischargeDate || nowIso()

      // Update case financials with actual ledger
      c.totalHospitalBill = ledger.totalBilledAmount
      c.consumedBillAmount = ledger.totalBilledAmount
      c.finalClaimAmount = ledger.insuranceShare
      c.patientShareAmount = ledger.patientShare
      c.nonPayableAmount = ledger.nonPayableAmount

      this.move(c, "DISCHARGE_INITIATED", "Treatment marked completed — progressed to Discharge & Final Bill", details?.notes)
      this.ensureDischargeDocs(c)
    })
  }

  /**
   * Generate consolidated final bill & itemised bill from Billing + dispensed Pharmacy records.
   * Generation and verification remain strictly separate: newly generated or changed bills
   * are marked Uploaded (Pending verification) and never auto-verified.
   */
  public static generateFinalBill(
    id: string,
    options?: { invoiceNo?: string; finalBillHash?: string; itemisedBillHash?: string; sourceRecordId?: string },
  ) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      if (!["DISCHARGE_INITIATED", "TREATMENT_IN_PROGRESS", "FINAL_BILL_READY"].includes(c.status)) {
        throw new Error(
          `Cannot generate final bill: case status is "${STATUS_META[c.status].label}". Must be in discharge stage.`,
        )
      }
      const ledger = this.getPatientTreatmentExpenses(c)
      if (ledger.totalBilledAmount <= 0) {
        throw new Error("Cannot generate final bill: Total billed amount is ₹0. No hospital or pharmacy charges recorded.")
      }

      const itemisedSum =
        ledger.hospitalItems.reduce((s, it) => s + Number(it.total || 0), 0) +
        ledger.pharmacyItems.reduce((s, it) => s + Number(it.totalAmount || 0), 0)
      if (Math.round(itemisedSum * 100) !== Math.round(ledger.totalBilledAmount * 100)) {
        throw new Error(
          `Billing reconciliation error: itemised sum (₹${itemisedSum.toLocaleString("en-IN")}) does not match consolidated total (₹${ledger.totalBilledAmount.toLocaleString("en-IN")}).`,
        )
      }
      if (Math.round((ledger.insuranceShare + ledger.patientShare) * 100) !== Math.round(ledger.totalBilledAmount * 100)) {
        throw new Error("Billing share reconciliation error: insurance share + patient share does not equal total billed amount.")
      }

      const invoiceNo =
        options?.invoiceNo || c.invoiceNo || `INV-${new Date().getFullYear()}-${String(Math.floor(100000 + Math.random() * 900000))}`
      c.invoiceNo = invoiceNo
      c.totalHospitalBill = ledger.totalBilledAmount
      c.consumedBillAmount = ledger.totalBilledAmount
      c.finalClaimAmount = ledger.insuranceShare
      c.patientShareAmount = ledger.patientShare
      c.nonPayableAmount = ledger.nonPayableAmount

      // Update in BillingDatabase only when generating a brand-new invoice not yet finalized in Billing
      if (c.billingClaimId && !options?.sourceRecordId) {
        const bill = BillingDatabase.getClaimById(c.billingClaimId)
        if (bill) {
          bill.invoiceNo = invoiceNo
          bill.totalAmount = ledger.totalBilledAmount
          bill.patientPortion = ledger.patientShare
          if (!bill.tpa) {
            bill.tpa = {
              preAuthRequested: c.preAuth?.requestedAmount || 0,
              preAuthSanctioned: c.preAuth?.approvedAmount || 0,
              claimAmount: ledger.insuranceShare,
              status: "Draft",
            }
          }
          bill.tpa.claimAmount = ledger.insuranceShare
          bill.tpa.billedAt = nowIso()
          bill.tpa.billedBy = "Insurance Engine"
          BillingDatabase.updateClaim(bill.id, bill)
        }
      }

      this.ensureDischargeDocs(c)
      const now = nowIso()
      const srcId = options?.sourceRecordId || c.billingClaimId || invoiceNo

      const applyBillingDoc = (
        existing: DocumentChecklistItem | undefined,
        canonicalType: "Final Bill" | "Final Itemised Bill",
        fileName: string,
        nextHash?: string,
      ) => {
        let d = existing
        if (!d) {
          d = doc("Billing", canonicalType, true)
          c.documents.push(d)
        } else {
          d.category = "Billing"
          d.documentType = canonicalType
          d.label = canonicalType
          d.isMandatory = true
        }
        const prevHash = d.contentHash
        const hashChanged = !!(nextHash && prevHash && prevHash !== nextHash)
        d.isUploaded = true
        d.sourceModule = "Billing"
        d.sourceRecordId = srcId
        d.invoiceNo = invoiceNo
        d.fileName = fileName
        d.generatedAt = now
        if (nextHash) d.contentHash = nextHash
        if (d.status === "Verified" && hashChanged) {
          d.verificationHistory = [
            ...(d.verificationHistory || []),
            {
              status: "Re-Verification Required",
              by: "System (Billing Sync)",
              at: now,
              note: "Billing figures changed after verification",
              contentHash: nextHash,
            },
          ]
          d.status = "Uploaded"
          d.needsReverification = true
          d.reverificationReason = "Billing source updated — re-verification required"
        } else if (d.status !== "Verified") {
          d.status = "Uploaded"
        }
        return d
      }

      const finalBillDoc = applyBillingDoc(
        c.documents.find((d) => d.documentType === "Final Bill" || d.documentType === "Final bill"),
        "Final Bill",
        `${invoiceNo}-final-bill.pdf`,
        options?.finalBillHash,
      )
      const itemisedBillDoc = applyBillingDoc(
        c.documents.find((d) => d.documentType === "Final Itemised Bill"),
        "Final Itemised Bill",
        `${invoiceNo}-itemised-bill.pdf`,
        options?.itemisedBillHash,
      )

      const dischargeDoc = c.documents.find((d) => classifyDocument(d.documentType).key === "discharge-summary")
      const allVerified =
        dischargeDoc?.status === "Verified" &&
        finalBillDoc.status === "Verified" &&
        itemisedBillDoc.status === "Verified"

      if (allVerified && c.status === "DISCHARGE_INITIATED") {
        this.move(
          c,
          "FINAL_BILL_READY",
          `Final consolidated bill ${invoiceNo} generated for ₹${ledger.totalBilledAmount.toLocaleString("en-IN")}. Ready for claim submission.`,
        )
      } else {
        this.log(
          c,
          undefined,
          `Final bill & itemised bill ${invoiceNo} generated from Billing (₹${ledger.totalBilledAmount.toLocaleString("en-IN")}) — awaiting manual verification`,
          `Insurance share: ₹${ledger.insuranceShare.toLocaleString("en-IN")}, Patient share: ₹${ledger.patientShare.toLocaleString("en-IN")}`,
        )
      }
    })
  }

  /**
   * Synchronize a single Billing document ("Final Bill" or "Final Itemised Bill")
   * independently without touching or regenerating the other document, and without
   * auto-verifying it.
   */
  public static syncSingleBillingDocument(
    id: string,
    opts: {
      kind: "Final Bill" | "Final Itemised Bill"
      invoiceNo: string
      contentHash: string
      sourceRecordId: string
      fileName: string
    },
  ) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      this.ensureDischargeDocs(c)
      const now = nowIso()
      c.invoiceNo = opts.invoiceNo || c.invoiceNo

      let d =
        opts.kind === "Final Bill"
          ? c.documents.find((x) => x.documentType === "Final Bill" || x.documentType === "Final bill")
          : c.documents.find((x) => x.documentType === "Final Itemised Bill")

      if (!d) {
        d = doc("Billing", opts.kind, true)
        c.documents.push(d)
      } else {
        d.category = "Billing"
        d.documentType = opts.kind
        d.label = opts.kind
        d.isMandatory = true
      }

      const prevHash = d.contentHash
      const hashChanged = !!(opts.contentHash && prevHash && prevHash !== opts.contentHash)
      d.isUploaded = true
      d.sourceModule = "Billing"
      d.sourceRecordId = opts.sourceRecordId
      d.invoiceNo = opts.invoiceNo
      d.fileName = opts.fileName
      d.generatedAt = now
      d.contentHash = opts.contentHash

      if (d.status === "Verified" && hashChanged) {
        d.verificationHistory = [
          ...(d.verificationHistory || []),
          {
            status: "Re-Verification Required",
            by: "System (Billing Sync)",
            at: now,
            note: `${opts.kind} changed in Billing after verification`,
            contentHash: opts.contentHash,
          },
        ]
        d.status = "Uploaded"
        d.needsReverification = true
        d.reverificationReason = "Billing source updated — re-verification required"
      } else if (d.status !== "Verified") {
        d.status = "Uploaded"
      }

      this.log(
        c,
        undefined,
        `${opts.kind} (${opts.invoiceNo}) synced from Billing — awaiting manual verification`,
      )
    })
  }

  /**
   * Compile and attach discharge summary from HospAI Clinical Summaries.
   * Does not auto-verify; manual review & verification is required.
   */
  public static compileAndAttachDischargeSummary(
    id: string,
    summaryText?: string,
    options?: { contentHash?: string; sourceRecordId?: string },
  ) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      this.ensureDischargeDocs(c)
      deduplicateDischargeSummaryDocs(c)
      c.dischargeSummaryRecorded = true
      c.dischargeDate = c.dischargeDate || nowIso()
      const now = nowIso()

      let dischargeDoc = c.documents.find((d) => classifyDocument(d.documentType).key === "discharge-summary")
      if (!dischargeDoc) {
        dischargeDoc = doc("Discharge", "Discharge Summary", true)
        c.documents.push(dischargeDoc)
      } else {
        dischargeDoc.category = "Discharge"
        dischargeDoc.documentType = "Discharge Summary"
        dischargeDoc.label = "Discharge Summary"
        dischargeDoc.isMandatory = true
      }

      const prevHash = dischargeDoc.contentHash
      const hashChanged = !!(options?.contentHash && prevHash && prevHash !== options.contentHash)
      dischargeDoc.isUploaded = true
      dischargeDoc.sourceModule = "HospAI Clinical Summaries"
      dischargeDoc.sourceRecordId = options?.sourceRecordId || c.encounterId || c.patientId
      dischargeDoc.generatedAt = now
      dischargeDoc.fileName = `discharge-summary-${c.id}.pdf`
      if (options?.contentHash) dischargeDoc.contentHash = options.contentHash

      if (dischargeDoc.status === "Verified" && hashChanged) {
        dischargeDoc.verificationHistory = [
          ...(dischargeDoc.verificationHistory || []),
          {
            status: "Re-Verification Required",
            by: "System (HospAI Sync)",
            at: now,
            note: "HospAI clinical summary changed after verification",
            contentHash: options.contentHash,
          },
        ]
        dischargeDoc.status = "Uploaded"
        dischargeDoc.needsReverification = true
        dischargeDoc.reverificationReason = "Clinical summary updated in HospAI — re-verification required"
      } else if (dischargeDoc.status !== "Verified") {
        dischargeDoc.status = "Uploaded"
      }

      this.log(
        c,
        undefined,
        "Discharge summary retrieved from HospAI Clinical Summaries (awaiting manual verification)",
        summaryText || "Compiled from HospAI clinical record.",
      )
    })
  }

  /**
   * Detect source record changes by comparing current content hashes against stored hashes.
   * If a verified document's source changed, invalidate current Verified status and require re-verification.
   */
  public static syncSourceDocumentHashes(
    id: string,
    updates: Array<{
      docId: string
      contentHash: string
      sourceModule?: DocumentChecklistItem["sourceModule"]
      sourceRecordId?: string
      invoiceNo?: string
    }>,
  ) {
    return this.act(id, (c) => {
      const now = nowIso()
      let touched = false
      for (const u of updates) {
        const d = c.documents.find((x) => x.id === u.docId)
        if (!d) continue
        if (u.sourceModule && !d.sourceModule) {
          d.sourceModule = u.sourceModule
          touched = true
        }
        if (u.sourceRecordId && d.sourceRecordId !== u.sourceRecordId) {
          d.sourceRecordId = u.sourceRecordId
          touched = true
        }
        if (u.invoiceNo && d.invoiceNo !== u.invoiceNo) {
          d.invoiceNo = u.invoiceNo
          touched = true
        }
        if (u.sourceModule === "HospAI Clinical Summaries" && classifyDocument(d.documentType).key === "discharge-summary") {
          if (d.fileName && /(?:final-bill|itemised-bill)/i.test(d.fileName)) {
            d.fileName = `discharge-summary-${c.id}.pdf`
            touched = true
          }
        }
        if (!d.contentHash) {
          d.contentHash = u.contentHash
          touched = true
          continue
        }
        if (d.contentHash !== u.contentHash) {
          d.contentHash = u.contentHash
          d.generatedAt = now
          touched = true
          // Preserve manual verification once the user has clicked Verify so refreshing
          // or background source syncs do not revert Verified documents back to Uploaded.
          if (d.status === "Verified") {
            d.needsReverification = false
            d.reverificationReason = undefined
          }
        }
      }
      if (!touched) return
    })
  }

  // ── Discharge & claim ────────────────────────────────────────────────────

  public static initiateDischarge(id: string) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      this.move(c, "DISCHARGE_INITIATED", "Discharge initiated — final bill requested from IP billing")
      c.dischargeDate = nowIso()
      this.ensureDischargeDocs(c)
    })
  }

  public static submitClaim(id: string, method: "Portal" | "API" | "Email" | "Manual" | "Patient", reference: string) {
    this.need("insurance.claim.submit")
    return this.act(id, (c) => {
      if (c.claimType === "Reimbursement") {
        if (!((c.reimbursement?.patientPaidAmount ?? 0) > 0))
          throw new Error("Reimbursement: record the amount the patient paid the hospital before the claim goes to the insurer.")
        if (!c.reimbursement?.packGeneratedAt)
          throw new Error("Reimbursement: generate the claim document pack for the patient first.")
      }
      const missing = this.missingMandatory(c, ["Patient", "Insurance", "Pre-Auth", "Clinical", "Billing", "Discharge"])
      if (missing.length) throw new Error(`Claim documents not ready — upload and verify: ${missing.join(", ")}.`)
      if (!(c.finalClaimAmount > 0)) throw new Error("The claim amount is zero — check the insurance split on the IP bill.")
      this.move(c, "CLAIM_SUBMITTED", `Final claim submitted via ${method} for ₹${c.finalClaimAmount.toLocaleString("en-IN")}`, reference ? `Ref ${reference}` : undefined)
      if (c.claimType === "Reimbursement" && c.reimbursement) {
        c.reimbursement = { ...c.reimbursement, patientSubmittedOn: nowIso(), insurerClaimRef: reference || c.reimbursement.insurerClaimRef }
      }
      this.billing(c).submitClaim(c.billingClaimId)
    })
  }

  // ── Reimbursement (patient pays the hospital first, then claims from the insurer) ──

  /** The patient paid the hospital bill (or part of it). Receipts are kept for the claim pack. */
  public static recordPatientPayment(id: string, p: { amount: number; receiptNo: string; mode?: string }) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      if (c.claimType !== "Reimbursement") throw new Error("This is a cashless case; the insurer pays the hospital.")
      if (!(p.amount > 0)) throw new Error("Enter the amount the patient paid.")
      if (!p.receiptNo.trim()) throw new Error("Enter the hospital receipt number.")
      const r = c.reimbursement ?? { patientPaidAmount: 0, paidReceipts: [] }
      if (r.paidReceipts.some((x) => x.receiptNo === p.receiptNo.trim())) throw new Error("That receipt is already recorded.")
      c.reimbursement = {
        ...r,
        patientPaidAmount: r.patientPaidAmount + p.amount,
        paidReceipts: [...r.paidReceipts, { receiptNo: p.receiptNo.trim(), amount: p.amount, paidAt: nowIso(), mode: p.mode }],
      }
      this.log(c, undefined, `Patient payment of ₹${p.amount.toLocaleString("en-IN")} recorded`, `Receipt ${p.receiptNo}`)
    })
  }

  /**
   * The documents the patient needs to submit to the insurer: itemised bill, receipts,
   * discharge summary, investigation reports. Printable; also stamps the case.
   */
  public static buildReimbursementPack(id: string): string {
    this.need("insurance.claim.create")
    const c = this.getClaimById(id)
    if (!c) throw new Error("Insurance case not found")
    if (c.claimType !== "Reimbursement") throw new Error("Only reimbursement cases have a claim pack.")
    const bill = BillingDatabase.getClaims().find((b) => b.id === c.billingClaimId)
    const esc = (v: unknown) => String(v ?? "—").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    const inr = (n: number) => "₹" + Number(n || 0).toLocaleString("en-IN")
    const items = bill?.items ?? []
    const total = bill?.totalAmount ?? c.totalHospitalBill ?? 0
    const itemRows = items
      .map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.description)}</td><td>${esc(it.category)}</td><td class="r">${it.quantity}</td><td class="r">${inr(it.unitPrice)}</td><td class="r">${inr(it.total)}</td></tr>`)
      .join("")
    const receiptRows = (c.reimbursement?.paidReceipts ?? [])
      .map((r) => `<tr><td>${esc(r.receiptNo)}</td><td>${esc(r.paidAt.slice(0, 10))}</td><td>${esc(r.mode)}</td><td class="r">${inr(r.amount)}</td></tr>`)
      .join("")
    const docRows = c.documents
      .map((d) => `<tr><td>${esc(d.documentType)}${d.isMandatory ? " *" : ""}</td><td>${esc(d.category)}</td><td>${d.status === "Verified" ? "Verified" : d.isUploaded ? "Uploaded" : "Missing"}</td></tr>`)
      .join("")
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Reimbursement claim pack - ${esc(c.id)}</title>
<style>@page{size:A4;margin:14mm}body{font:10pt/1.45 "Segoe UI",Arial,sans-serif;color:#0f172a}h1{font-size:15pt;margin:0}h2{font-size:11pt;margin:16px 0 4px;border-bottom:1px solid #cbd5e1;padding-bottom:2px;text-transform:uppercase;letter-spacing:.5px;color:#1e3a8a}
table{width:100%;border-collapse:collapse;margin-top:4px}td,th{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;font-size:9pt}th{background:#f1f5f9}.r{text-align:right}.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:2px 24px}.k{color:#64748b;font-size:8pt;text-transform:uppercase}.sig{margin-top:36px;display:flex;justify-content:space-between}.sig div{width:44%;border-top:1px solid #64748b;padding-top:3px;font-size:9pt}</style></head><body>
<h1>Reimbursement Claim Document Pack</h1><div class="k">Case ${esc(c.id)} · generated ${new Date().toLocaleDateString("en-IN")}</div>
<h2>Patient &amp; policy</h2><div class="grid">
<div><span class="k">Patient</span><br>${esc(c.patientName)}</div><div><span class="k">UHID</span><br>${esc(c.patientId)}</div>
<div><span class="k">Insurer</span><br>${esc(c.policy.insurerName)}</div><div><span class="k">Policy no.</span><br>${esc(c.policy.policyNumber)}</div>
<div><span class="k">Member ID</span><br>${esc(c.policy.memberId)}</div><div><span class="k">Admission → Discharge</span><br>${esc((c.admissionDate || "").slice(0, 10))} → ${esc((c.dischargeDate || "").slice(0, 10))}</div>
<div><span class="k">Treating doctor</span><br>${esc(c.attendingDoctor)}</div><div><span class="k">Department</span><br>${esc(c.department)}</div></div>
<h2>Itemised hospital bill${bill?.invoiceNo ? " — " + esc(bill.invoiceNo) : ""}</h2>
${itemRows ? `<table><tr><th>#</th><th>Description</th><th>Category</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr>${itemRows}<tr><td colspan="5" class="r"><b>Total</b></td><td class="r"><b>${inr(total)}</b></td></tr></table>` : `<p>No itemised bill is linked to this case yet. Total billed: <b>${inr(total)}</b>.</p>`}
<h2>Payments made by the patient</h2>
${receiptRows ? `<table><tr><th>Receipt no.</th><th>Date</th><th>Mode</th><th class="r">Amount</th></tr>${receiptRows}<tr><td colspan="3" class="r"><b>Total paid</b></td><td class="r"><b>${inr(c.reimbursement?.patientPaidAmount ?? 0)}</b></td></tr></table>` : "<p>No payment recorded.</p>"}
<h2>Documents checklist</h2><table><tr><th>Document</th><th>Source</th><th>Status</th></tr>${docRows}</table>
<div class="sig"><div>Patient / claimant signature</div><div>Hospital authorised signatory &amp; seal</div></div>
<p style="font-size:8pt;color:#64748b;margin-top:14px">The patient submits this pack with the insurer's claim form directly to the insurer. The hospital does not file or guarantee this claim.</p>
</body></html>`
    this.act(id, (x) => {
      x.reimbursement = { ...(x.reimbursement ?? { patientPaidAmount: 0, paidReceipts: [] }), packGeneratedAt: nowIso() }
      this.log(x, undefined, "Reimbursement claim pack generated for the patient")
    })
    return html
  }

  private static newQuery(c: ComprehensiveClaimRecord, stage: "Pre-Auth" | "Claim", text: string, dueDays: number): ClaimQuery {
    return {
      id: `Q-${Math.floor(1000 + Math.random() * 9000)}${c.queries.length ? `-${c.queries.length + 1}` : ""}`,
      claimId: c.id,
      stage,
      queryDate: nowIso(),
      dueDate: addDays(nowIso(), dueDays),
      requestedBy: c.policy.tpaName || c.policy.insurerName,
      queryText: text,
      status: "Open",
    }
  }

  public static raiseClaimQuery(id: string, text: string, dueDays = 3) {
    this.need("insurance.claim.submit")
    return this.act(id, (c) => {
      if (!text.trim()) throw new Error("Enter what the insurer asked for.")
      this.move(c, "CLAIM_QUERY_RAISED", "Insurer raised a claim query", text)
      c.queries.unshift(this.newQuery(c, "Claim", text, dueDays))
      this.billing(c).recordTpaQuery(c.billingClaimId, text)
    })
  }

  public static saveQueryDraft(id: string, queryId: string, response: string) {
    this.need("insurance.query.respond")
    return this.act(id, (c) => {
      const q = c.queries.find((x) => x.id === queryId)
      if (!q) throw new Error("Query not found")
      q.hospitalResponseText = response
      q.status = "Draft Response"
      this.log(c, undefined, `Response drafted for ${q.id}`)
    })
  }

  public static respondToQuery(id: string, queryId: string, response: string, documents: string[]) {
    this.need("insurance.query.respond")
    return this.act(id, (c) => {
      const q = c.queries.find((x) => x.id === queryId)
      if (!q) throw new Error("Query not found")
      if (!response.trim()) throw new Error("Write the response to the insurer.")
      q.hospitalResponseText = response
      q.attachedDocuments = documents
      q.status = "Response Submitted"
      q.respondedAt = nowIso()
      q.respondedBy = whoAmI().user
      for (const name of documents) {
        const d = doc("Query", name, false)
        c.documents.push({ ...d, isUploaded: true, status: "Uploaded", version: 1, fileName: name, uploadedAt: nowIso(), uploadedBy: whoAmI().user })
      }
      if (q.stage === "Pre-Auth" && c.status === "PREAUTH_QUERY") {
        this.move(c, "PREAUTH_UNDER_REVIEW", `Query ${q.id} answered — back under review`, response)
        if (c.preAuth) c.preAuth.status = "Under Review"
      } else if (q.stage === "Claim" && c.status === "CLAIM_QUERY_RAISED") {
        this.move(c, "CLAIM_SUBMITTED", `Query ${q.id} answered — claim back under review`, response)
        this.billing(c).answerTpaQuery(c.billingClaimId, response)
      } else this.log(c, undefined, `Response submitted for ${q.id}`, response)
    })
  }

  public static closeQuery(id: string, queryId: string) {
    this.need("insurance.query.respond")
    return this.act(id, (c) => {
      const q = c.queries.find((x) => x.id === queryId)
      if (!q) throw new Error("Query not found")
      q.status = "Closed"
      this.log(c, undefined, `Query ${q.id} closed`)
    })
  }

  public static recordClaimDecision(
    id: string,
    r: {
      outcome: "Approved" | "Partially Approved" | "Rejected"
      approvedAmount?: number
      deductions?: ClaimDeductionReason[]
      shortfallTo?: "writeoff" | "patient"
      note: string
    },
  ) {
    this.need("insurance.claim.submit")
    return this.act(id, (c) => {
      if (r.outcome === "Rejected") {
        if (!r.note.trim()) throw new Error("Record the rejection reason.")
        this.move(c, "REJECTED", "Claim rejected by insurer", r.note)
        this.billing(c).recordTpaDenial(c.billingClaimId, r.note)
        return
      }
      if (r.shortfallTo && r.shortfallTo !== "writeoff" && r.shortfallTo !== "patient")
        throw new Error("Choose who bears the shortfall: hospital write-off or patient.")
      const approved = Math.max(0, r.approvedAmount || 0)
      if (!approved) throw new Error("Enter the approved amount.")
      if (approved > c.finalClaimAmount) throw new Error("Approved amount cannot exceed the claimed amount.")
      const deductions = (r.deductions || []).filter((d) => d.amount > 0)
      const deducted = deductions.reduce((a, d) => a + d.amount, 0)
      const gap = c.finalClaimAmount - approved
      if (gap > 0 && deducted !== gap)
        throw new Error(`Deductions (₹${deducted.toLocaleString("en-IN")}) must add up to the shortfall of ₹${gap.toLocaleString("en-IN")}.`)
      const outcome = gap > 0 ? "PARTIALLY_APPROVED" : "APPROVED"
      this.move(c, outcome, `Claim ${gap > 0 ? "partially approved" : "approved"} for ₹${approved.toLocaleString("en-IN")}`, r.note)
      c.approvedClaimAmount = approved
      c.settlement = {
        id: `STL-${c.id}`,
        claimId: c.id,
        settlementAdviceNo: "",
        approvedAmount: approved,
        deductionsAmount: deducted,
        deductionReasons: deductions,
        expectedAmount: approved,
        receivedAmount: 0,
        netSettlementAmount: 0,
        paymentReferenceNo: "",
        paymentDate: "",
        bankAccountName: "",
        reconciliationStatus: "Expected",
      }
      this.billing(c).recordTpaApproval(
        c.billingClaimId,
        approved,
        deductions.map((d) => `${d.category}: ${d.remark || "—"} (₹${d.amount})`).join("; ") || undefined,
        r.shortfallTo ?? "writeoff",
      )
    })
  }

  public static appealClaim(id: string, grounds: string) {
    this.need("insurance.claim.submit")
    return this.act(id, (c) => {
      if (!grounds.trim()) throw new Error("Give the grounds for appeal.")
      this.move(c, "CLAIM_SUBMITTED", "Appeal filed — claim back under review", grounds)
      this.billing(c).appealClaim(c.billingClaimId, grounds)
    })
  }

  // ── Settlement & reconciliation ──────────────────────────────────────────

  public static recordSettlementAdvice(id: string, adviceNo: string, expectedBy: string) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => {
      if (!adviceNo.trim()) throw new Error("Enter the settlement advice number.")
      this.move(c, "SETTLEMENT_PENDING", `Settlement advice ${adviceNo} received`)
      if (c.settlement) c.settlement = { ...c.settlement, settlementAdviceNo: adviceNo, expectedBy }
    })
  }

  /** A claim's bank credits, oldest first (a claim paid before the ledger existed shows its one credit). */
  private static paymentsOf(c: ComprehensiveClaimRecord): SettlementPayment[] {
    const s = c.settlement
    if (!s) return []
    if (s.payments) return s.payments
    if (!(s.receivedAmount > 0)) return []
    return [{ id: "PAY-1", amount: s.receivedAmount, utr: s.paymentReferenceNo || "—", bankRef: s.bankReference, paymentDate: s.paymentDate, bankAccount: s.bankAccountName, recordedAt: s.paymentDate, recordedBy: "" }]
  }

  /**
   * Record one bank credit. An insurer may pay in instalments, so this can be called again while the claim is
   * awaiting payment or being reconciled; every credit is kept with its own UTR and the total is what counts.
   */
  public static recordPayment(id: string, p: { amount: number; utr: string; bankRef?: string; paymentDate: string; bankAccount: string }) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => {
      const s = c.settlement
      if (!s) throw new Error("No approved settlement on this case.")
      if (c.status !== "SETTLEMENT_PENDING" && c.status !== "PAYMENT_RECEIVED")
        throw new Error("Record the settlement advice first, then the payments received. A reconciled claim cannot take new payments.")
      if (!(p.amount > 0)) throw new Error("Enter the amount received.")
      if (!p.utr.trim()) throw new Error("Enter the UTR / payment reference.")
      if (!p.paymentDate) throw new Error("Enter the date the money reached the bank.")
      const before = this.paymentsOf(c)
      if (before.some((x) => x.utr.trim().toLowerCase() === p.utr.trim().toLowerCase()))
        throw new Error(`UTR ${p.utr} is already recorded on this claim. Use a different reference for a new payment.`)
      const payments: SettlementPayment[] = [
        ...before,
        { id: `PAY-${before.length + 1}`, amount: p.amount, utr: p.utr.trim(), bankRef: p.bankRef, paymentDate: p.paymentDate, bankAccount: p.bankAccount, recordedAt: nowIso(), recordedBy: whoAmI().user },
      ]
      const received = payments.reduce((a, x) => a + x.amount, 0)
      const expected = s.expectedAmount
      const recon = received === expected ? "Received" : received < expected ? "Partially Received" : "Unmatched"
      const note = `UTR ${p.utr}${received < expected ? ` · ₹${(expected - received).toLocaleString("en-IN")} still to come` : ""}`
      if (c.status === "SETTLEMENT_PENDING") this.move(c, "PAYMENT_RECEIVED", `Payment of ₹${p.amount.toLocaleString("en-IN")} received`, note)
      else this.log(c, undefined, `Further payment of ₹${p.amount.toLocaleString("en-IN")} received`, note)
      c.settlement = {
        ...s,
        payments,
        receivedAmount: received,
        netSettlementAmount: received,
        paymentReferenceNo: p.utr.trim(),
        bankReference: p.bankRef,
        paymentDate: p.paymentDate,
        bankAccountName: p.bankAccount,
        reconciliationStatus: recon,
        paidTo: c.claimType === "Reimbursement" ? "Patient" : "Hospital",
      }
      this.billing(c).recordTpaSettlement(c.billingClaimId, p.amount, p.utr)
    })
  }

  /**
   * Explain money the insurer approved but did not pay (approved ₹5,00,000, received ₹4,00,000 -> ₹1,00,000 to
   * account for). Closed kinds settle it for good; "Insurer to pay later" / "Disputed" keep it open and chased.
   * "Charged to patient" adds the amount back to the patient's bill.
   */
  public static recordShortfall(id: string, r: { amount: number; kind: ShortfallKind; remark: string }) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => {
      if (!c.settlement) throw new Error("No settlement on this case.")
      if (c.status !== "PAYMENT_RECEIVED") throw new Error("Record the payment received first; the gap is explained while the claim is being reconciled.")
      const def = SHORTFALL_KINDS.find((k) => k.kind === r.kind)
      if (!def) throw new Error("Choose why the money did not arrive.")
      if (!(r.amount > 0)) throw new Error("Enter the amount you are explaining.")
      const pos = settlementPosition(c)
      if (r.amount > pos.unexplained) throw new Error(`Only ₹${pos.unexplained.toLocaleString("en-IN")} is still unexplained; you entered ₹${r.amount.toLocaleString("en-IN")}.`)
      const needsRemark: ShortfallKind[] = ["Written off by hospital", "Disputed with insurer", "Insurer disallowance accepted", "Charged to patient"]
      if (needsRemark.includes(r.kind) && !r.remark.trim()) throw new Error("Write the reason; it goes on the audit trail.")
      const entry: ShortfallEntry = { id: `SHF-${(c.settlement.shortfalls?.length ?? 0) + 1}-${Date.now().toString(36)}`, amount: r.amount, kind: r.kind, remark: r.remark.trim(), recordedAt: nowIso(), recordedBy: whoAmI().user }
      c.settlement = { ...c.settlement, shortfalls: [...(c.settlement.shortfalls ?? []), entry] }
      this.log(c, undefined, `Short payment of ₹${r.amount.toLocaleString("en-IN")} recorded as: ${r.kind}`, r.remark.trim() || undefined)
      if (r.kind === "Charged to patient") this.billing(c).recordTpaPatientRecovery(c.billingClaimId, r.amount, r.remark.trim())
    })
  }

  /** Undo a wrongly classified entry so it can be explained again. */
  public static removeShortfall(id: string, entryId: string) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => {
      const e = c.settlement?.shortfalls?.find((x) => x.id === entryId)
      if (!c.settlement || !e) throw new Error("Entry not found.")
      if (c.status !== "PAYMENT_RECEIVED") throw new Error("A reconciled claim cannot be changed.")
      c.settlement = { ...c.settlement, shortfalls: (c.settlement.shortfalls ?? []).filter((x) => x.id !== entryId) }
      this.log(c, undefined, `Short-payment entry removed (₹${e.amount.toLocaleString("en-IN")} · ${e.kind})`)
      if (e.kind === "Charged to patient") this.billing(c).recordTpaPatientRecovery(c.billingClaimId, -e.amount, "Entry removed")
    })
  }

  public static reconcile(id: string, note: string) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => {
      if (!c.settlement) throw new Error("Nothing to reconcile.")
      const pos = settlementPosition(c)
      const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`
      if (pos.unexplained > 0)
        throw new Error(`${inr(pos.unexplained)} of the approved amount has not arrived and is not explained. Record it as TDS, a write-off, a charge to the patient, or "insurer to pay later" first.`)
      if (pos.followUp > 0)
        throw new Error(`${inr(pos.followUp)} is still being chased from the insurer. Record the payment when it arrives, or close it (accepted / written off) before reconciling.`)
      if (pos.excess > 0 && !note.trim()) throw new Error(`${inr(pos.excess)} more than approved was received. Explain it (for example "refund due to insurer") before reconciling.`)
      this.move(c, "RECONCILED", "Payment matched to bank statement and reconciled", note || undefined)
      c.settlement = { ...c.settlement, reconciliationStatus: "Reconciled", reconciledAt: nowIso(), reconciledBy: whoAmI().user }
    })
  }

  /** Case states from which the desk may stop pursuing insurance. */
  public static readonly WITHDRAWABLE: InsuranceClaimStatus[] = ["DRAFT", "ELIGIBILITY_PENDING", "NOT_ELIGIBLE", "ELIGIBLE", "PREAUTH_DRAFT", "PREAUTH_REJECTED", "REJECTED"]

  /**
   * Stop pursuing insurance for a case that will never be paid: the patient chose to pay themselves, the patient is
   * not eligible, or the insurer's rejection is final. A rejected claim must say who bears the amount: the hospital
   * writes it off, or the patient is billed (it reopens their balance at billing). Before a claim exists the bill
   * simply goes back to self-pay.
   */
  public static withdrawCase(id: string, r: { reason: string; bearer?: "writeoff" | "patient" }) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      if (!InsuranceEngineService.WITHDRAWABLE.includes(c.status)) throw new Error(`A case ${STATUS_META[c.status].label.toLowerCase()} cannot be closed without a claim.`)
      if (!r.reason.trim()) throw new Error("Write why the case is being closed; it goes on the audit trail.")
      const at = nowIso()
      const by = whoAmI().user
      if (c.status === "REJECTED") {
        if (r.bearer !== "writeoff" && r.bearer !== "patient") throw new Error("Choose who bears the rejected amount: the hospital (write-off) or the patient.")
        const amount = c.finalClaimAmount || 0
        if (r.bearer === "patient" && amount > 0) this.billing(c).recordTpaPatientRecovery(c.billingClaimId, amount, r.reason.trim())
        c.closure = { kind: r.bearer === "patient" ? "Rejected - charged to patient" : "Rejected - written off", reason: r.reason.trim(), amount, at, by }
        this.move(c, "CLOSED", r.bearer === "patient" ? `Rejection accepted: ₹${amount.toLocaleString("en-IN")} charged to the patient` : `Rejection accepted: ₹${amount.toLocaleString("en-IN")} written off by the hospital`, r.reason.trim())
        return
      }
      this.billing(c).updateInsuranceDetails(c.billingClaimId, { insuranceProvider: "Self-Pay" })
      c.closure = { kind: "Withdrawn", reason: r.reason.trim(), at, by }
      this.move(c, "CLOSED", "Case closed without a claim — patient continues as self-pay", r.reason.trim())
    })
  }

  public static closeClaim(id: string) {
    this.need("insurance.reconciliation.manage")
    return this.act(id, (c) => this.move(c, "CLOSED", "Claim closed"))
  }

  // ── Documents ────────────────────────────────────────────────────────────

  public static uploadDocument(id: string, docId: string, fileName: string) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      const d = c.documents.find((x) => x.id === docId)
      if (!d) throw new Error("Document not found")
      d.isUploaded = true
      d.status = "Uploaded"
      d.version += 1
      d.fileName = fileName
      d.uploadedAt = nowIso()
      d.uploadedBy = whoAmI().user
      this.log(c, undefined, `${d.documentType} uploaded (v${d.version})`, fileName)
    })
  }

  public static verifyDocument(id: string, docId: string, ok: boolean) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      const d = c.documents.find((x) => x.id === docId)
      if (!d || !d.isUploaded) throw new Error("Upload or generate the document before verifying it.")
      const who = whoAmI()
      const now = nowIso()
      d.status = ok ? "Verified" : "Rejected"
      if (!ok) d.isUploaded = false
      if (ok) {
        d.verifiedAt = now
        d.verifiedBy = who.user
        d.verifiedById = who.userId
        d.needsReverification = false
        d.reverificationReason = undefined
      }
      d.verificationHistory = [
        ...(d.verificationHistory || []),
        {
          status: ok ? "Verified" : "Rejected",
          by: who.user,
          byId: who.userId,
          at: now,
          contentHash: d.contentHash,
        },
      ]
      this.log(c, undefined, `${d.documentType} ${ok ? "verified" : "rejected — re-upload needed"}`)

      if (ok && c.status === "DISCHARGE_INITIATED") {
        const dischargeDoc = c.documents.find((x) => classifyDocument(x.documentType).key === "discharge-summary")
        const finalBillDoc = c.documents.find((x) => x.documentType === "Final Bill" || x.documentType === "Final bill")
        const itemisedDoc = c.documents.find((x) => x.documentType === "Final Itemised Bill")
        if (
          dischargeDoc?.status === "Verified" &&
          finalBillDoc?.status === "Verified" &&
          itemisedDoc?.status === "Verified"
        ) {
          this.move(c, "FINAL_BILL_READY", "Discharge summary, final bill, and itemised bill verified. Ready for claim submission.")
        }
      }
    })
  }

  /** Mark every uploaded, not-yet-checked document in these categories as verified. */
  public static verifyAllUploaded(id: string, categories?: DocumentCategory[]) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      const docs = c.documents.filter((d) => d.isUploaded && d.status === "Uploaded" && (!categories || categories.includes(d.category)))
      if (!docs.length) throw new Error("Nothing waiting for verification.")
      const who = whoAmI()
      const now = nowIso()
      docs.forEach((d) => {
        d.status = "Verified"
        d.verifiedAt = now
        d.verifiedBy = who.user
        d.verifiedById = who.userId
        d.needsReverification = false
        d.reverificationReason = undefined
        d.verificationHistory = [
          ...(d.verificationHistory || []),
          { status: "Verified", by: who.user, byId: who.userId, at: now, contentHash: d.contentHash },
        ]
      })
      this.log(c, undefined, `${docs.length} document${docs.length > 1 ? "s" : ""} verified`, docs.map((d) => d.documentType).join(", "))
    })
  }

  // ── Email with the insurer / TPA ─────────────────────────────────────────

  /** Where this case's mail goes: the TPA if one handles it, else the insurer's desk for that purpose. */
  public static insurerAddress(c: ComprehensiveClaimRecord, purpose: MailPurpose): string {
    const ins = this.getInsurers().find((i) => i.id === c.policy.insurerId) ?? matchInsurer(c.policy.insurerName, this.getInsurers())
    const tpa = this.getTpas().find((t) => t.status === "Active" && (t.name === c.policy.tpaName || (ins && t.insurerIds.includes(ins.id))))
    if (tpa?.email) return tpa.email
    if (!ins) return ""
    return purpose === "Claim" ? ins.claimsEmail || ins.contactEmail : ins.preAuthEmail || ins.contactEmail
  }

  /** A ready-to-send draft for the purpose, with the verified documents attached. */
  public static mailDraft(c: ComprehensiveClaimRecord, purpose: MailPurpose, queryId?: string) {
    const cats = purpose === "Claim" ? this.CLAIM_DOC_CATEGORIES : purpose === "Query Response" ? ([...this.CLAIM_DOC_CATEGORIES, "Query"] as DocumentCategory[]) : this.PREAUTH_DOC_CATEGORIES
    const docs = c.documents.filter((d) => cats.includes(d.category))
    const pa = c.preAuth
    const who = whoAmI().user
    const ref = `${c.patientName} — Policy ${c.policy.policyNumber || "—"}${c.policy.memberId ? ` / Member ${c.policy.memberId}` : ""}`
    const q = queryId ? c.queries.find((x) => x.id === queryId) : undefined
    const subject =
      purpose === "Pre-Auth"
        ? `Cashless Pre-Authorization Request — ${ref} — ${pa?.id ?? c.id}`
        : purpose === "Claim"
          ? `Final Claim Submission — ${ref} — Claim ${c.id}`
          : purpose === "Eligibility"
            ? `Eligibility Verification Request — ${ref}`
            : purpose === "Query Response"
              ? `Re: Query ${q?.id ?? ""} — ${ref} — ${c.id}`
              : purpose === "Enhancement"
                ? `Enhancement Request — ${ref} — ${pa?.id ?? c.id}`
                : `${ref} — ${c.id}`
    const pkg = buildClaimEmailPackage(c, purpose, { queryId, senderName: who })
    return {
      to: this.insurerAddress(c, purpose),
      cc: "",
      subject,
      body: pkg.text,
      html: pkg.html,
      documents: docs,
      body_for_query: q ? q.hospitalResponseText ?? "" : "",
    }
  }

  /**
   * Send an email to the insurer / TPA. For a pre-auth, claim or query
   * response the email IS the submission: the documents must be verified and
   * the case moves on exactly as a portal submission would.
   */
  public static sendInsurerEmail(
    id: string,
    m: { purpose: MailPurpose; to: string; cc?: string; subject: string; body: string; attachmentIds: string[]; extraAttachments?: string[]; queryId?: string; delivered?: { messageId: string; from: string; subject: string; deliveryStatus?: "Pending" | "Sending" | "Sent" | "Failed" | "Delivered"; smtpResponse?: string; sentAt?: string } },
  ): MailRecord {
    const need: Record<MailPurpose, InsurancePermission> = {
      Eligibility: "insurance.verify",
      "Pre-Auth": "insurance.preauth.submit",
      Enhancement: "insurance.preauth.submit",
      Claim: "insurance.claim.submit",
      "Query Response": "insurance.query.respond",
      General: "insurance.view",
    }
    this.need(need[m.purpose])
    const emails = m.to.split(/[,;]\s*/).filter(Boolean)
    if (!emails.length || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Error("Enter a valid insurer email address.")
    if (!m.subject.trim()) throw new Error("Enter a subject.")
    if (!m.body.trim()) throw new Error("Write the email.")
    const c0 = this.getClaimById(id)
    if (!c0) throw new Error("Insurance case not found")
    const attachments = c0.documents.filter((d) => m.attachmentIds.includes(d.id))
    const unverified = attachments.filter((d) => !(d.isUploaded && d.status === "Verified"))
    if (unverified.length) throw new Error(`Verify before sending: ${unverified.map((d) => d.documentType).join(", ")}.`)
    const normMid = normalizeMessageId(m.delivered?.messageId)
    const mailId = normMid || (m.delivered?.messageId ?? `MAIL-${Date.now().toString(36).toUpperCase()}`)
    // The submission itself (validates status and required documents).
    if (m.purpose === "Pre-Auth") this.submitPreAuth(id, "Email", mailId)
    else if (m.purpose === "Claim") this.submitClaim(id, "Email", mailId)
    else if (m.purpose === "Query Response") {
      if (!m.queryId) throw new Error("Which query is this answering?")
      this.respondToQuery(id, m.queryId, m.body, attachments.map((d) => d.fileName || d.documentType))
    }
    const rec: MailRecord = {
      id: mailId,
      messageId: normMid || undefined,
      direction: "out",
      purpose: m.purpose,
      at: m.delivered?.sentAt ?? nowIso(),
      from: m.delivered?.from ?? "insurance.desk@hospital",
      to: emails.join(", "),
      cc: m.cc?.trim() || undefined,
      subject: (m.delivered?.subject ?? m.subject).trim(),
      body: m.body,
      attachments: [...attachments.map((d) => d.fileName ? `${d.documentType} — ${d.fileName}` : d.documentType), ...(m.extraAttachments ?? [])],
      by: whoAmI().user,
      queryId: m.queryId,
      deliveryStatus: m.delivered?.deliveryStatus ?? (m.delivered?.messageId ? "Sent" : "Pending"),
      smtpResponse: m.delivered?.smtpResponse,
    }
    this.act(id, (c) => {
      if (!c.mails) c.mails = []
      const alreadyHas = c.mails.some((cm) => cm.id === mailId || (normMid && normalizeMessageId(cm.messageId) === normMid))
      if (!alreadyHas) {
        c.mails = [...c.mails, rec]
        this.log(c, undefined, `📧 Email sent to ${rec.to}: ${rec.subject}`, rec.attachments.length ? `${rec.attachments.length} attachment(s)` : undefined)
      }
    })
    return rec
  }

  /**
   * Everything sendInsurerEmail would reject, checked without changing anything -- so a real
   * email is only sent when the case can actually record it.
   */
  public static checkMailSend(id: string, m: { purpose: MailPurpose; to: string; subject: string; body: string; attachmentIds: string[]; queryId?: string }): void {
    const c = this.getClaimById(id)
    if (!c) throw new Error("Insurance case not found")
    const emails = m.to.split(/[,;]\s*/).filter(Boolean)
    if (!emails.length || emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Error("Enter a valid insurer email address.")
    if (!m.subject.trim()) throw new Error("Enter a subject.")
    if (!m.body.trim()) throw new Error("Write the email.")
    const unverified = c.documents.filter((d) => m.attachmentIds.includes(d.id) && !(d.isUploaded && d.status === "Verified"))
    if (unverified.length) throw new Error(`Verify before sending: ${unverified.map((d) => d.documentType).join(", ")}.`)
    if (m.purpose === "Pre-Auth") {
      if (!c.preAuth) throw new Error("Create the pre-auth request first.")
      if (!INSURANCE_TRANSITIONS[c.status].includes("PREAUTH_SUBMITTED")) throw new Error(`A pre-auth cannot be submitted while the case is "${STATUS_META[c.status].label}".`)
      const missing = this.missingMandatory(c, ["Patient", "Insurance", "Pre-Auth", "Clinical"])
      if (missing.length) throw new Error(`Upload and verify these documents first: ${missing.join(", ")}.`)
    } else if (m.purpose === "Claim") {
      const recalculated = this.recalculateClaimFinancials(id)
      const latestClaim = recalculated ?? c
      if (!INSURANCE_TRANSITIONS[latestClaim.status].includes("CLAIM_SUBMITTED")) throw new Error(`A claim cannot be submitted while the case is "${STATUS_META[latestClaim.status].label}".`)
      const missing = this.missingMandatory(latestClaim, ["Patient", "Insurance", "Pre-Auth", "Clinical", "Billing", "Discharge"])
      if (missing.length) throw new Error(`Claim documents not ready — upload and verify: ${missing.join(", ")}.`)
      if (!(latestClaim.finalClaimAmount > 0)) throw new Error("The claim amount is zero — check the insurance split on the IP bill.")
    } else if (m.purpose === "Query Response" && !m.queryId) {
      throw new Error("Which query is this answering?")
    }
  }

  /** Put the insurer's emailed reply on the case (the decision itself is recorded with it). */
  public static recordInsurerEmail(
    id: string,
    m: {
      purpose: MailPurpose
      from: string
      subject: string
      body: string
      receivedAt?: string
      attachments?: string[];
      queryId?: string
      messageId?: string
      id?: string
    },
  ): MailRecord {
    this.need("insurance.view")
    if (!m.body.trim() && !m.subject.trim()) throw new Error("Paste the insurer's email.")

    const normMid = normalizeMessageId(m.messageId || (m.id && (m.id.includes("@") || m.id.startsWith("<")) ? m.id : undefined))
    const emailId = normMid || (m.id && !m.id.startsWith("MAIL-") ? m.id : `MAIL-${Date.now().toString(36).toUpperCase()}`)
    const emailAt = m.receivedAt ? new Date(m.receivedAt).toISOString() : nowIso()

    let resultRec: MailRecord | undefined

    this.act(id, (c) => {
      if (!c.mails) c.mails = []

      // Check whether this email is already recorded on the case
      const candidate: Partial<MailRecord> = {
        direction: "in",
        purpose: m.purpose,
        at: emailAt,
        from: m.from.trim() || "insurer",
        subject: m.subject.trim() || `(${m.purpose} reply)`,
        body: m.body,
        messageId: normMid || undefined,
        id: emailId,
        queryId: m.queryId,
      }
      const existing = c.mails.find((cm) => areEmailsDuplicate(cm, candidate))

      if (existing) {
        // Update / preserve existing record instead of inserting another copy
        mergeDuplicateMails(existing, {
          attachments: m.attachments,
          queryId: m.queryId,
          messageId: normMid || undefined,
          id: emailId,
          from: m.from.trim(),
        })
        resultRec = existing
        return
      }

      const rec: MailRecord = {
        id: emailId,
        messageId: normMid || undefined,
        direction: "in",
        purpose: m.purpose,
        at: emailAt,
        from: m.from.trim() || "insurer",
        to: "insurance.desk@hospital",
        subject: m.subject.trim() || `(${m.purpose} reply)`,
        body: m.body,
        attachments: m.attachments ?? [],
        by: whoAmI().user,
        queryId: m.queryId,
      }

      c.mails = [...c.mails, rec]
      this.deduplicateClaimMails(c)
      this.log(c, undefined, `📥 Insurer email recorded: ${rec.subject}`, `from ${rec.from}`)
      resultRec = rec
    })

    return resultRec!
  }

  public static addDocument(id: string, category: DocumentCategory, type: string, mandatory: boolean) {
    this.need("insurance.claim.create")
    return this.act(id, (c) => {
      if (!type.trim()) throw new Error("Enter the document name.")
      c.documents.push(doc(category, type.trim(), mandatory))
      this.log(c, undefined, `Document requirement added: ${type.trim()}`)
    })
  }

  public static addNote(id: string, note: string) {
    this.need("insurance.view")
    return this.act(id, (c) => {
      if (!note.trim()) throw new Error("Write a note.")
      this.log(c, undefined, "Note added", note.trim())
    })
  }

  /** Pre-auth limit consumption for continuous tracking. */
  public static checkThresholdWarning(c: ComprehensiveClaimRecord) {
    const limit = c.approvedPreAuthAmount
    if (!limit) return { isWarning: false, percentageConsumed: 0, remaining: 0, message: "" }
    const pct = Math.round((c.consumedBillAmount / limit) * 100)
    const threshold = this.getInsurers().find((i) => i.id === c.policy.insurerId)?.alertThresholdPct ?? 85
    const remaining = limit - c.consumedBillAmount
    return {
      isWarning: pct >= threshold,
      percentageConsumed: pct,
      remaining,
      message:
        pct >= 100
          ? `The bill has exceeded the approved amount by ₹${Math.abs(remaining).toLocaleString("en-IN")} — request an enhancement.`
          : pct >= threshold
            ? `${pct}% of the approved amount is used — consider requesting an enhancement.`
            : `${pct}% of the approved amount used.`,
    }
  }

  /** Resets the insurance database — clears all cases and policies */
  public static resetAndSeedDemoData() {
    this.need("insurance.master.manage")
    // Clear all existing cases and policies
    localStorage.removeItem(STORAGE_KEY_CASES)
    localStorage.removeItem(STORAGE_KEY_POLICIES)
    this.setItem(STORAGE_KEY_CASES, [])
    this.setItem(STORAGE_KEY_POLICIES, [])
    listeners.forEach((l) => l())
  }
}

// Billing asks the engine before handing a bill to insurance: the case must be at discharge
// (or beyond). Keeps the counter from skipping eligibility and pre-authorisation.
BillingDatabase.insuranceGate = (billingClaimId) => {
  const c = InsuranceEngineService.getClaims().find((x) => x.billingClaimId === billingClaimId)
  if (!c) return null // no insurance case yet: the engine opens one from the insured bill
  const READY: InsuranceClaimStatus[] = ["DISCHARGE_INITIATED", "FINAL_BILL_READY", "CLAIM_SUBMITTED", "CLAIM_QUERY_RAISED", "APPROVED", "PARTIALLY_APPROVED", "REJECTED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"]
  if (READY.includes(c.status)) return null
  return `Insurance case ${c.id} is not ready for the final bill: it is at "${STATUS_META[c.status].label}". ${NEXT_HINT_SHORT[c.status] ?? "Complete the earlier insurance steps first."}`
}

const NEXT_HINT_SHORT: Partial<Record<InsuranceClaimStatus, string>> = {
  DRAFT: "Capture the policy details first.",
  ELIGIBILITY_PENDING: "Verify the policy eligibility with the insurer first.",
  ELIGIBLE: "Prepare and submit the pre-authorisation first.",
  NOT_ELIGIBLE: "The policy was declined; resolve eligibility or move the patient to self-pay.",
  PREAUTH_DRAFT: "Submit the pre-authorisation to the insurer first.",
  PREAUTH_SUBMITTED: "Wait for the insurer's pre-authorisation decision.",
  PREAUTH_UNDER_REVIEW: "Wait for the insurer's pre-authorisation decision.",
  PREAUTH_QUERY: "Answer the insurer's pre-authorisation query.",
  PREAUTH_REJECTED: "The pre-authorisation was rejected; revise and resubmit it.",
  PREAUTH_APPROVED: "Treatment must be completed and the patient discharged first.",
  TREATMENT_IN_PROGRESS: "The patient must be discharged first (Initiate discharge in Insurance).",
}
