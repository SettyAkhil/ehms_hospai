// PWA plumbing: service-worker registration, update + install prompts, online status,
// and the cache wipe that sign-out must perform. No patient data is handled here.
import { useEffect, useSyncExternalStore } from "react"

type Listener = () => void

// ── tiny external store ──────────────────────────────────────────────────────
interface PwaState {
  updateReady: boolean
  installable: boolean
  installed: boolean
  simulatedOffline: boolean
}
let state: PwaState = { updateReady: false, installable: false, installed: false, simulatedOffline: false }
const listeners = new Set<Listener>()
function set(patch: Partial<PwaState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l())
}
function subscribe(l: Listener) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export function usePwaState(): PwaState {
  return useSyncExternalStore(subscribe, () => state, () => state)
}

// ── service worker ───────────────────────────────────────────────────────────
let registration: ServiceWorkerRegistration | undefined
let deferredInstall: (Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }) | undefined

export function registerServiceWorker() {
  if (typeof window === "undefined") return
  // Only in a production build: a worker in `vite dev` would cache stale modules.
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js", { scope: "/" })
      .then((reg) => {
        registration = reg
        const watch = (worker: ServiceWorker | null) => {
          if (!worker) return
          worker.addEventListener("statechange", () => {
            // "installed" with an existing controller = an update is waiting, not the first install.
            if (worker.state === "installed" && navigator.serviceWorker.controller) set({ updateReady: true })
          })
        }
        if (reg.waiting && navigator.serviceWorker.controller) set({ updateReady: true })
        watch(reg.installing)
        reg.addEventListener("updatefound", () => watch(reg.installing))
        // Look for a new version when the app returns to the foreground, and hourly.
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") void reg.update().catch(() => undefined)
        })
        window.setInterval(() => void reg.update().catch(() => undefined), 60 * 60 * 1000)
      })
      .catch((err) => console.warn("Service worker registration failed", err))

    let reloading = false
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return
      reloading = true
      window.location.reload()
    })
  })

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault()
    deferredInstall = e as typeof deferredInstall
    set({ installable: true })
  })
  window.addEventListener("appinstalled", () => {
    deferredInstall = undefined
    set({ installable: false, installed: true })
  })
  if (window.matchMedia?.("(display-mode: standalone)").matches) set({ installed: true })
}

/** The user tapped "Refresh": activate the waiting worker (the page reloads on controllerchange). */
export function applyUpdate() {
  registration?.waiting?.postMessage({ type: "SKIP_WAITING" })
}

export async function promptInstall(): Promise<boolean> {
  if (!deferredInstall) return false
  await deferredInstall.prompt()
  const choice = await deferredInstall.userChoice.catch(() => ({ outcome: "dismissed" }))
  deferredInstall = undefined
  set({ installable: false })
  return choice.outcome === "accepted"
}

const INSTALL_DISMISSED_KEY = "hospai_install_prompt_dismissed_at"
export function installPromptSnoozed(): boolean {
  try {
    const at = Number(localStorage.getItem(INSTALL_DISMISSED_KEY) || 0)
    return Date.now() - at < 7 * 24 * 60 * 60 * 1000
  } catch {
    return false
  }
}
export function snoozeInstallPrompt() {
  try {
    localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now()))
  } catch {
    /* ignore */
  }
}

/** Sign-out: delete every cache this app owns so nothing survives on a shared device. */
export async function clearPwaCaches(): Promise<void> {
  try {
    if ("caches" in window) {
      const names = await caches.keys()
      await Promise.all(names.filter((n) => n.startsWith("hospai-")).map((n) => caches.delete(n)))
    }
    const worker = navigator.serviceWorker?.controller
    if (worker) worker.postMessage({ type: "CLEAR_CACHES" })
  } catch (err) {
    console.warn("Could not clear PWA caches", err)
  }
}

// ── connectivity ─────────────────────────────────────────────────────────────
const SIM_KEY = "hospai_simulate_offline"
/** Developer aid (development builds only): pretend the network is down. */
export function setSimulatedOffline(on: boolean) {
  if (!import.meta.env.DEV) return
  try {
    if (on) sessionStorage.setItem(SIM_KEY, "1")
    else sessionStorage.removeItem(SIM_KEY)
  } catch {
    /* ignore */
  }
  set({ simulatedOffline: on })
  window.dispatchEvent(new Event(on ? "offline" : "online"))
}
if (typeof window !== "undefined" && import.meta.env.DEV) {
  try {
    state = { ...state, simulatedOffline: sessionStorage.getItem(SIM_KEY) === "1" }
  } catch {
    /* ignore */
  }
}

export function isOnline(): boolean {
  if (state.simulatedOffline) return false
  return typeof navigator === "undefined" ? true : navigator.onLine
}

export function useOnline(): boolean {
  const simulated = usePwaState().simulatedOffline
  const online = useSyncExternalStore(
    (cb) => {
      window.addEventListener("online", cb)
      window.addEventListener("offline", cb)
      return () => {
        window.removeEventListener("online", cb)
        window.removeEventListener("offline", cb)
      }
    },
    () => navigator.onLine,
    () => true,
  )
  return online && !simulated
}

/** Re-run `callback` whenever the device comes back online. */
export function useOnReconnect(callback: () => void) {
  useEffect(() => {
    const handler = () => {
      if (isOnline()) callback()
    }
    window.addEventListener("online", handler)
    return () => window.removeEventListener("online", handler)
  }, [callback])
}
