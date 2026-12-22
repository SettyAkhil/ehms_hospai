import { allergyView, contextIndicator, readVital } from "../src/lib/dataStatus"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
check("nothing on file is 'not recorded', never 'no allergies'", allergyView({ recorded: [], noKnown: false, reported: [] }).status === "missing" && !/no allergies/i.test(allergyView({ recorded: [], noKnown: false, reported: [] }).headline))
check("NKDA is only said when ticked", allergyView({ recorded: [], noKnown: true, reported: [] }).headline === "No known drug allergy")
check("a reported reaction is unconfirmed", allergyView({ recorded: [], noKnown: false, reported: ["Amoxicillin"] }).status === "reported")
check("a reported reaction beats the NKDA tick", allergyView({ recorded: [], noKnown: true, reported: ["Amoxicillin"] }).status === "reported")
check("recorded plus a different reported one conflicts", allergyView({ recorded: ["Penicillin"], noKnown: false, reported: ["Sulfa"] }).status === "conflicting")
check("the same drug recorded and reported is not a conflict", allergyView({ recorded: ["Amoxicillin"], noKnown: false, reported: ["Amoxicillin"] }).status === "confirmed")
check("a vital with a nurse is confirmed with its source", readVital("72", "Nurse A", "2026-12-16T10:00:00Z").source === "Nurse station · Nurse A")
check("'--' is missing", readVital("--").status === "missing")
check("an unconfirmed conflict is flagged", contextIndicator({ hasConsultation: true, conflictCount: 1, confirmed: false }).state === "conflict")
check("no consultation yet is unchecked, not verified", contextIndicator({ hasConsultation: false, conflictCount: 0, confirmed: false }).state === "unchecked")
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
