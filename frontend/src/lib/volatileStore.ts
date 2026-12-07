/**
 * Volatile in-memory key-value store for clinical/operational services.
 * Strictly lives in RAM and clears automatically when the browser tab closes,
 * ensuring no PHI/PII is ever persisted to browser localStorage/sessionStorage.
 */

const volatileMemory = new Map<string, string>()

type VolatileWriteHook = (key: string, value: string | null) => void
let onLocalWriteHook: VolatileWriteHook | null = null
let isApplyingRemote = false

export function registerVolatileWriteHook(hook: VolatileWriteHook): void {
  onLocalWriteHook = hook
}

export function setVolatileFromRemote(key: string, value: string | null): void {
  isApplyingRemote = true
  try {
    if (value === null) volatileMemory.delete(key)
    else volatileMemory.set(key, value)
  } finally {
    isApplyingRemote = false
  }
}

export function getVolatileSnapshotEntries(): [string, string][] {
  return Array.from(volatileMemory.entries())
}

export function volatileGetItem(key: string): string | null {
  return volatileMemory.get(key) ?? null
}

export function volatileSetItem(key: string, value: string): void {
  const s = String(value)
  volatileMemory.set(key, s)
  if (!isApplyingRemote && onLocalWriteHook) onLocalWriteHook(key, s)
}

export function volatileRemoveItem(key: string): void {
  volatileMemory.delete(key)
  if (!isApplyingRemote && onLocalWriteHook) onLocalWriteHook(key, null)
}

export function volatileClearPrefix(prefix: string): void {
  for (const k of Array.from(volatileMemory.keys())) {
    if (k.startsWith(prefix)) {
      volatileMemory.delete(k)
      if (!isApplyingRemote && onLocalWriteHook) onLocalWriteHook(k, null)
    }
  }
}

export function volatileReadJson<T>(key: string, fallback: T): T {
  const raw = volatileMemory.get(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function volatileWriteJson(key: string, value: unknown): boolean {
  try {
    const s = JSON.stringify(value)
    volatileMemory.set(key, s)
    if (!isApplyingRemote && onLocalWriteHook) onLocalWriteHook(key, s)
    return true
  } catch {
    return false
  }
}
