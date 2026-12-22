import { findSymptoms, looksLikeDialogue, splitNote, symptomsNamed, type NoteSection, type SymptomMention } from "./clinicalNote"
import { contextConflicts, describeReaction, findClaimedDemographics, findCurrentMedicines, findDrugReactions, findPastConditions, withoutDrugReactions, type ContextConflict, type DrugReaction } from "./clinicalFacts"
/**
 * Consultation voice engine: transcription clean-up, speaker separation and the
 * clinical note summary built from what was actually said in the room.
 *
 * Scope note -- this module deliberately produces **no orders**. A doctor does
 * not read a prescription out loud to the patient; what is spoken in a
 * consultation is history, examination and advice. Medicines and investigations
 * come from the prescription sheet the doctor writes, draws or uploads, and are
 * parsed there (see `prescriptionAI.ts`). Nothing here is allowed to create a
 * medicine or a lab test, because a drug conjured out of a noisy microphone
 * transcript is a dispensing error waiting to happen.
 *
 * What it does provide:
 *  1. Language auto-detection across Telugu, Hindi, Tamil, Kannada and English.
 *  2. Phonetic/terminology normalisation of raw speech-recognition output.
 *  3. Turn-level speaker separation (doctor vs. patient), with the cues that
 *     decided each turn kept on the turn so the attribution can be judged -- and
 *     corrected -- by the doctor rather than silently trusted.
 *  4. A structured clinical note (SOAP) summarised from those turns.
 */

import { API_BASE } from "./constants"
import { getCsrfToken, getHospitalCode } from "./api"
import type { VoiceStyleFeatures, VoiceStyleMatch } from "./voiceStyleAnalyzer"

// ── Types ────────────────────────────────────────────────────────────────────

export type Speaker = "doctor" | "patient"

/** How a turn's speaker was decided, weakest last. */
export type SpeakerBasis = "manual" | "label" | "voice" | "cues" | "turn-taking"

export interface TranscriptTurn {
  id: string
  speaker: Speaker
  text: string
  /** Milliseconds from the start of the recording. */
  atMs: number
  /** 0..1. Always 1 when the doctor set the speaker by hand. */
  confidence: number
  basis: SpeakerBasis
  /** The phrases or acoustic cues that decided the speaker, shown in the UI as the reason. */
  cues: string[]
  languageCode: string
  /** Set when the turn came from a written note: which part of the note it is. */
  section?: NoteSection
  /** A doctor's question that asks about symptoms the wording alone would not reveal (a question the AI review proposed). */
  asks?: string[]
  /** Acoustic voice-style features captured for this utterance, used for adaptive speaker learning. */
  voiceFeatures?: VoiceStyleFeatures
}

export interface LanguageDetectionResult {
  primaryLanguage: string
  languageCode: string
  isMultiLingual: boolean
  detectedLanguages: string[]
  confidence: number
}

export interface ConsultationNoteSummary {
  language: string
  languageCode: string
  isMultiLingual: boolean
  durationSeconds: number
  durationFormatted: string

  turnCount: number
  doctorTurns: number
  patientTurns: number
  /** Turns the diarizer is not confident about -- the doctor should check these. */
  uncertainTurns: number
  /** Share of the conversation the patient spoke, 0..1. */
  patientShare: number

  chiefComplaint: string
  historyOfPresentIllness: string
  /** Symptoms the note says the patient does NOT have. A symptom not mentioned at all is treated as not present. */
  deniedSymptoms: string[]
  /** Denials read across a comma ("No fever, cough"): recorded as absent, but the doctor should confirm them. */
  symptomsToConfirm: string[]
  allergiesMentioned: string[]
  pastHistory: string[]
  /** Reactions to medicines the patient describes. Each is patient-reported and unconfirmed until the doctor confirms it. */
  drugReactions: DrugReaction[]
  /** Medicines the patient says they already take. */
  currentMedicines: string[]
  /** What the patient said about themselves: where it disagrees with the record, the doctor must confirm the right patient. */
  claimed: { age?: number ;weightKg?: number }
  /** What a written note said about medicines and tests. The prescription sheet remains the source for orders. */
  medicinesMentioned: string[]
  investigationsMentioned: string[]
  /** Symptoms recognised in the patient's own words, with onset where stated. */
  symptoms: RecognisedSymptom[]
  patientReported: string[]
  doctorObservations: string[]
  assessment: string
  advice: string[]
  followUp: string

  soap: { subjective: string ;objective: string ;assessment: string ;plan: string }
  /** One paragraph, written into the consultation record and the patient journey. */
  narrative: string
  /** What the conversation did and did not cover -- prompts, not judgements. */
  coverage: {
    symptoms: boolean
    onset: boolean
    examination: boolean
    advice: boolean
    followUp: boolean
  }
}

export interface RecognisedSymptom {
  term: string
  /** The patient's own phrasing, before normalisation. */
  saidAs: string
  onset: string
}

// ── Whisper Large V3 Multilingual STT Integration ──────────────────────────

export const WHISPER_LANGUAGES = [
  { code: "auto", label: "Auto-Detect (99+ Languages)" },
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi (हिंदी)" },
  { code: "te", label: "Telugu (తెలుగు)" },
  { code: "ta", label: "Tamil (தமிழ்)" },
  { code: "kn", label: "Kannada (ಕನ್ನಡ)" },
  { code: "ml", label: "Malayalam (മലയാളം)" },
  { code: "mr", label: "Marathi (मराठी)" },
  { code: "bn", label: "Bengali (বাংলা)" },
  { code: "gu", label: "Gujarati (ગુજરાતી)" },
  { code: "pa", label: "Punjabi (ਪੰਜਾਬੀ)" },
  { code: "ur", label: "Urdu (اردو)" },
]

/**
 * Transcribes audio recordings using Whisper Large V3 multilingual speech-to-text API.
 */
