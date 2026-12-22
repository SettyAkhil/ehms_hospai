/**
 * Reads a pasted clinical note, and tells what the patient HAS from what the patient does NOT have.
 *
 * Two jobs, both deterministic (no model needed, so it works offline and gives the same answer every time):
 *   1. Split a written note into its parts (complaints, history, allergies, examination, diagnosis, medicines, advice,
 *      follow-up), whether it is labelled lines ("C/O: ... Dx: ..."), one paragraph, or unpunctuated text.
 *   2. Find symptoms with their negation. "No chest pain, no breathlessness" is two symptoms the patient does NOT have;
 *      the older code read them as the chief complaint.
 *
 * The rule the doctors asked for: a symptom that is not mentioned is treated as not present. A negation that had to be
 * inferred across a comma ("No fever, cough") is kept as absent but listed for the doctor to confirm.
 */

export type NoteSection =
  | "complaint"
  | "history"
  | "allergy"
  | "exam"
  | "diagnosis"
  | "rx"
  | "investigations"
  | "advice"
  | "followup"

export interface NoteSegment {
  section: NoteSection
  text: string
}

export interface SymptomMention {
  term: string
  negated: boolean
  /** The denial was read across a comma ("No fever, cough"): kept as absent, but worth confirming. */
  inferred: boolean
  onset: string
  saidAs: string
}

export const SYMPTOM_LEXICON: { term: string; pattern: RegExp }[] = [
  { term: "Fever", pattern: /\b(fever|fevers|pyrexia|febrile|high temperature)\b/i },
  { term: "Cough", pattern: /\b(cough|coughing)\b/i },
  { term: "Runny nose", pattern: /\b(runny nose|running nose|nasal discharge|nasal congestion|blocked nose|coryza)\b/i },
  { term: "Sneezing", pattern: /\bsneezing\b/i },
  { term: "Throat pain", pattern: /\b(sore throat|throat pain|throat irritation|pain in (the )?throat|painful swallowing)\b/i },
  { term: "Headache", pattern: /\b(headache|headaches|head ache)\b/i },
  { term: "Body pain", pattern: /\b(body ?(ache|aches|pain|pains)|myalgia)\b/i },
  { term: "Chest pain", pattern: /\b(chest pain|chest tightness|chest discomfort|pain in (the )?chest)\b/i },
  { term: "Abdominal pain", pattern: /\b(abdominal pain|stomach (pain|ache)|tummy (pain|ache)|belly pain|epigastric pain|pain in (the )?abdomen)\b/i },
  { term: "Back pain", pattern: /\b(back pain|backache|low back pain)\b/i },
  { term: "Joint pain", pattern: /\b(joint (pain|pains)|arthralgia)\b/i },
  { term: "Breathlessness", pattern: /\b(breathlessness|shortness of breath|breathing difficulty|difficulty (in )?breathing|dyspn?oea|\bsob\b)\b/i },
  { term: "Wheeze", pattern: /\bwheez(e|es|ing)\b/i },
  { term: "Vomiting", pattern: /\b(vomiting|vomitting|vomits?|emesis)\b/i },
  { term: "Nausea", pattern: /\bnausea\b/i },
  { term: "Loose motions", pattern: /\b(loose motions?|loose stools?|diarrh?o?ea|diarrhoea)\b/i },
  { term: "Constipation", pattern: /\bconstipation\b/i },
  { term: "Black or bloody stools", pattern: /\b(black (stools?|motions?)|melae?na|blood in (the )?(stools?|motions?)|bloody stools?)\b/i },
  { term: "Vomiting blood", pattern: /\b(vomiting blood|haematemesis|hematemesis|blood vomit)\b/i },
  { term: "Dizziness", pattern: /\b(dizziness|giddiness|vertigo|light.?headed(ness)?)\b/i },
  { term: "Weakness", pattern: /\b(weakness|fatigue|tiredness|malaise)\b/i },
  { term: "Loss of appetite", pattern: /\b(loss of appetite|poor appetite|anorexia)\b/i },
  { term: "Swelling", pattern: /\b(swelling|oedema|edema)\b/i },
  { term: "Itching", pattern: /\b(itching|itchy|pruritus)\b/i },
  { term: "Disturbed sleep", pattern: /\b(disturbed sleep|insomnia|sleeplessness)\b/i },
  { term: "Burning micturition", pattern: /\b(burning (urination|micturition)|dysuria)\b/i },
  { term: "Rash", pattern: /\b(rash|rashes)\b/i },
  { term: "Palpitations", pattern: /\bpalpitations?\b/i },
  { term: "Jaundice", pattern: /\b(jaundice|yellow(ness)? (of )?(the )?(eyes|skin)|yellow eyes)\b/i },
  { term: "Ear pain", pattern: /\b(ear ?ache|ear pain|pain in (the )?ear)\b/i },
  { term: "Neck stiffness", pattern: /\b(neck stiffness|stiff neck)\b/i },
  { term: "Chills", pattern: /\b(chills|rigors?|shivering)\b/i },
  { term: "Acidity", pattern: /\b(acidity|heartburn|acid reflux|burning in (the )?(stomach|chest))\b/i },
  { term: "Blood in urine", pattern: /\b(blood in (the )?urine|haematuria|hematuria|red urine)\b/i },
  { term: "Reduced urine output", pattern: /\b(reduced urine|less urine|low urine output|passing less urine|oliguria)\b/i },
  { term: "Difficulty swallowing", pattern: /\b(difficulty swallowing|trouble swallowing|dysphagia)\b/i },
  { term: "Light sensitivity", pattern: /\b(photophobia|light sensitivity|sensitivity to light)\b/i },
  { term: "Fainting", pattern: /\b(fainting|syncope|blackout|black(ed)? out|passed out)\b/i },
  { term: "Blood in sputum", pattern: /\b(blood in (the )?sputum|haemoptysis|hemoptysis|coughing (up )?blood)\b/i },
]

