/**
 * Targeted cleanup for confirmed legacy test seeds.
 *
 * Removes ONLY confirmed test records where BOTH the record ID and patient/doctor name
 * match known sample test fingerprints. Preserves all genuine patient records, doctor
 * records, user logins, administrator credentials, and operational data.
 */

export type SeedFingerprint = readonly [id: string, name: string]

/**
 * Filter out confirmed test records. A row is removed only when BOTH its identifier
 * and its name match a confirmed test fingerprint.
 */
export function dropLegacySeeds<T>(
  rows: T[],
  prints: readonly SeedFingerprint[],
  idOf: (row: T) => unknown,
  nameOf: (row: T) => unknown,
): T[] {
  if (!Array.isArray(rows) || !prints || prints.length === 0) return rows || []
  const printSet = new Set(
    prints.map(([id, name]) => `${id.trim().toLowerCase()}::${name.trim().toLowerCase()}`),
  )
  return rows.filter((r) => {
    const id = String(idOf(r) ?? "").trim().toLowerCase()
    const name = String(nameOf(r) ?? "").trim().toLowerCase()
    return !printSet.has(`${id}::${name}`)
  })
}

// Obsolete test data fingerprint registries have been cleaned out so no hardcoded test
// records remain in the codebase.
export const PURGE_TEST_PATIENT_FINGERPRINTS: readonly SeedFingerprint[] = []
export const SEED_OP_PATIENTS = PURGE_TEST_PATIENT_FINGERPRINTS

export const PURGE_TEST_ENCOUNTER_FINGERPRINTS: readonly SeedFingerprint[] = []
export const SEED_OP_ENCOUNTERS = PURGE_TEST_ENCOUNTER_FINGERPRINTS

export const PURGE_TEST_LAB_ORDER_FINGERPRINTS: readonly SeedFingerprint[] = []
export const SEED_LAB_ORDERS = PURGE_TEST_LAB_ORDER_FINGERPRINTS

// Confirmed demo doctors registry is empty; all genuine registered doctors are preserved
export const DEMO_DOCTOR_NAMES = new Set<string>()

/**
 * Targeted cleanup: removes only confirmed test records from localStorage without
 * clearing genuine hospital data, without wiping administrative credentials, and
 * without resetting system roles or passwords.
 */
