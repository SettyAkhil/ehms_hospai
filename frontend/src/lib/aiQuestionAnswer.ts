/**
 * How a doctor's answer to an AI-proposed question is written into the consultation: as the patient's short reply. Yes and No keep their
 * meaning for the symptom asked about; "not known" settles nothing; a number, date, choice or free text is recorded as said and does not
 * turn the symptom on or off by itself.
 */
export type AnswerType = "yes_no" | "number" | "date" | "text" | "choice"

export interface QuestionLike {
  answer_type?: AnswerType
  unit?: string
}

export type AnswerValue = { kind: "yes" } | { kind: "no" } | { kind: "unknown" } | { kind: "value"; value: string }

export function formatAnswer(question: QuestionLike, answer: AnswerValue): string | null {
  if (answer.kind === "yes") return "Yes"
  if (answer.kind === "no") return "No"
  if (answer.kind === "unknown") return "Not known"
  const value = answer.value.trim()
  if (!value) return null
  if (question.answer_type === "number") {
    const number = Number(value.replace(/,/g, "."))
    if (!Number.isFinite(number)) return null
    return question.unit ? `${number} ${question.unit}` : String(number)
  }
  if (question.answer_type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
  return value.slice(0, 200)
}
