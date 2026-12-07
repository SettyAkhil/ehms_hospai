import React from "react"
import { History } from "lucide-react"
import type { AuditEntry } from "./assessmentModel"

export default function AuditHistory({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return null
  return (
    <details className="rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2">
      <summary className="cursor-pointer flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-[#475569] select-none">
        <History className="h-3.5 w-3.5 text-[#64748B]" />
        Audit History ({entries.length})
      </summary>
      <ul className="mt-2 space-y-1.5 text-[11px]">
        {entries.map((e) => (
          <li key={e.id} className="border-l-2 border-[#CBD5E1] pl-2.5 py-0.5">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="font-semibold text-[#0F172A]">{e.action}</span>
              <span className="text-[10px] font-mono text-[#64748B]">{e.timestamp}</span>
            </div>
            <div className="text-[10.5px] text-[#475569]">
              {e.actor}
              {e.detail ? ` — ${e.detail}` : ""}
            </div>
          </li>
        ))}
      </ul>
    </details>
  )
}
