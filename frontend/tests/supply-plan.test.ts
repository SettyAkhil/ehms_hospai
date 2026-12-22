import { calculateMedicineQuantity, planSupplyLocal } from "../src/utils/prescriptionQuantity"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const p = planSupplyLocal("1 tab", "every 6 hours", "3 days")
check("every 6 hours for 3 days: 4 a day, 12 administrations, 12 units", p.administrationsPerDay === 4 && p.totalAdministrations === 12 && p.dispensingUnits === 12, JSON.stringify(p))
check("2 tablets TDS for 5 days: 15 administrations, 30 units", planSupplyLocal("2 tab", "TDS", "5 days").totalAdministrations === 15 && planSupplyLocal("2 tab", "TDS", "5 days").dispensingUnits === 30)
check("1-0-1 for 5 days: 10 units", planSupplyLocal("", "1-0-1", "5 days").dispensingUnits === 10)
check("an unknown frequency is flagged, not once daily", planSupplyLocal("1 tab", "whenever", "5 days").status === "needs_frequency")
check("a missing duration is flagged, not 5 days", planSupplyLocal("1 tab", "OD", "").status === "needs_duration" && planSupplyLocal("1 tab", "OD", "").dispensingUnits === null)
check("SOS has no computed quantity", planSupplyLocal("1 tab", "SOS", "5 days").status === "as_needed")
check("the old helper no longer reads every 6 hours as once a day", calculateMedicineQuantity("1 tab", "every 6 hours", "3 days") === 12)
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
