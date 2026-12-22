import { readFileSync } from "node:fs"
import { join } from "node:path"
import { addInventoryWords } from "../src/lib/autocorrect/dictionary"
import { correctDrugWord, correctWord } from "../src/lib/autocorrect/engine"
import { buildLexicon } from "../src/lib/autocorrect/dictionary"
import { fieldKind, isEligibleField } from "../src/lib/autocorrect/fieldPolicy"
import { installAutoCorrect } from "../src/lib/autocorrect/install"

let failed = 0
const check = (name: string, ok: boolean, detail = "") => {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : `  ${detail}`))
}
const root = join(process.cwd())
const read = (p: string) => readFileSync(join(root, p), "utf-8")
const lex = buildLexicon(
  [
    { aff: read("node_modules/dictionary-en/index.aff"), dic: read("node_modules/dictionary-en/index.dic") },
    { aff: read("node_modules/dictionary-en-gb/index.aff"), dic: read("node_modules/dictionary-en-gb/index.dic") },
  ],
  read("public/dictionaries/medical-terms.txt"),
  read("public/dictionaries/brand-words.txt"),
)

// --- engine: fixed
for (const [typed, want] of [["teh", "the"], ["recieve", "receive"], ["paitent", "patient"], ["paracitamol", "paracetamol"], ["hypertention", "hypertension"], ["tempreture", "temperature"], ["twise", "twice"], ["dat", "day"], ["dayly", "daily"], ["nigth", "night"], ["onse", "once"]] as const)
  check(`fixes ${typed}`, correctWord(typed, lex) === want, `got ${correctWord(typed, lex)}`)
// --- engine: left alone
for (const word of ["Teh", "NABH", "bd", "tds", "dolo", "augmentin", "metformin", "colour", "color", "anaemia", "haemoglobin", "ecg", "hba1c", "john@x.com", "abc", "zzzzqx", "o2sat", "b12"])
  check(`leaves ${word}`, correctWord(word, lex) === null, `got ${correctWord(word, lex)}`)
lex.ignore.add("paitent")
check("a reverted word is never corrected again", correctWord("paitent", lex) === null)
lex.ignore.delete("paitent")

// --- medicine fields
for (const [t, w] of [["paracitamol","paracetamol"],["metformine","metformin"],["amoxicilin","amoxicillin"],["pantoprazol","pantoprazole"],["atorvastatn","atorvastatin"],["Paracitamol","Paracetamol"],["PARACITAMOL","PARACETAMOL"],["azithromycn","azithromycin"],["ciprofloxacn","ciprofloxacin"]])
  check(`drug fixes ${t}`, correctDrugWord(t, lex) === w, `got ${correctDrugWord(t, lex)}`)
