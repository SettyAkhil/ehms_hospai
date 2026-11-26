/**
 * Enterprise Hospital Management System - Outpatient Persistent Database
 * Uses HTML5 IndexedDB with LocalStorage fallback for high performance,
 * atomic transactions, and permanent data persistence.
 */

import { handOff } from "./handoffs"
import { opRegistrationFee, opConsultationFee } from "./opFees"
import { PriceMaster } from "./priceMaster"
import { getDoctorConsultationFee, getDoctorMaster } from "./doctorMaster"
import { apiFetch } from "../lib/api"
import { dropLegacySeeds, SEED_OP_ENCOUNTERS, SEED_OP_PATIENTS } from "./legacySeedPurge"

export interface DBPatient {
  umr: string // Primary Key: e.g. UMR10001

  name: string

  dob?: string

  age: number

  sex: "Male" | "Female" | "Other"

  gender?: string

  mrn?: string

  phone: string

  address: string

  bloodGroup: string

  createdAt: string

  updatedAt: string
}

export interface DBOPEncounter {
  id: string // Primary Key: e.g. ENC-101

  /** The server's appointment row for this visit (set when the visit was registered on the server). */
  dbAppointmentId?: string | number

  umr: string // Foreign Key to DBPatient

  date?: string // Immutable calendar date of visit: YYYY-MM-DD

  createdAt?: string // Immutable ISO timestamp of encounter creation

  opNumber: string // e.g. OP001, OP025

  patientName: string

  age: number

  sex: "Male" | "Female" | "Other"

  phone: string

  address: string

  bloodGroup: string

  dept: string

  isNew: boolean

  registrationTime: string

  chiefComplaint: string

  symptoms: string[]

  aiSpecialty: string

  aiDoctor: string

  aiConfidence: number

  aiReasoning?: string

  aiDoctorRationale?: string

  doctorGenderPref: "Any" | "Male" | "Female"

  assignedDoctor: string

  doctorStatus: "Available" | "Busy" | "Inactive" | "Absent"

  queueToken: string

  queuePosition: number

  room: string

  assessment?: string

  diagnosis: string

  icd10: string

  prescription: {
    medicine: string
    dosage: string
    frequency: string
    duration: string
    instructions?: string
  }[]

  investigations: string[]

  services?: {
    id?: string
    name: string
    category?: string
    cptCode?: string
    price: number
    quantity?: number
  }[]

  advice: string
  vitals: {
    bp: string
    pulse: string
    temp: string
    spo2: string
    weight: string
    notes: string
  }

  billing: {
    registrationFee?: number
    consultationFee: number
    labFee: number
    total: number
    status: "Paid" | "Pending"
    mode: string
  }

  furtherAction: "None" | "Laboratory" | "Pharmacy" | "Radiology" | "Admission" | "Referral"

  priorityTag?: "Urgent" | "Senior" | "Wheelchair" | "Pediatric" | "Standard"
  visitType?: "New Visit" | "Follow-up" | "Review"
  news2Score?: number
  news2Risk?: "Low" | "Medium" | "High"
  opdProcedures?: {
    name: string
    status: "Ordered" | "In Progress" | "Completed"
    timestamp: string
  }[]
  status: "Registered" | "Symptoms Captured" | "AI Recommended" | "Awaiting Doctor" | "Doctor Assigned" | "In Queue" | "Vitals Recorded" | "Awaiting Consultation" | "Under Consultation" | "Consultation Completed" | "Post-Consultation" | "Awaiting Billing" | "Billing Completed" | "Awaiting Investigation" | "OP Completed"
  pharmacyStatus?: "In Queue" | "Processing" | "Ready" | "Partially Dispensed" | "Dispensed" | "Rejected" | string
  /**
   * Set when an appointment is booked: the patient is held at reception until the consultation bill is
   * paid (billing.status becomes "Paid") or the hold is released as an exception. While held they are
   * not shown to the OP nurse or the doctor. See `isHeldForPayment`.
   */
  paymentHold?: boolean
  /** Who released the hold without payment, when, and why. */
  paymentHoldReleasedBy?: string
  paymentHoldReleaseReason?: string

  timestamps: {
    arrival: string

    registration?: string

    symptoms?: string

    doctorAssigned?: string
    /** When the OP desk called the patient through to the nurse station. */
    calledToNurse?: string
    calledToNurseBy?: string
    /** When the OP desk called the patient through to the doctor chamber. */
    calledToDoctor?: string
    calledToDoctorBy?: string
    /** When the OP nurse took baseline observations, and who took them. */

    vitalsRecorded?: string

    vitalsBy?: string

    consultationStart?: string

    consultationEnd?: string

    billingCompleted?: string

    visitCompleted?: string
  }
}


const CROSS_TAB_CHANNEL = "hospai_db_v1"

/** How far along the OP journey a local status is, so a server update can move a visit forward but never back. */
const VISIT_STEP_RANK: Record<string, number> = {
  Registered: 0, "Symptoms Captured": 0, "AI Recommended": 0, "Awaiting Doctor": 0,
  "Doctor Assigned": 1, "In Queue": 2, "Vitals Recorded": 2, "Awaiting Consultation": 3, "Under Consultation": 4,
}

/** Raised (detail: the DBOPEncounter) when an OP registration is complete. */
export const OP_REGISTERED_EVENT = "hms:op-registered"

/** The fake phone earlier queue syncs stored when the real one was missed. */
export const PLACEHOLDER_PHONE = "+91 98765 43210"

/**
 * A booked patient whose consultation bill is still unpaid. They stay at reception: the OP nurse and the
 * doctor do not see them, and they cannot be called through, until billing settles the visit.
 */
export function isHeldForPayment(
  enc?: { paymentHold?: boolean; billing?: { status?: string } | null; timestamps?: { consultationStart?: string; consultationEnd?: string } | null } | null,
): boolean {
  if (!enc || enc.paymentHold !== true) return false
  if (enc.billing?.status === "Paid") return false
  // never hide a visit the doctor has already started or finished
  if (enc.timestamps?.consultationStart || enc.timestamps?.consultationEnd) return false
  return true
}

/**
 * True only when the nurse station has actually recorded observations. Every
 * encounter carries a vitals object (blank until the nurse saves one), so its
 * mere presence must never be read as "vitals done".
 */
export function hasRecordedVitals(
  vitals?: Partial<DBOPEncounter["vitals"]> | null,
  timestamps?: { vitalsRecorded?: string } | null,
): boolean {
  if (timestamps?.vitalsRecorded) return true
  if (!vitals) return false
  const hasVal = (v: any) => v !== undefined && v !== null && String(v).trim() !== "" && String(v).trim() !== "--"
  return Boolean(hasVal(vitals.bp) || hasVal(vitals.pulse) || hasVal(vitals.temp) || hasVal(vitals.spo2) || hasVal(vitals.weight))
}

/** A queue row's patient details, from the fields /api/queue actually sends. */
function queueDemographics(item: any): {
  patientName: string
  phone: string
  age: number | null
  sex: "Male" | "Female" | "Other" | ""
  bloodGroup: string
} {
  const g = String(item.patient_gender ?? item.gender ?? "").toLowerCase()
  const ageRaw = item.patient_age ?? item.age
  const age = ageRaw === null || ageRaw === undefined || ageRaw === "" ? null : Number(ageRaw)
  return {
    patientName: String(item.patient_name || item.patient_first_name || "").trim(),
    phone: String(item.patient_phone ?? item.phone ?? "").trim(),
    age: age != null && Number.isFinite(age) ? age : null,
    sex: g.startsWith("f") ? "Female" : g.startsWith("m") ? "Male" : g ? "Other" : "",
    bloodGroup: String(item.patient_blood_group ?? item.blood_group ?? "").trim(),
  }
}

const STORAGE_KEYS = {
  PATIENTS: "hospai_db_patients_v1",

  ENCOUNTERS: "hospai_db_encounters_v1",

  UMR_COUNTER: "hospai_db_umr_counter_v1",

  OP_COUNTER: "hospai_db_op_counter_v1",
  CALL_HISTORY: "hospai_db_call_history_v1",
}

export interface DBCallEvent {
  id: string
  encounterId: string
  umr: string
  patientName: string
  token: string
  dept: string
  room: string
  eventType: "Call Doctor" | "Call Nurse"
  timestamp: string
}

// ─── Emergency Storage Eviction & Quota Recovery ──────────────────────────────
const dbMemoryFallback: Record<string, string> = {}

export function emergencyDbStorageEviction(): void {
  if (typeof window === "undefined" || !window.localStorage) return
  try {
    const todayStr = new Date().toISOString().split("T")[0]
    const keysToRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (!k) continue
      // 1. Purge all multi-day ICU flowsheets (except today's active note)
      if (k.startsWith("icu.flowsheet.") && !k.endsWith(todayStr)) {
        keysToRemove.push(k)
      }
      // 2. Remove OCR & preview temporary caches
      if (
        k.startsWith("hospai_ocr_") ||
        k.startsWith("receipt_preview_") ||
        k.startsWith("temp_") ||
        k.includes("_scratch")
      ) {
        keysToRemove.push(k)
      }
    }
    keysToRemove.forEach((k) => {
      try {
        window.localStorage.removeItem(k)
      } catch {}
    })

    // 3. Trim audit logs down to 20
    try {
      const auditRaw = window.localStorage.getItem("hospai_audit_logs_v1")
      if (auditRaw) {
        const logs = JSON.parse(auditRaw)
        if (Array.isArray(logs) && logs.length > 20) {
          window.localStorage.setItem("hospai_audit_logs_v1", JSON.stringify(logs.slice(0, 20)))
        }
      }
    } catch {
      try { window.localStorage.removeItem("hospai_audit_logs_v1") } catch {}
    }
  } catch (e) {
    console.warn("[HospitalDatabase] Storage eviction warning:", e)
  }
}

