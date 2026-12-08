import React, { useEffect, useMemo, useState } from "react"
import { KIND_LABELS, getSchema, listSources, submitRule, verifyQuote, type RuleKind, type SourceInfo } from "../../services/smartrxAdmin"
import { Badge, Button, Card, Field, Notice, humanize, inputCls, jurisdictionTone, useCall } from "./ui"
import { PassageViewer, type CitationDraft } from "./FindTab"

const LONG = new Set(["message", "recommendation", "note", "mechanism", "restricted_to"])
const HINTS: Record<string, string> = {
  diagnosis: "The condition as the guideline names it, e.g. Uncomplicated falciparum malaria", keywords: "Other ways a doctor may write it, separated by ; (e.g. P. falciparum; malaria)", icd10: "Optional ICD-10 code, e.g. B50",
  role: "What the guideline says about this medicine for this diagnosis: do not guess, read the page", condition: "Which liver status the guideline says this applies to",
  drug: "Generic (INN) name, e.g. paracetamol", drug_name: "Generic (INN) name", a: "Drug name, or a class code such as NSAID", b: "Drug name, or a class code",
  target: "Drug name, or a class code", parameter: "What the rule tests: eGFR, pregnancy status, serum potassium, classification, duration, route, dosage form",
  threshold: "The value from the guideline, e.g. 30", max_daily_mg: "Milligrams per day", max_single_mg: "Milligrams per dose", max_mg_per_kg_day: "mg per kg per day",
  max_doses_per_week: "Doses per week (e.g. 1 for a weekly drug)", requires_justification: "True or False",
  trigger: "Causative drug or class code (e.g. amlodipine)", cascade: "Drug or class prescribed to treat the side effect (e.g. furosemide)",
  adverse_effect: "Side effect being treated (e.g. pedal edema)", condition_name: "Human-readable condition name (e.g. G6PD deficiency)",
}

