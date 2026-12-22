/** Lab results and radiology reports for the AI case review, taken from what this screen already holds (the lab and radiology stores live in the
 *  browser's synced data, not in the SmartRx database). Only results that were actually entered; nothing is inferred. No names, phones or ids. */

export interface ScreenLab { name: string; value: string; unit?: string; flag?: string; range?: string; date?: string }
export interface ScreenRadiology { study: string; modality?: string; impression: string; date?: string; final: boolean }
export interface ScreenRecords { labs: ScreenLab[]; radiology: ScreenRadiology[] }

interface LabOrderLike { createdAt?: string; status?: string; tests?: { name: string; status?: string; result?: string; resultUnit?: string; referenceRange?: string; flag?: string; resultedAt?: string; results?: Record<string, { value: string; unit?: string; referenceRange?: string; flag?: string }> }[] }
interface StudyLike { study?: string; modality?: string; impression?: string[]; reportStatus?: string; workflowStatus?: string; finalizedAt?: string; orderDate?: string; ordered?: string }

const MAX_LABS = 20
const MAX_RADIOLOGY = 5
const clean = (v: unknown, max = 160) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max)

export function screenRecords(orders: LabOrderLike[], studies: StudyLike[]): ScreenRecords {
  const labs: ScreenLab[] = []
  for (const order of orders) {
    for (const t of order.tests ?? []) {
      const date = clean(t.resultedAt || order.createdAt, 10) || undefined
      const params = Object.entries(t.results ?? {}).filter(([, r]) => clean(r?.value))
      if (params.length) {
        for (const [name, r] of params) labs.push({ name: clean(name, 60), value: clean(r.value, 40), unit: clean(r.unit, 20) || undefined, flag: clean(r.flag, 10) || undefined, range: clean(r.referenceRange, 30) || undefined, date })
      } else if (clean(t.result)) {
        labs.push({ name: clean(t.name, 60), value: clean(t.result, 40), unit: clean(t.resultUnit, 20) || undefined, flag: clean(t.flag, 10) || undefined, range: clean(t.referenceRange, 30) || undefined, date })
      }
    }
  }
  labs.sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")))

  const radiology: ScreenRadiology[] = studies
    .filter((s) => (s.impression ?? []).some((line) => clean(line)))        // a report with an impression; an order alone says nothing about the patient
    .map((s) => ({
      study: clean(s.study, 80),
      modality: clean(s.modality, 8) || undefined,
      impression: clean((s.impression ?? []).join(" "), 400),
      date: clean(s.finalizedAt || s.orderDate || s.ordered, 10) || undefined,
      final: /^final/i.test(String(s.reportStatus ?? "")) || s.workflowStatus === "FINALIZED",
    }))
    .sort((a, b) => String(b.date ?? "").localeCompare(String(a.date ?? "")))
  return { labs: labs.slice(0, MAX_LABS), radiology: radiology.slice(0, MAX_RADIOLOGY) }
}
