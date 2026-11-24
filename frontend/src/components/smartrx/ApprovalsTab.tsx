import React, { useState } from "react"
import {
  KIND_LABELS, addApprover, decide, listApprovers, listSubmissions, removeApprover, type Me, type Submission,
} from "../../services/smartrxAdmin"
import { Badge, Button, Card, Field, Notice, humanize, inputCls, jurisdictionTone, useCall, when } from "./ui"
import { PassageViewer } from "./FindTab"

const STATUS_TONE = { pending: "info", approved: "good", rejected: "bad", retired: "muted" } as const

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex gap-2 text-[12px]"><span className="w-40 shrink-0 text-[#64748B]">{humanize(k)}</span><span className="text-[#0F172A]">{v}</span></div>
}

export function SubmissionCard({ s, me, onChanged }: { s: Submission; me: Me; onChanged: () => void }) {
  const [reading, setReading] = useState(false)
  const [note, setNote] = useState("")
  const [asking, setAsking] = useState<"reject" | "retire" | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const act = async (action: "approve" | "reject" | "retire") => {
    setBusy(true)
    setError(null)
    const r = await decide(s.id, action, action === "approve" ? undefined : note)
    setBusy(false)
    if (r.ok) { setAsking(null); setNote(""); onChanged() } else setError(r.message)
  }
  const cannotApprove = !me.can_approve ? "Only administrators and named approvers can approve." : s.mine ? "You submitted this rule: a different person must approve it." : s.citation_still_verifies === false ? "The citation no longer verifies." : ""

  return (
    <li className="border border-[#DDE2EC] bg-white" data-testid={`submission-${s.id}`}>
      <div className="flex flex-wrap items-center gap-2 border-b border-[#F1F5F9] px-4 py-2">
        <span className="text-[12.5px] font-bold text-[#0F172A]">#{s.id} · {KIND_LABELS[s.kind]}</span>
        <Badge tone={STATUS_TONE[s.status]}>{s.status}</Badge>
        <Badge tone={jurisdictionTone(s.jurisdiction)}>{s.jurisdiction} source</Badge>
        <span className="ml-auto text-[11px] text-[#64748B]">submitted by {s.submitted_by}{s.mine ? " (you)" : ""} · {when(s.submitted_at)}</span>
      </div>
      <div className="grid gap-4 p-4 md:grid-cols-2">
        <div className="space-y-1">{Object.entries(s.fields).filter(([, v]) => v).map(([k, v]) => <Row key={k} k={k} v={v} />)}</div>
        <div>
          <p className="text-[11px] font-semibold text-[#64748B]">Cited: {s.citation.source_id}, page {s.citation.source_page}</p>
          <blockquote className="mt-1 border-l-4 border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[12px] italic text-[#1E293B]">“{s.citation.source_quote}”</blockquote>
          {s.status === "pending" && (s.citation_still_verifies
            ? <p className="mt-1 text-[11.5px] text-[#166534]" data-testid="still-verifies">✓ The quote is still on that page of the indexed guideline.</p>
            : <p className="mt-1 text-[11.5px] text-[#B91C1C]" role="alert">✗ {s.citation_problem}</p>)}
          <div className="mt-2"><Button onClick={() => setReading(!reading)}>{reading ? "Hide the page" : "Read the page"}</Button></div>
        </div>
      </div>
      {reading && <div className="px-4 pb-3"><PassageViewer source_id={s.citation.source_id} page={s.citation.source_page} highlight={s.citation.source_quote} onClose={() => setReading(false)} /></div>}
      {s.status !== "pending" && (
        <p className="border-t border-[#F1F5F9] px-4 py-2 text-[11.5px] text-[#475569]">
          {s.status === "approved" && <>Approved by {s.approved_by} · {when(s.approved_at)}</>}
          {s.status !== "approved" && <>{humanize(s.status)} by {s.decided_by} · {when(s.decided_at)}: {s.decision_note}</>}
        </p>
      )}
      {(s.status === "pending" || (s.status === "approved" && me.can_approve)) && (
        <div className="space-y-2 border-t border-[#F1F5F9] px-4 py-3">
          {asking && (
            <Field label={asking === "reject" ? "Why is this rule being rejected?" : "Why is this rule being retired?"} required>
              <input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} aria-label="Reason" />
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {s.status === "pending" && !asking && <Button kind="primary" disabled={busy || !!cannotApprove} title={cannotApprove} onClick={() => act("approve")}>Approve</Button>}
            {s.status === "pending" && !asking && <Button kind="danger" disabled={busy || !me.can_approve} onClick={() => setAsking("reject")}>Reject…</Button>}
            {s.status === "approved" && !asking && <Button kind="danger" onClick={() => setAsking("retire")}>Retire…</Button>}
            {asking && <Button kind="danger" disabled={busy || note.trim().length < 5} onClick={() => act(asking)}>{busy ? "Saving…" : asking === "reject" ? "Confirm rejection" : "Confirm retirement"}</Button>}
            {asking && <Button onClick={() => { setAsking(null); setNote("") }}>Cancel</Button>}
            {s.status === "pending" && cannotApprove && !asking && <span className="text-[11.5px] text-[#92400E]">{cannotApprove}</span>}
          </div>
          {error && <Notice tone="bad">{error}</Notice>}
        </div>
      )}
    </li>
  )
}

function Approvers({ me }: { me: Me }) {
  const list = useCall(listApprovers)
  const [username, setUsername] = useState("")
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const add = async () => {
    setError(null)
    const r = await addApprover(username.trim(), name.trim())
    if (r.ok) { setUsername(""); setName(""); void list.reload() } else setError(r.message)
  }
  return (
    <Card title="Who can approve rules" aside={<span className="text-[11px] text-[#64748B]">Administrators can always approve</span>}>
      {list.data?.items.length === 0 && <p className="text-[12px] text-[#64748B]" data-testid="no-approvers">No clinical approvers have been named yet. Until then only administrators can approve. Name the clinicians or pharmacists who should sign off rules.</p>}
      <ul className="space-y-1">
        {list.data?.items.map((a) => (
          <li key={a.username} className="flex items-center gap-2 text-[12.5px]">
            <b>{a.display_name || a.username}</b><span className="text-[#64748B]">@{a.username} · added by {a.added_by}</span>
            {me.is_admin && <Button kind="danger" onClick={async () => { await removeApprover(a.username); void list.reload() }}>Remove</Button>}
          </li>
        ))}
      </ul>
      {me.is_admin && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label="Username (their login)"><input className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)} aria-label="Approver username" /></Field>
          <Field label="Name shown"><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} aria-label="Approver name" /></Field>
          <Button kind="primary" disabled={username.trim().length < 2} onClick={add}>Name as approver</Button>
        </div>
      )}
      {!me.is_admin && <p className="mt-2 text-[11.5px] text-[#64748B]">Only an administrator can change this list.</p>}
      {error && <div className="mt-2"><Notice tone="bad">{error}</Notice></div>}
    </Card>
  )
}

export default function ApprovalsTab({ me, refreshKey, onChanged }: { me: Me; refreshKey: number; onChanged: () => void }) {
  const [status, setStatus] = useState<"pending" | "approved" | "rejected" | "retired">("pending")
  const list = useCall(() => listSubmissions(status), [status, refreshKey])
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {(["pending", "approved", "rejected", "retired"] as const).map((st) => (
          <Button key={st} kind={st === status ? "primary" : "default"} onClick={() => setStatus(st)}>{humanize(st)}</Button>
        ))}
      </div>
      {list.loading && <p className="text-[12px] text-[#64748B]">Loading…</p>}
      {list.error && <Notice tone="bad">{list.error}</Notice>}
      {list.data?.items.length === 0 && <Notice tone="info" testId="no-submissions">Nothing is {status} right now.</Notice>}
      <ul className="space-y-3">
        {list.data?.items.map((s) => <SubmissionCard key={`${s.id}-${s.status}`} s={s} me={me} onChanged={() => { void list.reload(); onChanged() }} />)}
      </ul>
      <Approvers me={me} />
    </div>
  )
}
