import React, { useState } from "react"
import { getMe } from "../../services/smartrxAdmin"
import ApprovalsTab from "./ApprovalsTab"
import CoverageGapsTab from "./CoverageGapsTab"
import FindTab, { type CitationDraft } from "./FindTab"
import KnowledgeTab from "./KnowledgeTab"
import OverviewTab from "./OverviewTab"
import PilotGovernanceTab from "./PilotGovernanceTab"
import PolicyTab from "./PolicyTab"
import PreviewTab from "./PreviewTab"
import SubmitTab from "./SubmitTab"
import { Badge, Notice, useCall } from "./ui"

type Tab = "overview" | "coverage" | "find" | "submit" | "approvals" | "knowledge" | "policy" | "preview" | "pilot"
const TABS: { key: Tab; label: string }[] = [
  { key: "overview", label: "Monitoring" },
  { key: "coverage", label: "Coverage & Gaps" },
  { key: "find", label: "Find in guidelines" },
  { key: "submit", label: "Submit a rule" },
  { key: "approvals", label: "Approvals" },
  { key: "knowledge", label: "Rules in use" },
  { key: "policy", label: "Formulary & antibiotic policy" },
  { key: "preview", label: "Preview draft rules" },
  { key: "pilot", label: "Antibiogram & Shadow Pilot" },
]

/**
 * Medication-safety administration for pharmacy reviewers: find what the national guidelines say, turn it into a rule with an exact citation,
 * have a different person approve it, and watch how the checks behave in practice.
 */
export default function SmartRxAdmin() {
  const me = useCall(getMe)
  const [tab, setTab] = useState<Tab>("overview")
  const [draft, setDraft] = useState<CitationDraft | null>(null)
  const [refresh, setRefresh] = useState(0)
  const bump = () => setRefresh((n) => n + 1)

  if (me.loading) return <div className="p-6 text-[13px] text-[#64748B]">Loading…</div>
  if (me.error || !me.data) return <div className="p-6"><Notice tone="bad">Medication safety administration is unavailable ({me.error}).</Notice></div>
  if (!me.data.can_review) return <div className="p-6"><Notice tone="caution" testId="not-allowed">This area is for pharmacy reviewers. Ask an administrator for pharmacy inventory access.</Notice></div>

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#F4F6F9]">
      <header className="shrink-0 border-b border-[#DDE2EC] bg-white px-6 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-[16px] font-bold text-[#0F172A]">Medication safety: rules and monitoring</h1>
          <Badge tone="info">SmartRx</Badge>
          {me.data.can_approve ? <Badge tone="good">You can approve rules</Badge> : <Badge tone="muted">You can submit rules; others approve them</Badge>}
        </div>
        <p className="mt-0.5 text-[12px] text-[#64748B]">Every rule that reaches a prescriber cites an exact page of a guideline and is approved by a person other than the one who submitted it.</p>
        <nav className="mt-3 flex flex-wrap gap-1" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)} aria-current={tab === t.key}
              className={`cursor-pointer border px-3 py-1.5 text-[12.5px] font-semibold ${tab === t.key ? "border-[#1B4FD8] bg-[#1B4FD8] text-white" : "border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC]"}`}>
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      <main className="flex-1 overflow-auto p-6">
        <div className="mx-auto max-w-5xl">
          {tab === "overview" && <OverviewTab refreshKey={refresh} />}
          {tab === "coverage" && <CoverageGapsTab refreshKey={refresh} />}
          {tab === "find" && <FindTab onUse={(d) => { setDraft(d); setTab("submit") }} />}
          {tab === "submit" && <SubmitTab draft={draft} onSubmitted={bump} />}
          {tab === "approvals" && <ApprovalsTab me={me.data} refreshKey={refresh} onChanged={bump} />}
          {tab === "knowledge" && <KnowledgeTab refreshKey={refresh} />}
          {tab === "policy" && <PolicyTab />}
          {tab === "preview" && <PreviewTab />}
          {tab === "pilot" && <PilotGovernanceTab />}
        </div>
      </main>
    </div>
  )
}
