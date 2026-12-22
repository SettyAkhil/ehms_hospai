import { useState } from "react"
import type { ContextConflict } from "../../lib/clinicalFacts"
import { CHOICE_LABEL, isResolved, type ContextChoice, type ContextResolution, type ContextResolutions } from "../../lib/contextReconcile"

const UNIT: Record<string, string> = { age: "years", weight: "kg" }
const NAME: Record<string, string> = { age: "Age", weight: "Weight" }

/**
 * Where the record and the consultation disagree, side by side. The doctor chooses; nothing silently changes the patient's record.
 * Medicines stay blocked for this patient until every difference has an answer other than "uncertain". Investigations are not blocked.
 */
export default function ContextReconciliation({
  conflicts,
  resolutions,
  patientLabel,
  onResolve,
  onClose,
}: {
  conflicts: ContextConflict[]
  resolutions: ContextResolutions
  patientLabel: string
  onResolve: (field: ContextConflict["field"], resolution: ContextResolution) => void
  onClose: () => void
}) {
  const [typed, setTyped] = useState<Record<string, string>>({})
  const open = conflicts.filter((c) => !isResolved(resolutions[c.field]))
  const choices: { key: ContextChoice; label: string }[] = [
    { key: "keep_record", label: "Record is right" },
    { key: "use_consultation", label: "Consultation is right" },
    { key: "keep_both", label: "Keep both" },
    { key: "uncertain", label: "Not sure yet" },
  ]
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" role="dialog" aria-modal="true" aria-label="Verify patient context" onKeyDown={(e) => { if (e.key === "Escape") onClose() }}>
      <div className="flex h-full w-full max-w-2xl flex-col bg-white shadow-xl">
        <div className="flex items-center gap-2 border-b border-[#E2E8F0] px-4 py-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#991B1B]">Verify the patient</div>
            <div className="text-[13px] font-semibold text-[#0F172A]">{patientLabel}</div>
          </div>
          <button type="button" onClick={onClose} className="ml-auto h-8 px-3 rounded-lg border border-[#CBD5E1] text-[12px] font-semibold cursor-pointer">Close</button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {open.length > 0 ? (
            <p className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-[12.5px] font-semibold text-[#7F1D1D]">
              ⚠ {open.length} difference{open.length > 1 ? "s" : ""} between the record and the consultation are not settled. No order, medicine or investigation, can be sent until they are.
            </p>
          ) : (
            <p className="rounded-lg border border-[#86EFAC] bg-[#F0FDF4] px-3 py-2 text-[12.5px] font-semibold text-[#166534]">✓ Every difference has been answered.</p>
          )}
          {conflicts.length === 0 && <p className="text-[12.5px] text-[#475569]">The record and the consultation agree on age and weight.</p>}
          {conflicts.map((c) => {
            const r = resolutions[c.field]
            return (
              <section key={c.field} className="rounded-xl border border-[#E2E8F0]">
                <div className="grid grid-cols-2 divide-x divide-[#E2E8F0]">
                  <div className="p-3">
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B]">In the record</div>
                    <div className="text-[18px] font-bold text-[#0F172A]">{c.registeredValue} <span className="text-[12px] font-normal text-[#64748B]">{UNIT[c.field]}</span></div>
                    <div className="text-[11px] text-[#64748B]">{NAME[c.field]}</div>
                  </div>
                  <div className="p-3">
                    <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B]">Said in the consultation</div>
                    <div className="text-[18px] font-bold text-[#0F172A]">{c.saidValue} <span className="text-[12px] font-normal text-[#64748B]">{UNIT[c.field]}</span></div>
                    <div className="text-[11px] text-[#64748B]">Patient-reported, not measured</div>
                  </div>
                </div>
                <div className="space-y-2 border-t border-[#E2E8F0] p-3">
                  <div className="flex flex-wrap gap-1.5">
                    {choices.map((ch) => (
                      <button key={ch.key} type="button" aria-pressed={r?.choice === ch.key} onClick={() => onResolve(c.field, { choice: ch.key })}
                        className={`h-8 px-3 rounded-lg border text-[12px] font-bold cursor-pointer ${r?.choice === ch.key ? "border-[#7C3AED] bg-[#EDE9FE] text-[#5B21B6]" : "border-[#CBD5E1] bg-white text-[#334155]"}`}>
                        {ch.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input type="number" value={typed[c.field] ?? ""} onChange={(e) => setTyped((p) => ({ ...p, [c.field]: e.target.value }))} placeholder={`Verified ${NAME[c.field].toLowerCase()} (${UNIT[c.field]})`} aria-label={`New verified ${NAME[c.field]}`} className="h-8 w-48 rounded-lg border border-[#CBD5E1] px-2 text-[12px]" />
                    <button type="button" disabled={!(Number(typed[c.field]) > 0)} onClick={() => onResolve(c.field, { choice: "new_value", value: Number(typed[c.field]) })} className="h-8 px-3 rounded-lg border border-[#C4B5FD] bg-white text-[12px] font-bold text-[#5B21B6] disabled:opacity-40 cursor-pointer">Record a new value</button>
                  </div>
                  {r && <p className="text-[12px] font-semibold text-[#334155]">{isResolved(r) ? "✓" : "○"} {CHOICE_LABEL[r.choice]}{r.choice === "new_value" ? `: ${r.value} ${UNIT[c.field]}` : ""}. {r.choice === "use_consultation" || r.choice === "new_value" ? "Used for this visit's checks; the patient's record is not changed." : ""}</p>}
                </div>
              </section>
            )
          })}
          <p className="text-[11.5px] text-[#64748B]">
            If this conversation belongs to a different patient, do not continue here: correct the encounter through the registration desk. The record is never changed from this screen.
          </p>
        </div>
      </div>
    </div>
  )
}
