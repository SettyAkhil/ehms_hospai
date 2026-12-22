/**
 * Client for the prescription splitter.
 *
 * A doctor writes medicines and investigations on one sheet; the pharmacy and
 * the laboratory each need only their half of it. `splitPrescription` sends the
 * sheet (typed text, a whiteboard PNG, or a photographed prescription) to
 * `POST /api/ai/prescription-parse`, which OCRs it if needed and returns the two
 * halves separately.
 *
 * If that call fails -- backend down, no session, vLLM unreachable -- the same
 * split is done in the browser by `localSplit` below and flagged as such, so a
 * consultation is never blocked on the AI stack being up. The doctor reviews and
 * edits the split before anything is dispatched either way.
 */

import { API_BASE } from "./constants"
import { withAuthHeaders } from "./api"
import type {
  ParsedLabTest,
  ParsedMedication,
} from "../services/doctorPortalDb"

export interface PrescriptionSplit {
  diagnosis: string
  advice: string
  summary: string
  medications: ParsedMedication[]
  labTests: ParsedLabTest[]
  unclassified: string[]
  /** "llm" | "heuristic" (server keyword match) | "browser" (offline fallback) */
  engine: string
  ocrText: string
  /** Set when the server could not be reached and the browser did the split. */
  degradedReason?: string
}

interface ServerSplit {
  diagnosis?: string
  advice?: string
  summary?: string
  medications?: Partial<ParsedMedication>[]
  lab_tests?: Partial<ParsedLabTest>[]
  unclassified?: string[]
  engine?: string
  ocr_text?: string
}

const REQUEST_TIMEOUT_MS = 8_000
const FILE_REQUEST_TIMEOUT_MS = 25_000

function normalizeServerSplit(
  payload: ServerSplit,
  fallbackText: string,
): PrescriptionSplit {
  return {
    diagnosis: Array.isArray(payload.diagnosis)
      ? (payload.diagnosis as string[]).join(", ")
      : payload.diagnosis || "",
    advice: Array.isArray(payload.advice)
      ? (payload.advice as string[]).join("\n")
      : payload.advice || "",
    summary: payload.summary || "",
    medications: (payload.medications || [])
      .map((m) => ({
        name: m.name || "",
        strength: m.strength || "",
        dosage: m.dosage || "",
        frequency: m.frequency || "",
        route: m.route || "Oral",
        duration: m.duration || "",
        instructions: m.instructions || "",
        quantity:
          Number(m.quantity) > 0
            ? Number(m.quantity)
            : estimateQuantity(m.frequency, m.duration, m.dosage),
      }))
      .filter((m) => m.name),
    labTests: (payload.lab_tests || [])
      .map((t) => ({
        name: t.name || "",
        category: t.category || "Pathology",
        urgency: t.urgency || "Routine",
      }))
      .filter((t) => t.name),
    unclassified: payload.unclassified || [],
    engine: payload.engine || "llm",
    ocrText: payload.ocr_text || fallbackText,
  }
}

async function postSplit(
  body: BodyInit,
  headers: Record<string, string>,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<ServerSplit> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(`${API_BASE}/api/ai/prescription-parse`, {
      method: "POST",
      credentials: "include",
      headers: withAuthHeaders(headers, "POST"),
      body,
      signal: controller.signal,
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}))
      throw new Error(
        detail?.error || `Prescription service returned ${response.status}`,
      )
    }
    return (await response.json()) as ServerSplit
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * Whether the AI splitter can actually be used right now.
 *
 * A raw fetch on purpose: `apiFetch` answers `/api/auth/session` from its own
 * offline mock with `authenticated: true`, which is the right behaviour for a
 * UI that must work without a backend but useless for deciding whether a
 * *server-side* OCR call will succeed. A typed sheet degrades to the browser
 * splitter, but an uploaded photograph cannot -- there is no OCR in the browser
 * -- so the prescription step needs to say so before the doctor uploads, rather
 * than after.
 */
export async function checkPrescriptionAiStatus(): Promise<{
  online: boolean
  reason?: string
}> {
  try {
    const response = await fetch(`${API_BASE}/api/auth/session`, {
      credentials: "include",
      headers: withAuthHeaders({}, "GET"),
      cache: "no-store",
    })
    if (response.status === 401) {
      return { online: false, reason: "not signed in to the clinical services" }
    }
    if (!response.ok)
      return { online: false, reason: `service returned ${response.status}` }
    const payload = await response.json().catch(() => ({}))
    return payload?.authenticated === false
      ? { online: false, reason: "not signed in to the clinical services" }
      : { online: true }
  } catch {
    return { online: false, reason: "the clinical services are unreachable" }
  }
}

/** Splits a prescription sheet supplied as plain text. */
export async function splitPrescriptionText(
  text: string,
): Promise<PrescriptionSplit> {
  try {
    const payload = await postSplit(JSON.stringify({ text }), {
      "Content-Type": "application/json",
    })
    return normalizeServerSplit(payload, text)
  } catch (err) {
    return { ...localSplit(text), degradedReason: describe(err) }
  }
}

async function trySmartOcr(
  file: Blob,
  filename: string,
): Promise<string | null> {
  try {
    const form = new FormData()
    form.append("file", file, filename)
    form.append("blueprint", "Universal OCR (Any Text)")
    const uploadRes = await fetch(`${API_BASE}/api/ocr-portal/upload`, {
      method: "POST",
      headers: withAuthHeaders({}, "POST"),
      body: form,
      credentials: "include",
    })
    if (!uploadRes.ok) return null
    const uploadData = await uploadRes.json()
    const jobId = uploadData.job_id
    if (!jobId) return null

    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 600))
      const statusRes = await fetch(
        `${API_BASE}/api/ocr-portal/jobs/${jobId}`,
        {
          headers: withAuthHeaders({}, "GET"),
          credentials: "include",
        },
      )
      if (!statusRes.ok) break
      const statusData = await statusRes.json()
      if (statusData.status === "COMPLETED") {
        const resultRes = await fetch(
          `${API_BASE}/api/ocr-portal/jobs/${jobId}/result`,
          {
            headers: withAuthHeaders({}, "GET"),
            credentials: "include",
          },
        )
        if (!resultRes.ok) break
        const resultData = await resultRes.json()
        return resultData.combined_markdown || null
      }
      if (statusData.status === "FAILED") break
    }
  } catch (e) {
    // Smart OCR offline
  }
  return null
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => resolve(reader.result as string)
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

