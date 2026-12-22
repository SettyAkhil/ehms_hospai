/**
 * What is still unknown before the prescription is trusted, in three tiers. Deterministic: it only looks at what is on record and
 * what is being prescribed, and it never asks for something already recorded. It does not judge whether a medicine is suitable.
 *  - critical:   the safety check cannot be relied on without it (allergy status, a weight for a weight-based or paediatric dose)
 *  - relevant:   it changes the check for a medicine on the sheet (kidney function for metformin / NSAIDs / ACE inhibitors)
 *  - additional: useful, not blocking
 * A scoring aid such as Centor is offered only when sore throat or pharyngitis is actually recorded.
 */
export type MissingTier = "critical" | "relevant" | "additional"
export interface MissingItem { id: string; tier: MissingTier; text: string; because: string }

export interface MissingInfoInput {
  age?: number
  sex?: string
  /** Allergy texts as on screen; "NKDA" = none known; empty = not asked. */
  allergies?: string[]
  weightKg?: number
  creatinineMgDl?: number
  pregnant?: boolean
  vitals?: { bp?: string; pulse?: unknown; temperature?: unknown }
  symptoms?: string[]
  diagnosis?: string
  medicines: string[]
}

const RENAL_DRUG = /\b(metformin|ibuprofen|diclofenac|aceclofenac|naproxen|ketorolac|etoricoxib|nimesulide|enalapril|ramipril|lisinopril|perindopril|captopril|losartan|telmisartan|spironolactone|gentamicin|amikacin)\b/i
const PREG_DRUG = /\b(enalapril|ramipril|lisinopril|perindopril|captopril|losartan|telmisartan|atorvastatin|rosuvastatin|simvastatin|warfarin|doxycycline|methotrexate|isotretinoin)\b/i
const filled = (v: unknown) => v !== undefined && v !== null && String(v).trim() !== "" && String(v).toLowerCase() !== "not recorded"

export function missingInfo(i: MissingInfoInput): MissingItem[] {
  const meds = i.medicines.map((m) => m.trim()).filter(Boolean)
  const out: MissingItem[] = []
  if (!(i.allergies ?? []).length) {
    out.push({ id: "allergy", tier: "critical", text: "Allergy status has not been recorded.", because: "Ask about drug allergies, or tick no known allergy." })
  }
  if (meds.length && !(typeof i.weightKg === "number" && i.weightKg > 0)) {
    const child = typeof i.age === "number" && i.age < 18
    out.push({
      id: "weight",
      tier: child ? "critical" : "relevant",
      text: "Weight is not recorded.",
      because: child ? "A child's dose depends on weight." : "Weight-based doses and the kidney estimate need it.",
    })
  }
  const renal = meds.find((m) => RENAL_DRUG.test(m))
  if (renal && !(typeof i.creatinineMgDl === "number" && i.creatinineMgDl > 0)) {
    out.push({ id: "renal", tier: "relevant", text: "Kidney function (creatinine) is not on record.", because: `It changes the check for ${renal}.` })
  }
  const preg = meds.find((m) => PREG_DRUG.test(m))
  const maybePregnant = /^f/i.test(i.sex ?? "") && typeof i.age === "number" && i.age >= 12 && i.age <= 50
  if (preg && maybePregnant && i.pregnant === undefined) {
    out.push({ id: "pregnancy", tier: "critical", text: "Pregnancy status has not been asked.", because: `${preg} is not safe in pregnancy.` })
  }
  if (!filled(i.vitals?.bp)) out.push({ id: "bp", tier: "additional", text: "Blood pressure is not recorded.", because: "" })
  if (!filled(i.vitals?.pulse)) out.push({ id: "pulse", tier: "additional", text: "Pulse is not recorded.", because: "" })
  const throat = [...(i.symptoms ?? []), i.diagnosis ?? ""].some((s) => /sore throat|throat pain|pharyngitis|tonsillitis/i.test(s))
  if (throat) out.push({ id: "centor", tier: "relevant", text: "Sore throat: fever, tonsillar exudate, tender neck glands and absence of cough have not all been assessed.", because: "These score the chance of a bacterial throat infection (Centor) before an antibiotic." })
  const rank: Record<MissingTier, number> = { critical: 0, relevant: 1, additional: 2 }
  return out.sort((a, b) => rank[a.tier] - rank[b.tier])
}
