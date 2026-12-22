import "./shim"
import { detectInterventions, snapshotAlerted } from "../src/services/interventionTracker"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const alert = (id: string, drug: string, severity = "critical") => ({ id, check: "allergy", drug_name: drug, severity, title: "t", message: "m", is_blocking: false }) as any
const aug = { name: "Augmentin 625", strength: "625mg", frequency: "BD", duration: "5 days" }
const para = { name: "Paracetamol", strength: "500mg", frequency: "TDS" }

const tracked = snapshotAlerted([alert("a1", "Augmentin 625"), alert("a2", "Nothing", "critical"), alert("i", "Paracetamol", "info")], [aug, para])
check("only warning or critical alerts for a medicine on the sheet are tracked", tracked.length === 1 && tracked[0].alert.id === "a1")
check("nothing happened, nothing recorded", detectInterventions(tracked, [aug, para]).length === 0)
check("an unrelated edit records nothing", detectInterventions(tracked, [aug, { ...para, frequency: "BD" }]).length === 0)
check("a changed dose is recorded", detectInterventions(tracked, [{ ...aug, frequency: "OD" }, para])[0]?.action === "DOSE_ADJUSTED")
check("a changed duration is recorded", detectInterventions(tracked, [{ ...aug, duration: "3 days" }, para])[0]?.action === "DOSE_ADJUSTED")
check("a removed medicine is recorded", detectInterventions(tracked, [para])[0]?.action === "REMOVED")
const swap = detectInterventions(tracked, [{ name: "Azithromycin 500" }, para])[0]
check("a replacement is recorded as a swap with the new drug", swap?.action === "SWAPPED" && swap.replacementDrug === "Azithromycin 500", JSON.stringify(swap))
const two = detectInterventions(tracked, [{ name: "Azithromycin 500" }, { name: "Cefixime 200" }, para])[0]
check("two new medicines is not guessed to be a swap", two?.action === "REMOVED")
check("an emptied sheet records a removal", detectInterventions(tracked, [])[0]?.action === "REMOVED")
check("a spelling that still names the same drug is not a removal", detectInterventions(tracked, [{ ...aug, name: "augmentin 625 tab" }, para]).length === 0)
if (failed) process.exit(1)
