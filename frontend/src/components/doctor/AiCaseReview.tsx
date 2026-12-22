import { useMemo, useState } from "react"
import ReviewProgress from "./ReviewProgress"
import { buildNarrative } from "../../lib/reviewNarrative"
import { symptomsNamed } from "../../lib/clinicalNote"
import { formatAnswer, type AnswerValue } from "../../lib/aiQuestionAnswer"
import { buildTurn, type TranscriptTurn } from "../../lib/medicalVoiceAI"
import {
  buildCaseReviewRequest,
  recordReviewDecision,
  requestCaseReview,
  type Assessment,
  type CaseReview,
  type CaseReviewInput,
  type DatasetFact,
  type ReviewDecision,
  type ReviewQuestion,
  type ReviewStage,
} from "../../services/smartrx"

const MARKS: Record<string, string> = {
  danger: "bg-[#FEE2E2] text-[#991B1B]",
  caution: "bg-[#FEF3C7] text-[#92400E]",
  good: "bg-[#D1FAE5] text-[#065F46]",
  key: "bg-[#E0E7FF] text-[#3730A3]",
}

const SEVERITY_STYLE: Record<string, string> = {
  important: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]",
  watch: "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]",
  info: "bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]",
}

/** "Insufficient evidence" is deliberately grey: it is a gap in what is known, not a pass. */
const ASSESSMENT: Record<Assessment, { label: string; style: string }> = {
  appropriate_within_scope: { label: "Appropriate within the reviewed scope", style: "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]" },
  conditionally_appropriate: { label: "Conditionally appropriate", style: "bg-[#F0FDFA] text-[#0F766E] border-[#99F6E4]" },
  requires_review: { label: "Requires review", style: "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]" },
  high_risk: { label: "High risk", style: "bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]" },
  insufficient_evidence: { label: "Insufficient evidence (not a pass)", style: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]" },
}

const DECISIONS: { value: ReviewDecision; label: string }[] = [
  { value: "acknowledged", label: "I have read this" },
  { value: "accepted_suggestion", label: "I accepted a suggestion" },
  { value: "modified_prescription", label: "I changed the prescription" },
  { value: "dismissed", label: "Not relevant here" },
]

/**
 * "Review with AI". Asked for by the doctor, never automatic, and advisory: it cannot clear, block or change a prescription.
 * The rules engine's findings are computed by the server and shown first. What the AI adds is shown only as far as the SmartRx dataset
 * supports it; the rest is labelled as the AI's own view. Praise appears only where an approved guideline entry backs it.
 */
