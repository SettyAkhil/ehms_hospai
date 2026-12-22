import { symptomsNamed } from "./clinicalNote"

/**
 * Follow-up questions for the doctor to ask, built from what the note already says. Deterministic: no model, no network.
 *
 * Two sources:
 *  - the complaint: a patient with a cough is asked about breathlessness, wheeze, fever and so on (a question bank by symptom), and
 *  - the medicines: a patient about to receive an anti-inflammatory is asked about black stools, vomiting blood and acidity first.
 *
 * A symptom the note already settled (present, or denied) is never asked again. A symptom nobody mentions is treated as not present;
 * these questions exist to turn "not mentioned" into a real yes or no before a medicine is chosen.
 *
 * Every question text names exactly the symptom(s) it asks about, because the answer is recorded as a doctor question followed by a
 * short patient reply, and the consultation summary reads the symptom back out of that question.
 */
export interface FollowUpQuestion {
  /** Stable key: the symptom terms asked about. */
  id: string
  text: string
  /** The symptom terms the answer settles. */
  terms: string[]
  /** Why it is being asked: the complaint, or the medicine. */
  because: string
  /** A warning sign worth asking first. */
  redFlag: boolean
  /** "confirm" re-checks something the note only implied; "ask" is new. */
  kind: "ask" | "confirm"
}

interface BankEntry { term: string; text: string; redFlag?: boolean }

const q = (term: string, text: string, redFlag = false): BankEntry => ({ term, text, redFlag })

/** What to ask about, by the symptom the patient came with. */

const BY_COMPLAINT: Record<string, BankEntry[]> = {
  Fever: [q("Chills", "Any chills or rigors?"), q("Neck stiffness", "Any neck stiffness?", true), q("Rash", "Any rash?"), q("Breathlessness", "Any breathlessness?", true), q("Burning micturition", "Any burning urination?"), q("Loose motions", "Any loose motions?")],
  Cough: [q("Breathlessness", "Any breathlessness?", true), q("Wheeze", "Any wheezing?"), q("Chest pain", "Any chest pain?", true), q("Blood in sputum", "Any blood in the sputum?", true), q("Fever", "Any fever?")],
  "Throat pain": [q("Fever", "Any fever?"), q("Difficulty swallowing", "Any difficulty swallowing?", true), q("Cough", "Any cough?"), q("Ear pain", "Any ear pain?")],
  "Chest pain": [q("Breathlessness", "Any breathlessness?", true), q("Palpitations", "Any palpitations?", true), q("Dizziness", "Any dizziness?"), q("Fainting", "Any fainting?", true), q("Cough", "Any cough?")],
  "Abdominal pain": [q("Vomiting", "Any vomiting?"), q("Loose motions", "Any loose motions?"), q("Fever", "Any fever?"), q("Black or bloody stools", "Any black or bloody stools?", true), q("Burning micturition", "Any burning urination?"), q("Jaundice", "Any yellowness of the eyes?")],
  Headache: [q("Fever", "Any fever?"), q("Vomiting", "Any vomiting?"), q("Neck stiffness", "Any neck stiffness?", true), q("Light sensitivity", "Any sensitivity to light?"), q("Dizziness", "Any dizziness?")],
  Vomiting: [q("Loose motions", "Any loose motions?"), q("Abdominal pain", "Any abdominal pain?"), q("Fever", "Any fever?"), q("Vomiting blood", "Any haematemesis?", true)],
  "Loose motions": [q("Fever", "Any fever?"), q("Vomiting", "Any vomiting?"), q("Black or bloody stools", "Any blood in the stools?", true), q("Abdominal pain", "Any abdominal pain?")],
  Breathlessness: [q("Chest pain", "Any chest pain?", true), q("Wheeze", "Any wheezing?"), q("Cough", "Any cough?"), q("Fever", "Any fever?"), q("Swelling", "Any swelling of the feet?")],
  Dizziness: [q("Palpitations", "Any palpitations?"), q("Vomiting", "Any vomiting?"), q("Headache", "Any headache?"), q("Fainting", "Any fainting?", true)],
  "Body pain": [q("Fever", "Any fever?"), q("Joint pain", "Any joint pain?"), q("Rash", "Any rash?")],
  "Joint pain": [q("Swelling", "Any swelling?"), q("Fever", "Any fever?")],
  "Burning micturition": [q("Fever", "Any fever?"), q("Back pain", "Any back pain?"), q("Blood in urine", "Any blood in the urine?", true)],
  Wheeze: [q("Breathlessness", "Any breathlessness?", true), q("Cough", "Any cough?")],
  "Runny nose": [q("Sneezing", "Any sneezing?"), q("Fever", "Any fever?"), q("Headache", "Any headache?")],
}

interface MedicineClass { label: string; match: RegExp; ask: BankEntry[] }