export default function SubmitTab({ draft, onSubmitted }: { draft: CitationDraft | null; onSubmitted: () => void }) {
  const schema = useCall(getSchema)
  const sources = useCall(() => listSources(""))
  const [kind, setKind] = useState<RuleKind>("dose_limit")
  const [fields, setFields] = useState<Record<string, string>>({})
  const [citation, setCitation] = useState<CitationDraft>({ source_id: "", source_page: "", source_quote: "" })
  const [check, setCheck] = useState<{ ok: boolean; reason: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; id?: number; problems?: string[]; message?: string } | null>(null)
  const [reading, setReading] = useState(false)

  useEffect(() => {
    if (!draft) return
    setCitation({ source_id: draft.source_id, source_page: draft.source_page, source_quote: draft.source_quote })
    if (draft.kind) { setKind(draft.kind); setFields(draft.fields || {}) }
    setCheck(null)
    setResult(null)
  }, [draft])
  const spec = schema.data?.[kind]
  const grouped = useMemo(() => {
    const items = sources.data?.items || []
    return [...items].sort((a, b) => (a.jurisdiction === "India" ? 0 : 1) - (b.jurisdiction === "India" ? 0 : 1))
  }, [sources.data])
  const chosen: SourceInfo | undefined = grouped.find((s) => s.source_id === citation.source_id)
  const set = (k: string, v: string) => setFields((f) => ({ ...f, [k]: v }))

  if (schema.loading || sources.loading) return <p className="text-[12px] text-[#64748B]">Loading the form…</p>
  if (schema.error || !spec) return <Notice tone="bad">The rule form could not be loaded ({schema.error}).</Notice>

  const runCheck = async () => {
    const r = await verifyQuote(citation.source_id, citation.source_page, citation.source_quote)
    setCheck(r.ok ? r.data : { ok: false, reason: r.message })
  }
  const submit = async () => {
    setBusy(true)
    setResult(null)
    const r = await submitRule(kind, fields, citation)
    setBusy(false)
    if (r.ok) {
      setResult({ ok: true, id: r.data.id })
      setFields({})
      setCheck(null)
      onSubmitted()
    } else setResult({ ok: false, problems: r.problems, message: r.message })
  }
  const missing = spec.required.filter((k) => !(fields[k] || "").trim())
  const citationReady = citation.source_id && citation.source_page.trim() && citation.source_quote.trim().length >= 25
  const indiaOnlyWrong = spec.india_only && chosen && chosen.jurisdiction !== "India"

  return (
    <div className="space-y-3">
      <Card title="1. What does the guideline say?">
        <div className="grid gap-3 md:grid-cols-2">
          <Field label="Kind of rule" required>
            <select className={inputCls} value={kind} onChange={(e) => { setKind(e.target.value as RuleKind); setFields({}); setResult(null) }} aria-label="Kind of rule">
              {(Object.keys(KIND_LABELS) as RuleKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
            </select>
          </Field>
          <div className="flex items-end">{spec.india_only && <Notice tone="caution">Treatment content: it must cite an <b>Indian</b> source.</Notice>}</div>
          {spec.fields.map((f) => (
            <Field key={f} label={humanize(f)} required={spec.required.includes(f)} hint={HINTS[f]}>
              {spec.enums[f] ? (
                <select className={inputCls} value={fields[f] || ""} onChange={(e) => set(f, e.target.value)} aria-label={humanize(f)}>
                  <option value="">Choose…</option>
                  {spec.enums[f].map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : LONG.has(f) ? (
                <textarea className="min-h-[56px] border border-[#CBD5E1] bg-white px-2 py-1 text-[12.5px]" value={fields[f] || ""} onChange={(e) => set(f, e.target.value)} aria-label={humanize(f)} />
              ) : (
                <input className={inputCls} value={fields[f] || ""} inputMode={spec.numeric.includes(f) ? "decimal" : undefined} onChange={(e) => set(f, e.target.value)} aria-label={humanize(f)} />
              )}
            </Field>
          ))}
        </div>
      </Card>

      <Card title="2. Where does it say that?" aside={<span className="text-[11px] text-[#64748B]">The quote is checked against the indexed page</span>}>
        <div className="grid gap-3 md:grid-cols-[2fr_1fr]">
          <Field label="Guideline" required>
            <select className={inputCls} value={citation.source_id} onChange={(e) => { setCitation({ ...citation, source_id: e.target.value }); setCheck(null) }} aria-label="Guideline">
              <option value="">Choose a guideline…</option>
              {grouped.map((s) => <option key={s.source_id} value={s.source_id}>{s.jurisdiction} · {s.source_id} · {s.source_name.slice(0, 80)}{s.citable ? "" : " (not citable)"}</option>)}
            </select>
          </Field>
          <Field label="Page" required hint="Page number as printed in the index">
            <input className={inputCls} value={citation.source_page} onChange={(e) => { setCitation({ ...citation, source_page: e.target.value }); setCheck(null) }} aria-label="Page" />
          </Field>
        </div>
        {chosen && <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11.5px]"><Badge tone={jurisdictionTone(chosen.jurisdiction)}>{chosen.jurisdiction}</Badge><span className="text-[#64748B]">{chosen.pages} pages indexed · {chosen.ocr_pages} scanned</span></div>}
        {indiaOnlyWrong && <div className="mt-2"><Notice tone="bad">This kind of rule cannot cite a {chosen!.jurisdiction} source. Choose an Indian guideline.</Notice></div>}
        <div className="mt-3">
          <Field label="Exact words from the page" required hint="Copy the sentence unchanged: numbers and units must match exactly (at least 25 characters).">
            <textarea className="min-h-[84px] border border-[#CBD5E1] bg-white px-2 py-1 text-[12.5px]" value={citation.source_quote} onChange={(e) => { setCitation({ ...citation, source_quote: e.target.value }); setCheck(null) }} aria-label="Exact words from the page" />
          </Field>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button onClick={runCheck} disabled={!citationReady}>Check the quote</Button>
          <Button onClick={() => setReading(!reading)} disabled={!citation.source_id || !citation.source_page.trim()}>{reading ? "Hide the page" : "Read the page"}</Button>
          {check && (check.ok ? <Badge tone="good">✓ The quote is on this page</Badge> : <span className="text-[12px] text-[#B91C1C]" role="alert" data-testid="quote-problem">{check.reason}</span>)}
        </div>
        {reading && <PassageViewer source_id={citation.source_id} page={citation.source_page.trim()} highlight={citation.source_quote} onClose={() => setReading(false)} />}
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button kind="primary" onClick={submit} disabled={busy || missing.length > 0 || !citationReady || !!indiaOnlyWrong}>{busy ? "Submitting…" : "Submit for approval"}</Button>
        {missing.length > 0 && <span className="text-[11.5px] text-[#92400E]">Still needed: {missing.map(humanize).join(", ")}</span>}
        <span className="text-[11.5px] text-[#64748B]">A different person must approve it before it affects any prescription.</span>
      </div>
      {result?.ok && <Notice tone="good" testId="submit-ok">Submitted (#{result.id}). It is waiting for approval and has no effect on prescriptions yet.</Notice>}
      {result && !result.ok && (
        <Notice tone="bad" testId="submit-problems">
          <b>Not submitted.</b>
          <ul className="mt-1 list-disc pl-5">{(result.problems?.length ? result.problems : [result.message || "The request failed."]).map((p) => <li key={p}>{p}</li>)}</ul>
        </Notice>
      )}
    </div>
  )
}
