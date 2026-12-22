/**
 * Facts a patient says that are not symptoms: a drug reaction in the past, a long-standing condition, the medicines they take, and
 * who they say they are (age, weight). Read from the patient's own words only.
 *
 * These are pointers for the doctor, never verdicts: a reaction found here is recorded as "patient-reported, unconfirmed", and a
 * stated age or weight is only used to notice that the conversation may belong to a different patient than the one on screen.
 */

/** Medicines and classes a reaction or a current medicine can be named as. A word outside this list is never read as a drug. */
const DRUG_WORDS = [
  "penicillin", "amoxicillin", "amoxycillin", "ampicillin", "augmentin", "cloxacillin", "cefixime", "cefalexin", "cephalexin", "cefuroxime",
  "ceftriaxone", "cephalosporin", "cephalosporins", "azithromycin", "clarithromycin", "erythromycin", "ciprofloxacin", "levofloxacin",
  "ofloxacin", "doxycycline", "tetracycline", "metronidazole", "sulfa", "sulpha", "sulphonamide", "cotrimoxazole", "bactrim", "nitrofurantoin",
  "aspirin", "ibuprofen", "diclofenac", "naproxen", "aceclofenac", "paracetamol", "acetaminophen", "nsaid", "nsaids", "codeine", "morphine",
  "tramadol", "diazepam", "phenytoin", "carbamazepine", "allopurinol", "iodine", "contrast", "latex", "insulin",
  "metformin", "glimepiride", "gliclazide", "sitagliptin", "vildagliptin", "amlodipine", "telmisartan", "losartan", "enalapril", "ramipril",
  "atenolol", "metoprolol", "atorvastatin", "rosuvastatin", "clopidogrel", "warfarin", "levothyroxine", "thyroxine", "omeprazole",
  "pantoprazole", "cetirizine", "montelukast", "salbutamol", "prednisolone", "furosemide", "spironolactone",
  "dolo", "crocin", "calpol", "combiflam",
]
const DRUG_SET = new Set(DRUG_WORDS)

/** A reaction that looks allergic. Vomiting, headache and the like are side effects, not allergy, and are left out on purpose. */
const REACTION_WORDS: { term: string; re: RegExp }[] = [
  { term: "rash", re: /\brash(?:es)?\b/i },
  { term: "itching", re: /\bitch(?:ing|y)?\b/i },
  { term: "hives", re: /\b(?:hives|urticaria)\b/i },
  { term: "swelling", re: /\b(?:swelling|swollen|angioedema)\b/i },
  { term: "breathlessness", re: /\b(?:breathless(?:ness)?|wheez(?:e|ing)|difficulty breathing|shortness of breath)\b/i },
  { term: "anaphylaxis", re: /\banaphyla(?:xis|ctic)\b/i },
  { term: "allergic reaction", re: /\ballerg(?:y|ic)(?: reaction)?\b/i },
]
const LINK_RE = /\b(?:after|following|with|from|on|taking|took|allergic to|allergy to|reaction to|reacted to|reacts to|gave me|caused)\b/i
const HISTORIC_RE = /\b(?:(?:about|around|nearly|almost)?\s*\d+\s*(?:years?|yrs?|months?)\s*(?:ago|back)|as a child|in childhood|childhood|previously|in the past|long ago|once before|earlier)\b/i

export interface DrugReaction {
  drug: string
  reaction: string
  /** The patient puts it in the past ("10 years ago"). It still counts: an old reaction is the usual way a drug allergy is known. */
  historical: boolean
  when: string
  saidAs: string
}

function sentencesOf(text: string): string[] {
  return String(text || "")
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)

function drugsIn(sentence: string): string[] {
  return [...new Set((sentence.toLowerCase().match(/[a-z]+/g) || []).filter((w) => DRUG_SET.has(w)))]
}