export async function transcribeAudioWithWhisper(
  blob: Blob,
  language: string = "auto",
): Promise<string> {
  const formData = new FormData()
  formData.append("file", blob, "doctor-consultation.webm")
  if (language && language !== "auto") {
    formData.append("language", language)
  }
  formData.append("model", "whisper-large-v3")

  const csrfToken = getCsrfToken()
  const response = await fetch(`${API_BASE}/api/ai/transcribe`, {
    method: "POST",
    credentials: "include",
    headers: {
      "X-Hospital-Code": getHospitalCode(),
      ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
    },
    body: formData,
  })

  const payload = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(payload.error || "Failed to transcribe recording with Whisper Large V3.")
  }
  return payload.text || ""
}

// ── Multi-lingual medical phonetic & terminology normalisation ───────────────
// Speech recognition returns a phonetic guess; these rules turn the common
// Indian-clinic variants of a term into the term a chart would use. They cover
// symptoms, anatomy, timing and advice -- the vocabulary of a consultation.
// Drug and test names are deliberately absent: see the scope note above.

const PHONETIC_MAP: [RegExp, string][] = [
  // ── Spoken numerals, so a duration survives into the note as a number ──
  [/\bone\b(?=\s+(day|week|month|year))/gi, "1"],
  [/\btwo\b(?=\s+(day|week|month|year))/gi, "2"],
  [/\bthree\b(?=\s+(day|week|month|year))/gi, "3"],
  [/\bfour\b(?=\s+(day|week|month|year))/gi, "4"],
  [/\bfive\b(?=\s+(day|week|month|year))/gi, "5"],
  [/\bsix\b(?=\s+(day|week|month|year))/gi, "6"],
  [/\bseven\b(?=\s+(day|week|month|year))/gi, "7"],
  [/\b(ten|10)\b(?=\s+(day|week|month|year))/gi, "10"],
  [/ఒక(టి)?\s*(?=రోజు|వారం|నెల)/gi, "1 "],
  [/రెండు\s*(?=రోజు|వారా|నెల)/gi, "2 "],
  [/మూడు\s*(?=రోజు|వారా|నెల)/gi, "3 "],
  [/నాలుగు\s*(?=రోజు|వారా|నెల)/gi, "4 "],
  [/ఐదు\s*(?=రోజు|వారా|నెల)/gi, "5 "],
  [/పది\s*(?=రోజు|వారా|నెల)/gi, "10 "],
  [/एक\s*(?=दिन|हफ्त|महीन)/gi, "1 "],
  [/दो\s*(?=दिन|हफ्त|महीन)/gi, "2 "],
  [/तीन\s*(?=दिन|हफ्त|महीन)/gi, "3 "],
  [/चार\s*(?=दिन|हफ्त|महीन)/gi, "4 "],
  [/पांच\s*(?=दिन|हफ्त|महीन)/gi, "5 "],

  // ── Telugu symptoms & clinical terms ──
  [/జ్వరం\s*(వచ్చింది|ఉంది)?/gi, "fever"],
  [/చలి\s*జ్వరం/gi, "fever with chills"],
  [/గొంతు\s*నొప్పి/gi, "throat pain"],
  [/తలనొప్పి/gi, "headache"],
  [/(కడుపు|పొట్ట)\s*నొప్పి/gi, "abdominal pain"],
  [/ఛాతీ\s*నొప్పి/gi, "chest pain"],
  [/వీపు\s*నొప్పి|నడుము\s*నొప్పి/gi, "back pain"],
  [/కీళ్ళ\s*నొప్పులు/gi, "joint pain"],
  [/దగ్గు/gi, "cough"],
  [/ఆయాసం|ఊపిరి\s*ఆడటం\s*లేదు/gi, "breathlessness"],
  [/వాంతులు/gi, "vomiting"],
  [/వికారం/gi, "nausea"],
  [/నీరసం|బలహీనత/gi, "weakness"],
  [/తల\s*తిరుగుతుంది/gi, "dizziness"],
  [/మోషన్స్|విరేచనాలు/gi, "loose motions"],
  [/మలబద్ధకం/gi, "constipation"],
  [/ఆకలి\s*లేకపోవడం/gi, "loss of appetite"],
  [/నిద్ర\s*పట్టడం\s*లేదు/gi, "disturbed sleep"],
  [/దురద/gi, "itching"],
  [/వాపు/gi, "swelling"],
  [/రక్తపోటు|బిపి/gi, "blood pressure"],
  [/షుగర్\s*వ్యాధి|మధుమేహం/gi, "diabetes"],
  [/రోజుల\s*నుండి|రోజుల\s*నుంచి/gi, "days"],
  [/వారాల\s*నుండి/gi, "weeks"],
  [/నెలల\s*నుండి/gi, "months"],
  [/నిన్నటి\s*నుండి/gi, "since yesterday"],
  [/విశ్రాంతి\s*తీసుకోండి/gi, "take rest"],
  [/(మంచి\s*)?నీళ్ళు\s*ఎక్కువగా\s*తాగండి/gi, "drink plenty of fluids"],

  // ── Hindi symptoms & clinical terms ──
  [/बुखार\s*(है)?/gi, "fever"],
  [/सर\s*दर्द|सिर\s*दर्द/gi, "headache"],
  [/पेट\s*दर्द/gi, "abdominal pain"],
  [/छाती\s*में\s*दर्द|सीने\s*में\s*दर्द/gi, "chest pain"],
  [/कमर\s*दर्द/gi, "back pain"],
  [/गले\s*में\s*दर्द/gi, "throat pain"],
  [/खाँसी|खांसी/gi, "cough"],
  [/सांस\s*फूलना|सांस\s*लेने\s*में\s*तकलीफ/gi, "breathlessness"],
  [/उल्टी/gi, "vomiting"],
  [/जी\s*मिचलाना/gi, "nausea"],
  [/कमजोरी/gi, "weakness"],
  [/चक्कर\s*आना/gi, "dizziness"],
  [/दस्त|लूज\s*मोशन/gi, "loose motions"],
  [/कब्ज/gi, "constipation"],
  [/भूख\s*नहीं\s*लगती/gi, "loss of appetite"],
  [/सूजन/gi, "swelling"],
  [/दिनों\s*से/gi, "days"],
  [/हफ्तों\s*से/gi, "weeks"],
  [/महीनों\s*से/gi, "months"],
  [/आराम\s*कीजिए/gi, "take rest"],

  // ── English speech-recognition clean-up ──
  [/\b(feverish|temperature\s+is\s+high|running\s+temperature)\b/gi, "fever"],
  [/\b(loose\s+motion|loose\s+motions|lose\s+motion)\b/gi, "loose motions"],
  [
    /\b(short\s+of\s+breath|breathlessness|breathing\s+difficulty|shortness\s+of\s+breath)\b/gi,
    "breathlessness",
  ],
  [/\b(stomach\s+ache|tummy\s+pain|belly\s+pain)\b/gi, "abdominal pain"],
  [/\b(head\s+ache|head\s+pain)\b/gi, "headache"],
  [/\b(giddiness|light\s+headed|lightheaded)\b/gi, "dizziness"],
  [/\b(throwing\s+up|puking)\b/gi, "vomiting"],
  [/\b(b\s*p|blood\s+pressure)\b/gi, "blood pressure"],
  [/\b(sugar\s+problem|sugar\s+patient)\b/gi, "diabetes"],
  [/\b(since\s+how\s+many\s+days)\b/gi, "since how many days"],
  // Speech recognition loves spelling out digits next to units.
  [/\b(\d+)\s+(days?|weeks?|months?|years?)\b/gi, "$1 $2"],
]

