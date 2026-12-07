import React, { useEffect, useState } from "react"
import type { ComprehensiveClaimRecord } from "../../types/insurance"
import { fmtDateTime } from "./ui"
import {
  Activity,
  AlertCircle,
  ArrowRightLeft,
  Building2,
  ClipboardCheck,
  Clock,
  CreditCard,
  FileSpreadsheet,
  FlaskConical,
  Pill,
  ShieldCheck,
  Stethoscope,
} from "lucide-react"
import {
  buildPatientHospitalizationJourney,
  type JourneyCategory,
  type JourneyEvent,
  type PatientHospitalizationJourney,
} from "../../utils/claimPatientJourney"

function iconForCategory(cat: JourneyCategory, status: JourneyEvent["status"]): React.ReactNode {
  const cls = status === "upcoming" ? "text-slate-400" : status === "current" ? "text-white" : undefined
  switch (cat) {
    case "ER":
      return <Activity className={cls || "text-rose-600"} size={16} />
    case "OP":
      return <Stethoscope className={cls || "text-indigo-600"} size={16} />
    case "Inpatient":
      return <Building2 className={cls || "text-blue-600"} size={16} />
    case "Transfer":
      return <ArrowRightLeft className={cls || "text-amber-600"} size={16} />
    case "Investigation":
      return <FlaskConical className={cls || "text-cyan-600"} size={16} />
    case "Procedure":
      return <ClipboardCheck className={cls || "text-violet-600"} size={16} />
    case "Medication":
      return <Pill className={cls || "text-sky-600"} size={16} />
    case "Insurance":
      return <ShieldCheck className={cls || "text-teal-600"} size={16} />
    case "Billing":
      return <FileSpreadsheet className={cls || "text-purple-600"} size={16} />
    case "Discharge":
      return <ClipboardCheck className={cls || "text-emerald-600"} size={16} />
    case "Settlement":
      return <CreditCard className={cls || "text-emerald-600"} size={16} />
    default:
      return <Stethoscope className={cls || "text-slate-600"} size={16} />
  }
}

export default function ClaimPatientJourneyView({ c }: { c: ComprehensiveClaimRecord }) {
  const [journey, setJourney] = useState<PatientHospitalizationJourney | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    buildPatientHospitalizationJourney(c)
      .then((res) => {
        if (!cancelled) setJourney(res)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [c])

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-[8px] p-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3.5 mb-5">
          <div>
            <h3 className="text-[15px] font-bold text-slate-900">
              Patient Insurance &amp; Hospitalization Journey
            </h3>
            <p className="text-[12.5px] text-slate-500 mt-0.5">
              Dynamically retrieved from hospital clinical, transfer, pharmacy, billing, and insurance records.
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {journey && (
              <span className="text-[12px] font-semibold text-indigo-700 bg-indigo-50 px-3 py-1 rounded-full border border-indigo-200">
                Entry Pathway: {journey.entryPathway} ({journey.entryDepartment})
              </span>
            )}
            <span className="text-[12px] font-semibold text-blue-700 bg-blue-50 px-3 py-1 rounded-full border border-blue-200">
              Current Stage: {c.status.replace(/_/g, " ")}
            </span>
          </div>
        </div>

        {loading ? (
          <div className="py-10 text-center text-xs text-slate-500">
            Retrieving patient clinical and hospitalization records...
          </div>
        ) : !journey ? (
          <div className="py-10 text-center text-xs text-slate-500">
            Unable to load hospitalization journey.
          </div>
        ) : (
          <>
            {/* Medication Lifecycle Summary: Prescribed vs Dispensed vs Administered */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-5">
              <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Prescribed Medications</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">{journey.medications.prescribed.length}</div>
              </div>
              <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/50">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700">Dispensed by Pharmacy</div>
                <div className="text-sm font-bold text-emerald-900 mt-0.5">{journey.medications.dispensed.length}</div>
              </div>
              <div className="p-3 rounded-lg border border-sky-200 bg-sky-50/50">
                <div className="text-[11px] font-bold uppercase tracking-wider text-sky-700">Administered (Ward / ER / ICU)</div>
                <div className="text-sm font-bold text-sky-900 mt-0.5">{journey.medications.administered.length}</div>
              </div>
            </div>

            {journey.missingIndicators.length > 0 && (
              <div className="mb-5 p-3 rounded-lg border border-amber-200 bg-amber-50/60 text-xs text-amber-800 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertCircle size={14} /> Missing / Unrecorded Source Information
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {journey.missingIndicators.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Timeline Roadmap */}
            <div className="relative pl-6 space-y-6 before:absolute before:left-[21px] before:top-3 before:bottom-3 before:w-0.5 before:bg-slate-200">
              {journey.events.map((ev, index) => {
                const isCompleted = ev.status === "completed"
                const isCurrent = ev.status === "current"

                return (
                  <div key={ev.id} className="relative flex items-start gap-4">
                    <div
                      className={`relative z-10 w-8 h-8 shrink-0 rounded-full flex items-center justify-center -ml-6 shadow-xs border transition-all ${
                        isCompleted
                          ? "bg-white border-emerald-500 text-emerald-600 ring-4 ring-emerald-50"
                          : isCurrent
                            ? "bg-blue-600 border-blue-600 text-white ring-4 ring-blue-100 animate-pulse"
                            : "bg-white border-slate-200 text-slate-400"
                      }`}
                    >
                      {iconForCategory(ev.category, ev.status)}
                    </div>

                    <div className="flex-1 bg-slate-50/70 border border-slate-200/80 rounded-[8px] p-4 shadow-2xs hover:bg-white hover:border-slate-300 transition-colors">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 mb-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[11px] font-bold text-slate-400 tabular-nums">
                            STEP {index + 1}
                          </span>
                          <span className="text-[10.5px] font-semibold px-2 py-0.5 rounded bg-slate-200/70 text-slate-700">
                            {ev.department}
                          </span>
                          <h4 className="text-[13.5px] font-bold text-slate-900">
                            {ev.title}
                          </h4>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {ev.timestamp && (
                            <span className="text-[11.5px] text-slate-400 flex items-center gap-1">
                              <Clock size={12} /> {fmtDateTime(ev.timestamp)}
                            </span>
                          )}
                          {ev.badge && (
                            <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full border bg-white text-slate-700 border-slate-200">
                              {ev.badge}
                            </span>
                          )}
                        </div>
                      </div>

                      <p className="text-[12.5px] text-slate-600">{ev.subtitle}</p>

                      {ev.meta && ev.meta.length > 0 && (
                        <div className="mt-2 pt-2 border-t border-slate-200/60 flex flex-wrap gap-4 text-[11.5px] text-slate-600">
                          {ev.meta.map((m, i) => (
                            <div key={i}>
                              <span className="text-slate-400">{m.label}:</span> {m.value}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
