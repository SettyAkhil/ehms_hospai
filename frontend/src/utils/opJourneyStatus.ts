import type { DBOPEncounter } from "../services/db"
import { BillingDatabase, type ClaimRecord } from "../services/billingDb"
import { opRegistrationFee, opConsultationFee } from "../services/opFees"

export type MilestoneStatus =
  | "Completed"
  | "Paid"
  | "Settled"
  | "Partially Paid"
  | "In Progress"
  | "Ordered"
  | "Pending"
  | "Failed"
  | "Not Required"

export interface OpJourneyMilestone {
  num: number
  key:
    | "registration"
    | "registration_fee"
    | "vitals"
    | "consultation"
    | "consultation_fee"
    | "orders"
    | "billing"
    | "visit_completion"
  title: string
  time: string
  detail: string
  status: MilestoneStatus
}

export interface OpJourneyStatusSummary {
  milestones: OpJourneyMilestone[]
  vitalsRecorded: boolean
  consultationCompleted: boolean
  consultationInProgress: boolean
  rxCount: number
  labCount: number
  radCount: number
  totalOrdersCount: number
  completedOrdersCount: number
  claim: ClaimRecord | null
  registrationFee: number
  consultationFee: number
  billedAmount: number
  paidAmount: number
  dueAmount: number
  billingSettlementStatus: "Pending" | "Partially Paid" | "Settled"
  registrationFeeStatus: "Paid" | "Pending" | "Failed" | "Not Required"
  consultationFeeStatus: "Paid" | "Pending" | "Failed" | "Not Required"
}

const cleanId = (v?: string | null) =>
  String(v || "")
    .trim()
    .toLowerCase()
    .replace(/^(clm-|inv-|enc-)/, "")

const normUmr = (v?: string | null) =>
  String(v || "")
    .trim()
    .toUpperCase()

/** True only when at least one actual vital sign value has been recorded and saved. */
export function hasActualVitalsValues(vitals?: Partial<DBOPEncounter["vitals"]> | null): boolean {
  if (!vitals) return false
  const valid = (val: unknown) => {
    if (val === undefined || val === null) return false
    const s = String(val).trim()
    return s !== "" && s !== "--" && s !== "—" && s !== "0"
  }
  return (
    valid(vitals.bp) ||
    valid(vitals.pulse) ||
    valid(vitals.temp) ||
    valid(vitals.spo2) ||
    valid(vitals.weight) ||
    valid((vitals as any).respRate)
  )
}

/** Find the persisted Billing claim strictly linked to this patient and OP encounter. */
export function findPersistedEncounterClaim(
  encounter: DBOPEncounter,
  claims: ClaimRecord[],
): ClaimRecord | null {
  const encUmr = normUmr(encounter.umr)
  const encIdLower = String(encounter.id || "").trim().toLowerCase()
  const encClean = cleanId(encounter.id)
  const opClean = cleanId(encounter.opNumber)

  // Only consider claims that have been persisted (have payments, serverInvoiceId, or stored in Billing)
  // and belong to this exact patient + OP encounter (never IP/ER/other encounters).
  const isOpOrDiag = (c: ClaimRecord) =>
    c.department === "Outpatient" || c.department === "Laboratory" || c.department === "Radiology"

  const matchesPatient = (c: ClaimRecord) => {
    const cUmr = normUmr(c.patientId || c.mrn)
    return !encUmr || !cUmr || cUmr === encUmr
  }

  // 1. Exact encounterId / CLM-<encounterId> match
  const exact = claims.find((c) => {
    if (!isOpOrDiag(c) || !matchesPatient(c)) return false
    if (c.id === `CLM-${encounter.id}`) return true
    if (c.encounterId && c.encounterId.trim().toLowerCase() === encIdLower) return true
    if (encClean && cleanId(c.encounterId) === encClean) return true
    return false
  })
  if (exact) return exact

  // 2. Fallback to opNumber match ONLY if patient UMR also matches
  if (opClean && encUmr) {
    const byOp = claims.find((c) => {
      if (!isOpOrDiag(c)) return false
      const cUmr = normUmr(c.patientId || c.mrn)
      if (cUmr !== encUmr) return false
      if (c.encounterId && cleanId(c.encounterId) !== opClean && cleanId(c.encounterId) !== encClean) return false
      return (
        c.id === `CLM-${encounter.opNumber}` ||
        c.invoiceNo === `INV-${encounter.opNumber}` ||
        cleanId(c.encounterId) === opClean
      )
    })
    if (byOp) return byOp
  }

  return null
}

