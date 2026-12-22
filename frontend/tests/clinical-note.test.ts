import "./shim"
import { findSymptoms, looksLikeDialogue, splitNote } from "../src/lib/clinicalNote"
import { parsePastedConsultation, summariseConsultation } from "../src/lib/medicalVoiceAI"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const present = (t: string) => findSymptoms(t).filter((m) => !m.negated).map((m) => m.term).sort()
const denied = (t: string) => findSymptoms(t).filter((m) => m.negated).map((m) => m.term).sort()
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// ── a symptom the patient does NOT have is never a complaint ───────────────────────────────────
check("no chest pain, no breathlessness: both denied, none present", eq(denied("No chest pain, no breathlessness."), ["Breathlessness", "Chest pain"]) && present("No chest pain, no breathlessness.").length === 0)
check("'no X or Y' denies both", eq(denied("No fever or cough"), ["Cough", "Fever"]))
check("'no fever, cough' denies both and flags the second to confirm", (() => { const m = findSymptoms("No fever, cough"); return m.every((x) => x.negated) && m.find((x) => x.term === "Cough")?.inferred === true && m.find((x) => x.term === "Fever")?.inferred === false })())
check("a symptom before a denial stays present", eq(present("Fever, cough, no vomiting"), ["Cough", "Fever"]) && eq(denied("Fever, cough, no vomiting"), ["Vomiting"]))
check("'sore throat no vomiting' does not deny the sore throat", eq(present("fever since 3 days cough sore throat no vomiting"), ["Cough", "Fever", "Throat pain"]))
check("'no fever but cough' keeps the cough, with onset", (() => { const m = findSymptoms("No fever but cough since 2 days"); return m.find((x) => x.term === "Cough")?.negated === false && m.find((x) => x.term === "Cough")?.onset === "since 2 days" && m.find((x) => x.term === "Fever")?.negated === true })())
check("denies / afebrile", eq(denied("Denies fever"), ["Fever"]) && eq(denied("Patient is afebrile"), ["Fever"]))
check("'does not have cough' is a denial", eq(denied("Does not have cough"), ["Cough"]))
check("'fever absent', 'cough: nil', 'cough - no'", eq(denied("fever absent"), ["Fever"]) && eq(denied("cough: nil"), ["Cough"]) && eq(denied("cough - no"), ["Cough"]))
check("a statement and its opposite: the symptom is kept (a hidden symptom is the worse mistake)", eq(present("No fever. Fever since yesterday."), ["Fever"]))
check("a question names a symptom without saying the patient has it", findSymptoms("Any chest pain?").length === 0)
check("a symptom that is not mentioned is simply not there", findSymptoms("Throat congested, BP 120/80").length === 0)

// ── dialogue: the answer decides ──────────────────────────────────────────────────────────────
const dialog = "Doctor: What is the problem?\nPatient: I have fever and cough since 3 days.\nDoctor: Any chest pain?\nPatient: No.\nDoctor: Any vomiting?\nPatient: Yes, since morning.\nDoctor: Take rest. Come back after 5 days."
const ds = summariseConsultation(parsePastedConsultation(dialog), {})
check("dialogue is recognised as dialogue", looksLikeDialogue(dialog))
check("a 'No' answer denies the symptom the doctor asked about", ds.deniedSymptoms.includes("Chest pain") && !ds.symptoms.some((s) => s.term === "Chest pain"), JSON.stringify(ds.deniedSymptoms))
check("a 'Yes' answer makes it present", ds.symptoms.some((s) => s.term === "Vomiting"))
check("the complaint never lists a denied symptom", !/Chest pain/.test(ds.chiefComplaint), ds.chiefComplaint)
check("a bare 'No.' does not clutter the history", !/\bNo\.\s/.test(ds.historyOfPresentIllness) && !/ No\.?$/.test(ds.historyOfPresentIllness), ds.historyOfPresentIllness)
check("a question with no answer is not a complaint", summariseConsultation(parsePastedConsultation("Doctor: Any chest pain?\nDoctor: Any vomiting?\nDoctor: Fever?"), {}).symptoms.length === 0)

// ── written notes ─────────────────────────────────────────────────────────────────────────────
const labelled = "C/O: fever x 3 days, cough, body pains\nH/O: diabetic 5 yrs\nAllergy: penicillin\nO/E: throat congested, chest clear\nDx: viral URTI\nRx: Paracetamol 650 TDS x 5d\nAdvice: fluids\nF/U: 5 days"
const seg = splitNote(labelled)
check("labelled lines split into their parts", ["complaint", "history", "allergy", "exam", "diagnosis", "rx", "advice", "followup"].every((k) => seg.some((x) => x.section === k)), JSON.stringify(seg.map((x) => x.section)))
const ls = summariseConsultation(parsePastedConsultation(labelled), {})
check("labelled note: complaints, history, allergy, exam, diagnosis, advice, follow-up land in the right place",
  ls.symptoms.length === 3 && ls.pastHistory.join(" ").toLowerCase().includes("diabetic") && ls.allergiesMentioned.join(" ").toLowerCase().includes("penicillin") &&
  /congested/i.test(ls.soap.objective) && /viral/i.test(ls.assessment) && ls.advice.join(" ").toLowerCase().includes("fluids") && /5 days/.test(ls.followUp), JSON.stringify({ s: ls.symptoms.length, h: ls.pastHistory, a: ls.allergiesMentioned, o: ls.soap.objective, d: ls.assessment }))
check("medicines in the note are listed as mentioned, not as orders", ls.medicinesMentioned.join(" ").toLowerCase().includes("paracetamol"))

const para = "Patient complains of fever for 3 days with cough and sore throat. No chest pain, no breathlessness. On examination throat congested, BP 120/80, pulse 88. Diagnosis: acute pharyngitis. Rx: Azithromycin 500mg OD for 3 days. Advice: rest and warm fluids. Review after 5 days."
const ps = summariseConsultation(parsePastedConsultation(para), {})
check("a paragraph is separated into complaint, denial, exam, diagnosis, advice, follow-up",
  eq(ps.symptoms.map((s) => s.term).sort(), ["Cough", "Fever", "Throat pain"]) && eq(ps.deniedSymptoms.sort(), ["Breathlessness", "Chest pain"]) &&
  /pulse 88/.test(ps.soap.objective) && /pharyngitis/i.test(ps.assessment) && ps.advice.length > 0 && /5 days/.test(ps.followUp), JSON.stringify({ sy: ps.symptoms.map((s) => s.term), de: ps.deniedSymptoms, o: ps.soap.objective, a: ps.assessment, adv: ps.advice, f: ps.followUp }))
check("the chief complaint of that paragraph does not include the denied symptoms", !/Chest pain|Breathlessness/.test(ps.chiefComplaint), ps.chiefComplaint)

const blob = "fever since 3 days cough sore throat no vomiting taking paracetamol throat congested viral infection advise rest fluids review 5 days"
const bs = summariseConsultation(parsePastedConsultation(blob), {})
check("unpunctuated text is still cut into parts", /congested/i.test(bs.soap.objective) && /viral/i.test(bs.assessment) && bs.advice.length > 0 && /5 days/.test(bs.followUp) && eq(bs.deniedSymptoms, ["Vomiting"]), JSON.stringify({ o: bs.soap.objective, a: bs.assessment, adv: bs.advice, f: bs.followUp }))
check("a note with nothing in it gives an empty result, not an error", parsePastedConsultation("   ").length === 0)

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