/** Words that make the symptom after them absent. */
const NEGATION_RE = /\b(?:do|does|did)\s*(?:not|n't|nt)\s+(?:have|has|complain of|c\/o)\b|\b(?:haven|hasn|hadn|didn|don|doesn|isn|aren|wasn|weren|couldn|wouldn|can|won)['’]t\b|\bcannot\b|\b(no|not|nil|denies|denied|denying|without|absence of|absent|negative for|never|neither|nor|n\/o|free of|ruled out)\b|(?:^|\s)-ve\b/i
/** After the symptom: "fever absent", "fever: nil", "cough - no". */
const NEGATION_AFTER_RE = /^\s*(?:(?:[:\-–(]\s*)(?:no|nil|none|negative|absent|-ve)\b|(?:is |are |was |were )?(?:absent|nil|not present|negative)\b|\(-\))/i
/** Words that end a negation's reach: the next symptom is stated on its own. */
const BREAK_RE = /\b(but|however|although|though|except|with|having|has|have|had|complains?|c\/o|presents?|reports?|since|associated)\b|;/i

const ONSET_PATTERNS: RegExp[] = [
  /\b(?:since|from|for(?: the)?(?: last| past)?|past|x|×)\s*(?:\d+\s*(?:days?|d|weeks?|wks?|months?|years?|yrs?|hours?|hrs?)|(?:a|one|two|three|four|five|six|seven|few)\s+(?:days?|weeks?|months?|years?)|yesterday|morning|last night|this morning)\b/i,
  /\b\d+\s*(?:days?|weeks?|months?|years?)\b/i,
]

function onsetIn(text: string): string {
  for (const re of ONSET_PATTERNS) {
    const m = text.match(re)
    if (m) return m[0].replace(/\s+/g, " ").trim()
  }
  return ""
}

function clauses(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((c) => c.trim())
    .filter(Boolean)
}

/**
 * Every symptom named in the text, with whether the patient has it.
 * A symptom named more than once keeps its strongest statement: present beats absent only if the text says both
 * (the doctor can sort a contradiction out; a hidden symptom is the worse mistake).
 */
export function findSymptoms(text: string): SymptomMention[] {
  const found = new Map<string, SymptomMention>()
  for (const clause of clauses(text)) {
    if (/\?\s*$/.test(clause)) continue // a question names a symptom without saying the patient has it
    const afebrile = /\bafebrile\b/i.test(clause)
    if (afebrile) found.set("Fever", { term: "Fever", negated: true, inferred: false, onset: "", saidAs: clause })
    for (const entry of SYMPTOM_LEXICON) {
      const m = entry.pattern.exec(clause)
      if (!m) continue
      const before = clause.slice(0, m.index)
      const after = clause.slice(m.index + m[0].length)
      // the nearest negation word before the symptom, unless a breaking word comes between it and the symptom
      let negated = false
      let inferred = false
      const neg = lastMatch(before, NEGATION_RE)
      if (neg) {
        const between = before.slice(neg.index + neg[0].length)
        if (!BREAK_RE.test(between)) {
          negated = true
          inferred = /,/.test(between) && !/\b(or|nor)\b|\//.test(between)
        }
      }
      if (!negated && NEGATION_AFTER_RE.test(after.slice(0, 24))) negated = true
      const mention: SymptomMention = { term: entry.term, negated, inferred: negated && inferred, onset: negated ? "" : onsetIn(clause), saidAs: clause }
      const earlier = found.get(entry.term)
      if (!earlier || (earlier.negated && !mention.negated)) found.set(entry.term, mention)
    }
  }
  return [...found.values()]
}

/** Symptoms named in the text, whatever is said about them (used for a doctor's question). */
export function symptomsNamed(text: string): string[] {
  return SYMPTOM_LEXICON.filter((entry) => entry.pattern.test(text)).map((entry) => entry.term)
}

function lastMatch(text: string, re: RegExp): { index: number; 0: string } | null {
  const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")
  let last: RegExpExecArray | null = null
  let m: RegExpExecArray | null
  while ((m = g.exec(text))) {
    last = m
    if (m[0] === "") g.lastIndex++
  }
  return last
}

// ── dialogue or written note? ────────────────────────────────────────────────────────────────────

/** A conversation has speaker labels or several questions; a written note does not. */
export function looksLikeDialogue(text: string): boolean {
  const labelled = text.match(/^\s*(doctor|dr|patient|pt)\s*[:\-]/gim) || []
  if (labelled.length >= 2) return true
  const questions = (text.match(/\?/g) || []).length
  const lines = text.split(/\n+/).filter((l) => l.trim()).length
  return questions >= 2 && lines >= 3
}

// ── splitting a written note ────────────────────────────────────────────────────────────────────

const LABELS: { section: NoteSection; re: string }[] = [
  { section: "complaint", re: "c\\/o|complaints?|chief complaints?|presenting complaints?|presenting with|cc|complains of" },
  { section: "history", re: "hpi|history of present illness|h\\/o|history|pmh|past history|past medical history|k\\/c\\/o|kco|known case of|personal history|family history|fh" },
  { section: "allergy", re: "allergy|allergies|drug allergy|drug allergies|nkda" },
  { section: "exam", re: "o\\/e|on examination|examination|exam|findings?|p\\/e|gpe|systemic examination|se|vitals?|vital signs" },
  { section: "diagnosis", re: "dx|diagnosis|provisional diagnosis|impression|assessment|a\\/p" },
  { section: "rx", re: "rx|r\\/x|treatment|medicines?|medications?|prescription|tab|syp|inj" },
  { section: "investigations", re: "inv|investigations?|tests?|labs?|advised tests|ix" },
  { section: "advice", re: "advice|adv|counselling|counseling|plan|instructions?" },
  { section: "followup", re: "f\\/u|follow[ -]?up|review|revisit|next visit|rv" },
]
const LABEL_RE = new RegExp(`(?:^|(?<=[\\s.;,]))(${LABELS.map((l) => `(?:${l.re})`).join("|")})\\s*[:\\-–]\\s*`, "gi")

function sectionOfLabel(label: string): NoteSection {
  const l = label.trim().toLowerCase()
  for (const entry of LABELS) if (new RegExp(`^(?:${entry.re})$`, "i").test(l)) return entry.section
  return "history"
}

const EXAM_CUE = /\b(on examination|o\/e|bp\b|blood pressure|pulse|spo2|temp(erature)?\b|congested|clear|auscultation|crepitations?|rhonchi|tender|soft|non[- ]tender|no (organomegaly|pallor|icterus|edema|oedema)|throat|chest (is )?clear|tonsils?|reflex)\b|\b\d{2,3}\s*\/\s*\d{2,3}\b/i
const DX_CUE = /\b(diagnosis|dx|impression|likely|suggestive of|consistent with|probably|viral|bacterial|infection|urti|lrti|gastritis|migraine|pharyngitis|tonsillitis|bronchitis|gastroenteritis|uti)\b/i
const ADVICE_CUE = /\b(advis(e|ed)|advice|take rest|rest\b|avoid|drink|fluids|diet|steam|gargle|warm water|do not|don'?t|monitor|continue)\b/i
const FOLLOWUP_CUE = /\b(review|follow[ -]?up|f\/u|come back|revisit|next visit|after \d+\s*(days?|weeks?|months?)|rv)\b/i
const RX_CUE = /\b(\d+\s?(mg|mcg|g|ml|iu)|tab(let)?s?\b|cap(sule)?s?\b|syp|syrup|inj(ection)?|\b(od|bd|tds|qid|sos|hs|stat)\b)\b/i
const INV_CUE = /\b(cbc|blood (test|count)|x-?ray|ecg|usg|ultrasound|ct scan|mri|urine (routine|culture)|culture|serum|lft|kft|rft|hba1c|thyroid|sugar test)\b/i
const COMPLAINT_CUE = /\b(complains?|c\/o|presents? with|presented with|reports?|suffering from|came with|having|since|for \d+)\b/i

function classify(sentence: string, hasSymptom: boolean): NoteSection {
  if (FOLLOWUP_CUE.test(sentence)) return "followup"
  if (/\ballerg/i.test(sentence) || /\bnkda\b/i.test(sentence)) return "allergy"
  if (/\bdiagnosis\b|\bdx\b|\bimpression\b/i.test(sentence)) return "diagnosis"
  if (EXAM_CUE.test(sentence) && !COMPLAINT_CUE.test(sentence)) return "exam"
  if (ADVICE_CUE.test(sentence) && !RX_CUE.test(sentence) && !hasSymptom) return "advice"
  if (RX_CUE.test(sentence)) return "rx"
  if (INV_CUE.test(sentence)) return "investigations"
  if (hasSymptom || COMPLAINT_CUE.test(sentence)) return "complaint"
  if (DX_CUE.test(sentence)) return "diagnosis"
  return "history"
}

/** Unpunctuated text ("fever 3 days cough advise rest review 5 days"): cut it where a new part begins. */
function cutRunOn(text: string): string[] {
  if (/[.;!?\n]/.test(text.trim().replace(/[.]$/, "")) || text.length < 60) return [text]
  const cuts = /\b(?=(?:on examination|o\/e|throat congested|chest clear|diagnosis|dx|viral infection|bacterial infection|urti|lrti|advise|advice|review|follow[ -]?up|f\/u|rx|tab|syp|take rest)\b)/gi
  return text.split(cuts).map((s) => s.trim()).filter(Boolean)
}

/** Split a written note into its parts, labelled or not. */
export function splitNote(text: string): NoteSegment[] {
  const out: NoteSegment[] = []
  const push = (section: NoteSection, body: string) => {
    const t = body.replace(/\s+/g, " ").trim().replace(/^[,;:\-–\s]+|[,;\s]+$/g, "")
    if (t) out.push({ section, text: t })
  }
  const pieces: { section: NoteSection | null; text: string }[] = []
  let last = 0
  let currentSection: NoteSection | null = null
  const re = new RegExp(LABEL_RE.source, LABEL_RE.flags)
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    pieces.push({ section: currentSection, text: text.slice(last, m.index) })
    currentSection = sectionOfLabel(m[1])
    last = m.index + m[0].length
  }
  pieces.push({ section: currentSection, text: text.slice(last) })

  for (const piece of pieces) {
    if (!piece.text.trim()) continue
    if (piece.section === null) {
      // text before any label (or a note with no labels at all): decide sentence by sentence
      for (const part of cutRunOn(piece.text)) {
        for (const sentence of clauses(part)) push(classify(sentence, findSymptoms(sentence).length > 0), sentence)
      }
    } else if (piece.section === "complaint" || piece.section === "history" || piece.section === "exam") {
      // a labelled block can carry one sentence per line; keep each line separate so they can be told apart
      for (const line of piece.text.split(/\n+/)) push(piece.section, line)
    } else {
      // A labelled part runs until the next label, but a sentence that is plainly follow-up ("Review after 5 days.") ends it.
      const parts = clauses(piece.text)
      parts.forEach((sentence, i) => push(i > 0 && FOLLOWUP_CUE.test(sentence) ? "followup" : piece.section!, sentence))
    }
  }
  return out
}
