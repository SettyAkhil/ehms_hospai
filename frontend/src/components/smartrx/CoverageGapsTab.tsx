import React, { useEffect, useState } from "react"
import { apiFetch } from "../../lib/api"
import { Badge, Notice } from "./ui"

interface CoverageData {
  catalogue: { total_items: number; verified_mapped_items: number; mapping_coverage_pct: number }
  executable_approved_rules: {
    total_active_moieties: number
    dose_rule_moieties: number
    dose_rule_coverage_pct: number
    hepatic_rule_moieties: number
    clinical_rules: number
    drug_interactions: number
    reproductive_risk_rules: number
    treatment_options: number
  }
  reference_library: {
    source_documents?: number
    guideline_passages: number
    staged_evidence_records?: number
    vector_indexed_passages?: number
    medi_indexed_ingredients: number
    nlem_2022_medicines: number
  }
  governance?: {
    review_queue: number
    source_sync_failures: number
  }
  open_knowledge_gaps: number
  note: string
}

interface GapItem {
  id: number
  medicine_identifier: string | null
  ingredient_identifier: string | null
  diagnosis_concept: string | null
  missing_category: string
  failure_reason: string
  occurrence_count: number
  clinical_importance: string
  required_action: string
  status: string
}

interface SourceItem {
  source_id: string
  source_name: string
  adapter_type: string
  jurisdiction: string
  license_type: string
  current_version: string | null
  last_sync_status: string
}

