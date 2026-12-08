import React, { useMemo, useState } from "react"
import { Activity, ArrowRight, Bed, CheckCircle2, Clock3, Sparkles, CalendarClock, Gauge, Ruler, Scale, TestTube2, ClipboardList, Droplet, FlaskConical, HeartPulse, History, Pill, Search, Stethoscope, UserRound, Users } from "lucide-react"
import { DoctorPortalDatabase, type DoctorAccount, type DoctorNotification } from "../../services/doctorPortalDb"
import { LabOrderDatabase } from "../../services/labOrdersDb"
import { useLiveClinic } from "../../hooks/useLiveClinic"
import VisitTimeline from "./VisitTimeline"
import { useMediaQuery } from "../../hooks/useMediaQuery"

/**
 * "My Patients": the doctor's queue and a one-page summary of the selected patient, before the consultation itself.
 * Start Consultation (or Add Prescription) opens the Doctor Workspace on that patient; nothing is recorded here.
 */
export type ConsultationLaunch = { encounterId: string; step: "voice" | "sheet" }

type QueueFilter = "all" | "waiting" | "room" | "done"
type SubTab = "summary" | "history" | "meds" | "reports" | "vitals"

const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase() || "").join("") || "PT"

const timeOf = (iso: string) => (Number.isFinite(Date.parse(iso)) ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "")
const sameDay = (iso: string, day: Date) => Number.isFinite(Date.parse(iso)) && new Date(iso).toDateString() === day.toDateString()

function statusOf(n: DoctorNotification, done: boolean): { label: string; cls: string; Icon: React.ComponentType<{ className?: string }> } {
  if (done) return { label: "Completed", cls: "bg-[#DCFCE7] text-[#15803D]", Icon: CheckCircle2 }
  if (n.status === "Under Consultation") return { label: "In Progress", cls: "bg-[#FEF3C7] text-[#B45309]", Icon: Activity }
  return { label: "Waiting", cls: "bg-[#DBEAFE] text-[#1D4ED8]", Icon: Clock3 }
}

