import React, { useEffect, useState } from "react"
import { apiFetch } from "../../lib/api"
import { Badge, Notice } from "./ui"

interface AntibiogramItem {
  id: number
  organism: string
  antibiotic: string
  susceptibility_pct: number
  sample_count: number
  effective_date: string | null
  updated_by?: string
}

interface PilotReadiness {
  production_rule_gating: boolean
  include_draft_enabled: boolean
  allow_unsourced_enabled: boolean
  antibiogram_entries: number
  recorded_decisions: number
  curated_evidence_count: number
}

interface ValidationResultItem {
  name: string
  passed: boolean
  violations_caught: string[]
}

interface EvidenceItem {
  id: string
  source: string
  version: string
  published: string
  review_date?: string
  section?: string
}

export default function PilotGovernanceTab() {
  const [readiness, setReadiness] = useState<PilotReadiness | null>(null)
  const [antibiogram, setAntibiogram] = useState<AntibiogramItem[]>([])
  const [evidence, setEvidence] = useState<EvidenceItem[]>([])
  const [validationRun, setValidationRun] = useState<{
    total: number
    passed: number
    all_passed: boolean
    results: ValidationResultItem[]
  } | null>(null)
  const [runningVal, setRunningVal] = useState(false)
  const [benchmarkJson, setBenchmarkJson] = useState("")
  const [runningBench, setRunningBench] = useState(false)
  const [benchResult, setBenchResult] = useState<{
    total: number
    passed: number
    failed: number
    false_appropriate_count: number
    missed_critical_count: number
    results: Array<{
      id: string
      label: string
      expected_outcome?: string
      actual_outcome?: string
      missing_data_count: number
      passed: boolean
    }>
  } | null>(null)
  const [benchError, setBenchError] = useState<string | null>(null)

  const [organism, setOrganism] = useState("")
  const [antibiotic, setAntibiotic] = useState("")
  const [pct, setPct] = useState("")
  const [samples, setSamples] = useState("")
  const [savingAbg, setSavingAbg] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [decisions, setDecisions] = useState<Array<{
    id: number
    review_id: string | null
    patient_id: string
    doctor_id: string
    decision: string
    justification: string | null
    missing_data: string[]
    diagnosis: string | null
    icd10_code: string | null
    created_at: string | null
  }>>([])

  const loadAll = async () => {
    try {
      const [r, abg, spec, decs] = await Promise.all([
        apiFetch<PilotReadiness>("/api/smartrx/pilot-readiness"),
        apiFetch<{ items: AntibiogramItem[] }>("/api/smartrx/hospital/antibiogram"),
        apiFetch<{ evidence_registry: EvidenceItem[] }>("/api/smartrx/explain/spec"),
        apiFetch<{ decisions: any[] }>("/api/smartrx/decisions"),
      ])
      setReadiness(r)
      setAntibiogram(abg.items || [])
      setEvidence(spec.evidence_registry || [])
      setDecisions(decs.decisions || [])
    } catch {
      // handled gracefully in UI
    }
  }

  useEffect(() => {
    void loadAll()
  }, [])

  const handleAddAntibiogram = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!organism.trim() || !antibiotic.trim() || !pct.trim()) return
    setSavingAbg(true)
    setNotice(null)
    try {
      await apiFetch("/api/smartrx/hospital/antibiogram", {
        method: "PUT",
        body: JSON.stringify({
          organism: organism.trim(),
          antibiotic: antibiotic.trim(),
          susceptibility_pct: Number(pct),
          sample_count: Number(samples) || 0,
        }),
      })
      setOrganism("")
      setAntibiotic("")
      setPct("")
      setSamples("")
      setNotice("Antibiogram entry saved.")
      await loadAll()
    } catch (err: any) {
      setNotice(err?.message || "Failed to save antibiogram entry.")
    } finally {
      setSavingAbg(false)
    }
  }

  const handleDeleteAntibiogram = async (id: number) => {
    try {
      await apiFetch(`/api/smartrx/hospital/antibiogram/${id}`, { method: "DELETE" })
      await loadAll()
    } catch {
      // ignore
    }
  }

  const handleRunValidation = async () => {
    setRunningVal(true)
    try {
      const res = await apiFetch<{
        total: number
        passed: number
        all_passed: boolean
        results: ValidationResultItem[]
      }>("/api/smartrx/validation/run", { method: "POST" })
      setValidationRun(res)
    } finally {
      setRunningVal(false)
    }
  }

  const handleRunBenchmark = async () => {
    setRunningBench(true)
    setBenchError(null)
    try {
      let scenarios: any[] | undefined
      if (benchmarkJson.trim()) {
        const parsed = JSON.parse(benchmarkJson)
        scenarios = Array.isArray(parsed) ? parsed : parsed?.scenarios
      }
      const res = await apiFetch<any>("/api/smartrx/benchmark/run", {
        method: "POST",
        body: JSON.stringify(scenarios ? { scenarios } : {}),
      })
      setBenchResult(res)
    } catch (err: any) {
      setBenchError(err?.message || "Invalid JSON or benchmark run failed.")
    } finally {
      setRunningBench(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* 1. Shadow Pilot Readiness */}
      <section className="border border-[#DDE2EC] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[#0F172A]">Shadow Pilot Readiness</h2>
            <p className="text-[12px] text-[#64748B]">
              Live governance checks required before enabling SmartRx on real patient encounters.
            </p>
          </div>
          {readiness && (
            <Badge tone={readiness.production_rule_gating ? "good" : "caution"}>
              {readiness.production_rule_gating ? "Production Rule Gating Active" : "Dev Bypass Flags Active"}
            </Badge>
          )}
        </div>

        {readiness && (
          <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-bold uppercase text-[#64748B]">Rule Gating</div>
              <div className="mt-1 text-[16px] font-bold text-[#0F172A]">
                {readiness.production_rule_gating ? "Live Only" : "Draft / Dev"}
              </div>
            </div>
            <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-bold uppercase text-[#64748B]">Antibiogram Rows</div>
              <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{readiness.antibiogram_entries}</div>
            </div>
            <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-bold uppercase text-[#64748B]">Decision Audit Logs</div>
              <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{readiness.recorded_decisions}</div>
            </div>
            <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
              <div className="text-[11px] font-bold uppercase text-[#64748B]">Curated Evidence</div>
              <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{readiness.curated_evidence_count}</div>
            </div>
          </div>
        )}
      </section>

      {/* 2. Hospital Antibiogram */}
      <section className="border border-[#DDE2EC] bg-white p-5 space-y-4">
        <div>
          <h2 className="text-[14.5px] font-bold text-[#0F172A]">Hospital Antibiogram</h2>
          <p className="text-[12px] text-[#64748B]">
            Local organism susceptibility rates (%) used to ground antibiotic alternatives.
          </p>
        </div>

        {notice && <Notice tone="info">{notice}</Notice>}

        <form onSubmit={handleAddAntibiogram} className="grid grid-cols-1 sm:grid-cols-5 gap-2">
          <input
            value={organism}
            onChange={(e) => setOrganism(e.target.value)}
            placeholder="Organism (e.g. Strep pyogenes)"
            className="border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
          />
          <input
            value={antibiotic}
            onChange={(e) => setAntibiotic(e.target.value)}
            placeholder="Antibiotic (e.g. Azithromycin)"
            className="border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
          />
          <input
            type="number"
            step="0.1"
            min="0"
            max="100"
            value={pct}
            onChange={(e) => setPct(e.target.value)}
            placeholder="Susceptibility %"
            className="border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
          />
          <input
            type="number"
            min="0"
            value={samples}
            onChange={(e) => setSamples(e.target.value)}
            placeholder="Samples (n)"
            className="border border-[#CBD5E1] px-2.5 py-1.5 text-[12.5px]"
          />
          <button
            type="submit"
            disabled={savingAbg}
            className="bg-[#1B4FD8] hover:bg-[#1740B4] text-white px-3 py-1.5 text-[12.5px] font-bold cursor-pointer"
          >
            {savingAbg ? "Saving..." : "+ Save Entry"}
          </button>
        </form>

        <div className="overflow-x-auto border border-[#E2E8F0]">
          <table className="w-full text-left text-[12.5px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] uppercase text-[#64748B]">
              <tr>
                <th className="px-3 py-2">Organism</th>
                <th className="px-3 py-2">Antibiotic</th>
                <th className="px-3 py-2">Susceptible</th>
                <th className="px-3 py-2">Samples</th>
                <th className="px-3 py-2">Effective Date</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {antibiogram.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-3 py-4 text-center text-[#64748B]">
                    No local antibiogram entries recorded yet.
                  </td>
                </tr>
              ) : (
                antibiogram.map((row) => (
                  <tr key={row.id}>
                    <td className="px-3 py-2 font-semibold text-[#0F172A]">{row.organism}</td>
                    <td className="px-3 py-2">{row.antibiotic}</td>
                    <td className="px-3 py-2 font-mono">{row.susceptibility_pct}%</td>
                    <td className="px-3 py-2 font-mono">{row.sample_count}</td>
                    <td className="px-3 py-2 font-mono text-[#64748B]">{row.effective_date || "—"}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => handleDeleteAntibiogram(row.id)}
                        className="text-rose-600 hover:underline text-[12px] font-semibold cursor-pointer"
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. Validation Test Suite Runner */}
      <section className="border border-[#DDE2EC] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[#0F172A]">Validation Test Suites (7 Failure Modes)</h2>
            <p className="text-[12px] text-[#64748B]">
              Verifies the post-call validator rejects altered outcomes, missing red flags, unsupported alternatives, and missing data read as normal.
            </p>
          </div>
          <button
            type="button"
            disabled={runningVal}
            onClick={handleRunValidation}
            className="bg-[#1B4FD8] hover:bg-[#1740B4] text-white px-4 py-1.5 text-[12.5px] font-bold cursor-pointer"
          >
            {runningVal ? "Running..." : "Run Validation Suite"}
          </button>
        </div>

        {validationRun && (
          <div className="space-y-2">
            <Notice tone={validationRun.all_passed ? "good" : "bad"}>
              {validationRun.passed} / {validationRun.total} validation checks passed.
            </Notice>
            <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0]">
              {validationRun.results.map((r, i) => (
                <div key={i} className="flex items-center justify-between px-3 py-2 text-[12.5px]">
                  <span className="font-medium text-[#0F172A]">{r.name}</span>
                  <Badge tone={r.passed ? "good" : "bad"}>{r.passed ? "PASS" : "FAIL"}</Badge>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 3b. Shadow Benchmark Runner (Labelled Prescriptions) */}
      <section className="border border-[#DDE2EC] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[#0F172A]">Shadow Benchmark Runner (Labelled Prescriptions)</h2>
            <p className="text-[12px] text-[#64748B]">
              Paste a JSON array of pharmacist/physician-labelled cases (or leave blank to run the built-in J02 Pharyngitis starter set).
            </p>
          </div>
          <button
            type="button"
            disabled={runningBench}
            onClick={handleRunBenchmark}
            className="bg-[#1B4FD8] hover:bg-[#1740B4] text-white px-4 py-1.5 text-[12.5px] font-bold cursor-pointer"
          >
            {runningBench ? "Running Benchmark..." : "Run Shadow Benchmark"}
          </button>
        </div>

        <textarea
          rows={3}
          value={benchmarkJson}
          onChange={(e) => setBenchmarkJson(e.target.value)}
          placeholder='Optional JSON array of labelled cases: [{"id":"CASE-1","patient_context":{...},"prescription":[...],"expected_outcome":"Review alternative"}]'
          className="w-full border border-[#CBD5E1] p-2.5 font-mono text-[11.5px] text-[#0F172A]"
        />

        {benchError && <Notice tone="bad">{benchError}</Notice>}

        {benchResult && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="text-[11px] font-bold uppercase text-[#64748B]">Total Cases</div>
                <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{benchResult.total}</div>
              </div>
              <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="text-[11px] font-bold uppercase text-[#64748B]">Passed</div>
                <div className="mt-1 text-[16px] font-bold text-emerald-700">{benchResult.passed}</div>
              </div>
              <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="text-[11px] font-bold uppercase text-[#64748B]">False Appropriate</div>
                <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{benchResult.false_appropriate_count}</div>
              </div>
              <div className="border border-[#E2E8F0] bg-[#F8FAFC] p-3">
                <div className="text-[11px] font-bold uppercase text-[#64748B]">Missed Critical</div>
                <div className="mt-1 text-[16px] font-bold text-[#0F172A]">{benchResult.missed_critical_count}</div>
              </div>
            </div>

            <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0]">
              {benchResult.results.map((c) => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12px]">
                  <div>
                    <span className="font-mono font-bold text-[#1B4FD8] mr-2">{c.id}</span>
                    <span className="text-[#0F172A]">{c.label}</span>
                    <span className="ml-2 text-[#64748B]">
                      (Expected: {c.expected_outcome || "any"} · Actual: {c.actual_outcome || "—"} · Gaps: {c.missing_data_count})
                    </span>
                  </div>
                  <Badge tone={c.passed ? "good" : "bad"}>{c.passed ? "PASS" : "FAIL"}</Badge>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* 4. Curated Evidence Registry */}
      <section className="border border-[#DDE2EC] bg-white p-5 space-y-3">
        <div>
          <h2 className="text-[14.5px] font-bold text-[#0F172A]">Curated Evidence Registry</h2>
          <p className="text-[12px] text-[#64748B]">Versioned clinical evidence IDs cited by the SmartRx explanation layer.</p>
        </div>
        <div className="overflow-x-auto border border-[#E2E8F0]">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] uppercase text-[#64748B]">
              <tr>
                <th className="px-3 py-2">ID</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Version</th>
                <th className="px-3 py-2">Published</th>
                <th className="px-3 py-2">Review Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {evidence.map((ev) => (
                <tr key={ev.id}>
                  <td className="px-3 py-2 font-mono font-bold text-[#1B4FD8]">{ev.id}</td>
                  <td className="px-3 py-2 text-[#0F172A]">{ev.source}</td>
                  <td className="px-3 py-2 font-mono">{ev.version}</td>
                  <td className="px-3 py-2 font-mono">{ev.published}</td>
                  <td className="px-3 py-2 font-mono">{ev.review_date || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* 5. Doctor Decision Audit History */}
      <section className="border border-[#DDE2EC] bg-white p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-bold text-[#0F172A]">Doctor Decision Audit History</h2>
            <p className="text-[12px] text-[#64748B]">
              Immutable record of Accept, Modify, and Reject decisions with clinical justifications and missing-data snapshots.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="border border-[#CBD5E1] bg-white px-3 py-1 text-[12px] font-semibold text-[#334155] hover:bg-slate-50 cursor-pointer"
          >
            ↻ Refresh
          </button>
        </div>

        <div className="overflow-x-auto border border-[#E2E8F0]">
          <table className="w-full text-left text-[12px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] uppercase text-[#64748B]">
              <tr>
                <th className="px-3 py-2">Timestamp</th>
                <th className="px-3 py-2">Doctor</th>
                <th className="px-3 py-2">Patient</th>
                <th className="px-3 py-2">Diagnosis / ICD-10</th>
                <th className="px-3 py-2">Decision</th>
                <th className="px-3 py-2">Justification</th>
                <th className="px-3 py-2">Missing Data</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9]">
              {decisions.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-4 text-center text-[#64748B]">
                    No doctor decisions recorded yet.
                  </td>
                </tr>
              ) : (
                decisions.map((d) => (
                  <tr key={d.id}>
                    <td className="px-3 py-2 font-mono text-[#64748B] whitespace-nowrap">
                      {d.created_at ? new Date(d.created_at).toLocaleString() : "—"}
                    </td>
                    <td className="px-3 py-2 font-semibold text-[#0F172A]">{d.doctor_id}</td>
                    <td className="px-3 py-2 font-mono">{d.patient_id}</td>
                    <td className="px-3 py-2">
                      {d.diagnosis || "—"} {d.icd10_code ? <span className="font-mono text-[#1B4FD8]">({d.icd10_code})</span> : null}
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={d.decision === "accept" ? "good" : d.decision === "modify" ? "caution" : "bad"}>
                        {d.decision.toUpperCase()}
                      </Badge>
                    </td>
                    <td className="px-3 py-2 text-[#334155]">{d.justification || "—"}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-[#64748B]">
                      {Array.isArray(d.missing_data) && d.missing_data.length > 0 ? d.missing_data.join(", ") : "None"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}