export default function AiCaseReview({
  input,
  turns,
  onTurns,
}: {
  input: CaseReviewInput | null
  turns: TranscriptTurn[]
  onTurns: (turns: TranscriptTurn[], durationSeconds?: number) => void
}) {
  const [review, setReview] = useState<CaseReview | null>(null)
  const [loading, setLoading] = useState(false)
  const [stages, setStages] = useState<ReviewStage[]>([])
  const [askedFor, setAskedFor] = useState("")
  const [answered, setAnswered] = useState<string[]>([])
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [decision, setDecision] = useState<ReviewDecision | null>(null)
  const [decisionError, setDecisionError] = useState(false)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<"overview" | "medicines" | "questions" | "evidence" | "decision">("overview")
  const signature = useMemo(() => (input ? JSON.stringify(buildCaseReviewRequest(input)) : ""), [input])
  const hasMedicines = !!input && input.medicines.some((m) => (m.name || "").trim())
  if (!input || !hasMedicines) return null

  const run = async () => {
    setLoading(true)
    setStages([])
    setAnswered([])
    setDecision(null)
    setDecisionError(false)
    const asked = signature
    const result = await requestCaseReview(input, { onStages: setStages })
    setReview(result)
    setOpen(true)
    setTab("overview")
    setAskedFor(asked)
    setLoading(false)
  }

  const stale = !!review && askedFor !== signature
  const evidence = review?.evidence ?? {}
  const det = review?.deterministic
  const critical = (det?.alerts ?? []).filter((a) => a.severity === "critical")
  const others = (det?.alerts ?? []).filter((a) => a.severity !== "critical")

  const answer = (question: ReviewQuestion, value: AnswerValue) => {
    const reply = formatAnswer(question, value)
    if (!reply) return
    const term = symptomsNamed(question.symptom)[0] ?? question.symptom.replace(/^./, (c) => c.toUpperCase())
    const last = turns.length ? turns[turns.length - 1].atMs : 0
    const asked = buildTurn(question.text, { atMs: last + 1, forcedSpeaker: "doctor" })
    const said = buildTurn(reply, { atMs: last + 2, forcedSpeaker: "patient" })
    if (!asked || !said) return
    setAnswered((prev) => [...prev, question.symptom.toLowerCase()])
    onTurns([...turns, { ...asked, asks: [term] }, said])
  }

  const decide = async (value: ReviewDecision) => {
    if (!review?.session_id) return
    const ok = await recordReviewDecision(review.session_id, value)
    setDecisionError(!ok)
    if (ok) setDecision(value)
  }

  const chip = (id: string, label: string) => {
    const fact: DatasetFact | undefined = evidence[id]
    if (!fact) return null
    return (
      <span
        key={`${label}-${id}`}
        title={`${fact.text}${fact.source ? ` (${fact.source})` : ""}`}
        className={`ml-1 inline-block text-[10px] font-semibold border px-1.5 py-0.5 rounded ${fact.status === "approved" ? "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]" : "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]"}`}
      >
        {label}: {fact.kind.replace(/_/g, " ")}
        {fact.status === "reference_passage" ? " (guideline text)" : fact.status !== "approved" ? " (draft)" : ""}
        {fact.source_version ? ` · ${fact.source_version}` : ""}
      </span>
    )
  }
  const heading = (text: string) => <span className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">{text}</span>
  const openQuestions = (review?.questions ?? []).filter((q) => !answered.includes(q.symptom.toLowerCase()))

  const questionInput = (q: ReviewQuestion) => {
    const key = q.symptom
    const type = q.answer_type ?? "yes_no"
    const unknown = (
      <button type="button" onClick={() => answer(q, { kind: "unknown" })} className="h-7 px-3 rounded-md border border-[#CBD5E1] bg-white text-[12px] font-bold text-[#475569] cursor-pointer">
        Not known
      </button>
    )
    if (type === "yes_no") {
      return (
        <span className="inline-flex gap-1.5">
          <button type="button" onClick={() => answer(q, { kind: "yes" })} className="h-7 px-3 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] text-[12px] font-bold text-[#B91C1C] cursor-pointer">Yes</button>
          <button type="button" onClick={() => answer(q, { kind: "no" })} className="h-7 px-3 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] text-[12px] font-bold text-[#15803D] cursor-pointer">No</button>
          {unknown}
        </span>
      )
    }
    if (type === "choice" && q.choices?.length) {
      return (
        <span className="inline-flex flex-wrap gap-1.5">
          {q.choices.map((choice) => (
            <button key={choice} type="button" onClick={() => answer(q, { kind: "value", value: choice })} className="h-7 px-3 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] text-[12px] font-bold text-[#1D4ED8] cursor-pointer">{choice}</button>
          ))}
          {unknown}
        </span>
      )
    }
    return (
      <span className="inline-flex items-center gap-1.5">
        <input
          type={type === "number" ? "number" : type === "date" ? "date" : "text"}
          data-autocorrect={type === "text" ? "on" : "off"}
          value={drafts[key] ?? ""}
          onChange={(e) => setDrafts((prev) => ({ ...prev, [key]: e.target.value }))}
          className="h-7 w-32 rounded-md border border-[#CBD5E1] px-2 text-[12px]"
          aria-label={q.text}
        />
        {type === "number" && q.unit && <span className="text-[11px] text-[#64748B]">{q.unit}</span>}
        <button type="button" onClick={() => answer(q, { kind: "value", value: drafts[key] ?? "" })} className="h-7 px-3 rounded-md border border-[#BFDBFE] bg-[#EFF6FF] text-[12px] font-bold text-[#1D4ED8] cursor-pointer">Save</button>
        {unknown}
      </span>
    )
  }


  const regimenOf = (name: string) => {
    const m = input.medicines.find((x) => x.name.trim().toLowerCase() === name.trim().toLowerCase())
    return m ? [m.strength, m.dosage, m.frequency, m.duration].filter(Boolean).join(" · ") : ""
  }
  const topFinding = (name: string) => {
    const key = name.trim().toLowerCase()
    const alert = (det?.alerts ?? []).find((a) => (a.drug_name ?? "").toLowerCase() === key && a.severity === "critical") ?? (det?.alerts ?? []).find((a) => (a.drug_name ?? "").toLowerCase() === key)
    if (alert) return { level: alert.severity === "critical" ? "Critical" : "Check", text: alert.title, action: alert.recommendation || alert.message || "Review this finding." }
    const c = review?.concerns.find((x) => (x.medicine ?? "").toLowerCase() === key)
    if (c) return { level: c.severity === "important" ? "Critical" : "Check", text: c.title, action: c.detail || "Review this concern." }
    return null
  }
  const LEVEL_STYLE: Record<string, string> = {
    Critical: "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]",
    Check: "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]",
  }
  const medicinesPanel = review && (
    <div className="space-y-2">
      {review.medicine_reviews.length === 0 && <p className="text-[12.5px] text-[#475569]">The AI returned no per-medicine assessment. The prescription is shown in the summary.</p>}
      {review.medicine_reviews.map((m) => {
        const finding = topFinding(m.medicine)
        const regimen = regimenOf(m.medicine)
        const hasMore = !!(m.indication || m.benefit_for_patient || m.monitoring.length || m.assessment_basis.length)
        return (
          <details key={m.medicine} className="rounded-xl border border-[#E2E8F0] bg-white">
            <summary className="cursor-pointer px-3 py-2.5 flex flex-wrap items-center gap-2">
              <span className="text-[14px] font-bold text-[#0F172A]">{m.medicine}</span>
              {regimen && <span className="font-mono text-[11.5px] text-[#475569]">{regimen}</span>}
              <span className={`ml-auto text-[10.5px] font-bold border px-2 py-0.5 rounded ${ASSESSMENT[m.assessment].style}`}>{ASSESSMENT[m.assessment].label}</span>
            </summary>
            <div className="px-3 pb-3 space-y-1.5 text-[12.5px] text-[#334155]">
              {finding ? (
                <p>
                  <span className={`mr-1.5 text-[10.5px] font-bold border px-1.5 py-0.5 rounded ${LEVEL_STYLE[finding.level]}`}>{finding.level === "Critical" ? "⚠ Critical" : "● Check"}</span>
                  <b>{finding.text}</b>
                </p>
              ) : (
                <p className="text-[#64748B]">No rule or supported concern was raised for this medicine. That is not a clearance.</p>
              )}
              {finding && <p><b>Action:</b> {finding.action}</p>}
              {hasMore && (
                <div className="border-t border-[#F1F5F9] pt-1.5 space-y-1">
                  {m.indication && <p><b>Used for:</b> {m.indication}</p>}
                  {m.benefit_for_patient && <p><b>Benefit here:</b> {m.benefit_for_patient}</p>}
                  {m.monitoring.length > 0 && <p><b>Monitor:</b> {m.monitoring.join("; ")}</p>}
                  {m.assessment_basis.map((b, i) => <p key={i} className="text-[11.5px] text-[#64748B]">{b}</p>)}
                </div>
              )}
              {m.evidence.length > 0 && <p className="text-[11px] text-[#94A3B8]">Evidence:{m.evidence.map((id) => chip(id, "cited"))}</p>}
            </div>
          </details>
        )
      })}
    </div>
  )

  const TABS: { key: typeof tab; label: string; badge?: number }[] = [
    { key: "overview", label: "Overview" },
    { key: "medicines", label: "Medicines", badge: review?.medicine_reviews.length },
    { key: "questions", label: "Questions", badge: openQuestions.length },
    { key: "evidence", label: "Evidence" },
    { key: "decision", label: "Decision" },
  ]
  const verdict = !review ? "" : critical.length ? `${critical.length} critical finding${critical.length > 1 ? "s" : ""}` : det?.ran ? "No critical finding from the rules engine" : "Safety check did not run"

  const workspace = open && review && (
    <div className="fixed inset-0 z-50 flex items-stretch justify-center bg-black/40 p-2 sm:p-6" role="dialog" aria-modal="true" aria-label="SmartRx clinical review" onKeyDown={(e) => { if (e.key === "Escape") setOpen(false) }}>
      <div className="flex w-full max-w-5xl flex-col rounded-2xl bg-[#F8FAFC] shadow-xl overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-[#E2E8F0] bg-white px-4 py-3">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#7C3AED]">SmartRx clinical review</span>
          <span className={`text-[12px] font-semibold ${critical.length ? "text-[#B91C1C]" : "text-[#475569]"}`}>{critical.length ? "⚠ " : ""}{verdict}</span>
          {stale && <span className="text-[11.5px] font-bold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded px-2 py-0.5">Out of date</span>}
          <span className="ml-auto flex gap-2">
            <button type="button" onClick={run} disabled={loading} className="h-8 px-3 rounded-lg bg-[#7C3AED] text-white text-[12px] font-bold disabled:opacity-50 cursor-pointer">{loading ? "Reviewing…" : "Review again"}</button>
            <button type="button" onClick={() => setOpen(false)} className="h-8 px-3 rounded-lg border border-[#CBD5E1] bg-white text-[12px] font-semibold cursor-pointer">Close</button>
          </span>
        </div>
        <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-[#E2E8F0] bg-white px-3">
          {TABS.map((t) => (
            <button key={t.key} role="tab" aria-selected={tab === t.key} type="button" onClick={() => setTab(t.key)}
              className={`whitespace-nowrap px-3 py-2 text-[12.5px] font-semibold border-b-2 cursor-pointer ${tab === t.key ? "border-[#7C3AED] text-[#5B21B6]" : "border-transparent text-[#64748B]"}`}>
              {t.label}{t.badge ? <span className="ml-1.5 rounded-full bg-[#EDE9FE] px-1.5 text-[11px] text-[#5B21B6]">{t.badge}</span> : null}
            </button>
          ))}
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-3" role="tabpanel">
          {stale && <p className="text-[12px] font-semibold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3 py-2">The prescription or the patient's details have changed since this review. It no longer applies. Review again.</p>}
          {tab === "overview" && (
            <div className={`space-y-3 ${stale ? "opacity-60" : ""}`}>
          {/* One descriptive summary, built from the validated findings only; key points are highlighted. */}
          <div className="rounded-xl border border-[#C4B5FD] bg-[#FAF5FF] px-4 py-3 space-y-2.5">
            {heading("Review summary")}
            {buildNarrative(review).map((para) => (
              <p key={para.title} className="text-[13px] leading-relaxed text-[#1E293B]">
                <b className="mr-1.5 text-[#4C1D95]">{para.title}.</b>
                {para.segs.map((seg, i) =>
                  seg.mark ? (
                    <mark key={i} className={`rounded px-1 font-semibold ${MARKS[seg.mark]}`}>{seg.text}</mark>
                  ) : (
                    <span key={i}>{seg.text}</span>
                  ),
                )}
              </p>
            ))}
          </div>
          {review.status === "unavailable" && (
            <p className="text-[12px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3 py-2">
              The AI part of the review is not available right now. The findings above are unaffected.
            </p>
          )}

          {review.conclusion && (
            <div className="rounded-lg bg-white border border-[#E2E8F0] px-3 py-2">
              {heading("Conclusion (from validated findings)")}
              <p className="text-[13px] text-[#0F172A] leading-relaxed mt-0.5">{review.conclusion}</p>
            </div>
          )}
              {review.status === "ok" && (
                <>
              {review.positive_observations.length > 0 && (
                <div className="space-y-1.5">
                  {heading("Well supported prescribing")}
                  {review.positive_observations.map((p, index) => (
                    <div key={index} className="rounded-lg border border-[#A7F3D0] bg-[#ECFDF5] px-3 py-2">
                      <span className="text-[13px] font-semibold text-[#065F46]">✓ {p.medicine}</span>
                      <span className="text-[12.5px] text-[#065F46]"> · {p.observation}</span>
                      {p.benefit && <p className="text-[12px] text-[#047857] mt-0.5">For this patient: {p.benefit}</p>}
                      <p className="text-[11px] text-[#047857]">Backed by:{p.evidence.map((id) => chip(id, "approved"))}</p>
                    </div>
                  ))}
                </div>
              )}

              {review.summary && (
                <details>
                  <summary className="text-[12px] font-semibold text-[#6D28D9] cursor-pointer">AI overview (the model's own wording, not validated)</summary>
                  <p className="text-[12.5px] text-[#334155] leading-relaxed mt-1">{review.summary}</p>
                </details>
              )}
                </>
              )}
          {/* The rules engine's own list, as the server produced it, kept for reference. */}
          <details className="space-y-1.5">
          <summary className="text-[12px] font-semibold text-[#475569] cursor-pointer">Safety engine detail (rules-based)</summary>
          <div className="space-y-1.5 mt-1.5">
            {heading("Safety engine (rules-based)")}
            {!det?.ran && (
              <p className="text-[12px] font-semibold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3 py-2">
                The rules-based safety check could not be run for this review. Use the safety check on the prescription; this review does not replace it.
              </p>
            )}
            {det?.ran && det.check_status && det.check_status !== "complete" && (
              <p className="text-[12px] font-semibold text-[#92400E]">Incomplete check ({(det.partial_reasons ?? []).join(", ") || det.check_status}). This is not a pass.</p>
            )}
            {critical.map((a) => (
              <div key={a.id} className="rounded-lg border-2 border-[#DC2626] bg-[#FEF2F2] px-3 py-2">
                <span className="text-[10px] font-bold uppercase text-[#B91C1C]">Critical</span>
                <span className="ml-2 text-[13px] font-bold text-[#7F1D1D]">{a.title}</span>
                {a.drug_name && <span className="ml-1.5 text-[12px] text-[#7F1D1D]">({a.drug_name})</span>}
                {a.message && <p className="text-[12px] text-[#7F1D1D] mt-0.5">{a.message}</p>}
                {a.recommendation && <p className="text-[12px] font-semibold text-[#7F1D1D]">{a.recommendation}</p>}
              </div>
            ))}
            {others.length > 0 && (
              <details className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2">
                <summary className="text-[12px] font-semibold text-[#92400E] cursor-pointer">{others.length} other finding(s) from the safety engine</summary>
                <ul className="mt-1 space-y-1">
                  {others.map((a) => (
                    <li key={a.id} className="text-[12px] text-[#78350F]">
                      <span className="font-semibold">{a.title}</span>
                      {a.drug_name ? ` (${a.drug_name})` : ""}
                      {a.message ? `: ${a.message}` : ""}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {det?.ran && !(det.alerts ?? []).length && det.check_status === "complete" && (
              <p className="text-[12px] text-[#475569]">No findings from the rules engine for the information entered.</p>
            )}
          </div>

          </details>
            </div>
          )}
          {tab === "medicines" && <div className={stale ? "opacity-60" : ""}>{medicinesPanel}</div>}
          {tab === "questions" && (
            <div className="space-y-2">
              {openQuestions.length === 0 && <p className="text-[12.5px] text-[#475569]">No open questions. Questions come from what is missing or unclear for this patient and prescription.</p>}
              {openQuestions.length > 0 && (
                <div>
                  {heading("Questions that would refine this review")}
                  <ul className="mt-1 space-y-1.5">
                    {openQuestions.map((q) => (
                      <li key={q.symptom} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white border border-[#E2E8F0] px-3 py-1.5">
                        <span className="flex-1 min-w-[200px]">
                          <span className="text-[13px] font-semibold text-[#0F172A]">{q.text}</span>
                          {q.why && <span className="block text-[11px] text-[#64748B]">{q.why}</span>}
                        </span>
                        {questionInput(q)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-[11px] text-[#64748B]">Answers are saved in the consultation. Review again to use them.</p>
                </div>
              )}
            </div>
          )}
          {tab === "evidence" && (
            <div className={`space-y-3 ${stale ? "opacity-60" : ""}`}>
              {review.context && (
                <details className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5">
                  <summary className="text-[12px] font-semibold text-[#475569] cursor-pointer">What this review was based on</summary>
                  <ul className="mt-1 space-y-0.5">
                    {Object.entries(review.context).map(([domain, info]) => (
                      <li key={domain} className="text-[12px] text-[#475569]">
                        <span className="font-semibold capitalize">{domain.replace(/_/g, " ")}</span>: {info.state === "unknown" ? "nothing on file (treated as unknown, not as normal)" : info.state}
                        {(info.items ?? []).length > 0 && <span className="text-[#64748B]"> - {(info.items ?? []).map((i) => i.value).slice(0, 6).join("; ")}</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {review.status === "ok" && (
                <>

              {review.concerns.length > 0 && (
                <div className="space-y-1.5">
                  {heading("Concerns supported by the dataset")}
                  {review.concerns.map((concern, index) => (
                    <div key={index} className="rounded-lg bg-white border border-[#E2E8F0] px-3 py-1.5">
                      <span className={`mr-2 text-[10px] font-bold uppercase border px-1.5 py-0.5 rounded ${SEVERITY_STYLE[concern.severity] || SEVERITY_STYLE.info}`}>{concern.severity}</span>
                      <span className="text-[13px] font-semibold text-[#0F172A]">{concern.title}</span>
                      {concern.medicine && <span className="ml-1.5 text-[11.5px] text-[#64748B]">({concern.medicine})</span>}
                      {concern.detail && <p className="text-[12px] text-[#334155] mt-0.5">{concern.detail}</p>}
                      <p className="mt-0.5 text-[11px] text-[#64748B]">Dataset:{concern.evidence.map((id) => chip(id, "cited"))}</p>
                      {concern.claim_check === "verified" && concern.quote && <p className="mt-0.5 text-[11px] italic text-[#475569]">Checked against the source: “{concern.quote}”</p>}
                      {concern.claim_check === "not_run" && <p className="mt-0.5 text-[11px] text-[#92400E]">The source was not re-checked for this statement. Please verify.</p>}
                    </div>
                  ))}
                </div>
              )}

              {review.condition_reviews.length > 0 && (
                <div className="space-y-1.5">
                  {heading("Existing conditions")}
                  {review.condition_reviews.map((c, index) => (
                    <details key={index} className="rounded-lg bg-white border border-[#E2E8F0] px-3 py-1.5">
                      <summary className="text-[13px] font-semibold text-[#0F172A] cursor-pointer">
                        {c.condition}
                        <span className={`ml-2 text-[10px] font-semibold ${c.from_dataset ? "text-[#047857]" : "text-[#94A3B8]"}`}>
                          {c.from_dataset ? "supported by the dataset" : "the AI's general knowledge"}
                        </span>
                      </summary>
                      {c.current_situation && <p className="text-[12.5px] text-[#334155] mt-1">{c.current_situation}</p>}
                      {c.progression && <p className="text-[12.5px] text-[#334155] mt-1"><b>Possible progression:</b> {c.progression}</p>}
                      {c.possible_complications.length > 0 && <p className="text-[12.5px] text-[#334155] mt-1"><b>Possible complications (not diagnosed):</b> {c.possible_complications.join("; ")}</p>}
                      {c.monitoring.length > 0 && <p className="text-[12.5px] text-[#334155] mt-1"><b>Monitoring:</b> {c.monitoring.join("; ")}</p>}
                      <p className="text-[11px] text-[#94A3B8]">{c.evidence.map((id) => chip(id, "cited"))}</p>
                    </details>
                  ))}
                </div>
              )}

              {(review.fact_reviews ?? []).some((v) => v.applies && evidence[v.id]) && (
                <div>
                  {heading("From the SmartRx dataset, applying to this patient")}
                  <ul className="mt-1 space-y-1.5">
                    {review.fact_reviews
                      .filter((v) => v.applies && evidence[v.id])
                      .map((v) => {
                        const fact = evidence[v.id]
                        return (
                          <li key={v.id} className="rounded-lg bg-white border border-[#E2E8F0] px-3 py-1.5">
                            {fact.severity && <span className="mr-2 text-[10px] font-bold uppercase text-[#64748B]">{fact.severity}</span>}
                            {fact.medicine && <span className="mr-1.5 text-[12.5px] font-semibold text-[#0F172A]">{fact.medicine}</span>}
                            <span className="text-[12px] text-[#334155]">{fact.text}</span>
                            {v.why && <p className="text-[11.5px] text-[#6D28D9] mt-0.5">For this patient: {v.why}</p>}
                            <p className="text-[10.5px] text-[#94A3B8]">
                              {fact.status === "approved" ? "Approved" : fact.status === "reference_passage" ? "Guideline text (not a clinician-approved rule)" : "Draft, not yet clinician-approved"}
                              {fact.source ? ` · ${fact.source}` : ""}
                            </p>
                          </li>
                        )
                      })}
                  </ul>
                </div>
              )}

              {review.symptom_matches.length > 0 && (
                <div>
                  {heading("The patient's symptoms against the medicines and conditions")}
                  <ul className="mt-1 space-y-0.5 text-[12.5px] text-[#334155]">
                    {review.symptom_matches.map((match, index) => (
                      <li key={index}>
                        <span className="font-semibold text-[#0F172A]">{match.symptom}</span> · {match.note}
                        {match.evidence.map((id) => chip(id, "cited"))}
                      </li>
                    ))}
                  </ul>
                  <p className="text-[10.5px] text-[#94A3B8]">An association is not a cause. These are prompts to assess, not diagnoses.</p>
                </div>
              )}

              {review.unverified_observations.length > 0 && (
                <details className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5">
                  <summary className="text-[12px] font-semibold text-[#64748B] cursor-pointer">
                    {review.unverified_observations.length} observation(s) from the AI that the dataset does not support
                  </summary>
                  <ul className="mt-1 space-y-1">
                    {review.unverified_observations.map((u, index) => (
                      <li key={index} className="text-[12px] text-[#475569]">
                        <span className="font-semibold">{u.title}</span>
                        {u.medicine ? ` (${u.medicine})` : ""}
                        {u.detail ? `: ${u.detail}` : ""}
                        <span className="block text-[10.5px] text-[#94A3B8]">{u.reason}. Treat as a prompt to check, not a finding.</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {review.gaps.length > 0 && (
                <div>
                  {heading("Not known, would help to check")}
                  <ul className="mt-1 list-disc pl-5 text-[12.5px] text-[#334155] space-y-0.5">{review.gaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul>
                </div>
              )}

              {review.investigations.length > 0 && (
                <div>
                  {heading("Investigations and monitoring to consider")}
                  <ul className="mt-1 list-disc pl-5 text-[12.5px] text-[#334155] space-y-0.5">
                    {review.investigations.map((t, index) => <li key={index}><b>{t.test}</b>{t.reason ? ` · ${t.reason}` : ""}</li>)}
                  </ul>
                </div>
              )}

              {review.alternatives.length > 0 && (
                <div>
                  {heading("Alternatives to consider")}
                  <ul className="mt-1 space-y-0.5 text-[12.5px] text-[#334155]">
                    {review.alternatives.map((alt, index) => (
                      <li key={index}>
                        {alt.instead_of && <span className="text-[#64748B]">Instead of {alt.instead_of}: </span>}
                        <span className="font-semibold text-[#0F172A]">{alt.option}</span>
                        {alt.reason && <span> · {alt.reason}</span>}
                        {alt.evidence.length > 0 ? alt.evidence.map((id) => chip(id, "cited")) : <span className="ml-1 text-[10.5px] text-[#94A3B8]">the AI's own suggestion</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {review.dataset && (
                <p className="text-[11px] text-[#64748B]">
                  {review.dataset.available
                    ? review.dataset.facts_given > 0
                      ? `Mapped against the SmartRx dataset: ${review.dataset.facts_given} entries found${review.dataset.passages_given ? ` (${review.dataset.passages_given} guideline passages)` : ""}, ${review.dataset.facts_judged ?? 0} judged, ${review.dataset.facts_applying ?? 0} apply to this patient. Draft entries are not yet clinician-approved.`
                      : "The SmartRx dataset has no entries for these medicines and this diagnosis, so the AI's remarks are its own view."
                    : "The SmartRx dataset could not be read, so this review is not mapped to it."}
                </p>
              )}
              {(review.dataset?.unmatched?.length ?? 0) > 0 && (
                <p className="text-[11px] font-semibold text-[#92400E]">
                  Not matched to a known active ingredient, so the dataset could say nothing about: {review.dataset!.unmatched!.join(", ")}.
                </p>
              )}
                </>
              )}
            </div>
          )}
          {tab === "decision" && (
            <div>
          {review.session_id && !stale && (
            <div className="border-t border-[#E9E5FF] pt-2">
              {heading("Your decision")}
              {decision ? (
                <p className="text-[12.5px] font-semibold text-[#047857] mt-1">Recorded: {DECISIONS.find((d) => d.value === decision)?.label}</p>
              ) : (
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {DECISIONS.map((d) => (
                    <button key={d.value} type="button" onClick={() => decide(d.value)} className="h-7 px-3 rounded-md border border-[#C4B5FD] bg-white text-[12px] font-semibold text-[#5B21B6] hover:bg-[#F5F3FF] cursor-pointer">
                      {d.label}
                    </button>
                  ))}
                </div>
              )}
              {decisionError && <p className="text-[11.5px] font-semibold text-[#B91C1C] mt-1">The decision could not be saved. Try again.</p>}
            </div>
          )}
              {(!review.session_id || stale) && <p className="text-[12.5px] text-[#475569]">{stale ? "This review is out of date. Review again before recording a decision." : "This review was not saved, so a decision cannot be recorded."}</p>}
            </div>
          )}
          <p className="text-[10.5px] text-[#94A3B8]">Written with an AI model from the data on this screen. The treating doctor decides. Check it against your own judgement and the references.</p>
        </div>
      </div>
    </div>
  )

  return (
    <div className="rounded-xl border border-[#DDD6FE] bg-[#FAF8FF] p-3 space-y-2" data-testid="ai-case-review">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-[#7C3AED]">SmartRx clinical review</span>
        <span className="text-[11px] text-[#64748B]">Advisory only. It does not clear, block or change a prescription.</span>
        <span className="ml-auto flex gap-2">
          {review && (
            <button type="button" onClick={() => { setOpen(true); setTab("overview") }} className="h-8 px-3 rounded-lg border border-[#C4B5FD] bg-white text-[#5B21B6] text-[12px] font-bold cursor-pointer">Open full review</button>
          )}
          <button type="button" onClick={run} disabled={loading} className="h-8 px-3 rounded-lg bg-[#7C3AED] text-white text-[12px] font-bold hover:bg-[#6D28D9] disabled:opacity-50 cursor-pointer">
            {loading ? "Reviewing…" : review ? "Review again" : "Review with AI"}
          </button>
        </span>
      </div>
      {loading && <ReviewProgress stages={stages} />}
      <details className="text-[12px] text-[#334155]" data-testid="ai-review-basis">
        <summary className="cursor-pointer font-semibold text-[#475569]">Based on: {input.patient.diagnosis?.trim() || "no diagnosis yet"} · {input.medicines.filter((m) => m.name.trim()).length} medicine(s) · {(input.investigations ?? []).length} investigation(s) · {input.vitals ? "vitals recorded" : "no vitals"}</summary>
        <div className="mt-1 space-y-0.5">
          <p><b>Vitals:</b> {input.vitals || <span className="text-[#B45309]">none recorded</span>}</p>
          <p><b>Allergies:</b> {(input.patient.allergies ?? []).length ? (input.patient.allergies ?? []).join(", ") : <span className="text-[#B45309]">not recorded</span>}</p>
          <p><b>Medicines:</b> {input.medicines.filter((m) => m.name.trim()).map((m) => [m.name, m.strength, m.dosage, m.frequency, m.duration].filter(Boolean).join(" ")).join("; ")}</p>
          <p><b>Investigations ordered:</b> {(input.investigations ?? []).length ? (input.investigations ?? []).join(", ") : "none"}</p>
        </div>
      </details>
      {review && stale && (
        <p className="text-[12px] font-semibold text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-lg px-3 py-2">
          The prescription or the patient's details have changed since this review. It no longer applies. Review again.
        </p>
      )}
      {review && (
        <div className={`rounded-lg bg-white border border-[#E2E8F0] px-3 py-2 text-[12.5px] text-[#0F172A] ${stale ? "opacity-60" : ""}`}>
          <p><b className={critical.length ? "text-[#B91C1C]" : ""}>{critical.length ? "⚠ " : ""}{verdict}.</b> {review.status === "unavailable" ? "The AI part is not available right now." : ""} {review.conclusion}</p>
          {openQuestions.length > 0 && <p className="text-[#92400E] mt-0.5">{openQuestions.length} question{openQuestions.length > 1 ? "s" : ""} would sharpen this review.</p>}
          {decision && <p className="text-[#047857] font-semibold mt-0.5">Recorded: {DECISIONS.find((d) => d.value === decision)?.label}</p>}
        </div>
      )}
      {workspace}
    </div>
  )
}
