import React, { useState } from "react"
import { ChevronDown, ChevronRight } from "lucide-react"
import type { SmartRxAiItemReview, SmartRxAlert, SmartRxResult } from "../../../services/smartrx"
import type { MedicationDisplayMeta } from "./assessmentModel"
import EvidenceReference from "./EvidenceReference"

type ItemResult = NonNullable<SmartRxResult["items"]>[number]

export default function MedicationAnalysisCard({
  item,
  meta,
  aiMatch,
  itemAlerts,
  diagnosis,
}: {
  item: ItemResult
  meta?: MedicationDisplayMeta
  aiMatch?: SmartRxAiItemReview
  itemAlerts: SmartRxAlert[]
  diagnosis?: string
}) {
  const det = item.assessment
  const rawVerdict =
    det?.verdict === "not_covered" && aiMatch?.verdict !== "avoid" && aiMatch?.verdict !== "caution"
      ? "not_covered"
      : det?.verdict === "critical" || aiMatch?.verdict === "avoid"
        ? "critical"
        : det?.verdict === "caution" || aiMatch?.verdict === "caution"
          ? "caution"
          : det?.verdict === "recommended" || aiMatch?.verdict === "recommended"
            ? "recommended"
            : det?.verdict === "okay" || aiMatch?.verdict === "okay"
              ? "okay"
              : "unmapped"

  const [expanded, setExpanded] = useState(rawVerdict === "critical" || rawVerdict === "caution")

  const cardStyle =
    rawVerdict === "critical"
      ? "border-[#FCA5A5] bg-[#FEF2F2]"
      : rawVerdict === "caution"
        ? "border-[#FCD34D] bg-[#FFFBEB]"
        : rawVerdict === "recommended" || rawVerdict === "okay"
          ? "border-[#BBF7D0] bg-[#F0FDF4]"
          : rawVerdict === "not_covered"
            ? "border-[#FCD34D] bg-[#FFFBEB]"
            : "border-[#E2E8F0] bg-white"

  const badgeStyle =
    rawVerdict === "critical"
      ? "bg-[#DC2626] text-white"
      : rawVerdict === "caution"
        ? "bg-[#D97706] text-white"
        : rawVerdict === "recommended" || rawVerdict === "okay"
          ? "bg-[#15803D] text-white"
          : rawVerdict === "not_covered"
            ? "bg-[#B45309] text-white"
            : "bg-[#64748B] text-white"

  const badgeText =
    rawVerdict === "critical"
      ? "✕ High Risk / Avoid"
      : rawVerdict === "caution"
        ? "⚠ Warning"
        : rawVerdict === "recommended"
          ? "✓ Passed · Recommended"
          : rawVerdict === "okay"
            ? det?.label?.startsWith("No alerts")
              ? "No alerts · partly checked"
              : "✓ Passed / Safe"
            : rawVerdict === "not_covered"
              ? item.statuses?.rule_execution_status === "PATIENT_DATA_REQUIRED"
                ? "Pending patient data"
                : item.statuses
                  ? "Approved rule unavailable"
                  : "No rule on file · verify"
              : item.statuses
                ? "Identity not mapped"
                : "Insufficient data"

  const headline = aiMatch?.treats_condition || item.statuses?.status_explanation || det?.message
  const alertNote = aiMatch?.alert || itemAlerts[0]?.message
  const suggestion =
    aiMatch?.suggestion ||
    itemAlerts[0]?.recommendation ||
    (rawVerdict === "not_covered"
      ? `Drug identity resolved${item.generic ? ` (${item.generic})` : ""}. No approved executable rule fired; confirm dosing${diagnosis?.trim() ? ` for ${diagnosis.trim()}` : ""} and check renal/hepatic status.`
      : det?.suggestion)

  const genericDisplay = item.generic || (item.ingredients?.length ? item.ingredients.join(" + ") : null)
  const doseChips = [
    meta?.strength || item.strengths?.join(" / "),
    meta?.dosage,
    meta?.frequency,
    meta?.route || item.route_hint,
    meta?.duration,
  ].filter(Boolean)

  return (
    <li className={`rounded-lg border ${cardStyle} px-3 py-2 text-[12px]`}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex flex-wrap items-center justify-between gap-2 text-left cursor-pointer"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {expanded ? <ChevronDown className="h-3.5 w-3.5 text-[#475569] flex-shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 text-[#475569] flex-shrink-0" />}
          <span className="font-bold text-[#0F172A] truncate">
            {item.input}
            {genericDisplay && genericDisplay.toLowerCase() !== item.input.toLowerCase() ? (
              <span className="font-normal text-[#475569]"> ({genericDisplay})</span>
            ) : null}
          </span>
          {item.statuses?.medicine_identity_status && (
            <span className="rounded bg-white/90 border border-[#CBD5E1] px-1.5 py-0.2 text-[10px] font-semibold text-[#334155]">
              {item.statuses.medicine_identity_status === "IDENTIFIED"
                ? "Verified ID"
                : item.statuses.medicine_identity_status === "AMBIGUOUS"
                  ? "Ambiguous ID"
                  : "Unmapped ID"}
            </span>
          )}
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${badgeStyle}`}>
          {badgeText}
        </span>
      </button>

      {doseChips.length > 0 && (
        <div className="mt-1.5 pl-5 flex flex-wrap gap-1.5 text-[10.5px] text-[#475569]">
          {doseChips.map((chip, idx) => (
            <span key={idx} className="rounded bg-white/80 border border-[#E2E8F0] px-1.5 py-0.5 font-medium">
              {chip}
            </span>
          ))}
        </div>
      )}

      {expanded && (
        <div className="mt-2 pl-5 space-y-2 border-t border-[#E2E8F0]/70 pt-2">
          {/* 1. Clinical Assessment */}
          {headline && (
            <div className="text-[#1E293B] leading-snug">
              <span className="font-bold text-[10.5px] uppercase tracking-wider text-[#475569] block">Clinical Assessment</span>
              {headline}
            </div>
          )}

          {/* 2. Safety Checks (Layer B Approved Rules) */}
          <div className="text-[#1E293B] leading-snug">
            <span className="font-bold text-[10.5px] uppercase tracking-wider text-[#475569] block">Safety Checks</span>
            {alertNote ? (
              <p className="text-[#991B1B] font-medium">
                <span className="font-bold">Detected Issue: </span>
                {alertNote}
              </p>
            ) : item.rule_coverage?.checked?.length ? (
              <p className="text-[#166534]">
                Approved rules checked: {item.rule_coverage.checked.join(", ")}.
              </p>
            ) : (
              <p className="text-[#64748B]">Approved executable safety rule unavailable for this formulation.</p>
            )}
          </div>

          {/* 3. Medical Reference Knowledge & Limitations */}
          {item.statuses && (
            <div className="space-y-1">
              <span className="font-bold text-[10.5px] uppercase tracking-wider text-[#475569] block">
                Medical Reference &amp; Knowledge Limitations
              </span>
              <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                <span className="rounded bg-white border border-[#E2E8F0] px-1.5 py-0.5 text-[#334155]">
                  Knowledge: <strong>{item.statuses.clinical_knowledge_status.replace(/_/g, " ")}</strong>
                </span>
                <span className="rounded bg-white border border-[#E2E8F0] px-1.5 py-0.5 text-[#334155]">
                  Rule Execution: <strong>{item.statuses.rule_execution_status.replace(/_/g, " ")}</strong>
                </span>
                <span className="rounded bg-white border border-[#E2E8F0] px-1.5 py-0.5 text-[#334155]">
                  Patient Facts: <strong>{item.statuses.patient_fact_status.replace(/_/g, " ")}</strong>
                </span>
              </div>
              {item.rule_coverage?.no_rule_for?.length ? (
                <p className="text-[11px] text-[#64748B]">
                  Not covered by approved rules: {item.rule_coverage.no_rule_for.join(", ")}.
                </p>
              ) : null}
            </div>
          )}

          {/* 4. Clinician Action / Suggestion */}
          {suggestion && (
            <div className="rounded-md bg-[#EFF6FF] border border-[#BFDBFE] border-l-4 border-l-[#1D4ED8] px-2.5 py-1.5 text-[#1E3A8A] leading-snug">
              <span className="font-extrabold text-[10px] uppercase tracking-wide text-[#1D4ED8] mr-1">
                Action:
              </span>
              <span className="font-medium">{suggestion}</span>
            </div>
          )}

          {/* 5. Evidence */}
          {itemAlerts[0] && <EvidenceReference alert={itemAlerts[0]} />}
        </div>
      )}
    </li>
  )
}
