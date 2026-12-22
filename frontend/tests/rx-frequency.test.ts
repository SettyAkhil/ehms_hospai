import { dosesPerDay, localSplit, unitsPerDose } from "../src/lib/prescriptionAI"

let failed = 0
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : " -> " + detail}`)
  if (!ok) failed++
}
const first = (t: string) => localSplit(t).medications[0]

check("every 6 hours is 4 doses a day", dosesPerDay("Every 6 hours") === 4 && dosesPerDay("q6h") === 4 && dosesPerDay("8 hourly") === 3)
check("an unknown frequency is 0, never 1", dosesPerDay("whenever") === 0 && dosesPerDay("") === 0)
check("1/2 tab is half a unit", unitsPerDose("1/2 tab") === 0.5 && unitsPerDose("2 tab") === 2 && unitsPerDose("") === 1)
const p = first("Paracetamol 500 mg every 6 hours for 3 days")
check("paracetamol every 6 hours for 3 days -> 12 units", p?.quantity === 12 && /6/.test(p.frequency), JSON.stringify(p))
const t = first("Tab Cetirizine 10 mg OD for 5 days")
check("OD for 5 days -> 5", t?.quantity === 5, JSON.stringify(t))
const m = first("Tab Metformin 500 mg TDS for 5 days")
check("TDS for 5 days -> 15", m?.quantity === 15, JSON.stringify(m))

if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