export default function MyPatients({ doctor, onStart, onOpenFullWorkspace }: { doctor: DoctorAccount; onStart: (launch: ConsultationLaunch) => void; onOpenFullWorkspace?: () => void }) {
  const { revision } = useLiveClinic()
  const [dateScope, setDateScope] = useState<"today" | "all">("all")
  const [filter, setFilter] = useState<QueueFilter>("all")
  const [query, setQuery] = useState("")
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [subTab, setSubTab] = useState<SubTab>("summary")
  // Phones show one thing at a time: the queue, or the chosen patient full-screen (with a back button).
  const isPhone = useMediaQuery("(max-width: 767px)")
  const [detailOpen, setDetailOpen] = useState(false)

  // One row per patient: their open visit if they have one, otherwise the latest. Every patient ever booked with the doctor is here.
  const { open, finished } = useMemo(() => {
    const openStatus = new Set(DoctorPortalDatabase.getNotifications(doctor.id).map((n) => n.encounterId))
    const byPatient = new Map<string, DoctorNotification>()
    for (const n of DoctorPortalDatabase.getNotifications(doctor.id, true)) {      // newest first
      const kept = byPatient.get(n.umr)
      if (!kept || (!openStatus.has(kept.encounterId) && openStatus.has(n.encounterId))) byPatient.set(n.umr, n)
    }
    const all = [...byPatient.values()]
    return { open: all.filter((n) => openStatus.has(n.encounterId)), finished: all.filter((n) => !openStatus.has(n.encounterId)) }
  }, [doctor.id, revision])

  const today = new Date()
  const inScope = (n: DoctorNotification) => dateScope === "all" || sameDay(n.arrivedAt, today)
  const scopedOpen = open.filter(inScope)
  const scopedDone = finished.filter(inScope)
  const waiting = scopedOpen.filter((n) => n.status !== "Under Consultation")
  const inRoom = scopedOpen.filter((n) => n.status === "Under Consultation")
  const counts = { all: scopedOpen.length + scopedDone.length, waiting: waiting.length, room: inRoom.length, done: scopedDone.length }

  const rows = useMemo(() => {
    const base = filter === "waiting" ? waiting : filter === "room" ? inRoom : filter === "done" ? scopedDone : [...scopedOpen, ...scopedDone]
    const q = query.trim().toLowerCase()
    return q ? base.filter((n) => [n.patientName, n.umr, n.opNumber].some((v) => (v || "").toLowerCase().includes(q))) : base
  }, [filter, query, scopedOpen, scopedDone, waiting, inRoom])

  const doneIds = new Set(finished.map((n) => n.encounterId))
  const selected = rows.find((n) => n.encounterId === pickedId) || rows[0]

  const context = useMemo(() => (selected ? DoctorPortalDatabase.getPatientContext(selected.umr, selected.encounterId) : null), [selected, revision])
  const labOrders = useMemo(() => (selected ? LabOrderDatabase.getOrdersForPatient(selected.umr) : []), [selected, revision])

  const hour = new Date().getHours()
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening"
  const filters: [QueueFilter, string][] = [["all", "All"], ["waiting", "Waiting"], ["room", "In Consultation"], ["done", "Completed"]]

  return (
    <div className="flex-1 flex flex-col lg:h-full lg:min-h-0 lg:overflow-hidden gap-3 p-3 lg:p-4 bg-[#F4F7FB]">
      <header className={`mp-rise shrink-0 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-none border border-[#E2E8F0] bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,.04)] ${isPhone && detailOpen ? "hidden" : ""}`}>
        <span className="flex h-9 w-9 items-center justify-center rounded-none bg-[#EAF2FF] text-[#1B4FD8]"><Stethoscope className="h-[18px] w-[18px]" /></span>
        <div className="mr-auto min-w-0">
          <h1 className="text-[15px] font-bold leading-tight text-[#0F172A]">Patient Consultation</h1>
          <p className="truncate text-[11.5px] text-[#64748B]">{greeting}, {doctor.name} · {today.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</p>
        </div>
        <div className="grid grid-cols-2 sm:flex items-center gap-2 w-full sm:w-auto">
          {([
            ["all", "All", counts.all, Users, "text-[#0F766E] bg-[#CCFBF1]"],
            ["waiting", "Waiting", counts.waiting, Clock3, "text-[#1D4ED8] bg-[#DBEAFE]"],
            ["room", "In consultation", counts.room, Activity, "text-[#B45309] bg-[#FEF3C7]"],
            ["done", "Completed", counts.done, CheckCircle2, "text-[#15803D] bg-[#DCFCE7]"],
          ] as [QueueFilter, string, number, React.ComponentType<{ className?: string }>, string][]).map(([key, label, count, Icon, tone]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`mp-lift inline-flex items-center gap-2 rounded-none border px-2.5 py-1.5 cursor-pointer ${filter === key ? "border-[#1B4FD8] bg-[#F5F9FF]" : "border-[#E2E8F0] bg-white"}`}
            >
              <span className={`flex h-6 w-6 items-center justify-center rounded-none ${tone}`}><Icon className="h-3.5 w-3.5" /></span>
              <span className="text-[15px] font-bold leading-none tabular-nums text-[#0F172A]">{count}</span>
              <span className="hidden max-md:inline xl:inline text-[12px] font-medium text-[#64748B]">{label}</span>
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <label className="inline-flex h-8 items-center gap-1.5 rounded-none border border-[#DDE2EC] bg-white px-2.5 text-[12px] font-semibold text-[#0F172A]">
            <CalendarClock className="h-3.5 w-3.5 text-[#1B4FD8]" />
            <select value={dateScope} onChange={(e) => setDateScope(e.target.value as "today" | "all")} className="bg-transparent outline-none cursor-pointer" aria-label="Date">
              <option value="today">Today</option>
              <option value="all">All dates</option>
            </select>
          </label>
          {onOpenFullWorkspace && (
            <button type="button" onClick={onOpenFullWorkspace} className="mp-lift inline-flex h-8 items-center gap-1.5 rounded-none border border-[#DDE2EC] bg-white px-2.5 text-[12px] font-semibold text-[#1B4FD8] hover:bg-[#F8FAFC] cursor-pointer">
              <Activity className="h-3.5 w-3.5" /> Live board &amp; inpatients
            </button>
          )}
        </div>
      </header>

      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)] gap-3">
        {/* ── Queue ── */}
        <aside className={`mp-rise flex min-h-[320px] lg:min-h-0 flex-col ${isPhone && detailOpen ? "hidden" : ""}  rounded-none border border-[#E2E8F0] bg-white shadow-[0_1px_2px_rgba(15,23,42,.04)]`} style={{ animationDelay: "80ms" }}>
          <div className="shrink-0 space-y-2.5 border-b border-[#EEF1F6] p-3">
            <div className="flex items-center justify-between">
              <h2 className="inline-flex items-center gap-1.5 text-[13px] font-bold text-[#0F172A]">
                <Users className="h-4 w-4 text-[#0F9488]" /> Patient Queue <span className="font-semibold text-[#64748B]">({rows.length})</span>
              </h2>
              <span className="inline-flex items-center gap-1.5 rounded-none bg-[#DCFCE7] px-2 py-0.5 text-[10.5px] font-semibold text-[#15803D]">
                <span className="relative flex h-1.5 w-1.5"><span className="mp-ping absolute inline-flex h-full w-full rounded-none bg-[#16A34A]" /><span className="relative inline-flex h-1.5 w-1.5 rounded-none bg-[#16A34A]" /></span> Live
              </span>
            </div>
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, MRN or UHID"
                aria-label="Search patients"
                className="h-8 w-full rounded-none border border-[#DDE2EC] bg-[#F8FAFC] pl-8 pr-3 text-[12px] transition-colors focus:border-[#1B4FD8] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1B4FD8]/15"
              />
            </div>
            <div className="flex gap-3 border-b border-[#EEF1F6]" role="tablist">
              {filters.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={filter === key}
                  onClick={() => setFilter(key)}
                  className={`-mb-px whitespace-nowrap border-b-2 pb-1.5 text-[11.5px] font-semibold cursor-pointer transition-colors ${filter === key ? "border-[#1B4FD8] text-[#1B4FD8]" : "border-transparent text-[#64748B] hover:text-[#0F172A]"}`}
                >
                  {label} ({counts[key]})
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5">
            {rows.length === 0 && (
              <div className="mp-rise py-10 text-center text-[#64748B]">
                <Users className="mx-auto h-6 w-6 text-[#CBD5E1]" />
                <p className="mt-2 text-[12px] font-semibold text-[#334155]">{query ? "No patient matches your search" : "No patients here yet"}</p>
                <p className="px-4 text-[11px]">{query ? "Try a name, MRN or OP number." : "Patients assigned to you appear as soon as reception books them."}</p>
              </div>
            )}
            {rows.map((n, idx) => {
              const st = statusOf(n, doneIds.has(n.encounterId))
              const active = selected?.encounterId === n.encounterId
              return (
                <button
                  key={`${filter}-${n.id}`}
                  type="button"
                  onClick={() => { setPickedId(n.encounterId); setSubTab("summary"); setDetailOpen(true) }}
                  style={{ animationDelay: `${Math.min(idx, 10) * 35}ms` }}
                  className={`mp-rise flex w-full items-center gap-2.5 rounded-none border-l-[3px] px-2.5 py-2 text-left cursor-pointer transition-colors ${active ? "border-l-[#1B4FD8] bg-[#EAF2FF]" : "border-l-transparent hover:bg-[#F8FAFC]"}`}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-none bg-gradient-to-br from-[#DBEAFE] to-[#BFDBFE] text-[11px] font-bold text-[#1D4ED8]">{initialsOf(n.patientName)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-semibold text-[#0F172A]">{n.patientName}</span>
                    <span className="block truncate text-[11px] text-[#64748B]">{n.umr} · {n.age || "—"}y {n.sex?.[0] || ""}</span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className="text-[10.5px] font-medium tabular-nums text-[#64748B]">{timeOf(n.arrivedAt)}</span>
                    <span className={`inline-flex items-center gap-1 rounded-none px-2 py-px text-[10px] font-semibold ${st.cls}`}><st.Icon className="h-2.5 w-2.5" />{st.label}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </aside>

        {/* ── Selected patient ── */}
        <section className={`min-h-0 min-w-0 lg:overflow-y-auto lg:pr-1 ${isPhone && !detailOpen ? "hidden" : ""}`}>
          {isPhone && detailOpen && (
            <button
              type="button"
              onClick={() => setDetailOpen(false)}
              className="mb-3 inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-4 text-[14px] font-semibold text-[#0F172A] shadow-[0_1px_3px_rgba(15,23,42,.12)] cursor-pointer"
            >
              <span aria-hidden="true">←</span> Patients
            </button>
          )}
          {!selected || !context ? (
            <div className="bg-white border border-[#E2E8F0] rounded-none p-12 text-center text-[#64748B]">
              <Stethoscope className="w-8 h-8 mx-auto text-[#CBD5E1]" />
              <p className="mt-3 text-[14px] font-semibold text-[#334155]">Select a patient</p>
              <p className="text-[12.5px]">Their summary appears here, ready to start the consultation.</p>
            </div>
          ) : (
            <PatientSummary
              key={selected.encounterId}
              n={selected}
              context={context}
              labOrders={labOrders}
              done={doneIds.has(selected.encounterId)}
              subTab={subTab}
              onSubTab={setSubTab}
              onStart={(step) => onStart({ encounterId: selected.encounterId, step })}
              doctorName={doctor.name}
              revision={revision}
            />
          )}
        </section>
      </div>
    </div>
  )
}

const card = "bg-white border border-[#E2E8F0] rounded-none shadow-[0_1px_2px_rgba(15,23,42,.04),0_8px_24px_rgba(15,23,42,.04)]"

function PatientSummary({
  n, context, labOrders, done, subTab, onSubTab, onStart, doctorName, revision,
}: {
  n: DoctorNotification
  context: NonNullable<ReturnType<typeof DoctorPortalDatabase.getPatientContext>>
  labOrders: ReturnType<typeof LabOrderDatabase.getOrdersForPatient>
  done: boolean
  subTab: SubTab
  onSubTab: (t: SubTab) => void
  onStart: (step: "voice" | "sheet") => void
  doctorName: string
  revision: number
}) {
  const { patient, consultations, isNewPatient } = context
  const allergies = (patient as { allergies?: string } | undefined)?.allergies
  const meds = Array.from(new Set(consultations.flatMap((c) => (c.medications || []).map((m) => `${m.name}${m.strength ? ` ${m.strength}` : ""}`))))
  const result = (pattern: RegExp) => {
    for (const order of [...labOrders].reverse()) {
      const t = order.tests.find((x) => pattern.test(x.name) && x.result)
      if (t) return `${t.result}${t.resultUnit ? ` ${t.resultUnit}` : ""}`
    }
    return "--"
  }
  const dob = patient?.dob && Number.isFinite(Date.parse(patient.dob)) ? new Date(patient.dob).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "--"
  const tabs: { id: SubTab; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "summary", label: "Patient Summary", Icon: ClipboardList },
    { id: "history", label: "Patient History", Icon: History },
    { id: "meds", label: "Current Medications", Icon: Pill },
    { id: "reports", label: "Reports", Icon: FlaskConical },
    { id: "vitals", label: "Vitals", Icon: HeartPulse },
  ]
  const v = n.vitals

  return (
    <div className="mp-slide-in space-y-4">
      <div className={`${card} p-4 space-y-3`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <span className="w-16 h-16 rounded-none bg-[#DBEAFE] text-[#1D4ED8] text-[15px] font-bold flex items-center justify-center shrink-0">{initialsOf(n.patientName)}</span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[17px] font-bold text-[#0F172A]">{n.patientName}</h2>
                <span className="rounded-none bg-[#DBEAFE] px-2.5 py-0.5 text-[10.5px] font-bold text-[#1D4ED8]">OPD</span>
                <span className={`rounded-none px-2.5 py-0.5 text-[10.5px] font-bold ${isNewPatient ? "bg-[#DCFCE7] text-[#15803D]" : "bg-[#EEF2FF] text-[#4338CA]"}`}>{isNewPatient ? "New" : "Revisit"}</span>
              </div>
              <div className="text-[12px] text-[#64748B] mt-1">MRN: {patient?.mrn || n.opNumber} <span className="px-1.5">|</span> UHID: {n.umr}</div>
            </div>
          </div>
          <div className="rounded-none border border-[#CCFBF1] bg-[#F0FDFA] px-3 py-2 min-w-[190px]">
            <div className="flex items-center gap-2 text-[12px] font-bold text-[#0F172A]"><CalendarClock className="w-4 h-4 text-[#0F766E]" /> Next Appointment</div>
            <div className="mt-2 text-[13px] font-bold text-[#0F172A]">Today, {timeOf(n.arrivedAt) || "--"}</div>
          </div>
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[#EEF1F6] border-t border-[#EEF1F6] pt-3">
          <div className="flex items-center gap-3 px-3"><UserRound className="w-5 h-5 text-[#64748B]" /><div className="text-[12px]"><div className="font-semibold text-[#0F172A]">{n.age} Years</div><div className="text-[#64748B]">{n.sex}</div></div></div>
          <div className="flex items-center gap-3 px-3 min-w-0"><Stethoscope className="w-5 h-5 text-[#64748B] shrink-0" /><div className="text-[12px] font-semibold text-[#0F172A] truncate" title={n.chiefComplaint}>{n.chiefComplaint || "General consultation"}</div></div>
          <div className="flex items-center gap-3 px-3"><Droplet className={`w-5 h-5 ${allergies ? "text-[#DC2626]" : "text-[#94A3B8]"}`} /><div className="text-[12px]"><div className={`font-semibold ${allergies ? "text-[#DC2626]" : "text-[#64748B]"}`}>Allergies</div><div className={allergies ? "text-[#DC2626]" : "text-[#64748B]"}>{allergies ? `(${allergies})` : "None recorded"}</div></div></div>
          <div className="flex items-center gap-3 px-3"><Bed className="w-5 h-5 text-[#64748B]" /><div className="text-[12px]"><div className="text-[#64748B]">{n.dept}</div><div className="font-semibold text-[#0F172A]">Room {n.room || "--"}</div></div></div>
        </div>
      </div>

      <div className={`${card} overflow-hidden`}>
        <div className="px-4 border-b border-[#E2E8F0] flex items-center gap-5 overflow-x-auto">
          {tabs.map(({ id, label, Icon }) => (
            <button key={id} type="button" onClick={() => onSubTab(id)} className={`py-2.5 text-[12px] font-semibold border-b-2 whitespace-nowrap inline-flex items-center gap-2 cursor-pointer transition-colors ${subTab === id ? "border-[#1B4FD8] text-[#1B4FD8]" : "border-transparent text-[#475569] hover:text-[#0F172A]"}`}>
              <Icon className="w-4 h-4" /> {label}
            </button>
          ))}
        </div>

        <div className="p-3 space-y-3">
          {subTab === "summary" && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 rounded-none border border-[#E2E8F0] p-4 space-y-3">
                  <h3 className="text-[12.5px] font-bold text-[#0F172A]">Patient Clinical Summary</h3>
                  <div className="flex items-start gap-4">
                    <span className="w-16 h-16 rounded-none bg-[#F1F5F9] text-[#94A3B8] flex items-center justify-center shrink-0"><UserRound className="w-8 h-8" /></span>
                    <div className="space-y-1.5 min-w-0">
                      <div className="text-[14px] font-bold text-[#0F172A]">{n.patientName}</div>
                      <div className="text-[12px] text-[#475569]">{n.age} Years • {n.sex} • MRN: {patient?.mrn || n.opNumber}</div>
                      {n.symptoms.length > 0 && <div className="flex flex-wrap gap-1.5">{n.symptoms.map((s) => <span key={s} className="rounded-none bg-[#DBEAFE] px-2.5 py-0.5 text-[11.5px] font-semibold text-[#1D4ED8]">{s}</span>)}</div>}
                      <p className="text-[12px] text-[#334155]">{n.chiefComplaint || "No chief complaint recorded at registration."}</p>
                    </div>
                  </div>
                </div>
                <div className="lg:col-span-5 rounded-none border border-[#E2E8F0] p-4 space-y-3">
                  <h3 className="text-[12.5px] font-bold text-[#0F172A]">Quick Actions</h3>
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      { label: "Start Consultation", Icon: Stethoscope, primary: true, run: () => onStart("voice") },
                      { label: "View Patient History", Icon: ClipboardList, run: () => onSubTab("history") },
                      { label: "View Reports", Icon: FlaskConical, run: () => onSubTab("reports") },
                      { label: "Add Prescription", Icon: Pill, run: () => onStart("sheet") },
                    ].map(({ label, Icon, primary, run }) => (
                      <button key={label} type="button" onClick={run} className={`mp-lift rounded-none border p-3 text-center cursor-pointer ${primary ? "border-[#93C5FD] bg-[#EAF2FF] text-[#1D4ED8]" : "border-[#E2E8F0] bg-white text-[#0F172A] hover:border-[#CBD5E1]"}`}>
                        <Icon className="w-5 h-5 mx-auto mb-1.5" />
                        <span className="text-[11.5px] font-bold">{label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="rounded-none border border-[#E2E8F0] p-4">
                <div className="text-[12px] font-bold text-[#0F172A] mb-3 inline-flex items-center gap-2"><ClipboardList className="w-4 h-4 text-[#0F9488]" /> Key Information</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 divide-x divide-[#EEF1F6]">
                  {([
                    ["DOB", dob, CalendarClock],
                    ["Weight", v?.weight || "--", Scale],
                    ["Height", (patient as { height?: string } | undefined)?.height || "--", Ruler],
                    ["Creatinine", result(/creatinine/i), TestTube2],
                    ["LFT", result(/lft|liver function|sgpt|alt/i), Activity],
                    ["BP", v?.bp || "--", Gauge],
                  ] as [string, string, React.ComponentType<{ className?: string }>][]).map(([label, value, Icon]) => (
                    <div key={label} className="flex items-center gap-3 px-3 py-1">
                      <Icon className="w-5 h-5 text-[#64748B] shrink-0" />
                      <div><div className="text-[11px] text-[#64748B]">{label}</div><div className="text-[12px] font-bold text-[#0F172A]">{value}</div></div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {subTab === "history" && <VisitTimeline umr={n.umr} doctorName={doctorName} revision={revision} />}

          {subTab === "meds" && (meds.length === 0
            ? <Empty text="No previous medications on file." />
            : <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">{meds.map((m) => <li key={m} className="rounded-none border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[12px] font-medium text-[#0F172A]">{m}</li>)}</ul>)}

          {subTab === "reports" && (labOrders.length === 0
            ? <Empty text="No laboratory orders or reports on record." />
            : <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0] rounded-none">{labOrders.map((o) => (
                <div key={o.id} className="px-4 py-3 text-[12px]">
                  <div className="font-mono font-semibold text-[#0F172A]">{o.id} <span className="font-sans font-normal text-[#64748B]">· {o.status}</span></div>
                  {o.tests.map((t) => <div key={t.id} className="flex justify-between text-[11.5px] text-[#475569]"><span>{t.name}</span><span className="font-mono">{t.result ? `${t.result} ${t.resultUnit || ""}` : t.status}</span></div>)}
                </div>))}</div>)}

          {subTab === "vitals" && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
              {[["BP", v?.bp], ["Pulse", v?.pulse], ["Temp", v?.temp], ["SpO₂", v?.spo2], ["Weight", v?.weight]].map(([label, value]) => (
                <div key={label} className="rounded-none border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2"><div className="text-[10.5px] font-bold uppercase text-[#94A3B8]">{label}</div><div className="font-mono text-[12px] font-semibold text-[#0F172A]">{value || "--"}</div></div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="rounded-none border border-[#BAE6FD] bg-gradient-to-r from-[#F0F9FF] to-[#E0F2FE] px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-[0_1px_2px_rgba(15,23,42,.04)]">
        <div className="flex items-center gap-3">
          <Stethoscope className="w-6 h-6 text-[#1B4FD8]" />
          <div>
            <div className="text-[12.5px] font-bold text-[#0F172A]">{done ? `${n.patientName}'s consultation is complete` : `Ready to start consultation with ${n.patientName}?`}</div>
            <div className="text-[11.5px] text-[#475569]">{done ? "Open it again to review the prescription." : "Review the patient details and click on “Start Consultation” to begin."}</div>
          </div>
        </div>
        <button type="button" onClick={() => onStart("voice")} className={`mp-lift group h-9 px-4 rounded-none bg-[#1B4FD8] hover:bg-[#1E40AF] text-white text-[12px] font-bold cursor-pointer inline-flex items-center gap-2 ${done ? "" : "mp-glow"}`}>
          {done ? "Open Consultation" : "Start Consultation"}
          <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
        </button>
      </div>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="py-3 text-[12px] italic text-[#64748B]">{text}</p>
}