/** Auto-detects the spoken language(s) of a transcript. */
export function detectLanguage(text: string): LanguageDetectionResult {
  if (!text || !text.trim()) {
    return {
      primaryLanguage: "English",
      languageCode: "en-IN",
      isMultiLingual: false,
      detectedLanguages: ["English"],
      confidence: 1,
    }
  }

  const scripts: { name: string ;code: string ;count: number }[] = [
    {
      name: "Telugu (తెలుగు)",
      code: "te-IN",
      count: (text.match(/[ఀ-౿]/g) || []).length,
    },
    {
      name: "Hindi (हिंदी)",
      code: "hi-IN",
      count: (text.match(/[ऀ-ॿ]/g) || []).length,
    },
    {
      name: "Tamil (தமிழ்)",
      code: "ta-IN",
      count: (text.match(/[஀-௿]/g) || []).length,
    },
    {
      name: "Kannada (ಕನ್ನಡ)",
      code: "kn-IN",
      count: (text.match(/[ಀ-೿]/g) || []).length,
    },
    {
      name: "English",
      code: "en-IN",
      count: (text.match(/[a-zA-Z]/g) || []).length,
    },
  ]

  const detected = scripts.filter((s) => s.count > (s.code === "en-IN" ? 5 : 3))
  const ranked = [...scripts].sort((a, b) => b.count - a.count)
  const primary = ranked[0].count > 0 ? ranked[0] : scripts[4]
  const total = scripts.reduce((sum, s) => sum + s.count, 0) || 1

  const names = detected.map((s) => s.name)
  const isMultiLingual = names.length > 1

  return {
    primaryLanguage: isMultiLingual ? names.join(" + ") : primary.name,
    languageCode: primary.code,
    isMultiLingual,
    detectedLanguages: names.length ? names : ["English"],
    confidence: Math.min(1, primary.count / total),
  }
}

/** Cleans one utterance of raw speech-recognition output into chart vocabulary. */
export function normalizeMedicalSpeech(rawText: string): string {
  if (!rawText) return ""
  let text = rawText.replace(/\s+/g, " ").trim()
  for (const [regex, replacement] of PHONETIC_MAP) {
    text = text.replace(regex, replacement)
  }
  // Sentence-case the utterance; recognisers return everything lower-cased.
  return text.charAt(0).toUpperCase() + text.slice(1)
}

// ── Speaker separation ───────────────────────────────────────────────────────
// Weighted cues rather than a flat keyword count: "how long has this been going
// on" is a doctor asking, "it has been going on three days" is a patient
// answering, and the two share most of their words. Weight is what separates
// them, plus the fact that a consultation alternates.

interface Cue {
  pattern: RegExp
  weight: number
  label: string
}

