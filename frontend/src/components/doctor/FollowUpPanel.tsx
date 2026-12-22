import { useMemo } from "react"
import { buildFollowUps, answerTexts, type FollowUpQuestion } from "../../lib/followUpQuestions"
import { buildTurn, type ConsultationNoteSummary, type TranscriptTurn } from "../../lib/medicalVoiceAI"

/**
 * Questions the doctor should ask next, from what the note says and from the medicines on the sheet. A Yes or No is recorded in the
 * consultation as a question and a short reply, so the note, the "not present" list and the safety check all read the same record.
 * A symptom nobody mentions is treated as not present; asking turns that assumption into an answer.
 */
export default function FollowUpPanel({
  turns,
  summary,
  medicines = [],
  onTurns,
}: {
  turns: TranscriptTurn[]
  summary: ConsultationNoteSummary | null
  medicines?: string[]
  onTurns: (turns: TranscriptTurn[], durationSeconds?: number) => void
}) {
  const questions = useMemo(
    () =>
      summary
        ? buildFollowUps({
            present: summary.symptoms.map((s) => s.term),
            denied: summary.deniedSymptoms,
            toConfirm: summary.symptomsToConfirm,
            medicines,
          })
        : [],
    [summary, medicines],
  )
  const denied = summary?.deniedSymptoms ?? []
  if (!summary || (!questions.length && !denied.length)) return null

  const answer = (question: FollowUpQuestion, value: "yes" | "no") => {
    const { question: asked, reply } = answerTexts(question, value)
    const last = turns.length ? turns[turns.length - 1].atMs : 0
    const doctorTurn = buildTurn(asked, { atMs: last + 1, forcedSpeaker: "doctor" })
    const patientTurn = buildTurn(reply, { atMs: last + 2, forcedSpeaker: "patient" })
    if (doctorTurn && patientTurn) onTurns([...turns, doctorTurn, patientTurn])
  }

  return (
    <div className="rounded-xl border border-[#BFDBFE] bg-[#F8FBFF] p-3 space-y-2.5" data-testid="follow-up-panel">
      {questions.length > 0 && (
        <>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#1D4ED8]">Ask the patient</span>
            <span className="text-[11px] text-[#64748B]">Anything not asked is taken as not present</span>
          </div>
          <ul className="space-y-1.5">
            {questions.map((question) => (
              <li key={question.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-white border border-[#E2E8F0] px-3 py-1.5">
                <span className="flex-1 min-w-[200px]">
                  <span className="text-[13px] font-semibold text-[#0F172A]">{question.text}</span>
                  {question.redFlag && <span className="ml-2 text-[10px] font-bold uppercase text-[#B91C1C]">warning sign</span>}
                  <span className="block text-[11px] text-[#64748B]">{question.because}</span>
                </span>
                <span className="inline-flex gap-1.5">
                  <button
                    type="button"
                    onClick={() => answer(question, "yes")}
                    className="h-7 px-3 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] text-[12px] font-bold text-[#B91C1C] hover:bg-[#FEE2E2] cursor-pointer"
                  >
                    Yes
                  </button>
                  <button
                    type="button"
                    onClick={() => answer(question, "no")}
                    className="h-7 px-3 rounded-md border border-[#BBF7D0] bg-[#F0FDF4] text-[12px] font-bold text-[#15803D] hover:bg-[#DCFCE7] cursor-pointer"
                  >
                    No
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      {denied.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#94A3B8]">Not present</span>
          {denied.map((term) => (
            <span key={term} className="text-[11px] font-semibold bg-[#F1F5F9] text-[#475569] border border-[#E2E8F0] px-2 py-0.5 rounded-full">
              {term}
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
