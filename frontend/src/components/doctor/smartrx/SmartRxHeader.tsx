import React from "react"
import { ShieldCheck } from "lucide-react"

export default function SmartRxHeader({
  chip,
  ruleSetVersion,
  engineVersion,
}: {
  chip: { text: string; cls: string }
  ruleSetVersion?: string
  engineVersion?: string
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E2E8F0] bg-[#F8FAFC] px-3.5 py-2.5">
      <div className="flex items-center gap-2 min-w-0">
        <ShieldCheck className="h-4 w-4 text-[#0F766E] flex-shrink-0" />
        <div className="min-w-0">
          <h3 className="text-[13px] font-bold text-[#0F172A] truncate">
            SmartRx – Prescription Safety Assessment
          </h3>
          {ruleSetVersion && (
            <p className="text-[10px] text-[#64748B] truncate">
              Rule set {ruleSetVersion}
              {engineVersion ? ` · engine ${engineVersion}` : ""}
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2">
        <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${chip.cls}`} data-testid="smartrx-chip">
          {chip.text}
        </span>
      </div>
    </header>
  )
}
