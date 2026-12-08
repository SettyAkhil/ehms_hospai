import React, { useMemo, useState } from "react"
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  AreaChart,
  Area,
} from "recharts"
import { Card, Btn, MetricCard } from "./shared"
import { BedDatabase } from "../services/bedDb"
import { ErDatabase } from "../services/erDb"
import { BillingDatabase } from "../services/billingDb"
import { LabOrderDatabase } from "../services/labOrdersDb"

const PAYER_COLORS = ["#1B4FD8", "#0284C7", "#7C3AED", "#16A34A", "#D97706", "#DC2626"]

function EmptyChartState({ message = "No data available" }: { message?: string }) {
  return (
    <div className="h-[180px] flex items-center justify-center text-[12px] text-[#94A3B8]">
      {message}
    </div>
  )
}

export default function Analytics() {
  const [period, setPeriod] = useState("MTD")

  const metrics = useMemo(() => {
    const beds = BedDatabase.getBeds()
    const discharged = BedDatabase.getDischargedPatients()
    const erVisits = ErDatabase.getVisits("all")
    const claims = BillingDatabase.getClaims()
    const labOrders = LabOrderDatabase.getOrders()

    const now = new Date()
    const cutoff = new Date(now)
    if (period === "MTD") cutoff.setDate(1)
    else if (period === "QTD") cutoff.setMonth(Math.floor(now.getMonth() / 3) * 3, 1)
    else if (period === "YTD") cutoff.setMonth(0, 1)
    else cutoff.setFullYear(2000, 0, 1)
    cutoff.setHours(0, 0, 0, 0)
    const cutoffMs = cutoff.getTime()

    const inPeriod = (iso?: string) => {
      if (!iso) return false
      const t = new Date(iso).getTime()
      return Number.isFinite(t) && t >= cutoffMs
    }

    const occupiedBeds = beds.filter((b) => b.status === "Occupied").length
    const totalBeds = beds.length
    const occupancyPct = totalBeds > 0 ? Math.round((occupiedBeds / totalBeds) * 100) : 0

    const periodDischarged = discharged.filter((d) => inPeriod(d.dischargeDate || d.admissionDate))
    const losDays = periodDischarged
      .map((d) => {
        if (typeof d.lengthOfStayDays === "number" && d.lengthOfStayDays >= 0) return d.lengthOfStayDays
        const a = d.admissionDate ? new Date(d.admissionDate).getTime() : NaN
        const dc = d.dischargeDate ? new Date(d.dischargeDate).getTime() : NaN
        return Number.isFinite(a) && Number.isFinite(dc) && dc >= a ? (dc - a) / 86_400_000 : null
      })
      .filter((v): v is number => v !== null)
    const avgLos = losDays.length > 0 ? (losDays.reduce((s, v) => s + v, 0) / losDays.length).toFixed(1) : null

    const periodEr = erVisits.filter((v) => inPeriod(v.arrival_at || undefined))
    const lwbsCount = periodEr.filter((v) => String(v.status || "").toLowerCase().includes("left")).length
    const lwbsPct = periodEr.length > 0 ? ((lwbsCount / periodEr.length) * 100).toFixed(1) : null

    // 6-month admission / discharge trend
    const monthBuckets: { key: string; month: string; admissions: number; discharges: number }[] = []
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1)
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`
      monthBuckets.push({
        key,
        month: d.toLocaleString("en-US", { month: "short" }),
        admissions: 0,
        discharges: 0,
      })
    }
    const bucketMap = new Map(monthBuckets.map((b) => [b.key, b]))
    for (const b of beds) {
      if (b.status === "Occupied" && b.admission_date) {
        const k = String(b.admission_date).slice(0, 7)
        const m = bucketMap.get(k)
        if (m) m.admissions += 1
      }
    }
    for (const d of discharged) {
      if (d.admissionDate) {
        const m = bucketMap.get(String(d.admissionDate).slice(0, 7))
        if (m) m.admissions += 1
      }
      if (d.dischargeDate) {
        const m = bucketMap.get(String(d.dischargeDate).slice(0, 7))
        if (m) m.discharges += 1
      }
    }
    const hasAdmissionTrend = monthBuckets.some((m) => m.admissions > 0 || m.discharges > 0)

    // Revenue trend (in thousands)
    const revBuckets = monthBuckets.map((m) => ({
      key: m.key,
      month: m.month,
      charges: 0,
      collections: 0,
      denied: 0,
    }))
    const revMap = new Map(revBuckets.map((r) => [r.key, r]))
    for (const c of claims) {
      if (c.status === "Voided") continue
      const k = String(c.dateOfService || c.createdAt || "").slice(0, 7)
      const r = revMap.get(k)
      if (!r) continue
      r.charges += Math.round((c.totalAmount || 0) / 1000)
      r.collections += Math.round((c.amountPaid || 0) / 1000)
      if (c.status === "Denied") r.denied += Math.round((c.totalAmount || 0) / 1000)
    }
    const hasRevenueTrend = revBuckets.some((r) => r.charges > 0 || r.collections > 0)

    // ED hourly flow (today)
    const todayIso = now.toISOString().slice(0, 10)
    const edFlow = Array.from({ length: 12 }, (_, idx) => ({
      hour: String(idx * 2).padStart(2, "0"),
      arrivals: 0,
      dispositions: 0,
    }))
    for (const v of erVisits) {
      if (v.arrival_at && String(v.arrival_at).slice(0, 10) === todayIso) {
        const h = new Date(v.arrival_at).getHours()
        const slot = Math.min(11, Math.floor(h / 2))
        edFlow[slot].arrivals += 1
      }
      if (v.closed_at && String(v.closed_at).slice(0, 10) === todayIso) {
        const h = new Date(v.closed_at).getHours()
        const slot = Math.min(11, Math.floor(h / 2))
        edFlow[slot].dispositions += 1
      }
    }
    const hasEdFlow = edFlow.some((s) => s.arrivals > 0 || s.dispositions > 0)

    // Avg LOS by department
    const deptLosMap = new Map<string, number[]>()
    for (const d of periodDischarged) {
      const dept = d.ward || "General"
      if (typeof d.lengthOfStayDays === "number" && d.lengthOfStayDays >= 0) {
        const list = deptLosMap.get(dept) || []
        list.push(d.lengthOfStayDays)
        deptLosMap.set(dept, list)
      }
    }
    const losData = Array.from(deptLosMap.entries()).map(([dept, vals]) => ({
      dept,
      actual: Number((vals.reduce((s, v) => s + v, 0) / vals.length).toFixed(1)),
    }))

    // Payer mix from live billing claims
    const periodClaims = claims.filter((c) => c.status !== "Voided" && inPeriod(c.dateOfService || c.createdAt))
    const payerCounts = new Map<string, number>()
    for (const c of periodClaims) {
      const payer = c.insuranceProvider || "Self-Pay"
      payerCounts.set(payer, (payerCounts.get(payer) || 0) + 1)
    }
    const totalPayerClaims = periodClaims.length
    const payerMix = Array.from(payerCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name, count], idx) => ({
        name,
        value: totalPayerClaims > 0 ? Math.round((count / totalPayerClaims) * 100) : 0,
        color: PAYER_COLORS[idx % PAYER_COLORS.length],
      }))

    // Lab TAT from live orders
    const tatBuckets = new Map<string, number[]>()
    for (const o of labOrders) {
      if (!inPeriod(o.createdAt) || !o.processingCompletedAt) continue
      const start = new Date(o.createdAt).getTime()
      const end = new Date(o.processingCompletedAt).getTime()
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue
      const name = o.tests?.[0]?.name || "Lab Order"
      const list = tatBuckets.get(name) || []
      list.push(Math.round((end - start) / 60_000))
      tatBuckets.set(name, list)
    }
    const labTat = Array.from(tatBuckets.entries())
      .slice(0, 6)
      .map(([test, mins]) => ({
        test,
        actual: Math.round(mins.reduce((s, v) => s + v, 0) / mins.length),
        target: 90,
      }))

    // Department scorecard from live claims & beds
    const deptNames = new Set<string>([
      ...beds.map((b) => b.ward || "General"),
      ...periodClaims.map((c) => c.department || "General"),
    ])
    const scorecard = Array.from(deptNames)
      .filter(Boolean)
      .map((dept) => {
        const deptBeds = beds.filter((b) => (b.ward || "General") === dept)
        const deptOcc =
          deptBeds.length > 0
            ? `${Math.round((deptBeds.filter((b) => b.status === "Occupied").length / deptBeds.length) * 100)}%`
            : "—"
        const deptAdm = deptBeds.filter((b) => b.status === "Occupied").length
        const deptDc = periodDischarged.filter((d) => (d.ward || "General") === dept).length
        const deptLos = deptLosMap.get(dept)
        const avgDeptLos =
          deptLos && deptLos.length > 0
            ? `${(deptLos.reduce((s, v) => s + v, 0) / deptLos.length).toFixed(1)}d`
            : "—"
        const deptColl = periodClaims
          .filter((c) => (c.department || "General") === dept)
          .reduce((s, c) => s + (c.amountPaid || 0), 0)
        return {
          dept,
          adm: deptAdm,
          dc: deptDc,
          los: avgDeptLos,
          occ: deptOcc,
          coll: `₹${deptColl.toLocaleString("en-IN")}`,
        }
      })

    return {
      occupiedBeds,
      totalBeds,
      occupancyPct,
      avgLos,
      lwbsPct,
      totalOrders: labOrders.filter((o) => inPeriod(o.createdAt)).length,
      totalClaims: periodClaims.length,
      totalCollections: periodClaims.reduce((s, c) => s + (c.amountPaid || 0), 0),
      monthBuckets,
      hasAdmissionTrend,
      revBuckets,
      hasRevenueTrend,
      edFlow,
      hasEdFlow,
      losData,
      payerMix,
      labTat,
      scorecard,
    }
  }, [period])

  return (
    <div className="flex-1 overflow-y-auto bg-[#F0F2F5]">
      <div className="bg-white border-b border-[#DDE2EC] px-6 py-3 flex items-center justify-between">
        <div>
          <h1 className="text-base font-semibold text-gray-900">
            Analytics & Reporting
          </h1>
          <p className="text-[11.5px] text-[#64748B]">
            Operational Intelligence Dashboard · Live Hospital Data
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex border border-[#DDE2EC] rounded overflow-hidden">
            {["MTD", "QTD", "YTD", "All"].map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-3 py-1.5 text-[12px] font-medium transition-colors ${
                  period === p
                    ? "bg-[#1B4FD8] text-white"
                    : "bg-white text-[#64748B] hover:bg-[#F8FAFC]"
                }`}
              >
                {p}
              </button>
            ))}
          </div>
          <Btn variant="outline" size="sm" onClick={() => window.print()}>
            Export Report
          </Btn>
        </div>
      </div>

      <div className="p-5 space-y-4">
        {/* Live KPIs */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
          <MetricCard
            label="Active Census"
            value={String(metrics.occupiedBeds)}
            sub={`of ${metrics.totalBeds} beds`}
          />
          <MetricCard
            label="Avg LOS"
            value={metrics.avgLos ? `${metrics.avgLos}d` : "—"}
            sub={metrics.avgLos ? "Discharged stays" : "No discharges"}
          />
          <MetricCard
            label="Bed Occupancy"
            value={metrics.totalBeds > 0 ? `${metrics.occupancyPct}%` : "—"}
            sub={metrics.totalBeds > 0 ? `${metrics.occupiedBeds}/${metrics.totalBeds} occupied` : "No beds configured"}
            color={metrics.occupancyPct > 90 ? "#D97706" : "#16A34A"}
          />
          <MetricCard
            label="ED Left W/O Seen"
            value={metrics.lwbsPct !== null ? `${metrics.lwbsPct}%` : "—"}
            sub={metrics.lwbsPct !== null ? "Live ER visits" : "No ER visits"}
            color="#16A34A"
          />
          <MetricCard
            label="Lab Orders"
            value={String(metrics.totalOrders)}
            sub={`${period} total`}
          />
          <MetricCard
            label="Collections"
            value={`₹${metrics.totalCollections.toLocaleString("en-IN")}`}
            sub={`${metrics.totalClaims} claims`}
            color="#16A34A"
          />
        </div>

        {/* Admission/Discharge trend */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card title="Admissions & Discharges — 6 Month Trend">
            {metrics.hasAdmissionTrend ? (
              <ResponsiveContainer width="100%" height={180}>
                <AreaChart
                  data={metrics.monthBuckets}
                  margin={{ top: 4, right: 8, bottom: 4, left: 0 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={{ fontSize: 11, borderRadius: 4, border: "1px solid #DDE2EC" }} />
                  <Area type="monotone" dataKey="admissions" stroke="#1B4FD8" fill="#EFF6FF" strokeWidth={2} name="Admissions" />
                  <Area type="monotone" dataKey="discharges" stroke="#16A34A" fill="#F0FDF4" strokeWidth={2} name="Discharges" />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <EmptyChartState message="No admission or discharge data available yet" />
            )}
          </Card>

          <Card title="Revenue — Charges vs Collections (₹ 000s)">
            {metrics.hasRevenueTrend ? (
              <ResponsiveContainer width="100%" height={180}>
                <BarChart
                  data={metrics.revBuckets}
                  margin={{ top: 4, right: 8, bottom: 4, left: 0 }}
                  barGap={3}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{ fontSize: 11, borderRadius: 4, border: "1px solid #DDE2EC" }}
                    formatter={(val) => `₹${val}K`}
                  />
                  <Bar dataKey="charges" fill="#1B4FD8" name="Total Charges" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="collections" fill="#16A34A" name="Collections" radius={[2, 2, 0, 0]} />
                  <Bar dataKey="denied" fill="#DC2626" name="Denied" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <EmptyChartState message="No billing revenue data available yet" />
            )}
          </Card>
        </div>

        {/* ED Flow + LOS */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card title="ED Patient Flow — Hourly (Today)">
            {metrics.hasEdFlow ? (
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={metrics.edFlow} margin={{ top: 4, right: 8, bottom: 4, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis
                    dataKey="hour"
                    tick={{ fontSize: 11, fill: "#94A3B8" }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(h) => `${h}:00`}
                  />
                  <YAxis tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={{ fontSize: 11, borderRadius: 4, border: "1px solid #DDE2EC" }} />
                  <Line type="monotone" dataKey="arrivals" stroke="#DC2626" strokeWidth={2} dot={false} name="Arrivals" />
                  <Line type="monotone" dataKey="dispositions" stroke="#16A34A" strokeWidth={2} dot={false} name="Dispositions" />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <EmptyChartState message="No ED visits recorded today" />
            )}
          </Card>

          <Card title="Average Length of Stay by Ward (Days)">
            {metrics.losData.length > 0 ? (
              <ResponsiveContainer width="100%" height={180}>
                <BarChart data={metrics.losData} layout="vertical" margin={{ top: 4, right: 40, bottom: 4, left: 0 }}>
                  <XAxis type="number" tick={{ fontSize: 11, fill: "#94A3B8" }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="dept" tick={{ fontSize: 11, fill: "#64748B" }} axisLine={false} tickLine={false} width={80} />
                  <Tooltip
                    contentStyle={{ fontSize: 11, borderRadius: 4, border: "1px solid #DDE2EC" }}
                    formatter={(val) => `${val} days`}
                  />
                  <Bar dataKey="actual" name="Actual LOS" fill="#1B4FD8" radius={[0, 2, 2, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <EmptyChartState message="No discharged stay data available" />
            )}
          </Card>
        </div>

        {/* Payer Mix + Lab TAT */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card title={`Payer Mix — ${period}`}>
            {metrics.payerMix.length > 0 ? (
              <div className="flex items-center gap-4">
                <ResponsiveContainer width={140} height={140}>
                  <PieChart>
                    <Pie data={metrics.payerMix} cx="50%" cy="50%" innerRadius={42} outerRadius={60} dataKey="value" paddingAngle={2}>
                      {metrics.payerMix.map((entry, i) => (
                        <Cell key={i} fill={entry.color} />
                      ))}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="flex-1 space-y-1.5">
                  {metrics.payerMix.map((p, i) => (
                    <div key={i} className="flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ backgroundColor: p.color }} />
                      <span className="text-[12px] text-gray-700 flex-1">{p.name}</span>
                      <span className="font-mono font-semibold text-[12px] text-gray-900">{p.value}%</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <EmptyChartState message="No billing claims available for payer mix" />
            )}
          </Card>

          <Card title="Laboratory Turnaround Time vs Target">
            {metrics.labTat.length > 0 ? (
              <div className="space-y-2.5">
                {metrics.labTat.map((l, i) => {
                  const pct = Math.min((l.actual / l.target) * 100, 100)
                  const ok = l.actual <= l.target
                  return (
                    <div key={i}>
                      <div className="flex items-center justify-between mb-0.5">
                        <span className="text-[12px] text-gray-700">{l.test}</span>
                        <div className="flex items-center gap-2">
                          <span className={`font-mono text-[11.5px] font-semibold ${ok ? "text-[#16A34A]" : "text-[#DC2626]"}`}>
                            {l.actual}m
                          </span>
                          <span className="text-[#94A3B8] text-[11px]">/ {l.target}m</span>
                          <span>{ok ? "✓" : "⚠"}</span>
                        </div>
                      </div>
                      <div className="h-1.5 bg-[#F1F5F9] rounded-full">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${pct}%`, backgroundColor: ok ? "#16A34A" : "#DC2626" }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <EmptyChartState message="No completed lab orders available" />
            )}
          </Card>
        </div>

        {/* Scorecard table */}
        <Card title={`Department Performance Scorecard — ${period}`}>
          {metrics.scorecard.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead>
                  <tr className="border-b border-[#DDE2EC] bg-[#F8FAFC]">
                    {["Department / Ward", "Active Beds", "Discharges", "Avg LOS", "Occupancy", "Collections"].map((h) => (
                      <th key={h} className="text-left px-3 py-2 text-[10.5px] font-semibold text-[#64748B] uppercase tracking-wider">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {metrics.scorecard.map((r, i) => (
                    <tr key={i} className="border-b border-[#F1F5F9] hover:bg-[#F8FAFC] transition-colors">
                      <td className="px-3 py-2.5 font-medium text-gray-800">{r.dept}</td>
                      <td className="px-3 py-2.5 font-mono">{r.adm}</td>
                      <td className="px-3 py-2.5 font-mono">{r.dc}</td>
                      <td className="px-3 py-2.5 font-mono">{r.los}</td>
                      <td className="px-3 py-2.5 font-mono">{r.occ}</td>
                      <td className="px-3 py-2.5 font-mono font-semibold text-gray-800">{r.coll}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyChartState message="No department metrics available yet" />
          )}
        </Card>
      </div>
    </div>
  )
}
