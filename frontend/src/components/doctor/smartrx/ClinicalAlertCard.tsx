import React, { useState } from "react"
import { OVERRIDE_REASONS, reasonIsValid, type Acknowledgements, type SmartRxAlert } from "../../../services/smartrx"
import EvidenceReference from "./EvidenceReference"

const SEVERITY_STYLE: Record<string, { border: string; accent: string; bg: string; badge: string; label: string }> = {
  critical: {
    border: "border-[#FECACA]",
    accent: "border-l-4 border-l-[#DC2626]",
    bg: "bg-[#FEF2F2]",
    badge: "bg-[#DC2626] text-white",
    label: "High Risk",
  },
  warning: {
    border: "border-[#FDE68A]",
    accent: "border-l-4 border-l-[#D97706]",
    bg: "bg-[#FFFBEB]",
    badge: "bg-[#D97706] text-white",
    label: "Warning",
  },
  info: {
    border: "border-[#BFDBFE]",
    accent: "border-l-4 border-l-[#2563EB]",
    bg: "bg-[#EFF6FF]/60",
    badge: "bg-[#2563EB] text-white",
    label: "Info",
  },
}

function AckForm({
  alert,
  busy,
  onAcknowledge,
}: {
  alert: SmartRxAlert
  busy: boolean
  onAcknowledge: (alert: SmartRxAlert, code: string, text: string) => void
}) {
  const [code, setCode] = useState("")
  const [text, setText] = useState("")
  const valid = reasonIsValid(code, text)
  return (
    <div className="mt-2.5 rounded-lg border border-[#FECACA] bg-white/95 p-2.5 flex flex-wrap items-end gap-2" data-testid="smartrx-ack-form">
      <label className="flex flex-col text-[11px] font-semibold text-[#334155] flex-1 min-w-[13rem]">
        Reason for proceeding
        <select
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="mt-1 h-8 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-[12px] font-normal text-[#0F172A] focus:outline-none focus:border-[#0F766E]"
        >
          <option value="">Choose a reason…</option>
          {OVERRIDE_REASONS.map((r) => (
            <option key={r.code} value={r.code}>
              {r.label}
            </option>
          ))}
        </select>
      </label>
      {code === "other" && (
        <label className="flex flex-col text-[11px] font-semibold text-[#334155] flex-1 min-w-[13rem]">
          Describe
          <input
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            placeholder="Brief clinical justification…"
            className="mt-1 h-8 rounded-md border border-[#CBD5E1] bg-white px-2.5 text-[12px] font-normal text-[#0F172A] focus:outline-none focus:border-[#0F766E]"
          />
        </label>
      )}
      <button
        type="button"
        disabled={!valid || busy}
        onClick={() => onAcknowledge(alert, code, text)}
        className="h-8 px-3.5 rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-[12px] font-semibold text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer transition-colors"
      >
        {busy ? "Saving…" : "Acknowledge"}
      </button>
    </div>
  )
}

export default function ClinicalAlertCard({
  alert,
  acks,
  busyId,
  onAcknowledge,
  onRemoveMedicine,
  readOnly,
  timestamp,
}: {
  alert: SmartRxAlert
  acks: Acknowledgements
  busyId?: string | null
  onAcknowledge: (a: SmartRxAlert, code: string, text: string) => void
  onRemoveMedicine?: (a: SmartRxAlert) => void
  readOnly?: boolean
  timestamp?: string
}) {
  const style = SEVERITY_STYLE[alert.severity] || SEVERITY_STYLE.info
  const ack = acks[alert.id]
  const reason = ack ? OVERRIDE_REASONS.find((r) => r.code === ack.reasonCode)?.label || ack.reasonCode : ""

  return (
    <li className={`rounded-lg border ${style.border} ${style.accent} ${style.bg} px-3.5 py-2.5`} data-testid={`smartrx-alert-${alert.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${style.badge}`}>
            {style.label}
          </span>
          <span className="text-[12.5px] font-bold text-[#0F172A]">{alert.title}</span>
        </div>
        {alert.drug_name && (
          <span className="rounded bg-white border border-[#E2E8F0] px-2 py-0.5 text-[11px] font-semibold text-[#334155]">
            {alert.drug_name}
          </span>
        )}
      </div>

      <p className="mt-1.5 text-[12px] leading-relaxed text-[#1E293B]">{alert.message}</p>

      {alert.recommendation && (
        <div className="mt-2 rounded-lg bg-[#EFF6FF] border border-[#BFDBFE] border-l-4 border-l-[#1D4ED8] px-3 py-1.5 text-[12px] leading-snug text-[#1E3A8A]">
          <span className="font-extrabold uppercase text-[10px] tracking-wide text-[#1D4ED8] mr-1.5">
            Recommended Action:
          </span>
          <span className="font-medium">{alert.recommendation}</span>
        </div>
      )}

      <EvidenceReference alert={alert} timestamp={timestamp} />

      {!readOnly && onRemoveMedicine && alert.drug_name && (alert.severity === "critical" || alert.severity === "warning") && (
        <button
          type="button"
          onClick={() => onRemoveMedicine(alert)}
          className="mt-2 h-7 rounded-md border border-[#CBD5E1] bg-white px-3 text-[11.5px] font-semibold text-[#334155] hover:bg-[#F8FAFC] cursor-pointer"
        >
          Remove {alert.drug_name} from the prescription
        </button>
      )}

      {alert.severity === "critical" &&
        (ack ? (
          <div className="mt-2 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] px-2.5 py-1.5 text-[11.5px] font-medium text-[#166534]" data-testid="smartrx-acknowledged">
            ✓ Acknowledged{ack.by ? ` by ${ack.by}` : ""}: {reason}
            {ack.reasonText ? ` (${ack.reasonText})` : ""}
          </div>
        ) : readOnly ? (
          <div className="mt-2 border-t border-[#FECACA] pt-1.5 text-[11.5px] text-[#64748B]">
            Preview only: critical alerts are acknowledged on the live prescription.
          </div>
        ) : (
          <AckForm alert={alert} busy={busyId === alert.id} onAcknowledge={onAcknowledge} />
        ))}
    </li>
  )
}
