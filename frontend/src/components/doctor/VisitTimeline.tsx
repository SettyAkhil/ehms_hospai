import React, { useMemo } from "react"
import { CalendarClock, FlaskConical, Pill } from "lucide-react"
import { db } from "../../services/db"
import { DoctorPortalDatabase } from "../../services/doctorPortalDb"
import { LabOrderDatabase } from "../../services/labOrdersDb"

/** A patient's complete history: every visit with what was diagnosed and prescribed, then lab reports. Read-only. */
const dayOf = (iso?: string) =>
  iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "--"

export default function VisitTimeline({ umr, doctorName, revision }: { umr: string; doctorName: string; revision: number }) {
  const { visits, consultations, labs } = useMemo(() => {
    const encounters = [...db.getEncountersForPatient(umr)].sort(
      (a, b) => (Date.parse(b.timestamps?.arrival || b.registrationTime) || 0) - (Date.parse(a.timestamps?.arrival || a.registrationTime) || 0),
    )
    return { visits: encounters, consultations: DoctorPortalDatabase.getConsultationsForPatient(umr), labs: LabOrderDatabase.getOrdersForPatient(umr) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [umr, revision])

  return (
    <div className="space-y-4">
      <div className="bg-white border border-[#E2E8F0] rounded-none p-5">
        <h3 className="text-[16px] font-bold text-[#0F172A] mb-3 inline-flex items-center gap-2"><CalendarClock className="w-4 h-4 text-[#64748B]" /> Visit history ({visits.length})</h3>
        {visits.length === 0 ? <p className="text-[13px] italic text-[#64748B]">No visits on record.</p> : (
          <ol className="space-y-3 border-l-2 border-[#E2E8F0] pl-4">
            {visits.map((v) => {
              const record = consultations.find((c) => c.encounterId === v.id)
              return (
                <li key={v.id} className="text-[13px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#0F172A]">{dayOf(v.timestamps?.arrival || v.registrationTime)}</span>
                    <span className="text-[#64748B]">{v.dept} · OP {v.opNumber}</span>
                    <span className="rounded-none bg-[#F1F5F9] px-2 py-0.5 text-[11px] font-semibold text-[#475569]">{v.status}</span>
                    {record && record.doctorName && record.doctorName !== doctorName && <span className="text-[11.5px] text-[#64748B]">seen by {record.doctorName}</span>}
                  </div>
                  <div className="text-[#334155] mt-0.5">{v.chiefComplaint || "No complaint recorded"}{(record?.diagnosis || v.diagnosis) ? ` — ${record?.diagnosis || v.diagnosis}` : ""}</div>
                  {v.vitals && (v.vitals.bp || v.vitals.pulse || v.vitals.temp || v.vitals.spo2 || v.vitals.weight) && (
                    <div className="text-[12px] text-[#64748B] mt-0.5">BP {v.vitals.bp || "--"} · Pulse {v.vitals.pulse || "--"} · Temp {v.vitals.temp || "--"} · SpO₂ {v.vitals.spo2 || "--"} · Wt {v.vitals.weight || "--"}</div>
                  )}
                  {record && record.medications.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]"><Pill className="w-3.5 h-3.5 text-[#64748B]" />{record.medications.map((m, i) => <span key={i} className="rounded-none bg-[#EAF2FF] text-[#1D4ED8] px-2 py-0.5 font-medium">{m.name}{m.strength ? ` ${m.strength}` : ""}{m.frequency ? ` · ${m.frequency}` : ""}</span>)}</div>
                  )}
                  {record && record.labTests.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px]"><FlaskConical className="w-3.5 h-3.5 text-[#64748B]" />{record.labTests.map((t, i) => <span key={i} className="rounded-none bg-[#F0FDFA] text-[#0F766E] px-2 py-0.5 font-medium">{t.name}</span>)}</div>
                  )}
                  {record?.advice && <div className="text-[12px] text-[#475569] mt-1">Advice: {record.advice}</div>}
                </li>
              )
            })}
          </ol>
        )}
      </div>

      <div className="bg-white border border-[#E2E8F0] rounded-none p-5">
        <h3 className="text-[16px] font-bold text-[#0F172A] mb-3 inline-flex items-center gap-2"><FlaskConical className="w-4 h-4 text-[#64748B]" /> Lab reports ({labs.length})</h3>
        {labs.length === 0 ? <p className="text-[13px] italic text-[#64748B]">No laboratory orders on record.</p> : (
          <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0] rounded-none">
            {labs.map((o) => (
              <div key={o.id} className="px-4 py-3 text-[13px]">
                <div className="font-mono font-semibold text-[#0F172A]">{o.id} <span className="font-sans font-normal text-[#64748B]">· {o.status}</span></div>
                {o.tests.map((t) => <div key={t.id} className="flex justify-between text-[12.5px] text-[#475569]"><span>{t.name}</span><span className={`font-mono ${t.flag === "Critical" ? "font-bold text-[#B91C1C]" : ""}`}>{t.result ? `${t.result} ${t.resultUnit || ""}` : t.status}</span></div>)}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
