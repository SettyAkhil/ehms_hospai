/**
 * A doctor's own reusable order sets: the text of a sheet (diagnosis, Rx lines, investigations) saved under a name and
 * applied later in one click. Kept per doctor. A set holds text the doctor chose to save, so it must not carry patient details:
 * the screen says so, and a set is checked against the patient's name when it is saved.
 */
export interface DoctorOrderSet {
  id: string
  title: string
  text: string
  createdAt: string
}

const KEY = "hospai_doctor_order_sets_v1"
const MAX_SETS = 40
const MAX_TEXT = 4000

type Store = Pick<Storage, "getItem" | "setItem">
const defaultStore = (): Store | null => (typeof localStorage === "undefined" ? null : localStorage)

function readAll(store: Store | null): Record<string, DoctorOrderSet[]> {
  if (!store) return {}
  try {
    const parsed = JSON.parse(store.getItem(KEY) || "{}")
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

export function listOrderSets(doctorKey: string, store: Store | null = defaultStore()): DoctorOrderSet[] {
  const sets = readAll(store)[doctorKey]
  return Array.isArray(sets) ? sets.filter((s) => s && typeof s.id === "string" && typeof s.text === "string") : []
}

export type SaveResult = { ok: true; set: DoctorOrderSet } | { ok: false; message: string }

export function saveOrderSet(
  doctorKey: string,
  title: string,
  text: string,
  options: { patientName?: string; umr?: string } = {},
  store: Store | null = defaultStore(),
): SaveResult {
  const name = title.trim().slice(0, 60)
  const body = text.trim()
  if (!store) return { ok: false, message: "Storage is not available." }
  if (!name) return { ok: false, message: "Give the set a name." }
  if (!body) return { ok: false, message: "The sheet is empty." }
  if (body.length > MAX_TEXT) return { ok: false, message: "The sheet is too long to save as a set." }
  const lower = body.toLowerCase()
  const patient = (options.patientName || "").trim().toLowerCase()
  if ((patient.length >= 3 && lower.includes(patient)) || (options.umr && lower.includes(options.umr.toLowerCase())))
    return { ok: false, message: "The sheet contains this patient's name or ID. Remove it before saving a reusable set." }
  const all = readAll(store)
  const mine = listOrderSets(doctorKey, store)
  if (mine.length >= MAX_SETS) return { ok: false, message: `At most ${MAX_SETS} sets.` }
  const set: DoctorOrderSet = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    title: name,
    text: body,
    createdAt: new Date().toISOString(),
  }
  const withoutSameName = mine.filter((s) => s.title.toLowerCase() !== name.toLowerCase())
  all[doctorKey] = [set, ...withoutSameName]
  store.setItem(KEY, JSON.stringify(all))
  return { ok: true, set }
}

export function removeOrderSet(doctorKey: string, id: string, store: Store | null = defaultStore()): void {
  if (!store) return
  const all = readAll(store)
  all[doctorKey] = listOrderSets(doctorKey, store).filter((s) => s.id !== id)
  store.setItem(KEY, JSON.stringify(all))
}