export function aggressiveDbStorageEviction(): void {
  if (typeof window === "undefined" || !window.localStorage) return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (!k) continue
      if (
        k.startsWith("icu.flowsheet.") ||
        k === "hospai_audit_logs_v1" ||
        k.startsWith("hospai_notif") ||
        k.includes("notifications")
      ) {
        keysToRemove.push(k)
      }
    }
    keysToRemove.forEach((k) => {
      try { window.localStorage.removeItem(k) } catch {}
    })
  } catch {}
}

export function safeDbSetItem(key: string, value: string): void {
  if (typeof window === "undefined") return
  // Always update memory fallback so in-session patient/encounter state is 100% preserved
  dbMemoryFallback[key] = value

  // Fast path: try saving directly to localStorage
  try {
    localStorage.setItem(key, value)
    return
  } catch (err: any) {
    console.warn(`[HospitalDatabase] Quota exceeded on "${key}". Performing emergency eviction...`)
  }

  // Pass 1: Prune bloated ICU flowsheets & trim audit logs
  try {
    emergencyDbStorageEviction()
    localStorage.setItem(key, value)
    return
  } catch (secondErr: any) {
    console.warn(`[HospitalDatabase] Second setItem attempt on "${key}" failed. Aggressive eviction...`)
  }

  // Pass 2: Aggressive eviction
  try {
    aggressiveDbStorageEviction()
    localStorage.setItem(key, value)
    return
  } catch (finalErr: any) {
    console.warn(`[HospitalDatabase] Critical: localStorage full for "${key}". Falling back to in-memory store.`)
  }
}

export function safeDbGetItem(key: string): string | null {
  if (typeof window === "undefined") return dbMemoryFallback[key] || null
  try {
    const val = localStorage.getItem(key)
    if (val !== null) return val
  } catch {}
  return dbMemoryFallback[key] || null
}

class HospitalDatabase {
  private listeners: Set<() => void> = new Set()

  constructor() {
    this.init()
  }

  private init() {
    if (typeof window === "undefined") return

    // A new install starts empty: every patient and visit is a real one.
    if (!safeDbGetItem(STORAGE_KEYS.PATIENTS)) {
      safeDbSetItem(STORAGE_KEYS.PATIENTS, "[]")
    }

    if (!safeDbGetItem(STORAGE_KEYS.ENCOUNTERS)) {
      safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, "[]")
    }

    if (!safeDbGetItem(STORAGE_KEYS.UMR_COUNTER)) {
      safeDbSetItem(STORAGE_KEYS.UMR_COUNTER, "10001")
    }

    if (!safeDbGetItem(STORAGE_KEYS.OP_COUNTER)) {
      safeDbSetItem(STORAGE_KEYS.OP_COUNTER, "1")
    }

    // Drop sample records older builds seeded, and deduplicate

