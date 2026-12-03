import React, { useState, useEffect } from "react"
import type { ComprehensiveClaimRecord } from "../../types/insurance"
import {
  InsuranceEngineService as E,
  type InpatientExpenseLedger,
} from "../../services/insuranceDb"
import { inr, fmtDateTime, type Notify } from "./ui"
import {
  Pill,
  Receipt,
  AlertCircle,
  PlusCircle,
  CheckCircle2,
  Package,
  Building,
  UserCheck,
  Stethoscope,
  X,
  ShieldAlert,
} from "lucide-react"

export default function ClaimPharmacyBillsView({
  c,
  notify,
  onOpenEnhancement,
}: {
  c: ComprehensiveClaimRecord
  notify: Notify
  onOpenEnhancement?: () => void
}) {
  const [ledger, setLedger] = useState<InpatientExpenseLedger>(() =>
    E.getPatientTreatmentExpenses(c),
  )
  const [showEnhancementModal, setShowEnhancementModal] = useState(false)
  const [enhanceAmount, setEnhanceAmount] = useState<number>(0)
  const [enhanceReason, setEnhanceReason] = useState("")
  const [submittingEnhance, setSubmittingEnhance] = useState(false)

  const reloadLedger = () => {
    try {
      const updatedCase = E.getClaimById(c.id) || c
      const freshLedger = E.getPatientTreatmentExpenses(updatedCase)
      setLedger(freshLedger)
    } catch {
      // fallback
    }
  }

  useEffect(() => {
    reloadLedger()
    const handleStorage = () => reloadLedger()
    window.addEventListener("storage", handleStorage)
    window.addEventListener("hospai_pharmacy_updated", handleStorage)
    window.addEventListener("hospai_billing_updated", handleStorage)
    const unsub = E.subscribe(() => reloadLedger())

    return () => {
      window.removeEventListener("storage", handleStorage)
      window.removeEventListener("hospai_pharmacy_updated", handleStorage)
      window.removeEventListener("hospai_billing_updated", handleStorage)
      unsub()
    }
  }, [c])

  const approvedLimit = ledger.approvedPreAuthAmount || 0
  const combinedTotal = ledger.totalBilledAmount
  const isOverLimit = ledger.isOverLimit
  const percentUsed =
    approvedLimit > 0
      ? Math.min(100, Math.round((combinedTotal / approvedLimit) * 100))
      : 0

  const handleOpenEnhancement = () => {
    if (onOpenEnhancement) {
      onOpenEnhancement()
      return
    }
    const rec = Math.max(
      approvedLimit + 10000,
      Math.ceil((combinedTotal * 1.2) / 5000) * 5000,
    )
    setEnhanceAmount(rec)
    setEnhanceReason(
      `Running inpatient charges (₹${combinedTotal.toLocaleString("en-IN")}) exceeded the approved pre-auth limit of ₹${approvedLimit.toLocaleString("en-IN")}.`,
    )
    setShowEnhancementModal(true)
  }

  const handleEnhancementSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!(enhanceAmount > approvedLimit)) {
      notify("Enhanced amount must exceed current approved limit", "error")
      return
    }
    if (!enhanceReason.trim()) {
      notify("Please provide a clinical or billing reason for enhancement", "error")
      return
    }
    setSubmittingEnhance(true)
    try {
      E.requestEnhancement(c.id, enhanceAmount, enhanceReason.trim())
      notify(
        `Pre-auth enhancement requested for ₹${enhanceAmount.toLocaleString("en-IN")}`,
        "success",
      )
      setShowEnhancementModal(false)
      reloadLedger()
    } catch (err) {
      notify(err instanceof Error ? err.message : "Enhancement request failed", "error")
    } finally {
      setSubmittingEnhance(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* ── TOP METRIC: RUNNING TOTAL VS PRE-AUTH LIMIT GAUGE ── */}
      <div className="bg-white border border-slate-200 rounded-[12px] p-5 shadow-xs space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <Receipt className="text-blue-600" size={20} />
              <h3 className="text-[16px] font-bold text-slate-900">
                Insurance Bill &amp; Pharmacy Ledger
              </h3>
            </div>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Live consolidated hospital services, surgeon/OT charges, bed accommodation, and dispensed pharmacy medicines for{" "}
              <span className="font-semibold text-slate-700">{c.patientName}</span>.
            </p>
          </div>

          <div className="flex items-center gap-2">
            {isOverLimit && (
              <button
                type="button"
                onClick={handleOpenEnhancement}
                className="px-3.5 py-2 bg-rose-600 hover:bg-rose-700 text-white text-[12.5px] font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer shadow-xs active:scale-95"
              >
                <PlusCircle size={14} /> Request Pre-Auth Enhancement (+₹{(combinedTotal - approvedLimit).toLocaleString("en-IN")})
              </button>
            )}
            {!isOverLimit && approvedLimit > 0 && (
              <button
                type="button"
                onClick={handleOpenEnhancement}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-[12px] font-medium rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
              >
                <PlusCircle size={13} /> Request Enhancement
              </button>
            )}
          </div>
        </div>

        {/* 5 Key Metric Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
          {/* 1. Pre-Auth Approved */}
          <div className="bg-slate-50 border border-slate-200/80 p-3.5 rounded-xl">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
              <ShieldAlert size={12} className="text-slate-400" /> Pre-Auth Approved
            </span>
            <div className="text-[18px] font-bold text-slate-900 mt-1 tabular-nums">
              {approvedLimit > 0 ? inr(approvedLimit) : "—"}
            </div>
            <span className="text-[11px] text-slate-400 mt-0.5 block truncate">
              {c.preAuth?.approvalCode ? `Code: ${c.preAuth.approvalCode}` : "Sanctioned Limit"}
            </span>
          </div>

          {/* 2. Hospital Charges */}
          <div className="bg-blue-50/60 border border-blue-200/70 p-3.5 rounded-xl">
            <span className="text-[11px] font-bold uppercase tracking-wider text-blue-700 flex items-center gap-1">
              <Building size={12} className="text-blue-500" /> Hospital Charges
            </span>
            <div className="text-[18px] font-bold text-blue-900 mt-1 tabular-nums">
              {inr(ledger.hospitalCharges)}
            </div>
            <span className="text-[11px] text-blue-600 mt-0.5 block">
              {ledger.hospitalItems.length} billing items
            </span>
          </div>

          {/* 3. Pharmacy Dispensed */}
          <div className="bg-emerald-50/60 border border-emerald-200/70 p-3.5 rounded-xl">
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 flex items-center gap-1">
              <Pill size={12} className="text-emerald-500" /> Pharmacy Dispensed
            </span>
            <div className="text-[18px] font-bold text-emerald-900 mt-1 tabular-nums">
              {inr(ledger.pharmacyCharges)}
            </div>
            <span className="text-[11px] text-emerald-600 mt-0.5 block">
              {ledger.pharmacyItems.length} dispensed medicines
            </span>
          </div>

          {/* 4. Total Billed Amount */}
          <div className="bg-indigo-50/60 border border-indigo-200/70 p-3.5 rounded-xl">
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-700">
              Total Billed Amount
            </span>
            <div className="text-[18px] font-bold text-indigo-950 mt-1 tabular-nums">
              {inr(combinedTotal)}
            </div>
            <span className="text-[11px] text-indigo-600 mt-0.5 block">
              Hospital + Pharmacy
            </span>
          </div>

          {/* 5. Remaining Limit / Over Limit */}
          <div
            className={`p-3.5 rounded-xl border col-span-2 sm:col-span-1 ${
              isOverLimit
                ? "bg-rose-50/90 border-rose-300 text-rose-900"
                : "bg-slate-50 border-slate-200/80 text-slate-800"
            }`}
          >
            <span
              className={`text-[11px] font-bold uppercase tracking-wider flex items-center gap-1 ${
                isOverLimit ? "text-rose-700" : "text-slate-500"
              }`}
            >
              {isOverLimit && <AlertCircle size={12} className="text-rose-600" />}
              {isOverLimit ? "Over Pre-Auth Limit" : "Remaining Limit"}
            </span>
            <div
              className={`text-[18px] font-bold mt-1 tabular-nums ${
                isOverLimit ? "text-rose-700 font-extrabold" : "text-slate-900"
              }`}
            >
              {approvedLimit > 0
                ? isOverLimit
                  ? `+${inr(combinedTotal - approvedLimit)}`
                  : inr(ledger.remainingLimit)
                : "—"}
            </div>
            <span
              className={`text-[11px] mt-0.5 block ${
                isOverLimit ? "text-rose-600 font-semibold" : "text-slate-400"
              }`}
            >
              {isOverLimit ? "Enhancement Needed" : "Available Headroom"}
            </span>
          </div>
        </div>

        {/* Financial Shares & Responsibility Breakdown */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          {/* Progress / Utilization bar */}
          <div className="p-4 bg-slate-50/80 rounded-xl border border-slate-200/70 space-y-2.5">
            <div className="flex justify-between text-[12px] font-semibold text-slate-700">
              <span>Pre-Auth Limit Utilization</span>
              <span className="tabular-nums">
                {percentUsed}% ({inr(combinedTotal)} of {inr(approvedLimit)})
              </span>
            </div>
            <div className="h-2.5 w-full bg-slate-200/80 rounded-full overflow-hidden flex">
              <div
                style={{
                  width: `${approvedLimit > 0 ? Math.min(100, (ledger.hospitalCharges / approvedLimit) * 100) : 0}%`,
                }}
                className="bg-blue-600 h-full"
                title={`Hospital Services: ${inr(ledger.hospitalCharges)}`}
              />
              <div
                style={{
                  width: `${
                    approvedLimit > 0
                      ? Math.min(
                          100 - (ledger.hospitalCharges / approvedLimit) * 100,
                          (ledger.pharmacyCharges / approvedLimit) * 100,
                        )
                      : 0
                  }%`,
                }}
                className="bg-emerald-500 h-full"
                title={`Dispensed Pharmacy: ${inr(ledger.pharmacyCharges)}`}
              />
            </div>
            <div className="flex items-center justify-between text-[11px] text-slate-500 pt-1">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-blue-600 inline-block" /> Hospital: {inr(ledger.hospitalCharges)}
                </span>
                <span className="flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" /> Pharmacy: {inr(ledger.pharmacyCharges)}
                </span>
              </div>
              {isOverLimit && (
                <span className="text-rose-600 font-bold flex items-center gap-1">
                  <AlertCircle size={12} /> Limit exceeded
                </span>
              )}
            </div>
          </div>

          {/* Insurance vs Patient Share Split */}
          <div className="p-4 bg-slate-50/80 rounded-xl border border-slate-200/70 space-y-2 text-xs">
            <div className="flex justify-between items-center text-slate-500 font-medium">
              <span>Requested Pre-Auth Amount</span>
              <span className="font-mono text-slate-700">{inr(ledger.requestedPreAuthAmount)}</span>
            </div>
            <div className="flex justify-between items-center text-slate-500 font-medium">
              <span>Co-Pay Percentage</span>
              <span className="font-mono text-slate-700">{ledger.coPayPercentage}%</span>
            </div>
            <div className="flex justify-between items-center text-slate-500 font-medium">
              <span>Non-Payable / Deductions</span>
              <span className="font-mono text-slate-700">{inr(ledger.nonPayableAmount)}</span>
            </div>
            <div className="border-t border-slate-200/80 pt-2 flex justify-between items-center">
              <span className="font-bold text-emerald-800">Insurance Share (Cashless Coverage)</span>
              <span className="font-bold font-mono text-emerald-700 text-sm">{inr(ledger.insuranceShare)}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="font-bold text-slate-800">Patient Share (Out of Pocket)</span>
              <span className="font-bold font-mono text-slate-900 text-sm">{inr(ledger.patientShare)}</span>
            </div>
            {ledger.pharmacyPaidAmount > 0 && (
              <>
                <div className="flex justify-between items-center text-emerald-700 font-medium">
                  <span>Already Paid at Pharmacy Counter</span>
                  <span className="font-mono">−{inr(ledger.pharmacyPaidAmount)}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="font-bold text-slate-800">Remaining Patient Due</span>
                  <span className="font-bold font-mono text-slate-900 text-sm">
                    {inr(Math.max(0, ledger.patientShare - ledger.pharmacyPaidAmount))}
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ── PHARMACY DISPENSED MEDICINES TABLE ── */}
      <div className="bg-white border border-slate-200 rounded-[12px] p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Pill className="text-emerald-600" size={18} />
            <div>
              <h4 className="text-[14.5px] font-bold text-slate-900">
                Pharmacy Dispensed Medicines
              </h4>
              <p className="text-[11.5px] text-slate-500">
                Only medicines actually dispensed to the patient by the pharmacy desk are included.
              </p>
            </div>
          </div>
          <span className="text-[12px] font-semibold text-emerald-800 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-200">
            {ledger.pharmacyItems.length} Medicines · Total: {inr(ledger.pharmacyCharges)}
          </span>
        </div>

        {ledger.pharmacyItems.length === 0 ? (
          <div className="py-8 text-center bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
            <Package size={28} className="mx-auto text-slate-300 mb-2" />
            <p className="text-[13px] font-semibold text-slate-700">No Pharmacy Dispenses Yet</p>
            <p className="text-[11.5px] text-slate-400 mt-0.5 max-w-md mx-auto">
              Prescriptions that have not been dispensed are excluded. When medicines are dispensed to this inpatient, they will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/75 text-slate-600 font-semibold text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-3">Medicine Name</th>
                  <th className="py-2.5 px-3">Bill / Dispense Ref</th>
                  <th className="py-2.5 px-3">Doctor / Prescriber</th>
                  <th className="py-2.5 px-3">Batch</th>
                  <th className="py-2.5 px-3 text-center">Qty</th>
                  <th className="py-2.5 px-3 text-right">Unit Price</th>
                  <th className="py-2.5 px-3 text-right">Total Amount</th>
                  <th className="py-2.5 px-3 text-center">Payment</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ledger.pharmacyItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-semibold text-slate-900">
                      <div className="flex items-center gap-1.5">
                        <Pill size={13} className="text-emerald-500 shrink-0" />
                        <span>{item.medicineName}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <div className="font-mono text-[11.5px] font-medium text-slate-800">{item.billNumber}</div>
                      <div className="text-[10.5px] text-slate-400">{fmtDateTime(item.dispensedAt)}</div>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700">
                      {item.doctorName || "Treating Physician"}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500">
                      {item.batchNumber || "—"}
                    </td>
                    <td className="py-2.5 px-3 text-center tabular-nums font-semibold text-slate-800">
                      {item.quantity}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                      {inr(item.unitPrice)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-slate-900 tabular-nums">
                      {inr(item.totalAmount)}
                    </td>
                    <td className="py-2.5 px-3 text-center">
                      {item.paymentStatus === "Paid" ? (
                        <span className="inline-flex items-center px-2 py-0.5 text-[10.5px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-full">
                          Paid{item.paymentMode ? ` · ${item.paymentMode}` : ""}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 text-[10.5px] font-semibold bg-amber-50 text-amber-700 border border-amber-200 rounded-full">
                          {item.paymentStatus || "Pending"}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── HOSPITAL CHARGES BREAKDOWN TABLE ── */}
      <div className="bg-white border border-slate-200 rounded-[12px] p-5 shadow-xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building className="text-blue-600" size={18} />
            <div>
              <h4 className="text-[14.5px] font-bold text-slate-900">
                Hospital Treatment &amp; Clinical Services
              </h4>
              <p className="text-[11.5px] text-slate-500">
                Consultation, surgeon fees, operation theatre, room/ICU accommodation, nursing, investigations and procedures.
              </p>
            </div>
          </div>
          <span className="text-[12px] font-semibold text-blue-800 bg-blue-50 px-3 py-1 rounded-full border border-blue-200">
            {ledger.hospitalItems.length} Services · Total: {inr(ledger.hospitalCharges)}
          </span>
        </div>

        {ledger.hospitalItems.length === 0 ? (
          <div className="py-8 text-center bg-slate-50/60 rounded-xl border border-dashed border-slate-200">
            <Stethoscope size={28} className="mx-auto text-slate-300 mb-2" />
            <p className="text-[13px] font-semibold text-slate-700">No Hospital Charges Recorded Yet</p>
            <p className="text-[11.5px] text-slate-400 mt-0.5 max-w-md mx-auto">
              Charges from Hospital Billing, OT, Wards, ICU, Lab and Radiology will automatically appear here without duplicate entries.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/75 text-slate-600 font-semibold text-[11px] uppercase tracking-wider">
                  <th className="py-2.5 px-3">Service / Procedure</th>
                  <th className="py-2.5 px-3">Category</th>
                  <th className="py-2.5 px-3">Source / Doctor</th>
                  <th className="py-2.5 px-3 text-center">Qty</th>
                  <th className="py-2.5 px-3 text-right">Unit Price</th>
                  <th className="py-2.5 px-3 text-right">Insurance Covered</th>
                  <th className="py-2.5 px-3 text-right">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ledger.hospitalItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-2.5 px-3 font-semibold text-slate-800">
                      <div>{item.description}</div>
                      {item.cptCode && (
                        <span className="font-mono text-[10.5px] text-slate-400">
                          CPT: {item.cptCode}
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      <span className="inline-block px-2 py-0.5 bg-slate-100 text-slate-700 rounded text-[11px] font-medium">
                        {item.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600 text-[11.5px]">
                      <div>{item.source}</div>
                      {item.doctor && <div className="text-slate-400">{item.doctor}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-center tabular-nums font-semibold text-slate-700">
                      {item.quantity}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-slate-600">
                      {inr(item.unitPrice)}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums font-medium text-emerald-700">
                      {inr(item.insuranceCovered)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-slate-900 tabular-nums">
                      {inr(item.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── MODAL: REQUEST PRE-AUTH ENHANCEMENT ── */}
      {showEnhancementModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl border border-slate-200 max-w-md w-full p-6 space-y-5 animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <ShieldAlert className="text-rose-600" size={20} />
                <h4 className="text-base font-bold text-slate-900">
                  Request Pre-Auth Enhancement
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setShowEnhancementModal(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleEnhancementSubmit} className="space-y-4">
              <div className="p-3 bg-slate-50 rounded-xl space-y-1.5 text-xs text-slate-600 border border-slate-100">
                <div className="flex justify-between">
                  <span>Current Approved Limit:</span>
                  <span className="font-bold font-mono text-slate-900">{inr(approvedLimit)}</span>
                </div>
                <div className="flex justify-between">
                  <span>Total Running Billed Amount:</span>
                  <span className="font-bold font-mono text-rose-700">{inr(combinedTotal)}</span>
                </div>
                <div className="flex justify-between pt-1 border-t border-slate-200/60 font-semibold text-slate-800">
                  <span>Deficit / Over Limit:</span>
                  <span className="font-mono text-rose-600">
                    {combinedTotal > approvedLimit ? `+${inr(combinedTotal - approvedLimit)}` : "None"}
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  New Enhanced Pre-Auth Amount (₹)
                </label>
                <input
                  type="number"
                  min={approvedLimit + 1}
                  step={500}
                  value={enhanceAmount}
                  onChange={(e) => setEnhanceAmount(Number(e.target.value))}
                  required
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-base font-bold text-slate-900"
                />
                <span className="text-[11px] text-slate-400 mt-1 block">
                  Must be greater than current approved limit ({inr(approvedLimit)}).
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 mb-1">
                  Clinical / Medical Justification Reason
                </label>
                <textarea
                  rows={3}
                  value={enhanceReason}
                  onChange={(e) => setEnhanceReason(e.target.value)}
                  placeholder="e.g. Extended ICU stay, additional surgical procedure, or high-value medicines required..."
                  required
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-500 text-xs text-slate-800"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowEnhancementModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingEnhance}
                  className="px-4 py-2 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition-colors cursor-pointer flex items-center gap-1.5 shadow-sm"
                >
                  <PlusCircle size={14} /> Submit Enhancement Request
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
