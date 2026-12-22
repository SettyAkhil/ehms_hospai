import type { MedicineMatchResult } from "../utils/medicineMatcher"

/**
 * How a prescribed medicine stands against the pharmacy's stock, for the badge under its name.
 * "unclassified" means the pharmacy catalogue has no match: the doctor can pick a close one, or send it as written
 * and the pharmacist sources or substitutes it. This is information only; it never blocks a send.
 */
export type StockKind = "in_stock" | "low" | "out_of_stock" | "unclassified" | "unknown"

export interface StockStatus {
  kind: StockKind
  label: string
  /** Close catalogue names, best first, for one-click replacement (unclassified or out of stock). */
  suggestions: string[]
}

const nameOf = (m: { medicineName?: string; brandName?: string }) => m.medicineName || m.brandName || ""

export function stockStatusFor(match: MedicineMatchResult | null, quantity: number): StockStatus {
  if (!match) return { kind: "unknown", label: "", suggestions: [] }
  const alternatives = (match.candidates || [])
    .filter((c) => c.hasStock && c.medicine.id !== match.matchedMedicine?.id)
    .map((c) => nameOf(c.medicine as any))
    .filter(Boolean)
    .slice(0, 3)
  if (!match.matchedMedicine || match.confidence === "none") {
    const close = (match.candidates || []).map((c) => nameOf(c.medicine as any)).filter(Boolean).slice(0, 3)
    return { kind: "unclassified", label: "Not in the pharmacy catalogue", suggestions: close }
  }
  const stock = Number(match.totalStock) || 0
  if (!match.hasStock || stock <= 0) return { kind: "out_of_stock", label: "Out of stock", suggestions: alternatives }
  const need = Math.max(1, Number(quantity) || 1)
  if (stock < need) return { kind: "low", label: `Only ${stock} in stock (need ${need})`, suggestions: alternatives }
  return { kind: "in_stock", label: `In stock (${stock})`, suggestions: [] }
}
