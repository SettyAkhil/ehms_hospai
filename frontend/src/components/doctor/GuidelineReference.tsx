import React, { useEffect, useState } from "react"
import {
  MIN_GUIDELINE_QUERY,
  searchGuidelines,
  splitHighlights,
  type GuidelineHit,
  type GuidelineOutcome,
} from "../../services/smartrx"

export interface GuidelineReferenceState {
  status: "idle" | "loading" | "ready"
  outcome?: GuidelineOutcome
}

function Snippet({ text }: { text: string }) {
  return (
    <p className="text-[12px] leading-snug text-[#1E293B]">
      {splitHighlights(text).map((part, i) => (part.hit ? <mark key={i} className="bg-[#FEF08A] px-0.5">{part.text}</mark> : <span key={i}>{part.text}</span>))}
    </p>
  )
}

function Hit({ hit }: { hit: GuidelineHit }) {
  return (
    <li className="border border-[#E2E8F0] bg-white px-3 py-2" data-testid="guideline-hit">
      <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#64748B]">
        <span className={`px-1.5 py-0.5 font-semibold ${hit.jurisdiction === "India" ? "bg-[#DCFCE7] text-[#166534]" : "bg-[#FEF3C7] text-[#92400E]"}`}>{hit.jurisdiction}</span>
        <span className="font-semibold text-[#334155]">{hit.source_name}</span>
        <span>p.{hit.page}</span>
        {hit.method === "ocr" && <span className="bg-[#FEE2E2] px-1.5 py-0.5 font-semibold text-[#991B1B]">scanned page: check the original</span>}
      </div>
      <Snippet text={hit.snippet} />
    </li>
  )
}

/** Presentational part (kept separate so it can be rendered and tested without network access). */
export function GuidelineReferenceView({ query, state, scope, onScope }: { query: string; state: GuidelineReferenceState; scope: "India" | "all"; onScope: (s: "India" | "all") => void }) {
  if (query.trim().length < MIN_GUIDELINE_QUERY) return null
  const outcome = state.outcome
  const items = outcome && outcome.kind === "ok" ? outcome.items : []
  return (
    <section className="border border-[#DDE2EC] bg-white" aria-label="Guideline reference" data-testid="guideline-reference">
      <details open>
        <summary className="cursor-pointer px-3 py-2 text-[12.5px] font-bold text-[#0F172A]">
          📖 What {scope === "India" ? "Indian guidelines" : "the guideline library"} say about “{query.trim()}”
          {state.status === "loading" && <span className="ml-2 text-[11px] font-normal text-[#1E40AF]">searching…</span>}
        </summary>
        <div className="space-y-2 border-t border-[#F1F5F9] p-3">
          <p className="text-[11px] text-[#64748B]">Passages from national treatment guidelines, for reference only. They are not a prescription or a recommendation for this patient.</p>
          {outcome?.kind === "unavailable" && <p className="text-[12px] text-[#92400E]" role="alert">The guideline library could not be searched ({outcome.message}).</p>}
          {state.status === "ready" && outcome?.kind === "ok" && items.length === 0 && (
            <p className="text-[12px] text-[#64748B]" data-testid="guideline-empty">
              No passage found in {scope === "India" ? "the Indian guidelines in the library" : "the library"}. That does not mean no guidance exists.
            </p>
          )}
          {items.length > 0 && <ul className="space-y-2">{items.map((h) => <Hit key={`${h.source_id}-${h.page}`} hit={h} />)}</ul>}
          <button type="button" onClick={() => onScope(scope === "India" ? "all" : "India")} className="cursor-pointer text-[11.5px] font-semibold text-[#1B4FD8] underline">
            {scope === "India" ? "Also search other countries' sources (they inform, they do not replace Indian guidance)" : "Back to Indian guidelines only"}
          </button>
        </div>
      </details>
    </section>
  )
}

/** Looks up what the national guidelines say about the diagnosis the doctor is writing, as they type. */
export default function GuidelineReference({ query, debounceMs = 900 }: { query: string; debounceMs?: number }) {
  const [scope, setScope] = useState<"India" | "all">("India")
  const [state, setState] = useState<GuidelineReferenceState>({ status: "idle" })
  const trimmed = query.trim()

  useEffect(() => {
    if (trimmed.length < MIN_GUIDELINE_QUERY) {
      setState({ status: "idle" })
      return
    }
    let cancelled = false
    setState((prev) => ({ ...prev, status: "loading" }))
    const timer = setTimeout(async () => {
      const outcome = await searchGuidelines(trimmed, scope)
      if (!cancelled) setState({ status: "ready", outcome })
    }, debounceMs)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [trimmed, scope, debounceMs])

  return <GuidelineReferenceView query={query} state={state} scope={scope} onScope={setScope} />
}
