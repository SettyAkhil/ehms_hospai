import React, { useEffect, useState } from "react"
import {
  MIN_GUIDELINE_QUERY,
  ROLE_LABELS,
  ROLE_ORDER,
  TREATMENT_DISCLAIMER,
  fetchTreatmentOptions,
  type TreatmentOption,
  type TreatmentOutcome,
  type TreatmentRole,
} from "../../services/smartrx"

export interface TreatmentOptionsState {
  status: "idle" | "loading" | "ready"
  outcome?: TreatmentOutcome
}

const ROLE_STYLE: Record<TreatmentRole, string> = {
  first_line: "bg-[#DCFCE7] text-[#166534]",
  alternative: "bg-[#DBEAFE] text-[#1E40AF]",
  adjunct: "bg-[#E2E8F0] text-[#334155]",
  avoid: "bg-[#FEE2E2] text-[#991B1B]",
}

const POPULATION: Record<TreatmentOption["applies_to"], string> = { any: "", adult: "adults", child: "children" }

function Option({ option }: { option: TreatmentOption }) {
  return (
    <li className="border border-[#E2E8F0] bg-white px-3 py-2" data-testid="treatment-option">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13px] font-bold text-[#0F172A]">{option.drug}</span>
        {POPULATION[option.applies_to] && <span className="bg-[#F1F5F9] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#475569]">{POPULATION[option.applies_to]}</span>}
        {option.provenance === "verified" && <span className="bg-[#DCFCE7] px-1.5 py-0.5 text-[10.5px] font-semibold text-[#166534]">Guideline-verified</span>}
      </div>
      {option.note && <p className="mt-0.5 text-[12px] leading-snug text-[#1E293B]">{option.note}</p>}
      <p className="mt-0.5 text-[10.5px] text-[#64748B]">
        {option.source_name || option.source_id}, p.{option.source_page} · listed for “{option.diagnosis}”
      </p>
    </li>
  )
}

/** Presentational part (rendered and tested without network access). It only displays; nothing here can add a medicine to a prescription. */
export function TreatmentOptionsView({ query, state }: { query: string; state: TreatmentOptionsState }) {
  if (query.trim().length < MIN_GUIDELINE_QUERY) return null
  const outcome = state.outcome
  const items = outcome && outcome.kind === "ok" ? outcome.items : []
  if (state.status === "idle" || (state.status === "loading" && !outcome)) return null
  if (outcome?.kind === "ok" && items.length === 0) {
    return (
      <p className="border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[11.5px] text-[#64748B]" data-testid="treatment-none">
        No approved national-guideline medicine listing for “{query.trim()}” yet. That does not mean no guidance exists: see the passages below.
      </p>
    )
  }
  return (
    <section className="border border-[#DDE2EC] bg-white" aria-label="Medicines listed in national guidelines" data-testid="treatment-options">
      <details open>
        <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-bold text-[#0F172A]">
          💊 Medicines national guidelines list for “{query.trim()}”
          {state.status === "loading" && <span className="ml-2 text-[11px] font-normal text-[#1E40AF]">updating…</span>}
        </summary>
        <div className="space-y-3 border-t border-[#F1F5F9] p-3">
          <p className="text-[11px] text-[#64748B]">{outcome?.kind === "ok" ? outcome.disclaimer : TREATMENT_DISCLAIMER}</p>
          {outcome?.kind === "unavailable" && <p className="text-[12px] text-[#92400E]" role="alert">The treatment listings could not be loaded ({outcome.message}).</p>}
          {ROLE_ORDER.map((role) => {
            const group = items.filter((o) => o.role === role)
            if (!group.length) return null
            return (
              <div key={role} data-testid={`treatment-group-${role}`}>
                <span className={`mb-1 inline-block px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wide ${ROLE_STYLE[role]}`}>{ROLE_LABELS[role]}</span>
                <ul className="space-y-1.5">{group.map((o) => <Option key={`${o.diagnosis}-${o.drug}-${o.role}`} option={o} />)}</ul>
              </div>
            )
          })}
        </div>
      </details>
    </section>
  )
}

/** Looks up the medicines national guidelines list for the diagnosis the doctor is writing. */
export default function TreatmentOptions({ query, debounceMs = 900 }: { query: string; debounceMs?: number }) {
  const [state, setState] = useState<TreatmentOptionsState>({ status: "idle" })
  const trimmed = query.trim()

  useEffect(() => {
    if (trimmed.length < MIN_GUIDELINE_QUERY) {
      setState({ status: "idle" })
      return
    }
    let cancelled = false
    setState((prev) => ({ ...prev, status: "loading" }))
    const timer = setTimeout(async () => {
      const outcome = await fetchTreatmentOptions(trimmed)
      if (!cancelled) setState({ status: "ready", outcome })
    }, debounceMs)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trimmed, debounceMs])

  return <TreatmentOptionsView query={query} state={state} />
}
