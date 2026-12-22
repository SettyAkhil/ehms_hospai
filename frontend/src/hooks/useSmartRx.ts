import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  evaluatePrescription,
  fetchSmartRxAiReview,
  medicationItems,
  requestSignature,
  type MedicationLine,
  type SmartRxAiReview,
  type SmartRxOutcome,
  type SmartRxPatient,
} from "../services/smartrx"

export interface SmartRxState {
  status: "idle" | "loading" | "ready"
  outcome?: SmartRxOutcome
  aiLoading?: boolean
  aiReview?: SmartRxAiReview | null
  /** The exact question the outcome answers. An outcome is only trusted for a prescription with the same signature. */
  signature?: string
}

/**
 * Runs the safety check as the prescription changes: debounced, one request in flight, and an answer for an older
 * prescription is never shown against a newer one.
 */
export function useSmartRx(patient: SmartRxPatient | null, medications: MedicationLine[], options: { enabled?: boolean; debounceMs?: number } = {}) {
  const { enabled = true, debounceMs = 800 } = options
  const [state, setState] = useState<SmartRxState>({ status: "idle" })
  const sequence = useRef(0)
  const signature = useMemo(() => (patient ? requestSignature(patient, medications) : ""), [patient, medications])
  const hasItems = !!patient && medicationItems(medications).length > 0
  const visit = `${patient?.patientId ?? ""}|${patient?.encounterId ?? ""}`
  const shownVisit = useRef(visit)

  const run = useCallback(
    async (target: SmartRxPatient, meds: MedicationLine[], sig: string): Promise<SmartRxOutcome> => {
      const mine = ++sequence.current
      setState((prev) => ({ ...prev, status: "loading", aiLoading: false, aiReview: null }))
      const outcome = await evaluatePrescription(target, meds)
      if (mine === sequence.current) {
        setState({ status: "ready", outcome, signature: sig, aiLoading: outcome.kind === "ok", aiReview: null })
        if (outcome.kind === "ok") {
          void fetchSmartRxAiReview(target, meds).then((aiReview) => {
            if (mine === sequence.current) {
              setState((prev) => ({ ...prev, aiLoading: false, aiReview }))
            }
          })
        }
      }
      return outcome
    },
    [],
  )

  useEffect(() => {
    // An answer still on its way for the previous inputs is dropped, and another patient's findings are never kept on screen.
    sequence.current++
    if (shownVisit.current !== visit) {
      shownVisit.current = visit
      setState({ status: "idle" })
    }
    if (!enabled || !patient || !hasItems) {
      setState({ status: "idle" })
      return
    }
    setState((prev) => (prev.signature === signature && prev.status === "ready" ? prev : { ...prev, status: "loading" }))
    const timer = setTimeout(() => void run(patient, medications, signature), debounceMs)
    return () => clearTimeout(timer)
    // `signature` captures every input that matters; `patient`/`medications` are read from the same render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, visit, enabled, hasItems, debounceMs])

  /** Check an exact prescription right now (used just before sending). Reuses a current answer instead of asking twice. */
  const evaluateNow = useCallback(
    async (target: SmartRxPatient, meds: MedicationLine[]): Promise<SmartRxOutcome | null> => {
      if (!medicationItems(meds).length) return null
      const sig = requestSignature(target, meds)
      if (state.status === "ready" && state.signature === sig && state.outcome) return state.outcome
      return run(target, meds, sig)
    },
    [run, state],
  )

  const isCurrent = state.status === "ready" && state.signature === signature
  return { state, isCurrent, evaluateNow, hasItems }
}
