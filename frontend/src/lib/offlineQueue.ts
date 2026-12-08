// Offline write queue for LOW-RISK actions only.
//
// Billing/payments, prescription signing, dispensing, discharge and administration are never
// queued: they need a live server. Only the kinds in QUEUEABLE_KINDS can be saved offline.
//
// Items live in IndexedDB until they reach the server, then are deleted. Every item carries an
// idempotency key, sent as the `Idempotency-Key` header on each attempt. NOTE: the backend does not
// de-duplicate on that header yet, so a request that the server processed but whose reply was lost
// could be applied twice. Only enqueue actions where that is acceptable or add server-side dedupe first.
import { useEffect, useSyncExternalStore } from "react"
import { apiFetch } from "./api"
import { isOnline } from "./pwa"

export const QUEUEABLE_KINDS = {
  nursing_vitals: "Nursing vitals",
  ward_observation: "Ward observation",
  attendance_checkin: "Attendance check-in",
} as const
export type QueueKind = keyof typeof QUEUEABLE_KINDS

export type QueueStatus = "pending" | "syncing" | "failed" | "conflict"

export interface QueueItem {
  id: string
  /** Idempotency key: unique per user action, reused on every retry of that action. */
  key: string
  kind: QueueKind
  label: string
  method: "POST" | "PUT" | "PATCH"
  path: string
  body: Record<string, unknown>
  createdAt: number
  status: QueueStatus
  attempts: number
  error?: string
  /** The server's current copy, when it answered 409. */
  serverVersion?: Record<string, unknown>
}

const DB_NAME = "hospai-offline"
const STORE = "queue"
const MAX_ITEMS = 200
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

