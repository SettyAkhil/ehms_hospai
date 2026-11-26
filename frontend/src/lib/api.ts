import { API_BASE } from "./constants"

import type { Notice } from "../types"


const HOSPITAL_CODE_KEY = "hospai_hospital_code"

const DEFAULT_HOSPITAL_CODE = "hosp-default"

export function getHospitalCode(): string {
  if (typeof window === "undefined") return DEFAULT_HOSPITAL_CODE

  const stored = (window.localStorage.getItem(HOSPITAL_CODE_KEY) || "")
    .trim()
    .toLowerCase()

  return stored || DEFAULT_HOSPITAL_CODE
}

export function setHospitalCode(hospitalCode: string): void {
  if (typeof window === "undefined") return

  const normalized =
    (hospitalCode || "").trim().toLowerCase() || DEFAULT_HOSPITAL_CODE

  window.localStorage.setItem(HOSPITAL_CODE_KEY, normalized)
}

export function getCsrfToken(): string | undefined {
  if (typeof document === "undefined") return undefined

  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/)

  return match ? decodeURIComponent(match[1]) : undefined
}

/** Default per-request budget. Overridable via options.timeoutMs. */

export const DEFAULT_TIMEOUT_MS = 3500
export const AUTH_TIMEOUT_MS = 12000

export async function apiFetch<T = any>(
  path: string,

  options: RequestInit & { cache?: RequestCache ;timeoutMs?: number } = {},
): Promise<T> {
  const method = (options.method || "GET").toUpperCase()
  const isAuthRequest = path.startsWith("/api/auth/")

  const csrfToken = getCsrfToken()

  const headers: HeadersInit = {
    "Content-Type": "application/json",

    "X-Hospital-Code": getHospitalCode(),

    ...(csrfToken && method !== "GET" && method !== "HEAD"
      ? { "X-CSRF-Token": csrfToken }
      : {}),

    ...(options.headers || {}),
  }

  // Pulled out of the spread below: `...options` used to land after `headers`

  // and `signal`, so any caller passing its own headers silently dropped the

  // hospital-code/CSRF headers computed above.

  const {
    headers: _ignoredHeaders,
    signal: callerSignal,
    timeoutMs,
    cache,
    ...rest
  } = options

  try {
    const controller = new AbortController()

    // A fetch() that loses the race for one of the browser's ~6 connections per

    // origin sits in a queue with this timer already running, so a budget that

    // is too tight aborts requests that never reached the server at all. Hence

    // seconds, not milliseconds -- the server itself answers in ~10ms.

    const timeoutId = setTimeout(
      () => controller.abort(),
      timeoutMs ?? (isAuthRequest ? AUTH_TIMEOUT_MS : DEFAULT_TIMEOUT_MS),
    )

    if (callerSignal) {
      if (callerSignal.aborted) controller.abort()
      else
        callerSignal.addEventListener("abort", () => controller.abort(), {
          once: true,
        })
    }

    const response = await fetch(`${API_BASE}${path}`, {
      ...rest,

      headers,

      credentials: "include",

      cache: cache || (method === "GET" ? "no-store" : "default"),

      signal: controller.signal,
    })

    clearTimeout(timeoutId)


    if (!response.ok) {
      const payload = await response.json().catch(() => ({}))

      if (
        response.status === 401 &&
        path !== "/api/auth/login" &&
        path !== "/api/auth/session"
      ) {
        window.dispatchEvent(new Event("app:unauthorized"))
      }

      const message = payload.error || payload.message || "Request failed"

      const error = new Error(message) as Error & {
        payload?: any
        status?: number
      }

      error.payload = payload

      error.status = response.status

      throw error
    }

    return response.json()
  } catch (err: any) {
    if (err?.name === "AbortError" && !callerSignal?.aborted) {
      throw new Error(
        isAuthRequest
          ? "Authentication service did not respond. Start the HMS backend and try again."
          : "The request timed out. Please try again.",
      )
    }

    throw err
  }
}

export function withAuthHeaders(
  headers: Record<string, string> = {},
  method = "GET",
): HeadersInit {
  const csrfToken = getCsrfToken()

  return {
    "X-Hospital-Code": getHospitalCode(),

    ...(csrfToken && method !== "GET" && method !== "HEAD"
      ? { "X-CSRF-Token": csrfToken }
      : {}),

    ...headers,
  }
}

export function reportError(
  setNotice?: (notice: Notice | null) => void,

  error?: { status?: number ;message?: string },

  fallbackMessage = "Request failed.",
): void {
  if (error?.status === 401) return

  setNotice?.({ type: "error", message: error?.message || fallbackMessage })
}
