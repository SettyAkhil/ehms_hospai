/**
 * How sure the screen is about a piece of patient data. Four states, always shown with a word and an icon (never colour alone):
 *  confirmed   - recorded by staff or confirmed by a clinician
 *  reported    - said in the consultation or by the patient, not yet confirmed
 *  missing     - nothing on record (this is NOT the same as "none")
 *  conflicting - two sources disagree
 */
export type DataStatus = "confirmed" | "reported" | "missing" | "conflicting"

export const STATUS_LABEL: Record<DataStatus, { icon: string; label: string; cls: string }> = {
  confirmed: { icon: "✓", label: "Confirmed", cls: "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]" },
  reported: { icon: "◔", label: "Reported, unconfirmed", cls: "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]" },
  missing: { icon: "○", label: "Not recorded", cls: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]" },
  conflicting: { icon: "⚠", label: "Conflict", cls: "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]" },
}

const has = (v?: string | null) => !!v && v.trim() !== "" && v.trim() !== "--"

export interface Reading { value: string; status: DataStatus; source: string; at?: string }

/** One vital sign: confirmed when the nurse recorded it (with who and when), missing otherwise. A conflicting flag is set by the caller. */
export function readVital(value: string | undefined, by?: string, at?: string, conflicting = false): Reading {
  if (!has(value)) return { value: "", status: "missing", source: "" }
  return { value: value!.trim(), status: conflicting ? "conflicting" : "confirmed", source: by ? `Nurse station · ${by}` : "Nurse station", at }
}

export interface AllergyView { status: DataStatus; headline: string; detail: string }

/** What to say about allergies. "No allergies" is only ever said when a clinician ticked "no known allergy". */
export function allergyView(input: { recorded: string[]; noKnown: boolean; reported: string[] }): AllergyView {
  const recorded = input.recorded.map((x) => x.trim()).filter((x) => x && x.toUpperCase() !== "NKDA")
  const reported = input.reported.map((x) => x.trim()).filter(Boolean).filter((r) => !recorded.some((x) => x.toLowerCase().includes(r.toLowerCase())))
  if (recorded.length && reported.length) return { status: "conflicting", headline: "Allergy recorded; more reported", detail: `Recorded: ${recorded.join(", ")}. Also reported in the conversation, not yet confirmed: ${reported.join(", ")}.` }
  if (recorded.length) return { status: "confirmed", headline: "Allergies recorded", detail: recorded.join(", ") }
  if (reported.length) return { status: "reported", headline: "Reaction reported, not confirmed", detail: `${reported.join(", ")} (said in the conversation). Confirm or dismiss it.` }
  if (input.noKnown) return { status: "confirmed", headline: "No known drug allergy", detail: "Confirmed by the clinician." }
  return { status: "missing", headline: "Allergy status not recorded", detail: "Ask the patient. Nothing on file does not mean no allergy." }
}

export type ContextState = "verified" | "unchecked" | "conflict"
export function contextIndicator(input: { hasConsultation: boolean; conflictCount: number; confirmed: boolean }): { state: ContextState; label: string } {
  if (input.conflictCount > 0 && !input.confirmed) return { state: "conflict", label: `Context conflict (${input.conflictCount}): verify the patient` }
  if (!input.hasConsultation) return { state: "unchecked", label: "Not yet compared with a consultation" }
  return { state: "verified", label: input.conflictCount > 0 ? "Conflict confirmed by the doctor" : "Record and consultation agree" }
}
