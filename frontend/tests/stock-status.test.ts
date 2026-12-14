import "./shim"
import { stockStatusFor } from "../src/services/stockStatus"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const med = (id: string, name: string) => ({ id, medicineName: name }) as any
const match = (over: any) => ({ matchedMedicine: med("1", "Paracetamol 500"), confidence: "exact", matchReason: "", hasStock: true, totalStock: 100, activeBatches: [], prescribedName: "para", candidates: [], ...over }) as any

check("no lookup, no claim", stockStatusFor(null, 10).kind === "unknown")
check("enough stock", stockStatusFor(match({}), 10).kind === "in_stock")
check("less than needed is low", stockStatusFor(match({ totalStock: 4 }), 10).kind === "low")
check("the low label says how many", /4/.test(stockStatusFor(match({ totalStock: 4 }), 10).label))
const out = stockStatusFor(match({ hasStock: false, totalStock: 0, candidates: [{ medicine: med("2", "Paracetamol 650"), hasStock: true, stock: 20 }, { medicine: med("1", "Paracetamol 500"), hasStock: true, stock: 0 }] }), 10)
check("out of stock suggests an in-stock alternative, not itself", out.kind === "out_of_stock" && out.suggestions.length === 1 && out.suggestions[0] === "Paracetamol 650", JSON.stringify(out))
const un = stockStatusFor(match({ matchedMedicine: null, confidence: "none", candidates: [{ medicine: med("3", "Zyrtec 10"), hasStock: true, stock: 5 }] }), 5)
check("no match is unclassified with close names", un.kind === "unclassified" && un.suggestions[0] === "Zyrtec 10")
check("a missing quantity counts as one", stockStatusFor(match({ totalStock: 1 }), 0).kind === "in_stock")
if (failed) process.exit(1)
