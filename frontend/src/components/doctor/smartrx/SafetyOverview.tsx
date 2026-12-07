import React from "react"

export default function SafetyOverview({
  highRisk,
  warnings,
  informational,
  passed,
  totalMedicines,
}: {
  highRisk: number
  warnings: number
  informational: number
  passed: number
  totalMedicines: number
}) {
  const cells = [
    {
      label: "High Risk",
      count: highRisk,
      box: highRisk ? "border-[#FCA5A5] bg-[#FEF2F2]" : "border-[#E2E8F0] bg-[#F8FAFC]",
      num: highRisk ? "text-[#DC2626]" : "text-[#64748B]",
    },
    {
      label: "Warnings",
      count: warnings,
      box: warnings ? "border-[#FDE68A] bg-[#FFFBEB]" : "border-[#E2E8F0] bg-[#F8FAFC]",
      num: warnings ? "text-[#D97706]" : "text-[#64748B]",
    },
    {
      label: "Info",
      count: informational,
      box: informational ? "border-[#BFDBFE] bg-[#EFF6FF]" : "border-[#E2E8F0] bg-[#F8FAFC]",
      num: informational ? "text-[#1D4ED8]" : "text-[#64748B]",
    },
    {
      label: "Passed",
      count: passed,
      box: passed ? "border-[#BBF7D0] bg-[#F0FDF4]" : "border-[#E2E8F0] bg-[#F8FAFC]",
      num: passed ? "text-[#15803D]" : "text-[#64748B]",
    },
    {
      label: "Medicines",
      count: totalMedicines,
      box: "border-[#CBD5E1] bg-white",
      num: "text-[#0F172A]",
    },
  ]

  return (
    <section aria-label="Prescription safety overview">
      <div className="grid grid-cols-5 gap-1.5 text-center">
        {cells.map((c) => (
          <div key={c.label} className={`rounded-lg border px-1.5 py-1.5 ${c.box}`}>
            <div className={`text-[14px] font-extrabold leading-tight ${c.num}`}>{c.count}</div>
            <div className="text-[9.5px] font-semibold uppercase tracking-wide text-[#475569]">{c.label}</div>
          </div>
        ))}
      </div>
    </section>
  )
}
