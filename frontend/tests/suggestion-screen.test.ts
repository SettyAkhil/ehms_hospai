import "./shim"
import { screenSuggestions } from "../src/services/smartrx"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const al = (id: string, severity: string) => ({ id, check: "allergy", drug_name: "X", severity, title: id, message: "m", is_blocking: false })
const ok = (alerts: any[]) => ({ status: "ok", check_status: "complete", partial_reasons: [], alerts, rule_set_version: "t", engine_version: "t", items: [], coverage: {} })
const patient = { patientId: "P1", age: 30, sex: "Male" }

// the stub answers by what was asked: who is in the prescription decides which alerts come back
function stub(answer: (names: string[]) => any, fail = false) {
  ;(globalThis as any).fetch = async (_u: string, init: any) => {
    if (fail) throw new Error("down")
    const names = JSON.parse(init.body).items.map((i: any) => i.medicine || i.name || i.drug_name)
    return new Response(JSON.stringify(answer(names)), { status: 200, headers: { "Content-Type": "application/json" } })
  }
}

async function main() {
  stub((n) => ok(n.includes("Bad") ? [al("old", "critical"), al("new", "critical")] : n.includes("Meh") ? [al("old", "critical"), al("w", "warning")] : [al("old", "critical")]))
  const res = await screenSuggestions(patient, [{ name: "Drug A" }], [{ name: "Fine" }, { name: "Bad" }, { name: "Meh" }])
  check("an alert the prescription already had is not blamed on the suggestion", res[0].verdict === "clear", JSON.stringify(res[0]))
  check("a new critical alert blocks the suggestion", res[1].verdict === "blocked")
  check("a new warning is a caution", res[2].verdict === "caution")
  stub(() => ok([]), true)
  const down = await screenSuggestions(patient, [], [{ name: "Fine" }])
  check("a suggestion that could not be checked is never shown as clear", down[0].verdict === "unchecked", JSON.stringify(down[0]))
  if (failed) process.exit(1)
}
main()