function readLocalArray(key: string): any[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return []
    const raw = window.localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function computeOpJourneyStatus(
  encounter: DBOPEncounter,
  opts?: { claims?: ClaimRecord[]; labOrders?: any[]; radStudies?: any[] },
): OpJourneyStatusSummary {
  const ts = encounter.timestamps || ({} as NonNullable<typeof encounter.timestamps>)
  const claims = opts?.claims ?? BillingDatabase.load<ClaimRecord[]>("hosp_billing_claims_inr_v11", [])
  const claim = findPersistedEncounterClaim(encounter, claims)

  // 1. Patient Registration
  const registrationCompleted = Boolean(encounter.id && encounter.umr)

  // 2. Vitals (strictly from actual saved vital values, never from timestamps or doctor allocation)
  const vitalsRecorded = hasActualVitalsValues(encounter.vitals)

  // 3. Doctor Consultation
  const CONSULT_DONE_STATUSES = new Set([
    "Consultation Completed",
    "Post-Consultation",
    "Awaiting Billing",
    "Awaiting Investigation",
    "Billing Completed",
    "OP Completed",
  ])
  const consultationCompleted =
    Boolean(ts.consultationEnd) || CONSULT_DONE_STATUSES.has(String(encounter.status))
  const consultationInProgress =
    !consultationCompleted &&
    (String(encounter.status) === "Under Consultation" ||
      String(encounter.status) === "Doctor Assigned" ||
      String(encounter.status) === "Vitals Recorded" ||
      String(encounter.status) === "Awaiting Consultation" ||
      String(encounter.status) === "In Queue" ||
      Boolean((encounter.assignedDoctor || "").trim()))

  // 4. Billing & Payments (strictly from persisted Billing claim & PaymentRecords)
  const regFee = opRegistrationFee(encounter)
  const consultFee = opConsultationFee(encounter)

  const persistedPayments = claim?.payments || []
  const billedAmount = claim && Number(claim.totalAmount) > 0 ? Math.round(Number(claim.totalAmount)) : 0
  const paidAmount =
    claim && persistedPayments.length > 0
      ? Math.round(persistedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0))
      : 0
  const dueAmount = billedAmount > 0 ? Math.max(0, billedAmount - paidAmount) : 0

  let billingSettlementStatus: "Pending" | "Partially Paid" | "Settled" = "Pending"
  if (billedAmount > 0 && paidAmount > 0) {
    billingSettlementStatus = dueAmount === 0 ? "Settled" : "Partially Paid"
  }

  const rawPaymentFailed = String(encounter.billing?.status || "").toLowerCase() === "failed"
  const regItem = claim?.items?.find((it) => it.category === "Registration")
  const consultItem = claim?.items?.find((it) => it.category === "Consultation")
  const expectedRegAmount = regItem ? Math.round(Number(regItem.total) || 0) : regFee
  const expectedConsultAmount = consultItem ? Math.round(Number(consultItem.total) || 0) : consultFee

  let registrationFeeStatus: "Paid" | "Pending" | "Failed" | "Not Required" = "Pending"
  if (rawPaymentFailed) {
    registrationFeeStatus = "Failed"
  } else if (expectedRegAmount <= 0 && !regItem) {
    registrationFeeStatus = "Not Required"
  } else if (claim && persistedPayments.length > 0 && paidAmount >= expectedRegAmount && expectedRegAmount > 0) {
    registrationFeeStatus = "Paid"
  }

  let consultationFeeStatus: "Paid" | "Pending" | "Failed" | "Not Required" = "Pending"
  if (rawPaymentFailed) {
    consultationFeeStatus = "Failed"
  } else if (expectedConsultAmount <= 0 && !consultItem && consultationCompleted) {
    consultationFeeStatus = "Not Required"
  } else if (
    claim &&
    persistedPayments.length > 0 &&
    expectedConsultAmount > 0 &&
    (dueAmount === 0 || paidAmount >= expectedRegAmount + expectedConsultAmount)
  ) {
    consultationFeeStatus = "Paid"
  }

  // 5. Prescriptions & Diagnostic Orders (matched strictly to this patient + encounter)
  const rxCount = (encounter.prescription || []).length
  const encUmr = normUmr(encounter.umr)
  const encClean = cleanId(encounter.id)
  const opClean = cleanId(encounter.opNumber)

  const matchesEncOrder = (o: any) => {
    const oUmr = normUmr(o?.umr || o?.patientId || o?.mrn)
    if (encUmr && oUmr && oUmr !== encUmr) return false
    const oEnc = cleanId(o?.encounterId)
    const oOp = cleanId(o?.opNumber)
    return Boolean(
      (oEnc && (oEnc === encClean || (opClean && oEnc === opClean))) ||
        (oOp && opClean && oOp === opClean),
    )
  }

  const allLab = opts?.labOrders ?? readLocalArray("hospai_lab_orders_v2")
  const allRad = opts?.radStudies ?? readLocalArray("hospai_rad_studies_v1")
  const matchedLab = allLab.filter(matchesEncOrder)
  const matchedRad = allRad.filter(matchesEncOrder)

  const labCount =
    matchedLab.length > 0
      ? matchedLab.reduce((s, o) => s + ((o.tests || []).length || 1), 0)
      : (encounter.investigations || []).filter((t) => !/x-ray|ct|mri|ultrasound|usg|ecg|scan/i.test(t)).length
  const radCount =
    matchedRad.length > 0
      ? matchedRad.length
      : (encounter.investigations || []).filter((t) => /x-ray|ct|mri|ultrasound|usg|ecg|scan/i.test(t)).length
  const totalOrdersCount = labCount + radCount
  const completedLab = matchedLab.filter((o) =>
    ["Completed", "Verified", "Released", "Reported"].includes(String(o.status || "")),
  ).length
  const completedRad = matchedRad.filter((s) =>
    ["Completed", "Reported", "Verified"].includes(String(s.status || "")),
  ).length
  const completedOrdersCount = completedLab + completedRad

  let ordersStatus: MilestoneStatus = "Pending"
  if (rxCount === 0 && totalOrdersCount === 0) {
    ordersStatus = consultationCompleted ? "Not Required" : "Pending"
  } else if (
    totalOrdersCount > 0 &&
    matchedLab.length + matchedRad.length > 0 &&
    completedOrdersCount >= matchedLab.length + matchedRad.length
  ) {
    ordersStatus = "Completed"
  } else {
    ordersStatus = "Ordered"
  }

  // 6. Visit Completion
  const visitCompleted =
    String(encounter.status) === "OP Completed" &&
    consultationCompleted &&
    (billedAmount === 0 || billingSettlementStatus === "Settled")

  const v = encounter.vitals || {}
  const vitalsDetail = vitalsRecorded
    ? [
        v.bp ? `BP: ${v.bp}` : "",
        v.pulse ? `Pulse: ${v.pulse} bpm` : "",
        v.temp ? `Temp: ${v.temp} °F` : "",
        v.spo2 ? `SpO2: ${v.spo2}%` : "",
      ]
        .filter(Boolean)
        .join(", ")
    : "Vitals not recorded yet."

  const ordersDetailParts: string[] = []
  ordersDetailParts.push(`Prescriptions: ${rxCount > 0 ? `${rxCount} ordered` : "0 (Not ordered)"}`)
  ordersDetailParts.push(
    `Diagnostic Tests: ${
      totalOrdersCount > 0
        ? `${totalOrdersCount} ordered${completedOrdersCount > 0 ? `, ${completedOrdersCount} completed` : ""}`
        : "0 (Not ordered)"
    }`,
  )

  const latestPay = persistedPayments[persistedPayments.length - 1]
  const milestones: OpJourneyMilestone[] = [
    {
      num: 1,
      key: "registration",
      title: "Patient Registration",
      time: registrationCompleted ? ts.registration || encounter.registrationTime || "—" : "—",
      detail: registrationCompleted
        ? `UMR ${encounter.umr} · OP #${encounter.opNumber || encounter.queueToken || "—"} registered.`
        : "Registration not completed.",
      status: registrationCompleted ? "Completed" : "Pending",
    },
    {
      num: 2,
      key: "registration_fee",
      title: "Registration Fee",
      time: registrationFeeStatus === "Paid" ? latestPay?.paymentDate || ts.billingCompleted || "—" : "—",
      detail:
        registrationFeeStatus === "Paid"
          ? `₹${expectedRegAmount} paid${latestPay?.receiptNo ? ` (${latestPay.receiptNo})` : ""}.`
          : registrationFeeStatus === "Failed"
          ? "Registration fee payment failed."
          : registrationFeeStatus === "Not Required"
          ? "No registration fee applicable."
          : `₹${expectedRegAmount} pending payment.`,
      status: registrationFeeStatus,
    },
    {
      num: 3,
      key: "vitals",
      title: "Vitals",
      time: vitalsRecorded ? ts.vitalsRecorded || "Recorded" : "—",
      detail: vitalsDetail,
      status: vitalsRecorded ? "Completed" : "Pending",
    },
    {
      num: 4,
      key: "consultation",
      title: "Doctor Consultation",
      time: consultationCompleted ? ts.consultationEnd || "—" : "—",
      detail: consultationCompleted
        ? encounter.diagnosis
          ? `Diagnosis: ${encounter.diagnosis}${encounter.icd10 ? ` [ICD-10: ${encounter.icd10}]` : ""}.`
          : "Consultation completed."
        : consultationInProgress
        ? `In progress${encounter.assignedDoctor ? ` with ${encounter.assignedDoctor}` : ""}.`
        : "Consultation not started yet.",
      status: consultationCompleted ? "Completed" : consultationInProgress ? "In Progress" : "Pending",
    },
    {
      num: 5,
      key: "consultation_fee",
      title: "Consultation Fee",
      time: consultationFeeStatus === "Paid" ? latestPay?.paymentDate || ts.billingCompleted || "—" : "—",
      detail:
        consultationFeeStatus === "Paid"
          ? `₹${expectedConsultAmount} paid${latestPay?.receiptNo ? ` (${latestPay.receiptNo})` : ""}.`
          : consultationFeeStatus === "Failed"
          ? "Consultation fee payment failed."
          : consultationFeeStatus === "Not Required"
          ? "No consultation fee applicable."
          : `₹${expectedConsultAmount} pending payment.`,
      status: consultationFeeStatus,
    },
    {
      num: 6,
      key: "orders",
      title: "Prescriptions & Diagnostic Tests",
      time: rxCount > 0 || totalOrdersCount > 0 ? ts.consultationEnd || "—" : "—",
      detail: ordersDetailParts.join(" · "),
      status: ordersStatus,
    },
    {
      num: 7,
      key: "billing",
      title: "Billing Settlement",
      time: billingSettlementStatus !== "Pending" ? latestPay?.paymentDate || ts.billingCompleted || "—" : "—",
      detail:
        billedAmount > 0
          ? `Billed: ₹${billedAmount} · Paid: ₹${paidAmount} · Due: ₹${dueAmount}${claim?.invoiceNo ? ` (${claim.invoiceNo})` : ""}.`
          : "No bill generated yet.",
      status: billingSettlementStatus,
    },
    {
      num: 8,
      key: "visit_completion",
      title: "Visit Completion",
      time: visitCompleted ? ts.visitCompleted || "—" : "—",
      detail: visitCompleted ? "OP visit completed." : "Visit still in progress.",
      status: visitCompleted ? "Completed" : "Pending",
    },
  ]

  return {
    milestones,
    vitalsRecorded,
    consultationCompleted,
    consultationInProgress,
    rxCount,
    labCount,
    radCount,
    totalOrdersCount,
    completedOrdersCount,
    claim,
    registrationFee: expectedRegAmount,
    consultationFee: expectedConsultAmount,
    billedAmount,
    paidAmount,
    dueAmount,
    billingSettlementStatus,
    registrationFeeStatus,
    consultationFeeStatus,
  }
}
