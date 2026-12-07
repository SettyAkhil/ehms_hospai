import { useState, useMemo, useRef, useEffect } from "react"
import { printCaseSummary } from "../../utils/insurancePrint"
import {
  ArrowLeft,
  Printer,
  MoreHorizontal,
  Send,
  User,
  Calendar,
  Bed,
  Shield,
  CreditCard,
  CheckCircle2,
  FileText,
  AlertCircle,
  Clock,
  Upload,
  ArrowRight,
  Sparkles,
  Home,
  Mail,
  Check,
  Building,
  DollarSign,
  FileCheck,
  Pill,
  Receipt,
  PlusCircle,
  ShieldAlert,
  Stethoscope,
  Activity,
  Eye,
  Download,
  RefreshCw,
} from "lucide-react"
import type { ComprehensiveClaimRecord } from "../../types/insurance"
import { DESK_STEPS, stepEvidence, stepOf } from "./deskGuide"
import { DocumentChecklist, NextStep } from "./forms"
import { MailComposer, MailThread } from "./mail"
import { Hint, KV, NEXT_HINT, StatusPill, fmtDate, fmtDateTime, inr, type Notify } from "./ui"
import { AuditTable, BillLines, Consumption, Readiness } from "./widgets"
import ClaimPharmacyBillsView from "./ClaimPharmacyBillsView"
import FixedPackageBillSection from "./FixedPackageBillSection"
import SendToInsurerFlow from "./SendToInsurerFlow"
import { InsuranceEngineService as E, classifyDocument } from "../../services/insuranceDb"
import ClaimPatientJourneyView from "./ClaimPatientJourneyView"
import ClaimEmailTrackerView from "./ClaimEmailTrackerView"
import PatientProfileModal from "./PatientProfileModal"
import ClaimDocumentPreviewModal from "./ClaimDocumentPreviewModal"
import {
  buildSourceDocumentPdfBlob,
  fetchClaimDocumentPreview,
  uploadClaimDocumentFile,
} from "../../utils/claimDocumentPreview"
import { fetchBillingSourceSnapshot, fetchHospAiDischargeSummarySource } from "../../utils/insuranceSourceDocs"
import { API_BASE } from "../../lib/constants"
import { getHospitalCode } from "../../lib/api"

const TABS = ["Current Step", "Bills & Pharmacy", "Fixed Package Bill", "Patient Journey", "Emails", "Documents", "Details", "History"] as const
type Tab = (typeof TABS)[number]