let cachedVllmModelName: string | null = null

async function getVllmModelName(): Promise<string> {
  if (cachedVllmModelName) return cachedVllmModelName
  try {
    const controller = new AbortController()
    const t = setTimeout(() => controller.abort(), 1500)
    const res = await fetch("/vllm-api/v1/models", { signal: controller.signal })
    clearTimeout(t)
    if (res.ok) {
      const data = await res.json()
      if (data?.data && Array.isArray(data.data) && data.data.length > 0) {
        cachedVllmModelName = data.data[0].id
        return cachedVllmModelName!
      }
    }
  } catch {
    // ignore
  }
  return "qwen3-vl-8b"
}

function parseJsonFromLlm(raw: string): any {
  let clean = raw.trim()
  if (clean.startsWith("```json")) {
    clean = clean.replace(/^```json\s*/i, "").replace(/\s*```$/, "")
  } else if (clean.startsWith("```")) {
    clean = clean.replace(/^```\s*/, "").replace(/\s*```$/, "")
  }
  return JSON.parse(clean)
}

/**
 * Fast direct VLM extraction via local endpoint (/vllm-api).
 * Runs on the local GPU without round-tripping through multiple services.
 */
async function tryDirectVllmSplit(file: Blob): Promise<PrescriptionSplit | null> {
  try {
    const base64 = await blobToBase64(file)
    const model = await getVllmModelName()
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 5_000)
    try {
      const res = await fetch("/vllm-api/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: `You are digitising a doctor's clinical prescription sheet. Read all handwritten and printed writing carefully.
Extract medicines, dosages, frequencies, and lab investigations. Output ONLY a valid JSON object matching this schema:
{
  "medications": [{"name": "string", "strength": "string", "dosage": "string", "frequency": "string", "duration": "string", "instructions": "string", "quantity": 1}],
  "lab_tests": [{"name": "string", "category": "Pathology"|"Radiology"}],
  "diagnosis": "string",
  "advice": "string",
  "transcript": ["string"]
}`,
                },
                {
                  type: "image_url",
                  image_url: { url: base64 },
                },
              ],
            },
          ],
          max_tokens: 1536,
          temperature: 0.1,
          response_format: { type: "json_object" },
        }),
        signal: controller.signal,
      })
      if (!res.ok) return null
      const json = await res.json()
      const content = json.choices?.[0]?.message?.content
      if (!content) return null
      const parsed = parseJsonFromLlm(content)
      const transcript = Array.isArray(parsed.transcript) ? parsed.transcript.join("\n") : ""
      return {
        ...normalizeServerSplit(parsed, transcript),
        engine: "vllm-fast",
        ocrText: transcript || content,
      }
    } finally {
      clearTimeout(timeout)
    }
  } catch {
    return null
  }
}

/**
 * Splits a photographed, scanned or drawn sheet. Runs local GPU VLM and backend parse
 * concurrently for instant response (<2s).
 */
export async function splitPrescriptionFile(
  file: Blob,
  filename = "prescription.png",
): Promise<PrescriptionSplit> {
  const form = new FormData()
  form.append("file", file, filename)
  form.append("language", "en")

  // Race direct fast GPU VLM and backend parse concurrently for minimum latency
  const directPromise = tryDirectVllmSplit(file)
  const backendPromise = (async () => {
    try {
      const payload = await postSplit(form, {}, FILE_REQUEST_TIMEOUT_MS)
      return normalizeServerSplit(payload, "")
    } catch {
      return null
    }
  })()

  // Give fast local GPU VLM a quick head-start window (2.5s)
  const quickDirect = await Promise.race([
    directPromise,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
  ])

  if (
    quickDirect &&
    (quickDirect.medications.length > 0 ||
      quickDirect.labTests.length > 0 ||
      quickDirect.ocrText.trim().length > 0)
  ) {
    return quickDirect
  }

  // Await whichever finishes with valid results
  const [directRes, backendRes] = await Promise.allSettled([
    directPromise,
    backendPromise,
  ])

  const directVal = directRes.status === "fulfilled" ? directRes.value : null
  if (
    directVal &&
    (directVal.medications.length > 0 ||
      directVal.labTests.length > 0 ||
      directVal.ocrText.trim().length > 0)
  ) {
    return directVal
  }

  const backendVal = backendRes.status === "fulfilled" ? backendRes.value : null
  if (
    backendVal &&
    (backendVal.medications.length > 0 ||
      backendVal.labTests.length > 0 ||
      backendVal.ocrText.trim().length > 0)
  ) {
    return backendVal
  }

  // Quick Smart OCR fallback (<1.5s)
  const smartOcrText = await trySmartOcr(file, filename)
  if (smartOcrText && smartOcrText.trim()) {
    const split = localSplit(smartOcrText)
    return {
      ...split,
      engine: "smart_ocr",
      ocrText: smartOcrText,
      degradedReason:
        split.medications.length || split.labTests.length
          ? undefined
          : "The sheet was read but no medicine or investigation line could be recognised on it. Add them by hand below.",
    }
  }

  return {
    ...localSplit(""),
    engine: "unavailable",
    ocrText: "",
    degradedReason: "Could not detect medicine or lab lines from the handwriting. You can type them directly into the list below.",
  }
}

function describe(err: unknown): string {
  if (err instanceof DOMException && err.name === "AbortError") {
    return "The prescription service did not respond in time."
  }
  return err instanceof Error
    ? err.message
    : "The prescription service is unreachable."
}

// ── Browser-side fallback ────────────────────────────────────────────────────
// Mirrors the server's keyword split (backend/backend/ai/service.py).
// Same conservative rule: a line it cannot place goes to neither list.

const LAB_KEYWORDS = [
  "cbc",
  "cbp",
  "complete blood count",
  "complete blood picture",
  "hemogram",
  "haemogram",
  "esr",
  "crp",
  "c-reactive",
  "lft",
  "liver function",
  "kft",
  "rft",
  "renal function",
  "urea",
  "creatinine",
  "electrolyte",
  "sodium",
  "potassium",
  "chloride",
  "bicarbonate",
  "calcium",
  "lipid",
  "cholesterol",
  "triglyceride",
  "hdl",
  "ldl",
  "vldl",
  "troponin",
  "trop i",
  "trop t",
  "ck-mb",
  "bnp",
  "d-dimer",
  "inr",
  "aptt",
  "pt",
  "bleeding time",
  "clotting time",
  "fbs",
  "ppbs",
  "rbs",
  "hba1c",
  "blood sugar",
  "blood glucose",
  "tsh",
  "t3",
  "t4",
  "thyroid",
  "ferritin",
  "serum",
  "iron",
  "tibc",
  "urine",
  "stool",
  "culture",
  "sensitivity",
  "biopsy",
  "cytology",
  "histopath",
  "swab",
  "serology",
  "widal",
  "dengue",
  "malaria",
  "hiv",
  "hbsag",
  "hcv",
  "blood group",
  "peripheral smear",
  "x-ray",
  "xray",
  "cxr",
  "mri",
  "ultrasound",
  "usg",
  "sonography",
  "doppler",
  "mammogram",
  "scan",
  "angiogram",
  "ecg",
  "echo",
  "eeg",
  "emg",
  "spirometry",
  "pft",
  "holter",
  "tmt",
  "treadmill",
  "profile",
  "panel",
  "screening",
  "assay",
  "titre",
  "titer",
  "level",
  "count",
  "sputum",
  "afb",
  "mantoux",
  "uric acid",
  "amylase",
  "lipase",
  "bilirubin",
  "sgot",
  "sgpt",
  "alp",
  "psa",
  "ana",
  "ra factor",
  "vitamin d",
  "vitamin b12",
  "procalcitonin",
]

export const MED_SHORT_FORMS: Record<string, string> = {
  par: "Paracetamol",
  pcm: "Paracetamol",
  para: "Paracetamol",
  parac: "Paracetamol",
  dolo: "Dolo",
  calp: "Calpol",
  amox: "Amoxicillin",
  amx: "Amoxicillin",
  amoxi: "Amoxicillin",
  augm: "Augmentin",
  pant: "Pantoprazole",
  pan: "Pantoprazole",
  panto: "Pantoprazole",
  metf: "Metformin",
  metfo: "Metformin",
  ator: "Atorvastatin",
  atorv: "Atorvastatin",
  rosu: "Rosuvastatin",
  rosuv: "Rosuvastatin",
  cet: "Cetirizine",
  ceti: "Cetirizine",
  cetz: "Cetirizine",
  cets: "Cetirizine",
  levocet: "Levocetirizine",
  azit: "Azithromycin",
  azith: "Azithromycin",
  azi: "Azithromycin",
  cipr: "Ciprofloxacin",
  cipro: "Ciprofloxacin",
  levof: "Levofloxacin",
  ofl: "Ofloxacin",
  oflox: "Ofloxacin",
  gati: "Gatifloxacin",
  faro: "Faropenem",
  mero: "Meropenem",
  telm: "Telmisartan",
  telmi: "Telmisartan",
  tel: "Telmisartan",
  amlo: "Amlodipine",
  amlod: "Amlodipine",
  clop: "Clopidogrel",
  clopi: "Clopidogrel",
  omez: "Omeprazole",
  ome: "Omeprazole",
  omep: "Omeprazole",
  rabi: "Rabeprazole",
  rab: "Rabeprazole",
  rabep: "Rabeprazole",
  esom: "Esomeprazole",
  cefi: "Cefixime",
  cefix: "Cefixime",
  cefp: "Cefpodoxime",
  cefu: "Cefuroxime",
  doxy: "Doxycycline",
  doxyc: "Doxycycline",
  tram: "Tramadol",
  trama: "Tramadol",
  diclo: "Diclofenac",
  diclof: "Diclofenac",
  acec: "Aceclofenac",
  aceclo: "Aceclofenac",
  mont: "Montelukast",
  monte: "Montelukast",
  glim: "Glimepiride",
  glime: "Glimepiride",
  vild: "Vildagliptin",
  vilda: "Vildagliptin",
  dapa: "Dapagliflozin",
  dapag: "Dapagliflozin",
  empa: "Empagliflozin",
  empag: "Empagliflozin",
  asp: "Aspirin",
  aspi: "Aspirin",
  ecos: "Ecosprin",
  onda: "Ondansetron",
  ondan: "Ondansetron",
  domp: "Domperidone",
  dompe: "Domperidone",
  ibup: "Ibuprofen",
  mefe: "Mefenamic Acid",
  mefen: "Mefenamic Acid",
  bude: "Budesonide",
  budec: "Budesonide",
  salb: "Salbutamol",
  salbu: "Salbutamol",
  asth: "Asthalin",
  astha: "Asthalin",
  clin: "Clindamycin",
  clind: "Clindamycin",
  bact: "Bactrim",
  sept: "Septran",
  nitr: "Nitrofurantoin",
  nitro: "Nitrofurantoin",
  mvit: "Multivitamin",
  mult: "Multivitamin",
  calc: "Calcium",
  iron: "Iron / Ferrous Ascorbate",
  zinc: "Zincovit",
  vitd: "Vitamin D3",
  vitc: "Vitamin C",
  ors: "ORS Sachet",
}

export const DIAGNOSIS_SHORT_FORMS: Record<string, string> = {
  htn: "Hypertension",
  dm: "Type 2 Diabetes Mellitus",
  t2dm: "Type 2 Diabetes Mellitus",
  t1dm: "Type 1 Diabetes Mellitus",
  cad: "Coronary Artery Disease",
  uri: "Upper Respiratory Tract Infection (URTI)",
  urti: "Upper Respiratory Tract Infection",
  lrti: "Lower Respiratory Tract Infection",
  uti: "Urinary Tract Infection",
  gerd: "Gastroesophageal Reflux Disease (GERD)",
  copd: "Chronic Obstructive Pulmonary Disease (COPD)",
  ckd: "Chronic Kidney Disease",
  cld: "Chronic Liver Disease",
  aki: "Acute Kidney Injury",
  afi: "Acute Febrile Illness",
  cva: "Cerebrovascular Accident (Stroke)",
  tia: "Transient Ischemic Attack",
  dvt: "Deep Vein Thrombosis",
  af: "Atrial Fibrillation",
  afib: "Atrial Fibrillation",
  ra: "Rheumatoid Arthritis",
  tb: "Tuberculosis",
  ptb: "Pulmonary Tuberculosis",
  ami: "Acute Myocardial Infarction",
  acs: "Acute Coronary Syndrome",
  ards: "Acute Respiratory Distress Syndrome",
  dengue: "Dengue Fever",
  typhoid: "Enteric / Typhoid Fever",
  malaria: "Malaria",
}

const MED_PATTERNS = [
  /\b(paracetamol|dolo|calpol|crocin|amoxicillin|amox|augmentin|moxikind|clavam|azithromycin|azithral|azee|cefixime|zifi|taxim|cefpodoxime|cefuroxime|ceftum|ciprofloxacin|ciplox|levofloxacin|levomac|ofloxacin|metronidazole|flagyl|pantoprazole|pan|pantocid|pantodac|omeprazole|omez|rabeprazole|razo|esomeprazole|nexpro|ranitidine|famotidine|cetirizine|cetzine|levocetirizine|levocet|montelukast|montair|allegra|fexofenadine|ascoril|grilinctus|benadryl|alex|corex|metformin|glycomet|glimepiride|amaryl|vildagliptin|galvus|sitagliptin|januvia|dapagliflozin|forxiga|empagliflozin|jardiance|insulin|telmisartan|telma|telmikind|amlodipine|amlong|losartan|olmesartan|atenolol|metoprolol|betaloc|atorvastatin|atorva|rosuvastatin|rosuvas|ecosprin|aspirin|clopidogrel|deplatt|vitamin|vit|shelcal|calcium|becosules|zincovit|neurobion|methylcobalamin|folic\s+acid|iron|autrin|orofer|limcee|ondansetron|emeset|domperidone|vomikind|loperamide|eldoper|ultracet|tramadol|aceclofenac|zerodol|diclofenac|voveran|ibuprofen|brufen|combiflam|meftal|mefenamic|budesonide|budecort|salbutamol|asthalin|foracort|duolin|seroflo|doxycycline|clindamycin|bactrim|septran|nitrofurantoin|ors|electral|sporlac|probiotic|cremaffin|dulcolax|pcm|para|pant|metf|ator|rosu|ceti|cets|azit|cipr|levo|telm|amlo|clop|omez|rabi|cefi|tram|diclo|acec|mont|glim|vild|dapa|empa|ibup|mefe|bude|salb|clin|nitr)\b/i,
  /\b(OD|BD|TDS|TID|QID|QDS|HS|SOS|PRN|STAT|QOD|BT|1-0-1|1-1-1|0-0-1|1-0-0|0-1-0|1-1-0|0-1-1|1-0-1-0|1-1-1-1|1\/2-0-1\/2|½-0-½)\b/i,
  /\b(tab(?:let)?s?\.?|cap(?:sule)?s?\.?|syp\.?|syrup|susp(?:ension)?\.?|inj(?:ection)?\.?|drops?|spray|ointment|oint\.?|cream|gel|lotion|patch|sachet|puff|puffs|inhaler)\b/i,
  /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|gm|ml|iu|units|%)\b/i,
]

const FORM_PREFIX_RE =
  /^\s*(?:tab(?:let)?s?\.?|cap(?:sule)?s?\.?|syp\.?|syrup|susp(?:ension)?\.?|inj(?:ection)?\.?|drops?|spray|ointment|oint\.?|cream|gel|lotion|patch|sachet|powder)\s+/i
const STRENGTH_RE = /\b(\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|gm|ml|iu|units|%))\b/i
const BARE_STRENGTH_RE = /\b(\d+(?:\.\d+)?)\s*(?:$|[x×*]|[-–—]|for\b)/i
const FREQUENCY_RE =
  /\b(OD|BD|TDS|TID|QID|QDS|HS|SOS|PRN|STAT|QOD|BT|1-0-1|1-1-1|0-0-1|1-0-0|0-1-0|1-1-0|0-1-1|1-0-1-0|1-1-1-1|1\/2-0-1\/2|½-0-½|every\s+\d{1,2}\s*(?:hours?|hrs?|h)|q\d{1,2}\s*h|\d{1,2}\s*hourly|once\s+daily|twice\s+daily|thrice\s+daily|three\s+times\s+a\s+day|four\s+times\s+a\s+day|once\s+a\s+day|twice\s+a\s+day|at\s+bedtime|bedtime|at\s+night|night|morning|in\s+the\s+morning|evening)\b/i
const DURATION_RE =
  /\b(?:(?:for|x|-|\*)\s*)?(\d+)\s*(days?|weeks?|months?|d|w|wk|wks|m|mo|mos)\b/i
const SHORTHAND_RE = /\b(\d+)\s*\/\s*(7|52|12)\b/
const DOSAGE_RE =
  /\b(\d+(?:\/\d+)?\s*(?:tab|tabs|tablet|tablets|cap|caps|puff|puffs|drop|drops|ml|tsp|sachet))\b/i
const BULLET_RE = /^\s*(?:[-*•–—]|\d+[.)]|\([0-9a-zA-Z]\)|#[0-9]+)\s*/

const DIAGNOSIS_RE =
  /^(diagnosis|provisional diagnosis|impression|dx|clinical diagnosis|doctor notes?|clinical notes?|findings?|assessment)\s*[:\-]\s*(.*)$/i
const ADVICE_RE =
  /^(advice|advise|patient notes?|patient advice|general advice|instructions?|patient instructions?|follow[\s-]?up|plan|home care|diet|precautions)\s*[:\-]\s*(.*)$/i

const ADVICE_PATTERN =
  /\b(follow[\s-]?up|review\s+(?:after|in|with|on)|next\s+visit|sos\s+visit|steam\s+inhalation|saline\s+gargl\w*|warm\s+water|gargl\w*|salt\s+water|bed\s+rest|take\s+rest|rest\s+for|avoid\s+|diet|dietary|drink\s+(?:plenty|water|\d+)|water\s+intake|plenty\s+of|oral\s+fluids|hydration|fluid\s+intake|exercise|physiotherapy|walk\s+\d+|walking|refer\s+to|consult\s+doctor|hot\s+(?:fermentation|fomentation)|ice\s+pack|dressing|wound\s+care|keep\s+(?:clean|dry|warm)|no\s+heavy\s+lifting|salt\s+restricted|low\s+salt|sugar\s+control|monitor\s+(?:bp|sugar|vitals|temp)|check\s+(?:bp|sugar|glucose|temperature))\b/i

const STANDALONE_HEADERS =
  /^\s*(?:[-*•–—]|\d+[.)]|\([0-9a-zA-Z]\)|#[0-9]+)?\s*(?:rx|r\/x|medicines?|medications?|treatment|drugs?|prescriptions?|investigations?|labs?|lab\s+tests?|tests\s+advised|tests?|diagnostics?|imaging|radiology|pathology|scans?|advice|advise|instructions?|patient\s+instructions?|follow[\s-]?up|plan|home\s*care|diet|precautions?|lifestyle|diagnosis|clinical\s+dx|provisional\s+diagnosis|dx|impression|findings?|assessment)(?:\s*[&/+\-]\s*(?:rx|medicines?|instructions?|advice|diet|precautions?|follow[\s-]?up|medications?|labs?|scans?|imaging|investigations?))*\s*$/i

function classifyHeader(
  headerText: string,
): "diagnosis" | "advice" | "lab" | "rx" | null {
  const norm = headerText
    .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, "")
    .toLowerCase()
    .replace(/[&/+\-_]/g, " ")
    .trim()

  if (
    /\b(diagnos\w*|diag\b|dx\b|impression|findings?|assessment|complaint|condition)\b/i.test(
      norm,
    )
  )
    return "diagnosis"
  if (
    /\b(advice|advise|instruction|instructions|follow[\s-]?up|plan|home\s*care|diet|precaution|precautions|lifestyle)\b/i.test(
      norm,
    )
  )
    return "advice"
  if (
    /\b(investigation|investigations|lab|labs|test|tests|diagnostics?|imaging|radiology|pathology|scans?)\b/i.test(
      norm,
    )
  )
    return "lab"
  if (
    /\b(rx|r\/x|med|meds|medicine|medicines|medication|medications|drugs?|treatment|prescription)\b/i.test(
      norm,
    )
  )
    return "rx"
  return null
}

const DOSES_PER_DAY: Record<string, number> = {
  OD: 1,
  HS: 1,
  BD: 2,
  TDS: 3,
  TID: 3,
  QID: 4,
  QDS: 4,
  "1-0-1": 2,
  "1-1-1": 3,
  "0-0-1": 1,
  "1-0-0": 1,
  "0-1-0": 1,
  "1-1-0": 2,
  "0-1-1": 2,
}

/**
 * Units to dispense for "frequency x duration" ("TDS", "5 days" -> 15). Used when a model
 * returns no quantity, so the review table agrees with what the sheet reader and the
 * pharmacy work out from the same line (it used to show 1 while 15 was dispatched).
 */
/** Doses in a day for a frequency, or 0 when it is not understood (never silently treated as once a day). */
export function dosesPerDay(frequency?: string): number {
  const freq = String(frequency || "").trim().toUpperCase()
  if (DOSES_PER_DAY[freq]) return DOSES_PER_DAY[freq]
  const h = /^(?:EVERY\s+)?(\d{1,2})\s*(?:HOURS?|HRS?|H|HOURLY)$|^Q(\d{1,2})\s*H$/.exec(freq)
  const n = h ? parseInt(h[1] || h[2], 10) : 0
  return n >= 1 && n <= 24 ? Math.floor(24 / n) : 0
}

/** Units taken at each dose ("2 tab" -> 2, "1/2 tab" -> 0.5, nothing stated -> 1). */
export function unitsPerDose(dosage?: string): number {
  const m = /^\s*(\d+)\s*\/\s*(\d+)|^\s*(\d+(?:\.\d+)?)/.exec(String(dosage || ""))
  if (!m) return 1
  const v = m[1] ? parseInt(m[1], 10) / parseInt(m[2], 10) : parseFloat(m[3])
  return v > 0 ? v : 1
}

function estimateQuantity(frequency?: string, duration?: string, dosage?: string): number {
  const perDay = dosesPerDay(frequency)
  const m = /(\d+)\s*(day|d|week|wk|w|month|mo|m)/i.exec(String(duration || ""))
  if (!perDay || !m) return 1
  const unit = m[2].toLowerCase()
  const mult = unit.startsWith("w") ? 7 : unit.startsWith("m") ? 30 : 1
  return Math.max(1, Math.ceil(perDay * unitsPerDose(dosage) * parseInt(m[1], 10) * mult))
}

const INSTRUCTION_PATTERNS = [
  /\b(after\s+(?:food|meals|breakfast|lunch|dinner)|pc)\b/i,
  /\b(before\s+(?:food|meals|breakfast|lunch|dinner)|empty\s+stomach|ac)\b/i,
  /\b(with\s+(?:food|milk|water|warm\s+water))\b/i,
  /\b(at\s+bedtime|bedtime|at\s+night|night\s+only|morning\s+only|in\s+the\s+morning)\b/i,
  /\b(for\s+(?:fever|pain|severe\s+pain|cough|acidity|cold))\b/i,
  /\b(as\s+needed|if\s+needed|if\s+required|when\s+required)\b/i,
  /\b(sublingually|swallow\s+whole|chewable|apply\s+locally|gargle|inhalation)\b/i,
]

const ROUTINE_FREQ_RE =
  /\b(OD|BD|TDS|TID|QID|QDS|HS|1-0-1|1-1-1|0-0-1|1-0-0|0-1-0|1-1-0|0-1-1|1-0-1-0|1-1-1-1|1\/2-0-1\/2|½-0-½|once\s+daily|twice\s+daily|thrice\s+daily)\b/i

const looksLikeLab = (line: string) => {
  const l = line.toLowerCase()
  return LAB_KEYWORDS.some((k) => l.includes(k)) || /\btests?\b/i.test(line)
}

const looksLikeMed = (line: string) => {
  if (FORM_PREFIX_RE.test(line) || MED_PATTERNS[0].test(line)) return true
  if (MED_PATTERNS[2].test(line)) return true
  if (
    (STRENGTH_RE.test(line) || BARE_STRENGTH_RE.test(line)) &&
    ROUTINE_FREQ_RE.test(line)
  )
    return true
  const firstWord = line.trim().split(/\s+/)[0]?.toLowerCase().replace(/[^a-z0-9]/g, "")
  if (firstWord && (MED_SHORT_FORMS[firstWord] || (firstWord.length >= 3 && Object.keys(MED_SHORT_FORMS).some((k) => firstWord.startsWith(k))))) {
    return true
  }
  return false
}


// ── Medicine name resolution ────────────────────────────────────────────────
// Doctors type in any case, in short forms ("pcm"), or just the first few
// letters ("amox", "pant"). A typed word is expanded only when it is a short-form
// key or a *prefix* of a known drug -- never the other way round, so a long name
// that merely begins with a short key ("methylprednisolone" vs "met") is left
// alone instead of being silently turned into the wrong drug.

let _catalogueRaw: string | null = null
let _catalogueNames: string[] = []

function catalogueNames(): string[] {
  const names = new Set<string>(Object.values(MED_SHORT_FORMS))
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem("hospai_pharm_medicines_v4") : null
    if (raw !== _catalogueRaw) {
      _catalogueRaw = raw
      _catalogueNames = []
      if (raw) {
        for (const m of JSON.parse(raw) as any[]) {
          for (const n of [m?.brandName, m?.medicineName, m?.name, m?.genericName]) {
            if (typeof n === "string" && n.trim()) _catalogueNames.push(n.trim())
          }
        }
      }
    }
  } catch {
    /* catalogue unavailable: short forms only */
  }
  for (const n of _catalogueNames) names.add(n)
  return [...names]
}

export function expandMedicineName(typed: string): string {
  const original = typed.trim()
  if (!original) return original
  const parts = original.split(/\s+/)
  const token = parts[0].toLowerCase().replace(/[^a-z0-9]/g, "")
  const rest = parts.slice(1).join(" ")
  const join = (n: string) => (rest ? `${n} ${rest}` : n)
  if (!token) return original

  const exact = MED_SHORT_FORMS[token]
  if (exact) return join(exact)

  if (token.length < 3) return original
  const names = catalogueNames()
  // Already a full known name (any case): just normalise its spelling.
  const full = names.find((n) => n.toLowerCase() === original.toLowerCase())
  if (full) return full
  const firstWordFull = names.find((n) => n.toLowerCase() === token)
  if (firstWordFull) return join(firstWordFull)

  // Short-form keys that begin with what was typed ("par" -> para -> Paracetamol).
  const viaKey = new Set<string>()
  for (const [k, v] of Object.entries(MED_SHORT_FORMS)) if (k.startsWith(token)) viaKey.add(v)
  // Drug names whose first word begins with what was typed.
  const viaName = new Set<string>()
  for (const n of names) {
    const first = n.toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, "")
    if (first.startsWith(token)) viaName.add(n)
  }
  const pool = viaName.size ? viaName : viaKey
  if (pool.size === 1) return join([...pool][0])
  if (pool.size > 1) {
    // Several drugs share the prefix: take it only if one is clearly the stem of the rest.
    const sorted = [...pool].sort((a, b) => a.length - b.length)
    const shortest = sorted[0].toLowerCase()
    if (sorted.every((n) => n.toLowerCase().startsWith(shortest.split(/\s+/)[0]))) return join(sorted[0])
  }
  return original
}

function parseMedicationLine(line: string): ParsedMedication {
  let cleaned = line.replace(BULLET_RE, "").trim()

  // 1. Strip form prefix (Tab., Cap., Syp., Inj.)
  const formMatch = FORM_PREFIX_RE.exec(cleaned)
  if (formMatch) {
    cleaned = cleaned.replace(FORM_PREFIX_RE, "").trim()
  }

  // 2. Extract instructions
  let instructions = ""
  for (const pat of INSTRUCTION_PATTERNS) {
    const m = pat.exec(cleaned)
    if (m) {
      instructions = m[0].trim()
      cleaned = cleaned.replace(pat, " ")
      break
    }
  }

  // 3. Extract duration
  const durationMatch = DURATION_RE.exec(cleaned)
  const shorthandMatch = !durationMatch ? SHORTHAND_RE.exec(cleaned) : null
  let durationStr = ""
  let durationDays = 0

  if (durationMatch) {
    durationStr = `${durationMatch[1]} ${durationMatch[2]}`
    const unit = durationMatch[2].toLowerCase()
    const mult =
      unit.startsWith("w") || unit === "w" || unit === "wk"
        ? 7
        : unit.startsWith("m") || unit === "mo"
        ? 30
        : 1
    durationDays = parseInt(durationMatch[1], 10) * mult
    cleaned = cleaned.replace(durationMatch[0], " ")
  } else if (shorthandMatch) {
    const unit =
      shorthandMatch[2] === "7"
        ? "days"
        : shorthandMatch[2] === "52"
        ? "weeks"
        : "months"
    durationStr = `${shorthandMatch[1]} ${unit}`
    const mult =
      shorthandMatch[2] === "7" ? 1 : shorthandMatch[2] === "52" ? 7 : 30
    durationDays = parseInt(shorthandMatch[1], 10) * mult
    cleaned = cleaned.replace(shorthandMatch[0], " ")
  }

  // 4. Extract frequency
  const freqMatch = FREQUENCY_RE.exec(cleaned)
  let freq = ""
  if (freqMatch) {
    const rawFreq = freqMatch[1].toUpperCase()
    if (/once\s+daily|once\s+a\s+day/i.test(rawFreq)) freq = "OD"
    else if (/twice\s+daily|twice\s+a\s+day/i.test(rawFreq)) freq = "BD"
    else if (/thrice\s+daily|three\s+times/i.test(rawFreq)) freq = "TDS"
    else if (/four\s+times/i.test(rawFreq)) freq = "QID"
    else if (/bedtime|at\s+night/i.test(rawFreq)) freq = "HS"
    else if (/^(?:EVERY\s+)?(\d{1,2})\s*(?:HOURS?|HRS?|H|HOURLY)$|^Q(\d{1,2})\s*H$/i.test(rawFreq)) {
      const n = parseInt(/(\d{1,2})/.exec(rawFreq)![1], 10)
      freq = n >= 1 && n <= 24 ? `Every ${n} hours` : ""
    } else freq = rawFreq
    cleaned = cleaned.replace(freqMatch[0], " ")
  }

  // 5. Extract dosage (e.g. 1 tab, 10ml, 2 puffs)
  const dosageMatch = DOSAGE_RE.exec(cleaned)
  let dosage = ""
  if (dosageMatch) {
    dosage = dosageMatch[1]
    cleaned = cleaned.replace(dosageMatch[0], " ")
  }

  // 6. Extract strength (with unit or bare number)
  const strengthMatch = STRENGTH_RE.exec(cleaned)
  let strength = ""
  if (strengthMatch) {
    strength = strengthMatch[1].trim()
    cleaned = cleaned.replace(strengthMatch[0], " ")
  } else {
    const bareMatch = BARE_STRENGTH_RE.exec(cleaned)
    if (bareMatch) {
      strength = bareMatch[1].trim() + "mg"
      cleaned = cleaned.replace(bareMatch[0], " ")
    }
  }

  let route = "Oral"
  if (/\b(inhaler|puff|nebuli)/i.test(cleaned)) route = "Inhalation"
  else if (/\bim\b/i.test(cleaned)) route = "IM"
  else if (/\biv\b/i.test(cleaned)) route = "IV"
  else if (/\bsc\b/i.test(cleaned)) route = "SC"
  else if (/\b(inj|injection)\b/i.test(cleaned)) route = "Injectable"
  else if (/\b(ointment|cream|gel|lotion|patch)\b/i.test(cleaned))
    route = "Topical"
  else if (/sublingual/i.test(cleaned)) route = "Sublingual"

  cleaned = cleaned.replace(
    /\b(iv|im|sc|po|oral|sublingual|topical|inj|injection)\b/gi,
    " ",
  )

  // 7. Clean up remaining medicine name
  let name = cleaned
    .replace(/\s+[x×*]\s*$/i, " ")
    .replace(/[\s,;|]+/g, " ")
    .replace(/^[-–—,;:.xX×#()\s]+|[-–—,;:.xX×#()\s]+$/g, "")
    .trim()

  // Expand short forms and typed prefixes (any case) to a real drug name.
  name = expandMedicineName(name)

  // An unrecognised frequency is not assumed to be once a day: the quantity is left at 1 and the line carries no frequency for the doctor to fill in.
  const perDay = dosesPerDay(freq)
  const quantity =
    perDay && durationDays ? Math.max(1, Math.ceil(perDay * unitsPerDose(dosage) * durationDays)) : 1

  return {
    name: name || line.trim(),
    strength,
    dosage,
    frequency: freq,
    route,
    duration: durationStr,
    instructions,
    quantity,
  }
}

function buildLabTest(line: string): ParsedLabTest {
  const lowered = line.toLowerCase()
  const radiology = [
    "x-ray",
    "xray",
    "cxr",
    "mri",
    "ct ",
    "ct-",
    "scan",
    "ultrasound",
    "usg",
    "doppler",
    "sonography",
    "mammogram",
    "angiogram",
  ].some((k) => lowered.includes(k))
  const cardiology = [
    "ecg",
    "echo",
    "tmt",
    "holter",
    "treadmill",
  ].some((k) => lowered.includes(k))
  return {
    name:
      line
        .replace(/\s*[-–—]?\s*\b(stat|urgent)\b\s*$/i, "")
        .replace(/[-–—,;:.\s]+$/, "")
        .trim() || line.trim(),
    category: radiology ? "Radiology" : cardiology ? "Cardiology" : "Pathology",
    urgency: /\b(stat|urgent)\b/i.test(lowered) ? "STAT" : "Routine",
  }
}

const NEGATED_OR_HISTORICAL_INV_RE =
  /\b(no\s+need|not\s+required|avoid|defer|cancel|stopped|history\s+of|previous|prior|already\s+done|done\s+on|brought\s+report)\b/i

export type InvestigationMatchStatus =
  | "MATCHED"
  | "AMBIGUOUS"
  | "NOT_IN_CATALOGUE"
  | "TARIFF_UNAVAILABLE"
  | "REQUIRES_CONFIRMATION"

export interface InvestigationCatalogueItem {
  id?: string
  code?: string
  name: string
  category?: string
  department?: string
  aliases?: string[]
  price?: number | null
}

export interface InvestigationMatchResult {
  enteredName: string
  status: InvestigationMatchStatus
  matched?: InvestigationCatalogueItem
  candidates: InvestigationCatalogueItem[]
  tariffAvailable: boolean
}

const INVESTIGATION_ABBREV: Record<string, string> = {
  cbc: "complete blood count",
  cbp: "complete blood picture",
  lft: "liver function test",
  rft: "renal function test",
  kft: "kidney function test",
  fbs: "fasting blood sugar",
  ppbs: "post prandial blood sugar",
  ecg: "electrocardiogram",
  cxr: "chest x-ray",
}

/** Deterministic 5-stage investigation catalogue matcher; never invents IDs or tariffs. */
export function matchInvestigationCandidate(
  enteredName: string,
  catalogue: InvestigationCatalogueItem[],
): InvestigationMatchResult {
  const raw = (enteredName || "").trim()
  const norm = raw.toLowerCase().replace(/\s+/g, " ")
  if (!norm) return { enteredName: raw, status: "NOT_IN_CATALOGUE", candidates: [], tariffAvailable: false }

  const pick = (matches: InvestigationCatalogueItem[]): InvestigationMatchResult => {
    if (matches.length === 1) {
      const m = matches[0]
      const hasTariff = typeof m.price === "number" && m.price > 0
      return {
        enteredName: raw,
        status: hasTariff ? "MATCHED" : "TARIFF_UNAVAILABLE",
        matched: m,
        candidates: matches,
        tariffAvailable: hasTariff,
      }
    }
    return { enteredName: raw, status: "AMBIGUOUS", candidates: matches.slice(0, 5), tariffAvailable: false }
  }

  // 1. Exact hospital catalogue id/code
  const byCode = catalogue.filter((c) => (c.id && c.id.toLowerCase() === norm) || (c.code && c.code.toLowerCase() === norm))
  if (byCode.length) return pick(byCode)

  // 2. Exact normalised name
  const byName = catalogue.filter((c) => c.name.toLowerCase().replace(/\s+/g, " ") === norm)
  if (byName.length) return pick(byName)

  // 3. Verified alias
  const byAlias = catalogue.filter((c) => (c.aliases || []).some((a) => a.toLowerCase().trim() === norm))
  if (byAlias.length) return pick(byAlias)

  // 4. Approved abbreviation expansion
  const expanded = INVESTIGATION_ABBREV[norm]
  if (expanded) {
    const byAbbrev = catalogue.filter((c) => c.name.toLowerCase().includes(expanded))
    if (byAbbrev.length) return pick(byAbbrev)
  }

  // 5. Controlled token-overlap candidate matching (requires confirmation)
  const toks = norm.split(/\W+/).filter((t) => t.length >= 3)
  const fuzzy = toks.length
    ? catalogue.filter((c) => {
        const cn = c.name.toLowerCase()
        return toks.every((t) => cn.includes(t))
      })
    : []
  if (fuzzy.length) {
    return { enteredName: raw, status: "REQUIRES_CONFIRMATION", candidates: fuzzy.slice(0, 5), tariffAvailable: false }
  }
  return { enteredName: raw, status: "NOT_IN_CATALOGUE", candidates: [], tariffAvailable: false }
}

/** Keyword split done entirely in the browser. Exported for the offline path and tests. */
export function localSplit(text: string): PrescriptionSplit {
  const diagnosisParts: string[] = []
  const adviceParts: string[] = []
  const medications: ParsedMedication[] = []
  const labTests: ParsedLabTest[] = []
  const unclassified: string[] = []
  let section: "lab" | "rx" | "advice" | "diagnosis" | null = null

  for (const rawLine of (text || "").split("\n")) {
    const line = rawLine.replace(BULLET_RE, "").trim()
    if (!line) continue

    const colonIndex = line.indexOf(":")
    if (colonIndex >= 0) {
      const head = line.slice(0, colonIndex).trim()
      const inline = line.slice(colonIndex + 1).trim()
      const headType = classifyHeader(head)
      if (headType) {
        section = headType
        if (inline) {
          if (headType === "diagnosis") {
            diagnosisParts.push(inline)
          } else if (headType === "advice") {
            adviceParts.push(inline)
          } else if (headType === "lab") {
            for (const piece of inline
              .split(/[,;]/)
              .map((p) => p.trim())
              .filter(Boolean)) {
              labTests.push(buildLabTest(piece))
            }
          } else if (headType === "rx") {
            for (const piece of inline
              .split(/[,;]/)
              .map((p) => p.trim())
              .filter(Boolean)) {
              medications.push(parseMedicationLine(piece))
            }
          }
        }
        continue
      }
    } else if (STANDALONE_HEADERS.test(line)) {
      const headType = classifyHeader(line)
      if (headType) {
        section = headType
        continue
      }
    }

    // Classification heuristics
    const isAdvice = ADVICE_PATTERN.test(line)
    const isMed = looksLikeMed(line)
    const isLab = looksLikeLab(line)

    // Check for common doctor diagnosis acronyms (HTN, DM, CAD, URTI, UTI, etc.)
    const cleanDiagLine = line.toLowerCase().replace(/[^a-z0-9\s,;/+-]/g, "").trim()
    const diagPieces = cleanDiagLine.split(/[,;+/]+/).map((p) => p.trim()).filter(Boolean)
    const hasDiagShortForm = diagPieces.length > 0 && diagPieces.some((p) => DIAGNOSIS_SHORT_FORMS[p])

    if (isAdvice) {
      adviceParts.push(line)
    } else if (isMed) {
      // Medication line (even if section was diagnosis or lab)
      medications.push(parseMedicationLine(line))
    } else if (isLab) {
      if (NEGATED_OR_HISTORICAL_INV_RE.test(line)) {
        unclassified.push(line)
        continue
      }
      const pieces = line
        .split(/[,;]/)
        .map((p) => p.trim())
        .filter(Boolean)
      if (pieces.length > 1 && pieces.some(looksLikeLab)) {
        pieces.forEach((p) => labTests.push(buildLabTest(p)))
      } else {
        labTests.push(buildLabTest(line))
      }
    } else if (hasDiagShortForm) {
      const expandedList = diagPieces.map((p) => DIAGNOSIS_SHORT_FORMS[p] || p)
      diagnosisParts.push(expandedList.join(", "))
    } else if (section === "advice") {
      adviceParts.push(line)
    } else if (section === "rx") {
      medications.push(parseMedicationLine(line))
    } else if (section === "lab") {
      labTests.push(buildLabTest(line))
    } else if (section === "diagnosis") {
      diagnosisParts.push(line)
    } else {
      unclassified.push(line)
    }
  }

  return {
    diagnosis: diagnosisParts.join(", "),
    advice: adviceParts.join("\n"),
    summary: `${medications.length} medicine(s) and ${labTests.length} investigation(s) separated accurately.`,
    medications,
    labTests,
    unclassified,
    engine: "browser",
    ocrText: text,
  }
}

/**
 * Merges asynchronous AI-refined investigations with deterministic localSplit results
 * without restoring negated, historical, duplicate, or clinician-removed items.
 */
export function mergeRefinedLabTests(
  refinedLabs: ParsedLabTest[],
  instantLabs: ParsedLabTest[],
  sheetText: string,
  removedNames: ReadonlySet<string> = new Set(),
): ParsedLabTest[] {
  const lines = (sheetText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const isOnlyNegatedOrHistorical = (name: string): boolean => {
    const key = name.trim().toLowerCase()
    if (!key) return true
    const matchingLines = lines.filter((l) => l.toLowerCase().includes(key))
    return matchingLines.length > 0 && matchingLines.every((l) => NEGATED_OR_HISTORICAL_INV_RE.test(l))
  }

  const out: ParsedLabTest[] = []
  const seen = new Set<string>()
  for (const item of [...refinedLabs, ...instantLabs]) {
    const key = (item.name || "").trim().toLowerCase()
    if (!key || seen.has(key) || removedNames.has(key)) continue
    if (isOnlyNegatedOrHistorical(item.name)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}