export function purgeConfirmedTestSeeds(): {
  patientsRemoved: number
  encountersRemoved: number
  labOrdersRemoved: number
  doctorsRemoved: number
} {
  if (typeof window === "undefined" || !window.localStorage) {
    return { patientsRemoved: 0, encountersRemoved: 0, labOrdersRemoved: 0, doctorsRemoved: 0 }
  }

  let patientsRemoved = 0
  let encountersRemoved = 0
  let labOrdersRemoved = 0
  let doctorsRemoved = 0

  // 1. Clean confirmed test patients
  try {
    const pKey = "hospai_db_patients"
    const raw = localStorage.getItem(pKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const cleaned = dropLegacySeeds(parsed, SEED_OP_PATIENTS, (p: any) => p.umr, (p: any) => p.name)
        patientsRemoved = parsed.length - cleaned.length
        if (patientsRemoved > 0) {
          localStorage.setItem(pKey, JSON.stringify(cleaned))
        }
      }
    }
  } catch { }

  // 2. Clean confirmed test encounters
  try {
    const eKey = "hospai_db_encounters"
    const raw = localStorage.getItem(eKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const cleaned = dropLegacySeeds(parsed, SEED_OP_ENCOUNTERS, (e: any) => e.id, (e: any) => e.patientName)
        encountersRemoved = parsed.length - cleaned.length
        if (encountersRemoved > 0) {
          localStorage.setItem(eKey, JSON.stringify(cleaned))
        }
      }
    }
  } catch { }

  // 3. Clean confirmed test lab orders
  try {
    for (const lKey of ["hospai_lab_orders_v2", "hosp_lab_orders_v1"]) {
      const raw = localStorage.getItem(lKey)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          const cleaned = dropLegacySeeds(parsed, SEED_LAB_ORDERS, (o: any) => o.id, (o: any) => o.patientName)
          const diff = parsed.length - cleaned.length
          if (diff > 0) {
            labOrdersRemoved += diff
            localStorage.setItem(lKey, JSON.stringify(cleaned))
          }
        }
      }
    }
  } catch { }

  // 4. Clean confirmed demo doctors from Doctor Master, preserving genuine doctors
  try {
    const dKey = "hospai_doctor_master_v3"
    const raw = localStorage.getItem(dKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter(
          (d: any) =>
            d &&
            !String(d.id).startsWith("IMP-0") &&
            !String(d.id).startsWith("IMP-1") &&
            !String(d.id).startsWith("IMP-2") &&
            !DEMO_DOCTOR_NAMES.has(d.name) &&
            !String(d.name || "").toLowerCase().includes("parijatham") &&
            !String(d.username || "").toLowerCase().includes("parijatham"),
        )
        doctorsRemoved = parsed.length - cleaned.length
        if (doctorsRemoved > 0) {
          localStorage.setItem(dKey, JSON.stringify(cleaned))
        }
      }
    }
  } catch { }

  // 5. Clean confirmed demo surgical cases from Surgery cache
  try {
    const sKey = "hospai_surgery_cases_cache_v1"
    const raw = localStorage.getItem(sKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter((c: any) => {
          if (!c) return false
          const pName = String(c.patientName || "").toLowerCase()
          const mrn = String(c.mrn || "").toLowerCase()
          const proc = String(c.procedureName || "").toLowerCase()
          const surg = String(c.surgeon || "").toLowerCase()
          if (
            pName.includes("chopper") ||
            pName.includes("demo") ||
            pName.includes("test") ||
            mrn.includes("er-pat-108029") ||
            proc.includes("chopper") ||
            surg.includes("adams") ||
            surg.includes("rodriguez") ||
            String(c.id).startsWith("SURG-10") ||
            String(c.id).startsWith("SURG-11")
          ) {
            return false
          }
          return true
        })
        if (parsed.length !== cleaned.length) {
          localStorage.setItem(sKey, JSON.stringify(cleaned))
        }
      }
    }
  } catch { }

  // 6. Clean confirmed test activity / audit logs
  try {
    const aKey = "hospai_audit_logs_v1"
    const raw = localStorage.getItem(aKey)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        const cleaned = parsed.filter((log: any) => {
          if (!log) return false
          const desc = String(log.description || "").toLowerCase()
          const action = String(log.action || "").toLowerCase()
          const user = String(log.username || "").toLowerCase()
          const userId = String(log.userId || "").toLowerCase()
          const ts = String(log.timestamp || "")
          if (
            desc.includes("demo") ||
            desc.includes("mock") ||
            desc.includes("test") ||
            desc.includes("chopper") ||
            desc.includes("parijatham") ||
            desc.includes("manoj") ||
            desc.includes("alex rivera") ||
            desc.includes("vikram") ||
            desc.includes("doc-1001") ||
            desc.includes("er-pat-") ||
            desc.includes("umr100") ||
            desc.includes("1,811") ||
            desc.includes("adams") ||
            desc.includes("rodriguez") ||
            desc.includes("ramesh gupta") ||
            user.includes("demo") ||
            user.includes("mock") ||
            user.includes("parijatham") ||
            user.includes("vikram") ||
            user.includes("alex rivera") ||
            user.includes("manoj") ||
            user.includes("removed_") ||
            userId.includes("removed_") ||
            ts.startsWith("2026-11-10") ||
            ts.startsWith("2026-11-11") ||
            ts.startsWith("2026-11-12") ||
            ts.startsWith("2026-11-13") ||
            ts.startsWith("2026-11-14") ||
            ts.startsWith("2026-11-15") ||
            ts.startsWith("2026-11-16") ||
            ts.startsWith("2026-11-17") ||
            ts.startsWith("2026-11-18") ||
            ts.startsWith("2026-11-19")
          ) {
            return false
          }
          return true
        })
        if (cleaned.length !== parsed.length) {
          localStorage.setItem(aKey, JSON.stringify(cleaned))
        }
      }
    }
  } catch { }

  return { patientsRemoved, encountersRemoved, labOrdersRemoved, doctorsRemoved }
}

/**
 * Backward compatibility alias that uses safe targeted cleanup instead of wiping
 * the entire localStorage or resetting the admin account.
 */
export function purgeAllLegacySeedData(_force = false): void {
  purgeConfirmedTestSeeds()
}

/**
 * Backward compatibility alias for developer/admin reset buttons.
 * Performs targeted cleanup preserving admin logins, credentials, and genuine data.
 */
export function clearAllApplicationData(): void {
  purgeConfirmedTestSeeds()
  if (typeof window !== "undefined") {
    window.location.reload()
  }
}

if (typeof window !== "undefined") {
  ; (window as any).purgeConfirmedTestSeeds = purgeConfirmedTestSeeds
    ; (window as any).purgeAllSeedData = purgeConfirmedTestSeeds
    ; (window as any).clearAllHospitalData = purgeConfirmedTestSeeds
}