for (const w of ["metformin","dolo","Augmentin","xyzqw","para","tablet"]) check(`drug leaves ${w}`, correctDrugWord(w, lex) === null, `got ${correctDrugWord(w, lex)}`)
// --- inventory: a stocked name is known, and wins a tie
addInventoryWords(lex, ["Zxqvlorin 500 Tablet"])
check("an inventory word is never corrected", correctDrugWord("zxqvlorin", lex) === null && correctWord("zxqvlorin", lex) === null)
check("an inventory word is the target of a typo", correctDrugWord("zxqvlorn", lex) === "zxqvlorin", String(correctDrugWord("zxqvlorn", lex)))
// --- field policy
const field = (tag: string, attrs: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  ({ tagName: tag, disabled: false, readOnly: false, getAttribute: (n: string) => attrs[n] ?? null, closest: () => null, ...extra }) as any
check("textarea is eligible", isEligibleField(field("TEXTAREA", { name: "notes" })))
check("plain text input is eligible", isEligibleField(field("INPUT", { type: "text", name: "chiefComplaint" })))
for (const [label, attrs] of [["password", { type: "password" }], ["email", { type: "email" }], ["patient name", { type: "text", name: "patientName" }], ["uhid", { type: "text", id: "uhid" }], ["drug search", { type: "text", placeholder: "Search medicine" }], ["number", { type: "number" }], ["combobox", { type: "text", role: "combobox" }]] as const)
  check(`skips ${label}`, !isEligibleField(field("INPUT", attrs as any)))
check("medicine field is medicine kind", fieldKind(field("INPUT", { type: "text", placeholder: "Medicine name" })) === "medicine")
check("medicine search box is medicine kind", fieldKind(field("INPUT", { type: "text", placeholder: "Search medicine by name, generic, SKU or scan barcode" })) === "medicine")
check("mixed global search stays skipped", fieldKind(field("INPUT", { type: "text", placeholder: "Search medicines, patients, prescriptions, invoices" })) === null)
check("patient search stays skipped", fieldKind(field("INPUT", { type: "text", placeholder: "Search patient, UMR" })) === null)
check("label-only medicine field (Product Name *)", fieldKind(field("INPUT", { type: "text", placeholder: "e.g. DROTICIND INJ" }, { previousElementSibling: { tagName: "LABEL", textContent: "Product Name *" } })) === "medicine")
check("label-only supplier is not medicine", fieldKind(field("INPUT", { type: "text", placeholder: "e.g. Apollo" }, { previousElementSibling: { tagName: "LABEL", textContent: "Supplier" } })) !== "medicine")
check("label-only patient name is skipped", fieldKind(field("INPUT", { type: "text" }, { previousElementSibling: { tagName: "LABEL", textContent: "Patient Name" } })) === null)
for (const [t, w] of [["patint","patient"],["tempratue","temperature"],["wek","week"],["pian","pain"],["monitord","monitored"],["breathng","breathing"],["comfortble","comfortable"],["dischrge","discharge"],["yesterdy","yesterday"],["complaning","complaining"],["dresing","dressing"]])
  check(`notes fix ${t}`, correctWord(t, lex) === w, `got ${correctWord(t, lex)}`)
for (const w of ["would","week","weak","pan","patent","urine","wound","normal"]) check(`notes leave ${w}`, correctWord(w, lex) === null, `got ${correctWord(w, lex)}`)
check("textarea with spellcheck=false is still notes", fieldKind(field("TEXTAREA", { spellcheck: "false" })) === "prose")
check("input with spellcheck=false stays skipped", fieldKind(field("INPUT", { type: "text", spellcheck: "false" })) === null)
check("Test Name is ordinary text", fieldKind(field("INPUT", { type: "text", placeholder: "Examination / Investigation Name" })) === "prose")
check("Procedure Name is ordinary text", fieldKind(field("INPUT", { type: "text", name: "procedureName" })) === "prose")
check("Test Code stays skipped", fieldKind(field("INPUT", { type: "text", placeholder: "Test Code" })) === null)
check("Patient Name stays skipped", fieldKind(field("INPUT", { type: "text", placeholder: "Patient Test Name" })) === null)
check("notes stay prose", fieldKind(field("TEXTAREA", { name: "notes" })) === "prose")
check("readonly skipped", !isEligibleField(field("TEXTAREA", {}, { readOnly: true })))
check("data-autocorrect=off skipped", !isEligibleField(field("TEXTAREA", {}, { closest: () => ({ getAttribute: () => "off" }) })))

// --- installer, against a fake document
type Listener = (e: any) => void
const listeners: Record<string, Listener[]> = {}
const el: any = { tagName: "TEXTAREA", disabled: false, readOnly: false, value: "", selectionStart: 0, selectionEnd: 0, getAttribute: () => null, closest: () => null }
el.setSelectionRange = (s: number, e: number) => { el.selectionStart = s; el.selectionEnd = e }
const fakeDoc: any = {
  addEventListener: (t: string, l: Listener) => (listeners[t] ||= []).push(l),
  removeEventListener: () => {},
  execCommand: (_: string, __: boolean, text: string) => {
    el.value = el.value.slice(0, el.selectionStart) + text + el.value.slice(el.selectionEnd)
    const c = el.selectionStart + text.length
    el.setSelectionRange(c, c)
    fire("input", { target: el, inputType: "insertText", data: text })
    return true
  },
}
const fire = (type: string, e: any) => (listeners[type] || []).forEach((l) => l(e))
const type = (text: string) => {
  for (const ch of text) {
    el.value = el.value.slice(0, el.selectionStart) + ch + el.value.slice(el.selectionEnd)
    el.setSelectionRange(el.selectionStart + 1, el.selectionStart + 1)
    fire("keydown", { key: ch, target: el })
    fire("input", { target: el, inputType: "insertText", data: ch })
  }
}
const backspace = () => {
  const ev = { key: "Backspace", target: el, prevented: false, preventDefault() { this.prevented = true } }
  fire("keydown", ev)
  if (!ev.prevented && el.selectionStart > 0) { el.value = el.value.slice(0, el.selectionStart - 1) + el.value.slice(el.selectionStart); el.setSelectionRange(el.selectionStart - 1, el.selectionStart - 1) }
}
installAutoCorrect({ document: fakeDoc, getLexicon: async () => lex })
fire("focusin", { target: el })
setTimeout(() => {
  type("The paitent has hypertention, teh dose is metformin ")
  check("corrects as each word is finished", el.value === "The patient has hypertension, the dose is metformin ", el.value)
  check("caret stays at the end", el.selectionStart === el.value.length)
  el.value = ""; el.setSelectionRange(0, 0)
  type("paitent ")
  check("corrected before undo", el.value === "patient ")
  backspace()
  check("Backspace restores exactly what was typed", el.value === "paitent ", el.value)
  type("x")
  type(" paitent ")
  check("a reverted word stays as typed", el.value === "paitent x paitent ", el.value)
  el.value = ""; el.setSelectionRange(0, 0)
  type("dolo 650 twise a dat ")
  check("a typed prescription line is corrected", el.value === "dolo 650 twice a day ", el.value)
  el.value = ""; el.setSelectionRange(0, 0)
  el.tagName = "INPUT"; el.getAttribute = (n: string) => (n === "placeholder" ? "Medicine name" : null)
  type("Paracitamol 650 ")
  check("a medicine field corrects the drug", el.value === "Paracetamol 650 ", el.value)
  el.tagName = "TEXTAREA"; el.getAttribute = () => null
  el.value = ""; el.setSelectionRange(0, 0)
  type("Paracitamol ")
  el.value = ""; el.setSelectionRange(0, 0)
  el.closest = () => ({ getAttribute: () => "medicine" })
  type("patint complaning of hedache. Paracitamol 650 ")
  el.closest = () => null
  check("an Rx sheet fixes prose first, then drugs", el.value === "patient complaining of headache. Paracetamol 650 ", el.value)
  el.value = ""; el.setSelectionRange(0, 0)
  type("Give Paracitamol ")
  check("a capitalised drug typo mid-sentence in a notes box is left alone", el.value === "Give Paracitamol ", el.value)
  el.value = ""; el.setSelectionRange(0, 0)
  type("mail me at paitent@x.com ")
  check("inside an email nothing changes", el.value === "mail me at paitent@x.com ", el.value)
  console.log(failed ? `\n${failed} FAILED` : "\nall passed")
  process.exit(failed ? 1 : 0)
}, 20)

// --- discharge summary / Rx sheet: words at the start of a sentence or line, and doubled letters
for (const [t, w] of [["Pateint","Patient"],["Admited","Admitted"],["Hypertensoin","Hypertension"],["Azithromycn","Azithromycin"]])
  check(`sentence start fixes ${t}`, correctWord(t, lex, { sentenceStart: true }) === w || correctDrugWord(t, lex) === w, `got ${correctWord(t, lex, { sentenceStart: true })}`)
check("a capitalised word mid-sentence is a name: untouched", correctWord("Pateint", lex) === null)
check("a real capitalised word at sentence start is untouched", correctWord("Patient", lex, { sentenceStart: true }) === null)
check("an abbreviation at sentence start is untouched", correctWord("NABH", lex, { sentenceStart: true }) === null)
for (const [t, w] of [["feverr","fever"],["creatnine","creatinine"]])
  check(`also fixes ${t}`, correctWord(t, lex) === w, `got ${correctWord(t, lex)}`)
for (const w of ["creatinine","hemodynamically","laparoscopic","cholecystectomy","sutures","uneventful"]) check(`clinical word ${w} is known`, correctWord(w, lex) === null, `got ${correctWord(w, lex)}`)
