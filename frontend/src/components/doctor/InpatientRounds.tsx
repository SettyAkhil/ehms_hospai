import { useEffect, useMemo, useState } from "react"
import type { DoctorAccount } from "../../services/doctorPortalDb"
import { IpCare, attentionFlags, currentActor, dayOfStay } from "../../services/ipCare"
import { apiFetch } from "../../lib/api"
import IpPatientCare from "../ip/IpPatientCare"
import { useIpCare } from "../ip/useIpCare"

export interface ErAssignedVisitItem {
  id: number
  visit_no?: string
  patient_id?: string
  patient_name?: string
  age?: number | string
  gender?: string
  triage_category?: string
  chief_complaint?: string
  assigned_doctor_name?: string
  assigned_specialty?: string
  status?: string
  arrival_at?: string
  bed_number?: string
  bay_name?: string
}

export function normDocName(name?: string | null): string {
  return String(name || "")
    .toLowerCase()
    .replace(/^dr\.?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
}

export function matchesDoctorVisit(visitDocName: string | undefined | null, doctorName: string | undefined | null): boolean {
  const a = normDocName(visitDocName)
  const b = normDocName(doctorName)
  if (!a || !b) return false
  return a === b || a.includes(b) || b.includes(a)
}

/**
 * "IP patients" in a doctor's own workspace: every admitted patient the doctor is the concern (attending) doctor of,
 * plus active Emergency (ER) patients assigned to this doctor.
 */
export default function InpatientRounds({
  doctor,
  readOnly = false,
  now,
  onOpenErVisit,
}: {
  doctor: DoctorAccount
  readOnly?: boolean
  now: number
  onOpenErVisit?: (visitId: number) => void
}) {
  const { rev } = useIpCare()
  const mine = useMemo(() => IpCare.casesOfDoctor(doctor).sort((a, b) => b.admittedAt.localeCompare(a.admittedAt)), [doctor, rev])
  const [erVisits, setErVisits] = useState<ErAssignedVisitItem[]>([])

  useEffect(() => {
    let cancelled = false
    apiFetch<{ visits?: ErAssignedVisitItem[] }>("/api/er/visits?active_only=true")
      .then((res) => {
        if (cancelled) return
        const list = Array.isArray(res?.visits) ? res.visits : []
        setErVisits(list)
      })
      .catch(() => {
        // Doctor may not have er.read or backend may be unavailable; fail softly.
      })
    return () => {
      cancelled = true
    }
  }, [doctor.id, doctor.name, rev])

  const myErVisits = useMemo(() => {
    return erVisits.filter(
      (v) =>
        matchesDoctorVisit(v.assigned_doctor_name, doctor.name) &&
        !mine.some((c) => c.erVisitId === v.id)
    )
  }, [erVisits, doctor.name, mine])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [q, setQ] = useState("")

  const allItemIds = useMemo(
    () => [...mine.map((c) => c.id), ...myErVisits.map((v) => `ER-${v.id}`)],
    [mine, myErVisits]
  )

  useEffect(() => {
    if (selectedId && !allItemIds.includes(selectedId)) setSelectedId(null)
    if (!selectedId && allItemIds.length) setSelectedId(allItemIds[0])
  }, [allItemIds, selectedId])

  const needle = q.trim().toLowerCase()
  const shown = mine.filter((c) => !needle || `${c.patientName} ${c.patientId} ${c.ward} ${c.bedNo}`.toLowerCase().includes(needle))
  const shownEr = myErVisits.filter((v) => !needle || `${v.patient_name || ""} ${v.patient_id || ""} ${v.visit_no || ""} ${v.chief_complaint || ""}`.toLowerCase().includes(needle))
  const selected = mine.find((c) => c.id === selectedId)
  const selectedEr = myErVisits.find((v) => `ER-${v.id}` === selectedId)
  const actor = currentActor()
  const attention = useMemo(() => mine.map((c) => ({ id: c.id, why: attentionFlags(c, now) })), [mine, Math.floor(now / 60000), rev])
  const flagged = attention.filter((a) => a.why.length).length
  const totalCount = mine.length + myErVisits.length

  return (
    <div className="flex-1 flex flex-col lg:flex-row min-h-0">
      <aside className="lg:w-[320px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col lg:min-h-0 max-h-[40vh] lg:max-h-none">
        <div className="p-3 border-b border-slate-200 space-y-2">
          <div className="flex items-baseline justify-between">
            <h2 className="text-[14px] font-bold text-slate-900">IP patients</h2>
            <span className="text-[11.5px] text-slate-500">
              {totalCount} under you{flagged ? ` · ${flagged} need attention` : ""}
            </span>
          </div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, UMR, ward, bed" className="w-full h-8 px-2.5 border border-slate-300 text-[12.5px] rounded-none focus:outline-none focus:border-blue-700" />
        </div>
        <div className="flex-1 overflow-y-auto">
          {totalCount === 0 && (
            <div className="p-4 text-[12.5px] text-slate-600">
              No admitted patients are under you right now. When the ER or Bed Management names you as the concern doctor, the patient appears here and in your notifications.
            </div>
          )}
          {shownEr.map((v) => {
            const key = `ER-${v.id}`
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelectedId(key)}
                className={`w-full text-left px-3 py-2.5 border-b border-slate-100 cursor-pointer ${selectedId === key ? "bg-[#EFF6FF] border-l-4 border-l-[#1B4FD8]" : "hover:bg-slate-50"}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-slate-900 truncate">{v.patient_name || "ER Patient"}</span>
                  <span className="text-[10.5px] font-bold px-1.5 py-0.5 bg-rose-50 text-rose-700 border border-rose-200 shrink-0">ER</span>
                </div>
                <div className="text-[11.5px] text-slate-600 truncate">
                  {v.patient_id || v.visit_no || `ER-${v.id}`} · {v.assigned_specialty || "Emergency"}
                  {v.bed_number ? ` · Bed ${v.bed_number}` : ""}
                </div>
                {v.chief_complaint && <div className="text-[11.5px] text-slate-500 truncate">{v.chief_complaint}</div>}
                <div className="mt-1 flex flex-wrap gap-1">
                  {v.triage_category && (
                    <span className="text-[10.5px] font-bold px-1.5 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 uppercase">
                      {v.triage_category}
                    </span>
                  )}
                  <span className="text-[10.5px] font-semibold px-1.5 py-0.5 bg-blue-50 text-blue-700 border border-blue-200">
                    {(v.status || "doctor_assigned").replace(/_/g, " ")}
                  </span>
                </div>
              </button>
            )
          })}
          {shown.map((c) => {
            const why = attention.find((a) => a.id === c.id)?.why || []
            const pend = IpCare.orders(c.patientId).filter((o) => o.status !== "done").length
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelectedId(c.id)}
                className={`w-full text-left px-3 py-2.5 border-b border-slate-100 cursor-pointer ${selectedId === c.id ? "bg-[#EFF6FF] border-l-4 border-l-[#1B4FD8]" : "hover:bg-slate-50"}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-bold text-slate-900 truncate">{c.patientName}</span>
                  <span className="text-[11px] font-mono text-slate-500 shrink-0">Day {dayOfStay(c.admittedAt, now)}</span>
                </div>
                <div className="text-[11.5px] text-slate-600 truncate">
                  {c.ward} · Room {c.roomNo} · Bed {c.bedNo}
                </div>
                {c.reason && <div className="text-[11.5px] text-slate-500 truncate">{c.reason}</div>}
                <div className="mt-1 flex flex-wrap gap-1">
                  {why.map((w) => (
                    <span key={w} className="text-[10.5px] font-bold px-1.5 py-0.5 bg-red-50 text-red-700 border border-red-200">
                      {w}
                    </span>
                  ))}
                  {pend > 0 && <span className="text-[10.5px] font-bold px-1.5 py-0.5 bg-amber-50 text-amber-800 border border-amber-200">{pend} order{pend > 1 ? "s" : ""} pending</span>}
                  {/icu/i.test(`${c.ward} ${c.bedType || ""}`) && <span className="text-[10.5px] font-bold px-1.5 py-0.5 bg-violet-50 text-violet-700 border border-violet-200">ICU</span>}
                </div>
              </button>
            )
          })}
        </div>
      </aside>

      <section className="flex-1 min-w-0 overflow-y-auto p-4 lg:p-5 bg-[#F0F2F5]">
        {selected ? (
          <IpPatientCare key={selected.id} ipCase={selected} mode="doctor" actor={actor} doctor={doctor} canWrite={!readOnly} />
        ) : selectedEr ? (
          <div className="bg-white border border-slate-200 p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold px-2 py-0.5 bg-rose-50 text-rose-700 border border-rose-200">EMERGENCY PATIENT</span>
                  {selectedEr.triage_category && (
                    <span className="text-[11px] font-bold px-2 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 uppercase">
                      Triage: {selectedEr.triage_category}
                    </span>
                  )}
                </div>
                <h3 className="text-[18px] font-bold text-slate-900 mt-1.5">{selectedEr.patient_name || "ER Patient"}</h3>
                <p className="text-[12.5px] text-slate-600 mt-0.5">
                  UMR: <span className="font-mono font-semibold text-slate-800">{selectedEr.patient_id || "—"}</span>
                  {selectedEr.visit_no ? ` · Visit ${selectedEr.visit_no}` : ""}
                  {selectedEr.age || selectedEr.gender ? ` · ${selectedEr.age || "—"} / ${selectedEr.gender || "—"}` : ""}
                </p>
              </div>
              {onOpenErVisit && (
                <button
                  type="button"
                  onClick={() => onOpenErVisit(selectedEr.id)}
                  className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1E40AF] text-white text-[12.5px] font-bold cursor-pointer transition-colors"
                >
                  Open in Emergency Triage →
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[12.5px]">
              <div className="bg-slate-50 border border-slate-200 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Assigned Specialty</div>
                <div className="font-semibold text-slate-900 mt-0.5">{selectedEr.assigned_specialty || "Emergency"}</div>
              </div>
              <div className="bg-slate-50 border border-slate-200 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Assigned Doctor</div>
                <div className="font-semibold text-slate-900 mt-0.5">{selectedEr.assigned_doctor_name || doctor.name}</div>
              </div>
              <div className="bg-slate-50 border border-slate-200 p-3">
                <div className="text-[11px] font-bold uppercase text-slate-500">Visit Status</div>
                <div className="font-semibold text-slate-900 mt-0.5 capitalize">{(selectedEr.status || "doctor_assigned").replace(/_/g, " ")}</div>
              </div>
            </div>

            {selectedEr.chief_complaint && (
              <div className="bg-slate-50 border border-slate-200 p-3 text-[12.5px]">
                <div className="text-[11px] font-bold uppercase text-slate-500 mb-1">Chief Complaint</div>
                <div className="text-slate-900">{selectedEr.chief_complaint}</div>
              </div>
            )}
          </div>
        ) : (
          <div className="bg-white border border-slate-200 p-8 text-center text-[13px] text-slate-600">Select an admitted patient to see monitoring, notes and orders.</div>
        )}
      </section>
    </div>
  )
}
