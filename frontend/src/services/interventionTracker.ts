import type { MedicationLine, SmartRxAlert } from "./smartrx"

/**
 * Notices what the prescriber did about an alert, so it can be audited: the medicine was removed, replaced by another one,
 * or its dose, frequency or duration was changed. It works from the prescription itself, so it also sees edits made by hand,
 * not only those made with a button.
 */
export interface TrackedAlert {
  alert: SmartRxAlert
  line: MedicationLine
  allNames: string[]
}

export interface DetectedIntervention {
  action: "SWAPPED" | "DOSE_ADJUSTED" | "REMOVED"
  alert: SmartRxAlert
  drugName: string
  replacementDrug?: string
}

const norm = (s: string | undefined) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
export const matchesDrug = (a: string, b: string) => {
  const x = norm(a)
  const y = norm(b)
  return x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))
}
const signature = (m: MedicationLine) => [m.strength, m.dosage, m.frequency, m.duration, m.route].map(norm).join("|")
const named = (meds: MedicationLine[]) => meds.filter((m) => (m.name || "").trim())

/** What to remember after a check: each alert that names a medicine, with that medicine's line as it was. */
export function snapshotAlerted(alerts: SmartRxAlert[], meds: MedicationLine[]): TrackedAlert[] {
  const lines = named(meds)
  const out: TrackedAlert[] = []
  const seen = new Set<string>()
  for (const alert of alerts) {
    if (alert.severity !== "critical" && alert.severity !== "warning") continue
    if (!alert.drug_name || seen.has(alert.id)) continue
    const line = lines.find((m) => matchesDrug(m.name, alert.drug_name))
    if (!line) continue
    seen.add(alert.id)
    out.push({ alert, line: { ...line }, allNames: lines.map((m) => m.name) })
  }
  return out
}

export function detectInterventions(tracked: TrackedAlert[], meds: MedicationLine[]): DetectedIntervention[] {
  const lines = named(meds)
  const found: DetectedIntervention[] = []
  for (const t of tracked) {
    const now = lines.find((m) => matchesDrug(m.name, t.alert.drug_name))
    if (!now) {
      const added = lines.filter((m) => !t.allNames.some((n) => matchesDrug(n, m.name)))
      found.push({
        action: added.length === 1 ? "SWAPPED" : "REMOVED",
        alert: t.alert,
        drugName: t.alert.drug_name,
        replacementDrug: added.length === 1 ? added[0].name : undefined,
      })
    } else if (signature(now) !== signature(t.line)) {
      found.push({ action: "DOSE_ADJUSTED", alert: t.alert, drugName: t.alert.drug_name })
    }
  }
  return found
}