export default function CoverageGapsTab({ refreshKey }: { refreshKey?: number }) {
  const [coverage, setCoverage] = useState<CoverageData | null>(null)
  const [gaps, setGaps] = useState<GapItem[]>([])
  const [sources, setSources] = useState<SourceItem[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [syncing, setSyncing] = useState<string | null>(null)

  const loadAll = async () => {
    setLoading(true)
    setError(null)
    try {
      const [cov, gapRes, srcRes] = await Promise.all([
        apiFetch<CoverageData>("/api/smartrx/knowledge/coverage"),
        apiFetch<{ items: GapItem[] }>("/api/smartrx/knowledge/gaps?status=open&limit=50"),
        apiFetch<{ items: SourceItem[] }>("/api/smartrx/knowledge/sources"),
      ])
      setCoverage(cov)
      setGaps(gapRes.items || [])
      setSources(srcRes.items || [])
    } catch (e: any) {
      setError(e?.message || "Failed to load SmartRx knowledge coverage.")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
  }, [refreshKey])

  const handleSync = async (sourceId: string) => {
    setSyncing(sourceId)
    try {
      await apiFetch("/api/smartrx/knowledge/sync", {
        method: "POST",
        body: JSON.stringify({ source_id: sourceId }),
      })
      await loadAll()
    } finally {
      setSyncing(null)
    }
  }

  if (loading) return <div className="text-[13px] text-[#64748B]">Loading knowledge coverage…</div>
  if (error) return <Notice tone="bad">{error}</Notice>

  return (
    <div className="space-y-6">
      {coverage && (
        <section className="rounded-lg border border-[#DDE2EC] bg-white p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-bold text-[#0F172A]">Medical Knowledge Coverage (Database-Derived)</h2>
            <Badge tone="info">{coverage.open_knowledge_gaps} open gaps</Badge>
          </div>
          <p className="mt-1 text-[12px] text-[#64748B]">{coverage.note}</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-semibold uppercase text-[#64748B]">Catalogue Mapping</div>
              <div className="mt-1 text-[18px] font-bold text-[#0F172A]">
                {coverage.catalogue.mapping_coverage_pct}%
              </div>
              <div className="text-[11.5px] text-[#475569]">
                {coverage.catalogue.verified_mapped_items} / {coverage.catalogue.total_items} items mapped
              </div>
            </div>
            <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-semibold uppercase text-[#64748B]">Approved Dose Rules</div>
              <div className="mt-1 text-[18px] font-bold text-[#0F172A]">
                {coverage.executable_approved_rules.dose_rule_coverage_pct}%
              </div>
              <div className="text-[11.5px] text-[#475569]">
                {coverage.executable_approved_rules.dose_rule_moieties} / {coverage.executable_approved_rules.total_active_moieties} moieties
              </div>
            </div>
            <div className="rounded border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-semibold uppercase text-[#64748B]">Reference Library &amp; Vectors</div>
              <div className="mt-1 text-[18px] font-bold text-[#0F172A]">
                {coverage.reference_library.guideline_passages} passages
              </div>
              <div className="text-[11.5px] text-[#475569]">
                {coverage.reference_library.source_documents ?? 0} docs · {coverage.reference_library.vector_indexed_passages ?? 0} vectorized · {coverage.reference_library.nlem_2022_medicines} NLEM · {coverage.reference_library.medi_indexed_ingredients} MEDI
              </div>
              {coverage.governance && (
                <div className="mt-1 text-[11px] text-[#64748B]">
                  Review queue: {coverage.governance.review_queue} · Sync failures: {coverage.governance.source_sync_failures}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      <section className="rounded-lg border border-[#DDE2EC] bg-white p-4">
        <h2 className="text-[14px] font-bold text-[#0F172A]">Open Knowledge Gaps ({gaps.length})</h2>
        {gaps.length === 0 ? (
          <p className="mt-2 text-[12.5px] text-[#64748B]">No open knowledge gaps recorded yet.</p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-[12px]">
              <thead className="border-b border-[#E2E8F0] text-[#64748B]">
                <tr>
                  <th className="py-1.5 pr-3">Medicine / Ingredient</th>
                  <th className="py-1.5 pr-3">Diagnosis</th>
                  <th className="py-1.5 pr-3">Category</th>
                  <th className="py-1.5 pr-3">Priority</th>
                  <th className="py-1.5 pr-3">Count</th>
                  <th className="py-1.5">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {gaps.map((g) => (
                  <tr key={g.id}>
                    <td className="py-2 pr-3 font-medium text-[#0F172A]">
                      {g.medicine_identifier || "—"}
                      {g.ingredient_identifier ? ` (${g.ingredient_identifier})` : ""}
                    </td>
                    <td className="py-2 pr-3 text-[#334155]">{g.diagnosis_concept || "—"}</td>
                    <td className="py-2 pr-3">{g.missing_category}</td>
                    <td className="py-2 pr-3">
                      <Badge tone={g.clinical_importance === "critical" || g.clinical_importance === "high" ? "bad" : "caution"}>
                        {g.clinical_importance}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3 font-mono">{g.occurrence_count}</td>
                    <td className="py-2 text-[#475569]">{g.failure_reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-[#DDE2EC] bg-white p-4">
        <h2 className="text-[14px] font-bold text-[#0F172A]">Registered Knowledge Sources</h2>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[#E2E8F0] text-[#64748B]">
              <tr>
                <th className="py-1.5 pr-3">Source</th>
                <th className="py-1.5 pr-3">Jurisdiction</th>
                <th className="py-1.5 pr-3">License</th>
                <th className="py-1.5 pr-3">Last Status</th>
                <th className="py-1.5">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {sources.map((s) => (
                <tr key={s.source_id}>
                  <td className="py-2 pr-3 font-medium text-[#0F172A]">{s.source_name}</td>
                  <td className="py-2 pr-3">{s.jurisdiction}</td>
                  <td className="py-2 pr-3 text-[#475569]">{s.license_type}</td>
                  <td className="py-2 pr-3">
                    <Badge tone={s.last_sync_status === "ok" ? "good" : "muted"}>{s.last_sync_status}</Badge>
                  </td>
                  <td className="py-2">
                    <button
                      type="button"
                      disabled={syncing === s.source_id}
                      onClick={() => void handleSync(s.source_id)}
                      className="cursor-pointer rounded border border-[#CBD5E1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1E293B] hover:bg-[#F8FAFC] disabled:opacity-50"
                    >
                      {syncing === s.source_id ? "Syncing…" : "Sync"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
