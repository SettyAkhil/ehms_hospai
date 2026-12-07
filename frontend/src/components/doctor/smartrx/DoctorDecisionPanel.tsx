import React, { useState } from "react"
import { ClipboardCheck } from "lucide-react"
import type { DoctorDecisionStatus } from "./assessmentModel"

const DECISIONS: { id: DoctorDecisionStatus; label: string; tone: string }[] = [
  { id: "modify", label: "Review & modify Rx", tone: "border-[#F59E0B] bg-[#FFFBEB] text-[#92400E]" },
  { id: "accept", label: "Accept after clinical review", tone: "border-[#16A34A] bg-[#F0FDF4] text-[#166534]" },
  { id: "hold", label: "Hold for evaluation", tone: "border-[#DC2626] bg-[#FEF2F2] text-[#991B1B]" },
]

export default function DoctorDecisionPanel({
  doctorId,
  decision,
  remarks,
  unacknowledgedCount,
  onRecordDecision,
  defaultOpen = false,
}: {
  doctorId?: string
  decision: DoctorDecisionStatus
  remarks: string
  unacknowledgedCount: number
  onRecordDecision: (next: DoctorDecisionStatus, remarksText: string) => void
  defaultOpen?: boolean
}) {
  const [selected, setSelected] = useState<DoctorDecisionStatus>(decision)
  const [text, setText] = useState(remarks)
  const [savedAt, setSavedAt] = useState<string | null>(null)

  const needsJustification = unacknowledgedCount > 0 && selected === "accept"
  const canSave = selected !== "pending" && (!needsJustification || text.trim().length >= 5)

  const handleSave = () => {
    if (!canSave) return
    onRecordDecision(selected, text.trim())
    setSavedAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }))
  }

  return (
    <details className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2" aria-label="Doctor decision and acknowledgement" open={defaultOpen}>
      <summary className="cursor-pointer flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-[#334155] select-none">
        <span className="inline-flex items-center gap-1.5">
          <ClipboardCheck className="h-3.5 w-3.5 text-[#0F766E]" />
          Doctor Decision &amp; Sign-Off
        </span>
        <span className="font-normal normal-case text-[#64748B]">
          {selected === "pending" ? "Pending review" : DECISIONS.find((d) => d.id === selected)?.label}
        </span>
      </summary>
      <div className="mt-2.5 space-y-2.5 border-t border-[#E2E8F0] pt-2.5">
      {doctorId && <div className="text-[10.5px] font-mono text-[#64748B]">Doctor: {doctorId}</div>}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
        {DECISIONS.map((d) => {
          const active = selected === d.id
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => setSelected(d.id)}
              className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold text-left cursor-pointer transition-colors ${
                active ? d.tone : "border-[#CBD5E1] bg-white text-[#475569] hover:border-[#94A3B8]"
              }`}
            >
              {d.label}
            </button>
          )
        })}
      </div>

      <label className="block text-[11px] font-semibold text-[#475569]">
        Doctor&apos;s remarks / clinical justification
        <textarea
          rows={2}
          maxLength={500}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Document rationale, dose adjustment plan, or monitoring instructions…"
          className="mt-1 w-full rounded-md border border-[#CBD5E1] bg-white px-2.5 py-1.5 text-[12px] font-normal text-[#0F172A] focus:outline-none focus:border-[#0F766E]"
        />
      </label>

      {needsJustification && (
        <p className="text-[11px] font-medium text-[#B91C1C]">
          {unacknowledgedCount} critical alert(s) still unacknowledged — enter at least 5 characters of clinical justification or acknowledge each alert above.
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] text-[#64748B]">
          {savedAt ? `Recorded at ${savedAt}` : "Decisions are logged to the audit trail."}
        </span>
        <button
          type="button"
          disabled={!canSave}
          onClick={handleSave}
          className="rounded-md bg-[#0F766E] hover:bg-[#115E59] px-3 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
        >
          Record Decision
        </button>
      </div>
      </div>
    </details>
  )
}
