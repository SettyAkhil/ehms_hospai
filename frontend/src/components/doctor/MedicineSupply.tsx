import { useEffect, useMemo, useState } from "react"
import { fetchSupplyPlans } from "../../services/smartrx"
import { planSupplyLocal, type SupplyPlan } from "../../utils/prescriptionQuantity"

interface Line { dosage?: string; frequency?: string; duration?: string }

/** The supply plan for each prescription line: from the server, or the same rules on this screen if the server cannot be reached. */
export function useSupplyPlans(lines: Line[]): SupplyPlan[] {
  const key = JSON.stringify(lines.map((l) => [l.dosage ?? "", l.frequency ?? "", l.duration ?? ""]))
  const local = useMemo(() => lines.map((l) => planSupplyLocal(l.dosage, l.frequency, l.duration)), [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const [server, setServer] = useState<{ key: string; plans: SupplyPlan[] } | null>(null)
  useEffect(() => {
    if (!lines.length) return
    let live = true
    const t = setTimeout(async () => {
      const plans = await fetchSupplyPlans(lines)
      if (live && plans) setServer({ key, plans: plans as SupplyPlan[] })
    }, 350)
    return () => { live = false; clearTimeout(t) }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return server && server.key === key ? server.plans : local
}

export const FREQUENCIES: { value: string; label: string }[] = [
  { value: "OD", label: "Once daily (OD)" },
  { value: "BD", label: "Twice daily (BD)" },
  { value: "TDS", label: "Three times daily (TDS)" },
  { value: "QID", label: "Four times daily (QID)" },
  { value: "Every 4 hours", label: "Every 4 hours" },
  { value: "Every 6 hours", label: "Every 6 hours" },
  { value: "Every 8 hours", label: "Every 8 hours" },
  { value: "Every 12 hours", label: "Every 12 hours" },
  { value: "HS", label: "At bedtime (HS)" },
  { value: "SOS", label: "Only if needed (SOS)" },
]

/** One medicine's frequency picker and its supply line: how often it is given, how many administrations, and how many units to dispense. */
export default function MedicineSupply({
  frequency,
  quantity,
  plan,
  disabled,
  onFrequency,
  onUseQuantity,
}: {
  frequency: string
  quantity: number
  plan: SupplyPlan
  disabled?: boolean
  onFrequency: (value: string) => void
  onUseQuantity: (units: number) => void
}) {
  const known = FREQUENCIES.some((f) => f.value.toLowerCase() === (frequency || "").trim().toLowerCase())
  const calc = plan.dispensingUnits
  const differs = calc !== null && calc !== quantity
  return (
    <div className="mt-1.5 space-y-1 text-[11.5px]" data-testid="medicine-supply">
      <div className="flex flex-wrap items-center gap-1.5">
        <label className="text-[10.5px] font-bold uppercase tracking-wide text-[#64748B]">Frequency</label>
        <select
          value={known ? FREQUENCIES.find((f) => f.value.toLowerCase() === frequency.trim().toLowerCase())!.value : "__typed"}
          disabled={disabled}
          onChange={(e) => e.target.value !== "__typed" && onFrequency(e.target.value)}
          className="h-7 rounded border border-[#CBD5E1] bg-white px-1.5 text-[11.5px]"
          aria-label="Frequency"
        >
          {!known && <option value="__typed">{frequency ? `As written: ${frequency}` : "Choose…"}</option>}
          {FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </select>
      </div>
      {plan.status === "needs_frequency" && <p className="rounded border border-[#FCD34D] bg-[#FFFBEB] px-2 py-1 font-semibold text-[#92400E]">⚠ The frequency is not understood. Choose one so the quantity can be worked out. It is not assumed to be once a day.</p>}
      {plan.status === "needs_duration" && <p className="rounded border border-[#FCD34D] bg-[#FFFBEB] px-2 py-1 font-semibold text-[#92400E]">⚠ No duration is written, so the quantity is not calculated.</p>}
      {plan.status === "as_needed" && <p className="rounded border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1 text-[#475569]">As needed: set the quantity yourself.</p>}
      {plan.status === "ok" && (
        <p className="text-[#334155]">
          Given <b>{plan.administrationsPerDay}×</b> a day for <b>{plan.durationDays} days</b> = <b>{plan.totalAdministrations} administrations</b>
          {plan.unitsPerDose && plan.unitsPerDose !== 1 ? ` of ${plan.unitsPerDose} unit${plan.unitsPerDose === 1 ? "" : "s"} each` : ""}.
          Dispense <b>{calc} unit{calc === 1 ? "" : "s"}</b>.
          <span className="text-[#94A3B8]"> ({plan.source === "server" ? "calculated by the server" : "calculated on this screen"})</span>
        </p>
      )}
      {plan.assumptions.filter((a) => !a.startsWith("as needed")).map((a) => <p key={a} className="text-[#92400E]">Assumed: {a}.</p>)}
      {differs && (
        <p className="flex flex-wrap items-center gap-1.5 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2 py-1 font-semibold text-[#991B1B]">
          ⚠ Quantity on the sheet is {quantity}; the calculation gives {calc}.
          {!disabled && <button type="button" onClick={() => onUseQuantity(calc!)} className="rounded border border-[#DC2626] bg-white px-2 py-0.5 font-bold cursor-pointer">Use {calc}</button>}
        </p>
      )}
    </div>
  )
}
