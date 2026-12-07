import { readFileSync } from "node:fs"
import { join } from "node:path"
import { correctWord } from "../src/lib/autocorrect/engine"
import { buildLexicon } from "../src/lib/autocorrect/dictionary"
import { isEligibleField } from "../src/lib/autocorrect/fieldPolicy"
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

// --- field policy
const field = (tag: string, attrs: Record<string, string> = {}, extra: Record<string, unknown> = {}) =>
  ({ tagName: tag, disabled: false, readOnly: false, getAttribute: (n: string) => attrs[n] ?? null, closest: () => null, ...extra }) as any
check("textarea is eligible", isEligibleField(field("TEXTAREA", { name: "notes" })))
check("plain text input is eligible", isEligibleField(field("INPUT", { type: "text", name: "chiefComplaint" })))
for (const [label, attrs] of [["password", { type: "password" }], ["email", { type: "email" }], ["patient name", { type: "text", name: "patientName" }], ["uhid", { type: "text", id: "uhid" }], ["drug search", { type: "text", placeholder: "Search medicine" }], ["number", { type: "number" }], ["combobox", { type: "text", role: "combobox" }]] as const)
  check(`skips ${label}`, !isEligibleField(field("INPUT", attrs as any)))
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
  type("mail me at paitent@x.com ")
  check("inside an email nothing changes", el.value === "mail me at paitent@x.com ", el.value)
  console.log(failed ? `\n${failed} FAILED` : "\nall passed")
  process.exit(failed ? 1 : 0)
}, 20)