// ── IndexedDB ────────────────────────────────────────────────────────────────
let dbPromise: Promise<IDBDatabase> | undefined
function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") return reject(new Error("IndexedDB unavailable"))
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    dbPromise.catch(() => {
      dbPromise = undefined
    })
  }
  return dbPromise
}
async function tx<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const req = run(db.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// ── in-memory snapshot, so the UI can subscribe cheaply ──────────────────────
let items: QueueItem[] = []
const listeners = new Set<() => void>()
function publish(next: QueueItem[]) {
  items = next.sort((a, b) => a.createdAt - b.createdAt)
  listeners.forEach((l) => l())
}
async function reload() {
  try {
    const all = await tx<QueueItem[]>("readonly", (s) => s.getAll() as IDBRequest<QueueItem[]>)
    const cutoff = Date.now() - MAX_AGE_MS
    const fresh = all.filter((i) => i.createdAt >= cutoff)
    for (const old of all.filter((i) => i.createdAt < cutoff)) await tx("readwrite", (s) => s.delete(old.id))
    publish(fresh.map((i) => (i.status === "syncing" ? { ...i, status: "pending" } : i)))
  } catch {
    publish([])
  }
}
if (typeof window !== "undefined") void reload()

async function put(item: QueueItem) {
  await tx("readwrite", (s) => s.put(item))
  publish([...items.filter((i) => i.id !== item.id), item])
}
async function drop(id: string) {
  await tx("readwrite", (s) => s.delete(id))
  publish(items.filter((i) => i.id !== id))
}

// ── public API ───────────────────────────────────────────────────────────────
export function getQueue(): QueueItem[] {
  return items
}
export function pendingCount(): number {
  return items.length
}
export function subscribeQueue(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}
export function useOfflineQueue(): QueueItem[] {
  return useSyncExternalStore(subscribeQueue, getQueue, getQueue)
}

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

export async function enqueue(
  kind: QueueKind,
  request: { method?: "POST" | "PUT" | "PATCH"; path: string; body: Record<string, unknown> },
): Promise<QueueItem> {
  if (!(kind in QUEUEABLE_KINDS)) throw new Error(`"${kind}" cannot be saved offline.`)
  if (!request.path.startsWith("/api/")) throw new Error("Only API paths can be queued.")
  if (items.length >= MAX_ITEMS) throw new Error("The offline queue is full. Reconnect to sync before adding more.")
  const item: QueueItem = {
    id: newId(),
    key: newId(),
    kind,
    label: QUEUEABLE_KINDS[kind],
    method: request.method || "POST",
    path: request.path,
    body: request.body,
    createdAt: Date.now(),
    status: "pending",
    attempts: 0,
  }
  await put(item)
  return item
}

/**
 * Send now when online; if the network fails (or the device is offline) save it to the queue instead.
 * Server rejections (validation, permission, conflict) are NOT queued: they are thrown to the caller.
 */
export async function submitOrQueue<T = unknown>(
  kind: QueueKind,
  request: { method?: "POST" | "PUT" | "PATCH"; path: string; body: Record<string, unknown> },
): Promise<{ queued: false; result: T } | { queued: true; item: QueueItem }> {
  if (isOnline()) {
    try {
      const result = await apiFetch<T>(request.path, {
        method: request.method || "POST",
        body: JSON.stringify(request.body),
      })
      return { queued: false, result }
    } catch (err: any) {
      if (typeof err?.status === "number") throw err // the server answered: not a connectivity problem
    }
  }
  return { queued: true, item: await enqueue(kind, request) }
}

async function send(item: QueueItem) {
  return apiFetch(item.path, {
    method: item.method,
    body: JSON.stringify(item.body),
    headers: { "Idempotency-Key": item.key },
    timeoutMs: 15000,
  })
}

let flushing = false
/** Try every waiting item once, oldest first. Stops early if the network drops. */
export async function flushQueue(): Promise<{ sent: number; failed: number; conflicts: number }> {
  const summary = { sent: 0, failed: 0, conflicts: 0 }
  if (flushing || !isOnline()) return summary
  flushing = true
  try {
    for (const item of [...items].filter((i) => i.status === "pending" || i.status === "failed")) {
      await put({ ...item, status: "syncing", attempts: item.attempts + 1 })
      try {
        await send(item)
        await drop(item.id)
        summary.sent++
      } catch (err: any) {
        if (err?.status === 409) {
          const payload = err.payload || {}
          await put({
            ...item,
            status: "conflict",
            attempts: item.attempts + 1,
            error: err.message,
            serverVersion: (payload.current as Record<string, unknown>) || payload,
          })
          summary.conflicts++
        } else if (typeof err?.status === "number") {
          // The server refused it (validation, permission): retrying unchanged will not help.
          await put({ ...item, status: "failed", attempts: item.attempts + 1, error: err.message })
          summary.failed++
        } else {
          await put({ ...item, status: "pending", attempts: item.attempts + 1, error: err?.message })
          break // network problem: stop and wait for the next reconnect
        }
      }
    }
  } finally {
    flushing = false
  }
  return summary
}

export function retryItem(id: string) {
  const item = items.find((i) => i.id === id)
  return item ? put({ ...item, status: "pending", error: undefined }).then(() => flushQueue()) : Promise.resolve()
}

/** Conflict: "mine" re-sends my edit against the server's current version; "server" discards my edit. */
export async function resolveConflict(id: string, choice: "mine" | "server") {
  const item = items.find((i) => i.id === id)
  if (!item) return
  if (choice === "server") return drop(id)
  const serverVersionNo = (item.serverVersion as { version?: unknown } | undefined)?.version
  const body = typeof serverVersionNo === "number" ? { ...item.body, version: serverVersionNo } : item.body
  await put({ ...item, body, status: "pending", error: undefined, serverVersion: undefined })
  await flushQueue()
}

export async function discardItem(id: string) {
  await drop(id)
}

/** Sign-out: nothing from this user may stay on the device. */
export async function clearQueue() {
  try {
    await tx("readwrite", (s) => s.clear())
  } catch {
    /* nothing stored */
  }
  publish([])
}

/** Mount once: sync when the device reconnects and shortly after start-up. */
export function useQueueAutoSync(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return
    const run = () => void flushQueue()
    window.addEventListener("online", run)
    const t = window.setTimeout(run, 2500)
    const poll = window.setInterval(run, 60_000)
    return () => {
      window.removeEventListener("online", run)
      window.clearTimeout(t)
      window.clearInterval(poll)
    }
  }, [enabled])
}
