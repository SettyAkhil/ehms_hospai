import { parsePastedConsultation, summariseConsultation } from "../src/lib/medicalVoiceAI"
import { buildFacts, effectiveLabel, unresolvedSpeakers } from "../src/lib/clinicalFactsView"
let failed = 0
const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${n}${ok ? "" : " -> " + d}`); if (!ok) failed++ }
const turns = parsePastedConsultation([
  "Doctor: What brings you in?",
  "Patient: I have weakness and dizziness. I am 52 years old.",
  "Doctor: Any fever?",
  "Patient: I haven't experienced any fever.",
  "Patient: I developed rashes and itching after taking Amoxicillin about 10 years ago.",
  "Patient: I have had type 2 diabetes since 2018. I take Metformin.",
].join("\n"))
const s = summariseConsultation(turns, { durationSeconds: 60 })
const facts = buildFacts(s, turns)
const by = (l: RegExp) => facts.find((f) => l.test(f.label))
check("a present symptom points at the line it was said in", !!by(/weakness/i) && by(/weakness/i)!.state === "present" && by(/weakness/i)!.turnIds.length > 0, JSON.stringify(facts))
check("a denied symptom is denied", by(/fever/i)?.state === "denied")
check("the Amoxicillin reaction is suspected and linked to its line", by(/amoxicillin/i)?.state === "suspected" && by(/amoxicillin/i)!.turnIds.length > 0)
check("diabetes is historical", by(/diabet/i)?.state === "historical")
check("a medicine the patient says they take is unverified", by(/metformin/i)?.state === "unverified")
const f = by(/weakness/i)!
const before = JSON.stringify(turns)
check("a rejected fact is dropped, the transcript is untouched", effectiveLabel(f, { [f.id]: { verdict: "rejected" } }) === null && JSON.stringify(turns) === before)
check("an edited fact takes the doctor's wording", effectiveLabel(f, { [f.id]: { verdict: "edited", edited: "General weakness" } }) === "General weakness")
check("labelled turns are not 'unresolved'", unresolvedSpeakers(turns).length === 0)
if (failed) { console.log(`\n${failed} FAILED`); process.exit(1) }
console.log("\nall passed")
