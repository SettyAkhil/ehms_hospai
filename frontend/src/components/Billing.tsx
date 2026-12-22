import React, { useState, useEffect, useMemo, useRef } from "react"
import { PriceMaster } from "../services/priceMaster"
import { DiagnosticTariffDatabase } from "../services/diagnosticTariffDb"
import { BedDatabase } from "../services/bedDb"
import { getServiceCatalogue, getOrderableTests } from "./DoctorWorkflow"
import {
  BillingDatabase,
  BILLING_PAYMENT_FAILED_EVENT,
  ClaimRecord,
  DepartmentType,
  isCashlessEligible,
  InvoiceItem,
  PaymentRecord,
} from "../services/billingDb"
import HospitalReceiptModal from "./HospitalReceiptModal"
import { SendToPatientButton } from "./messaging/SendToPatientDialog"
import { billMessageVars, buildBillDocument } from "../lib/patientDocuments"
import {
  BillingHeader,
  KpiTile,
  PanelTitle,
  headerBtnSoft,
  headerBtnSolid,
} from "./billing/BillingChrome"
import BillToInsurance from "./billing/BillToInsurance"
import ClaimPanel, {
  claimStage,
  isBilledToInsurance,
  isInsured,
} from "./insurance/ClaimPanel"
import {
  BedDouble,
  Download,
  FileStack,
  Hourglass,
  IndianRupee,
  Plus,
  Siren,
  Stethoscope,
  TrendingUp,
  Banknote,
  Check,
  CheckCircle2,
  CreditCard,
  Landmark,
  Printer,
  Receipt,
  Search,
  ShieldCheck,
  Smartphone,
  Wallet,
  X,
  ArrowRight,
  ArrowLeft,
  Calendar,
  Clock,
  User,
  Users,
} from "lucide-react"
import { apiFetch } from "../lib/api"

const DEPARTMENTS: { label: string ;value: DepartmentType | "All" }[] = [
  { label: "All Departments", value: "All" },
  { label: "Emergency (ER)", value: "Emergency" },
  { label: "Inpatient Wards", value: "Inpatient" },
  { label: "ICU", value: "ICU" },
  { label: "Surgery & OT", value: "Surgery" },
  { label: "Outpatient (OP)", value: "Outpatient" },
  { label: "Radiology & Imaging", value: "Radiology" },
  { label: "Laboratory", value: "Laboratory" },
  { label: "Pharmacy", value: "Pharmacy" },
]

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
] as const

export type DateFilterType =
  | "all"
  | "today"
  | "yesterday"
  | "this_month"
  | "last_month"
  | "month_year"
  | "time_range"

// ── Shared presentation helpers ─────────────────────────────────────────────

export const getClaimDate = (c: ClaimRecord): Date => {
  if (c.createdAt) {
    const d = new Date(c.createdAt)
    if (!isNaN(d.getTime())) return d
  }
  if (c.dateOfService) {
    const str = c.dateOfService.includes("T") ? c.dateOfService : `${c.dateOfService}T00:00:00`
    const d = new Date(str)
    if (!isNaN(d.getTime())) return d
  }
  return new Date(0)
}

const inr = (n: number) => `₹${Math.round(n || 0).toLocaleString("en-IN")}`

const fmtDate = (iso?: string) => {
  if (!iso) return "—"
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
}

const daysSince = (iso?: string) => {
  const t = iso ? new Date(iso).getTime() : NaN
  if (Number.isNaN(t)) return 1
  return Math.max(1, Math.ceil((Date.now() - t) / 86_400_000))
}

/** Which billing workflow a bill belongs to, whatever counter shows it. */
type BillKind = "op" | "ip" | "er" | "diag"
const billKind = (d: DepartmentType): BillKind =>
  d === "Inpatient" || d === "ICU" || d === "Surgery"
    ? "ip"
    : d === "Emergency"
      ? "er"
      : d === "Laboratory" || d === "Radiology" || d === "Pharmacy"
        ? "diag"
        : "op"

const KIND_LABEL: Record<BillKind, string> = {
  op: "Outpatient",
  ip: "Inpatient",
  er: "Emergency",
  diag: "Diagnostics",
}

/** Department colour, used consistently on badges, rails and actions. */
const deptTone = (d: DepartmentType): { color: string ;tint: string } => {
  switch (d) {
    case "Emergency":
      return { color: "#DC2626", tint: "#FEF2F2" }
    case "Inpatient":
    case "ICU":
    case "Surgery":
      return { color: "#7C3AED", tint: "#F5F3FF" }
    case "Laboratory":
      return { color: "#D97706", tint: "#FFFBEB" }
    case "Radiology":
      return { color: "#0D9488", tint: "#F0FDFA" }
    case "Pharmacy":
      return { color: "#059669", tint: "#ECFDF5" }
    default:
      return { color: "#0369A1", tint: "#F0F9FF" }
  }
}

/** One line of workflow context under each queue row. */
const queueMeta = (c: ClaimRecord) => {
  const kind = billKind(c.department)
  if (kind === "ip")
    return `${c.carePathway || c.department} · day ${daysSince(c.dateOfService)}`
  if (kind === "er") return c.carePathway || c.encounterId || "Emergency visit"
  return `${c.attendingDoctor || "OP visit"} · ${fmtDate(c.dateOfService)}`
}

const PAY_MODES: {
  id: PaymentRecord["paymentMethod"]
  label: string
  Icon: React.ComponentType<{ size?: number ;className?: string }>
}[] = [
  { id: "UPI / Digital", label: "UPI", Icon: Smartphone },
  { id: "Cash", label: "Cash", Icon: Banknote },
  { id: "Credit Card", label: "Credit card", Icon: CreditCard },
  { id: "Debit Card", label: "Debit card", Icon: Wallet },
  { id: "Bank Transfer", label: "Bank transfer", Icon: Landmark },
]

const fieldBase =
  "w-full px-3 py-2 bg-white border border-[#CBD5E1] text-[13px] text-[#0F172A] focus:outline-none focus:border-[#1B4FD8]"
const fieldCls = `${fieldBase} font-mono`

export type BillingView = "counter" | "unified"
export type BillingScope = "all" | "op" | "ip" | "er"

// Each billing counter is its own sidebar page. A scope fixes which
// departments' bills that counter settles; "all" is the main cashier desk.
const SCOPES: Record<
  BillingScope,
  {
    title: string
    subtitle: string
    departments: DepartmentType[] | null
  }
> = {
  all: {
    title: "Billing Counter",
    subtitle: "Every department's pending bills, settled at one cashier desk.",
    departments: null,
  },
  op: {
    // Walk-in lab, radiology and pharmacy bills settle here too, so every
    // bill has a counter now that the all-departments counter is the dashboard.
    title: "OP Billing",
    subtitle: "Consultations, OP procedures and walk-in diagnostics — paid by the patient.",
    departments: ["Outpatient", "Laboratory", "Radiology", "Pharmacy"],
  },
  ip: {
    title: "IP Billing",
    subtitle: "Ward, ICU and surgery — running bills, advances, cashless insurance and final settlement.",
    departments: ["Inpatient", "ICU", "Surgery"],
  },
  er: {
    title: "Emergency Billing",
    subtitle: "Emergency department and trauma charges.",
    departments: ["Emergency"],
  },
}

const VIEW_HEADINGS: Record<Exclude<BillingView, "counter">, { title: string ;subtitle: string }> = {
  unified: {
    title: "Unified Patient Bill",
    subtitle: "One consolidated bill across every department a patient visited.",
  },
}

export const isClaimFullySettled = (c: ClaimRecord): boolean => {
  if ((c.balanceDue || 0) > 0) return false
  if (isInsured(c)) {
    return c.tpa?.settledAt !== undefined || c.status === "Paid" || claimStage(c) === "Settled"
  }
  return c.status === "Paid" || ((c.balanceDue || 0) <= 0 && ((c.amountPaid || 0) > 0 || (c.payments || []).length > 0))
}

export const isClaimPendingDue = (c: ClaimRecord): boolean => {
  if (isClaimFullySettled(c)) return false
  const st = String(c.status || "")
  return (c.balanceDue || 0) > 0 || st === "Pending" || st === "Partially Paid" || st === "Draft"
}