/** Symptoms that make a medicine class a poor choice. These are only asked about; whether the medicine is suitable is the safety check's job. */
export const MEDICINE_CLASSES: MedicineClass[] = [
  {
    label: "anti-inflammatory",
    match: /\b(ibuprofen|diclofenac|aceclofenac|naproxen|ketorolac|etoricoxib|nimesulide|mefenamic|piroxicam|indomethacin|aspirin|brufen|combiflam|voveran|dolo ?650)\b/i,
    ask: [q("Black or bloody stools", "Any black or bloody stools?", true), q("Vomiting blood", "Any haematemesis?", true), q("Acidity", "Any acidity or burning in the stomach?"), q("Reduced urine output", "Is the patient passing less urine than usual?")],
  },
  {
    label: "steroid",
    match: /\b(prednisolone|prednisone|dexamethasone|methylprednisolone|deflazacort|betamethasone|hydrocortisone)\b/i,
    ask: [q("Acidity", "Any acidity or burning in the stomach?"), q("Black or bloody stools", "Any black or bloody stools?", true)],
  },
  {
    label: "fluoroquinolone antibiotic",
    match: /\b(ciprofloxacin|levofloxacin|ofloxacin|norfloxacin|moxifloxacin|cifran|levoflox)\b/i,
    ask: [q("Joint pain", "Any joint pain or tendon pain?"), q("Palpitations", "Any palpitations?")],
  },
  {
    label: "macrolide antibiotic",
    match: /\b(azithromycin|clarithromycin|erythromycin|azithral|azee)\b/i,
    ask: [q("Palpitations", "Any palpitations?"), q("Fainting", "Any fainting?", true), q("Jaundice", "Any yellowness of the eyes?")],
  },
  {
    label: "penicillin or cephalosporin antibiotic",
    match: /\b(amoxicillin|amoxycillin|ampicillin|penicillin|augmentin|clavulanate|cefixime|cefuroxime|cefpodoxime|ceftriaxone|cephalexin|cefadroxil)\b/i,
    ask: [q("Rash", "Any rash or skin reaction after an earlier antibiotic?", true), q("Itching", "Any itching after an earlier antibiotic?")],
  },
  {
    label: "ACE inhibitor",
    match: /\b(enalapril|ramipril|lisinopril|perindopril|captopril)\b/i,
    ask: [q("Cough", "Any dry cough?"), q("Swelling", "Any swelling of the face or lips?", true)],
  },
  {
    label: "opioid",
    match: /\b(tramadol|codeine|morphine|tapentadol)\b/i,
    ask: [q("Dizziness", "Any dizziness?"), q("Constipation", "Any constipation?")],
  },
]

export interface FollowUpInput {
  /** Terms the patient has. */
  present: string[]
  /** Terms the patient was asked about and does not have. */
  denied: string[]
  /** Terms the note only implied were absent ("fever, no cough"): asked once to be sure. */
  toConfirm?: string[]
  /** Medicines typed on the prescription so far. */
  medicines?: string[]
  /** How many questions to offer at a time. */
  limit?: number
}

const keyOf = (term: string) => term.toLowerCase()

export function buildFollowUps(input: FollowUpInput): FollowUpQuestion[] {
  const settled = new Set([...input.present, ...input.denied].map(keyOf))
  const toConfirm = new Set((input.toConfirm || []).map(keyOf))
  const out: FollowUpQuestion[] = []
  const seen = new Set<string>()

  const add = (entry: BankEntry, because: string, kind: "ask" | "confirm") => {
    const key = keyOf(entry.term)
    if (seen.has(key) || settled.has(key)) return
    const terms = symptomsNamed(entry.text)
    if (terms.length !== 1 || keyOf(terms[0]) !== key) return    // a question must name only the symptom it asks about
    seen.add(key)
    out.push({ id: key, text: entry.text, terms, because, redFlag: !!entry.redFlag, kind })
  }

  // 1. Things the note only implied were absent: ask once to be certain.
  for (const term of input.toConfirm || []) {
    if (settled.has(keyOf(term))) continue
    const text = `Does the patient have ${term.toLowerCase()}?`
    if (symptomsNamed(text).length === 1) add({ term, text }, "The note only implies this is absent", "confirm")
  }
  // 2. Medicine-linked (a warning sign for a drug already on the sheet): ask these before the general questions.
  for (const medicine of input.medicines || []) {
    for (const cls of MEDICINE_CLASSES) if (cls.match.test(medicine)) for (const entry of cls.ask) add(entry, `Before ${medicine.trim()} (${cls.label})`, "ask")
  }
  // 3. Complaint-linked.
  for (const complaint of input.present) for (const entry of BY_COMPLAINT[complaint] || []) add(entry, `Patient has ${complaint.toLowerCase()}`, "ask")

  // Warning signs first, then the order they were found in.
  const rank = (x: FollowUpQuestion) => (x.kind === "confirm" ? 0 : x.redFlag ? 1 : 2)
  const sorted = out.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item) - rank(b.item) || a.index - b.index).map((x) => x.item)
  return sorted.slice(0, input.limit ?? 6)
}

/** The wording recorded when the doctor answers: the question as a doctor turn, then the patient's reply. */
export function answerTexts(question: FollowUpQuestion, answer: "yes" | "no"): { question: string; reply: string } {
  const reply = answer === "yes" ? "Yes" : "No"
  return { question: question.text, reply }
}

/** The complaint bank, exposed so a test can check every question names only its own symptom. */
export const BY_COMPLAINT_FOR_TEST = BY_COMPLAINT
