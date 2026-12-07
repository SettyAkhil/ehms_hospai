import { useEffect, useState } from "react"
import { fetchBaselineConditions, type BaselineOption } from "../services/smartrx"

export interface BaselineConditionsState {
  status: "loading" | "ready" | "unavailable"
  options: BaselineOption[]
  message?: string
}

/** The congenital / baseline conditions a prescriber may record, loaded once from the server (the list is data, not code). */
export function useBaselineConditions(): BaselineConditionsState {
  const [state, setState] = useState<BaselineConditionsState>({ status: "loading", options: [] })
  useEffect(() => {
    let cancelled = false
    fetchBaselineConditions().then((outcome) => {
      if (cancelled) return
      setState(outcome.kind === "ok" ? { status: "ready", options: outcome.items } : { status: "unavailable", options: [], message: outcome.message })
    })
    return () => {
      cancelled = true
    }
  }, [])
  return state
}
