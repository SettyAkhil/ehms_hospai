import React, { useEffect, useState } from "react"
import { loadTimeline, type SmartRxPatient, type TimelineEvent } from "../../../services/smartrx"

const LABEL: Record<TimelineEvent["kind"], { text: string; cls: string }> = {
  EVALUATED: { text: "Checked", cls: "bg-[#DBEAFE] text-[#1E40AF]" },
  OVERRIDDEN: { text: "Acknowledged", cls: "bg-[#FEF3C7] text-[#92400E]" },
  SWAPPED: { text: "Swapped", cls: "bg-[#DCFCE7] text-[#166534]" },
  DOSE_ADJUSTED: { text: "Dose changed", cls: "bg-[#DCFCE7] text-[#166534]" },
  REMOVED: { text: "Removed", cls: "bg-[#DCFCE7] text-[#166534]" },
  ENGINE_UNAVAILABLE_OVERRIDE: { text: "Sent without check", cls: "bg-[#FEE2E2] text-[#991B1B]" },
}

/** Read-only history of the safety check for this visit: what it showed and what the prescriber did about it. */
export default function SafetyTimeline({ patient, refreshKey }: { patient: Pick<SmartRxPatient, "patientId" | "encounterId">; refreshKey?: unknown }) {
  const [events, setEvents] = useState<TimelineEvent[] | null>(null)
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      loadTimeline(patient).then((items) => {
        if (!cancelled) setEvents(items)
      })
    }, 1200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [patient.patientId, patient.encounterId, refreshKey])

  if (!events?.length) return null
  return (
    <details className="mt-3 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2">
      <summary className="cursor-pointer text-[11px] font-bold uppercase tracking-wider text-[#334155] select-none">
        Safety timeline ({events.length})
      </summary>
      <ol className="mt-2 space-y-1.5 border-l-2 border-[#E2E8F0] pl-3">
        {events.map((e, i) => (
          <li key={i} className="text-[11.5px] text-[#334155]">
            <span className={`mr-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold ${LABEL[e.kind]?.cls || "bg-[#F1F5F9] text-[#475569]"}`}>
              {LABEL[e.kind]?.text || e.kind}
            </span>
            {e.drug_name && <b>{e.drug_name} </b>}
            {e.detail && <span className="text-[#64748B]">{e.detail.replace(/_/g, " ")} </span>}
            <span className="text-[10.5px] text-[#94A3B8]">
              {new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              {e.actor ? ` · ${e.actor}` : ""}
            </span>
          </li>
        ))}
      </ol>
    </details>
  )
}
