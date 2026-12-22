import { missingInfo } from "../src/lib/missingInfo"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const ids = (x: ReturnType<typeof missingInfo>) => x.map((m) => m.id)

let r = missingInfo({ medicines: ["Metformin"], age: 52, sex: "M", allergies: [] })
check("allergy status unknown is critical and first", r[0]?.id === "allergy" && r[0].tier === "critical", JSON.stringify(r))
r = missingInfo({ medicines: ["Metformin"], age: 52, sex: "M", allergies: ["NKDA"], weightKg: 82, creatinineMgDl: 1 })
check("a known weight, creatinine and allergy are never asked again", !ids(r).some((i) => ["weight", "renal", "allergy"].includes(i)), JSON.stringify(r))
r = missingInfo({ medicines: ["Metformin"], age: 52, sex: "M", allergies: ["NKDA"], weightKg: 82 })
check("creatinine asked for metformin", ids(r).includes("renal"))
r = missingInfo({ medicines: ["Paracetamol"], age: 6, allergies: ["NKDA"] })
check("child without weight is critical", r.find((m) => m.id === "weight")?.tier === "critical")
r = missingInfo({ medicines: ["Paracetamol"], age: 34, allergies: ["NKDA"], weightKg: 60, symptoms: ["Fever"] })
check("no Centor without a sore throat", !ids(r).includes("centor"))
r = missingInfo({ medicines: ["Amoxicillin"], age: 34, allergies: ["NKDA"], weightKg: 60, symptoms: ["Throat pain"] })
check("Centor when a sore throat is recorded", ids(r).includes("centor"))
r = missingInfo({ medicines: ["Ramipril"], age: 30, sex: "F", allergies: ["NKDA"], weightKg: 60 })
check("pregnancy asked for a woman of childbearing age on an ACE inhibitor", r.find((m) => m.id === "pregnancy")?.tier === "critical")
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
