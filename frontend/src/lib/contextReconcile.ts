import type { ContextConflict } from "./clinicalFacts"

/**
 * What the doctor decided where the record and the consultation disagree. Nothing here overwrites the patient's record: the choice
 * applies to this visit's checks, and is written to the audit trail by the caller.
 *  keep_record        the record is right
 *  use_consultation   the consultation is right (applies to this visit only)
 *  new_value          neither: the doctor enters a verified value
 *  keep_both          both are real readings (weight on different days); checks use the record's
 *  uncertain          cannot tell yet: patient-specific medicines stay blocked
 */
export type ContextChoice = "keep_record" | "use_consultation" | "new_value" | "keep_both" | "uncertain"
export interface ContextResolution { choice: ContextChoice; value?: number }
export type ContextResolutions = Partial<Record<ContextConflict["field"], ContextResolution>>

export const CHOICE_LABEL: Record<ContextChoice, string> = {
  keep_record: "Confirmed the record",
  use_consultation: "Confirmed the consultation",
  new_value: "Recorded a new verified value",
  keep_both: "Kept both readings",
  uncertain: "Marked uncertain",
}

/** A conflict still stops medicines until the doctor has chosen something other than "uncertain". */
export const isResolved = (r?: ContextResolution) => !!r && r.choice !== "uncertain" && (r.choice !== "new_value" || (typeof r.value === "number" && r.value > 0))

export function unresolved(conflicts: ContextConflict[], resolutions: ContextResolutions): ContextConflict[] {
  return conflicts.filter((c) => !isResolved(resolutions[c.field]))
}

/** The value the checks use for this visit. The record is the default; only an explicit choice moves it. */
export function effectiveValue(conflict: ContextConflict | undefined, r?: ContextResolution): number | undefined {
  if (!conflict) return undefined
  if (!r || !isResolved(r)) return conflict.registeredValue
  if (r.choice === "use_consultation") return conflict.saidValue
  if (r.choice === "new_value") return r.value
  return conflict.registeredValue
}
