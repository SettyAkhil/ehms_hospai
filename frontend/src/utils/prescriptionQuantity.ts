/**
 * Calculates medicine quantity automatically based on prescribed dose, frequency, and duration.
 * Examples:
 * - "1 tab", "1-0-1", "5 days" => 1 * 2 * 5 = 10
 * - "2 tabs", "1-1-1", "7 days" => 2 * 3 * 7 = 42
 * - "1 cap", "TDS", "3 days" => 1 * 3 * 3 = 9
 * - "1 tab", "BD", "2 weeks" => 1 * 2 * 14 = 28
 */
export interface SupplyPlan {
  status: "ok" | "as_needed" | "needs_frequency" | "needs_duration"
  administrationsPerDay: number | null
  unitsPerDose: number | null
  durationDays: number | null
  totalAdministrations: number | null
  dispensingUnits: number | null
  assumptions: string[]
  /** "server": calculated by the backend. "screen": the same rules run here because the server could not be reached. */
  source: "server" | "screen"
}

/** Doses in a day, or null when the frequency is not understood (never silently once a day). */
function perDay(frequency: string): number | null {
  const f = frequency.trim().toLowerCase()
  if (!f) return null
  if (/^\d+(?:\s*-\s*\d+)+$/.test(f)) return f.split("-").filter((p) => (parseFloat(p) || 0) > 0).length || null
  const h = /\bq\s*(\d{1,2})\s*h\b|every\s*(\d{1,2})\s*(?:hours?|hrs?|h)\b|(\d{1,2})\s*hourly/.exec(f)
  if (h) { const n = parseFloat(h[1] || h[2] || h[3]); return n >= 1 && n <= 24 ? 24 / n : null }
  if (/\b(qid|qds|four times|4 times)\b/.test(f)) return 4
  if (/\b(tds|tid|thrice|three times|3 times)\b/.test(f)) return 3
  if (/\b(bd|bid|twice|two times|2 times)\b/.test(f)) return 2
  if (/\b(od|qd|daily|once|hs|at night|bedtime|morning|nocte|stat)\b/.test(f)) return 1
  return null
}

function durationDays(text: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*(days?|d|weeks?|wks?|w|months?|mo|mos)\b/i.exec(text || "")
  if (!m) return null
  const n = parseFloat(m[1]) * (/^w/i.test(m[2]) ? 7 : /^m/i.test(m[2]) ? 30 : 1)
  return n > 0 ? Math.round(n) : null
}

function unitsPerDose(dosage: string): { units: number; assumed: boolean } {
  const t = (dosage || "").trim()
  const frac = /(\d+)\s*\/\s*(\d+)\s*(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules)\b/i.exec(t)
  if (frac) return { units: parseInt(frac[1], 10) / parseInt(frac[2], 10), assumed: false }
  const m = /(\d+(?:\.\d+)?)\s*(?:tab|tabs|tablet|tablets|cap|caps|capsule|capsules|puff|puffs|pill|pills)\b/i.exec(t) || /^\s*(\d+(?:\.\d+)?)\s*$/.exec(t)
  if (m && parseFloat(m[1]) > 0) return { units: parseFloat(m[1]), assumed: false }
  return { units: 1, assumed: true }
}

/** Scheduled administrations versus units to dispense, with nothing silently assumed. Mirrors the server's plan_supply. */
export function planSupplyLocal(dosage?: string, frequency?: string, duration?: string): SupplyPlan {
  const base: SupplyPlan = { status: "ok", administrationsPerDay: null, unitsPerDose: null, durationDays: null, totalAdministrations: null, dispensingUnits: null, assumptions: [], source: "screen" }
  if (/\b(sos|prn|as needed|as required)\b/i.test(frequency || "")) return { ...base, status: "as_needed", assumptions: ["as needed: the quantity is the prescriber's to set"] }
  const f = perDay(frequency || "") ?? perDay(dosage || "")
  if (f === null) return { ...base, status: "needs_frequency" }
  const pattern = /^\s*(\d+(?:\.\d+)?|½)(?:\s*-\s*(\d+(?:\.\d+)?|½)){2,3}\s*$/.test((frequency || "").trim())
  let upd: number
  const assumptions: string[] = []
  if (pattern) {
    const sum = (frequency || "").split("-").reduce((a, x) => a + (x.trim() === "½" ? 0.5 : parseFloat(x) || 0), 0)
    upd = sum / f
  } else {
    const u = unitsPerDose(dosage || "")
    upd = u.units
    if (u.assumed) assumptions.push("one unit per dose assumed")
  }
  const days = durationDays(duration || "")
  const plan: SupplyPlan = { ...base, administrationsPerDay: f, unitsPerDose: upd, durationDays: days, assumptions }
  if (days === null) return { ...plan, status: "needs_duration" }
  return { ...plan, totalAdministrations: Math.ceil(f * days - 1e-9), dispensingUnits: Math.ceil(upd * f * days - 1e-9) }
}

/** The units to dispense. When the frequency or duration cannot be read this returns 1 as a placeholder: callers must show planSupplyLocal's status. */
export function calculateMedicineQuantity(dosage?: string, frequency?: string, duration?: string): number {
  return Math.max(1, planSupplyLocal(dosage, frequency, duration).dispensingUnits ?? 1)
}