/** Phrases only the clinician in the room says. */
const DOCTOR_CUES: Cue[] = [
  {
    pattern:
      /\b(since\s+when|how\s+long|how\s+many\s+days|when\s+did\s+it\s+start|any\s+other|anything\s+else)\b/i,
    weight: 3,
    label: "history question",
  },
  {
    pattern:
      /\b(do\s+you|did\s+you|have\s+you|are\s+you|is\s+there\s+any|were\s+you)\b/i,
    weight: 3,
    label: "asks the patient",
  },
  {
    pattern:
      /\b(let\s+me\s+(see|check|examine)|open\s+your\s+mouth|show\s+me|lie\s+down|take\s+a\s+deep\s+breath|breathe\s+in)\b/i,
    weight: 4,
    label: "examination instruction",
  },
  {
    pattern:
      /\b(on\s+examination|i\s+can\s+(see|hear|feel)|there\s+is\s+no|your\s+(blood\s+pressure|pulse|temperature|throat|chest|abdomen))\b/i,
    weight: 4,
    label: "examination finding",
  },
  {
    pattern: /\b(looks\s+like|appears\s+to\s+be|seems\s+to\s+be)\b/i,
    weight: 2,
    label: "clinical statement",
  },
  {
    pattern:
      /\b(you\s+(should|need\s+to|must|can)|avoid|take\s+rest|drink\s+(plenty|more|plenty\s+of\s+fluids)|come\s+back|follow\s+up|review\s+after|see\s+me\s+again|don'?t\s+worry|nothing\s+to\s+worry)\b/i,
    weight: 3,
    label: "advice to patient",
  },
  {
    pattern: /^(any|is\s+there\s+any|anything)\b/i,
    weight: 3,
    label: "review of systems",
  },
  {
    pattern:
      /\b(diagnosis|i\s+will\s+write|i\s+am\s+writing|this\s+is\s+a|it\s+is\s+a|viral|bacterial|infection|inflammation)\b/i,
    weight: 2,
    label: "clinical judgement",
  },
  {
    pattern:
      /\b(tablet|capsule|syrup|injection|ointment|drops|mg|mcg|ml|od|bd|tds|tid|qid|sos|hs|before\s+food|after\s+food|twice\s+daily|once\s+daily|three\s+times\s+a\s+day|for\s+\d+\s+days?)\b/i,
    weight: 4,
    label: "prescribing/dosing instruction",
  },
  {
    pattern:
      /\b(get\s+a\s+(cbc|blood\s+test|x-ray|xray|ecg|ultrasound|scan|ct|mri|lipid|thyroid|creatinine|lft|kft|urine|culture)|let'?s\s+order|i\s+am\s+ordering|we\s+will\s+check|advised|prescribe|prescribing)\b/i,
    weight: 4,
    label: "diagnostic order",
  },
  {
    pattern:
      /\b(bp\s+is|blood\s+pressure\s+is|spo2|pulse\s+is|temperature\s+is|tenderness|wheeze|murmur|edema|oedema|auscultation)\b/i,
    weight: 4,
    label: "clinical exam/vitals",
  },
  {
    pattern:
      /\b(any\s+(history\s+of|allergies|allergy|diabetes|hypertension|bp|sugar|thyroid|asthma)|are\s+you\s+taking\s+any|previous\s+(surgery|admission|treatment|medication))\b/i,
    weight: 4,
    label: "clinical history question",
  },
  {
    pattern:
      /\b(what\s+brings\s+you|how\s+can\s+i\s+help|tell\s+me\s+(what|about)|please\s+sit|sit\s+down|what\s+is\s+(the\s+problem|troubling\s+you))\b/i,
    weight: 4,
    label: "consultation opener",
  },
  {
    pattern:
      /\b(take\s+(this|one|two|half|a\s+tablet|paracetamol|antibiotic|medicine)|apply\s+(this|the)|gargle|steam\s+inhalation|check\s+your\s+(bp|sugar|temperature))\b/i,
    weight: 4,
    label: "doctor instruction",
  },
  {
    pattern: /(ఎప్పటి\s*నుండి|ఎన్ని\s*రోజుల|చూపించండి|పడుకోండి|నోరు\s*తెరవండి|భయపడకండి)/i,
    weight: 3,
    label: "doctor (Telugu)",
  },
  {
    pattern: /(कब\s*से|कितने\s*दिन|दिखाइए|लेट\s*जाइए|मुँह\s*खोलिए|घबराइए\s*मत)/i,
    weight: 3,
    label: "doctor (Hindi)",
  },
]

/** Phrases only the person with the illness says. */
const PATIENT_CUES: Cue[] = [
  {
    pattern:
      /\b(i\s+(have|feel|am\s+having|had|get|got|can'?t|cannot)|i'?m\s+(having|feeling))\b/i,
    weight: 4,
    label: "first-person symptom",
  },
  {
    pattern:
      /\bmy\s+(head|chest|stomach|throat|back|leg|arm|knee|eye|ear|body|joints?|tummy)\b/i,
    weight: 4,
    label: "own body part",
  },
  {
    pattern:
      /\b(it\s+(hurts|pains|burns)|paining|hurting|not\s+able\s+to\s+(eat|sleep|walk|breathe))\b/i,
    weight: 3,
    label: "describes symptom",
  },
  {
    pattern:
      /\b(yes\s+(doctor|sir|madam)|no\s+(doctor|sir|madam)|okay\s+doctor|thank\s+you\s+doctor)\b/i,
    weight: 4,
    label: "answers the doctor",
  },
  {
    pattern:
      /\b(since|from|for\s+the\s+last|past)\s+\d*\s*(day|days|week|weeks|month|months|yesterday|morning|night)\b/i,
    weight: 2,
    label: "states duration",
  },
  {
    pattern: /(నాకు|నాది|నా\s|బాధపడుతున్నాను|అవుతుంది|తగ్గడం\s*లేదు)/i,
    weight: 4,
    label: "patient (Telugu)",
  },
  {
    pattern: /(मुझे|मेरा|मेरी|मेरे|हो\s*रहा\s*है|नहीं\s*हो\s*रहा)/i,
    weight: 4,
    label: "patient (Hindi)",
  },
  {
    pattern:
      /\b(will\s+it\s+(go|get|take)|is\s+it\s+(serious|dangerous|bad)|how\s+long\s+will\s+it\s+take|can\s+i\s+|should\s+i\s+|do\s+i\s+(have|need)|what\s+happened\s+to\s+me)\b/i,
    weight: 3,
    label: "asks about their illness",
  },
  {
    pattern:
      /\b(i\s+(take|am\s+taking|have\s+been\s+taking|was\s+diagnosed|had\s+surgery|am\s+allergic|have\s+allergy|have\s+(sugar|bp|thyroid|asthma|diabetes))|no\s+allergies|no\s+other\s+problem)\b/i,
    weight: 4,
    label: "reports medical history",
  },
  {
    pattern:
      /\b(getting\s+worse|not\s+getting\s+better|started\s+yesterday|last\s+night|since\s+morning|body\s+pain|chest\s+pain|stomach\s+pain|dizziness|weakness)\b/i,
    weight: 2,
    label: "symptom description",
  },
]

const SECOND_PERSON = /\b(you|your|మీ|మీకు|आप|आपको|आपका)\b/i
const FIRST_PERSON = /\b(i|me|my|mine|నాకు|నా|मुझे|मेरा|मेरी)\b/i

export interface SpeakerAttribution {
  speaker: Speaker
  confidence: number
  basis: SpeakerBasis
  cues: string[]
}

/**
 * Decides who said one utterance.
 *
 * `previousSpeaker` matters: a consultation alternates, so an utterance with no
 * cues of its own most likely came from whoever did *not* just speak -- but that
 * is the weakest signal available, and it is reported as such so the UI can flag
 * the turn for the doctor to correct instead of presenting a guess as a fact.
 */
export function attributeSpeaker(
  text: string,
  previousSpeaker?: Speaker,
  voiceMatch?: VoiceStyleMatch | null,
): SpeakerAttribution {
  const clean = text.trim()
  if (!clean) {
    return {
      speaker: previousSpeaker || "doctor",
      confidence: 0,
      basis: "turn-taking",
      cues: [],
    }
  }

  const explicit = /^(doctor|dr|physician|డాక్టర్|डॉक्टर)\s*[:\-]/i.test(clean)
    ? "doctor"
    : /^(patient|pt|पेशेंट|పేషెంట్|मरीज)\s*[:\-]/i.test(clean)
      ? "patient"
      : null
  if (explicit) {
    return {
      speaker: explicit as Speaker,
      confidence: 1,
      basis: "label",
      cues: ["explicit label"],
    }
  }

  let doctorScore = 0
  let patientScore = 0
  const cues: string[] = []

  const patientReportsOwnMed =
    /\b(i\s+(took|take|am\s+taking|have\s+been\s+taking|already\s+took|used))\b/i.test(
      clean,
    )
  const patientReportsOwnVitals =
    /\bmy\s+(bp|blood\s+pressure|sugar|pulse|temperature|temp)\b/i.test(clean)

  for (const cue of DOCTOR_CUES) {
    if (cue.label === "prescribing/dosing instruction" && patientReportsOwnMed) {
      continue
    }
    if (cue.label === "clinical exam/vitals" && patientReportsOwnVitals) {
      continue
    }
    if (cue.pattern.test(clean)) {
      doctorScore += cue.weight
      cues.push(cue.label)
    }
  }
  for (const cue of PATIENT_CUES) {
    if (cue.pattern.test(clean)) {
      patientScore += cue.weight
      cues.push(cue.label)
    }
  }

  // Pronoun perspective across BOTH questions and statements:
  // "Your throat looks red" / "You need rest" -> Doctor
  // "My throat hurts" / "I took paracetamol" -> Patient
  const cleanedForPronouns = clean
    .replace(/\bthank\s+you\b/gi, "")
    .replace(
      /\b(let\s+me|i\s+can\s+(see|hear|feel)|i\s+will\s+write|i\s+am\s+(prescribing|ordering|writing)|i\s+advise|see\s+me)\b/gi,
      "",
    )
  const hasSecondPerson = SECOND_PERSON.test(cleanedForPronouns)
  const hasFirstPerson = FIRST_PERSON.test(cleanedForPronouns)

  const isQuestion =
    /\?\s*$/.test(clean) ||
    /^(how|what|when|where|why|which|is|are|do|does|did|can|will|should|have|has)\b/i.test(
      clean,
    )

  if (hasSecondPerson && !hasFirstPerson) {
    doctorScore += 3
    cues.push(isQuestion ? "asks about you" : "addresses patient")
  } else if (hasFirstPerson && !hasSecondPerson) {
    patientScore += isQuestion ? 2 : 3
    cues.push(isQuestion ? "asks about self" : "first-person patient")
  } else if (isQuestion) {
    doctorScore += 1
  }

  let voiceWeight = 0
  if (voiceMatch) {
    voiceWeight = Math.max(2, Math.round(voiceMatch.confidence * 6))
    if (voiceMatch.speaker === "doctor") {
      doctorScore += voiceWeight
    } else {
      patientScore += voiceWeight
    }
    cues.unshift(voiceMatch.reason)
  }

  if (doctorScore === patientScore) {
    // Nothing in the words separates them. Fall back on alternation.
    const speaker: Speaker = previousSpeaker === "doctor" ? "patient" : "doctor"
    return {
      speaker,
      confidence: doctorScore === 0 ? 0.25 : 0.4,
      basis: "turn-taking",
      cues: cues.length ? cues : ["no distinguishing cues"],
    }
  }

  const winner: Speaker = doctorScore > patientScore ? "doctor" : "patient"
  const margin = Math.abs(doctorScore - patientScore)
  const total = doctorScore + patientScore
  // Confidence is the margin as a share of the evidence, floored so a single
  // weak cue never reads as certainty and capped below an explicit label.
  const confidence = Math.max(
    0.35,
    Math.min(
      0.95,
      (margin / Math.max(total, 1)) * 0.6 + Math.min(margin, 6) / 12,
    ),
  )

  const winnerScore = winner === "doctor" ? doctorScore : patientScore
  const textWinnerScore = winnerScore - (voiceMatch?.speaker === winner ? voiceWeight : 0)
  const basis: SpeakerBasis =
    voiceMatch && voiceMatch.speaker === winner && voiceWeight >= textWinnerScore
      ? "voice"
      : "cues"

  return { speaker: winner, confidence, basis, cues }
}

let turnCounter = 0
function nextTurnId(): string {
  turnCounter += 1
  return `turn-${Date.now().toString(36)}-${turnCounter.toString(36)}`
}

/**
 * Builds one turn from a freshly recognised utterance.
 *
 * `forcedSpeaker` is the doctor's own Doctor/Patient toggle. When it is set the
 * heuristics are not consulted at all -- a human in the room beats a keyword
 * list, and the turn is marked `manual` so the UI does not flag it for review.
 */
export function buildTurn(
  rawText: string,
  options: {
    atMs: number
    previousSpeaker?: Speaker
    forcedSpeaker?: Speaker | null
    /** The speaker named by a "Doctor:" / "Patient:" label in the text itself. Unlike a correction it is not "set by the doctor". */
    labelledSpeaker?: Speaker | null
    voiceMatch?: VoiceStyleMatch | null
    voiceFeatures?: VoiceStyleFeatures | null
  },
): TranscriptTurn | null {
  const text = normalizeMedicalSpeech(rawText).replace(
    /^(doctor|dr|patient|pt)\s*[:\-]\s*/i,
    "",
  )
  if (!text.trim()) return null

  const attribution = options.forcedSpeaker
    ? {
        speaker: options.forcedSpeaker,
        confidence: 1,
        basis: "manual" as SpeakerBasis,
        cues: ["set by the doctor"],
      }
    : options.labelledSpeaker
      ? {
          speaker: options.labelledSpeaker,
          confidence: 1,
          basis: "label" as SpeakerBasis,
          cues: ["speaker label in the text"],
        }
      : attributeSpeaker(text, options.previousSpeaker, options.voiceMatch)

  return {
    id: nextTurnId(),
    speaker: attribution.speaker,
    text,
    atMs: Math.max(0, options.atMs),
    confidence: attribution.confidence,
    basis: attribution.basis,
    cues: attribution.cues,
    languageCode: detectLanguage(text).languageCode,
    ...(options.voiceFeatures ? { voiceFeatures: options.voiceFeatures } : {}),
  }
}

/** Parses a pasted or typed conversation into turns, splitting lines and sentence boundaries so doctor & patient separate cleanly. */
export function diarizeTranscript(transcript: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = []
  // A "Doctor:" / "Patient:" label names the speaker of the WHOLE line. Splitting a line into sentences and guessing each one again
  // from wording is what put a doctor's "It is above the recommended range" under the patient and a patient's "I drink tea" under the doctor.
  for (const rawLine of transcript.split(/\n+/)) {
    const labelled = /^\s*(doctor|dr|patient|pt)\s*[:\-]\s*/i.exec(rawLine)
    const labelledSpeaker: Speaker | null = labelled ? (/^(doctor|dr)$/i.test(labelled[1]) ? "doctor" : "patient") : null
    const body = labelled ? rawLine.slice(labelled[0].length) : rawLine
    const pieces = body
      .split(/(?<=[.?!])\s+(?=[A-Z\u0900-\u097F\u0C00-\u0C7F])/)
      .map((line) => line.trim())
      .filter(Boolean)
    for (const piece of pieces) {
      const turn = buildTurn(piece, {
        atMs: turns.length * 1000,
        previousSpeaker: turns[turns.length - 1]?.speaker,
        labelledSpeaker,
      })
      if (turn) turns.push(turn)
    }
  }
  return turns
}

/**
 * A written note becomes turns the summary can read: what the patient told the doctor (complaints, history, allergies)
 * as patient turns, and the doctor's findings, diagnosis, medicines, advice and follow-up as doctor turns, each tagged
 * with the part of the note it came from so nothing is guessed from wording.
 */
export function noteToTurns(text: string): TranscriptTurn[] {
  const turns: TranscriptTurn[] = []
  for (const segment of splitNote(text)) {
    const patientSide = segment.section === "complaint" || segment.section === "history" || segment.section === "allergy"
    const pieces = segment.section === "rx" || segment.section === "investigations" ? [segment.text] : sentences(segment.text)
    for (const piece of pieces) {
      const turn = buildTurn(piece, { atMs: turns.length * 1000, forcedSpeaker: patientSide ? "patient" : "doctor" })
      if (turn) {
        turn.section = segment.section
        turn.cues = [`from the ${segment.section} part of the note`]
        turns.push(turn)
      }
    }
  }
  return turns
}

/** A pasted consultation: a conversation (speaker labels or questions) is split by speaker, a written note by its parts. */
export function parsePastedConsultation(text: string): TranscriptTurn[] {
  return looksLikeDialogue(text) ? diarizeTranscript(text) : noteToTurns(text)
}

/** Re-assigns one turn's speaker. The correction is authoritative from then on. */
export function setTurnSpeaker(
  turns: TranscriptTurn[],
  turnId: string,
  speaker: Speaker,
): TranscriptTurn[] {
  return turns.map((turn) =>
    turn.id === turnId
      ? {
          ...turn,
          speaker,
          confidence: 1,
          basis: "manual" as SpeakerBasis,
          cues: ["corrected by the doctor"],
        }
      : turn,
  )
}

/** The transcript as a speaker-labelled block, for the record and for export. */
export function formatTranscript(turns: TranscriptTurn[]): string {
  return turns
    .map(
      (turn) =>
        `${turn.speaker === "doctor" ? "Doctor" : "Patient"}: ${turn.text}`,
    )
    .join("\n")
}

// ── Clinical note summarisation ──────────────────────────────────────────────

const ONSET_RE =
  /\b((?:since|from|for the last|past)\s+(?:\d+\s+)?(?:day|days|week|weeks|month|months|year|years|yesterday|morning|night|evening)|\d+\s+(?:day|days|week|weeks|month|months|year|years))\b/i

// An examination finding is something the doctor observed, stated as a fact
// about the patient's body -- not an instruction ("open your mouth") and not a
// conclusion ("this looks like a viral infection"), both of which belong in
// other sections and both of which an over-broad pattern will swallow.
const EXAM_RE =
  /\b(on examination|i can (see|hear|feel)|your (blood pressure|pulse|temperature|throat|chest|abdomen|tongue|eyes|heart|lungs)\s+(is|are|looks|appears|seems)|there (is|are) (no )?(tenderness|swelling|rash|redness|congestion)|(is|are|looks|appears) (tender|swollen|congested|clear|normal|red|pale))/i
const EXAM_INSTRUCTION_RE =
  /\b(let me (see|check|examine)|open your mouth|show me|lie down|sit up|take a deep breath|breathe in)\b/i
const ADVICE_RE =
  /\b(take rest|get rest|avoid|drink|diet|fluids|steam|warm water|gargle|walk|exercise|do not|don'?t|stop|continue|monitor)\b/i
const FOLLOWUP_RE =
  /\b(come back|follow up|follow-up|review (after|in)|see me (again|after)|next visit|revisit|after (\d+|a|one|two|three) (day|days|week|weeks|month|months))\b/i
const EXPLICIT_ASSESSMENT_RE =
  /\b(?:my |the )?(?:provisional|working|clinical|probable|likely)\s+(?:assessment|diagnosis|impression)\b|\b(?:assessment|impression|diagnosis)\s*(?:is|:)/i
const MEASUREMENT_READING_RE =
  /\b(?:above|below|within|outside|over|under)\s+(?:the\s+)?(?:recommended|normal|target|expected|reference|desired)\b|\b(?:elevated|raised|high|low)\b.*\b(?:bp|blood pressure|sugar|glucose|pulse|temperature|saturation)\b|\b(?:bp|blood pressure|sugar|glucose|pulse|temperature)\b.*\b(?:elevated|raised|high|low)\b/i
const ASSESSMENT_RE =
  /\b(this (is|looks like|seems)|it (is|looks like|seems)|(?:my |the )?(?:provisional|working|clinical|probable|likely)\s+(?:assessment|diagnosis|impression)|diagnosis|most likely|probably|viral|bacterial|infection|inflammation|gastritis|migraine|allergy|allergic|sprain|strain|anemia|anaemia|uncontrolled|under control)\b/i

function firstSentence(text: string): string {
  return sentences(text)[0] || text.trim()
}

/**
 * Splits an utterance into sentences.
 *
 * The note is assembled sentence by sentence, not line by line: "Take rest and
 * drink plenty of fluids. Come back after 7 days." is one breath and two
 * different parts of the note, and classifying the whole line sent the advice
 * into the follow-up field and left "Advice given" reading "not stated".
 */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
}

function unique(values: string[]): string[] {
  return Array.from(new Set(values.map((v) => v.trim()).filter(Boolean)))
}

function formatDuration(seconds: number): string {
  if (seconds <= 0) return "not timed"
  const mins = Math.floor(seconds / 60)
  const secs = Math.round(seconds % 60)
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`
}


const SHORT_NO_RE = /^\s*(no|nope|nothing|not really|none|never|nahi|नहीं|లేదు|ledu)\b[\s.,!]*(doctor|sir|madam)?[\s.,!]*$/i
const SHORT_YES_RE = /^\s*(yes|yeah|yep|ha|haan|हाँ|avunu|అవును|a little|a bit|some|sometimes)\b/i

/**
 * Symptoms across the whole consultation, with whether the patient has them. In a conversation the doctor asks ("Any chest
 * pain?") and the patient answers ("No."): the answer decides, so a symptom the doctor merely asked about is not a complaint.
 */
function collectSymptoms(turns: TranscriptTurn[]): SymptomMention[] {
  const found = new Map<string, SymptomMention>()
  const add = (m: SymptomMention) => {
    const earlier = found.get(m.term)
    if (!earlier || (earlier.negated && !m.negated) || (earlier.negated && earlier.inferred && m.negated && !m.inferred)) found.set(m.term, m)
  }
  turns.forEach((turn, i) => {
    if (turn.speaker === "patient") {
      // a past rash after a medicine is a drug reaction (recorded as such), not a symptom the patient has today
      findSymptoms(withoutDrugReactions(turn.text)).forEach(add)
      return
    }
    if (turn.section || !/\?\s*$/.test(turn.text)) return
    const asked = turn.asks?.length ? turn.asks : symptomsNamed(turn.text)
    const answer = turns[i + 1]
    if (!asked.length || !answer || answer.speaker !== "patient") return
    if (SHORT_NO_RE.test(answer.text)) asked.forEach((term) => add({ term, negated: true, inferred: false, onset: "", saidAs: answer.text }))
    else if (SHORT_YES_RE.test(answer.text) && !findSymptoms(answer.text).length)
      asked.forEach((term) => add({ term, negated: false, inferred: false, onset: "", saidAs: `${turn.text} ${answer.text}` }))
  })
  return [...found.values()]
}

/**
 * Summarises the consultation into a clinical note.
 *
 * The patient's turns become the subjective half (complaint and history), the
 * doctor's declarative turns become the objective/assessment half, and the
 * doctor's instructional turns become the plan. Nothing becomes a medicine or a
 * test -- the plan section says where those come from instead.
 */
export function summariseConsultation(
  turns: TranscriptTurn[],
  options: { durationSeconds?: number ;patientName?: string } = {},
): ConsultationNoteSummary {
  const durationSeconds = Math.max(0, Math.round(options.durationSeconds || 0))
  const fullText = turns.map((t) => t.text).join("\n")
  const language = detectLanguage(fullText)

  const patientTurns = turns.filter((t) => t.speaker === "patient")
  const doctorTurns = turns.filter((t) => t.speaker === "doctor")
  const patientText = patientTurns.map((t) => t.text)
  const doctorText = doctorTurns.map((t) => t.text)

  // Symptoms, with whether the patient has them. A symptom that is not mentioned is treated as not present; "no chest pain" is
  // recorded as a denial and never as a complaint.
  const mentions = collectSymptoms(turns)
  const present = mentions.filter((m) => !m.negated)
  const symptoms: RecognisedSymptom[] = present.map((m) => ({
    term: m.term,
    saidAs: firstSentence(m.saidAs),
    onset: m.onset,
  }))
  const deniedSymptoms = mentions.filter((m) => m.negated && !m.inferred).map((m) => m.term)
  const symptomsToConfirm = mentions.filter((m) => m.negated && m.inferred).map((m) => m.term)

  const sectionText = (name: NoteSection) => turns.filter((t) => t.section === name).map((t) => t.text)
  const complaintSection = sectionText("complaint")
  const chiefComplaint = symptoms.length
    ? symptoms
        .slice(0, 3)
        .map((s) => (s.onset ? `${s.term} (${s.onset})` : s.term))
        .join(", ")
    : mentions.length
      ? ""
      : complaintSection.length
        ? firstSentence(complaintSection[0])
        : patientText.length
          ? firstSentence(patientText[0])
          : ""

  const historyOfPresentIllness = patientText.length
    ? patientText
        .filter((line) => !SHORT_NO_RE.test(line) && !(SHORT_YES_RE.test(line) && line.length < 25))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim()
    : ""

  // Every declarative sentence the doctor spoke, as sentences rather than lines. Turns that came from a written note already
  // know which part of the note they are, and are used as such below.
  const statements = doctorTurns
    .filter((t) => !t.section)
    .map((t) => t.text)
    .flatMap(sentences)
    .filter((part) => !/\?\s*$/.test(part))

  // Assigned in order of specificity, each section claiming its sentences before
  // the next one looks, so a sentence lands in exactly one part of the note:
  // "this looks like a viral infection" is an impression, never a finding, and
  // "come back after 7 days" is follow-up, not advice.
  const claimed = new Set<string>()

  // The doctor's own words for the assessment win ("My provisional assessment is ..."); a sentence that only reads a measurement
  // ("It is above the recommended range") is an observation about the finding, never the diagnosis.
  const assessmentSentence =
    statements.find((part) => EXPLICIT_ASSESSMENT_RE.test(part)) ||
    statements.find((part) => ASSESSMENT_RE.test(part) && !EXAM_RE.test(part) && !MEASUREMENT_READING_RE.test(part))
  const assessment = sectionText("diagnosis").join(" ") || assessmentSentence || ""
  if (assessmentSentence) claimed.add(assessmentSentence)

  const followUpSentence = statements.find((part) => FOLLOWUP_RE.test(part))
  const followUp = sectionText("followup").join(" ") || followUpSentence || ""
  if (followUpSentence) claimed.add(followUpSentence)

  const doctorObservations = unique([
    ...sectionText("exam"),
    ...statements.filter(
      (part) =>
        !claimed.has(part) &&
        (EXAM_RE.test(part) || EXAM_INSTRUCTION_RE.test(part) || MEASUREMENT_READING_RE.test(part)),
    ),
  ])
  doctorObservations.forEach((part) => claimed.add(part))

  const advice = unique([
    ...sectionText("advice"),
    ...statements.filter((part) => !claimed.has(part) && ADVICE_RE.test(part)),
  ])

  // What the PATIENT said, from the patient's own turns: a drug reaction, long-standing conditions, current medicines, age and weight.
  const patientSaid = patientText.join(" ")
  const drugReactions = findDrugReactions(patientSaid)
  const pastConditions = findPastConditions(patientSaid)
  const currentMedicines = findCurrentMedicines(patientSaid)
  const claimedAbout = findClaimedDemographics(patientSaid)

  const who = options.patientName ? options.patientName : "The patient"
  const uncertainTurns = turns.filter(
    (t) => t.basis !== "manual" && t.basis !== "label" && t.confidence < 0.5,
  ).length

  const denialText = deniedSymptoms.length || symptomsToConfirm.length ? ` Denies: ${[...deniedSymptoms, ...symptomsToConfirm].join(", ")}.` : ""
  const subjective =
    (historyOfPresentIllness
      ? `${who} reports ${chiefComplaint || "the symptoms below"}. ${historyOfPresentIllness}`
      : chiefComplaint
        ? `${who} reports ${chiefComplaint}.`
        : "Nothing recorded from the patient in this conversation.") + denialText

  const objective = doctorObservations.length
    ? doctorObservations.join(" ")
    : "No examination findings were spoken during the recording. Vitals are on the patient card."

  const assessmentText =
    assessment ||
    "Clinical impression not stated aloud — confirm on the prescription sheet."

  const planParts = [
    advice.length ? `Advice: ${advice.join(" ")}` : "",
    followUp ? `Follow-up: ${followUp}` : "",
    "Medicines and investigations are taken from the prescription sheet, not from this recording.",
  ].filter(Boolean)

  const narrative = [
    `Voice consultation${
      durationSeconds ? ` (${formatDuration(durationSeconds)}` : " ("
    }${
      durationSeconds ? ", " : ""
    }${language.primaryLanguage}), ${turns.length} exchange${
      turns.length === 1 ? "" : "s"
    }.`,
    chiefComplaint ? `${who} reports ${chiefComplaint}.` : "",
    doctorObservations.length
      ? `On examination: ${doctorObservations.join(" ")}`
      : "",
    assessment ? `Impression: ${assessment}` : "",
    advice.length ? `Advice given: ${advice.join(" ")}` : "",
    followUp ? followUp : "",
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()

  return {
    language: language.primaryLanguage,
    languageCode: language.languageCode,
    isMultiLingual: language.isMultiLingual,
    durationSeconds,
    durationFormatted: formatDuration(durationSeconds),

    turnCount: turns.length,
    doctorTurns: doctorTurns.length,
    patientTurns: patientTurns.length,
    uncertainTurns,
    patientShare: turns.length ? patientTurns.length / turns.length : 0,

    chiefComplaint,
    historyOfPresentIllness,
    deniedSymptoms,
    symptomsToConfirm,
    allergiesMentioned: unique([...sectionText("allergy"), ...drugReactions.map(describeReaction)]),
    pastHistory: unique([...sectionText("history"), ...pastConditions]),
    drugReactions,
    currentMedicines,
    claimed: claimedAbout,
    medicinesMentioned: sectionText("rx"),
    investigationsMentioned: sectionText("investigations"),
    symptoms,
    patientReported: unique(patientText.map(firstSentence)),
    doctorObservations,
    assessment,
    advice,
    followUp,

    soap: {
      subjective,
      objective,
      assessment: assessmentText,
      plan: planParts.join(" "),
    },
    narrative,
    coverage: {
      symptoms: symptoms.length > 0 || patientTurns.length > 0,
      onset:
        symptoms.some((s) => !!s.onset) ||
        ONSET_RE.test(historyOfPresentIllness),
      examination: doctorObservations.length > 0,
      advice: advice.length > 0,
      followUp: !!followUp,
    },
  }
}
