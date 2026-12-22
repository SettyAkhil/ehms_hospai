import { authorise } from "../src/lib/orderAuthorisation"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const base = { checkStatus: "ready" as const, engineRan: true, unacknowledgedCriticals: 0, unresolvedContextConflicts: 0, linesWithUnreadableFrequency: 0, medicineCount: 2, investigationCount: 1, hasDiagnosis: true, allergyRecorded: true }
check("everything settled: both ready", authorise(base).medicines.state === "ready" && authorise(base).investigations.state === "ready")
check("an unacknowledged critical blocks medicines but not tests", authorise({ ...base, unacknowledgedCriticals: 1 }).medicines.state === "blocked" && authorise({ ...base, unacknowledgedCriticals: 1 }).investigations.state === "ready")
check("an unsettled patient conflict blocks both", authorise({ ...base, unresolvedContextConflicts: 1 }).medicines.state === "blocked" && authorise({ ...base, unresolvedContextConflicts: 1 }).investigations.state === "blocked")
check("an unreadable frequency blocks medicines", authorise({ ...base, linesWithUnreadableFrequency: 1 }).medicines.state === "blocked")
check("a running check is 'checking', not ready", authorise({ ...base, checkStatus: "loading" }).medicines.state === "checking")
check("a check that did not run needs an audited reason", authorise({ ...base, engineRan: false }).medicines.state === "needs_reason")
check("no medicines: a not-run check does not matter", authorise({ ...base, medicineCount: 0, engineRan: false }).medicines.state === "ready")
check("missing diagnosis and allergy status are warnings, not blocks", authorise({ ...base, hasDiagnosis: false, allergyRecorded: false }).warnings.length === 2 && authorise({ ...base, hasDiagnosis: false }).medicines.state === "ready")
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
