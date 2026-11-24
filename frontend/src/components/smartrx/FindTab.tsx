import React, { useState } from "react"
import { findPassages, getPassage, type Passage } from "../../services/smartrxAdmin"
import type { GuidelineHit } from "../../services/smartrx"
import { Badge, Button, Card, Highlighted, Notice, inputCls, jurisdictionTone } from "./ui"

export interface CitationDraft { source_id: string; source_page: string; source_quote: string }

/** The first contiguous piece of a snippet, without its match markers: usually an exact run of the page's own words. */
export function quoteFromSnippet(snippet: string): string {
  return (snippet.split(" ... ")[0] || "").replace(/\[\[|\]\]/g, "").trim()
}

/** Where `needle` sits in `text`, ignoring differences in whitespace and case (a quote copied from a PDF breaks lines differently). */
export function locateQuote(text: string, needle: string): [number, number] | null {
  const words = needle.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  if (!words.length) return null
  const m = new RegExp(words.join("\\s+"), "i").exec(text)
  return m ? [m.index, m.index + m[0].length] : null
}

export function PassageViewer({ source_id, page, highlight, onClose }: { source_id: string; page: string; highlight?: string; onClose: () => void }) {
  const [state, setState] = useState<{ loading: boolean; data?: Passage; error?: string }>({ loading: true })
  React.useEffect(() => {
    let cancelled = false
    getPassage(source_id, page).then((r) => !cancelled && setState(r.ok ? { loading: false, data: r.data } : { loading: false, error: r.message }))
    return () => { cancelled = true }
  }, [source_id, page])
  const text = state.data?.text || ""
  const found = highlight ? locateQuote(text, highlight) : null
  return (
    <div className="mt-2 border border-[#CBD5E1] bg-[#F8FAFC] p-3" data-testid="passage-viewer">
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[12px] font-bold text-[#0F172A]">{source_id}, page {page}{state.data && <> · {state.data.source_name}</>}</span>
        <Button onClick={onClose}>Close</Button>
      </div>
      {state.loading && <p className="text-[12px] text-[#64748B]">Loading the page…</p>}
      {state.error && <Notice tone="bad">{state.error}</Notice>}
      {state.data && (
        <>
          {!state.data.verifiable && <Notice tone="caution">This page comes from OCR or from a file that does not match its registered hash: it can be read here but cannot support a verified citation.</Notice>}
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap text-[12px] leading-snug text-[#1E293B]" data-testid="passage-text">
            {found ? (
              <>
                {text.slice(0, found[0])}
                <mark className="bg-[#FEF08A]" data-testid="passage-quote">{text.slice(found[0], found[1])}</mark>
                {text.slice(found[1])}
              </>
            ) : text}
          </pre>
          {highlight && !found && <p className="mt-1 text-[11px] text-[#92400E]">The quoted words were not found on this page.</p>}
          {state.data.truncated && <p className="text-[11px] text-[#64748B]">Only the start of this page is shown.</p>}
        </>
      )}
    </div>
  )
}

export default function FindTab({ onUse }: { onUse: (draft: CitationDraft) => void }) {
  const [q, setQ] = useState("")
  const [scope, setScope] = useState<"India" | "all">("India")
  const [excludeOcr, setExcludeOcr] = useState(false)
  const [state, setState] = useState<{ loading: boolean; items?: GuidelineHit[]; error?: string; searched?: string }>({ loading: false })
  const [open, setOpen] = useState<string | null>(null)

  const run = async () => {
    if (q.trim().length < 3) return
    setState({ loading: true })
    setOpen(null)
    const r = await findPassages(q.trim(), scope, excludeOcr)
    setState(r.ok ? { loading: false, items: r.data.items, searched: q.trim() } : { loading: false, error: r.message })
  }

  return (
    <div className="space-y-3">
      <Card title="Find a passage in the guidelines">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[18rem] flex-1">
            <input className={inputCls} value={q} placeholder="e.g. metformin renal impairment, penicillin allergy, dengue platelet" onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void run() }} aria-label="Search the guidelines" />
          </div>
          <select className="h-8 border border-[#CBD5E1] bg-white px-2 text-[12.5px]" value={scope} onChange={(e) => setScope(e.target.value as "India" | "all")} aria-label="Sources">
            <option value="India">Indian sources only</option>
            <option value="all">All countries</option>
          </select>
          <label className="flex items-center gap-1 text-[12px] text-[#334155]"><input type="checkbox" checked={excludeOcr} onChange={(e) => setExcludeOcr(e.target.checked)} />Hide scanned (OCR) pages</label>
          <Button kind="primary" onClick={run} disabled={state.loading || q.trim().length < 3}>{state.loading ? "Searching…" : "Search"}</Button>
        </div>
        <p className="mt-2 text-[11px] text-[#64748B]">Supports "quoted phrases", <i>or</i>, and -excluded words. Treatment rules must cite an Indian source; other countries' sources can inform dose limits, interactions and pregnancy rules only.</p>
      </Card>

      {state.error && <Notice tone="bad">{state.error}</Notice>}
      {state.items && state.items.length === 0 && <Notice tone="caution" testId="find-empty">Nothing found for “{state.searched}” in {scope === "India" ? "the Indian sources" : "the library"}. Try other words{scope === "India" ? ", or search all countries" : ""}.</Notice>}
      <ul className="space-y-2">
        {state.items?.map((h) => {
          const key = `${h.source_id}-${h.page}`
          return (
            <li key={key} className="border border-[#DDE2EC] bg-white px-4 py-3" data-testid="find-hit">
              <div className="mb-1 flex flex-wrap items-center gap-1.5">
                <Badge tone={jurisdictionTone(h.jurisdiction)}>{h.jurisdiction}</Badge>
                <span className="text-[12px] font-bold text-[#0F172A]">{h.source_name}</span>
                <span className="text-[11.5px] text-[#64748B]">{h.source_id} · page {h.page}</span>
                {h.method === "ocr" && <Badge tone="bad">scanned (OCR)</Badge>}
                {!h.verifiable && h.method !== "ocr" && <Badge tone="bad">file hash differs</Badge>}
              </div>
              <p className="text-[12.5px] leading-snug text-[#1E293B]"><Highlighted text={h.snippet} /></p>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button onClick={() => setOpen(open === key ? null : key)}>{open === key ? "Hide page" : "Read the page"}</Button>
                <Button kind="primary" disabled={!h.verifiable} title={h.verifiable ? "Start a rule from this passage" : "OCR or altered files cannot support a verified citation"}
                  onClick={() => onUse({ source_id: h.source_id, source_page: h.page, source_quote: quoteFromSnippet(h.snippet) })}>Use in a rule</Button>
              </div>
              {open === key && <PassageViewer source_id={h.source_id} page={h.page} onClose={() => setOpen(null)} />}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
