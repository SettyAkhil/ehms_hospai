import { contextConflicts } from "../src/lib/clinicalFacts"
import { effectiveValue, isResolved, unresolved } from "../src/lib/contextReconcile"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const cs = contextConflicts({ age: 34, weightKg: 45 }, { age: 52, weightKg: 82 })
const age = cs.find((c) => c.field === "age")!
const wt = cs.find((c) => c.field === "weight")!
check("both conflicts are found with numbers", cs.length === 2 && age.registeredValue === 34 && age.saidValue === 52 && wt.saidValue === 82)
check("with no choice, both stay unresolved", unresolved(cs, {}).length === 2)
check("'uncertain' keeps the block", unresolved(cs, { age: { choice: "uncertain" } }).length === 2)
check("confirming the record resolves it and keeps the record's value", isResolved({ choice: "keep_record" }) && effectiveValue(age, { choice: "keep_record" }) === 34)
check("using the consultation moves the value for this visit", effectiveValue(age, { choice: "use_consultation" }) === 52)
check("a new value needs a number", !isResolved({ choice: "new_value" }) && isResolved({ choice: "new_value", value: 60 }) && effectiveValue(wt, { choice: "new_value", value: 60 }) === 60)
check("keeping both uses the record's value", effectiveValue(wt, { choice: "keep_both" }) === 45)
check("an unresolved conflict still reports the record's value", effectiveValue(wt, undefined) === 45)
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
