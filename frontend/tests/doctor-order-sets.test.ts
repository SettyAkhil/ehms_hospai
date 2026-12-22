import "./shim"
import { listOrderSets, removeOrderSet, saveOrderSet } from "../src/services/doctorOrderSets"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const mem = () => {
  const m = new Map<string, string>()
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }
}
const s = mem()
const text = "Diagnosis: Acute pharyngitis\n\nRx:\nParacetamol 650mg TDS 5 days"
check("nothing saved yet", listOrderSets("dr1", s).length === 0)
const r = saveOrderSet("dr1", "My pharyngitis", text, {}, s)
check("a set is saved and listed", r.ok && listOrderSets("dr1", s)[0].title === "My pharyngitis")
check("sets are per doctor", listOrderSets("dr2", s).length === 0)
check("a name is required", !saveOrderSet("dr1", "  ", text, {}, s).ok)
check("an empty sheet is refused", !saveOrderSet("dr1", "x", "  ", {}, s).ok)
const withPatient = saveOrderSet("dr1", "bad", "Rx for Ramesh Kumar\nParacetamol", { patientName: "Ramesh Kumar" }, s)
check("a sheet naming the patient is refused", !withPatient.ok)
check("a sheet carrying the patient ID is refused", !saveOrderSet("dr1", "bad2", "UMR-1001 Paracetamol", { umr: "UMR-1001" }, s).ok)
saveOrderSet("dr1", "my PHARYNGITIS", text + "\nAdvice: rest", {}, s)
check("the same name replaces the old set", listOrderSets("dr1", s).length === 1 && listOrderSets("dr1", s)[0].text.includes("rest"))
removeOrderSet("dr1", listOrderSets("dr1", s)[0].id, s)
check("a set can be removed", listOrderSets("dr1", s).length === 0)
const broken = { getItem: () => "{not json", setItem() {} }
check("damaged storage reads as empty", listOrderSets("dr1", broken).length === 0)
if (failed) process.exit(1)