export default function ClaimWorkspace({
  c,
  notify,
  onBack,
  onOpenBilling,
  onOpenEmailHub,
}: {
  c: ComprehensiveClaimRecord
  notify: Notify
  onBack: () => void
  onOpenBilling?: () => void
  onOpenEmailHub?: () => void
}) {
  const [tab, setTab] = useState<Tab>("Current Step")
  const [patientModalOpen, setPatientModalOpen] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)

  // Adjudication form state for Details tab
  const [adjMode, setAdjMode] = useState<"idle" | "review">("idle")
  const [adjOutcome, setAdjOutcome] = useState<"Approved" | "Rejected" | "Query">("Approved")
  const [adjAmount, setAdjAmount] = useState<string>("")
  const [adjCode, setAdjCode] = useState("")
  const [adjNote, setAdjNote] = useState("")

  const stage = stepOf(c)
  const stageIdx = DESK_STEPS.findIndex((s) => s.id === stage.id)
  const closed = c.status === "CLOSED"
  const stopped = ["NOT_ELIGIBLE", "PREAUTH_REJECTED", "REJECTED"].includes(c.status)
  const mand = c.documents.filter((d) => d.isMandatory)
  const verified = mand.filter((d) => d.isUploaded && d.status === "Verified").length
  const initials = c.patientName.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()

  const policyNum = c.policy.policyNumber || "—"

  const [sourceBill, setSourceBill] = useState<any>(undefined)

  // Live aggregated expenses from hospital services and dispensed pharmacy
  const ledger = useMemo(() => E.getPatientTreatmentExpenses(c, sourceBill), [c, sourceBill])
  const hospitalBill = ledger.totalBilledAmount > 0 ? ledger.totalBilledAmount : c.totalHospitalBill || 0
  const approvedPreAuth = ledger.approvedPreAuthAmount || c.approvedPreAuthAmount || c.preAuth?.approvedAmount || 0
  const claimAmount = ledger.totalBilledAmount > 0 ? ledger.insuranceShare : c.finalClaimAmount || c.preAuth?.requestedAmount || 0
  const nonPayable = ledger.totalBilledAmount > 0 ? ledger.nonPayableAmount : c.nonPayableAmount || 0
  const patientShare = ledger.totalBilledAmount > 0 ? ledger.patientShare : c.patientShareAmount || 0

  // ── Dynamic pre-submission checklist & document counts ──────────────────────
  const APPROVED_ONWARDS = [
    "PREAUTH_APPROVED",
    "TREATMENT_IN_PROGRESS",
    "DISCHARGE_INITIATED",
    "FINAL_BILL_READY",
    "CLAIM_SUBMITTED",
    "CLAIM_QUERY_RAISED",
    "APPROVED",
    "PARTIALLY_APPROVED",
    "SETTLEMENT_PENDING",
    "CLOSED",
  ]
  const docsTotal = c.documents.length
  const uploadedCount = c.documents.filter((d) => d.isUploaded).length
  const verifiedCount = c.documents.filter((d) => d.isUploaded && d.status === "Verified").length
  const toUploadCount = c.documents.filter((d) => !d.isUploaded).length

  const finalBillDoc =
    c.documents.find((d) => d.documentType === "Final Bill" || d.documentType === "Final bill") ??
    c.documents.find((d) => classifyDocument(d.documentType).key === "final-bill")
  const itemisedBillDoc = c.documents.find((d) => d.documentType === "Final Itemised Bill")
  const isFinalBillGenerated = !!(finalBillDoc?.isUploaded || itemisedBillDoc?.isUploaded || c.invoiceNo)
  const isFinalBillDocVerified = !!(
    finalBillDoc &&
    finalBillDoc.isUploaded &&
    finalBillDoc.status === "Verified" &&
    (!itemisedBillDoc || (itemisedBillDoc.isUploaded && itemisedBillDoc.status === "Verified"))
  )
  const isFinalBillReverify = !!(finalBillDoc?.needsReverification || itemisedBillDoc?.needsReverification)
  const finalBillDone = isFinalBillDocVerified

  const dischargeDoc = c.documents.find((d) => classifyDocument(d.documentType).key === "discharge-summary")
  const isDischargeDocVerified = !!(dischargeDoc && dischargeDoc.isUploaded && dischargeDoc.status === "Verified")

  const treatmentDone =
    !!c.treatmentCompletedAt ||
    [
      "DISCHARGE_INITIATED",
      "FINAL_BILL_READY",
      "CLAIM_SUBMITTED",
      "CLAIM_QUERY_RAISED",
      "APPROVED",
      "PARTIALLY_APPROVED",
      "SETTLEMENT_PENDING",
      "PAYMENT_RECEIVED",
      "RECONCILED",
      "CLOSED",
    ].includes(c.status)
  const preAuthDone = !!c.preAuth?.approvalCode || APPROVED_ONWARDS.includes(c.status)
  const docsDone = mand.length > 0 && verified === mand.length
  const clearanceDone = APPROVED_ONWARDS.includes(c.status)

  const allDischargeGatesPassed =
    preAuthDone &&
    treatmentDone &&
    finalBillDone &&
    isDischargeDocVerified &&
    docsDone &&
    claimAmount > 0 &&
    Boolean(c.invoiceNo)

  const [emrJourney, setEmrJourney] = useState<{ admissions?: any[]; bed_allocations?: any[] } | null>(null)
  const clinicalCtx = useMemo(() => E.resolveAdmissionClinicalContext(c, emrJourney), [c, emrJourney])

  const dischargeRequiredDocs = useMemo(() => {
    const checkSlot = (label: string, matcher: (d: typeof c.documents[number]) => boolean) => {
      const matches = c.documents.filter(matcher)
      if (!matches.length) return { label, state: "Missing" as const, detail: "Not attached" }
      if (matches.some((d) => d.needsReverification)) return { label, state: "Re-Verify" as const, detail: "Source updated — verify manually" }
      if (matches.every((d) => d.isUploaded && d.status === "Verified")) return { label, state: "Verified" as const, detail: "Manually verified" }
      if (matches.some((d) => d.isUploaded)) return { label, state: "Attached" as const, detail: "Attached — awaiting manual verification" }
      return { label, state: "Missing" as const, detail: "Not uploaded" }
    }
    return [
      checkSlot("Discharge Summary", (d) => classifyDocument(d.documentType).key === "discharge-summary"),
      checkSlot("Final Itemised Bill", (d) => d.documentType === "Final Itemised Bill" || classifyDocument(d.documentType).key === "final-bill"),
      checkSlot("Reports & Pharmacy Bills", (d) => ["pharmacy", "investigations"].includes(classifyDocument(d.documentType).key)),
      checkSlot("Pre-auth Approval Letter", (d) => classifyDocument(d.documentType).key === "preauth-approval"),
    ]
  }, [c.documents])

  const [treatmentNotes, setTreatmentNotes] = useState("")
  const [completingTreatment, setCompletingTreatment] = useState(false)
  const [generatingBill, setGeneratingBill] = useState(false)
  const [downloadingItemised, setDownloadingItemised] = useState(false)
  const [compilingSummary, setCompilingSummary] = useState(false)
  const [syncingSources, setSyncingSources] = useState(false)

  const triggerBlobDownload = (blob: Blob, fileName: string) => {
    if (!(blob instanceof Blob) || blob.size === 0) {
      throw new Error(`Invalid or empty PDF document for "${fileName}".`)
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = fileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const syncSourceDocuments = async (silent = false) => {
    setSyncingSources(true)
    try {
      const updates: Array<{
        docId: string
        contentHash: string
        sourceModule?: "HospAI Clinical Summaries" | "Billing"
        sourceRecordId?: string
        invoiceNo?: string
      }> = []

      if (dischargeDoc) {
        const hospSrc = await fetchHospAiDischargeSummarySource(c)
        updates.push({
          docId: dischargeDoc.id,
          contentHash: hospSrc.contentHash,
          sourceModule: "HospAI Clinical Summaries",
          sourceRecordId: hospSrc.sourceRecordId,
        })
      }

      let fetchedBill: any = undefined
      if (finalBillDoc || itemisedBillDoc) {
        try {
          const billSnap = await fetchBillingSourceSnapshot(c)
          fetchedBill = billSnap.bill
          setSourceBill(billSnap.bill)
          if (finalBillDoc) {
            updates.push({
              docId: finalBillDoc.id,
              contentHash: billSnap.finalBillHash,
              sourceModule: "Billing",
              sourceRecordId: billSnap.sourceRecordId,
              invoiceNo: billSnap.invoiceNo || undefined,
            })
          }
          if (itemisedBillDoc) {
            updates.push({
              docId: itemisedBillDoc.id,
              contentHash: billSnap.itemisedBillHash,
              sourceModule: "Billing",
              sourceRecordId: billSnap.sourceRecordId,
              invoiceNo: billSnap.invoiceNo || undefined,
            })
          }
        } catch { }
      }

      if (updates.length > 0) {
        E.syncSourceDocumentHashes(c.id, updates)
      }
      E.recalculateClaimFinancials(c.id, fetchedBill)
      if (!silent) notify("Source clinical and billing records refreshed.", "success")
    } catch (err) {
      if (!silent) notify(err instanceof Error ? err.message : "Failed to refresh source records", "error")
    } finally {
      setSyncingSources(false)
    }
  }

  useEffect(() => {
    void syncSourceDocuments(true)
    const pk = c.patientId || c.mrn
    if (pk && typeof fetch === "function") {
      fetch(`${API_BASE}/api/patients/${encodeURIComponent(pk)}/journey`, {
        credentials: "include",
        headers: { "X-Hospital-Code": getHospitalCode() },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && (Array.isArray(data.admissions) || Array.isArray(data.bed_allocations))) {
            setEmrJourney(data)
          }
        })
        .catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.id])

  const onCompleteTreatment = () => {
    setCompletingTreatment(true)
    try {
      E.completeTreatment(c.id, { notes: treatmentNotes.trim() || undefined })
      notify("Treatment marked completed. Progressed to Discharge & Final Bill.", "success")
      setTreatmentNotes("")
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to complete treatment", "error")
    } finally {
      setCompletingTreatment(false)
    }
  }

  const onSyncAttachDownloadSingleBill = async (kind: "Final Bill" | "Final Itemised Bill") => {
    const setBusy = kind === "Final Bill" ? setGeneratingBill : setDownloadingItemised
    setBusy(true)
    try {
      const snap = await fetchBillingSourceSnapshot(c)
      const fileName =
        kind === "Final Bill" ? `${snap.invoiceNo}-final-bill.pdf` : `${snap.invoiceNo}-itemised-bill.pdf`
      const existingDoc = kind === "Final Bill" ? finalBillDoc : itemisedBillDoc
      const contentHash = kind === "Final Bill" ? snap.finalBillHash : snap.itemisedBillHash

      const blob = await buildSourceDocumentPdfBlob(c, {
        id: existingDoc?.id || (kind === "Final Bill" ? "final-bill" : "final-itemised-bill"),
        category: "Billing",
        documentType: kind,
        label: kind,
        isMandatory: true,
        isUploaded: true,
        status: "Uploaded",
        version: 0,
        invoiceNo: snap.invoiceNo,
        fileName,
      })

      const updated = E.syncSingleBillingDocument(c.id, {
        kind,
        invoiceNo: snap.invoiceNo,
        contentHash,
        sourceRecordId: snap.sourceRecordId,
        fileName,
      })

      const targetDoc =
        kind === "Final Bill"
          ? updated.documents.find((d) => d.documentType === "Final Bill")
          : updated.documents.find((d) => d.documentType === "Final Itemised Bill")
      if (!targetDoc) {
        throw new Error(`${kind} document slot could not be updated on this claim.`)
      }

      await uploadClaimDocumentFile(updated.id, targetDoc.id, blob, fileName)
      triggerBlobDownload(blob, fileName)

      notify(
        `${kind} (${snap.invoiceNo}) attached and downloaded from Billing. Please preview and verify.`,
        "success",
      )
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : `${kind} is unavailable in Billing for this patient and admission.`,
        "error",
      )
    } finally {
      setBusy(false)
    }
  }

  const onCompileDischargeSummary = async () => {
    setCompilingSummary(true)
    try {
      const hospSrc = await fetchHospAiDischargeSummarySource(c)
      const fileName = `discharge-summary-${c.id}.pdf`
      const blob = await buildSourceDocumentPdfBlob(c, {
        id: dischargeDoc?.id || "discharge-summary",
        category: "Discharge",
        documentType: "Discharge Summary",
        label: "Discharge Summary",
        isMandatory: true,
        isUploaded: true,
        status: "Uploaded",
        version: 0,
        fileName,
      })

      const updated = E.compileAndAttachDischargeSummary(c.id, undefined, {
        contentHash: hospSrc.contentHash,
        sourceRecordId: hospSrc.sourceRecordId,
      })
      const ds = updated.documents.find((d) => classifyDocument(d.documentType).key === "discharge-summary")
      if (!ds) {
        throw new Error("Discharge Summary document slot not found on this claim.")
      }

      await uploadClaimDocumentFile(updated.id, ds.id, blob, ds.fileName || fileName)
      triggerBlobDownload(blob, ds.fileName || fileName)
      notify(
        "Original Discharge Summary attached and downloaded from HospAI Clinical Summaries. Please preview and verify.",
        "success",
      )
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : "Discharge Summary is unavailable in HospAI Clinical Summaries for this patient and encounter.",
        "error",
      )
    } finally {
      setCompilingSummary(false)
    }
  }

  const checklist = [
    {
      label: "Pre-auth approved",
      done: preAuthDone,
      meta: c.preAuth?.approvalCode ? `Auth Code: ${c.preAuth.approvalCode}` : approvedPreAuth > 0 ? inr(approvedPreAuth) : "Pending",
    },
    {
      label: "Treatment completed",
      done: treatmentDone,
      meta: c.treatmentCompletedAt ? fmtDate(c.treatmentCompletedAt) : treatmentDone ? "Completed" : "In Progress",
    },
    {
      label: "Final bill ready",
      done: finalBillDone,
      meta: c.invoiceNo ? `Invoice: ${c.invoiceNo}` : hospitalBill > 0 ? inr(hospitalBill) : "Pending",
    },
    {
      label: "Discharge summary verified",
      done: isDischargeDocVerified,
      meta: isDischargeDocVerified ? "Verified" : "Pending",
    },
    {
      label: "Mandatory documents verified",
      done: docsDone,
      meta: `${verified} of ${mand.length} verified`,
    },
    {
      label: "Insurance clearance",
      done: clearanceDone,
      meta: clearanceDone ? "Clear" : "Pending",
    },
  ]
  const checklistDone = checklist.filter((x) => x.done).length

  // Documents grouped the way the sheet shows them.
  const patientDocs = c.documents.filter((d) => d.category === "Patient" || d.category === "Insurance")
  const hospitalDocs = c.documents.filter((d) => ["Clinical", "Billing", "Discharge", "Pre-Auth"].includes(d.category))

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [uploadingDocId, setUploadingDocId] = useState<string | null>(null)
  const [previewDoc, setPreviewDoc] = useState<typeof c.documents[number] | null>(null)
  const triggerUpload = (docId: string) => { setUploadingDocId(docId); fileInputRef.current?.click() }
  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    const docId = uploadingDocId
    e.target.value = ""
    if (!f || !docId) return
    try {
      E.uploadDocument(c.id, docId, f.name)
      notify(`Uploaded ${f.name}`, "success")
      void uploadClaimDocumentFile(c.id, docId, f).catch((err) => {
        notify(err instanceof Error ? err.message : "Failed to save file on server", "error")
      })
    }
    catch (err) { notify(err instanceof Error ? err.message : "Upload failed", "error") }
  }
  const verifyDoc = (docId: string) => {
    try { E.verifyDocument(c.id, docId, true); notify("Document verified", "success") }
    catch (err) { notify(err instanceof Error ? err.message : "Could not verify", "error") }
  }
  const verifyAllUploaded = () => {
    try { E.verifyAllUploaded(c.id); notify("All uploaded documents verified", "success") }
    catch (err) { notify(err instanceof Error ? err.message : "Could not verify", "error") }
  }
  const downloadDoc = async (d: typeof c.documents[number]) => {
    try {
      const loaded = await fetchClaimDocumentPreview(c, d)
      triggerBlobDownload(loaded.blob, loaded.fileName)
    } catch (err) {
      notify(err instanceof Error ? err.message : "Failed to download document", "error")
    }
  }
  const renderDocCard = (d: typeof c.documents[number]) => {
    const inferredSource =
      d.sourceModule ||
      (classifyDocument(d.documentType).key === "discharge-summary"
        ? "HospAI Clinical Summaries"
        : d.documentType === "Final Bill" || d.documentType === "Final bill" || d.documentType === "Final Itemised Bill"
          ? "Billing"
          : undefined)
    const dot =
      d.status === "Verified"
        ? "bg-emerald-500 border-emerald-500"
        : d.needsReverification
          ? "bg-rose-500 border-rose-500"
          : d.isUploaded
            ? "bg-amber-400 border-amber-400"
            : "border-slate-300"
    const updatedTs = d.verifiedAt || d.generatedAt || d.uploadedAt
    const statusText =
      d.status === "Verified"
        ? `Verified${d.verifiedBy ? ` by ${d.verifiedBy}` : ""}${d.fileName ? ` · ${d.fileName}` : ""}`
        : d.needsReverification
          ? `${d.reverificationReason || "Source changed — re-verification required"}${d.fileName ? ` · ${d.fileName}` : ""}`
          : d.status === "Rejected"
            ? "Rejected — re-upload"
            : d.isUploaded
              ? `Pending verification${d.fileName ? ` · ${d.fileName}` : ""}`
              : "Not uploaded"
    const statusTone =
      d.status === "Verified"
        ? "text-emerald-600"
        : d.needsReverification
          ? "text-rose-600"
          : d.isUploaded
            ? "text-amber-600"
            : "text-slate-400"
    return (
      <div key={d.id} className="p-3.5 rounded-xl border border-slate-200/80 bg-slate-50/50 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${dot}`} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-bold text-slate-800 truncate">{d.documentType}{d.isMandatory && <span className="text-rose-500"> *</span>}</span>
              {inferredSource && (
                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 shrink-0">
                  {inferredSource}
                </span>
              )}
            </div>
            <div className={`text-[11px] truncate ${statusTone}`}>{statusText}</div>
            {updatedTs && (
              <div className="text-[10px] text-slate-400 truncate">
                Updated {fmtDateTime(updatedTs)}
              </div>
            )}
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {d.isUploaded && d.status !== "Verified" && (
            <button type="button" onClick={() => verifyDoc(d.id)} className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer">
              <Check size={13} /> Verify
            </button>
          )}
          {d.isUploaded && (
            <>
              <button type="button" onClick={() => setPreviewDoc(d)} className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-blue-50 border border-blue-200 hover:bg-blue-100 text-blue-700 text-xs font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer">
                <Eye size={13} /> Preview
              </button>
              <button type="button" onClick={() => void downloadDoc(d)} title="Download document" className="inline-flex items-center gap-1 px-2 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer">
                <Download size={13} />
              </button>
            </>
          )}
          <button type="button" onClick={() => triggerUpload(d.id)} className="inline-flex items-center gap-1 px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer">
            <Upload size={13} /> {d.isUploaded ? "Replace" : "Upload"}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[#F8FAFC]">
      {/* ── Top Header & Actions Bar ── */}
      <div className="bg-white border-b border-slate-200/80 px-8 py-4.5 sticky top-0 z-30 shadow-2xs">
        <div className="flex flex-wrap items-center justify-between gap-4 max-w-[1700px] mx-auto">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="w-9 h-9 rounded-xl border border-slate-200 hover:bg-slate-50 flex items-center justify-center text-slate-500 hover:text-slate-800 transition-colors cursor-pointer"
              title="Back to Claims Register"
            >
              <ArrowLeft size={16} />
            </button>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">{c.patientName}</h1>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-100">
                  {c.id}
                </span>
                <StatusPill status={c.status} />
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                {c.policy.insurerName} • Policy: <span className="font-mono text-slate-700 font-medium">{policyNum}</span> • Stage {stage.n}/8: {stage.title}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => printCaseSummary(c)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer"
            >
              <Printer size={14} className="text-slate-500" />
              <span>Print Dossier</span>
            </button>
            <button
              type="button"
              onClick={() => setPatientModalOpen(true)}
              title="View patient profile"
              className="inline-flex items-center gap-1 px-3 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-lg shadow-2xs transition-colors cursor-pointer"
            >
              <MoreHorizontal size={15} className="text-slate-500" />
            </button>
            <button
              type="button"
              onClick={() => setSendOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg shadow-xs transition-colors cursor-pointer"
            >
              <span>Send to Insurer</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>

      <div className="p-8 space-y-6 max-w-[1700px] mx-auto w-full">
        {/* ── Patient Profile Hero Card ── */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-2xs flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="flex items-center gap-4.5">
            <div className="w-14 h-14 rounded-2xl bg-[#D1FAE5] text-emerald-800 font-extrabold text-lg flex items-center justify-center shrink-0 border border-emerald-200">
              {initials}
            </div>
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-xl font-bold text-slate-900 tracking-tight">{c.patientName}</h1>
                <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 border border-blue-200/80 rounded-full px-2.5 py-0.5 text-xs font-semibold">
                  <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                  Claim ready
                </span>
                <button
                  type="button"
                  onClick={() => setPatientModalOpen(true)}
                  className="px-2.5 py-1 text-xs font-bold text-purple-700 bg-purple-50 hover:bg-purple-100 rounded-lg border border-purple-200 transition-colors flex items-center gap-1 cursor-pointer"
                >
                  <span>👤</span> View Full Profile
                </button>
              </div>
              <div className="text-xs text-slate-500 mt-1 font-medium flex flex-wrap items-center gap-2">
                <span className="font-mono text-slate-600">{c.id}</span>
                <span className="text-slate-300">|</span>
                <span>{c.encounterType || "—"} - Admitted: {fmtDate(c.admissionDate)}</span>
                <span className="text-slate-300">|</span>
                <span>{[c.gender, c.age ? `${c.age} yrs` : ""].filter(Boolean).join(", ") || "—"}</span>
              </div>
              <div className="text-xs text-slate-500 mt-0.5 font-medium flex flex-wrap items-center gap-2">
                <span>{c.policy.insurerName} / {c.policy.tpaName || "No TPA"}</span>
                <span className="text-slate-300">|</span>
                <span className="font-mono">Policy: {policyNum}</span>
              </div>
            </div>
          </div>

          {/* 4 Compact Meta Pill Badges on Right */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
            <div className="bg-cyan-50/70 border border-cyan-100 rounded-xl px-3.5 py-2 flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-cyan-100/80 text-cyan-700 flex items-center justify-center shrink-0">
                <User size={13} />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-400">Ward</div>
                <div className="text-xs font-bold text-slate-800">{c.encounterType || "—"}</div>
              </div>
            </div>

            <div className="bg-blue-50/70 border border-blue-100 rounded-xl px-3.5 py-2 flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-blue-100/80 text-blue-700 flex items-center justify-center shrink-0">
                <Calendar size={13} />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-400">Admission</div>
                <div className="text-xs font-bold text-slate-800">{fmtDate(c.admissionDate)}</div>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-2 flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-slate-200/70 text-slate-700 flex items-center justify-center shrink-0">
                <Bed size={13} />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-400">Discharge</div>
                <div className="text-xs font-bold text-slate-800">{c.dischargeDate ? fmtDate(c.dischargeDate) : "Pending"}</div>
              </div>
            </div>

            <div className="bg-blue-50/70 border border-blue-100 rounded-xl px-3.5 py-2 flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-lg bg-blue-100/80 text-blue-700 flex items-center justify-center shrink-0">
                <Shield size={13} />
              </div>
              <div>
                <div className="text-[10px] uppercase font-semibold text-slate-400">Policy No.</div>
                <div className="text-xs font-bold text-slate-800 font-mono truncate max-w-[85px]">{policyNum}</div>
              </div>
            </div>
          </div>
        </div>

        {/* ── 5 Financial KPI Summary Cards ── */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
          {/* Card 1: Hospital Bill */}
          <div className="bg-[#FAF5FF]/70 border border-purple-100/90 rounded-2xl p-4 shadow-2xs flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-100 text-purple-600 flex items-center justify-center shrink-0">
              <User size={18} />
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Hospital Bill</div>
              <div className="text-lg font-extrabold text-slate-900 tracking-tight">{inr(hospitalBill)}</div>
            </div>
          </div>

          {/* Card 2: Pre-auth Approved */}
          <div className="bg-[#ECFDF5]/70 border border-emerald-100/90 rounded-2xl p-4 shadow-2xs flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
              <CheckCircle2 size={18} />
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Pre-auth Approved</div>
              <div className="text-lg font-extrabold text-slate-900 tracking-tight">{preAuthDone ? "Yes" : "Pending"}</div>
              <div className="text-[10px] text-slate-400 font-mono">Approval No: {c.preAuth?.approvalCode || "—"}</div>
            </div>
          </div>

          {/* Card 3: Claim Amount */}
          <div className="bg-[#EFF6FF]/70 border border-blue-100/90 rounded-2xl p-4 shadow-2xs flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center shrink-0">
              <CreditCard size={18} />
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Claim Amount</div>
              <div className="text-lg font-extrabold text-slate-900 tracking-tight">{inr(claimAmount)}</div>
            </div>
          </div>

          {/* Card 4: Non-payable */}
          <div className="bg-[#FFF1F2]/70 border border-rose-100/90 rounded-2xl p-4 shadow-2xs flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
              <Shield size={18} />
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Non-payable</div>
              <div className="text-lg font-extrabold text-slate-900 tracking-tight">{inr(nonPayable)}</div>
            </div>
          </div>

          {/* Card 5: Settled Amount */}
          <div className="bg-[#FFFBEB]/70 border border-amber-100/90 rounded-2xl p-4 shadow-2xs flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
              <Home size={18} />
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Settled Amount</div>
              <div className="text-lg font-extrabold text-slate-900 tracking-tight">{c.settlement?.receivedAmount ? inr(c.settlement.receivedAmount) : "—"}</div>
              <div className="text-[10px] text-slate-400">{c.settlement?.receivedAmount ? "Settled" : "Not yet settled"}</div>
            </div>
          </div>
        </div>

        {/* ── Reimbursement track: patient pays first, then claims ── */}
        {c.claimType === "Reimbursement" && <ReimbursementPanel c={c} notify={notify} />}

        {/* ── Amounts ledger: each figure is kept separate, never blended ── */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 shadow-2xs">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-slate-900">Amounts at a glance</h3>
            <span className="text-[11px] text-slate-400">Requested, authorised, billed, claimed, sanctioned and received are tracked separately</span>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2.5">
            {[
              { k: "Requested (pre-auth)", v: c.preAuth?.requestedAmount, tone: "text-slate-800" },
              { k: "Authorised (pre-auth)", v: c.approvedPreAuthAmount || c.preAuth?.approvedAmount, tone: "text-emerald-700" },
              { k: "Hospital bill", v: c.totalHospitalBill, tone: "text-slate-800" },
              { k: "Claimed from insurer", v: c.finalClaimAmount, tone: "text-blue-700" },
              { k: "Sanctioned by insurer", v: c.settlement?.approvedAmount ?? c.approvedClaimAmount, tone: "text-emerald-700" },
              { k: "Deductions", v: c.settlement?.deductionsAmount, tone: "text-rose-700" },
              { k: "Received from insurer", v: c.settlement?.receivedAmount, tone: "text-emerald-700" },
              { k: "Patient payable", v: c.patientShareAmount, tone: "text-amber-700" },
            ].map((x) => (
              <div key={x.k} className="rounded-xl border border-slate-200/80 bg-slate-50/60 px-3 py-2">
                <div className="text-[10px] uppercase tracking-wide font-semibold text-slate-400">{x.k}</div>
                <div className={`text-sm font-extrabold font-mono ${x.tone}`}>{x.v ? inr(x.v) : "—"}</div>
              </div>
            ))}
          </div>
          {c.settlement && c.settlement.expectedAmount - c.settlement.receivedAmount > 0 && (
            <div className="mt-2.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              Outstanding from insurer: <strong className="font-mono">{inr(c.settlement.expectedAmount - c.settlement.receivedAmount)}</strong>
              {c.settlement.reconciliationStatus ? ` · ${c.settlement.reconciliationStatus}` : ""}
            </div>
          )}
        </div>

        {/* ── Main Layout (Left Stepper + Right Tabs Content) ── */}
        <div className="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-6 items-start">
          {/* ── Left Stepper: Claim Progress ── */}
          <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Claim Progress</h3>
              <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border ${closed ? "bg-slate-100 text-slate-600 border-slate-200" : stopped ? "bg-rose-50 text-rose-700 border-rose-200" : "bg-emerald-50 text-emerald-700 border-emerald-200"}`}>
                {closed ? "Closed" : stopped ? "Stopped" : "In progress"}
              </span>
            </div>

            <ol className="relative pl-1 space-y-5">
              {DESK_STEPS.map((s, i) => {
                const behind = i < stageIdx
                const done = (behind || (s.id === "settlement" && (closed || c.status === "RECONCILED"))) && stepEvidence(c, s.id)
                const isRejectedStep =
                  !done &&
                  ((s.id === "eligibility" && (c.status === "NOT_ELIGIBLE" || c.status === "PREAUTH_REJECTED" || c.eligibility?.status === "Not Eligible")) ||
                    (s.id === "preauth" && c.status === "PREAUTH_REJECTED"))
                const inProcessEligibility =
                  !done &&
                  !isRejectedStep &&
                  s.id === "eligibility" &&
                  ["ELIGIBILITY_PENDING", "PREAUTH_DRAFT", "PREAUTH_SUBMITTED", "PREAUTH_UNDER_REVIEW", "PREAUTH_QUERY"].includes(c.status)
                const missed = behind && !done && !isRejectedStep && !inProcessEligibility // later step reached without this one's work on record
                const current = !done && (i === stageIdx || inProcessEligibility)
                const last = i === DESK_STEPS.length - 1
                return (
                  <li key={s.id} className="relative flex items-start gap-3">
                    {!last && <span className={`absolute left-[11px] top-6 bottom-[-20px] w-0.5 ${done ? "bg-emerald-400" : isRejectedStep ? "bg-rose-300" : missed ? "bg-amber-300" : "bg-slate-200"}`} />}
                    <div className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 z-10 ${done ? "bg-emerald-500 text-white" : isRejectedStep ? "bg-rose-500 text-white" : missed ? "bg-amber-400 text-white" : current ? "bg-blue-600 text-white ring-4 ring-blue-100" : "border border-slate-300 text-slate-400 bg-white"}`}>
                      {done ? <Check size={13} /> : isRejectedStep ? "✕" : missed ? "!" : i + 1}
                    </div>
                    <div>
                      <div className={`text-xs ${isRejectedStep ? "font-bold text-rose-800" : current ? "font-bold text-blue-900" : done ? "font-bold text-slate-900" : missed ? "font-bold text-amber-800" : "font-medium text-slate-500"}`}>{s.title}</div>
                      <div className={`text-[11px] ${isRejectedStep ? "text-rose-600 font-semibold" : current ? "text-blue-600 font-semibold" : missed ? "text-amber-700 font-semibold" : "text-slate-400"}`}>
                        {done ? "Completed" : isRejectedStep ? "Rejected" : inProcessEligibility ? "In process" : missed ? "Not completed" : current ? "In progress" : "Pending"}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ol>
          </div>

          {/* ── Right Content Pane with Tab Bar ── */}
          <div className="space-y-5 min-w-0">
            {/* Tabs Header */}
            <div className="bg-white border border-slate-200/90 rounded-2xl p-1.5 shadow-2xs flex items-center gap-1 overflow-x-auto scrollbar-none">
              {TABS.map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTab(t)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                    tab === t
                      ? "bg-blue-600 text-white shadow-xs"
                      : "text-slate-600 hover:text-slate-900 hover:bg-slate-50"
                  }`}
                >
                  <span>{t}</span>
                  {t === "Emails" && (c.mails?.length ?? 0) > 0 && (
                    <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${tab === t ? "bg-white/20 text-white" : "bg-blue-100 text-blue-700"}`}>
                      {c.mails?.length}
                    </span>
                  )}
                  {t === "Documents" && docsTotal > 0 && (
                    <span className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${tab === t ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>
                      {verifiedCount}/{docsTotal}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* TAB CONTENT */}
            {tab === "Current Step" && (
              <div className="space-y-5">
                {/* ── Active Step Banner ── */}
                <div className="bg-gradient-to-r from-blue-50/90 via-indigo-50/50 to-blue-50/30 border border-blue-100/90 rounded-2xl p-5 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div className={`w-10 h-10 rounded-xl ${closed ? "bg-emerald-600" : "bg-blue-600"} text-white flex items-center justify-center shrink-0 shadow-sm`}>
                      {closed ? <CheckCircle2 size={18} /> : <Send size={18} className="-rotate-12" />}
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">{closed ? "Settlement Completed" : stage.title}</h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {closed
                          ? "Payment has been received, reconciled, and this insurance claim is closed."
                          : stage.meaning}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setTab("Bills & Pharmacy")}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer shrink-0"
                    >
                      <Receipt size={14} className="text-blue-600" />
                      <span>Bills &amp; Pharmacy Ledger</span>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenEmailHub}
                      className="inline-flex items-center gap-2 px-3.5 py-2 bg-white border border-blue-200/80 hover:bg-blue-50/80 text-blue-700 text-xs font-semibold rounded-xl shadow-2xs transition-colors cursor-pointer shrink-0"
                    >
                      <Mail size={14} className="text-blue-600" />
                      <span>Email Hub</span>
                      <ArrowRight size={13} />
                    </button>
                  </div>
                </div>

                {/* ── STAGE SPECIFIC PANEL: TREATMENT / SURGERY ── */}
                {stage.id === "treatment" && (
                  <div className="bg-white border border-orange-200/90 rounded-2xl p-5 shadow-2xs space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-orange-100 pb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-orange-100 text-orange-700 flex items-center justify-center font-bold">
                          <Activity size={18} />
                        </div>
                        <div>
                          <h4 className="text-sm font-bold text-slate-900">
                            Inpatient Treatment, Surgery &amp; Running Ledger
                          </h4>
                          <p className="text-xs text-slate-500">
                            Dr. {c.attendingDoctor || "Treating Physician"} · {c.department || "Inpatient Ward"} · {c.carePathway || "Clinical Care"}
                          </p>
                        </div>
                      </div>

                      <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-orange-50 text-orange-700 border border-orange-200 w-fit">
                        Status: {c.status === "TREATMENT_IN_PROGRESS" ? "In Treatment" : "Pre-Auth Approved"}
                      </span>
                    </div>

                    {/* Running Expenses Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Hospital Charges</span>
                        <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">{inr(ledger.hospitalCharges)}</div>
                        <span className="text-[11px] text-slate-500">{ledger.hospitalItems.length} billing items</span>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Pharmacy Dispensed</span>
                        <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">{inr(ledger.pharmacyCharges)}</div>
                        <span className="text-[11px] text-slate-500">{ledger.pharmacyItems.length} dispensed items</span>
                      </div>
                      <div className="p-3 bg-blue-50/70 rounded-xl border border-blue-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700">Total Running Bill</span>
                        <div className="text-base font-bold text-blue-950 mt-0.5 tabular-nums">{inr(ledger.totalBilledAmount)}</div>
                        <span className="text-[11px] text-blue-600">Insurance + Patient</span>
                      </div>
                      <div className={`p-3 rounded-xl border ${ledger.isOverLimit ? "bg-rose-50/90 border-rose-200" : "bg-emerald-50/70 border-emerald-100"}`}>
                        <span className={`text-[11px] font-bold uppercase tracking-wider ${ledger.isOverLimit ? "text-rose-700" : "text-emerald-700"}`}>
                          {ledger.isOverLimit ? "Over Pre-Auth Limit" : "Remaining Limit"}
                        </span>
                        <div className={`text-base font-bold mt-0.5 tabular-nums ${ledger.isOverLimit ? "text-rose-700" : "text-emerald-900"}`}>
                          {approvedPreAuth > 0 ? (ledger.isOverLimit ? `+${inr(ledger.totalBilledAmount - approvedPreAuth)}` : inr(ledger.remainingLimit)) : "—"}
                        </div>
                        <span className={`text-[11px] ${ledger.isOverLimit ? "text-rose-600 font-semibold" : "text-emerald-600"}`}>
                          Limit: {inr(approvedPreAuth)}
                        </span>
                      </div>
                    </div>

                    {/* Alert if Over Limit */}
                    {ledger.isOverLimit && (
                      <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 text-rose-800">
                          <AlertCircle size={16} className="text-rose-600 shrink-0" />
                          <span>Running expenses exceed the approved limit by <strong>{inr(ledger.totalBilledAmount - approvedPreAuth)}</strong>. Request an enhancement before discharge.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setTab("Bills & Pharmacy")}
                          className="px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-lg shrink-0 cursor-pointer transition-colors shadow-2xs"
                        >
                          Request Enhancement
                        </button>
                      </div>
                    )}

                    {/* Treatment Completion Form */}
                    <div className="p-4 bg-slate-50/80 rounded-xl border border-slate-200/80 space-y-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-800 mb-1">
                          Clinical Progress &amp; Procedure Completion Notes
                        </label>
                        <input
                          type="text"
                          value={treatmentNotes}
                          onChange={(e) => setTreatmentNotes(e.target.value)}
                          placeholder="e.g. Surgical procedure completed without complications. Patient stabilized for discharge."
                          className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-orange-500 bg-white text-slate-900"
                        />
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                        <div className="text-[11.5px] text-slate-500">
                          {ledger.totalBilledAmount > 0
                            ? `✓ ${inr(ledger.totalBilledAmount)} in actual charges recorded. Ready to advance.`
                            : "⚠️ No treatment charges or dispensed medicines on file yet."}
                        </div>

                        <button
                          type="button"
                          onClick={onCompleteTreatment}
                          disabled={completingTreatment || ledger.totalBilledAmount <= 0}
                          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-orange-600 hover:bg-orange-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl transition-all shadow-sm cursor-pointer shrink-0"
                        >
                          <CheckCircle2 size={15} />
                          <span>{completingTreatment ? "Completing..." : "Mark Treatment Completed & Proceed to Discharge"}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* ── STAGE SPECIFIC PANEL: DISCHARGE & FINAL BILL ── */}
                {stage.id === "discharge" && (
                  <div className="bg-white border border-teal-200/90 rounded-2xl p-5 shadow-2xs space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-teal-100 pb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-lg bg-teal-100 text-teal-700 flex items-center justify-center font-bold">
                          <CheckCircle2 size={18} />
                        </div>
                        <div>
                          <h4 className="text-sm font-bold text-slate-900">
                            Discharge &amp; Final Bill Clearance
                          </h4>
                          <p className="text-xs text-slate-500">
                            Consolidate actual hospital and pharmacy expenses, verify discharge summary, and satisfy gates before claim submission.
                          </p>
                        </div>
                      </div>

                      <span className={`text-xs font-semibold px-2.5 py-1 rounded-full border w-fit ${c.status === "FINAL_BILL_READY" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-teal-50 text-teal-700 border-teal-200"}`}>
                        {c.status === "FINAL_BILL_READY" ? "Final Bill Ready" : "Discharge Initiated"}
                      </span>
                    </div>

                    {/* Consolidated Financials Strip */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Total Billed</span>
                        <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">{inr(ledger.totalBilledAmount)}</div>
                        <span className="text-[11px] text-slate-500">Hospital + Pharmacy</span>
                      </div>
                      <div className="p-3 bg-emerald-50/70 rounded-xl border border-emerald-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Insurance Share</span>
                        <div className="text-base font-bold text-emerald-900 mt-0.5 tabular-nums">{inr(ledger.insuranceShare)}</div>
                        <span className="text-[11px] text-emerald-600">Claim Amount</span>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Patient Share</span>
                        <div className="text-base font-bold text-slate-900 mt-0.5 tabular-nums">{inr(ledger.patientShare)}</div>
                        <span className="text-[11px] text-slate-500">Co-Pay / Non-Payable</span>
                      </div>
                      <div className="p-3 bg-teal-50/70 rounded-xl border border-teal-100">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700">Invoice Number</span>
                        <div className="text-base font-bold text-teal-950 mt-0.5 font-mono truncate">{c.invoiceNo || "Not generated"}</div>
                        <span className="text-[11px] text-teal-600">
                          {isFinalBillDocVerified
                            ? "✓ Verified"
                            : isFinalBillReverify
                              ? "Re-verification required"
                              : isFinalBillGenerated
                                ? "Generated — awaiting verification"
                                : "Pending generation"}
                        </span>
                      </div>
                    </div>

                    {/* Admission & Clinical Source Details (from HospAI / Bed / Billing — never inferred) */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-50/90 border border-slate-200/80">
                      <div>
                        <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Consultant</div>
                        {clinicalCtx.consultant ? (
                          <div className="text-xs font-bold text-slate-900 mt-0.5">{clinicalCtx.consultant}</div>
                        ) : (
                          <div className="text-xs font-semibold text-amber-700 mt-0.5">Unavailable (missing in source)</div>
                        )}
                      </div>
                      <div>
                        <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Admission Date</div>
                        {clinicalCtx.admissionDate ? (
                          <div className="text-xs font-bold text-slate-900 mt-0.5">{fmtDate(clinicalCtx.admissionDate)}</div>
                        ) : (
                          <div className="text-xs font-semibold text-amber-700 mt-0.5">Unavailable (missing in source)</div>
                        )}
                      </div>
                      <div>
                        <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-400">Room Category</div>
                        {clinicalCtx.roomCategory ? (
                          <div className="text-xs font-bold text-slate-900 mt-0.5">{clinicalCtx.roomCategory}</div>
                        ) : (
                          <div className="text-xs font-semibold text-amber-700 mt-0.5">Unavailable (missing in source)</div>
                        )}
                      </div>
                    </div>

                    {/* Required Discharge Documents Readiness (Manual Verification Preserved) */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      {dischargeRequiredDocs.map((rd) => (
                        <div key={rd.label} className="p-2.5 rounded-xl border border-slate-200/80 bg-white flex flex-col justify-between gap-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-[11px] font-bold text-slate-800 truncate">{rd.label}</span>
                            <span
                              className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0 ${
                                rd.state === "Verified"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : rd.state === "Attached"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {rd.state}
                            </span>
                          </div>
                          <span className="text-[10.5px] text-slate-500">{rd.detail}</span>
                        </div>
                      ))}
                    </div>

                    {/* Discharge Actions Grid */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5 pt-1">
                      {/* Action 1: Consolidated Final Bill */}
                      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-800">1. Consolidated Final Bill</span>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                              isFinalBillDocVerified
                                ? "bg-emerald-100 text-emerald-800"
                                : isFinalBillReverify
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {isFinalBillDocVerified
                              ? "Verified"
                              : isFinalBillReverify
                                ? "Re-Verify"
                                : isFinalBillGenerated
                                  ? "Generated · Unverified"
                                  : "Pending"}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-slate-500">
                          Fetch, attach, and download the Final Bill or Final Itemised Bill independently from Billing for this patient and admission.
                        </p>
                        <div className="space-y-2">
                          <button
                            type="button"
                            onClick={() => void onSyncAttachDownloadSingleBill("Final Bill")}
                            disabled={generatingBill}
                            className="w-full py-2 px-3 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-2xs"
                          >
                            <Download size={14} />
                            <span>{generatingBill ? "Syncing Final Bill..." : "Sync, Attach & Download Final Bill"}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void onSyncAttachDownloadSingleBill("Final Itemised Bill")}
                            disabled={downloadingItemised}
                            className="w-full py-2 px-3 bg-slate-800 hover:bg-slate-900 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-2xs"
                          >
                            <Download size={14} />
                            <span>{downloadingItemised ? "Syncing Final Itemised Bill..." : "Sync, Attach & Download Final Itemised Bill"}</span>
                          </button>
                        </div>
                      </div>

                      {/* Action 2: Discharge Summary */}
                      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold text-slate-800">2. Discharge Summary</span>
                          <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                              isDischargeDocVerified
                                ? "bg-emerald-100 text-emerald-800"
                                : dischargeDoc?.needsReverification
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {isDischargeDocVerified
                              ? "Verified"
                              : dischargeDoc?.needsReverification
                                ? "Re-Verify"
                                : dischargeDoc?.isUploaded
                                  ? "Generated · Unverified"
                                  : "Pending"}
                          </span>
                        </div>
                        <p className="text-[11.5px] text-slate-500">
                          Retrieves and downloads the complete original clinical summary from HospAI Clinical Summaries for preview and manual verification.
                        </p>
                        <button
                          type="button"
                          onClick={() => void onCompileDischargeSummary()}
                          disabled={compilingSummary}
                          className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5 shadow-2xs"
                        >
                          <Download size={14} />
                          <span>{compilingSummary ? "Syncing & Downloading..." : "Sync & Download Discharge Summary"}</span>
                        </button>
                      </div>
                    </div>

                    {/* Progression Gate to Claim Submission */}
                    <div className="p-4 bg-teal-50/50 rounded-xl border border-teal-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-bold text-slate-800 flex items-center gap-2">
                          <span>Claim Submission Readiness:</span>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${allDischargeGatesPassed ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                            {allDischargeGatesPassed ? "Ready for Submission" : "Gates Incomplete"}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          Requires approved pre-auth, completed treatment, final bill with invoice, verified summary, and all {mand.length} mandatory documents.
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() => setSendOpen(true)}
                        disabled={!allDischargeGatesPassed}
                        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl transition-all shadow-sm cursor-pointer shrink-0"
                      >
                        <Send size={14} />
                        <span>Proceed to Claim Submission</span>
                      </button>
                    </div>
                  </div>
                )}

                {/* ── 2 Summary Boxes (Grid 2 cols) ── */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {/* Box 1: Pre-Submission Checklist */}
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-2xs space-y-4">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <FileCheck size={16} className="text-blue-600" />
                        <h4 className="text-xs font-bold text-slate-900">Pre-Submission Checklist</h4>
                      </div>
                      <span className={`text-[11px] font-bold border px-2 py-0.5 rounded-full ${checklistDone === checklist.length ? "text-emerald-700 bg-emerald-50 border-emerald-200" : "text-amber-700 bg-amber-50 border-amber-200"}`}>
                        {checklistDone}/{checklist.length} Completed
                      </span>
                    </div>

                    <div className="space-y-2.5 text-xs">
                      {checklist.map((item) => (
                        <div key={item.label} className="flex items-center justify-between p-2 rounded-lg bg-slate-50/80">
                          <div className="flex items-center gap-2 font-medium text-slate-800">
                            {item.done
                              ? <CheckCircle2 size={15} className="text-emerald-500" />
                              : <div className="w-3.5 h-3.5 rounded-full border-2 border-slate-300" />}
                            <span>{item.label}</span>
                          </div>
                          <span className={`font-mono text-[11px] ${item.done ? "text-emerald-600 font-semibold" : "text-slate-500"}`}>{item.meta}</span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Box 2: Claim Summary */}
                  <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-2xs space-y-4">
                    <div className="flex items-center gap-2">
                      <DollarSign size={16} className="text-blue-600" />
                      <h4 className="text-xs font-bold text-slate-900">Claim Summary</h4>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-center justify-between py-1 border-b border-slate-100 text-slate-600">
                        <span>Hospital bill</span>
                        <span className="font-bold font-mono text-slate-900">{inr(hospitalBill)}</span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-b border-slate-100 text-slate-600">
                        <span>Non-payable</span>
                        <span className="font-bold font-mono text-slate-900">{inr(nonPayable)}</span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-b border-slate-100 text-slate-600">
                        <span>Patient share</span>
                        <span className="font-bold font-mono text-slate-900">{inr(patientShare)}</span>
                      </div>
                      <div className="flex items-center justify-between p-2.5 rounded-xl bg-blue-50/80 text-blue-900 font-bold mt-2">
                        <span className="font-semibold">Claim amount</span>
                        <span className="font-extrabold font-mono text-sm">{inr(claimAmount)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* ── Check the claim documents Section ── */}
                <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-2xs space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
                    <div className="flex items-start gap-3">
                      <div className="w-6 h-6 rounded-full bg-blue-600 text-white font-bold text-xs flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </div>
                      <div>
                        <h4 className="text-sm font-bold text-slate-900">Check the claim documents</h4>
                        <p className="text-xs text-slate-500 mt-0.5">Upload anything missing and verify each document against the original.</p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs text-slate-400 font-medium">{uploadedCount}/{docsTotal} uploaded • {verifiedCount}/{docsTotal} verified • {toUploadCount} to upload</span>
                      <button
                        type="button"
                        onClick={() => void syncSourceDocuments(false)}
                        disabled={syncingSources}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-white hover:bg-slate-50 disabled:opacity-40 text-slate-700 text-xs font-semibold rounded-lg border border-slate-200 transition-colors cursor-pointer"
                      >
                        <RefreshCw size={13} className={syncingSources ? "animate-spin" : ""} />
                        <span>{syncingSources ? "Syncing..." : "Refresh Sources"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => verifyAllUploaded()}
                        disabled={uploadedCount === verifiedCount}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-50 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 text-xs font-semibold rounded-lg border border-slate-200 transition-colors cursor-pointer"
                      >
                        <Check size={13} />
                        <span>Verify all uploaded</span>
                      </button>
                    </div>
                  </div>

                  <input ref={fileInputRef} type="file" className="hidden" onChange={onFileChosen} />

                  {docsTotal === 0 ? (
                    <div className="text-xs text-slate-500 py-6 text-center">No document requirements on this case yet.</div>
                  ) : (
                    <>
                      {/* Patient Documents */}
                      {patientDocs.length > 0 && (
                        <div className="space-y-3">
                          <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                            <FileText size={15} className="text-blue-600" />
                            <span>Patient documents</span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {patientDocs.map(renderDocCard)}
                          </div>
                        </div>
                      )}

                      {/* Hospital Documents */}
                      {hospitalDocs.length > 0 && (
                        <div className="space-y-3 pt-2">
                          <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                            <Building size={15} className="text-emerald-600" />
                            <span>Hospital documents</span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            {hospitalDocs.map(renderDocCard)}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {tab === "Bills & Pharmacy" && (
              <ClaimPharmacyBillsView c={c} notify={notify} />
            )}

            {tab === "Fixed Package Bill" && (
              <FixedPackageBillSection c={c} notify={notify} />
            )}

            {tab === "Patient Journey" && (
              <ClaimPatientJourneyView c={c} />
            )}

            {tab === "Emails" && (
              <ClaimEmailTrackerView c={c} notify={notify} />
            )}

            {tab === "Documents" && (
              <DocumentChecklist c={c} notify={notify} />
            )}

            {tab === "Details" && (
              <div className="space-y-6">
                <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-2xs space-y-4">
                  <h4 className="text-sm font-bold text-slate-900">Comprehensive Policy &amp; Clinical Details</h4>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">Primary Insurer</div>
                      <div className="font-bold text-slate-800 mt-0.5">{c.policy.insurerName}</div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">TPA Network</div>
                      <div className="font-bold text-slate-800 mt-0.5">{c.policy.tpaName || "Direct"}</div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">Member ID</div>
                      <div className="font-bold text-slate-800 mt-0.5 font-mono">{c.policy.memberId || "MEM-99210"}</div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">Policy Sum Insured</div>
                      <div className="font-bold text-slate-800 mt-0.5 font-mono">{c.policy.sumInsured ? inr(c.policy.sumInsured) : "Not recorded"}</div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">Co-Pay Clause</div>
                      <div className="font-bold text-slate-800 mt-0.5">{c.policy.copayPercentage || 0}%</div>
                    </div>
                    <div className="p-3 bg-slate-50 rounded-xl">
                      <div className="text-slate-400 text-[11px]">Pre-Auth Limit</div>
                      <div className="font-bold text-slate-800 mt-0.5 font-mono">{c.approvedPreAuthAmount ? inr(c.approvedPreAuthAmount) : "Not approved yet"}</div>
                    </div>
                  </div>
                </div>

                {/* ── Direct Adjudication Action Panel ── */}
                <div className="bg-gradient-to-br from-indigo-50 via-white to-blue-50 border border-indigo-200/80 rounded-2xl p-6 shadow-sm space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-indigo-900 font-extrabold text-sm mb-1">
                        <CheckCircle2 size={18} className="text-indigo-600" /> Manual Pre-Auth Adjudication
                      </div>
                      <p className="text-xs text-slate-600 font-medium leading-relaxed max-w-lg">
                        Directly record an approval or rejection for <span className="font-bold text-slate-900">{c.patientName}</span>. This will immediately update the patient's status across Reception, Pharmacy, and the overall dashboard.
                      </p>
                    </div>

                    {c.approvedPreAuthAmount === 0 && adjMode === "idle" && (
                      <button
                        type="button"
                        onClick={() => {
                          setAdjMode("review")
                          setAdjAmount((c.preAuth?.requestedAmount || 0).toString())
                          setAdjCode(`AUTH-${(c.policy.tpaName || "TPA").slice(0, 3).toUpperCase()}-${Math.floor(100000 + Math.random() * 900000)}`)
                          setAdjOutcome("Approved")
                          setAdjNote("Sanction verified manually.")
                        }}
                        className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition-all flex items-center gap-2 cursor-pointer shadow-md shrink-0 active:scale-95"
                      >
                        <Sparkles size={14} /> Update Decision
                      </button>
                    )}
                  </div>

                  {adjMode === "review" && c.approvedPreAuthAmount === 0 && (
                    <div className="mt-4 p-4 bg-white border border-indigo-100 rounded-xl shadow-inner space-y-4">
                      <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-2">Record Official Decision</div>
                      
                      <div className="flex gap-2">
                        {(["Approved", "Rejected", "Query"] as const).map((out) => (
                          <button
                            key={out}
                            type="button"
                            onClick={() => setAdjOutcome(out)}
                            className={`flex-1 py-2 rounded-lg text-xs font-bold transition-colors border ${
                              adjOutcome === out
                                ? out === "Approved"
                                  ? "bg-emerald-50 border-emerald-600 text-emerald-700 shadow-xs"
                                  : out === "Rejected"
                                  ? "bg-rose-50 border-rose-600 text-rose-700 shadow-xs"
                                  : "bg-amber-50 border-amber-600 text-amber-700 shadow-xs"
                                : "bg-white border-slate-200 text-slate-500 hover:bg-slate-50"
                            }`}
                          >
                            {out}
                          </button>
                        ))}
                      </div>

                      {adjOutcome === "Approved" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                          <div>
                            <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Approved Amount (₹)</label>
                            <input
                              type="number"
                              value={adjAmount}
                              onChange={(e) => setAdjAmount(e.target.value)}
                              className="w-full px-3 py-2 text-sm font-bold text-emerald-700 bg-emerald-50/30 border border-emerald-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                              placeholder="e.g. 50000"
                            />
                          </div>
                          <div>
                            <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Authorization Code</label>
                            <input
                              type="text"
                              value={adjCode}
                              onChange={(e) => setAdjCode(e.target.value)}
                              className="w-full px-3 py-2 text-sm font-mono font-bold text-slate-900 bg-slate-50/50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                              placeholder="e.g. AUTH-12345"
                            />
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block text-[10.5px] font-bold text-slate-500 uppercase tracking-wider mb-1.5">Internal Note / Remarks</label>
                        <textarea
                          value={adjNote}
                          onChange={(e) => setAdjNote(e.target.value)}
                          rows={2}
                          className="w-full px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                          placeholder="Add any remarks for the record..."
                        />
                      </div>

                      <div className="flex items-center justify-end gap-3 pt-2">
                        <button
                          type="button"
                          onClick={() => setAdjMode("idle")}
                          className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            try {
                              const amt = parseInt(adjAmount, 10) || 0
                              if (adjOutcome === "Approved" && !amt) throw new Error("Please enter a valid approved amount.")
                              if (adjOutcome === "Approved" && !adjCode.trim()) throw new Error("Authorization code is required.")
                              
                              E.recordPreAuthResponse(c.id, {
                                outcome: adjOutcome,
                                amount: amt,
                                approvalCode: adjCode,
                                note: adjNote,
                              })
                              setAdjMode("idle")
                              notify(
                                adjOutcome === "Approved" 
                                  ? `Approved for ₹${amt.toLocaleString("en-IN")} and synced!` 
                                  : `Decision recorded as ${adjOutcome}.`,
                                "success"
                              )
                            } catch (err: any) {
                              notify(err.message, "error")
                            }
                          }}
                          className={`px-5 py-2 text-xs font-bold text-white rounded-lg transition-all shadow-sm active:scale-95 flex items-center gap-1.5 ${
                            adjOutcome === "Approved" ? "bg-emerald-600 hover:bg-emerald-700" :
                            adjOutcome === "Rejected" ? "bg-rose-600 hover:bg-rose-700" :
                            "bg-amber-600 hover:bg-amber-700"
                          }`}
                        >
                          <CheckCircle2 size={14} /> Confirm &amp; Save
                        </button>
                      </div>
                    </div>
                  )}

                  {c.approvedPreAuthAmount > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-white/80 border border-indigo-100 rounded-lg p-3">
                      <div>
                        <div className="text-[10.5px] font-bold text-slate-400 uppercase tracking-wider">Authorization Code</div>
                        <div className="text-xs font-mono font-bold text-slate-900 mt-0.5">
                          {c.preAuth?.approvalCode || `AUTH-${(c.policy.tpaName || "TPA").slice(0, 3).toUpperCase()}-9921`}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] font-bold text-slate-400 uppercase tracking-wider">Sanctioned Amount</div>
                        <div className="text-sm font-bold text-emerald-700 mt-0.5">
                          {inr(c.approvedPreAuthAmount)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] font-bold text-slate-400 uppercase tracking-wider">Co-Pay Clause</div>
                        <div className="text-xs font-bold text-slate-800 mt-0.5">{c.policy.copayPercentage || 0}%</div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {tab === "History" && (
              <AuditTable c={c} notify={notify} />
            )}
          </div>
        </div>
      </div>

      <PatientProfileModal
        isOpen={patientModalOpen}
        onClose={() => setPatientModalOpen(false)}
        patient={{
          patientName: c.patientName,
          uhid: (c as any).uhid || c.patientId || "—",
          ipNo: (c as any).ipNo || c.encounterId || "—",
          gender: (c as any).gender || "—",
          age: (c as any).age ? String((c as any).age) : "—",
          contact: (c as any).mobile || c.phone || "",
          email: (c as any).email || "",
          address: (c as any).address || "",
          admissionType: c.encounterType || "",
          department: (c as any).department || c.department || "",
          admittedOn: fmtDate(c.admissionDate),
          insurerName: c.policy.insurerName,
          tpaName: c.policy.tpaName,
          policyNo: c.policy.policyNumber,
          memberId: c.policy.memberId,
          sumInsured: c.policy.sumInsured ? String(c.policy.sumInsured) : "",
          estimateAmount: ((c as any).totalEstimatedAmount || (c as any).estimatedBill || c.preAuth?.estimatedTotalCost) ? String((c as any).totalEstimatedAmount || (c as any).estimatedBill || c.preAuth?.estimatedTotalCost) : "",
          preAuthApproved: c.approvedPreAuthAmount ? String(c.approvedPreAuthAmount) : "",
          corporateName: (c.policy as any).corporateName || "TECHCORP SOLUTIONS PVT LTD",
        }}
      />

      <ClaimDocumentPreviewModal
        isOpen={!!previewDoc}
        claim={c}
        document={previewDoc}
        onClose={() => setPreviewDoc(null)}
      />

      {sendOpen && (
        <SendToInsurerFlow c={c} notify={notify} onClose={() => setSendOpen(false)} onSent={onOpenEmailHub} />
      )}
    </div>
  )
}

function ReimbursementPanel({ c, notify }: { c: ComprehensiveClaimRecord; notify: Notify }) {
  const [amount, setAmount] = useState("")
  const [receipt, setReceipt] = useState("")
  const r = c.reimbursement
  const paid = r?.patientPaidAmount ?? 0
  const steps = [
    { label: "Patient pays the hospital", done: paid > 0, meta: paid > 0 ? `${inr(paid)} paid` : "Record the receipts below" },
    { label: "Claim pack prepared", done: !!r?.packGeneratedAt, meta: r?.packGeneratedAt ? fmtDate(r.packGeneratedAt) : "Generate and hand to the patient" },
    { label: "Patient submits to insurer", done: !!r?.patientSubmittedOn, meta: r?.patientSubmittedOn ? `${fmtDate(r.patientSubmittedOn)}${r.insurerClaimRef ? ` · ref ${r.insurerClaimRef}` : ""}` : "Record the insurer's claim reference" },
    { label: "Insurer decides", done: ["APPROVED", "PARTIALLY_APPROVED", "SETTLEMENT_PENDING", "PAYMENT_RECEIVED", "RECONCILED", "CLOSED"].includes(c.status), meta: "Record the decision" },
    { label: "Reimbursed to patient", done: ["PAYMENT_RECEIVED", "RECONCILED", "CLOSED"].includes(c.status), meta: c.settlement?.receivedAmount ? `${inr(c.settlement.receivedAmount)} received` : "Pending" },
  ]
  const run = (fn: () => void, ok: string) => {
    try {
      fn()
      notify(ok, "success")
    } catch (e) {
      notify(e instanceof Error ? e.message : "Something went wrong", "error")
    }
  }
  const openPack = () =>
    run(() => {
      const html = E.buildReimbursementPack(c.id)
      const w = window.open("", "_blank")
      if (!w) throw new Error("Allow pop-ups to open the claim pack.")
      w.document.write(html)
      w.document.close()
      setTimeout(() => w.print(), 300)
    }, "Claim pack generated.")
  return (
    <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-amber-900">Reimbursement claim</h3>
          <p className="text-xs text-amber-800/80">The patient pays the hospital first, then claims from the insurer. The hospital prepares the documents; it does not file the claim.</p>
        </div>
        <button type="button" onClick={openPack} className="px-3 py-1.5 bg-white border border-amber-300 text-amber-900 text-xs font-semibold rounded-lg hover:bg-amber-100 cursor-pointer">
          Generate / print claim pack
        </button>
      </div>
      <ol className="grid grid-cols-1 md:grid-cols-5 gap-2">
        {steps.map((st, i) => (
          <li key={st.label} className={`rounded-xl border px-3 py-2 ${st.done ? "bg-emerald-50 border-emerald-200" : "bg-white border-slate-200"}`}>
            <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Step {i + 1}</div>
            <div className="text-xs font-bold text-slate-800">{st.label}</div>
            <div className={`text-[11px] ${st.done ? "text-emerald-700" : "text-slate-500"}`}>{st.meta}</div>
          </li>
        ))}
      </ol>
      {!r?.patientSubmittedOn && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] font-semibold text-slate-600">
            Receipt no.
            <input value={receipt} onChange={(e) => setReceipt(e.target.value)} className="block mt-0.5 px-2 py-1.5 border border-slate-300 rounded-lg text-xs w-40 bg-white" />
          </label>
          <label className="text-[11px] font-semibold text-slate-600">
            Amount paid (₹)
            <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="numeric" className="block mt-0.5 px-2 py-1.5 border border-slate-300 rounded-lg text-xs w-32 bg-white" />
          </label>
          <button
            type="button"
            onClick={() =>
              run(() => {
                E.recordPatientPayment(c.id, { amount: Number(amount), receiptNo: receipt })
                setAmount("")
                setReceipt("")
              }, "Patient payment recorded.")
            }
            className="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
          >
            Record patient payment
          </button>
          {c.status === "FINAL_BILL_READY" && !!r?.packGeneratedAt && (
            <button
              type="button"
              onClick={() => {
                const ref = window.prompt("Insurer claim reference given to the patient (optional):") ?? ""
                run(() => E.submitClaim(c.id, "Patient", ref), "Marked as submitted by the patient.")
              }}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg cursor-pointer"
            >
              Patient has submitted to insurer
            </button>
          )}
        </div>
      )}
    </div>
  )
}