export default function Billing({
  view = "counter",
  scope = "all",
}: {
  view?: BillingView
  scope?: BillingScope
}) {
  // The sidebar picks the page; there is no in-page tab bar any more.
  const activeTab = view === "unified" ? "unified_bill" : "pos_counter"
  const scopeDef = SCOPES[view === "counter" ? scope : "all"]
  const heading = view === "counter" ? scopeDef : VIEW_HEADINGS[view]
  const headerIcon =
    view === "unified"
      ? FileStack
        : scope === "op"
          ? Stethoscope
          : scope === "ip"
            ? BedDouble
            : scope === "er"
              ? Siren
              : Receipt
  const headerPill =
    view === "unified"
      ? "Consolidated"
        : { all: "Live Cashier", op: "OP Counter", ip: "Running Bills", er: "Emergency Desk" }[scope]

  // ── Live Data Collections ───────────────────────────────────────────────────
  const [claims, setClaims] = useState<ClaimRecord[]>([])
  const [paymentsList, setPaymentsList] = useState<(PaymentRecord & {
    patientName: string;
    patientId: string;
    mrn: string;
    invoiceNo: string;
    department: DepartmentType;
  })[]>([])

  // ── Filters & Search ────────────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState("")
  const [deptFilter, setDeptFilter] = useState<DepartmentType | "All">("All")
  const [statusFilter, setStatusFilter] =
    useState<"all" | "unpaid" | "insurance" | "settled">("unpaid")

  // Date & Time / Month-Year Filters
  const [dateFilterType, setDateFilterType] = useState<DateFilterType>("all")
  const [filterMonth, setFilterMonth] = useState<number | "">(new Date().getMonth() + 1)
  const [filterYear, setFilterYear] = useState<number | "">(new Date().getFullYear())
  const [fromDateTime, setFromDateTime] = useState<string>("")
  const [toDateTime, setToDateTime] = useState<string>("")

  const setShiftRange = (shift: "morning" | "evening" | "night") => {
    const today = new Date().toISOString().split("T")[0]
    if (shift === "morning") {
      setFromDateTime(`${today}T08:00`)
      setToDateTime(`${today}T14:00`)
    } else if (shift === "evening") {
      setFromDateTime(`${today}T14:00`)
      setToDateTime(`${today}T20:00`)
    } else if (shift === "night") {
      const tomorrow = new Date(Date.now() + 86400000).toISOString().split("T")[0]
      setFromDateTime(`${today}T20:00`)
      setToDateTime(`${tomorrow}T08:00`)
    }
  }

  // ── Selected Patient / Bill for POS Settlement ──────────────────────────────
  const [selectedClaimId, setSelectedClaimId] = useState<string | null>(null)
  const [userDeselected, setUserDeselected] = useState(false)
  const selectedEncounterRef = useRef<string | null>(null)

  useEffect(() => {
    setStatusFilter("unpaid")
    setSelectedClaimId(null)
    setUserDeselected(false)
  }, [scope])

  // ── POS Payment Form State ──────────────────────────────────────────────────
  const [payMode, setPayMode] =
    useState<PaymentRecord["paymentMethod"]>("UPI / Digital")
  const [payAmount, setPayAmount] = useState<number>(0)
  const [tenderedCash, setTenderedCash] = useState<number>(0)
  const [transactionRef, setTransactionRef] = useState<string>("")
  const [cashierNotes, setCashierNotes] = useState<string>("")

  // Split Payment Support
  const [isSplitPay, setIsSplitPay] = useState(false)
  const [splitCashAmount, setSplitCashAmount] = useState<number>(0)
  const [splitDigitalAmount, setSplitDigitalAmount] = useState<number>(0)

  // Who settles the open bill: the patient at the counter, or insurance
  // (cashless -- the whole bill goes to the Insurance department's desk).
  const [payTarget, setPayTarget] = useState<"patient" | "insurance">("patient")

  // ── Receipt & Print Modals ──────────────────────────────────────────────────
  const [receiptData, setReceiptData] = useState<{
    claim: ClaimRecord
    payment?: PaymentRecord | null
  } | null>(null)
  const [showReceiptModal, setShowReceiptModal] = useState(false)

  // ── Payment Confirmation & Post-Payment Clearance Modals ────────────────────
  const [showConfirmPayModal, setShowConfirmPayModal] = useState(false)
  const [postPayClearanceModal, setPostPayClearanceModal] = useState<{
    claim: ClaimRecord
    payment: PaymentRecord
  } | null>(null)

  // ── Quick Walk-In Invoice Modal ─────────────────────────────────────────────
  const [showQuickBillModal, setShowQuickBillModal] = useState(false)
  const [quickPatientName, setQuickPatientName] = useState("")
  const [quickUmr, setQuickUmr] = useState("")
  const [quickDept, setQuickDept] = useState<DepartmentType>("Outpatient")
  const [quickService, setQuickService] = useState("")
  const [quickAmount, setQuickAmount] = useState<number>(0)
  // Everything Administration has priced (Rates & Charges): services, lab tests, imaging studies, extra charges.
  const [rateTick, setRateTick] = useState(0)
  useEffect(() => {
    const bump = () => setRateTick((n) => n + 1)
    const offs = [PriceMaster.onUpdate(bump), DiagnosticTariffDatabase.onUpdate(bump)]
    return () => offs.forEach((f) => f())
  }, [])
  const billableItems = useMemo(
    (): { name: string; category: InvoiceItem["category"]; cpt: string; price: number }[] => [
      ...getServiceCatalogue()
        .filter((s) => s.price > 0)
        .map((s) => ({
          name: s.name,
          category: s.category as InvoiceItem["category"],
          cpt: s.cpt,
          price: s.price,
        })),
      ...getOrderableTests()
        .filter((t) => t.price > 0)
        .map((t) => ({
          name: t.name,
          category: (t.kind === "Laboratory" ? "Laboratory" : "Radiology / Imaging") as InvoiceItem["category"],
          cpt: "",
          price: t.price,
        })),
    ],
    [rateTick],
  )
  const pickQuickService = (text: string) => {
    setQuickService(text)
    const hit = billableItems.find((i) => i.name.toLowerCase() === text.trim().toLowerCase())
    if (hit) setQuickAmount(hit.price)
  }

  // ── Notification Toast ──────────────────────────────────────────────────────
  const [toast, setToast] = useState<{
    message: string
    type: "success" | "info" | "error"
  } | null>(null)

  const showToast = (
    message: string,
    type: "success" | "info" | "error" = "success",
  ) => {
    setToast({ message, type })
    setTimeout(() => setToast(null), 3500)
  }

  // ── Manual Clearance Dispatch State & Handler ──────────────────────────────
  const [dispatchedClearances, setDispatchedClearances] = useState<{
    [key: string]: boolean
  }>({})

  const handleDispatchClearance = (
    patientNameOrUmr: string,
    department: "Laboratory" | "Radiology",
    receiptNo?: string,
    testName?: string,
  ) => {
    const res = BillingDatabase.dispatchClearanceToDepartment(
      patientNameOrUmr,
      department,
      receiptNo,
      testName,
    )
    if (res.success) {
      showToast(res.message, "success")
      setDispatchedClearances((prev) => ({
        ...prev,
        [`${patientNameOrUmr}_${department}`]: true,
      }))
      refreshData()
    } else {
      showToast(res.message, "error")
    }
  }

  // ── Data Refresh & Synchronization ──────────────────────────────────────────
  const refreshData = () => {
    const allClaims = BillingDatabase.getClaims()
    setClaims(allClaims)
    const allPayments = BillingDatabase.getAllPayments()
    setPaymentsList(allPayments)
  }

  useEffect(() => {
    refreshData()
    BillingDatabase.syncClaimsWithBackend()
    BedDatabase.syncWithBackend().then(() => refreshData()).catch(() => {})
    const unsub = BillingDatabase.onUpdate(refreshData)
    // A payment on a server bill is shown at once and confirmed by the server;
    // if the server refuses it, the bill reverts on the next sync -- say why.
    const onFailed = (e: Event) => {
      const d = (e as CustomEvent<{ invoiceNo?: string ;error?: string }>).detail || {}
      showToast(`Payment on ${d.invoiceNo || "the bill"} was NOT saved: ${d.error || "server refused it"}. Please collect again.`, "error")
    }
    window.addEventListener(BILLING_PAYMENT_FAILED_EVENT, onFailed)
    return () => {
      unsub()
      window.removeEventListener(BILLING_PAYMENT_FAILED_EVENT, onFailed)
    }
  }, [])

  // Set default selected claim if none selected or if preselected from ER
  useEffect(() => {
    if (claims.length > 0) {
      const preselected = BillingDatabase.getPreselectedClaimForBilling()
      if (preselected) {
        const matchesPreselected = (c: (typeof claims)[number]) =>
          c.id === preselected ||
          c.invoiceNo === preselected ||
          c.encounterId === preselected ||
          c.patientId === preselected ||
          (c.patientName && c.patientName.toLowerCase() === preselected.toLowerCase())
        const found =
          claims.find((c) => matchesPreselected(c) && isClaimPendingDue(c)) ||
          claims.find(matchesPreselected)
        if (found && (isClaimPendingDue(found) || found.id === preselected || found.invoiceNo === preselected)) {
          BillingDatabase.clearPreselectedClaimForBilling()
          setSelectedClaimId(found.id)
          const bal = Math.round(found.balanceDue || 0)
          setPayAmount(bal)
          setTenderedCash(bal)
          setIsSplitPay(false)
          setSplitCashAmount(Math.floor(bal / 2))
          setSplitDigitalAmount(Math.ceil(bal / 2))
          setTransactionRef(`TXN-${Date.now().toString().slice(-6)}`)
          setDeptFilter("All")
          setStatusFilter(isClaimPendingDue(found) ? "unpaid" : isClaimFullySettled(found) ? "settled" : "all")
          return
        }
      }

      // Keep selectedClaimId null initially unless preselected, allowing staff to use Central Search or select from cards.
    }
  }, [claims, selectedClaimId])

  // Active Selected Claim Details
  const selectedClaim = useMemo(() => {
    return claims.find((c) => c.id === selectedClaimId) || null
  }, [claims, selectedClaimId])

  // Whatever selected the bill -- a click, the queue's auto-select or a deep
  // link -- the payment form starts from that bill's balance. Without this an
  // auto-selected bill opened with ₹0 to collect and a disabled Collect button.
  useEffect(() => {
    const c = claims.find((x) => x.id === selectedClaimId)
    if (!c) return
    const bal = Math.round(c.balanceDue || 0)
    setPayAmount(bal)
    setTenderedCash(bal)
    setIsSplitPay(false)
    setSplitCashAmount(Math.floor(bal / 2))
    setSplitDigitalAmount(Math.ceil(bal / 2))
    setTransactionRef(`TXN-${Date.now().toString().slice(-6)}`)
    setPayTarget(isCashlessEligible(c) && isInsured(c) ? "insurance" : "patient")
    // When the selection changes, or the bill's balance itself changes (a
    // payment, a hand-over to insurance, an edited insurance split) -- not on
    // every data refresh, which would wipe an amount the cashier is typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedClaimId, claims.find((x) => x.id === selectedClaimId)?.balanceDue])

  // When selected claim changes, update pay amount
  const handleSelectClaim = (claim: ClaimRecord) => {
    setUserDeselected(false)
    setSelectedClaimId(claim.id)
    const bal = Math.round(claim.balanceDue || 0)
    setPayAmount(bal)
    setTenderedCash(bal)
    setIsSplitPay(false)
    setSplitCashAmount(Math.floor(bal / 2))
    setSplitDigitalAmount(Math.ceil(bal / 2))
    setTransactionRef(`TXN-${Date.now().toString().slice(-6)}`)
    // An insured admission is billed to insurance by default.
    setPayTarget(
      isCashlessEligible(claim) && isInsured(claim) ? "insurance" : "patient",
    )
  }

  // Claims this page is responsible for (all of them on the main counter).
  const scopedClaims = useMemo(
    () =>
      scopeDef.departments
        ? claims.filter((c) =>
            scopeDef.departments!.includes(c.department as DepartmentType),
          )
        : claims,
    [claims, scopeDef],
  )

  // Department chips offered on this page: only the scope's own departments.
  const deptChoices = useMemo(
    () =>
      scopeDef.departments
        ? [
            { label: "All", value: "All" as const },
            ...DEPARTMENTS.filter((d) =>
              scopeDef.departments!.includes(d.value as DepartmentType),
            ),
          ]
        : DEPARTMENTS,
    [scopeDef],
  )

  // Moving between counters starts each one unfiltered, with a default
  // walk-in department that belongs to it.
  useEffect(() => {
    setDeptFilter("All")
    setQuickDept(scopeDef.departments?.[0] ?? "Outpatient")
  }, [scopeDef])

  // Available years from scoped claims
  const availableYears = useMemo(() => {
    const curYear = new Date().getFullYear()
    const years = new Set<number>([curYear, curYear - 1, curYear - 2])
    scopedClaims.forEach((c) => {
      const raw = c.createdAt || c.dateOfService
      if (raw) {
        const d = new Date(raw)
        if (!isNaN(d.getTime()) && d.getFullYear() > 2000) {
          years.add(d.getFullYear())
        }
      }
    })
    return Array.from(years).sort((a, b) => b - a)
  }, [scopedClaims])

  // ── All Claims in Scope matching Date / Month / Time Filters ──────────────
  const dateFilteredClaims = useMemo(() => {
    if (dateFilterType === "all") return scopedClaims

    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0).getTime()
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime()
    const yestDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    const yestStart = new Date(yestDate.getFullYear(), yestDate.getMonth(), yestDate.getDate(), 0, 0, 0, 0).getTime()
    const yestEnd = new Date(yestDate.getFullYear(), yestDate.getMonth(), yestDate.getDate(), 23, 59, 59, 999).getTime()
    const lastMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1)

    return scopedClaims.filter((c) => {
      const claimDate = getClaimDate(c)
      const claimTime = claimDate.getTime()
      if (isNaN(claimTime) || claimTime === 0) return false

      if (dateFilterType === "today") {
        if (claimTime < todayStart || claimTime > todayEnd) return false
      } else if (dateFilterType === "yesterday") {
        if (claimTime < yestStart || claimTime > yestEnd) return false
      } else if (dateFilterType === "this_month") {
        if (claimDate.getFullYear() !== now.getFullYear() || claimDate.getMonth() !== now.getMonth()) return false
      } else if (dateFilterType === "last_month") {
        if (claimDate.getFullYear() !== lastMonthDate.getFullYear() || claimDate.getMonth() !== lastMonthDate.getMonth()) return false
      } else if (dateFilterType === "month_year") {
        if (filterYear !== "" && claimDate.getFullYear() !== Number(filterYear)) return false
        if (filterMonth !== "" && claimDate.getMonth() + 1 !== Number(filterMonth)) return false
      } else if (dateFilterType === "time_range") {
        if (fromDateTime) {
          const fromMs = new Date(fromDateTime).getTime()
          if (!isNaN(fromMs) && claimTime < fromMs) return false
        }
        if (toDateTime) {
          const toMs = new Date(toDateTime).getTime() + (toDateTime.length === 16 ? 59999 : 0)
          if (!isNaN(toMs) && claimTime > toMs) return false
        }
      }

      return true
    })
  }, [scopedClaims, dateFilterType, filterMonth, filterYear, fromDateTime, toDateTime])

  // ── Filtered Claims for the POS Queue ───────────────────────────────────────
  const filteredClaims = useMemo(() => {
    const list = dateFilteredClaims.filter((c) => {
      // Dept filter
      if (deptFilter !== "All") {
        const matchesMainDept = c.department === deptFilter
        const hasDeptItem = (c.items || []).some((it) => {
          if (deptFilter === "Laboratory") return it.category === "Laboratory"
          if (deptFilter === "Radiology") return (it.category as string) === "Radiology" || (it.category as string) === "Radiology / Imaging"
          return it.category === deptFilter
        })
        if (!matchesMainDept && !hasDeptItem) return false
      }
      // Status filter
      if (statusFilter === "unpaid") {
        if (!isClaimPendingDue(c)) return false
      } else if (statusFilter === "settled") {
        if (!isClaimFullySettled(c)) return false
      } else if (statusFilter === "insurance") {
        if (!isInsured(c)) return false
      }
      // Search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
        const has = (v: unknown) => String(v ?? "").toLowerCase().includes(q)
        const matchName = has(c.patientName)
        const matchUmr = has(c.patientId) || has(c.mrn)
        const matchInv = has(c.invoiceNo)
        const matchDept = has(c.department)
        if (!matchName && !matchUmr && !matchInv && !matchDept) return false
      }

      return true
    })

    return list.sort((a, b) => {
      // Newest first. The selected bill is NOT moved to the top: clicking a patient must not reorder the list.
      const timeB = getClaimDate(b).getTime()
      const timeA = getClaimDate(a).getTime()
      return timeB - timeA
    })
  }, [dateFilteredClaims, deptFilter, statusFilter, searchQuery])

  // Auto-select the first matching patient in the scoped queue so the right-side billing section is immediately active
  useEffect(() => {
    if (userDeselected) return

    if (filteredClaims.length > 0) {
      // Functional update: a bill preselected in this same render (a deep
      // link from the dashboard, ER or registration) must win over the
      // "first in queue" default, which only sees the previous state.
      setSelectedClaimId((prev) => {
        if (prev && filteredClaims.some((c) => c.id === prev)) {
          const match = filteredClaims.find((c) => c.id === prev)
          if (match?.encounterId) selectedEncounterRef.current = match.encounterId
          return prev
        }
        const byEnc = selectedEncounterRef.current
          ? filteredClaims.find((c) => c.encounterId && c.encounterId === selectedEncounterRef.current)
          : undefined
        if (byEnc) return byEnc.id
        selectedEncounterRef.current = filteredClaims[0].encounterId || null
        return filteredClaims[0].id
      })
    } else {
      setSelectedClaimId(null)
    }
  }, [filteredClaims, userDeselected])

  // ── Financial Metrics Computation ───────────────────────────────────────────
  const metrics = useMemo(() => {
    const totalCollected = scopedClaims.reduce(
      (sum, c) => sum + (c.amountPaid || 0),
      0,
    )
    const totalOutstanding = scopedClaims.reduce(
      (sum, c) => sum + (c.balanceDue || 0),
      0,
    )
    const totalBilled = scopedClaims.reduce((sum, c) => sum + (c.totalAmount || 0), 0)
    const pendingBillsCount = scopedClaims.filter(
      (c) => (c.balanceDue || 0) > 0,
    ).length

    // Today's stats
    const todayStr = new Date().toISOString().split("T")[0]
    const todayPayments = paymentsList.filter(
      (p) =>
        p.paymentDate &&
        p.paymentDate.startsWith(todayStr) &&
        (!scopeDef.departments ||
          scopeDef.departments.includes(p.department)),
    )
    const todayCollected = todayPayments.reduce((sum, p) => sum + p.amount, 0)

    return {
      totalCollected,
      totalOutstanding,
      totalBilled,
      pendingBillsCount,
      // Real figures only -- "today" used to fall back to 35% of all-time
      // collections when nothing had been paid today.
      todayCollected,
      todayReceiptsCount: todayPayments.length,
    }
  }, [scopedClaims, paymentsList, scopeDef])

  // Metrics specific to current filtered bills across the active period (independent of queue status filter)
  const filteredMetrics = useMemo(() => {
    const totalCollected = dateFilteredClaims.reduce((sum, c) => sum + (c.amountPaid || 0), 0)
    const totalOutstanding = dateFilteredClaims.reduce((sum, c) => sum + (c.balanceDue || 0), 0)
    const totalBilled = dateFilteredClaims.reduce((sum, c) => sum + (c.totalAmount || 0), 0)
    const pendingCount = dateFilteredClaims.filter((c) => (c.balanceDue || 0) > 0).length
    return { totalCollected, totalOutstanding, totalBilled, pendingCount }
  }, [dateFilteredClaims])

  // ── Payment Processing Handlers ────────────────────────────────────────────
  const handleInitiatePayment = (e: React.FormEvent) => {
    e.preventDefault()
    if (!selectedClaim) return

    const st = String(selectedClaim.status || "")
    const isZeroPending =
      (selectedClaim.balanceDue || 0) === 0 &&
      (st === "Pending" || st === "Partially Paid")
    if (payAmount < 0 || (payAmount === 0 && !isZeroPending)) {
      showToast("Please enter a valid payment amount greater than ₹0", "error")
      return
    }

    if (isSplitPay) {
      const sum = (splitCashAmount || 0) + (splitDigitalAmount || 0)
      if (sum !== payAmount) {
        setSplitDigitalAmount(Math.max(0, payAmount - (splitCashAmount || 0)))
      }
    } else if (payMode === "Cash") {
      if ((tenderedCash || 0) < payAmount) {
        setTenderedCash(payAmount)
      }
    }

    setShowConfirmPayModal(true)
  }

  const executeConfirmedPayment = () => {
    if (!selectedClaim) return

    try {
      let finalMethod = payMode
      let notes = cashierNotes

      if (isSplitPay) {
        finalMethod = "UPI / Digital"
        notes = `Split Payment: Cash ₹${splitCashAmount.toLocaleString("en-IN")} + Digital ₹${splitDigitalAmount.toLocaleString("en-IN")}. ${cashierNotes}`
      }

      const { claim, payment } = BillingDatabase.recordPayment(
        selectedClaim.id,
        {
          amount: payAmount,
          paymentMethod: finalMethod,
          transactionRef:
            transactionRef || `TXN-${Date.now().toString().slice(-6)}`,
          collectedBy: "Central Cashier Desk",
          notes,
        },
      )

      setShowConfirmPayModal(false)

      const clearanceStatus = BillingDatabase.getDepartmentClearanceStatus(
        claim.patientName,
        claim,
      )
      const hasDiag =
        clearanceStatus.hasLabOrders || clearanceStatus.hasRadStudies

      // If fully settled and diagnostic orders exist, prompt the cashier via postPayClearanceModal
      if ((claim.balanceDue || 0) <= 0 && hasDiag) {
        setShowReceiptModal(false)
        setPostPayClearanceModal({ claim, payment })
      } else {
        setReceiptData({ claim, payment })
        setShowReceiptModal(true)
      }

      showToast(
        `✓ Payment of ₹${payAmount.toLocaleString("en-IN")} recorded successfully! Receipt ${payment.receiptNo} generated.`,
        "success",
      )

      // Transition queue tab: if fully settled, show in "settled" tab immediately!
      if ((claim.balanceDue || 0) <= 0) {
        setStatusFilter("settled")
        setSelectedClaimId(claim.id)
      } else {
        setStatusFilter("unpaid")
        setSelectedClaimId(claim.id)
      }

      // Reset form
      setCashierNotes("")
      setTenderedCash(0)
      refreshData()
    } catch (err: any) {
      showToast(err.message || "Failed to record payment", "error")
    }
  }

  // ── Date Formatter for Receipt ───────────────────────────────────────────────
  const formatReceiptDate = (dateString?: string) => {
    if (!dateString) return "12 Sept 2026 09:15 pm"
    try {
      const d = new Date(dateString)
      if (isNaN(d.getTime())) return dateString
      const day = d.getDate().toString().padStart(2, "0")
      const month = d.toLocaleString("en-IN", { month: "short" })
      const year = d.getFullYear()
      const hours = d.getHours()
      const minutes = d.getMinutes().toString().padStart(2, "0")
      const ampm = hours >= 12 ? "pm" : "am"
      const formattedHours = (hours % 12 || 12).toString().padStart(2, "0")
      return `${day} ${month} ${year} ${formattedHours}:${minutes} ${ampm}`
    } catch {
      return dateString
    }
  }

  // ── Diagnostic Clearance Widget Renderer ────────────────────────────────────
  const renderClearanceDispatchWidget = (
    claim: ClaimRecord,
    currentReceiptNo?: string,
  ) => {
    const effectiveReceiptNo =
      currentReceiptNo ||
      (claim.payments && claim.payments.length > 0
        ? claim.payments[claim.payments.length - 1].receiptNo
        : undefined)
    const clearanceStatus = BillingDatabase.getDepartmentClearanceStatus(
      claim.patientName,
      claim,
    )

    const isLabDispatched =
      dispatchedClearances[`${claim.patientName}_Laboratory`] ||
      clearanceStatus.labPendingCount === 0
    const isRadDispatched =
      dispatchedClearances[`${claim.patientName}_Radiology`] ||
      clearanceStatus.radPendingCount === 0

    return (
      <div className="border border-slate-200 bg-[#F8FAFC] p-2 sm:p-2.5 space-y-1.5 text-left">
        <div className="flex items-center justify-between">
          <h4 className="font-black text-[11.5px] sm:text-[11px] text-[#0F2757] uppercase tracking-wider">
            Diagnostic Financial Clearance Routing
          </h4>
          <span className="text-[11px] font-medium text-slate-500">
            Manual Cashier Transmission
          </span>
        </div>

        {clearanceStatus.isNonDiagnostic ? (
          <div className="p-1.5 bg-emerald-50/80 border border-emerald-200 flex items-start gap-2">
            <span className="text-emerald-700 text-xs">ℹ️</span>
            <div>
              <div className="font-bold text-emerald-900 text-[11.5px] flex items-center gap-1.5">
                Non-Diagnostic Routine Bill
                <span className="px-1.5 py-0.2 rounded-full bg-emerald-200 text-emerald-800 text-[11px] font-bold">
                  No Tests
                </span>
              </div>
              <p className="text-[11px] text-emerald-700">
                Payment settled normally — patient is free to exit without
                department routing.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            {clearanceStatus.hasLabOrders && (
              <div className="p-1.5 px-2 bg-white border border-slate-200/90 flex items-center justify-between gap-2 shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 bg-[#E0F7F6] border border-teal-100 flex items-center justify-center shrink-0">
                    <svg
                      width="18"
                      height="18"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <rect
                        x="7"
                        y="2"
                        width="10"
                        height="2.5"
                        rx="1"
                        fill="#99F6E4"
                        stroke="#0D9488"
                        strokeWidth="1.5"
                      />
                      <path
                        d="M8.5 4.5V16C8.5 17.933 10.067 19.5 12 19.5C13.933 19.5 15.5 17.933 15.5 16V4.5"
                        stroke="#0D9488"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                      <path
                        d="M8.5 11C10 12 14 10 15.5 11.5V16C15.5 17.933 13.933 19.5 12 19.5C10.067 19.5 8.5 17.933 8.5 16V11Z"
                        fill="#F97316"
                        fillOpacity="0.85"
                      />
                      <circle cx="12" cy="14" r="1" fill="#FFFFFF" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[11px] leading-tight">
                      Laboratory Clearance
                    </div>
                    <div className="text-[11px] text-slate-500 font-medium truncate">
                      Tests:{" "}
                      {clearanceStatus.labTestNames.join(", ") ||
                        "Daily Serum Electrolytes & Renal Function Panel"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 bg-[#E6FAEE] border border-emerald-200 text-emerald-800 font-semibold text-[11px] flex items-center gap-1">
                    <span>✓</span> Cleared &amp; Unlocked
                  </span>
                  {isLabDispatched ? (
                    <span className="px-2 py-0.5 bg-[#E6FAEE] border border-emerald-200 text-emerald-800 font-semibold text-[11px] flex items-center gap-1">
                      <span>✓</span> Clearance Sent{" "}
                      {effectiveReceiptNo ? `(${effectiveReceiptNo})` : ""}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        handleDispatchClearance(
                          claim.patientName,
                          "Laboratory",
                          effectiveReceiptNo,
                          clearanceStatus.labTestNames[0],
                        )
                      }
                      className="px-2.5 py-0.5 bg-blue-600 hover:bg-blue-700 border border-blue-700 text-white font-bold text-[11px] shadow-2xs cursor-pointer flex items-center gap-1 transition-all"
                    >
                      <span>📤</span> Send to Lab
                    </button>
                  )}
                </div>
              </div>
            )}

            {clearanceStatus.hasRadStudies && (
              <div className="p-1.5 px-2 bg-white border border-slate-200/90 flex items-center justify-between gap-2 shadow-2xs">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 bg-[#14233C] border border-slate-700 flex items-center justify-center shrink-0">
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      xmlns="http://www.w3.org/2000/svg"
                    >
                      <circle
                        cx="12"
                        cy="12"
                        r="9"
                        stroke="#38BDF8"
                        strokeWidth="1.5"
                        strokeDasharray="2 2"
                      />
                      <path
                        d="M12 3V21M3 12H21M5.6 5.6L18.4 18.4M5.6 18.4L18.4 5.6"
                        stroke="#FFFFFF"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                      />
                      <circle cx="12" cy="12" r="3" fill="#38BDF8" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-slate-900 text-[11px] leading-tight">
                      Radiology &amp; Imaging Clearance
                    </div>
                    <div className="text-[11px] text-slate-500 font-medium truncate">
                      Studies:{" "}
                      {clearanceStatus.radStudyNames.join(", ") ||
                        "Echocardiography Transthoracic Complete"}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 bg-[#E6FAEE] border border-emerald-200 text-emerald-800 font-semibold text-[11px] flex items-center gap-1">
                    <span>✓</span> Cleared &amp; Unlocked
                  </span>
                  {isRadDispatched ? (
                    <span className="px-2 py-0.5 bg-[#E6FAEE] border border-emerald-200 text-emerald-800 font-semibold text-[11px] flex items-center gap-1">
                      <span>✓</span> Clearance Sent{" "}
                      {effectiveReceiptNo ? `(${effectiveReceiptNo})` : ""}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        handleDispatchClearance(
                          claim.patientName,
                          "Radiology",
                          effectiveReceiptNo,
                          clearanceStatus.radStudyNames[0],
                        )
                      }
                      className="px-2.5 py-0.5 bg-blue-600 hover:bg-blue-700 border border-blue-700 text-white font-bold text-[11px] shadow-2xs cursor-pointer flex items-center gap-1 transition-all"
                    >
                      <span>📤</span> Send to Radiology
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    )
  }

  // ── Quick Walk-In Bill Creation Handler ──────────────────────────────────────
  const handleCreateQuickBill = (e: React.FormEvent) => {
    e.preventDefault()
    if (!quickPatientName.trim()) {
      showToast("Patient name is required", "error")
      return
    }
    if (!quickAmount || quickAmount <= 0) {
      showToast("Bill amount must be greater than ₹0", "error")
      return
    }

    try {
      const umr =
        quickUmr.trim() || `UMR${Math.floor(100000 + Math.random() * 900000)}`
      const items: InvoiceItem[] = [
        {
          id: `ITEM-${Date.now()}`,
          description: quickService,
          category:
            billableItems.find((i) => i.name.toLowerCase() === quickService.trim().toLowerCase())?.category ||
            (quickDept === "Laboratory" ? "Laboratory" : quickDept === "Radiology" ? "Radiology / Imaging" : "Consultation"),
          cptCode: billableItems.find((i) => i.name.toLowerCase() === quickService.trim().toLowerCase())?.cpt || "",
          quantity: 1,
          unitPrice: quickAmount,
          total: quickAmount,
          insuranceCovered: 0,
          patientPayable: quickAmount,
          orderedBy: "Billing Desk",
          orderedAt: new Date().toISOString(),
        },
      ]

      const newClaim = BillingDatabase.createClaim({
        patientName: quickPatientName,
        patientId: umr,
        mrn: umr,
        age: 0,
        gender: "Other",
        phone: "",
        department: quickDept,
        insuranceProvider: "Self-Pay",
        policyNumber: "N/A",
        status: "Draft",
        items,
        subtotal: quickAmount,
        discount: 0,
        tax: 0,
        totalAmount: quickAmount,
        insurancePortion: 0,
        patientPortion: quickAmount,
        amountPaid: 0,
        balanceDue: quickAmount,
        dateOfService: new Date().toISOString().split("T")[0],
      })

      setShowQuickBillModal(false)
      setQuickPatientName("")
      setQuickUmr("")
      setQuickService("")
      setQuickAmount(0)
      setUserDeselected(false)
      setSelectedClaimId(newClaim.id)
      setPayAmount(newClaim.balanceDue || 0)
      showToast(
        `Quick bill created for ${newClaim.patientName}! Ready for settlement.`,
        "success",
      )
      refreshData()
    } catch (err: any) {
      showToast(err.message || "Failed to create quick bill", "error")
    }
  }

  // ── Export CSV Handler ──────────────────────────────────────────────────────
  const handleExportCSV = () => {
    try {
      const claimsToExport = filteredClaims.length > 0 ? filteredClaims : dateFilteredClaims
      const csv = BillingDatabase.exportClaimsToCSV(claimsToExport)
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
      const url = URL.createObjectURL(blob)
      const link = document.createElement("a")
      link.setAttribute("href", url)
      const filterSuffix =
        dateFilterType === "month_year"
          ? `_${filterYear}_${String(filterMonth).padStart(2, "0")}`
          : dateFilterType === "time_range"
            ? `_${(fromDateTime || "from").replace(/[^0-9]/g, "")}_to_${(toDateTime || "to").replace(/[^0-9]/g, "")}`
            : dateFilterType !== "all"
              ? `_${dateFilterType}`
              : `_${new Date().toISOString().split("T")[0]}`
      link.setAttribute(
        "download",
        `Hospital_Billing_Report${filterSuffix}.csv`,
      )
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      showToast(`Billing & Revenue CSV downloaded (${claimsToExport.length} bills)!`, "success")
    } catch {
      showToast("Failed to export CSV", "error")
    }
  }

  return (
    <div className="flex flex-col h-full bg-[#F1F5F9] text-slate-900 overflow-hidden">
      {/* ── TOAST NOTIFICATION ── */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 shadow-xl flex items-center gap-3 text-xs font-bold border animate-in slide-in-from-bottom-5 duration-200 ${
            toast.type === "success"
              ? "bg-emerald-900 text-emerald-100 border-emerald-700"
              : toast.type === "error"
                ? "bg-rose-900 text-rose-100 border-rose-700"
                : "bg-blue-900 text-blue-100 border-blue-700"
          }`}
        >
          <span>
            {toast.type === "success"
              ? "✓"
              : toast.type === "error"
                ? "✕"
                : "ℹ"}
          </span>
          <span>{toast.message}</span>
        </div>
      )}

      <BillingHeader
        icon={headerIcon}
        title={heading.title}
        pill={headerPill}
        subtitle={heading.subtitle}
        actions={
          view === "counter" ? (
            <>
              <button type="button" onClick={handleExportCSV} className={headerBtnSoft}>
                <Download size={13} /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => setShowQuickBillModal(true)}
                className={headerBtnSolid}
              >
                <Plus size={13} /> Walk-In Bill
              </button>
            </>
          ) : undefined
        }
      />

      {/* ── 4. MAIN CONTENT VIEWS ── */}
      <main className="flex-1 overflow-y-auto p-5 space-y-4">
        {view === "counter" && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <KpiTile
              tone="emerald"
              icon={IndianRupee}
              label={dateFilterType !== "all" ? "Period Collected" : "Collected"}
              value={inr(dateFilterType !== "all" ? filteredMetrics.totalCollected : metrics.totalCollected)}
              sub={dateFilterType !== "all" ? `In selected period` : `Today ${inr(metrics.todayCollected)}`}
            />
            <KpiTile
              tone="amber"
              icon={Hourglass}
              label={dateFilterType !== "all" ? "Period Dues" : "Outstanding dues"}
              value={inr(dateFilterType !== "all" ? filteredMetrics.totalOutstanding : metrics.totalOutstanding)}
              sub={`${dateFilterType !== "all" ? filteredMetrics.pendingCount : metrics.pendingBillsCount} bill${(dateFilterType !== "all" ? filteredMetrics.pendingCount : metrics.pendingBillsCount) === 1 ? "" : "s"} pending`}
              onClick={() => setStatusFilter("unpaid")}
            />
            <KpiTile
              tone="blue"
              icon={Receipt}
              label={dateFilterType !== "all" ? "Period Bills" : (scope === "all" ? "Active Patient Accounts" : "Bills to settle")}
              value={String(dateFilterType !== "all" ? dateFilteredClaims.length : (scope === "all" ? scopedClaims.length : metrics.pendingBillsCount))}
              sub={dateFilterType !== "all" ? `Gross: ${inr(filteredMetrics.totalBilled)}` : (scopeDef.departments ? scopeDef.departments.join(" · ") : "All departments")}
            />
            {scope === "ip" ? (
              <KpiTile
                tone="purple"
                icon={ShieldCheck}
                label="Billed to insurance"
                value={inr(
                  scopedClaims
                    .filter((c) => isInsured(c) && claimStage(c) !== "Settled")
                    .reduce((a, c) => a + (c.insurancePortion || 0), 0),
                )}
                sub={`${scopedClaims.filter((c) => isInsured(c) && claimStage(c) !== "Settled").length} claims with Insurance dept`}
              />
            ) : (
            <KpiTile
              tone="purple"
              icon={TrendingUp}
              label={dateFilterType !== "all" ? "Period Gross" : "Billed gross"}
              value={inr(dateFilterType !== "all" ? filteredMetrics.totalBilled : metrics.totalBilled)}
              sub={`Settlement rate ${
                (dateFilterType !== "all" ? filteredMetrics.totalBilled : metrics.totalBilled) > 0
                  ? Math.round(((dateFilterType !== "all" ? filteredMetrics.totalCollected : metrics.totalCollected) / (dateFilterType !== "all" ? filteredMetrics.totalBilled : metrics.totalBilled)) * 100)
                  : 100
              }%`}
            />
            )}
          </div>
        )}
        {/* =========================================================================
            TAB 1: HIGH-SPEED PAYMENT COUNTER (POS & DEPARTMENT BILLS QUEUE)
           ========================================================================= */}
        {activeTab === "pos_counter" && (
          <div className="space-y-3">
            {/* ── PATIENT SEARCH BAR ── */}
            <div className="bg-white border border-[#CBD5E1] shadow-2xs p-3 flex flex-col md:flex-row items-stretch md:items-center gap-3">
              <div className="flex items-center gap-2 text-blue-900 font-bold text-[13px] shrink-0">
                <Search size={17} className="text-blue-600" />
                <span>{scope === "all" ? "Central Billing Search" : `${heading.title} Search`}</span>
              </div>
              <div className="relative flex-1">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={
                    scope === "all"
                      ? "Search any patient by Name, UMR ID, MRN, Invoice No, Room/Bed, or Phone..."
                      : `Search ${heading.title} patients by Name, UMR ID, MRN, Invoice No, or Phone...`
                  }
                  className="w-full pl-8 pr-8 h-9 bg-slate-50 border border-[#CBD5E1] text-[12.5px] font-medium text-slate-900 focus:bg-white focus:outline-none focus:border-blue-600 shadow-2xs"
                />
                <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              {scope === "all" && (
                <div className="flex items-center gap-1 shrink-0 overflow-x-auto">
                  <span className="text-[11.5px] font-bold uppercase tracking-wider text-slate-500 mr-1">
                    Scope:
                  </span>
                  {(
                    [
                      ["All", "All Billing"],
                      ["Outpatient", "OP"],
                      ["Inpatient", "IP"],
                      ["Emergency", "ER"],
                      ["Laboratory", "Diagnostics"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setDeptFilter(val as DepartmentType | "All")}
                      className={`px-2.5 py-1 text-[11px] font-bold border transition-colors cursor-pointer ${
                        deptFilter === val
                          ? "bg-blue-600 border-blue-700 text-white"
                          : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* ── DATE, MONTH-YEAR & CERTAIN TIME-TO-TIME FILTER CONTROLS ── */}
            <div className="bg-white border border-[#CBD5E1] shadow-2xs px-3 py-2.5 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="flex items-center gap-1 text-[11px] font-bold text-slate-700 uppercase tracking-wider mr-1">
                    <Calendar size={13} className="text-blue-600" /> Filter Bills:
                  </span>

                  {/* Preset Buttons */}
                  {(
                    [
                      ["all", "All Time"],
                      ["today", "Today"],
                      ["yesterday", "Yesterday"],
                      ["this_month", "This Month"],
                      ["last_month", "Last Month"],
                    ] as const
                  ).map(([ft, lbl]) => (
                    <button
                      key={ft}
                      type="button"
                      onClick={() => setDateFilterType(ft)}
                      className={`px-2 py-1 text-[11px] font-semibold border transition-colors cursor-pointer ${
                        dateFilterType === ft
                          ? "bg-blue-600 border-blue-700 text-white shadow-2xs"
                          : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}

                  <button
                    type="button"
                    onClick={() => setDateFilterType("month_year")}
                    className={`flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border transition-colors cursor-pointer ${
                      dateFilterType === "month_year"
                        ? "bg-blue-600 border-blue-700 text-white shadow-2xs"
                        : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <Calendar size={12} />
                    Month & Year
                  </button>

                  <button
                    type="button"
                    onClick={() => setDateFilterType("time_range")}
                    className={`flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold border transition-colors cursor-pointer ${
                      dateFilterType === "time_range"
                        ? "bg-blue-600 border-blue-700 text-white shadow-2xs"
                        : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    <Clock size={12} />
                    Certain Time to Time
                  </button>
                </div>

                {/* Reset button when active filter is not all */}
                {dateFilterType !== "all" && (
                  <button
                    type="button"
                    onClick={() => {
                      setDateFilterType("all")
                      setFromDateTime("")
                      setToDateTime("")
                      setFilterMonth(new Date().getMonth() + 1)
                      setFilterYear(new Date().getFullYear())
                    }}
                    className="flex items-center gap-1 text-[11px] font-bold text-rose-600 hover:text-rose-800 bg-rose-50 hover:bg-rose-100 px-2.5 py-1 border border-rose-200 cursor-pointer transition-colors"
                  >
                    <X size={12} /> Clear Filter
                  </button>
                )}
              </div>

              {/* Sub-toolbar when Month & Year is selected */}
              {dateFilterType === "month_year" && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 bg-blue-50/50 p-2 rounded-xs">
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700">Month:</span>
                    <select
                      value={filterMonth}
                      onChange={(e) => setFilterMonth(e.target.value === "" ? "" : Number(e.target.value))}
                      className="bg-white border border-[#CBD5E1] text-[12px] font-medium text-slate-800 px-2 py-1 shadow-2xs focus:outline-none focus:border-blue-600 cursor-pointer"
                    >
                      <option value="">All Months</option>
                      {MONTH_NAMES.map((name, idx) => (
                        <option key={name} value={idx + 1}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700">Year:</span>
                    <select
                      value={filterYear}
                      onChange={(e) => setFilterYear(e.target.value === "" ? "" : Number(e.target.value))}
                      className="bg-white border border-[#CBD5E1] text-[12px] font-medium text-slate-800 px-2 py-1 shadow-2xs focus:outline-none focus:border-blue-600 cursor-pointer"
                    >
                      <option value="">All Years</option>
                      {availableYears.map((yr) => (
                        <option key={yr} value={yr}>
                          {yr}
                        </option>
                      ))}
                    </select>
                  </div>

                  <span className="text-[11.5px] font-medium text-blue-800 ml-auto">
                    Filtering bills for: <strong>{filterMonth ? MONTH_NAMES[Number(filterMonth) - 1] : "All Months"} {filterYear || ""}</strong> ({filteredClaims.length} bills found)
                  </span>
                </div>
              )}

              {/* Sub-toolbar when Certain Time to Time (Date & Time Range) is selected */}
              {dateFilterType === "time_range" && (
                <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-slate-100 bg-blue-50/50 p-2 rounded-xs">
                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700 flex items-center gap-1">
                      <Clock size={12} className="text-slate-500" /> From:
                    </span>
                    <input
                      type="datetime-local"
                      value={fromDateTime}
                      onChange={(e) => setFromDateTime(e.target.value)}
                      className="bg-white border border-[#CBD5E1] text-[12px] font-medium text-slate-800 px-2 py-1 shadow-2xs focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  <div className="flex items-center gap-1.5 text-xs">
                    <span className="font-semibold text-slate-700 flex items-center gap-1">
                      <Clock size={12} className="text-slate-500" /> To:
                    </span>
                    <input
                      type="datetime-local"
                      value={toDateTime}
                      onChange={(e) => setToDateTime(e.target.value)}
                      className="bg-white border border-[#CBD5E1] text-[12px] font-medium text-slate-800 px-2 py-1 shadow-2xs focus:outline-none focus:border-blue-600"
                    />
                  </div>

                  {/* Shift Quick-picks for convenience */}
                  <div className="flex items-center gap-1 ml-auto text-[11px]">
                    <span className="text-slate-500 font-medium mr-1">Today Shifts:</span>
                    <button
                      type="button"
                      onClick={() => setShiftRange("morning")}
                      className="px-2 py-0.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-[11.5px] font-medium cursor-pointer"
                    >
                      Morning (08:00 - 14:00)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShiftRange("evening")}
                      className="px-2 py-0.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-[11.5px] font-medium cursor-pointer"
                    >
                      Evening (14:00 - 20:00)
                    </button>
                    <button
                      type="button"
                      onClick={() => setShiftRange("night")}
                      className="px-2 py-0.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 text-[11.5px] font-medium cursor-pointer"
                    >
                      Night (20:00 - 08:00)
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* ── 2-COLUMN SPLIT MASTER-DETAIL POS COUNTER LAYOUT ── */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
              {/* ── LEFT SIDEBAR: PATIENT BILLS QUEUE (4 cols) ── */}
              <div className="lg:col-span-4 bg-white border border-[#CBD5E1] shadow-2xs flex flex-col max-h-[calc(100vh-210px)] overflow-hidden">
                <div className="p-3 border-b border-[#CBD5E1] bg-slate-50/90 flex items-center justify-between gap-2">
                  <div className="flex flex-col min-w-0">
                    <h3 className="font-bold text-[12px] text-slate-900 uppercase tracking-wider truncate">
                      {scope === "all" ? "Patient Queue" : `${heading.title} Queue`} ({filteredClaims.length})
                    </h3>
                    {dateFilterType !== "all" && (
                      <span className="text-[11px] text-blue-700 font-semibold truncate">
                        {dateFilterType === "month_year"
                          ? `📅 ${filterMonth ? MONTH_NAMES[Number(filterMonth) - 1] : "All"} ${filterYear}`
                          : dateFilterType === "time_range"
                            ? `🕒 ${fromDateTime ? fromDateTime.replace("T", " ") : "Start"} → ${toDateTime ? toDateTime.replace("T", " ") : "Now"}`
                            : `📅 ${dateFilterType.replace("_", " ")}`}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {(["unpaid", "insurance", "settled", "all"] as const).map((st) => (
                      <button
                        key={st}
                        type="button"
                        data-billing-tab={st}
                        onClick={() => setStatusFilter(st)}
                        className={`px-1.5 py-0.5 text-[11px] font-bold uppercase transition-colors cursor-pointer ${
                          statusFilter === st
                            ? "bg-blue-600 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        {st === "unpaid" ? "Dues" : st === "insurance" ? "Ins" : st}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Queue List of Patient Bills */}
                <div data-billing-queue className="flex-1 overflow-y-auto divide-y divide-slate-100">
                  {filteredClaims.length === 0 ? (
                    <div className="p-6 text-center text-[12px] text-slate-500 space-y-2">
                      <p>No matching patient bills found.</p>
                      {dateFilterType !== "all" && (
                        <button
                          type="button"
                          onClick={() => setDateFilterType("all")}
                          className="text-xs text-blue-600 hover:text-blue-800 font-semibold underline cursor-pointer"
                        >
                          Clear date/time filter
                        </button>
                      )}
                    </div>
                  ) : (
                    filteredClaims.map((c) => {
                      const active = c.id === selectedClaimId
                      const kind = billKind(c.department)
                      const tone = deptTone(c.department)
                      const isIns = isInsured(c)
                      const bal = c.balanceDue || 0

                      return (
                        <div
                          key={c.id}
                          onClick={() => handleSelectClaim(c)}
                          className={`p-3 cursor-pointer transition-colors border-l-4 ${
                            active
                              ? "bg-blue-50/80 border-blue-600 shadow-2xs"
                              : "border-transparent hover:bg-slate-50"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-bold text-[13px] text-slate-900 truncate" title={c.patientName}>
                              {c.patientName}
                            </span>
                            <span
                              className="text-[11px] font-bold uppercase px-1.5 py-0.2 shrink-0 rounded-xs"
                              style={{ backgroundColor: tone.tint, color: tone.color }}
                            >
                              {KIND_LABEL[kind]}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                            UMR: {c.patientId} · Inv: {c.invoiceNo}
                          </div>
                          {kind === "ip" && (
                            <div className="text-[11.5px] text-indigo-900 font-medium mt-0.5 flex items-center gap-1">
                              <BedDouble size={11} className="text-indigo-600" />
                              {c.carePathway || "Inpatient Ward"} · Stay {daysSince(c.dateOfService)}d
                            </div>
                          )}
                          {isIns && (
                            <div className="text-[11.5px] text-purple-900 font-medium mt-0.5 flex items-center gap-1">
                              <ShieldCheck size={11} className="text-purple-600" />
                              {c.insuranceProvider} ({claimStage(c)})
                            </div>
                          )}
                          <div className="mt-1.5 flex items-center justify-between text-[11px]">
                            <span className="text-slate-500">
                              Billed: <span className="font-mono text-slate-700">{inr(c.totalAmount)}</span>
                            </span>
                            <span
                              className={`font-mono font-bold text-[12.5px] ${
                                bal > 0 ? "text-amber-900" : "text-emerald-700"
                              }`}
                            >
                              {bal > 0 ? inr(bal) : isBilledToInsurance(c) ? "Insurance" : "Settled"}
                            </span>
                          </div>
                        </div>
                      )
                    })
                  )}
                </div>
              </div>

              {/* ── RIGHT MAIN PANEL: ACTIVE PATIENT WORKSPACE (8 cols) ── */}
              <div className="lg:col-span-8 space-y-4 min-w-0">
                {!selectedClaim ? (
                  <div className="bg-white border border-[#CBD5E1] p-12 text-center shadow-2xs">
                    <div className="text-4xl mb-3">🧾</div>
                    <h3 className="font-bold text-slate-800 text-base">No Patient Selected</h3>
                    <p className="text-slate-500 text-xs mt-1">
                      Select a patient from the queue on the left or search by UMR/Name above to view and settle billing.
                    </p>
                  </div>
                ) : (
                  (() => {
                    const kind = billKind(selectedClaim.department)
                    // Only admissions can be billed to insurance; OP is patient-pay.
                    const cashless = isCashlessEligible(selectedClaim)
                    const tone = deptTone(selectedClaim.department)
                    const balance = Math.round(selectedClaim.balanceDue || 0)
                    const los = daysSince(selectedClaim.dateOfService)
                    const bedCharges = selectedClaim.items
                      .filter((i) => i.category === "Room / Bed Charges")
                      .reduce((a, i) => a + i.total, 0)
                    const groups = Array.from(
                      selectedClaim.items.reduce((m, it) => {
                        const list = m.get(it.category) ?? []
                        list.push(it)
                        m.set(it.category, list)
                        return m
                      }, new Map<string, InvoiceItem[]>()),
                    )
                    const context: { label: string; value: string }[] =
                      kind === "ip"
                        ? [
                            { label: "Admitted", value: fmtDate(selectedClaim.dateOfService) },
                            { label: "Length of stay", value: `${los} day${los === 1 ? "" : "s"}` },
                            { label: "Bed charges", value: inr(bedCharges) },
                            { label: "Care pathway", value: selectedClaim.carePathway || selectedClaim.department },
                            { label: "Payer", value: selectedClaim.insuranceProvider },
                            { label: "Pre-auth", value: selectedClaim.preAuthCode || "—" },
                          ]
                        : kind === "er"
                          ? [
                              { label: "Encounter", value: selectedClaim.encounterId || selectedClaim.invoiceNo },
                              { label: "Arrived", value: fmtDate(selectedClaim.dateOfService) },
                              { label: "Care pathway", value: selectedClaim.carePathway || "Emergency" },
                              { label: "Payer", value: selectedClaim.insuranceProvider },
                              { label: "Pre-auth", value: selectedClaim.preAuthCode || "—" },
                              { label: "Attending", value: selectedClaim.attendingDoctor || "—" },
                            ]
                          : [
                              { label: "Consultant", value: selectedClaim.attendingDoctor || "—" },
                              { label: "Visit date", value: fmtDate(selectedClaim.dateOfService) },
                              { label: "Services", value: String(selectedClaim.items.length) },
                              { label: "Payer", value: selectedClaim.insuranceProvider },
                            ]
                    const quick: { label: string; amount: number }[] =
                      kind === "ip"
                        ? [
                            { label: "Advance 50%", amount: Math.ceil(balance / 2) },
                            { label: "Final settlement", amount: balance },
                          ]
                        : kind === "er"
                          ? [
                              { label: "Emergency deposit", amount: Math.min(balance, 2000) },
                              { label: "Full settlement", amount: balance },
                            ]
                          : [{ label: "Full amount", amount: balance }]
                    const quickAmounts = quick.filter(
                      (q, i) => i === quick.length - 1 || (q.amount > 0 && q.amount < balance),
                    )

                    return (
                      <>
                        {/* Top Bar for Selected Patient Workspace */}
                        <div className="bg-white border border-[#CBD5E1] p-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
                          <div className="text-[12.5px] font-medium text-slate-600 truncate">
                            Currently Billing: <strong className="text-slate-900 font-bold">{selectedClaim.patientName}</strong> ({selectedClaim.patientId}) · Invoice <span className="font-mono text-blue-700 font-bold">{selectedClaim.invoiceNo}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setUserDeselected(true)
                              setSelectedClaimId(null)
                            }}
                            className="px-3 py-1 bg-slate-100 border border-slate-300 hover:bg-slate-200 text-slate-700 text-[11.5px] font-bold rounded-xs transition-colors cursor-pointer shrink-0"
                          >
                            Deselect Patient
                          </button>
                        </div>
                      {/* Patient + balance */}
                      <section className="bg-white border border-[#CBD5E1] shadow-2xs">
                        <div className="px-5 py-4 flex flex-wrap items-start gap-4">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h2 className="text-[16px] font-bold text-[#0F172A]">
                                {selectedClaim.patientName}
                              </h2>
                              <span className="font-mono text-[11px] text-[#475569] bg-[#F1F5F9] px-1.5 py-0.5">
                                {selectedClaim.patientId}
                              </span>
                              <span
                                className="text-[11px] font-bold uppercase px-1.5 py-0.5"
                                style={{ backgroundColor: tone.tint, color: tone.color }}
                              >
                                {KIND_LABEL[kind]}
                              </span>
                            </div>
                            <div className="text-[12px] text-[#64748B] mt-1">
                              {selectedClaim.age}y · {selectedClaim.gender} ·{" "}
                              {selectedClaim.phone || "—"} · Invoice{" "}
                              <span className="font-mono">{selectedClaim.invoiceNo}</span>
                            </div>
                          </div>
                          <div className="ml-auto text-right flex items-center gap-3">
                            <div>
                              <div className="text-[11.5px] font-bold uppercase tracking-wider text-[#64748B]">
                                {balance > 0
                                  ? "Balance due"
                                  : isBilledToInsurance(selectedClaim)
                                    ? "Billed to insurance"
                                    : "Settled"}
                              </div>
                              <div
                                className="font-mono text-[24px] font-bold leading-none mt-1"
                                style={{ color: balance > 0 ? "#78350F" : "#15803D" }}
                              >
                                {inr(balance)}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                setReceiptData({
                                  claim: selectedClaim,
                                  payment:
                                    selectedClaim.payments && selectedClaim.payments.length > 0
                                      ? selectedClaim.payments[selectedClaim.payments.length - 1]
                                      : null,
                                })
                                setShowReceiptModal(true)
                              }}
                              className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 text-[12px] font-bold rounded-sm cursor-pointer transition-colors inline-flex items-center gap-1.5 shrink-0"
                              title="Print Tax Invoice / Receipt Slip"
                            >
                              <Printer size={14} /> Print Bill
                            </button>
                            {balance > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPayAmount(balance)
                                  setShowConfirmPayModal(true)
                                }}
                                className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold rounded-sm cursor-pointer transition-colors inline-flex items-center gap-1.5 shrink-0 shadow-xs"
                                title="Settle Outstanding Balance"
                              >
                                <Check size={14} /> Settle Bill
                              </button>
                            )}
                            <SendToPatientButton
                              label="Send to patient"
                              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold rounded-sm cursor-pointer transition-colors inline-flex items-center gap-1.5 shrink-0 shadow-xs"
                              kind="bill"
                              patient={{
                                name: selectedClaim.patientName,
                                phone: selectedClaim.phone,
                                email: selectedClaim.email,
                                id: selectedClaim.patientId,
                              }}
                              vars={billMessageVars(selectedClaim)}
                              buildDocument={() =>
                                buildBillDocument(
                                  selectedClaim,
                                  selectedClaim.payments && selectedClaim.payments.length > 0
                                    ? selectedClaim.payments[selectedClaim.payments.length - 1]
                                    : null,
                                )
                              }
                            />
                          </div>
                        </div>

                        {/* Category context */}
                        <div
                          className={`grid grid-cols-2 sm:grid-cols-3 ${
                            context.length > 4 ? "lg:grid-cols-6" : "lg:grid-cols-4"
                          } gap-px bg-[#E2E8F0] border-t border-[#E2E8F0]`}
                        >
                          {context.map((c) => (
                            <div key={c.label} className="bg-slate-50 px-4 py-2.5 min-w-0">
                              <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
                                {c.label}
                              </div>
                              <div
                                className="text-[12.5px] font-semibold text-[#0F172A] truncate mt-0.5"
                                title={c.value}
                              >
                                {c.value}
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>

                      {/* Once billed to insurance, the counter only watches the
                          claim; the Insurance department works it. */}
                      {isBilledToInsurance(selectedClaim) && (
                        <div>
                          <ClaimPanel claim={selectedClaim} readOnly />
                          <section className="bg-white border border-t-0 border-[#CBD5E1] shadow-2xs">
                            <BillToInsurance
                              claim={selectedClaim}
                              onDone={(m) => showToast(m, "success")}
                              onError={(m) => showToast(m, "error")}
                            />
                          </section>
                        </div>
                      )}

                      {/* Charges, grouped by category */}
                      <section className="bg-white border border-[#CBD5E1] shadow-2xs">
                        <PanelTitle
                          title={kind === "ip" ? "Running bill" : "Charges"}
                          count={`${selectedClaim.items.length} items`}
                        />
                        <div className="overflow-x-auto">
                          <table className="w-full text-[12px]">
                            <thead>
                              <tr className="text-[11.5px] font-bold uppercase tracking-wider text-slate-500 border-b border-[#E2E8F0] bg-white">
                                <th className="text-left font-bold px-5 py-2">Service</th>
                                <th className="text-left font-bold px-2 py-2">Code</th>
                                <th className="text-right font-bold px-2 py-2">Qty</th>
                                <th className="text-right font-bold px-2 py-2">Rate</th>
                                <th className="text-right font-bold px-2 py-2">Amount</th>
                                {cashless && <th className="text-right font-bold px-2 py-2">Insurance</th>}
                                <th className="text-right font-bold px-5 py-2">Patient pays</th>
                              </tr>
                            </thead>
                            <tbody>
                              {groups.map(([cat, items]) => (
                                <React.Fragment key={cat}>
                                  <tr className="bg-[#F8FAFC]">
                                    <td
                                      colSpan={5}
                                      className="px-5 py-1.5 text-[11.5px] font-bold uppercase tracking-wider text-[#475569]"
                                    >
                                      {(cat as string) === "Radiology / Imaging" ? "Radiology" : cat}
                                    </td>
                                    {cashless && (
                                      <td className="px-2 py-1.5 text-right font-mono text-[11px] font-semibold text-blue-800">
                                        {inr(items.reduce((a, i) => a + (i.insuranceCovered || 0), 0))}
                                      </td>
                                    )}
                                    <td className="px-5 py-1.5 text-right font-mono text-[11px] font-semibold text-[#475569]">
                                      {inr(items.reduce((a, i) => a + i.patientPayable, 0))}
                                    </td>
                                  </tr>
                                  {items.map((item, idx) => (
                                    <tr
                                      key={item.id || `${cat}-${idx}`}
                                      className="border-b border-[#F1F5F9] last:border-0"
                                    >
                                      <td className="px-5 py-2 text-[#0F172A]">{item.description}</td>
                                      <td className="px-2 py-2 font-mono text-[11px] text-[#94A3B8]">{item.cptCode}</td>
                                      <td className="px-2 py-2 text-right font-mono text-[#475569]">{item.quantity}</td>
                                      <td className="px-2 py-2 text-right font-mono text-[#475569]">{inr(item.unitPrice)}</td>
                                      <td className="px-2 py-2 text-right font-mono text-[#0F172A]">{inr(item.total)}</td>
                                      {cashless && (
                                        <td className="px-2 py-2 text-right font-mono text-blue-800">
                                          {item.insuranceCovered ? inr(item.insuranceCovered) : "—"}
                                        </td>
                                      )}
                                      <td className="px-5 py-2 text-right font-mono font-semibold text-[#0F172A]">
                                        {inr(item.patientPayable)}
                                      </td>
                                    </tr>
                                  ))}
                                </React.Fragment>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <div
                          className={`grid grid-cols-2 ${cashless ? "sm:grid-cols-4" : "sm:grid-cols-3"} border-t border-[#E2E8F0] bg-slate-50/60`}
                        >
                          {[
                            { l: "Gross total", v: selectedClaim.totalAmount, c: "#0F172A" },
                            ...(cashless
                              ? [{ l: "Insurance covers", v: selectedClaim.insurancePortion || 0, c: "#1B4FD8" }]
                              : []),
                            { l: kind === "ip" ? "Advances paid" : "Paid to date", v: selectedClaim.amountPaid || 0, c: "#16A34A" },
                            { l: "Balance due", v: balance, c: balance > 0 ? "#78350F" : "#15803D" },
                          ].map((x) => (
                            <div key={x.l} className="px-5 py-3 border-r border-[#EDF1F7] last:border-r-0">
                              <div className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">
                                {x.l}
                              </div>
                              <div className="font-mono text-[15px] font-bold mt-0.5" style={{ color: x.c }}>
                                {inr(x.v)}
                              </div>
                            </div>
                          ))}
                        </div>
                      </section>

                      {/* Settle: the patient pays, or the bill goes to insurance.
                          After the hand-over only the co-pay is left, paid normally. */}
                      {balance > 0 && cashless && !isBilledToInsurance(selectedClaim) && (
                        <div className="bg-white border border-[#CBD5E1] shadow-2xs p-1.5 grid grid-cols-2 gap-1.5">
                          {(
                            [
                              ["patient", "Patient pays", "Cash, UPI, card or split"],
                              ["insurance", "Bill to insurance", "Cashless — set insurance vs co-pay"],
                            ] as const
                          ).map(([id, label, hint]) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => setPayTarget(id)}
                              className={`px-4 py-2.5 text-left border cursor-pointer transition-colors ${
                                payTarget === id
                                  ? "bg-blue-600 border-blue-700 text-white"
                                  : "bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100"
                              }`}
                            >
                              <div className="text-[13px] font-bold flex items-center gap-2">
                                {id === "insurance" ? <ShieldCheck size={15} /> : <Banknote size={15} />}
                                {label}
                              </div>
                              <div className={`text-[11px] ${payTarget === id ? "text-blue-100" : "text-slate-500"}`}>
                                {hint}
                              </div>
                            </button>
                          ))}
                        </div>
                      )}

                      {balance > 0 && cashless && payTarget === "insurance" && !isBilledToInsurance(selectedClaim) ? (
                        <section className="bg-white border border-[#CBD5E1] shadow-2xs">
                          <PanelTitle title="Bill to insurance" />
                          <BillToInsurance
                            claim={selectedClaim}
                            onDone={(m) => {
                              showToast(m, "success")
                              setPayTarget("patient")
                            }}
                            onError={(m) => showToast(m, "error")}
                          />
                        </section>
                      ) : balance > 0 ? (
                        <form
                          onSubmit={handleInitiatePayment}
                          className="bg-white border border-[#CBD5E1] shadow-2xs"
                        >
                          <PanelTitle
                            title={
                              isBilledToInsurance(selectedClaim)
                                ? "Collect patient co-pay"
                                : "Collect payment"
                            }
                            actions={
                            <div className="flex flex-wrap gap-1.5">
                              {quickAmounts.map((q) => (
                                <button
                                  key={q.label}
                                  type="button"
                                  onClick={() => {
                                    setPayAmount(q.amount)
                                    setTenderedCash(q.amount)
                                    setSplitCashAmount(Math.floor(q.amount / 2))
                                    setSplitDigitalAmount(Math.ceil(q.amount / 2))
                                  }}
                                  className={`px-2.5 py-1 text-[11px] font-bold border cursor-pointer transition-colors ${
                                    payAmount === q.amount
                                      ? "bg-blue-600 border-blue-700 text-white"
                                      : "bg-blue-50 border-blue-300 text-blue-800 hover:bg-blue-100"
                                  }`}
                                >
                                  {q.label} · {inr(q.amount)}
                                </button>
                              ))}
                            </div>
                            }
                          />

                          <div className="p-5 space-y-4">
                            <div>
                              <div className="text-[11.5px] font-bold uppercase tracking-wider text-[#64748B] mb-2">
                                Payment method
                              </div>
                              <div className="grid grid-cols-3 lg:grid-cols-5 gap-2">
                                {PAY_MODES.map((mode) => {
                                  const active = payMode === mode.id && !isSplitPay
                                  return (
                                    <button
                                      key={mode.id}
                                      type="button"
                                      onClick={() => {
                                        setPayMode(mode.id)
                                        setIsSplitPay(false)
                                      }}
                                      className={`px-2 py-2.5 border text-center cursor-pointer transition-colors ${
                                        active
                                          ? "bg-blue-50 border-blue-600 text-blue-800 ring-1 ring-blue-600"
                                          : "bg-white border-[#CBD5E1] text-slate-700 hover:bg-slate-50"
                                      }`}
                                    >
                                      <mode.Icon size={16} className="mx-auto" />
                                      <div className="text-[11px] font-semibold mt-1">
                                        {mode.label}
                                      </div>
                                    </button>
                                  )
                                })}
                              </div>
                              <label className="mt-2.5 inline-flex items-center gap-2 text-[12px] text-[#475569] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={isSplitPay}
                                  onChange={(e) => setIsSplitPay(e.target.checked)}
                                  className="accent-blue-600"
                                />
                                Split between cash and UPI
                              </label>
                            </div>

                            {isSplitPay ? (
                              <div className="grid grid-cols-2 gap-3 p-3 bg-[#F8FAFC] border border-[#E2E8F0]">
                                {(
                                  [
                                    ["Cash", splitCashAmount, (v: number) => {
                                      setSplitCashAmount(v)
                                      setSplitDigitalAmount(Math.max(0, payAmount - v))
                                    }],
                                    ["UPI / Digital", splitDigitalAmount, (v: number) => {
                                      setSplitDigitalAmount(v)
                                      setSplitCashAmount(Math.max(0, payAmount - v))
                                    }],
                                  ] as const
                                ).map(([label, value, set]) => (
                                  <label key={label} className="block">
                                    <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                      {label}
                                    </span>
                                    <input
                                      type="number"
                                      min={0}
                                      value={Number.isFinite(value) ? value : ""}
                                      onChange={(e) => set(Math.max(0, Number(e.target.value) || 0))}
                                      className={fieldCls}
                                    />
                                  </label>
                                ))}
                              </div>
                            ) : payMode === "Cash" ? (
                              <div className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
                                <div className="grid grid-cols-2 gap-3">
                                  <label className="block">
                                    <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                      Cash tendered
                                    </span>
                                    <input
                                      type="number"
                                      min={0}
                                      value={Number.isFinite(tenderedCash) ? tenderedCash : ""}
                                      onChange={(e) => setTenderedCash(Math.max(0, Number(e.target.value) || 0))}
                                      className={fieldCls}
                                    />
                                  </label>
                                  <div>
                                    <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                      Change to return
                                    </span>
                                    <div className="px-3 py-2 bg-white border border-[#E2E8F0] font-mono text-[14px] font-bold text-[#16A34A]">
                                      {inr(Math.max(0, (Number(tenderedCash) || 0) - payAmount))}
                                    </div>
                                  </div>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11.5px] text-[#94A3B8]">Tendered:</span>
                                  {Array.from(new Set([payAmount, 500, 1000, 2000, 5000]))
                                    .filter((a) => a > 0)
                                    .map((amt) => (
                                      <button
                                        key={amt}
                                        type="button"
                                        onClick={() => setTenderedCash(amt)}
                                        className="px-2 py-0.5 bg-white border border-[#CBD5E1] font-mono text-[11px] text-[#334155] hover:border-[#0F172A] cursor-pointer"
                                      >
                                        {inr(amt)}
                                      </button>
                                    ))}
                                </div>
                              </div>
                            ) : payMode === "UPI / Digital" ? (
                              <div className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] flex items-center gap-3">
                                <div className="w-10 h-10 rounded-lg bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0 text-blue-600">
                                  <Smartphone size={20} />
                                </div>
                                <div className="text-[12px] text-[#475569]">
                                  <div className="font-semibold text-[#0F172A]">
                                    UPI / Digital Payment — {inr(payAmount)}
                                  </div>
                                  <div className="font-mono text-[11.5px] mt-0.5">
                                    hospital.cashier@hdfcbank
                                  </div>
                                  <div className="text-[11px] text-[#94A3B8] mt-0.5">
                                    Collect via UPI app (BHIM, GPay, PhonePe, Paytm) or digital terminal.
                                  </div>
                                </div>
                              </div>
                            ) : null}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                              <label className="block">
                                <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                  Amount to collect
                                </span>
                                <input
                                  type="number"
                                  required
                                  step={1}
                                  min={1}
                                  max={balance}
                                  value={Number.isFinite(payAmount) ? Math.round(payAmount) : ""}
                                  onChange={(e) =>
                                    setPayAmount(Math.min(balance, Math.max(0, Math.round(Number(e.target.value) || 0))))
                                  }
                                  className={`${fieldCls} text-[15px] font-bold`}
                                />
                              </label>
                              <label className="block">
                                <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                  Transaction reference
                                </span>
                                <input
                                  type="text"
                                  value={transactionRef}
                                  onChange={(e) => setTransactionRef(e.target.value)}
                                  placeholder="UPI ref / card approval code"
                                  className={fieldCls}
                                />
                              </label>
                            </div>
                            <label className="block">
                              <span className="block text-[11px] font-semibold text-[#475569] mb-1">
                                Remarks (optional)
                              </span>
                              <input
                                type="text"
                                value={cashierNotes}
                                onChange={(e) => setCashierNotes(e.target.value)}
                                placeholder={
                                  kind === "ip"
                                    ? "e.g. Advance against running bill"
                                    : kind === "er"
                                      ? "e.g. Deposit collected after stabilisation"
                                      : "e.g. Settled at OP counter"
                                }
                                className={fieldBase}
                              />
                            </label>

                            <button
                              type="submit"
                              disabled={payAmount <= 0}
                              className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 border border-emerald-700 text-white text-[14px] font-bold cursor-pointer transition-colors shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                              Collect {inr(payAmount)}
                              {payAmount < balance && (
                                <span className="font-normal opacity-80">
                                  {" "}
                                  · {inr(balance - payAmount)} stays due
                                </span>
                              )}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <section className="bg-white border border-[#CBD5E1] shadow-2xs p-6 space-y-4">
                          <div className="flex items-center gap-3">
                            <CheckCircle2 size={28} className="text-[#16A34A] shrink-0" />
                            <div className="min-w-0">
                              <h3 className="text-[14px] font-bold text-[#0F172A]">
                                {isBilledToInsurance(selectedClaim)
                                  ? "Billed to insurance — nothing to collect"
                                  : "Fully settled"}
                              </h3>
                              <p className="text-[12px] text-[#64748B]">
                                {isBilledToInsurance(selectedClaim)
                                  ? `${selectedClaim.insuranceProvider} pays this bill; the patient can be cleared for`
                                  : "No balance remains; financial clearance is granted for this"}{" "}
                                {kind === "ip" ? "discharge" : kind === "er" ? "the ER visit" : "the visit"}.
                              </p>
                            </div>
                            <div className="ml-auto flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setReceiptData({
                                    claim: selectedClaim,
                                    payment:
                                      selectedClaim.payments && selectedClaim.payments.length > 0
                                        ? selectedClaim.payments[selectedClaim.payments.length - 1]
                                        : null,
                                  })
                                  setShowReceiptModal(true)
                                }}
                                className="px-3.5 py-2 bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold rounded-sm cursor-pointer inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                              >
                                <Printer size={15} /> Print Official Bill / Slip
                              </button>
                              <SendToPatientButton
                                label="Send to patient"
                                className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold rounded-sm cursor-pointer inline-flex items-center gap-1.5 transition-colors shadow-2xs"
                                kind="bill"
                                patient={{
                                  name: selectedClaim.patientName,
                                  phone: selectedClaim.phone,
                                  email: selectedClaim.email,
                                  id: selectedClaim.patientId,
                                }}
                                vars={billMessageVars(selectedClaim)}
                                buildDocument={() =>
                                  buildBillDocument(
                                    selectedClaim,
                                    selectedClaim.payments && selectedClaim.payments.length > 0
                                      ? selectedClaim.payments[selectedClaim.payments.length - 1]
                                      : null,
                                  )
                                }
                              />
                            </div>
                          </div>
                        </section>
                      )}
                    </>
                  )
                })())}
              </div>
            </div>
          </div>
        )}

        {activeTab === "unified_bill" && <UnifiedBillView />}
      </main>

      {/* =========================================================================
          MODAL: OFFICIAL PAYMENT RECEIPT / TAX INVOICE SLIP (Standardized Reference)
         ========================================================================= */}
      {showReceiptModal && receiptData && (
        <HospitalReceiptModal
          claim={receiptData.claim}
          payment={receiptData.payment}
          onClose={() => setShowReceiptModal(false)}
        />
      )}

      {/* =========================================================================
          MODAL: PAYMENT CONFIRMATION DIALOG
         ========================================================================= */}
      {showConfirmPayModal && selectedClaim && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white shadow-xl max-w-md w-full overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="bg-white border-b border-[#E2E8F0] text-slate-900 px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 bg-blue-600 text-white flex items-center justify-center">
                  <Receipt size={15} />
                </span>
                <h3 className="font-bold text-sm">
                  Confirm payment
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowConfirmPayModal(false)}
                className="w-7 h-7 bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              {/* Patient & Invoice Info Card */}
              <div className="bg-slate-50 border border-slate-200 p-3 space-y-1.5">
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">Patient:</span>
                  <span className="font-bold text-slate-900 text-sm">
                    {selectedClaim.patientName}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">MRN / UMR:</span>
                  <span className="font-mono font-bold text-slate-700">
                    {selectedClaim.mrn || selectedClaim.patientId}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">
                    Invoice No:
                  </span>
                  <span className="font-mono font-bold text-blue-700">
                    {selectedClaim.invoiceNo}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-500 font-medium">
                    Department:
                  </span>
                  <span className="font-semibold text-slate-700">
                    {selectedClaim.department}
                  </span>
                </div>
              </div>

              {/* Payment Details */}
              <div className="bg-emerald-50/60 border border-emerald-200 p-3 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-emerald-900 font-bold">
                    Payment Amount:
                  </span>
                  <span className="font-mono font-bold text-emerald-800 text-base">
                    ₹{payAmount.toLocaleString("en-IN")}
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-slate-600 font-medium">
                    Payment Mode:
                  </span>
                  <span className="font-bold text-slate-800 bg-white px-2 py-0.5 rounded border border-emerald-200">
                    {isSplitPay ? "Split (Cash + Digital)" : payMode}
                  </span>
                </div>
                {payMode === "Cash" && !isSplitPay && (
                  <div className="flex justify-between items-center text-[11px] pt-1 border-t border-emerald-100">
                    <span className="text-slate-500">
                      Tendered: ₹{tenderedCash.toLocaleString("en-IN")}
                    </span>
                    <span className="text-emerald-700 font-bold">
                      Change Due: ₹
                      {Math.max(0, tenderedCash - payAmount).toLocaleString(
                        "en-IN",
                      )}
                    </span>
                  </div>
                )}
              </div>

              {/* Diagnostic Orders Alert if applicable */}
              {(() => {
                const cs = BillingDatabase.getDepartmentClearanceStatus(
                  selectedClaim.patientName,
                  selectedClaim,
                )
                if (cs.hasLabOrders || cs.hasRadStudies) {
                  return (
                    <div className="bg-amber-50 border border-amber-200 p-2.5 flex items-start gap-2">
                      <span className="text-base text-amber-600">🔬</span>
                      <div>
                        <div className="font-bold text-amber-950 text-xs">
                          Diagnostic Clearance Included
                        </div>
                        <p className="text-[11px] text-amber-800 mt-0.5">
                          {cs.hasLabOrders &&
                            `• ${cs.labTestNames.length} Lab Test(s) `}
                          {cs.hasRadStudies &&
                            `• ${cs.radStudyNames.length} Radiology Study `}
                          will be unlocked. You will be prompted to send the
                          cleared orders to departments upon confirming.
                        </p>
                      </div>
                    </div>
                  )
                }
                return null
              })()}

              <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowConfirmPayModal(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={executeConfirmedPayment}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 border border-emerald-700 text-white font-bold text-xs cursor-pointer shadow-md transition-all flex items-center gap-1.5"
                >
                  <span>✓</span> Confirm &amp; Pay ₹
                  {payAmount.toLocaleString("en-IN")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: POST-PAYMENT DIAGNOSTIC CLEARANCE TRANSMISSION
         ========================================================================= */}
      {postPayClearanceModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white shadow-xl max-w-lg w-full overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="bg-white border-b border-[#E2E8F0] text-slate-900 px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 bg-emerald-600 text-white flex items-center justify-center font-bold text-xs">
                  ✓
                </span>
                <div>
                  <h3 className="font-bold text-sm">Send Orders to Laboratory / Radiology?</h3>
                  <p className="text-[11px] text-slate-500">
                    Payment of ₹{postPayClearanceModal.payment.amount.toLocaleString("en-IN")} received • Receipt #{postPayClearanceModal.payment.receiptNo} • Billing Dept Action
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  showToast("Diagnostic transmission skipped. Orders remain pending clearance.", "info")
                  setReceiptData({ claim: postPayClearanceModal.claim, payment: postPayClearanceModal.payment })
                  setPostPayClearanceModal(null)
                  setShowReceiptModal(true)
                }}
                className="w-7 h-7 bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center font-bold text-xs cursor-pointer"
                title="Close & View Receipt"
              >
                ✕
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="bg-emerald-50 border border-emerald-200 p-3 flex items-center justify-between">
                <div>
                  <span className="text-slate-500 font-medium">Patient:</span>{" "}
                  <strong className="text-slate-900 text-sm">
                    {postPayClearanceModal.claim.patientName}
                  </strong>{" "}
                  <span className="text-slate-500 font-mono">
                    (
                    {postPayClearanceModal.claim.mrn ||
                      postPayClearanceModal.claim.patientId}
                    )
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-emerald-800 font-bold font-mono text-sm">
                    ₹
                    {postPayClearanceModal.payment.amount.toLocaleString(
                      "en-IN",
                    )}{" "}
                    PAID
                  </span>
                </div>
              </div>

              <div className="p-3 bg-blue-50/70 border border-blue-200 text-slate-700 font-medium leading-relaxed">
                <p className="font-bold text-blue-900 mb-0.5">Diagnostic Tests Prescribed</p>
                The payment has been confirmed by Central Billing. Would you like to send these diagnostic test orders to the Laboratory and/or Radiology departments now so they appear on their worklists?
              </div>

              {/* Department Clearance Cards */}
              <div className="space-y-2.5">
                {(() => {
                  const cs = BillingDatabase.getDepartmentClearanceStatus(
                    postPayClearanceModal.claim.patientName,
                    postPayClearanceModal.claim,
                  )
                  const isLabSent =
                    dispatchedClearances[
                      `${postPayClearanceModal.claim.patientName}_Laboratory`
                    ] || cs.labPendingCount === 0
                  const isRadSent =
                    dispatchedClearances[
                      `${postPayClearanceModal.claim.patientName}_Radiology`
                    ] || cs.radPendingCount === 0

                  return (
                    <>
                      {cs.hasLabOrders && (
                        <div className="p-3 bg-white border border-teal-200 flex items-center justify-between gap-3 shadow-xs">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 bg-teal-50 border border-teal-200 flex items-center justify-center shrink-0 text-teal-700 font-bold text-base">
                              🧪
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 text-xs">
                                Laboratory Department
                              </div>
                              <div className="text-[11px] text-teal-800 font-semibold truncate">
                                Tests: {cs.labTestNames.join(", ") || "Standard Lab Panel"}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0">
                            {isLabSent ? (
                              <span className="px-3 py-1.5 bg-emerald-100 border border-emerald-300 text-emerald-800 font-bold text-xs flex items-center gap-1">
                                ✓ Sent to Lab
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleDispatchClearance(
                                    postPayClearanceModal.claim.patientName,
                                    "Laboratory",
                                    postPayClearanceModal.payment.receiptNo,
                                    cs.labTestNames.join(" + "),
                                  )
                                }
                                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 border border-blue-700 text-white font-bold text-xs shadow-xs cursor-pointer flex items-center gap-1.5 transition-all"
                              >
                                <span>📤</span> Send to Lab
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {cs.hasRadStudies && (
                        <div className="p-3 bg-white border border-indigo-200 flex items-center justify-between gap-3 shadow-xs">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 bg-indigo-50 border border-indigo-200 flex items-center justify-center shrink-0 text-indigo-700 font-bold text-base">
                              🩻
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 text-xs">
                                Radiology &amp; Imaging
                              </div>
                              <div className="text-[11px] text-indigo-800 font-semibold truncate">
                                Studies: {cs.radStudyNames.join(", ") || "Imaging Studies"}
                              </div>
                            </div>
                          </div>

                          <div className="shrink-0">
                            {isRadSent ? (
                              <span className="px-3 py-1.5 bg-emerald-100 border border-emerald-300 text-emerald-800 font-bold text-xs flex items-center gap-1">
                                ✓ Sent to Radiology
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleDispatchClearance(
                                    postPayClearanceModal.claim.patientName,
                                    "Radiology",
                                    postPayClearanceModal.payment.receiptNo,
                                    cs.radStudyNames.join(" + "),
                                  )
                                }
                                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 border border-blue-700 text-white font-bold text-xs shadow-xs cursor-pointer flex items-center gap-1.5 transition-all"
                              >
                                <span>📤</span> Send to Radiology
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  )
                })()}
              </div>

              {/* Modal Footer Actions: Prominent Yes Send / No Skip */}
              <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    showToast("Diagnostic orders kept on hold. Showing payment receipt.", "info")
                    setReceiptData({
                      claim: postPayClearanceModal.claim,
                      payment: postPayClearanceModal.payment,
                    })
                    setPostPayClearanceModal(null)
                    setShowReceiptModal(true)
                  }}
                  className="w-full sm:w-auto px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer text-center transition-colors"
                >
                  ✕ No, Skip for Now
                </button>

                <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      const cs = BillingDatabase.getDepartmentClearanceStatus(
                        postPayClearanceModal.claim.patientName,
                        postPayClearanceModal.claim
                      );
                      if (cs.hasLabOrders) {
                        handleDispatchClearance(
                          postPayClearanceModal.claim.patientName,
                          "Laboratory",
                          postPayClearanceModal.payment.receiptNo,
                          cs.labTestNames.join(" + ")
                        );
                      }
                      if (cs.hasRadStudies) {
                        handleDispatchClearance(
                          postPayClearanceModal.claim.patientName,
                          "Radiology",
                          postPayClearanceModal.payment.receiptNo,
                          cs.radStudyNames.join(" + ")
                        );
                      }
                      showToast(
                        `✓ Diagnostic clearance dispatched by Billing Department! Receipt #${postPayClearanceModal.payment.receiptNo}.`,
                        "success"
                      );
                      setReceiptData({
                        claim: postPayClearanceModal.claim,
                        payment: postPayClearanceModal.payment,
                      })
                      setPostPayClearanceModal(null)
                      setShowReceiptModal(true)
                    }}
                    className="w-full sm:w-auto px-5 py-2 bg-emerald-600 hover:bg-emerald-700 border border-emerald-700 text-white font-bold text-xs cursor-pointer shadow-md flex items-center justify-center gap-1.5 transition-all"
                  >
                    <span>✓</span>
                    {(() => {
                      const cs = BillingDatabase.getDepartmentClearanceStatus(
                        postPayClearanceModal.claim.patientName,
                        postPayClearanceModal.claim
                      );
                      if (cs.hasLabOrders && cs.hasRadStudies) return "Yes, Send to Lab & Radiology";
                      if (cs.hasLabOrders) return "Yes, Send to Laboratory";
                      return "Yes, Send to Radiology";
                    })()}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =========================================================================
          MODAL: QUICK WALK-IN BILL CREATION
         ========================================================================= */}
      {showQuickBillModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white shadow-xl max-w-md w-full overflow-hidden border border-slate-200 animate-in zoom-in-95 duration-150">
            <div className="bg-white border-b border-[#E2E8F0] text-slate-900 px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 bg-blue-600 text-white flex items-center justify-center">
                  <Plus size={15} />
                </span>
                <h3 className="font-bold text-sm">Walk-in bill</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowQuickBillModal(false)}
                className="w-7 h-7 bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center font-bold text-xs cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form
              onSubmit={handleCreateQuickBill}
              className="p-5 space-y-3 text-xs"
            >
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Patient Full Name:
                </label>
                <input
                  type="text"
                  required
                  value={quickPatientName}
                  onChange={(e) => setQuickPatientName(e.target.value)}
                  placeholder="e.g. Patient Name"
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 text-xs focus:ring-2 focus:ring-blue-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    UMR Number (Optional):
                  </label>
                  <input
                    type="text"
                    value={quickUmr}
                    onChange={(e) => setQuickUmr(e.target.value)}
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Department:
                  </label>
                  <select
                    value={quickDept}
                    onChange={(e) => setQuickDept(e.target.value as any)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 text-xs font-semibold"
                  >
                    <option value="Outpatient">Outpatient</option>
                    <option value="Emergency">Emergency</option>
                    <option value="Inpatient">Inpatient Wards</option>
                    <option value="ICU">ICU</option>
                    <option value="Surgery">Surgery &amp; OT</option>
                    <option value="Laboratory">Laboratory</option>
                    <option value="Radiology">Radiology &amp; Imaging</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Service / Consultation:
                </label>
                <input
                  type="text"
                  required
                  list="billing-priced-items"
                  value={quickService}
                  onChange={(e) => pickQuickService(e.target.value)}
                  placeholder="Pick a priced service or test, or type one"
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 text-xs"
                />
                <datalist id="billing-priced-items">
                  {billableItems.map((i) => (
                    <option key={`${i.category}-${i.name}`} value={i.name}>{`₹${i.price}`}</option>
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Bill Amount (₹):
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={quickAmount ? quickAmount : ""}
                  onChange={(e) => {
                    const val = e.target.value;
                    setQuickAmount(val === "" ? ("" as any) : Number(val));
                  }}
                  className="w-full px-3 py-1.5 bg-white border border-slate-300 font-mono font-bold text-xs"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowQuickBillModal(false)}
                  className="px-4 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs cursor-pointer shadow-xs"
                >
                  Create &amp; Settle
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}

/* =========================================================================
   UNIFIED PATIENT BILL -- real consolidated bill across every department
   that has invoiced this patient, backed by /api/billing/umr-ledger/<id>
   (backend/backend/modules/billing/routes.py). This is real data,
   not the local BillingDatabase mock the rest of this file still reads from.
   ========================================================================= */
interface RealInvoiceItem {
  id: number
  description: string
  category: string | null
  quantity: number
  unit_price: number
  total: number
  insurance_covered: number
  patient_payable: number
}

interface RealInvoice {
  id: number
  invoice_no: string
  module: string
  total_amount: number
  paid_amount: number
  due_amount: number
  payment_status: string
  created_at: string
  items: RealInvoiceItem[]
}

interface UmrLedger {
  patient_id: string
  invoices: RealInvoice[]
  totals: {
    total_amount: number
    paid_amount: number
    due_amount: number
    invoice_count: number
  }
}

function UnifiedBillView() {
  const [patientId, setPatientId] = useState("")
  const [ledger, setLedger] = useState<(UmrLedger & { patient_name?: string }) | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [directory, setDirectory] = useState<
    Array<{ patient_id: string; patient_name: string; invoice_count: number; total_amount: number; due_amount: number }>
  >([])

  useEffect(() => {
    let cancelled = false
    const loadDirectory = async () => {
      const byPatient = new Map<
        string,
        { patient_id: string; patient_name: string; invoice_count: number; total_amount: number; due_amount: number }
      >()

      try {
        for (const l of BillingDatabase.getAllUmrLedgers()) {
          if (!l.umr || !l.invoices?.length) continue
          const total = l.invoices.reduce((a, x) => a + Number(x.totalAmount || 0), 0)
          const paid = l.invoices.reduce((a, x) => a + Number(x.amountPaid || 0), 0)
          byPatient.set(l.umr.toUpperCase(), {
            patient_id: l.umr,
            patient_name: l.patientName || l.umr,
            invoice_count: l.invoices.length,
            total_amount: total,
            due_amount: Math.max(0, total - paid),
          })
        }
      } catch {}

      try {
        const invRes = await apiFetch<{
          invoices?: Array<{
            patient_id?: string
            patient_name?: string
            invoice_no?: string
            total_amount?: number
            paid_amount?: number
            due_amount?: number
          }>
        }>("/api/billing/invoices?include=items")
        for (const inv of invRes?.invoices || []) {
          const pid = String(inv.patient_id || "").trim()
          if (!pid) continue
          const key = pid.toUpperCase()
          const cur = byPatient.get(key) || {
            patient_id: pid,
            patient_name: inv.patient_name || pid,
            invoice_count: 0,
            total_amount: 0,
            due_amount: 0,
          }
          cur.invoice_count += 1
          cur.total_amount += Number(inv.total_amount || 0)
          cur.due_amount += Number(inv.due_amount ?? Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0)))
          byPatient.set(key, cur)
        }
      } catch {}

      if (!cancelled) {
        setDirectory(Array.from(byPatient.values()).sort((a, b) => b.total_amount - a.total_amount))
      }
    }
    void loadDirectory()
    return () => {
      cancelled = true
    }
  }, [])

  const search = async (id: string) => {
    const rawQuery = id.trim()
    if (!rawQuery) return
    setLoading(true)
    setError(null)

    const qLower = rawQuery.toLowerCase()
    let targetUmr = rawQuery
    let resolvedName = ""

    // 1. Resolve from local BillingDatabase (UMR, MRN, Name, or Invoice No)
    try {
      const allLedgers = BillingDatabase.getAllUmrLedgers()
      const matchingLedger = allLedgers.find(
        (l) =>
          (l.umr || "").toLowerCase() === qLower ||
          (l.mrn || "").toLowerCase() === qLower ||
          (l.patientName || "").toLowerCase().includes(qLower) ||
          (l.invoices || []).some((inv) => (inv.invoiceNo || "").toLowerCase() === qLower),
      )
      if (matchingLedger) {
        targetUmr = matchingLedger.umr
        resolvedName = matchingLedger.patientName || ""
      }
    } catch {}

    // 2. If not resolved locally, resolve from backend /api/patients and /api/billing/invoices
    if (targetUmr === rawQuery) {
      try {
        const ptRes = await apiFetch<{
          patients?: Array<{ patient_id: string; name?: string; last_name?: string }>
        }>(`/api/patients?q=${encodeURIComponent(rawQuery)}`)
        const pts = ptRes?.patients || []
        const exact =
          pts.find((p) => p.patient_id.toLowerCase() === qLower) ||
          pts.find((p) => `${p.name || ""} ${p.last_name || ""}`.trim().toLowerCase().includes(qLower))
        if (exact?.patient_id) {
          targetUmr = exact.patient_id
          resolvedName = `${exact.name || ""} ${exact.last_name || ""}`.trim()
        }
      } catch {}
    }

    if (targetUmr === rawQuery) {
      const dirMatch = directory.find(
        (d) =>
          d.patient_id.toLowerCase() === qLower ||
          d.patient_name.toLowerCase().includes(qLower),
      )
      if (dirMatch) {
        targetUmr = dirMatch.patient_id
        resolvedName = dirMatch.patient_name
      }
    }

    // Local ledger (every bill raised in this app across all departments)
    const fromLocal = (): UmrLedger | null => {
      try {
        const l = BillingDatabase.getUmrLedger(targetUmr)
        if (!l || !l.invoices.length) return null
        if (!resolvedName && l.patientName) resolvedName = l.patientName
        const invoices: RealInvoice[] = l.invoices.map((c, i) => ({
          id: i + 1,
          invoice_no: c.invoiceNo,
          module: c.department,
          total_amount: Number(c.totalAmount || 0),
          paid_amount: Number(c.amountPaid || 0),
          due_amount: Math.max(0, Number(c.totalAmount || 0) - Number(c.amountPaid || 0)),
          payment_status:
            Number(c.balanceDue || 0) <= 0 || Number(c.amountPaid || 0) >= Number(c.totalAmount || 0)
              ? "paid"
              : Number(c.amountPaid || 0) > 0
                ? "partial"
                : "unpaid",
          created_at: c.createdAt || c.dateOfService || new Date().toISOString(),
          items: (c.items || []).map((it, j) => ({
            id: j + 1,
            description: it.description,
            category: it.category,
            quantity: it.quantity,
            unit_price: it.unitPrice,
            total: it.total,
            insurance_covered: it.insuranceCovered || 0,
            patient_payable: it.patientPayable,
          })),
        }))
        const totalAmount = invoices.reduce((a, x) => a + x.total_amount, 0)
        const paidAmount = invoices.reduce((a, x) => a + x.paid_amount, 0)
        const dueAmount = Math.max(0, totalAmount - paidAmount)
        return {
          patient_id: l.umr,
          invoices,
          totals: {
            total_amount: totalAmount,
            paid_amount: paidAmount,
            due_amount: dueAmount,
            invoice_count: invoices.length,
          },
        }
      } catch {
        return null
      }
    }

    try {
      let data: UmrLedger | null = null
      try {
        data = await apiFetch<UmrLedger>(
          `/api/billing/umr-ledger/${encodeURIComponent(targetUmr)}`,
        )
      } catch {
        // Backend optional
      }

      const local = fromLocal()
      // Merge backend and local invoices, deduplicating strictly by invoice_no
      const mergedInvoices: RealInvoice[] = []
      const seenInvNos = new Set<string>()

      ;(data?.invoices || []).forEach((inv) => {
        const norm = (inv.invoice_no || "").toLowerCase().trim()
        if (norm && !seenInvNos.has(norm)) {
          seenInvNos.add(norm)
          mergedInvoices.push(inv)
        }
      })

      ;(local?.invoices || []).forEach((inv) => {
        const norm = (inv.invoice_no || "").toLowerCase().trim()
        if (norm && !seenInvNos.has(norm)) {
          seenInvNos.add(norm)
          mergedInvoices.push(inv)
        }
      })

      const totalBilled = mergedInvoices.reduce((a, x) => a + Number(x.total_amount || 0), 0)
      const totalPaid = mergedInvoices.reduce((a, x) => a + Number(x.paid_amount || 0), 0)
      const totalDue = Math.max(0, totalBilled - totalPaid)

      const best: (UmrLedger & { patient_name?: string }) | null =
        mergedInvoices.length > 0
          ? {
              patient_id: data?.patient_id || local?.patient_id || targetUmr,
              patient_name: resolvedName || undefined,
              invoices: mergedInvoices,
              totals: {
                total_amount: totalBilled,
                paid_amount: totalPaid,
                due_amount: totalDue,
                invoice_count: mergedInvoices.length,
              },
            }
          : null

      setLedger(best)
      if (!best || !best.invoices.length) {
        setError(`No invoices found for patient query "${rawQuery}".`)
      }
    } catch {
      const local = fromLocal()
      setLedger(local ? { ...local, patient_name: resolvedName || undefined } : null)
      if (!local) setError(`No invoices found for patient query "${rawQuery}".`)
    } finally {
      setLoading(false)
    }
  }

  // Department Breakdown
  const deptSummary = useMemo(() => {
    if (!ledger?.invoices) return []
    const map = new Map<string, { module: string; count: number; billed: number; paid: number; due: number }>()
    ledger.invoices.forEach((inv) => {
      const mod = inv.module || "General"
      const cur = map.get(mod) || { module: mod, count: 0, billed: 0, paid: 0, due: 0 }
      cur.count += 1
      cur.billed += Number(inv.total_amount || 0)
      cur.paid += Number(inv.paid_amount || 0)
      cur.due += Math.max(0, Number(inv.total_amount || 0) - Number(inv.paid_amount || 0))
      map.set(mod, cur)
    })
    return Array.from(map.values()).sort((a, b) => b.billed - a.billed)
  }, [ledger])

  return (
    <div className="w-full space-y-4">
      <div className="bg-white border border-[#E2E8F0] p-4 shadow-xs">
        <label className="block text-[11px] font-bold uppercase tracking-wider text-[#64748B] mb-2">
          Find patient unified bill (UMR, MRN, or Patient Name)
        </label>
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="Patient ID, UMR, or Name (e.g. UMR-1001, PAT-1001)"
            value={patientId}
            onChange={(e) => setPatientId(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && search(patientId)}
            className="flex-1 h-9 px-3 border border-slate-300 text-xs font-mono"
          />
          <button
            type="button"
            onClick={() => search(patientId)}
            disabled={loading}
            className="h-9 px-4 bg-blue-600 hover:bg-blue-700 border border-blue-700 text-white font-bold text-xs cursor-pointer disabled:opacity-50"
          >
            {loading ? "Searching..." : "Search"}
          </button>
        </div>
        {error && <p className="text-xs text-rose-600 font-medium mt-2">{error}</p>}
        {directory.length > 0 && (
          <div className="mt-3 pt-3 border-t border-slate-100">
            <div className="text-[11.5px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
              Patients with Recorded Bills ({directory.length})
            </div>
            <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {directory.slice(0, 20).map((d) => (
                <button
                  key={d.patient_id}
                  type="button"
                  onClick={() => {
                    setPatientId(d.patient_id)
                    void search(d.patient_id)
                  }}
                  className="px-2.5 py-1 text-[11px] bg-slate-50 hover:bg-blue-50 border border-slate-200 hover:border-blue-300 rounded text-slate-700 hover:text-blue-700 font-medium cursor-pointer transition-colors"
                >
                  <span className="font-mono font-bold">{d.patient_id}</span>
                  {d.patient_name && d.patient_name !== d.patient_id ? ` · ${d.patient_name}` : ""}
                  {" · "}
                  <span className="text-slate-500">₹{Math.round(d.total_amount).toLocaleString("en-IN")}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {ledger && ledger.invoices.length > 0 && (
        <>
          <div className="bg-white border border-slate-200 px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 shadow-2xs">
            <div className="text-xs text-slate-700">
              Showing Unified Bill for{" "}
              <strong className="text-slate-900">{ledger.patient_name || ledger.patient_id}</strong>{" "}
              <span className="font-mono text-slate-500">({ledger.patient_id})</span>
            </div>
          </div>
          {/* Financial Overview Cards */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="bg-white border border-slate-200 p-3 shadow-2xs">
              <div className="text-[11px] text-slate-500 font-medium">Invoices Count</div>
              <div className="text-lg font-bold text-slate-900 font-mono">
                {ledger.totals.invoice_count} Bills
              </div>
            </div>
            <div className="bg-white border border-slate-200 p-3 shadow-2xs">
              <div className="text-[11px] text-slate-500 font-medium">Total Billed</div>
              <div className="text-lg font-bold text-slate-900 font-mono">
                ₹{Math.round(ledger.totals.total_amount).toLocaleString("en-IN")}
              </div>
            </div>
            <div className="bg-white border border-slate-200 p-3 shadow-2xs">
              <div className="text-[11px] text-slate-500 font-medium">Total Paid</div>
              <div className="text-lg font-bold text-emerald-700 font-mono">
                ₹{Math.round(ledger.totals.paid_amount).toLocaleString("en-IN")}
              </div>
            </div>
            <div className="bg-white border border-slate-200 p-3 shadow-2xs">
              <div className="text-[11px] text-slate-500 font-medium">Total Due (Outstanding)</div>
              <div className="text-lg font-bold text-rose-700 font-mono">
                ₹{Math.round(ledger.totals.due_amount).toLocaleString("en-IN")}
              </div>
            </div>
          </div>

          {/* Department Breakdown */}
          {deptSummary.length > 0 && (
            <div className="bg-white border border-slate-200 shadow-2xs overflow-hidden">
              <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                  Department Breakdown (Universal Cross-Department Reconciliation)
                </span>
                <span className="text-[11px] text-slate-500 font-medium">
                  {deptSummary.length} Departments
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50/50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2 text-left font-semibold">Department / Module</th>
                      <th className="px-4 py-2 text-center font-semibold">Bills</th>
                      <th className="px-4 py-2 text-right font-semibold">Billed (₹)</th>
                      <th className="px-4 py-2 text-right font-semibold">Paid (₹)</th>
                      <th className="px-4 py-2 text-right font-semibold">Due (₹)</th>
                      <th className="px-4 py-2 text-center font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {deptSummary.map((d) => (
                      <tr key={d.module} className="hover:bg-slate-50/50">
                        <td className="px-4 py-2 font-bold text-slate-800">{d.module}</td>
                        <td className="px-4 py-2 text-center text-slate-600">{d.count}</td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-slate-900">
                          ₹{Math.round(d.billed).toLocaleString("en-IN")}
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-emerald-700">
                          ₹{Math.round(d.paid).toLocaleString("en-IN")}
                        </td>
                        <td className="px-4 py-2 text-right font-mono font-semibold text-rose-700">
                          ₹{Math.round(d.due).toLocaleString("en-IN")}
                        </td>
                        <td className="px-4 py-2 text-center">
                          <span
                            className={`px-2 py-0.5 rounded text-[11.5px] font-bold ${
                              d.due <= 0
                                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                : d.paid > 0
                                ? "bg-amber-50 text-amber-700 border border-amber-200"
                                : "bg-rose-50 text-rose-700 border border-rose-200"
                            }`}
                          >
                            {d.due <= 0 ? "SETTLED" : d.paid > 0 ? "PARTIAL" : "UNPAID"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Action Header */}
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
              Department Invoices & Line Items ({ledger.invoices.length})
            </h3>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs font-semibold rounded shadow-2xs cursor-pointer flex items-center gap-1.5"
            >
              <span>🖨️ Print Unified Bill</span>
            </button>
          </div>

          {/* Detailed Invoices */}
          <div className="space-y-3">
            {ledger.invoices.map((inv) => (
              <div key={inv.invoice_no || inv.id} className="bg-white border border-slate-200 overflow-hidden shadow-2xs">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-slate-900 px-2 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                      {inv.module}
                    </span>
                    <span className="text-xs font-bold text-slate-900 font-mono">{inv.invoice_no}</span>
                    <span className="text-[11px] text-slate-500 ml-1">
                      {new Date(inv.created_at).toLocaleDateString("en-IN", {
                        day: "2-digit",
                        month: "short",
                        year: "numeric"
                      })}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      inv.payment_status === "paid" || inv.due_amount <= 0
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : inv.payment_status === "partial" || inv.paid_amount > 0
                        ? "bg-amber-50 text-amber-700 border border-amber-200"
                        : "bg-rose-50 text-rose-700 border border-rose-200"
                    }`}
                  >
                    {(inv.due_amount <= 0 ? "PAID" : inv.payment_status).toUpperCase()}
                  </span>
                </div>
                {inv.items.length > 0 && (
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50/30 text-slate-500 border-b border-slate-100">
                      <tr>
                        <th className="px-4 py-1.5 text-left font-semibold">Item Description</th>
                        <th className="px-4 py-1.5 text-left font-semibold">Category</th>
                        <th className="px-4 py-1.5 text-center font-semibold">Qty</th>
                        <th className="px-4 py-1.5 text-right font-semibold">Rate</th>
                        <th className="px-4 py-1.5 text-right font-semibold">Total (₹)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {inv.items.map((item, itemIdx) => (
                        <tr key={item.id || itemIdx} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/50">
                          <td className="px-4 py-1.5 text-slate-800 font-medium">{item.description}</td>
                          <td className="px-4 py-1.5 text-slate-500">{item.category || inv.module}</td>
                          <td className="px-4 py-1.5 text-center text-slate-600">{item.quantity || 1}</td>
                          <td className="px-4 py-1.5 text-right font-mono text-slate-600">
                            ₹{Math.round(item.unit_price || item.total).toLocaleString("en-IN")}
                          </td>
                          <td className="px-4 py-1.5 text-right font-mono font-semibold text-slate-900">
                            ₹{Math.round(item.total).toLocaleString("en-IN")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <div className="px-4 py-2 flex items-center justify-end gap-5 text-[11.5px] font-mono border-t border-slate-100 bg-slate-50/20">
                  <span>Total: <strong>₹{Math.round(inv.total_amount).toLocaleString("en-IN")}</strong></span>
                  <span className="text-emerald-700">Paid: <strong>₹{Math.round(inv.paid_amount).toLocaleString("en-IN")}</strong></span>
                  <span className="text-rose-700">Due: <strong>₹{Math.round(inv.due_amount).toLocaleString("en-IN")}</strong></span>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
