import { useEffect, useMemo, useState } from "react"
import { buildTimeline, type TimelineCategory, type VisitEventLike } from "../../lib/timelineModel"
import { loadTimeline, type SmartRxPatient, type TimelineEvent } from "../../services/smartrx"

const CAT_STYLE: Record<TimelineCategory, string> = {
  Visit: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]",
  Consultation: "bg-[#E0E7FF] text-[#3730A3] border-[#A5B4FC]",
  Prescription: "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]",
  SmartRx: "bg-[#EDE9FE] text-[#5B21B6] border-[#C4B5FD]",
  Decision: "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]",
  Orders: "bg-[#DBEAFE] text-[#1E40AF] border-[#93C5FD]",
  "Patient check": "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]",
}
const CATS = Object.keys(CAT_STYLE) as TimelineCategory[]

/** One list for the whole visit: the server's milestones and everything SmartRx and the doctor did, newest last, filterable. */
export default function UnifiedTimeline({
  visitEvents,
  patient,
  refreshKey,
  loading,
  onRefresh,
}: {
  visitEvents: VisitEventLike[]
  patient: Pick<SmartRxPatient, "patientId" | "encounterId">
  refreshKey: unknown
  loading: boolean
  onRefresh: () => void
}) {
  const [smartrx, setSmartrx] = useState<TimelineEvent[] | null>(null)
  const [hidden, setHidden] = useState<TimelineCategory[]>([])
  useEffect(() => {
    let live = true
    setSmartrx(null)
    loadTimeline(patient).then((items) => live && setSmartrx(items))
    return () => { live = false }
  }, [patient.patientId, patient.encounterId, refreshKey])
  const rows = useMemo(() => buildTimeline(visitEvents, smartrx ?? []), [visitEvents, smartrx])
  const shown = rows.filter((r) => !hidden.includes(r.category))
  return (
    <div className="bg-white border border-[#E2E8F0] p-5 rounded-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-bold text-[#0F172A]">Unified visit timeline</h3>
          <p className="text-[12px] text-[#64748B]">Visit milestones, consultation corrections, prescription changes, SmartRx findings, your decisions and the orders sent. Each line says who and when.</p>
        </div>
        <button type="button" onClick={onRefresh} className="h-8 px-3 rounded-lg border border-[#CBD5E1] bg-white text-[12px] font-semibold cursor-pointer">{loading ? "Loading…" : "Refresh"}</button>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter the timeline">
        {CATS.map((c) => {
          const off = hidden.includes(c)
          return (
            <button key={c} type="button" aria-pressed={!off} onClick={() => setHidden((h) => (off ? h.filter((x) => x !== c) : [...h, c]))}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold cursor-pointer ${off ? "opacity-40 line-through" : ""} ${CAT_STYLE[c]}`}>
              {c} ({rows.filter((r) => r.category === c).length})
            </button>
          )
        })}
      </div>
      {smartrx === null && <p className="text-[12px] text-[#64748B]">Loading the SmartRx history…</p>}
      {shown.length === 0 ? (
        <div className="text-[12.5px] text-[#64748B] py-4 border border-dashed border-[#CBD5E1] px-4">Nothing recorded yet for this visit.</div>
      ) : (
        <ol className="space-y-2.5 border-l-2 border-[#CBD5E1] pl-4">
          {shown.map((r) => (
            <li key={r.key} className="text-[12.5px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${CAT_STYLE[r.category]}`}>{r.category}</span>
                <span className="font-semibold text-[#0F172A]">{r.title}</span>
                {r.severity === "critical" && <span className="text-[10.5px] font-bold text-[#B91C1C]">⚠ critical</span>}
              </div>
              {r.detail && <div className="text-[#475569]">{r.detail}</div>}
              <div className="text-[11px] text-[#94A3B8]">
                {r.actor ? `${r.actor} · ` : ""}
                {Number.isNaN(Date.parse(r.at)) ? r.at : new Date(r.at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                {r.version ? ` · rule set ${r.version}` : ""}
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
