// Device PIN lock: a convenience screen-lock on top of the normal server session, for shared ward
// tablets and phones left on a desk. It is NOT authentication: the server session stays valid and
// the PIN never leaves this device. Too many wrong PINs sign the user out (a real login is required).
import { useEffect, useSyncExternalStore } from "react"

const KEY = "hospai_device_lock_v1"
const LOCKED_FLAG = "hospai_device_locked"
const ITERATIONS = 150_000
export const MAX_ATTEMPTS = 5
export const AUTO_LOCK_CHOICES = [0, 1, 5, 15] as const // minutes; 0 = only when locked by hand

interface Stored {
  owner: string
  salt: string
  hash: string
  autoLockMinutes: number
}

type Listener = () => void
const listeners = new Set<Listener>()
let locked = typeof sessionStorage !== "undefined" && sessionStorage.getItem(LOCKED_FLAG) === "1"
let attempts = 0

function emit() {
  listeners.forEach((l) => l())
}
function read(): Stored | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Stored) : null
  } catch {
    return null
  }
}
function write(v: Stored | null) {
  try {
    if (v) localStorage.setItem(KEY, JSON.stringify(v))
    else localStorage.removeItem(KEY)
  } catch {
    /* storage unavailable */
  }
  emit()
}
function toHex(buf: ArrayBuffer | Uint8Array): string {
  return Array.from(new Uint8Array(buf as ArrayBuffer), (b) => b.toString(16).padStart(2, "0")).join("")
}
function fromHex(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/.{2}/g) || [], (h) => parseInt(h, 16))
}
async function derive(pin: string, salt: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"])
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: ITERATIONS },
    key,
    256,
  )
  return toHex(bits)
}

export function isValidPin(pin: string) {
  return /^\d{4,6}$/.test(pin)
}

export async function setPin(owner: string, pin: string, autoLockMinutes = 5) {
  if (!isValidPin(pin)) throw new Error("PIN must be 4 to 6 digits.")
  const salt = crypto.getRandomValues(new Uint8Array(16))
  write({ owner, salt: toHex(salt), hash: await derive(pin, salt), autoLockMinutes })
}

export function setAutoLockMinutes(minutes: number) {
  const cur = read()
  if (cur) write({ ...cur, autoLockMinutes: minutes })
}

export function removePin() {
  write(null)
  unlock()
}

export function hasPinFor(owner: string): boolean {
  const cur = read()
  return !!cur && cur.owner === owner
}

/** A PIN that belongs to someone else must never lock (or be reused by) a different user. */
export function forgetPinIfNotOwner(owner: string) {
  const cur = read()
  if (cur && cur.owner !== owner) write(null)
}

export function lockNow() {
  if (!read()) return
  locked = true
  try {
    sessionStorage.setItem(LOCKED_FLAG, "1")
  } catch {
    /* ignore */
  }
  emit()
}

export function unlock() {
  locked = false
  attempts = 0
  try {
    sessionStorage.removeItem(LOCKED_FLAG)
  } catch {
    /* ignore */
  }
  emit()
}

/** "ok", "wrong" (with attempts left) or "too_many" (caller must sign the user out). */
export async function tryUnlock(pin: string): Promise<{ result: "ok" | "wrong" | "too_many"; left: number }> {
  const cur = read()
  if (!cur) {
    unlock()
    return { result: "ok", left: MAX_ATTEMPTS }
  }
  const hash = await derive(pin, fromHex(cur.salt))
  if (hash === cur.hash) {
    unlock()
    return { result: "ok", left: MAX_ATTEMPTS }
  }
  attempts += 1
  const left = Math.max(0, MAX_ATTEMPTS - attempts)
  return { result: left === 0 ? "too_many" : "wrong", left }
}

function snapshot() {
  const cur = read()
  return `${locked ? 1 : 0}|${cur ? cur.owner : ""}|${cur ? cur.autoLockMinutes : 0}`
}
export function useDeviceLock() {
  const snap = useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
    snapshot,
    snapshot,
  )
  const [lockedFlag, owner, minutes] = snap.split("|")
  return { locked: lockedFlag === "1" && !!owner, owner, autoLockMinutes: Number(minutes) || 0, enabled: !!owner }
}

/** Lock after `minutes` without touching the screen, and as soon as the app returns from being hidden that long. */
export function useAutoLock(active: boolean, minutes: number) {
  useEffect(() => {
    if (!active || minutes <= 0) return
    const limit = minutes * 60_000
    let last = Date.now()
    let hiddenAt = 0
    const touch = () => {
      last = Date.now()
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now()
      else if (hiddenAt && Date.now() - hiddenAt >= limit) lockNow()
      else touch()
    }
    const events = ["pointerdown", "keydown", "touchstart", "scroll"] as const
    events.forEach((e) => window.addEventListener(e, touch, { passive: true }))
    document.addEventListener("visibilitychange", onVisibility)
    const timer = window.setInterval(() => {
      if (Date.now() - last >= limit) lockNow()
    }, 15_000)
    return () => {
      events.forEach((e) => window.removeEventListener(e, touch))
      document.removeEventListener("visibilitychange", onVisibility)
      window.clearInterval(timer)
    }
  }, [active, minutes])
}