function reactionOf(sentence: string): DrugReaction | null {
  if (/\?\s*$/.test(sentence)) return null
  const reactions = REACTION_WORDS.filter((r) => r.re.test(sentence)).map((r) => r.term)
  if (!reactions.length) return null
  if (/\b(?:no|not|never|without|haven't|hasn't|didn't|denies?)\b[^.]*\b(?:rash|itch|allerg|reaction|swelling)/i.test(sentence)) return null
  const drugs = drugsIn(sentence)
  if (!drugs.length || !LINK_RE.test(sentence)) return null
  const hist = HISTORIC_RE.exec(sentence)
  // "allergic reaction" alone adds nothing when a specific reaction is named
  const specific = reactions.filter((r) => r !== "allergic reaction")
  return {
    drug: cap(drugs[0]),
    reaction: (specific.length ? specific : reactions).join(", "),
    historical: !!hist,
    when: hist ? hist[0].trim() : "",
    saidAs: sentence,
  }
}

/** Drug reactions the patient describes ("I developed rashes after taking Amoxicillin 10 years ago"). */
export function findDrugReactions(text: string): DrugReaction[] {
  const out: DrugReaction[] = []
  for (const s of sentencesOf(text)) {
    const r = reactionOf(s)
    if (r && !out.some((o) => o.drug === r.drug && o.reaction === r.reaction)) out.push(r)
  }
  return out
}

/** The text with the sentences that describe a drug reaction taken out, so a past rash is not read as a present symptom. */
export function withoutDrugReactions(text: string): string {
  return sentencesOf(text).filter((s) => !reactionOf(s)).join(" ")
}

/** One line for the allergy list: what, to which medicine, when, and that nobody has confirmed it. */
export function describeReaction(r: DrugReaction): string {
  return `${r.drug}: ${r.reaction}${r.when ? ` (${r.when})` : ""}, patient-reported, not yet confirmed`
}

const CONDITIONS: { label: string; re: RegExp }[] = [
  { label: "Diabetes", re: /\b(?:diabetes|diabetic|sugar (?:problem|disease|patient))\b/i },
  { label: "Hypertension", re: /\b(?:hypertension|hypertensive|high blood pressure|high bp|bp problem)\b/i },
  { label: "Asthma", re: /\basthma\b/i },
  { label: "COPD", re: /\b(?:copd|chronic obstructive)\b/i },
  { label: "Thyroid disorder", re: /\b(?:thyroid|hypothyroid(?:ism)?|hyperthyroid(?:ism)?)\b/i },
  { label: "Chronic kidney disease", re: /\b(?:ckd|chronic kidney|kidney disease|kidney failure)\b/i },
  { label: "Heart disease", re: /\b(?:heart disease|heart attack|angina|coronary|cardiac)\b/i },
  { label: "Epilepsy", re: /\b(?:epilepsy|seizure disorder|fits)\b/i },
  { label: "Stroke", re: /\bstroke\b/i },
  { label: "Tuberculosis", re: /\b(?:tuberculosis|tb)\b/i },
]
const HISTORY_CUE = /\b(?:since|for\s+(?:the\s+)?(?:last\s+|past\s+)?\d+\s*(?:years?|yrs?|months?)|history of|known case|diagnosed|i have (?:had )?|i've (?:had )?|i am (?:a )?(?:diabetic|hypertensive)|suffering from|on treatment for|under treatment)\b/i

/** Long-standing conditions the patient says they have ("diabetes since 2018"). */
export function findPastConditions(text: string): string[] {
  const out: string[] = []
  for (const s of sentencesOf(text)) {
    if (/\?\s*$/.test(s)) continue
    for (const c of CONDITIONS) {
      if (!c.re.test(s)) continue
      const idx = s.search(c.re)
      const before = s.slice(0, idx)
      if (/\b(?:no|not|never|without|haven't|hasn't|didn't|denies?)\b/i.test(before.slice(-40)) && !/\bhave\b/i.test(before.slice(-12))) continue
      if (!HISTORY_CUE.test(s)) continue
      const type = c.label === "Diabetes" ? (/\b(?:type\s*(?:2|ii|two)|t2dm?)\b/i.test(s) ? "Type 2 diabetes" : /\b(?:type\s*(?:1|i|one)|t1dm?)\b/i.test(s) ? "Type 1 diabetes" : "Diabetes") : c.label
      // the onset stated for THIS condition: the nearest "since 2018" / "for 5 years" after the condition's name
      const after = s.slice(idx)
      const since = /\bsince\s+((?:19|20)\d{2}|\d+\s*(?:years?|yrs?|months?)(?:\s+ago)?)\b/i.exec(after) || /\bfor\s+(?:the\s+)?(?:last\s+|past\s+)?(\d+\s*(?:years?|yrs?|months?))\b/i.exec(after)
      const line = since ? `${type} (since ${since[1]})` : type
      if (!out.includes(line)) out.push(line)
    }
  }
  return out
}

/** Medicines the patient says they take now ("I take Metformin, Amlodipine and Atorvastatin"). */
export function findCurrentMedicines(text: string): string[] {
  const out: string[] = []
  for (const s of sentencesOf(text)) {
    if (/\?\s*$/.test(s)) continue
    const m = /\b(?:i (?:am )?(?:take|taking|use|using|on)|i'm (?:on|taking)|my (?:medicines?|tablets?|medications?) (?:are|is)|currently (?:on|taking))\b(.*)$/i.exec(s)
    if (!m) continue
    for (const w of m[1].toLowerCase().match(/[a-z]+/g) || []) if (DRUG_SET.has(w) && !out.includes(cap(w))) out.push(cap(w))
  }
  return out
}

export interface ClaimedDemographics {
  age?: number
  weightKg?: number
}

/** The age and weight a speaker gives for themselves. Used only to notice that the conversation may be about someone else. */
export function findClaimedDemographics(text: string): ClaimedDemographics {
  const t = String(text || "").replace(/[’‘]/g, "'")
  const out: ClaimedDemographics = {}
  const age =
    /\b(?:i am|i'm|im|aged?(?: is)?|age[: ]+)\s*(\d{1,3})\b(?!\s*(?:kg|kgs|mg|ml|%|\/|years? (?:ago|back)|days?|months?))/i.exec(t) ||
    /\b(\d{1,3})\s*[- ]?\s*(?:years?|yrs?)[- ]?old\b/i.exec(t) ||
    /\b(\d{1,3})\s*(?:years?|yrs?)\s*(?:of age|old)\b/i.exec(t)
  if (age) {
    const n = parseInt(age[1], 10)
    if (n >= 0 && n <= 120) out.age = n
  }
  const wt = /\b(?:weigh|weight(?: is)?|wt)\s*(?:is|of|about|around|nearly)?\s*(\d{2,3}(?:\.\d)?)\s*(?:kg|kgs|kilos?|kilograms?)\b/i.exec(t) || /\b(\d{2,3}(?:\.\d)?)\s*(?:kg|kgs|kilos?|kilograms?)\b/i.exec(t)
  if (wt) {
    const n = parseFloat(wt[1])
    if (n >= 1 && n <= 400) out.weightKg = n
  }
  return out
}

export interface ContextConflict {
  field: "age" | "weight"
  registered: string
  said: string
  registeredValue: number
  saidValue: number
  message: string
}

/**
 * Where what the patient said about themselves disagrees with the record on screen. A conflict does not say which is right: it says
 * the doctor must confirm this conversation belongs to this patient before any patient-specific advice is trusted.
 */
export function contextConflicts(
  registered: { age?: number | null; weightKg?: number | null },
  said: ClaimedDemographics,
): ContextConflict[] {
  const out: ContextConflict[] = []
  if (typeof registered.age === "number" && typeof said.age === "number" && Math.abs(registered.age - said.age) > 2) {
    out.push({
      field: "age",
      registered: `${registered.age} years`,
      said: `${said.age} years`,
      registeredValue: registered.age,
      saidValue: said.age,
      message: `The record says ${registered.age} years but the consultation says ${said.age}. Confirm this conversation belongs to this patient.`,
    })
  }
  if (typeof registered.weightKg === "number" && typeof said.weightKg === "number" && Math.abs(registered.weightKg - said.weightKg) > Math.max(5, registered.weightKg * 0.15)) {
    out.push({
      field: "weight",
      registered: `${registered.weightKg} kg`,
      said: `${said.weightKg} kg`,
      registeredValue: registered.weightKg,
      saidValue: said.weightKg,
      message: `The record says ${registered.weightKg} kg but the consultation says ${said.weightKg} kg. Confirm the weight before any weight-based dose is trusted.`,
    })
  }
  return out
}
