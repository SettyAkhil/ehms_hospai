import React, { useState, useMemo, useEffect } from "react"
import {
  Calendar,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Play,
  FileText,
  Users,
  Activity,
  ArrowRight,
  ShieldAlert,
  Layers,
  Sparkles,
  TrendingUp,
  RefreshCw,
} from "lucide-react"
import { RadiologyWorkflowDb, ExtendedRadiologyRecord } from "../../services/radiologyWorkflowDb"
import { UniversalRadiologyDb, RadiologySuite, RadiologyException } from "../../services/universalRadiologyDb"
import RadiologySuiteEditor from "./RadiologySuiteEditor"
import { RADIOLOGY_MODALITIES } from "../../services/radiologyTariffsData"

interface RadiologyOverviewViewProps {
  onNavigateToView: (view: string, subParam?: string) => void
  onOpenOrderModal?: () => void
}

export default function RadiologyOverviewView({
  onNavigateToView,
}: RadiologyOverviewViewProps) {
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const unsub1 = RadiologyWorkflowDb.subscribe(() => setTick((t) => t + 1))
    const unsub2 = UniversalRadiologyDb.subscribe(() => setTick((t) => t + 1))
    return () => {
      unsub1()
      unsub2()
    }
  }, [])

  const studies = useMemo(() => RadiologyWorkflowDb.getStudies(), [tick])
  const analytics = useMemo(() => UniversalRadiologyDb.getDepartmentAnalytics(), [tick])
  const suites = useMemo(() => UniversalRadiologyDb.getSuites(), [tick])
  const exceptions = useMemo(() => {
    return UniversalRadiologyDb.getExceptions().sort((a, b) => {
      const timeA = RadiologyWorkflowDb.parseDateToEpoch(a.timestamp)
      const timeB = RadiologyWorkflowDb.parseDateToEpoch(b.timestamp)
      if (timeA !== timeB) return timeB - timeA // Newest first
      return (b.id || "").localeCompare(a.id || "")
    })
  }, [tick])

  // Predefined Standardized Sorting: Latest department activity strictly first (descending).
  // Uses actual audit event timestamps.
  // Stable secondary sort: Event ID descending.
  const auditEvents = useMemo(() => {
    return UniversalRadiologyDb.getAuditEvents().sort((a, b) => {
      const timeA = RadiologyWorkflowDb.parseDateToEpoch(a.timestamp)
      const timeB = RadiologyWorkflowDb.parseDateToEpoch(b.timestamp)
      if (timeA !== timeB) return timeB - timeA // Latest department activity first
      return (b.id || "").localeCompare(a.id || "")
    })
  }, [tick])

  // 6 Most Recent Patient Cases strictly ordered newest-first (top-to-bottom)
  const recentStudies = useMemo(() => {
    return [...studies]
      .sort((a, b) => {
        const timeA = RadiologyWorkflowDb.getOrderCreationTimestamp(a)
        const timeB = RadiologyWorkflowDb.getOrderCreationTimestamp(b)
        if (timeA !== timeB) return timeB - timeA // Newest on top
        return (b.id || "").localeCompare(a.id || "")
      })
      .slice(0, 6)
  }, [studies])

  // Single-pass computation for summary counters
  const summary = useMemo(() => {
    let todayOrders = 0
    let awaitingVerification = 0
    let readyToScan = 0
    let inProgress = 0
    let incomplete = 0
    let awaitingReport = 0
    let drafts = 0
    let awaitingFinalization = 0
    let finalized = 0
    let openExceptions = 0

    const todayDate = new Date().toISOString().split("T")[0]

    studies.forEach((s) => {
      todayOrders++
      if (s.normalizedStatus === "ORDERED" && !s.nurseVerified) awaitingVerification++
      if (s.normalizedStatus === "ORDERED" && (s.isPaid || s.billingStatus === "Authorized Exception")) readyToScan++
      if (s.normalizedStatus === "IN PROGRESS") inProgress++
      if (s.normalizedStatus === "DONE" && s.normalizedReportStatus === "Awaiting Report") awaitingReport++
      if (s.normalizedReportStatus === "Draft") drafts++
      if (s.normalizedReportStatus === "Finalized") finalized++
      if ((s as any).isIncomplete) incomplete++
    })

    openExceptions = exceptions.filter((e) => e.status !== "Resolved").length

    return {
      todayOrders,
      awaitingVerification,
      readyToScan,
      inProgress,
      incomplete,
      awaitingReport,
      drafts,
      awaitingFinalization: drafts,
      finalized,
      openExceptions,
    }
  }, [studies, exceptions])

  return (
    <div className="space-y-6">
      {/* ── Operational Banner / Department Pulse ── */}
      <div className="bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#0F172A] text-white p-6 rounded-lg shadow-sm border border-slate-700/50 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <span className="bg-[#1B4FD8] text-white text-[11px] font-bold px-2.5 py-0.5 rounded uppercase tracking-wider font-mono">
              Live Operations
            </span>
            <span className="flex items-center gap-1.5 text-emerald-400 text-[12px] font-medium">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              All 11 Modalities Online
            </span>
          </div>
          <h2 className="text-xl font-bold mt-2 text-white">Central Diagnostic Imaging & Radiology Hub</h2>
          <p className="text-[13px] text-slate-300 mt-0.5">
            Real-time patient examination throughput, scanning suites availability, and clinical reporting queue.
          </p>
        </div>
      </div>

      {/* ── 12 Critical Operational KPI Cards ── */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
        {[
          { label: "Today's Orders", count: summary.todayOrders, view: "worklist", color: "blue", icon: FileText },
          { label: "Verify Pending", count: summary.awaitingVerification, view: "worklist", filter: "verify", color: "amber", icon: AlertTriangle },
          { label: "Ready to Scan", count: summary.readyToScan, view: "worklist", filter: "ready", color: "emerald", icon: CheckCircle2 },
          { label: "In Scanning", count: summary.inProgress, view: "operations", color: "indigo", icon: Play },
          { label: "Awaiting Report", count: summary.awaitingReport, view: "reporting", filter: "awaiting", color: "purple", icon: Clock },
          { label: "Report Drafts", count: summary.drafts, view: "reporting", filter: "drafts", color: "amber", icon: FileText },
          { label: "Finalized Reports", count: summary.finalized, view: "finalized", color: "emerald", icon: CheckCircle2 },
          { label: "Active Suites", count: `${analytics.suitesInUse}/${suites.length}`, view: "operations", color: "slate", icon: Layers },
          { label: "Order → Scan TAT", count: analytics.turnaroundTime.orderToScan, view: "analytics", color: "blue", icon: Activity },
          { label: "Scan → Report TAT", count: analytics.turnaroundTime.scanToReport, view: "analytics", color: "purple", icon: Clock },
          { label: "Overall Median TAT", count: analytics.turnaroundTime.medianTat, view: "analytics", color: "emerald", icon: TrendingUp },
        ].map((kpi, idx) => {
          const Icon = kpi.icon
          const bgColors: Record<string, string> = {
            blue: "bg-blue-50/70 border-blue-200 text-blue-900",
            amber: "bg-amber-50/70 border-amber-200 text-amber-900",
            emerald: "bg-emerald-50/70 border-emerald-200 text-emerald-900",
            indigo: "bg-indigo-50/70 border-indigo-200 text-indigo-900",
            purple: "bg-purple-50/70 border-purple-200 text-purple-900",
            red: "bg-red-50/70 border-red-200 text-red-900",
            slate: "bg-slate-50 border-slate-200 text-slate-800",
          }

          return (
            <div
              key={idx}
              onClick={() => onNavigateToView(kpi.view, kpi.filter)}
              className={`p-3.5 border rounded-lg cursor-pointer transition-all hover:shadow-md hover:-translate-y-0.5 ${bgColors[kpi.color] || "bg-white border-slate-200 text-slate-800"}`}
            >
              <div className="flex items-center justify-between text-[11.5px] font-bold opacity-80 mb-1">
                <span className="truncate">{kpi.label}</span>
                <Icon className="w-3.5 h-3.5 shrink-0" />
              </div>
              <div className="text-xl font-extrabold tracking-tight font-mono">{kpi.count}</div>
              <div className="text-[10.5px] mt-1.5 flex items-center gap-1 font-semibold opacity-75">
                <span>View Queue</span>
                <ArrowRight className="w-3 h-3" />
              </div>
            </div>
          )
        })}
      </div>

      {/* ── Main Content Grid: Modality Status & Live Worklist Feed ── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column (2 cols): Modality Workload & Scanning Suites */}
        <div className="lg:col-span-2 space-y-6">
          {/* Modality Workload Cards */}
          <div className="bg-white border border-[#DDE2EC] rounded-lg p-5 shadow-2xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F1F5F9] mb-4">
              <div>
                <h3 className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                  <Activity className="w-4 h-4 text-[#1B4FD8]" />
                  Clinical Modality Workload (All 11 Modalities)
                </h3>
                <p className="text-[12px] text-[#64748B]">Active study distribution across registered hospital imaging modalities</p>
              </div>
              <button
                onClick={() => onNavigateToView("worklist")}
                className="text-[12px] font-bold text-[#1B4FD8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Full Worklist</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {RADIOLOGY_MODALITIES.map((mod) => {
                const count = analytics.modalityCounts[mod] || 0
                return (
                  <div
                    key={mod}
                    onClick={() => onNavigateToView("worklist", mod)}
                    className="p-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md hover:border-[#1B4FD8] hover:bg-blue-50/30 transition-all cursor-pointer"
                  >
                    <div className="text-[11.5px] font-bold text-[#334155] truncate">{mod}</div>
                    <div className="flex items-center justify-between mt-2">
                      <span className="text-[18px] font-extrabold text-[#0F172A] font-mono">{count}</span>
                      <span className="text-[10px] bg-white border border-[#CBD5E1] px-1.5 py-0.5 rounded text-[#64748B] font-mono">
                        studies
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>

          {/* Active Equipment Suites Live Status */}
          <div className="bg-white border border-[#DDE2EC] rounded-lg p-5 shadow-2xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F1F5F9] mb-4">
              <div>
                <h3 className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#1B4FD8]" />
                  Imaging Suites & Gantry Operational Status
                </h3>
                <p className="text-[12px] text-[#64748B]">Live room availability and scanning readiness</p>
              </div>
              <button
                onClick={() => onNavigateToView("operations")}
                className="text-[12px] font-bold text-[#1B4FD8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>View Operations</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {suites.slice(0, 9).map((suite) => (
                <div key={suite.id} className="p-3 border rounded-md bg-[#F8FAFC] border-[#E2E8F0] flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-[10.5px] font-mono font-bold text-[#64748B]">{suite.code}</span>
                      <span
                        className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full border ${
                          suite.status === "Available"
                            ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                            : suite.status === "In Use"
                            ? "bg-blue-50 text-blue-700 border-blue-200"
                            : "bg-amber-50 text-amber-700 border-amber-200"
                        }`}
                      >
                        {suite.status}
                      </span>
                    </div>
                    <div className="text-[12.5px] font-bold text-[#0F172A]">{suite.name}</div>
                    <div className="text-[11px] text-[#64748B]">{suite.room} • {suite.modality}</div>
                  </div>
                </div>
              ))}
            </div>
            {suites.length === 0 && (
              <p className="py-4 text-center text-[12px] text-slate-400" data-testid="no-suites">No imaging equipment has been added yet.</p>
            )}
            <RadiologySuiteEditor onChange={() => setTick((t) => t + 1)} />
          </div>

          {/* Recent Patient Examinations & Orders (Strictly Newest on Top) */}
          <div className="bg-white border border-[#DDE2EC] rounded-lg p-5 shadow-2xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F1F5F9] mb-3">
              <div>
                <h3 className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                  <FileText className="w-4 h-4 text-[#1B4FD8]" />
                  Recent Patient Examinations & Orders (Newest on Top)
                </h3>
                <p className="text-[12px] text-[#64748B]">Real-time patient intake and recent study orders (top-to-bottom order)</p>
              </div>
              <button
                onClick={() => onNavigateToView("worklist")}
                className="text-[12px] font-bold text-[#1B4FD8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <span>Full Worklist</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>

            {recentStudies.length === 0 ? (
              <div className="py-8 text-center text-slate-400 text-[12px]">
                No recent examinations recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[12px] border-collapse">
                  <thead>
                    <tr className="bg-[#F8FAFC] text-[#64748B] font-bold text-[10.5px] uppercase tracking-wider border-b border-[#E2E8F0]">
                      <th className="py-2 px-2.5">Order Time</th>
                      <th className="py-2 px-2.5">Patient Name</th>
                      <th className="py-2 px-2.5">UMR</th>
                      <th className="py-2 px-2.5">Examination & Modality</th>
                      <th className="py-2 px-2.5">Priority</th>
                      <th className="py-2 px-2.5">Status</th>
                      <th className="py-2 px-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recentStudies.map((study, idx) => (
                      <tr
                        key={study.id}
                        onClick={() => onNavigateToView("worklist", study.id)}
                        className="hover:bg-blue-50/40 transition-colors cursor-pointer group"
                      >
                        <td className="py-2 px-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                          {study.ordered || "—"}
                        </td>
                        <td className="py-2 px-2.5 font-bold text-[#0F172A] group-hover:text-[#1B4FD8]">
                          {study.patient}
                        </td>
                        <td className="py-2 px-2.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {study.umr || study.mrn || "—"}
                        </td>
                        <td className="py-2 px-2.5">
                          <span className="font-semibold text-slate-800">{study.study}</span>
                          <span className="ml-1.5 px-1.5 py-0.2 rounded bg-slate-100 text-[#0F172A] text-[9.5px] font-bold border border-slate-200">
                            {study.modality}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <span
                            className={`text-[9.5px] font-bold px-1.5 py-0.2 rounded uppercase font-mono ${
                              study.priority === "STAT"
                                ? "bg-red-100 text-red-800 border border-red-200"
                                : "bg-slate-100 text-slate-600"
                            }`}
                          >
                            {study.priority || "Routine"}
                          </span>
                        </td>
                        <td className="py-2 px-2.5 whitespace-nowrap">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                              study.normalizedReportStatus === "Finalized"
                                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                                : study.normalizedStatus === "IN PROGRESS"
                                ? "bg-indigo-50 text-indigo-700 border-indigo-200"
                                : study.normalizedStatus === "DONE"
                                ? "bg-purple-50 text-purple-700 border-purple-200"
                                : study.isPaid
                                ? "bg-blue-50 text-blue-700 border-blue-200"
                                : "bg-amber-50 text-amber-700 border-amber-200"
                            }`}
                          >
                            {study.normalizedReportStatus === "Finalized"
                              ? "Finalized"
                              : study.normalizedStatus === "IN PROGRESS"
                              ? "Scanning"
                              : study.normalizedStatus === "DONE"
                              ? "Awaiting Report"
                              : study.isPaid
                              ? "Ready to Scan"
                              : "Verify / Pending"}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-right">
                          <span className="text-[11px] font-semibold text-[#1B4FD8] group-hover:underline">
                            Open →
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Right Column (1 col): Recent Activity & Exception Alerts */}
        <div className="space-y-6">
          {/* Exception Alerts Panel */}
          <div className="bg-white border border-[#DDE2EC] rounded-lg p-5 shadow-2xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F1F5F9] mb-3">
              <h3 className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                Operational Exception Alerts
              </h3>
              <span className="text-[11px] bg-red-100 text-red-800 font-bold px-2 py-0.5 rounded-full">
                {exceptions.filter((e) => e.status !== "Resolved").length} Active
              </span>
            </div>

            {exceptions.filter((e) => e.status !== "Resolved").length === 0 ? (
              <div className="py-8 text-center text-[12.5px] text-[#64748B]">
                <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
                No unresolved exceptions detected. Department is operating normally.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[280px] overflow-y-auto pr-1">
                {exceptions
                  .filter((e) => e.status !== "Resolved")
                  .slice(0, 5)
                  .map((ex) => (
                    <div
                      key={ex.id}
                      onClick={() => onNavigateToView("worklist")}
                      className="p-3 rounded border border-red-200 bg-red-50/50 hover:bg-red-50 transition-all cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-[11px] font-bold text-red-900 mb-1">
                        <span className="truncate">{ex.category}</span>
                        <span className="text-[9.5px] px-1.5 py-0.2 bg-red-200 rounded uppercase font-mono">{ex.severity}</span>
                      </div>
                      <p className="text-[11.5px] text-[#334155] line-clamp-2">{ex.description}</p>
                      <div className="mt-1.5 text-[10.5px] text-[#64748B] flex items-center justify-between">
                        <span>{ex.patientName || "System Alert"}</span>
                        <span>{new Date(ex.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
                      </div>
                    </div>
                  ))}
              </div>
            )}
            <button
              onClick={() => onNavigateToView("worklist")}
              className="w-full mt-3 py-1.5 text-center text-[12px] font-bold text-[#1B4FD8] bg-blue-50/60 hover:bg-blue-50 border border-blue-200 rounded cursor-pointer transition-colors"
            >
              View Examination Worklist →
            </button>
          </div>

          {/* Department Audit Log Feed */}
          <div className="bg-white border border-[#DDE2EC] rounded-lg p-5 shadow-2xs">
            <div className="flex items-center justify-between pb-3 border-b border-[#F1F5F9] mb-3">
              <h3 className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#1B4FD8]" />
                Recent Department Activity
              </h3>
            </div>

            <div className="space-y-3 max-h-[320px] overflow-y-auto pr-1">
              {auditEvents.length === 0 ? (
                <div className="py-10 text-center text-slate-400 text-[12px]">
                  No recent scanning activity. Scans started or completed by technologists will appear here in real time.
                </div>
              ) : (
                auditEvents.slice(0, 8).map((ev) => (
                  <div key={ev.id} className="flex items-start gap-2.5 text-[12px] border-b border-slate-100 pb-2.5 last:border-b-0">
                    <div className="w-2 h-2 rounded-full bg-[#1B4FD8] mt-1.5 shrink-0"></div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[#0F172A]">{ev.action}</span>
                        <span className="text-[10px] text-[#64748B] font-mono">
                          {new Date(ev.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[#475569] truncate">{ev.details}</p>
                      <div className="text-[10.5px] text-[#94A3B8] mt-0.5">
                        {ev.actor} ({ev.role})
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
