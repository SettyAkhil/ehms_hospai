import React from "react"
import { CheckCircle2, AlertTriangle, XCircle, HelpCircle, MinusCircle } from "lucide-react"
import type { CheckStatus, SafetyCheckItem } from "./assessmentModel"

const STATUS_META: Record<CheckStatus, { label: string; cls: string; Icon: React.ComponentType<{ className?: string }> }> = {
  passed: { label: "Passed", cls: "bg-[#DCFCE7] text-[#166534] border-[#BBF7D0]", Icon: CheckCircle2 },
  warning: { label: "Warning", cls: "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]", Icon: AlertTriangle },
  high_risk: { label: "High risk", cls: "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]", Icon: XCircle },
  insufficient_data: { label: "Insufficient data", cls: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]", Icon: HelpCircle },
  not_applicable: { label: "Not applicable", cls: "bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]", Icon: MinusCircle },
}

export default function SafetyCheckList({
  checks,
  defaultOpen = false,
}: {
  checks: SafetyCheckItem[]
  defaultOpen?: boolean
}) {
  if (!checks.length) return null
  const passed = checks.filter((c) => c.status === "passed").length
  const flagged = checks.filter((c) => c.status === "high_risk" || c.status === "warning").length
  return (
    <details className="rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2" open={defaultOpen}>
      <summary className="cursor-pointer flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-[#334155] select-none">
        <span>Clinical Safety Checks ({checks.length})</span>
        <span className="font-normal normal-case text-[#64748B]">
          {flagged ? `${flagged} flagged · ` : ""}{passed} passed
        </span>
      </summary>
      <ul className="mt-2.5 divide-y divide-[#F1F5F9]">
        {checks.map((c) => {
          const meta = STATUS_META[c.status]
          const Icon = meta.Icon
          return (
            <li key={c.id} className="py-1.5 text-[11.5px]">
              <details>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
                  <div className="min-w-0">
                    <span className="font-semibold text-[#0F172A]">{c.label}</span>
                    <p className="text-[10.5px] text-[#64748B] truncate" title={c.detail}>
                      {c.detail}
                    </p>
                  </div>
                  <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold flex-shrink-0 ${meta.cls}`}>
                    <Icon className="h-3 w-3" />
                    {meta.label}
                  </span>
                </summary>
                <div className="mt-1.5 space-y-1.5 rounded-lg bg-[#F8FAFC] px-2.5 py-2 text-[11px] text-[#334155]">
                  <p>{c.rationale}</p>
                  {c.evidence.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {c.evidence.map((e, i) => (
                        <span key={i} className="rounded-full border border-[#CBD5E1] bg-white px-2 py-0.5 text-[10px] font-medium text-[#475569]">
                          {e.label}
                        </span>
                      ))}
                    </div>
                  )}
                  {c.remediations.length > 0 && (
                    <ul className="list-disc pl-4 text-[#1E3A8A]">
                      {c.remediations.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            </li>
          )
        })}
      </ul>
    </details>
  )
}
