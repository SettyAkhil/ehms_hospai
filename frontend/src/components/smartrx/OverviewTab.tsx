import React, { useState } from "react"
import { getMetrics, type Metrics } from "../../services/smartrxAdmin"
import { Badge, Button, Card, Notice, humanize, useCall } from "./ui"

const REASON_LABELS: Record<string, string> = {
  benefit_outweighs_risk: "Benefit outweighs risk", already_tolerating: "Already tolerating it", no_alternative: "No alternative available",
  dose_adjusted: "Dose adjusted", monitoring_planned: "Monitoring arranged", other: "Other",
}
const pct = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`)

function Tile({ label, value, help, tone }: { label: string; value: React.ReactNode; help?: string; tone?: "good" | "caution" | "bad" }) {
  const color = tone === "bad" ? "text-[#B91C1C]" : tone === "caution" ? "text-[#B45309]" : "text-[#0F172A]"
  return (
    <Card>
      <div className={`text-[26px] font-bold leading-none ${color}`} data-testid="metric-value">{value}</div>
      <div className="mt-1.5 text-[12px] font-semibold text-[#334155]">{label}</div>
      {help && <div className="mt-0.5 text-[11px] text-[#64748B]">{help}</div>}
    </Card>
  )
}

export function MetricsView({ m }: { m: Metrics }) {
  const rate = m.critical_alerts.acknowledgement_rate
  const slow = (m.latency_ms.p95 ?? 0) > 300
  const checks = m.alerts_by_check.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.check]: (acc[r.check] || 0) + r.count }), {})
  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-4">
        <Tile label="Prescriptions checked" value={m.evaluations.prescriptions_checked} help={`${m.evaluations.live} checks run while doctors typed`} />
        <Tile label="Checks with a critical alert" value={m.evaluations.with_critical} tone={m.evaluations.with_critical ? "caution" : "good"} help={`${m.evaluations.with_warning} had a warning`} />
        <Tile label="Critical alerts acknowledged" value={pct(rate)} tone={rate !== null && rate < 0.9 ? "caution" : "good"} help={`${m.critical_alerts.distinct_acknowledged} of ${m.critical_alerts.distinct_shown} distinct alerts`} />
        <Tile label="Response time (95th percentile)" value={m.latency_ms.p95 === null ? "—" : `${m.latency_ms.p95} ms`} tone={slow ? "bad" : "good"} help={slow ? "Slower than the 300 ms target" : `median ${m.latency_ms.p50 ?? "—"} ms · slowest ${m.latency_ms.slowest ?? "—"} ms`} />
      </div>
      {m.evaluations.partially_checked > 0 && <Notice tone="caution">{m.evaluations.partially_checked} checks were only partly done (a drug was not recognised, or kidney function or allergies were missing).</Notice>}

      <div className="grid gap-3 md:grid-cols-2">
        <Card title="Medicines the catalogue did not recognise" aside={<span className="text-[11px] text-[#64748B]">Your data-quality to-do list</span>}>
          {m.unrecognised_drugs.length === 0 ? <p className="text-[12px] text-[#64748B]" data-testid="no-unknown">None in this period.</p> : (
            <ul className="divide-y divide-[#F1F5F9]" data-testid="unknown-drugs">
              {m.unrecognised_drugs.map((d) => <li key={d.drug} className="flex justify-between py-1 text-[12.5px]"><span>{d.drug}</span><Badge tone="caution">{d.count}×</Badge></li>)}
            </ul>
          )}
          <p className="mt-2 text-[11px] text-[#64748B]">Safety checks are limited for these. Add a synonym or fix the catalogue entry so they are checked next time.</p>
        </Card>
        <Card title="What kind of alerts doctors see">
          {Object.keys(checks).length === 0 ? <p className="text-[12px] text-[#64748B]">No alerts in this period.</p> : (
            <ul className="space-y-1">
              {Object.entries(checks).sort((a, b) => b[1] - a[1]).map(([c, n]) => <li key={c} className="flex justify-between text-[12.5px]"><span>{humanize(c)}</span><b>{n}</b></li>)}
            </ul>
          )}
          <p className="mt-3 text-[11px] font-semibold text-[#334155]">Knowledge behind warnings and criticals</p>
          <div className="mt-1 flex flex-wrap gap-1.5" data-testid="knowledge-mix">
            {Object.entries(m.knowledge_behind_alerts).map(([k, n]) => <Badge key={k} tone={k === "verified" || k === "hospital_policy" ? "good" : k === "cited" ? "caution" : "muted"}>{humanize(k === "none" ? "no source" : k)}: {n}</Badge>)}
            {Object.keys(m.knowledge_behind_alerts).length === 0 && <span className="text-[11.5px] text-[#64748B]">—</span>}
          </div>
        </Card>
        <Card title="Most frequent alerts">
          {m.top_alerts.length === 0 ? <p className="text-[12px] text-[#64748B]">None.</p> : (
            <ul className="divide-y divide-[#F1F5F9]">
              {m.top_alerts.map((a, i) => <li key={i} className="flex justify-between py-1 text-[12.5px]"><span>{humanize(a.check)} · {a.drug}<span className="ml-2 text-[11px] text-[#64748B]">{a.severity}</span></span><b>{a.count}</b></li>)}
            </ul>
          )}
        </Card>
        <Card title="Why doctors proceeded despite a critical alert">
          {Object.keys(m.override_reasons).length === 0 ? <p className="text-[12px] text-[#64748B]">No acknowledgements yet.</p> : (
            <ul className="space-y-1">{Object.entries(m.override_reasons).map(([r, n]) => <li key={r} className="flex justify-between text-[12.5px]"><span>{REASON_LABELS[r] || humanize(r)}</span><b>{n}</b></li>)}</ul>
          )}
          <p className="mt-2 text-[11px] text-[#64748B]">A very high count of one reason can mean a rule that fires too often.</p>
        </Card>
      </div>
    </div>
  )
}

export default function OverviewTab({ refreshKey }: { refreshKey: number }) {
  const [days, setDays] = useState(30)
  const metrics = useCall(() => getMetrics(days), [days, refreshKey])
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-[12px] text-[#64748B]">Period:</span>
        {[7, 30, 90].map((d) => <Button key={d} kind={d === days ? "primary" : "default"} onClick={() => setDays(d)}>{d} days</Button>)}
      </div>
      {metrics.loading && <p className="text-[12px] text-[#64748B]">Loading…</p>}
      {metrics.error && <Notice tone="bad">{metrics.error}</Notice>}
      {metrics.data && (metrics.data.evaluations.total === 0
        ? <Notice tone="info" testId="no-traffic">No safety checks were run in the last {days} days. Figures appear here once prescribers use the prescription sheet.</Notice>
        : <MetricsView m={metrics.data} />)}
    </div>
  )
}
