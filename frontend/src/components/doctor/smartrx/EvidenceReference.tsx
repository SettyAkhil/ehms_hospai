import React from "react"
import { BookOpen } from "lucide-react"
import { describeProvenance, type SmartRxAlert } from "../../../services/smartrx"

const TONE_STYLE = {
  good: "bg-[#DCFCE7] text-[#166534] border-[#BBF7D0]",
  caution: "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]",
  muted: "bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]",
}

export default function EvidenceReference({
  alert,
  timestamp,
}: {
  alert: Pick<SmartRxAlert, "provenance" | "knowledge_status" | "source_ref" | "source_jurisdiction" | "source">
  timestamp?: string
}) {
  const prov = describeProvenance(alert as SmartRxAlert)
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748B]">
      <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-semibold ${TONE_STYLE[prov.tone]}`}>
        <BookOpen className="h-3 w-3" />
        {prov.label}
      </span>
      {alert.source_ref && <span className="font-semibold text-[#334155]">{alert.source_ref}</span>}
      {alert.source_jurisdiction && <span>· {alert.source_jurisdiction} source</span>}
      {alert.source && (
        <span className="truncate max-w-[24rem]" title={alert.source}>
          · {alert.source}
        </span>
      )}
      {timestamp && <span className="ml-auto text-[#94A3B8]">Data: {timestamp}</span>}
    </div>
  )
}
