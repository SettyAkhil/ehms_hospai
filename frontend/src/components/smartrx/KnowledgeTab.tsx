import React from "react"
import { KIND_LABELS, getKnowledge, type Integrity, type LiveRule } from "../../services/smartrxAdmin"
import { Badge, Card, Notice, humanize, useCall } from "./ui"

const PROV_TONE: Record<string, "good" | "caution" | "muted"> = { verified: "good", hospital_policy: "good", cited: "caution" }
const PROV_LABEL: Record<string, string> = { verified: "Guideline-verified", cited: "Cited, not verified", hospital_policy: "Hospital policy" }

export default function KnowledgeTab({ refreshKey }: { refreshKey: number }) {
  const k = useCall(getKnowledge, [refreshKey])
  if (k.loading) return <p className="text-[12px] text-[#64748B]">Loading…</p>
  if (k.error || !k.data) return <Notice tone="bad">{k.error || "The knowledge summary could not be loaded."}</Notice>
  return <KnowledgeView data={k.data} />
}

export function KnowledgeView({ data }: { data: { integrity: Integrity; rules: LiveRule[]; rule_set_version: string } }) {
  const { integrity, rules, rule_set_version } = data
  const tiles = [
    { label: "Guideline-verified rules in use", value: integrity.verified_active, tone: "good" as const, help: "Exact page, exact words, two people." },
    { label: "Rules in use with a citation but not verified", value: integrity.unverified_but_active, tone: integrity.unverified_but_active ? ("caution" as const) : ("good" as const), help: "Older rules: they work, and are labelled as unverified to prescribers." },
    { label: "Drug classes in use without a source", value: integrity.active_unsourced_drug_classes, tone: integrity.active_unsourced_drug_classes ? ("caution" as const) : ("good" as const), help: "Class membership (for example which drugs are penicillins)." },
  ]
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-3">
        {tiles.map((t) => (
          <Card key={t.label}>
            <div className="text-[26px] font-bold text-[#0F172A]" data-testid="tile-value">{t.value}</div>
            <div className="text-[12px] font-semibold text-[#334155]">{t.label}</div>
            <div className="mt-1 text-[11px] text-[#64748B]">{t.help}</div>
          </Card>
        ))}
      </div>
      <Card title="Rules in use" aside={<span className="text-[11px] text-[#64748B]">Rule set {rule_set_version}</span>}>
        {rules.length === 0 ? <p className="text-[12px] text-[#64748B]">No approved rules yet. Prescribers see only the checks that need no rule: allergies, duplicates and the catalogue.</p> : (
          <table className="w-full text-left text-[12px]" data-testid="rules-table">
            <thead><tr className="border-b border-[#E2E8F0] text-[11px] text-[#64748B]"><th className="py-1 pr-3">Kind</th><th className="pr-3">Rule</th><th className="pr-3">Severity</th><th className="pr-3">Source</th><th>Approved by</th></tr></thead>
            <tbody>
              {rules.map((r) => (
                <tr key={`${r.kind}-${r.id}`} className="border-b border-[#F1F5F9] align-top">
                  <td className="py-1.5 pr-3">{KIND_LABELS[r.kind]}</td>
                  <td className="pr-3 font-semibold text-[#0F172A]">{r.subject}</td>
                  <td className="pr-3">{r.severity ? humanize(r.severity) : ""}</td>
                  <td className="pr-3"><Badge tone={PROV_TONE[r.provenance] || "muted"}>{PROV_LABEL[r.provenance] || r.provenance}</Badge>{r.source_ref && <span className="ml-1 text-[#64748B]">{r.source_ref}</span>}</td>
                  <td className="text-[#475569]">{r.approved_by || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  )
}
