import "./shim"
import { screenRecords } from "../src/lib/reviewRecords"

let failed = 0
const check = (name: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed++ }

const orders = [
  { createdAt: "2026-12-01T10:00:00Z", tests: [
    { name: "Serum creatinine", status: "Completed", result: "1.9", resultUnit: "mg/dL", flag: "H", referenceRange: "0.6-1.2", resultedAt: "2026-12-02T08:00:00Z" },
    { name: "CBC", results: { Haemoglobin: { value: "11.2", unit: "g/dL", flag: "L" }, WBC: { value: "" } } },
    { name: "LFT", status: "Ordered" },
  ] },
]
const studies = [
  { study: "Chest X-ray", modality: "XR", impression: ["Right lower zone consolidation."], reportStatus: "Final", finalizedAt: "2026-12-03T09:00:00Z" },
  { study: "USG abdomen", modality: "US", impression: [], reportStatus: "Pending Report" },
]
const r = screenRecords(orders, studies)
check("a resulted test becomes a lab with unit, flag and range", r.labs.some((l) => l.name === "Serum creatinine" && l.value === "1.9" && l.unit === "mg/dL" && l.flag === "H" && l.range === "0.6-1.2" && l.date === "2026-12-02"))
check("parameters with a value are listed, blank ones and unresulted tests are not", r.labs.some((l) => l.name === "Haemoglobin" && l.flag === "L") && !r.labs.some((l) => l.name === "WBC" || l.name === "LFT"))
check("only reports with an impression count as radiology", r.radiology.length === 1 && r.radiology[0].final && r.radiology[0].impression.includes("consolidation"))
check("the most recent result comes first", r.labs[0].date === "2026-12-02")
check("nothing on file is nothing", screenRecords([], []).labs.length === 0 && screenRecords([], []).radiology.length === 0)
const many = [{ createdAt: "2026-01-01", tests: Array.from({ length: 50 }, (_, i) => ({ name: `T${i}`, result: String(i) })) }]
check("the list is capped", screenRecords(many, []).labs.length === 20)
if (failed) { console.log(`${failed} failed`); process.exit(1) }
console.log("all passed")
