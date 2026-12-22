import { buildFollowUps, BY_COMPLAINT_FOR_TEST, MEDICINE_CLASSES } from "../src/lib/followUpQuestions"
import { buildTurn, summariseConsultation, type TranscriptTurn } from "../src/lib/medicalVoiceAI"
import { symptomsNamed } from "../src/lib/clinicalNote"

let failed = 0
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failed++; console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : `  ${detail}`)) }
const terms = (qs: { terms: string[] }[]) => qs.flatMap((x) => x.terms)

// every bank question must name exactly the symptom it asks about (else the answer is recorded against the wrong symptom)
let bad: string[] = []
for (const [complaint, entries] of Object.entries(BY_COMPLAINT_FOR_TEST)) for (const e of entries) { const t = symptomsNamed(e.text); if (t.length !== 1 || t[0] !== e.term) bad.push(`${complaint}: "${e.text}" -> ${t.join("+") || "none"}`) }
for (const c of MEDICINE_CLASSES) for (const e of c.ask) { const t = symptomsNamed(e.text); if (t.length !== 1 || t[0] !== e.term) bad.push(`${c.label}: "${e.text}" -> ${t.join("+") || "none"}`) }
check("every bank question names exactly its own symptom", bad.length === 0, bad.join(" | "))

const cough = buildFollowUps({ present: ["Cough"], denied: [] })
check("a cough asks about breathlessness and wheeze", terms(cough).includes("Breathlessness") && terms(cough).includes("Wheeze"))
check("red flags come first", cough[0].redFlag === true)
check("a symptom already denied is not asked again", !terms(buildFollowUps({ present: ["Cough"], denied: ["Breathlessness"] })).includes("Breathlessness"))
check("a symptom already present is not asked again", !terms(buildFollowUps({ present: ["Cough", "Fever"], denied: [] })).includes("Fever"))
check("nothing is asked when the complaint has no bank entry", buildFollowUps({ present: ["Itching"], denied: [] }).length === 0)
const nsaid = buildFollowUps({ present: ["Headache"], denied: [], medicines: ["Diclofenac 50mg"] })
check("an anti-inflammatory asks about black stools first", nsaid[0].terms[0] === "Black or bloody stools", nsaid.map((x) => x.terms[0]).join(","))
check("the reason names the medicine", /diclofenac/i.test(nsaid[0].because))
check("an antibiotic asks about rash", terms(buildFollowUps({ present: [], denied: [], medicines: ["Amoxicillin 500mg"] })).includes("Rash"))
const confirm = buildFollowUps({ present: ["Fever"], denied: [], toConfirm: ["Cough"] })
check("an implied denial is asked as a confirmation, first", confirm[0].kind === "confirm" && confirm[0].terms[0] === "Cough")
check("at most six at a time", buildFollowUps({ present: ["Fever", "Cough", "Headache", "Abdominal pain"], denied: [] }).length <= 6)
check("no duplicates", new Set(terms(buildFollowUps({ present: ["Fever", "Cough", "Headache"], denied: [] }))).size === terms(buildFollowUps({ present: ["Fever", "Cough", "Headache"], denied: [] })).length)

// the answer round-trip through the real summariser
const turn = (text: string, speaker: "doctor" | "patient", at: number): TranscriptTurn => buildTurn(text, { atMs: at, forcedSpeaker: speaker })!
const base = [turn("I have fever and cough since 3 days", "patient", 0)]
const first = buildFollowUps({ present: ["Fever", "Cough"], denied: [], limit: 30 })
const wheeze = first.find((x) => x.terms[0] === "Wheeze")!
const no = summariseConsultation([...base, turn(wheeze.text, "doctor", 1), turn("No", "patient", 2)])
check("answering No records the symptom as denied", no.deniedSymptoms.includes("Wheeze") && !no.symptoms.some((s) => s.term === "Wheeze"), JSON.stringify(no.deniedSymptoms))
const yes = summariseConsultation([...base, turn(wheeze.text, "doctor", 1), turn("Yes", "patient", 2)])
check("answering Yes records the symptom as present", yes.symptoms.some((s) => s.term === "Wheeze"))
check("an answered question is not asked again", !terms(buildFollowUps({ present: no.symptoms.map((s) => s.term), denied: no.deniedSymptoms })).includes("Wheeze"))
const conf = buildFollowUps({ present: ["Fever"], denied: [], toConfirm: ["Cough"] })[0]
const both = summariseConsultation([turn("Fever for 2 days, no cough", "patient", 0), turn(conf.text, "doctor", 1), turn("No", "patient", 2)])
check("confirming an implied denial makes it a firm denial", both.deniedSymptoms.includes("Cough") && !both.symptomsToConfirm.includes("Cough"), JSON.stringify([both.deniedSymptoms, both.symptomsToConfirm]))

// a question the AI review proposed, about a symptom the built-in list does not know
const aiAsked = { ...turn("Any pain behind the eyes?", "doctor", 1), asks: ["Retro-orbital pain"] }
const dengue = summariseConsultation([turn("I have fever for 4 days", "patient", 0), aiAsked, turn("No", "patient", 2)])
check("an AI-proposed question settles a symptom outside the built-in list", dengue.deniedSymptoms.includes("Retro-orbital pain"), JSON.stringify(dengue.deniedSymptoms))
const yesAsked = summariseConsultation([turn("I have fever", "patient", 0), aiAsked, turn("Yes", "patient", 2)])
check("and Yes makes it a symptom the patient has", yesAsked.symptoms.some((x) => x.term === "Retro-orbital pain"))

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
