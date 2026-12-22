/**
 * Whether orders may leave the room, and why not. The server still has the last word (it checks again and signs the clearance the
 * pharmacy requires); this is what the doctor sees BEFORE pressing send, built from the same facts.
 *
 *  medicines     blocked by: a critical alert nobody has acknowledged, an unsettled patient-context conflict, a line whose frequency
 *                cannot be read, or a safety check that is still running. If the safety check could not run at all, medicines need an
 *                audited reason, so they are "needs_reason", not silently allowed.
 *  investigations are blocked only by an unsettled patient-context conflict (tests do not depend on weight or allergy).
 */
export type AuthState = "ready" | "blocked" | "checking" | "needs_reason"
export interface AuthInput {
  checkStatus: "idle" | "loading" | "ready"
  engineRan: boolean
  unacknowledgedCriticals: number
  unresolvedContextConflicts: number
  linesWithUnreadableFrequency: number
  medicineCount: number
  investigationCount: number
  hasDiagnosis: boolean
  allergyRecorded: boolean
}
export interface Authorisation {
  medicines: { state: AuthState; reasons: string[] }
  investigations: { state: AuthState; reasons: string[] }
  warnings: string[]
}

export function authorise(i: AuthInput): Authorisation {
  const med: string[] = []
  let medState: AuthState = "ready"
  if (i.unresolvedContextConflicts > 0) med.push("The record and the consultation disagree about the patient. Verify the patient first.")
  if (i.linesWithUnreadableFrequency > 0) med.push(`${i.linesWithUnreadableFrequency} medicine line${i.linesWithUnreadableFrequency > 1 ? "s have" : " has"} a frequency that cannot be read. Choose one.`)
  if (i.unacknowledgedCriticals > 0) med.push(`${i.unacknowledgedCriticals} critical safety alert${i.unacknowledgedCriticals > 1 ? "s" : ""} not yet acknowledged with a reason.`)
  if (med.length) medState = "blocked"
  else if (i.medicineCount > 0 && i.checkStatus === "loading") { medState = "checking"; med.push("The safety check is still running.") }
  else if (i.medicineCount > 0 && !i.engineRan && i.checkStatus === "ready") { medState = "needs_reason"; med.push("The safety check could not run. Sending needs a written reason, which is audited.") }

  const inv: string[] = []
  if (i.unresolvedContextConflicts > 0) inv.push("The record and the consultation disagree about the patient. Verify the patient first.")
  const warnings: string[] = []
  if (!i.hasDiagnosis) warnings.push("No diagnosis is written.")
  if (!i.allergyRecorded && i.medicineCount > 0) warnings.push("Allergy status is not recorded.")
  return { medicines: { state: medState, reasons: med }, investigations: { state: inv.length ? "blocked" : "ready", reasons: inv }, warnings }
}