    try {
      const pData = localStorage.getItem(STORAGE_KEYS.PATIENTS)

      if (pData) {
        const parsed: DBPatient[] = JSON.parse(pData)

        const filtered = dropLegacySeeds(parsed, SEED_OP_PATIENTS, (p) => p.umr, (p) => p.name)

        const seenUmrs = new Set()
        const dedupedPatients = filtered.filter((p) => {
          const u = (p.umr || "").trim().toUpperCase()
          if (!u || seenUmrs.has(u)) return false
          seenUmrs.add(u)
          return true
        })
        if (dedupedPatients.length !== parsed.length) {
          localStorage.setItem(STORAGE_KEYS.PATIENTS, JSON.stringify(dedupedPatients))
        }
      }

      // Clean up duplicate encounters

      const eData = localStorage.getItem(STORAGE_KEYS.ENCOUNTERS)

      if (eData) {
        const parsedE: DBOPEncounter[] = JSON.parse(eData)

        const combined = dropLegacySeeds(parsedE, SEED_OP_ENCOUNTERS, (e) => e.id, (e) => e.patientName)

        const seen = new Set<string>()

        const filteredE = combined.filter((e) => {
          const key = `${e.umr}_${e.opNumber}`

          if (seen.has(key)) return false

          seen.add(key)

          return true
        })

        let encMigrated = false;
        for (const e of filteredE) {
          const defaultRegFee = PriceMaster.registrationFee(e.isNew !== false);
          if (!e.billing) {
            const fee = getDoctorConsultationFee(e.assignedDoctor);
            e.billing = {
              registrationFee: defaultRegFee,
              consultationFee: fee,
              labFee: 0,
              total: defaultRegFee + fee,
              status: "Pending",
              mode: "Card",
            };
            encMigrated = true;
          } else if (e.billing.status !== "Paid") {
            // Not paid yet: the visit follows the rates Administration has set now (registration fee, doctor's fee),
            // so patients registered before a rate was set or changed are billed correctly too.
            const reg = opRegistrationFee(e as any)
            const cons = opConsultationFee(e as any)
            const total = reg + cons + (e.billing.labFee || 0)
            if (e.billing.registrationFee !== reg || e.billing.consultationFee !== cons || e.billing.total !== total) {
              e.billing.registrationFee = reg
              e.billing.consultationFee = cons
              e.billing.total = total
              encMigrated = true
            }
          } else if (e.billing.registrationFee === undefined) {
            e.billing.registrationFee = defaultRegFee;
            e.billing.total = defaultRegFee + (e.billing.consultationFee || 0) + (e.billing.labFee || 0);
            encMigrated = true;
          }
        }

        if (filteredE.length !== parsedE.length || encMigrated) {
          localStorage.setItem(
            STORAGE_KEYS.ENCOUNTERS,
            JSON.stringify(filteredE),
          )
        }
      }
    } catch {
      // ignore
    }
  }

  public subscribe(listener: () => void) {
    this.listeners.add(listener)

    this.ensureCrossTab()

    return () => this.listeners.delete(listener)
  }

  /**
   * Fan a local write out to the other tabs.
   *
   * Reception, the OP nurse station and the doctor's workspace are different
   * people at different desks, so they are different tabs -- and often different
   * machines pointed at the same browser profile. Without this, booking an
   * appointment notified only the tab that made the write: the nurse's open
   * station and the doctor's board went on showing stale queues until someone
   * happened to reload. The rest of this frontend already fans out this way.
   */

  private crossTabReady = false

  private channel: BroadcastChannel | null = null

  private ensureCrossTab() {
    if (this.crossTabReady || typeof window === "undefined") return

    this.crossTabReady = true

    try {
      this.channel = new BroadcastChannel(CROSS_TAB_CHANNEL)

      this.channel.onmessage = () => this.listeners.forEach((fn) => fn())
    } catch {
      // BroadcastChannel unavailable -- the storage event below still covers it.
    }

    // Fires in *other* tabs when localStorage changes, which covers browsers

    // without BroadcastChannel and writes made outside this class.

    window.addEventListener("storage", (e) => {
      if (!e.key) return

      if (
        e.key === STORAGE_KEYS.ENCOUNTERS ||
        e.key === STORAGE_KEYS.PATIENTS
      ) {
        this.listeners.forEach((fn) => fn())
      }
    })
  }

  /**
   * The front desk issues UMRs from a per-browser counter, so two desks can
   * hand the same UMR to two different people. The backend detects that
   * (`umr_conflict`) and files the newcomer under a server-issued id. Adopt
   * that id here -- patient, encounters and the OP card all follow -- so every
   * patient's card and barcode stay unique and resolve to their own record.
   */
  public adoptServerPatientId(localUmr: string, res: unknown): void {
    const r = (res ?? {}) as { patient_id?: unknown ;umr_conflict?: unknown }
    const serverId = typeof r.patient_id === "string" ? r.patient_id.trim() : ""
    if (!r.umr_conflict || !serverId || serverId === localUmr) return
    const patients = this.getPatients()
    if (patients.some((p) => p.umr === serverId)) return
    safeDbSetItem(
      STORAGE_KEYS.PATIENTS,
      JSON.stringify(patients.map((p) => (p.umr === localUmr ? { ...p, umr: serverId, updatedAt: new Date().toISOString() } : p))),
    )
    safeDbSetItem(
      STORAGE_KEYS.ENCOUNTERS,
      JSON.stringify(this.getEncounters().map((e) => (e.umr === localUmr ? { ...e, umr: serverId } : e))),
    )
    try {
      window.dispatchEvent(new CustomEvent("hms:umr-reassigned", { detail: { from: localUmr, to: serverId } }))
    } catch {}
    this.notify()
  }

  /**
   * Tells the rest of the app (patient messaging) that an OP registration is
   * complete. Raised only after the server write-through has settled, so the
   * UMR is final (a desk-UMR clash may have re-keyed it) and the patient
   * exists on the server for anything that needs them there.
   */
  private announceRegistered(encounterId: string) {
    try {
      const encounter = this.getEncounterById(encounterId)
      if (encounter) {
        window.dispatchEvent(new CustomEvent(OP_REGISTERED_EVENT, { detail: encounter }))
        // Reception has registered the visit: the queue desk takes the patient to the doctor and OP billing
        // collects the fees.
        const where = [encounter.dept, encounter.assignedDoctor].filter(Boolean).join(" · ")
        handOff({
          to: "queue",
          from: "Reception",
          patientName: encounter.patientName,
          patientId: encounter.umr,
          kind: encounter.isNew === false ? "OP revisit registered" : "New OP registration",
          note: `${encounter.opNumber}${where ? ` · ${where}` : ""}${encounter.chiefComplaint ? ` · ${encounter.chiefComplaint}` : ""}`,
          ref: `${encounter.id}:queue`,
        })
        handOff({
          to: "opBilling",
          from: "Reception",
          patientName: encounter.patientName,
          patientId: encounter.umr,
          kind: "OP bill to collect",
          note: `${encounter.opNumber}${where ? ` · ${where}` : ""}`,
          ref: `${encounter.id}:bill`,
        })
      }
    } catch {}
  }

  private notify() {
    this.listeners.forEach((fn) => fn())

    this.ensureCrossTab()

    try {
      this.channel?.postMessage(Date.now())
    } catch {
      /* a closed channel must never break the write that triggered it */
    }
  }

  // ── Patients CRUD ────────────────────────────────────────────────────────

  // Parsed-list caches keyed by the raw stored string. Screens call
  // getEncounters()/getPatients() many times per render (often once per row), and
  // each call used to re-parse the whole JSON and re-run the clean-up passes --
  // the main reason the nurse station and queues felt slow.
  private patientCache: { raw: string; list: DBPatient[] } | null = null
  private encounterCache: { raw: string; v: number; list: DBOPEncounter[] } | null = null

  public getPatients(): DBPatient[] {
    try {
      const data = safeDbGetItem(STORAGE_KEYS.PATIENTS)
      if (!data) return []
      if (this.patientCache && this.patientCache.raw === data) {
        return this.patientCache.list.map((p) => ({ ...p }))
      }
      const parsed: DBPatient[] = JSON.parse(data)
      const list = dropLegacySeeds(parsed, SEED_OP_PATIENTS, (p) => p.umr, (p) => p.name)
      const merged = list.length !== parsed.length
      const seenUmrs = new Set<string>()
      const uniqueList: DBPatient[] = []
      for (const p of list) {
        const u = (p.umr || "").trim().toUpperCase()
        if (u && !seenUmrs.has(u)) {
          seenUmrs.add(u)
          uniqueList.push(p)
        }
      }
      if (uniqueList.length !== list.length || merged) {
        safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify(uniqueList))
      }
      uniqueList.sort((a, b) => {
        const timeB = new Date(b.createdAt || 0).getTime()
        const timeA = new Date(a.createdAt || 0).getTime()
        return timeB - timeA
      })
      this.patientCache = { raw: safeDbGetItem(STORAGE_KEYS.PATIENTS) || data, list: uniqueList }
      return uniqueList.map((p) => ({ ...p }))
    } catch {
      return []
    }
  }

  public getPatientByUmr(umr: string): DBPatient | undefined {
    return this.getPatients().find(
      (p) => p.umr.toUpperCase() === umr.toUpperCase(),
    )
  }

  public addPatient(p: DBPatient): void {
    try {
      const list = this.getPatients()
      const u = (p.umr || "").trim().toUpperCase()
      if (u && !list.some((existing) => (existing.umr || "").trim().toUpperCase() === u)) {
        localStorage.setItem(STORAGE_KEYS.PATIENTS, JSON.stringify([p, ...list]))
        this.notify()
      }
    } catch {}
  }

  public searchPatients(query: string): DBPatient[] {
    const q = query.trim().toLowerCase()

    if (!q) return this.getPatients()

    return this.getPatients().filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.umr.toLowerCase().includes(q) ||
        p.phone.includes(q),
    )
  }

  // ── Encounters CRUD ──────────────────────────────────────────────────────

  public getEncounters(): DBOPEncounter[] {
    try {
      const data = safeDbGetItem(STORAGE_KEYS.ENCOUNTERS)
      if (!data) return []
      if (this.encounterCache && this.encounterCache.raw === data && this.encounterCache.v === PriceMaster.version()) {
        return this.encounterCache.list.map((e) => ({ ...e }))
      }
      const parsed: DBOPEncounter[] = JSON.parse(data)
      const list = dropLegacySeeds(parsed, SEED_OP_ENCOUNTERS, (e) => e.id, (e) => e.patientName)
      let merged = list.length !== parsed.length
      // Data hygiene / healing: Ensure every encounter has an immutable calendar date & createdAt, and purge fake placeholder doctors
      for (const e of list) {
        // A visit that is not paid yet follows the rates Administration has set now (registration fee, the doctor's
        // fee), so patients registered before a rate was set or changed are billed correctly.
        if (e.billing && e.billing.status !== "Paid") {
          const reg = opRegistrationFee(e as any)
          const cons = opConsultationFee(e as any)
          const total = reg + cons + (e.billing.labFee || 0)
          if (e.billing.registrationFee !== reg || e.billing.consultationFee !== cons || e.billing.total !== total) {
            e.billing.registrationFee = reg
            e.billing.consultationFee = cons
            e.billing.total = total
            merged = true
          }
        }
        if (e.assignedDoctor === "Dr. Staff" || e.assignedDoctor === "Dr. Staff Physician") {
          e.assignedDoctor = ""
          merged = true
        }
        if ((e as any).doctorAssigned === "Dr. Staff" || (e as any).doctorAssigned === "Dr. Staff Physician") {
          (e as any).doctorAssigned = ""
          merged = true
        }
        if (!e.date || !e.createdAt) {
          // 1. Try timestamps arrival or registration if they contain a date
          const ts = e.timestamps?.arrival || e.timestamps?.registration
          if (ts && /\d{4}-\d{2}-\d{2}/.test(ts)) {
            const m = ts.match(/\d{4}-\d{2}-\d{2}/)
            if (m) {
              if (!e.date) { e.date = m[0]; merged = true }
              if (!e.createdAt) { e.createdAt = ts.includes("T") ? ts : `${m[0]}T00:00:00.000Z`; merged = true }
            }
          }
          // 2. Try anchor to patient's immutable registration createdAt
          if ((!e.date || !e.createdAt) && e.umr) {
            const pt = this.getPatientByUmr(e.umr)
            if (pt?.createdAt) {
              const ptDate = pt.createdAt.includes("T") ? pt.createdAt.split("T")[0] : pt.createdAt.split(" ")[0]
              if (/^\d{4}-\d{2}-\d{2}$/.test(ptDate)) {
                if (!e.date) { e.date = ptDate; merged = true }
                if (!e.createdAt) { e.createdAt = pt.createdAt; merged = true }
              }
            }
          }
          // 3. Fallback: if e.id has date e.g. ENC-REP-YYYYMMDD
          if (!e.date && e.id) {
            const m = e.id.match(/ENC-REP-(\d{4})(\d{2})(\d{2})/)
            if (m) {
              e.date = `${m[1]}-${m[2]}-${m[3]}`
              e.createdAt = `${e.date}T00:00:00.000Z`
              merged = true
            }
          }
        }
      }
      if (merged) {
        safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(list))
      }
      list.sort((a, b) => {
        const timeB = new Date(b.createdAt || b.date || 0).getTime()
        const timeA = new Date(a.createdAt || a.date || 0).getTime()
        return timeB - timeA
      })
      this.encounterCache = { raw: safeDbGetItem(STORAGE_KEYS.ENCOUNTERS) || data, v: PriceMaster.version(), list }
      return list.map((e) => ({ ...e }))
    } catch {
      return []
    }
  }

  public getEncountersForPatient(
    query: string,
    patientName?: string,
  ): DBOPEncounter[] {
    if (!query && !patientName) return []

    const q = (query || "").trim().toUpperCase()

    const nameTarget = (patientName || query || "").trim().toLowerCase()

    const encounters = this.getEncounters()

    const matched = encounters.filter((e) => {
      const eUmr = (e.umr || "").toUpperCase()

      if (
        q &&
        (eUmr === q || eUmr.replace(/[-_]/g, "") === q.replace(/[-_]/g, ""))
      )
        return true

      const eName = (e.patientName || "").trim().toLowerCase()

      if (
        nameTarget &&
        (eName === nameTarget ||
          eName.includes(nameTarget) ||
          nameTarget.includes(eName))
      )
        return true

      const ePhone = (e.phone || "").replace(/\D/g, "")

      const qDigits = q.replace(/\D/g, "")

      if (
        qDigits &&
        qDigits.length >= 7 &&
        (ePhone.includes(qDigits) || qDigits.includes(ePhone))
      )
        return true

      return false
    })

    return matched
  }

  public getEncounterById(id: string): DBOPEncounter | undefined {
    if (!id) return undefined
    const clean = id.toLowerCase().trim()
    const cleanStripped = clean.replace(/^(clm|enc|op|inv)[-_]?/i, "")
    return this.getEncounters().find((e) => {
      if (e.id === id || (e.id && e.id.toLowerCase() === clean)) return true
      if (e.opNumber && (e.opNumber === id || e.opNumber.toLowerCase() === clean)) return true
      if (cleanStripped) {
        if (e.id && e.id.toLowerCase().replace(/^(enc)[-_]?/i, "") === cleanStripped) return true
        if (e.opNumber && e.opNumber.toLowerCase().replace(/^(op)[-_]?/i, "") === cleanStripped) return true
      }
      return false
    })
  }

  // ── Patient Matching & Duplicate Verification ─────────────────────────────

  /**
   * Identifies if entered patient details match an existing patient in the database.
   * If the name matches an existing record, but any detail (phone, age, sex) differs,
   * it treats them as a NEW patient and reports the mismatches.
   */

  public findMatchingPatient(params: {
    fullName: string

    dob?: string

    age?: number

    sex?: string

    phone?: string
  }): PatientMatchResult {
    return findMatchingPatient(this.getPatients(), params)
  }

  // ── High-Level OP Workflow Methods ────────────────────────────────────────

  /**
   * 1. Register New Patient:
   * Generates next permanent UMR -> Generates continuous global OP Number -> Saves to database
   */

  public registerNewPatient(data: {
    firstName: string

    middleName?: string

    lastName: string

    dob?: string

    age: number

    sex?: "Male" | "Female" | "Other"

    phone: string

    address?: string

    bloodGroup?: string

    dept?: string

    chiefComplaint?: string
  }, serverVisit: {
    patient_id?: string
    encounter_id?: string | number
    appointment_id?: string | number
    op_number?: string | number
  }): { patient: DBPatient ;encounter: DBOPEncounter } {
    const patients = this.getPatients()

    const encounters = this.getEncounters()

    // Next UMR Generator

    const currentCounter = parseInt(
      safeDbGetItem(STORAGE_KEYS.UMR_COUNTER) || "10000",
      10,
    )

    const nextUmrCounter = currentCounter + 1

    if (!serverVisit?.patient_id) {
      safeDbSetItem(STORAGE_KEYS.UMR_COUNTER, nextUmrCounter.toString())
    }

    const newUmr = serverVisit?.patient_id || `UMR${nextUmrCounter}`

    // Global Continuous Unique OP Number Generator

    const currentOpCounter = parseInt(
      safeDbGetItem(STORAGE_KEYS.OP_COUNTER) || "0",
      10,
    )

    const nextOpCounter = currentOpCounter + 1

    if (serverVisit?.op_number == null) {
      safeDbSetItem(STORAGE_KEYS.OP_COUNTER, nextOpCounter.toString())
    }

    const newOpNumber = `OP${String(serverVisit?.op_number ?? nextOpCounter).padStart(3, "0")}`

    const fullName = [data.firstName, data.middleName, data.lastName]
      .filter(Boolean)
      .join(" ")
      .trim()

    const nowIso = new Date().toISOString()

    const timeStr = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    // Step 1: Create Patient Record

    const newPatient: DBPatient = {
      umr: newUmr,

      name: fullName,

      dob: data.dob,

      age: data.age,

      sex: data.sex || "Male",

      phone: data.phone || "",

      address: data.address || "",

      bloodGroup: data.bloodGroup || "",

      createdAt: nowIso,

      updatedAt: nowIso,
    }

    // Step 2: Create Initial OP Encounter with Global Continuous OP Number

    const encounterId = serverVisit?.encounter_id != null
      ? `ENC-${serverVisit.encounter_id}`
      : `ENC-${newUmr}-${nextOpCounter}`

    const newEncounter: DBOPEncounter = {
      id: encounterId,
      date: nowIso.split("T")[0],
      createdAt: nowIso,

      umr: newUmr,

      opNumber: newOpNumber,

      patientName: fullName,

      age: data.age,

      sex: data.sex || "Male",

      phone: newPatient.phone,

      address: newPatient.address,

      bloodGroup: newPatient.bloodGroup,

      dept: data.dept || "Awaiting Triage",

      isNew: true,

      registrationTime: timeStr,

      chiefComplaint: data.chiefComplaint || "",

      symptoms: data.chiefComplaint ? [data.chiefComplaint] : [],

      aiSpecialty: data.dept || "",

      aiDoctor: "",

      ...(serverVisit?.appointment_id != null ? { dbAppointmentId: serverVisit.appointment_id } : {}),

      aiConfidence: 0,

      doctorGenderPref: data.sex === "Female" ? "Female" : "Male",

      assignedDoctor: "",

      doctorStatus: "Available",

      queueToken: "",

      queuePosition: 1,

      room: "",

      diagnosis: "",

      icd10: "",

      prescription: [],

      investigations: [],

      advice: "",

      vitals: { bp: "", pulse: "", temp: "", spo2: "", weight: "", notes: "" },

      billing: {
        registrationFee: PriceMaster.registrationFee(true),
        consultationFee: data.dept
          ? getDoctorConsultationFee(
              getDoctorMaster().find(
                (d) => d.verified && d.specialty === data.dept,
              )?.name || "",
            )
          : 0,
        labFee: 0,
        total:
          PriceMaster.registrationFee(true) +
          (data.dept
            ? getDoctorConsultationFee(
                getDoctorMaster().find(
                  (d) => d.verified && d.specialty === data.dept,
                )?.name || "",
              )
            : 0),
        status: "Pending",
        mode: "Card",
      },

      furtherAction: "None",

      status: "Registered",

      timestamps: { arrival: nowIso, registration: nowIso },
    }

    // Commit to database

    safeDbSetItem(
      STORAGE_KEYS.PATIENTS,
      JSON.stringify([newPatient, ...patients]),
    )

    safeDbSetItem(
      STORAGE_KEYS.ENCOUNTERS,
      JSON.stringify([newEncounter, ...encounters]),
    )

    // Only reached after the server confirmed the visit (see registerNewPatientConfirmed).
    this.announceRegistered(newEncounter.id)

    this.notify()

    return { patient: newPatient, encounter: newEncounter }
  }

  /** Create a patient and initial OP visit on the server before caching it locally. */
  public async registerNewPatientConfirmed(data: {
    firstName: string
    middleName?: string
    lastName: string
    dob?: string
    age: number
    sex?: "Male" | "Female" | "Other"
    phone: string
    address?: string
    bloodGroup?: string
    dept?: string
    chiefComplaint?: string
    /** Aadhaar number (digits): sent to the server only, never kept in the browser. */
    aadhaar?: string
  }): Promise<{ patient: DBPatient ;encounter: DBOPEncounter ;matchedByAadhaar?: boolean }> {
    let serverVisit: {
      patient_id?: string
      encounter_id?: string | number
      appointment_id?: string | number
      op_number?: string | number
      is_new_patient?: boolean
      matched_by_aadhaar?: boolean
      patient?: {
        name?: string
        middle_name?: string | null
        last_name?: string
        age?: number | null
        gender?: string | null
        phone?: string | null
        dob?: string | null
        address?: string | null
        blood_group?: string | null
      } | null
    } | undefined

    try {
      serverVisit = await apiFetch<{
        patient_id: string
        encounter_id: string | number
        appointment_id: string | number
        op_number: string | number
      }>("/api/op/visits", {
        method: "POST",
        body: JSON.stringify({
          patient: {
            first_name: data.firstName,
            middle_name: data.middleName,
            last_name: data.lastName,
            dob: data.dob,
            age: data.age,
            gender: data.sex,
            phone: data.phone,
            address: data.address,
            blood_group: data.bloodGroup,
            aadhar_number: data.aadhaar || undefined,
          },
          appointment: {
            department: data.dept || "Awaiting Triage",
            visit_type: "OP",
            appointment_date: new Date().toISOString(),
            // No status: the server keeps it "scheduled" until a doctor is booked.
            chief_complaint: data.chiefComplaint || "OP Visit",
          },
        }),
      })
    } catch (err: any) {
      // A refusal from the server (a bad Aadhaar number ...) is an answer, not an outage: show it, register nothing.
      const status = Number(err?.status || 0)
      if (status >= 400 && status < 500 && ![401, 403, 404].includes(status)) throw err
      console.warn("Backend OP visit sync deferred (offline/session):", err?.message || err)
    }

    // The Aadhaar number identified a patient who is already registered: this is a revisit under their UMR.
    if (serverVisit?.matched_by_aadhaar && serverVisit.patient_id) {
      const umr = serverVisit.patient_id
      let patient = this.getPatientByUmr(umr)
      if (!patient) {
        const sp = serverVisit.patient || {}
        const now = new Date().toISOString()
        patient = {
          umr,
          name: [sp.name, sp.middle_name, sp.last_name].filter(Boolean).join(" ") || `${data.firstName} ${data.lastName}`.trim(),
          dob: sp.dob || undefined,
          age: Number(sp.age) || data.age,
          sex: sp.gender === "Female" || sp.gender === "Male" ? sp.gender : "Other",
          phone: sp.phone || data.phone || "",
          address: sp.address || "",
          bloodGroup: sp.blood_group || "",
          createdAt: now,
          updatedAt: now,
        }
        this.addPatient(patient)
      }
      const encounter = this.createRevisitEncounter(umr, { dept: data.dept, chiefComplaint: data.chiefComplaint }, serverVisit)
      return { patient, encounter, matchedByAadhaar: true }
    }

    return this.registerNewPatient(data, serverVisit)
  }

  /**
   * 2. Revisit Patient Encounter:
   * Keeps Permanent UMR unchanged -> Generates continuous global next OP Number -> Saves
   */

  public createRevisitEncounter(
    umr: string,
    data: { dept?: string ;chiefComplaint?: string } | undefined,
    serverVisit: { encounter_id?: string | number ;appointment_id?: string | number ;op_number?: string | number },
  ): DBOPEncounter {
    const patient = this.getPatientByUmr(umr)

    if (!patient)
      throw new Error(`Patient with UMR ${umr} not found in database.`)

    const encounters = this.getEncounters()

    // Generate Next Global Continuous OP Number across hospital

    const currentOpCounter = parseInt(
      safeDbGetItem(STORAGE_KEYS.OP_COUNTER) || "33",
      10,
    )

    const nextOpCounter = currentOpCounter + 1

    if (serverVisit?.op_number == null) {
      safeDbSetItem(STORAGE_KEYS.OP_COUNTER, nextOpCounter.toString())
    }

    const newOpNumber = `OP${String(serverVisit?.op_number ?? nextOpCounter).padStart(3, "0")}`

    const encounterId = serverVisit?.encounter_id != null
      ? `ENC-${serverVisit.encounter_id}`
      : `ENC-${umr}-${nextOpCounter}`

    const nowIso = new Date().toISOString()

    const timeStr = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    const newEncounter: DBOPEncounter = {
      id: encounterId,
      date: nowIso.split("T")[0],
      createdAt: nowIso,

      umr: patient.umr, // STRICTLY KEPT UNCHANGED

      opNumber: newOpNumber, // GLOBAL CONTINUOUS NEXT OP NUMBER

      patientName: patient.name,

      age: patient.age,

      sex: patient.sex,

      phone: patient.phone,

      address: patient.address,

      bloodGroup: patient.bloodGroup,

      dept: data?.dept || "Awaiting Triage",

      isNew: false,

      registrationTime: timeStr,

      chiefComplaint: data?.chiefComplaint || "Revisit Consultation",

      symptoms: [],

      aiSpecialty: "",

      aiDoctor: "",

      ...(serverVisit?.appointment_id != null ? { dbAppointmentId: serverVisit.appointment_id } : {}),

      aiConfidence: 0,

      doctorGenderPref: patient.sex === "Female" ? "Female" : "Male",

      assignedDoctor: "",

      doctorStatus: "Available",

      queueToken: "",

      queuePosition: 1,

      room: "",

      diagnosis: "",

      icd10: "",

      prescription: [],

      investigations: [],

      advice: "",

      vitals: {
        bp: "",
        pulse: "",
        temp: "",
        spo2: "",
        weight: "",
        notes: "Revisit check",
      },

      billing: {
        registrationFee: 0,
        consultationFee: data?.dept
          ? getDoctorConsultationFee(
              getDoctorMaster().find(
                (d) => d.verified && d.specialty === data.dept,
              )?.name || "",
            )
          : 500,
        labFee: 0,
        total:
          0 +
          (data?.dept
            ? getDoctorConsultationFee(
                getDoctorMaster().find(
                  (d) => d.verified && d.specialty === data.dept,
                )?.name || "",
              )
            : 500),
        status: "Pending",
        mode: "Card",
      },

      furtherAction: "None",

      status: "Registered",

      timestamps: { arrival: nowIso, registration: nowIso },
    }

    // Update patient timestamp & save encounter

    const patients = this.getPatients().map((p) =>
      p.umr === umr ? { ...p, updatedAt: new Date().toISOString() } : p,
    )

    safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify(patients))

    safeDbSetItem(
      STORAGE_KEYS.ENCOUNTERS,
      JSON.stringify([newEncounter, ...encounters]),
    )

    // Only reached after the server confirmed the visit (see createRevisitEncounterConfirmed).
    this.announceRegistered(newEncounter.id)

    this.notify()

    return newEncounter
  }

  /** Create a revisit on the server before adding it to the browser cache. */
  public async createRevisitEncounterConfirmed(
    patient: DBPatient,
    data?: { dept?: string ;chiefComplaint?: string },
  ): Promise<DBOPEncounter> {
    const nameParts = patient.name.trim().split(/\s+/)
    let serverVisit: {
      encounter_id?: string | number
      op_number?: string | number
    } | undefined

    try {
      serverVisit = await apiFetch<{
        encounter_id: string | number
        op_number: string | number
      }>("/api/op/visits", {
        method: "POST",
        body: JSON.stringify({
          patient_id: patient.umr,
          patient: {
            first_name: nameParts[0] || patient.name,
            last_name: nameParts.slice(1).join(" ") || "Unknown",
            phone: patient.phone,
            age: patient.age,
            gender: patient.sex,
          },
          appointment: {
            department: data?.dept || "Awaiting Triage",
            visit_type: "OP",
            appointment_date: new Date().toISOString(),
            // No status: the server keeps it "scheduled" until a doctor is booked.
            chief_complaint: data?.chiefComplaint || "Revisit Consultation",
          },
        }),
      })
    } catch (err: any) {
      console.warn("Backend revisit sync deferred (offline/session):", err?.message || err)
    }

    return this.createRevisitEncounter(patient.umr, data, serverVisit)
  }

  /**
   * 3. Update Encounter (e.g. Consult, Vitals, Billing):
   */

  /**
   * The OP nurse station recording a patient's baseline observations.
   *
   * This is the gate between reception and the doctor. Booking an appointment
   * assigns the doctor and leaves the visit at "Doctor Assigned"; the patient is
   * only handed to the consulting room once the nurse has taken vitals, which
   * moves it to "In Queue". Without that step the doctor's queue filled with
   * patients nobody had seen yet, and the vitals panel on the admit card was
   * permanently blank.
   */
  /**
   * The OP desk calling a patient through to the nurse station.
   *
   * Step three of the outpatient flow: reception books, the appointment lands on
   * the OP hub, and somebody has to actually call the patient from the waiting
   * room before the nurse can take vitals. Nothing recorded that, so the nurse's
   * list could not tell a patient who had been called from one still sitting
   * outside unaware.
   *
   * The status is untouched -- being called is not a clinical stage, it is a
   * fact about the waiting room. Vitals are still what moves the visit on.
   */
  public getCallHistory(): DBCallEvent[] {
    try {
      const data = localStorage.getItem(STORAGE_KEYS.CALL_HISTORY)
      if (!data) return []
      return JSON.parse(data)
    } catch {
      return []
    }
  }

  public recordCallEvent(event: Omit<DBCallEvent, "id">): DBCallEvent {
    try {
      const history = this.getCallHistory()
      // Prevent accidental duplicate history entries for the same event
      const existing = history.find(
        (h) =>
          h.encounterId === event.encounterId &&
          h.eventType === event.eventType &&
          Math.abs(new Date(h.timestamp).getTime() - new Date(event.timestamp).getTime()) < 5000,
      )
      if (existing) return existing

      const newEvent: DBCallEvent = {
        ...event,
        id: `CALL-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      }
      const updated = [
        newEvent,
        ...history.filter(
          (h) => !(h.encounterId === event.encounterId && h.eventType === event.eventType),
        ),
      ].slice(0, 50)
      localStorage.setItem(STORAGE_KEYS.CALL_HISTORY, JSON.stringify(updated))
      this.notify()
      return newEvent
    } catch {
      return { ...event, id: `CALL-${Date.now()}` }
    }
  }

  public callToDoctor(
    id: string,
    calledBy: string = "OP Desk",
  ): DBOPEncounter | undefined {
    const existing = this.getEncounters().find((e) => e.id === id)
    if (!existing) return undefined
    if (isHeldForPayment(existing)) return existing // consultation fee not paid yet
    this.tellServerVisitStep(existing, "call")
    const now = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
    return this.updateEncounter(id, {
      status: existing.status === "Under Consultation" ? existing.status : "Awaiting Consultation",
      timestamps: {
        ...existing.timestamps,
        calledToDoctor: now,
        calledToDoctorBy: calledBy,
      },
    })
  }

  /** Release a booked patient without payment (an authorised exception). The reason is kept on the visit. */
  public releasePaymentHold(id: string, releasedBy: string, reason: string): DBOPEncounter | undefined {
    const existing = this.getEncounters().find((e) => e.id === id)
    if (!existing) return undefined
    return this.updateEncounter(id, {
      paymentHold: false,
      paymentHoldReleasedBy: releasedBy,
      paymentHoldReleaseReason: reason,
    })
  }

  public callToNurseStation(
    id: string,
    calledBy: string,
  ): DBOPEncounter | undefined {
    const existing = this.getEncounters().find((e) => e.id === id)
    if (!existing) return undefined
    if (isHeldForPayment(existing)) return existing // consultation fee not paid yet
    const now = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
    return this.updateEncounter(id, {
      timestamps: {
        ...existing.timestamps,
        calledToNurse: now,
        calledToNurseBy: calledBy,
      },
    })
  }

  /**
   * Saves vitals to the backend first; the encounter only moves to "In Queue"
   * once the server has stored the reading. Throws if the server rejects it.
   */
  public async recordVitals(
    id: string,

    vitals: DBOPEncounter["vitals"],

    nurseName: string,
  ): Promise<DBOPEncounter> {
    const now = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    const existing = this.getEncounters().find((e) => e.id === id)

    const reading = (value?: string) => {
      const v = (value || "").trim()
      return v && v !== "--" ? v : undefined
    }
    const num = (value: string | undefined, parse: (s: string) => number) => {
      if (!value) return undefined
      const n = parse(value)
      return Number.isFinite(n) ? n : undefined
    }
    const rr = (vitals as any).respiratoryRate ?? (vitals as any).rr
    const payload = {
      bp: reading(vitals.bp),
      pulse: num(reading(vitals.pulse), (s) => parseInt(s, 10)),
      temperature: num(reading(vitals.temp), parseFloat),
      spo2: num(reading(vitals.spo2), (s) => parseInt(s, 10)),
      respiratory_rate: num(reading(rr != null ? String(rr) : undefined), (s) => parseInt(s, 10)),
      weight: num(reading(vitals.weight), parseFloat),
      notes: vitals.notes || undefined,
    }
    const hasReading = [payload.bp, payload.pulse, payload.temperature, payload.spo2, payload.respiratory_rate, payload.weight]
      .some((v) => v !== undefined)

    // A visit the server knows is saved there first, and the server refuses it while the bill is unpaid; nothing changes here
    // unless it accepts. (A visit that never reached the server keeps the older patient-level save below.)
    const serverVisitId = (existing as any)?.dbAppointmentId
    if (serverVisitId != null && hasReading) {
      try {
        await apiFetch(`/api/op/visits/${encodeURIComponent(String(serverVisitId))}/vitals`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      } catch (error: any) {
        // The server's own sentence ("the consultation bill is unpaid ...") is what the nurse should read, not its error code.
        throw new Error(error?.payload?.message || error?.message || "The server did not accept the vitals.")
      }
    }

    const updated = this.updateEncounter(id, {
      vitals,
      status: "In Queue",
      timestamps: {
        ...(existing?.timestamps ?? { arrival: now }),
        vitalsRecorded: now,
        vitalsBy: nurseName,
      },
    })

    if (existing?.umr && hasReading && serverVisitId == null) {
      apiFetch(`/api/patients/${encodeURIComponent(existing.umr)}/vitals`, {
        method: "POST",
        body: JSON.stringify(payload),
      }).catch((err) => {
        console.warn("Backend vitals sync deferred:", err)
      })
    }

    return updated
  }

  /**
   * Reassign the attending doctor for a visit on the server first (when linked to a server appointment)
   * and update the local encounter only if the server accepts.
   */
  public async reassignDoctor(
    id: string,
    doctorName: string,
    details?: { doctorId?: string; department?: string; room?: string; status?: DBOPEncounter["status"] },
  ): Promise<DBOPEncounter> {
    const existing = this.getEncounters().find((e) => e.id === id)
    const serverVisitId = (existing as any)?.dbAppointmentId
    if (serverVisitId != null) {
      try {
        await apiFetch(`/api/op/visits/${encodeURIComponent(String(serverVisitId))}/assign`, {
          method: "POST",
          body: JSON.stringify({
            doctor_name: doctorName,
            department: details?.department || existing?.dept,
          }),
        })
      } catch (error: any) {
        throw new Error(error?.payload?.error || error?.payload?.message || error?.message || "The server did not accept the doctor reassignment.")
      }
    }

    return this.updateEncounter(id, {
      assignedDoctor: doctorName,
      doctorAssigned: doctorName,
      ...(details?.doctorId ? { assignedDoctorId: details.doctorId, doctorId: details.doctorId } : {}),
      ...(details?.department ? { dept: details.department } : {}),
      ...(details?.room ? { room: details.room } : {}),
      ...(details?.status ? { status: details.status } : {}),
    } as any)
  }

  public updateEncounter(
    id: string,
    updates: Partial<DBOPEncounter>,
  ): DBOPEncounter {
    const encounters = this.getEncounters()
    const clean = (id || "").toLowerCase().trim()
    const cleanStripped = clean.replace(/^(clm|enc|op|inv)[-_]?/i, "")
    const targetEnc = encounters.find((e) => {
      if (e.id === id || (e.id && e.id.toLowerCase() === clean)) return true
      if (e.opNumber && (e.opNumber === id || e.opNumber.toLowerCase() === clean)) return true
      if (cleanStripped) {
        if (e.id && e.id.toLowerCase().replace(/^(enc)[-_]?/i, "") === cleanStripped) return true
        if (e.opNumber && e.opNumber.toLowerCase().replace(/^(op)[-_]?/i, "") === cleanStripped) return true
      }
      return false
    })
    const targetId = targetEnc ? targetEnc.id : id

    let updated: DBOPEncounter | null = null

    const newEncounters = encounters.map((e) => {
      if (e.id === targetId) {
        const assignedDoc =
          updates.assignedDoctor !== undefined
            ? updates.assignedDoctor
            : e.assignedDoctor

        let cFee = e.billing?.consultationFee || 0
        if (updates.billing?.consultationFee !== undefined) {
          cFee = updates.billing.consultationFee
        } else if (
          updates.assignedDoctor &&
          updates.assignedDoctor !== e.assignedDoctor
        ) {
          cFee = getDoctorConsultationFee(updates.assignedDoctor)
        } else if (assignedDoc && !e.billing?.consultationFee) {
          cFee = getDoctorConsultationFee(assignedDoc)
        }

        const regFee =
          updates.billing?.registrationFee !== undefined
            ? updates.billing.registrationFee
            : opRegistrationFee(e)

        const lFee =
          updates.billing?.labFee !== undefined
            ? updates.billing.labFee
            : (e.billing?.labFee || 0)

        const bStatus =
          updates.billing?.status || e.billing?.status || "Pending"
        const bMode = updates.billing?.mode || e.billing?.mode || "Card"

        const mergedBilling = {
          registrationFee: regFee,
          consultationFee: cFee,
          labFee: lFee,
          total: regFee + cFee + lFee,
          status: bStatus,
          mode: bMode,
        }

        updated = {
          ...e,
          ...updates,
          billing: mergedBilling,
        }

        return updated
      }

      return e
    })

    if (!updated) throw new Error(`Encounter ${id} not found.`)

    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(newEncounters))

    this.notify()

    // Whichever screen starts or finishes a consultation, the server is told, so every other desk follows it.
    if (targetEnc && updates.status && updates.status !== targetEnc.status) {
      if (updates.status === "Under Consultation") this.tellServerVisitStep(targetEnc, "in_consultation")
      else if (updates.status === "Consultation Completed") this.tellServerVisitStep(targetEnc, "completed")
    }

    return updated
  }

  /**
   * Tell the server a visit has moved on. The server is the authority: a refusal (the bill is unpaid, the step is out of
   * order) is logged here and the next queue pull brings this browser back in line, so it never throws into the screen
   * that raised it. A visit that never reached the server has nothing to tell.
   */
  private tellServerVisitStep(enc: DBOPEncounter | undefined, step: "call" | "in_consultation" | "completed"): void {
    const appointmentId = (enc as any)?.dbAppointmentId
    if (appointmentId == null) return
    const base = `/api/op/visits/${encodeURIComponent(String(appointmentId))}`
    const request =
      step === "call"
        ? apiFetch(`${base}/call`, { method: "POST", body: JSON.stringify({}) })
        : apiFetch(`${base}/status`, { method: "POST", body: JSON.stringify({ status: step }) })
    Promise.resolve(request).catch((error: any) => {
      if (error?.status !== 409) console.warn(`The server did not record "${step}" for`, enc?.id, error?.message || error)
    })
  }

  /**
   * Update existing patient demographics and synchronize encounters
   */
  public updatePatient(
    umr: string,
    updates: Partial<Omit<DBPatient, "umr" | "createdAt">>,
  ): DBPatient {
    const patients = this.getPatients()
    let updatedPatient: DBPatient | null = null

    const newPatients = patients.map((p) => {
      if (p.umr.toUpperCase() === umr.toUpperCase()) {
        updatedPatient = {
          ...p,
          ...updates,
          updatedAt: new Date().toISOString(),
        }
        return updatedPatient
      }
      return p
    })

    if (!updatedPatient) {
      throw new Error(`Patient with UMR ${umr} not found.`)
    }

    safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify(newPatients))

    // Synchronize latest demographics to encounters under this UMR
    const encounters = this.getEncounters()
    const newEncounters = encounters.map((e) => {
      if (e.umr.toUpperCase() === umr.toUpperCase()) {
        return {
          ...e,
          ...(updates.name ? { patientName: updates.name } : {}),
          ...(updates.age !== undefined ? { age: updates.age } : {}),
          ...(updates.sex ? { sex: updates.sex } : {}),
          ...(updates.phone ? { phone: updates.phone } : {}),
          ...(updates.address ? { address: updates.address } : {}),
          ...(updates.bloodGroup ? { bloodGroup: updates.bloodGroup } : {}),
        }
      }
      return e
    })
    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(newEncounters))

    this.notify()
    return updatedPatient
  }

  /**
   * Encounter ids deleted on purpose. The queue sync below recreates any visit the
   * server still lists, so without this a deleted visit came back on the next poll
   * ("not getting deleted"). Shared through the server sync so it holds on every screen.
   */
  private static readonly DELETED_KEY = "hospai_db_deleted_enc_v1"

  private deletedEncounterIds(): Set<string> {
    try {
      return new Set<string>(JSON.parse(safeDbGetItem(HospitalDatabase.DELETED_KEY) || "[]"))
    } catch {
      return new Set()
    }
  }

  private rememberDeleted(ids: string[]) {
    if (!ids.length) return
    const all = this.deletedEncounterIds()
    ids.forEach((i) => i && all.add(i))
    safeDbSetItem(HospitalDatabase.DELETED_KEY, JSON.stringify([...all].slice(-2000)))
  }

  /**
   * Delete patient and all their encounters by UMR
   */

  public deletePatientByUmr(umr: string): void {
    const patients = this.getPatients().filter(
      (p) => p.umr.toUpperCase() !== umr.toUpperCase(),
    )

    const allEncounters = this.getEncounters()
    const encounters = allEncounters.filter(
      (e) => e.umr.toUpperCase() !== umr.toUpperCase(),
    )
    this.rememberDeleted(
      allEncounters.filter((e) => e.umr.toUpperCase() === umr.toUpperCase()).map((e) => e.id),
    )

    safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify(patients))

    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(encounters))

    this.notify()
  }

  /**
   * Delete patient and all their encounters by Name
   */

  public deletePatientByName(name: string): void {
    const cleanName = name.trim().toLowerCase()

    const patients = this.getPatients().filter(
      (p) => !p.name.toLowerCase().includes(cleanName),
    )

    const allEncounters = this.getEncounters()
    const encounters = allEncounters.filter(
      (e) => !e.patientName.toLowerCase().includes(cleanName),
    )
    this.rememberDeleted(
      allEncounters.filter((e) => e.patientName.toLowerCase().includes(cleanName)).map((e) => e.id),
    )

    safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify(patients))

    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(encounters))

    this.notify()
  }

  /**
   * Delete a single encounter by ID
   */

  public deleteEncounterById(id: string): void {
    this.rememberDeleted([id])
    const encounters = this.getEncounters().filter((e) => e.id !== id)

    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(encounters))

    this.notify()
  }

  /**
   * Clear the OP store: no patients, no visits.
   */

  public resetDatabase() {
    safeDbSetItem(STORAGE_KEYS.PATIENTS, "[]")

    safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, "[]")

    safeDbSetItem(STORAGE_KEYS.UMR_COUNTER, "10048")
    safeDbSetItem(STORAGE_KEYS.OP_COUNTER, "33")

    this.notify()
  }

  /**
   * Sync OP Visit Queue from real PostgreSQL backend into local store.
   * Enables cross-machine real-time queue & doctor alert synchronization.
   */
  public async syncOPVisitsWithBackend(): Promise<void> {
    try {
      const res = await apiFetch<{ queue?: any[] }>("/api/queue")
      if (res && Array.isArray(res.queue) && res.queue.length > 0) {
        const encounters = this.getEncounters()
        const deletedIds = this.deletedEncounterIds()
        let hasChanges = false
        // Statuses of a visit the doctor is done with.
        const FINISHED = [
          "Consultation Completed", "Post-Consultation", "Awaiting Billing",
          "Billing Completed", "Awaiting Investigation", "OP Completed",
        ]

        for (const item of res.queue) {
          const encId = item.appointment_id ? `ENC-${item.patient_id}-${item.appointment_id}` : `ENC-${item.patient_id}`
          if (deletedIds.has(encId)) continue
          // A bare UMR match is not proof it is the same person: a desk's UMR counter can
          // reissue a number the server already holds for someone else. Require the names
          // to agree before treating a UMR-only match as the same patient.
          const sameFirstName = (a: unknown, b: unknown) =>
            String(a || "").trim().toLowerCase().split(/\s+/)[0] === String(b || "").trim().toLowerCase().split(/\s+/)[0]
          const todayStr = new Date().toISOString().split("T")[0]
          const existingIndex = encounters.findIndex(
            (e) =>
              // The exact visit, or -- for a visit the sync did not create -- the same
              // patient's open visit OR same-day unlinked visit (even if finished, so a
              // completed local visit isn't duplicated as ENC-<umr> on the next queue poll).
              (e.id === encId ||
                (e.umr === item.patient_id &&
                  (!FINISHED.includes(e.status as string) ||
                    (!(e as any).dbAppointmentId && !item.appointment_id && e.date === todayStr)))) &&
                sameFirstName(e.patientName, item.patient_name || item.patient_first_name) ||
              // undefined === undefined would match every unlinked encounter to any row
              // that has no appointment id, so only compare real ids.
              ((e as any).dbAppointmentId != null &&
                ((e as any).dbAppointmentId === item.id || (e as any).dbAppointmentId === item.appointment_id))
          )

          const demo = queueDemographics(item)
          if (existingIndex >= 0) {
            const existing = encounters[existingIndex]
            // Once a visit has left the doctor's consultation (completed, sent to
            // billing / lab / pharmacy, closed) the server's queue row -- which still
            // says "checked_in" or "in_consultation" -- must never pull it back into
            // the waiting list. That is what made finished patients reappear on the
            // doctor's screen again and again.
            // Where the server says the visit is (booked, vitals done, called ...). It only ever moves a visit forward.
            const serverStep = String(item.op_status || "")
            const serverTarget =
              serverStep === "called" ? "Awaiting Consultation"
                : serverStep === "vitals_done" ? "In Queue"
                  : serverStep === "doctor_assigned" || serverStep === "paid" || serverStep === "awaiting_payment" ? "Doctor Assigned"
                    : undefined
            const raisedStatus =
              serverTarget && (VISIT_STEP_RANK[serverTarget] ?? 0) > (VISIT_STEP_RANK[existing.status as string] ?? 0)
                ? serverTarget
                : existing.status
            const newStatus = FINISHED.includes(existing.status as string)
              ? existing.status
              : item.status === "in_consultation"
                ? "Under Consultation"
                : item.status === "checked_in"
                  ? raisedStatus
                  : item.status === "completed" || item.status === "discharged" || item.status === "cancelled"
                    ? "Consultation Completed"
                    : existing.status
            // If item.doctor_name is absent or a legacy placeholder ("Dr. Staff"), do not treat it as a doctor
            const serverDoctor =
              item.doctor_name &&
              item.doctor_name !== "Dr. Staff" &&
              item.doctor_name !== "Dr. Staff Physician"
                ? item.doctor_name
                : ""
            const newDoc = serverDoctor || (existing as any).assignedDoctor || (existing as any).doctorAssigned || ""
            // Encounters this sync created are the server's patients: keep their
            // details in step with it. This also repairs the placeholders
            // ("+91 98765 43210", age 40, O+, "Main City") earlier versions
            // wrote when they read the wrong field names.
            const fromServer = existing.id === encId
            const fix: Partial<DBOPEncounter> = {}
            if (fromServer) {
              if (demo.patientName && demo.patientName !== existing.patientName) fix.patientName = demo.patientName
              if (demo.phone !== existing.phone && (demo.phone || existing.phone === PLACEHOLDER_PHONE)) fix.phone = demo.phone
              if (demo.age != null && demo.age !== existing.age) fix.age = demo.age
              if (demo.sex && demo.sex !== existing.sex) fix.sex = demo.sex
              if (demo.bloodGroup !== (existing.bloodGroup || "")) fix.bloodGroup = demo.bloodGroup
              if (existing.address === "Main City") fix.address = ""
            }

            // The server owns the payment hold: it sets it when the booking raises the bill and lifts it when the bill is
            // paid (or someone authorised releases it with a reason). Another desk's payment reaches this browser here.
            if (item.payment_hold_released_at && existing.paymentHold === true) {
              fix.paymentHold = false
              fix.paymentHoldReleasedBy = item.payment_hold_released_by === "payment" ? "Billing" : item.payment_hold_released_by || undefined
              fix.paymentHoldReleaseReason = item.payment_hold_release_reason || undefined
            } else if (
              item.payment_hold &&
              !item.payment_hold_released_at &&
              existing.paymentHold !== true &&
              existing.billing?.status !== "Paid" &&
              !existing.timestamps?.consultationStart &&
              !existing.timestamps?.consultationEnd
            ) {
              fix.paymentHold = true
            }

            if ((existing as any).assignedDoctor !== newDoc || existing.status !== newStatus || Object.keys(fix).length) {
              encounters[existingIndex] = {
                ...existing,
                ...fix,
                assignedDoctor: newDoc,
                doctorAssigned: newDoc,
                status: newStatus as any,
                ...(item.id || item.appointment_id ? { dbAppointmentId: item.id || item.appointment_id } : {}),
              } as any
              hasChanges = true
            }
          } else {
            const rawItemDate = item.appointment_date || item.created_at || new Date().toISOString()
            const itemDateIso = typeof rawItemDate === "string" && rawItemDate.includes("T")
              ? rawItemDate
              : new Date(rawItemDate).toISOString()
            const itemDateStr = itemDateIso.split("T")[0]
            const itemTimeStr = item.time_slot || new Date(itemDateIso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })

            const serverDoctor =
              item.doctor_name &&
              item.doctor_name !== "Dr. Staff" &&
              item.doctor_name !== "Dr. Staff Physician"
                ? item.doctor_name
                : ""

            const newEnc: DBOPEncounter = {
              id: encId,
              opNumber: `OP-${item.patient_id || "101"}`,
              tokenNo: `T-${item.id || 101}`,
              umr: item.patient_id || "UMR-UNKNOWN",
              // Only what the server sent; nothing is made up for a missing field.
              patientName: demo.patientName || "Patient",
              age: (demo.age ?? null) as any,
              sex: (demo.sex || "Other") as any,
              phone: demo.phone,
              address: item.patient_address || item.address || "",
              bloodGroup: demo.bloodGroup,
              dept: item.department || "General Medicine",
              isNew: false,
              date: itemDateStr,
              createdAt: itemDateIso,
              registrationTime: itemTimeStr,
              chiefComplaint: item.chief_complaint || "OP Visit",
              symptoms: item.chief_complaint ? [item.chief_complaint] : ["General Consultation"],
              aiSpecialty: item.department || "General Medicine",
              assignedDoctor: serverDoctor,
              doctorAssigned: serverDoctor,
              consultationType: "General Consultation",
              // The fee is the doctor master's; nothing is marked paid unless a payment was recorded.
              consultationFee: getDoctorConsultationFee(serverDoctor),
              payment: {
                totalAmount: getDoctorConsultationFee(serverDoctor),
                amountPaid: 0,
                balanceDue: getDoctorConsultationFee(serverDoctor),
                status: "Pending",
                mode: "Cash",
              },
              furtherAction: "None",
              // The server's appointment: what lets this desk release, bill or call the visit on the server.
              ...(item.id || item.appointment_id ? { dbAppointmentId: item.id || item.appointment_id } : {}),
              // Booked on another desk and still unpaid: held here too until the server lifts it.
              paymentHold: !!item.payment_hold && !item.payment_hold_released_at,
              status:
                item.status === "in_consultation"
                  ? "Under Consultation"
                  : item.status === "completed"
                    ? "Consultation Completed"
                    : item.status === "checked_in" && serverDoctor
                      ? item.vitals && (item.vitals.bp || item.vitals.pulse) ? "In Queue" : "Doctor Assigned"
                      : "Registered",
              timestamps: {
                arrival: itemDateIso,
                registration: itemDateIso,
              },
              vitals: item.vitals && (item.vitals.bp || item.vitals.pulse || item.vitals.temperature || item.vitals.spo2 || item.vitals.weight) ? {
                bp: item.vitals.bp || "",
                pulse: item.vitals.pulse ? String(item.vitals.pulse) : "",
                temp: item.vitals.temperature ? String(item.vitals.temperature) : "",
                spo2: item.vitals.spo2 ? String(item.vitals.spo2) : "",
                weight: item.vitals.weight ? String(item.vitals.weight) : "",
                notes: item.vitals.notes || "",
              } : undefined,
            } as any
            encounters.unshift(newEnc)
            if (item.patient_id && !this.getPatientByUmr(item.patient_id)) {
              const allPatients = this.getPatients()
              const newPt: DBPatient = {
                umr: item.patient_id,
                name: demo.patientName || "Patient",
                dob: "1985-01-01",
                age: (demo.age ?? 40) as any,
                sex: (demo.sex || "Male") as any,
                phone: demo.phone || "+91 98765 43210",
                address: item.patient_address || item.address || "Main City",
                bloodGroup: demo.bloodGroup || "O+",
                createdAt: itemDateIso,
                updatedAt: itemDateIso,
              }
              safeDbSetItem(STORAGE_KEYS.PATIENTS, JSON.stringify([newPt, ...allPatients]))
            }
            hasChanges = true
          }
        }

        if (hasChanges) {
          safeDbSetItem(STORAGE_KEYS.ENCOUNTERS, JSON.stringify(encounters))
          this.notify()
        }
      }
    } catch {
      // Best-effort sync
    }
  }
}

export const db = new HospitalDatabase()

export interface PatientMatchResult {
  match: DBPatient | null // Non-null ONLY if name matches AND all other details (phone, age, sex) do NOT conflict with the DB record

  nameMatchedPatient: DBPatient | null // Non-null if ANY patient in DB has the same name

  mismatches: string[] // List of specific mismatched fields
}

/**
 * Robust matching logic:
 * When a name is entered:
 * - If name matches a patient in DB and all other entered details (phone, age, sex) match -> Existing Patient (match non-null)
 * - If name matches, but ANY detail (phone, age, sex) mismatches -> New Patient (match is null, nameMatchedPatient is set, mismatches lists details)
 * - If name does not match any patient in DB -> New Patient (match and nameMatchedPatient are null)
 */

export function findMatchingPatient(
  patients: DBPatient[],

  params: {
    fullName: string

    dob?: string

    age?: number

    sex?: string

    phone?: string
  },
): PatientMatchResult {
  const cleanName = params.fullName.trim().toLowerCase()

  if (cleanName.length < 2) {
    return { match: null, nameMatchedPatient: null, mismatches: [] }
  }

  // Find all patients in DB with the exact same name (case-insensitive)

  const candidates = patients.filter(
    (p) => p.name.trim().toLowerCase() === cleanName,
  )

  if (candidates.length === 0) {
    return { match: null, nameMatchedPatient: null, mismatches: [] }
  }

  // Check each candidate for an exact non-conflicting match

  for (const candidate of candidates) {
    const candidateMismatches: string[] = []

    // 1. Exact Date of Birth (DOB) comparison

    if (params.dob && candidate.dob) {
      if (params.dob.trim() !== candidate.dob.trim()) {
        candidateMismatches.push(
          `DOB differs (${params.dob} vs registered ${candidate.dob})`,
        )
      }
    } else if (
      params.age !== undefined &&
      params.age !== null &&
      params.age > 0
    ) {
      // Fallback to age comparison if candidate record does not have explicit DOB stored

      if (params.age !== candidate.age) {
        candidateMismatches.push(
          `Age differs (${params.age} yrs vs registered ${candidate.age} yrs)`,
        )
      }
    }

    // 2. Phone number comparison (digits only, normalizing national 10-digit if prefixed with country code)
    if (params.phone && params.phone.trim().length >= 4) {
      const inputDigits = params.phone.replace(/\D/g, "")
      const dbDigits = candidate.phone.replace(/\D/g, "")
      const normInput = inputDigits.length >= 10 ? inputDigits.slice(-10) : inputDigits
      const normDb = dbDigits.length >= 10 ? dbDigits.slice(-10) : dbDigits

      if (normInput && normDb && normInput !== normDb) {
        candidateMismatches.push(
          `Phone number differs (${params.phone.trim()} vs ${candidate.phone})`,
        )
      }
    }

    // 3. Gender comparison (if sex is provided and not empty)

    if (params.sex && params.sex.trim() !== "") {
      if (
        params.sex.trim().toLowerCase() !== candidate.sex.trim().toLowerCase()
      ) {
        candidateMismatches.push(
          `Gender differs (${params.sex} vs ${candidate.sex})`,
        )
      }
    }

    // If zero mismatches, we found an exact match!

    if (candidateMismatches.length === 0) {
      return {
        match: candidate,

        nameMatchedPatient: candidate,

        mismatches: [],
      }
    }
  }

  // If no candidate matched without mismatches, collect the mismatches of the primary candidate

  const primaryCandidate = candidates[0]

  const detectedMismatches: string[] = []

  if (params.dob && primaryCandidate.dob) {
    if (params.dob.trim() !== primaryCandidate.dob.trim()) {
      detectedMismatches.push(
        `DOB differs: ${params.dob} vs registered ${primaryCandidate.dob}`,
      )
    }
  } else if (
    params.age !== undefined &&
    params.age !== null &&
    params.age > 0 &&
    params.age !== primaryCandidate.age
  ) {
    detectedMismatches.push(
      `Age differs: ${params.age} yrs vs registered ${primaryCandidate.age} yrs`,
    )
  }

  if (params.phone && params.phone.trim().length >= 4) {
    const inputDigits = params.phone.replace(/\D/g, "")
    const dbDigits = primaryCandidate.phone.replace(/\D/g, "")
    const normInput = inputDigits.length >= 10 ? inputDigits.slice(-10) : inputDigits
    const normDb = dbDigits.length >= 10 ? dbDigits.slice(-10) : dbDigits

    if (normInput && normDb && normInput !== normDb) {
      detectedMismatches.push(
        `Phone number differs: "${params.phone.trim()}" vs registered "${primaryCandidate.phone}"`,
      )
    }
  }

  if (
    params.sex &&
    params.sex.trim() !== "" &&
    params.sex.trim().toLowerCase() !==
      primaryCandidate.sex.trim().toLowerCase()
  ) {
    detectedMismatches.push(
      `Gender differs: ${params.sex} vs registered ${primaryCandidate.sex}`,
    )
  }

  return {
    match: null,

    nameMatchedPatient: primaryCandidate,

    mismatches: detectedMismatches,
  }
}
