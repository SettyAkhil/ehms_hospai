import { correctDrugWord, correctWord, type Lexicon } from "./engine"
import { fieldKind } from "./fieldPolicy"
import { addInventoryWords, loadInventoryNames, loadLexicon } from "./dictionary"

/**
 * Application-wide auto-correct. One capture-phase listener on the document, so every current and future text box is covered without
 * touching a single screen. When the user finishes a word (space or punctuation, or Enter in a text area) the word is checked and, if it is
 * a certain typo, replaced in place. Backspace straight afterwards puts back exactly what was typed and stops correcting that word.
 *
 * Nothing the user types leaves the browser or is stored: the dictionaries are static files and the "keep my word" list lives in memory.
 */
const DELIMITERS = new Set([" ", ".", ",", ";", ":", "!", "?", ")"])
const WORD_START_OK = /[\s(["“]/

interface Env {
  document: Document
  getLexicon: () => Promise<Lexicon | null>
  /** The hospital's own medicine names, read again whenever the pharmacy data changes. */
  getInventoryNames?: () => Promise<string[]>
}

interface LastCorrection {
  field: HTMLInputElement | HTMLTextAreaElement
  start: number
  replacement: string
  original: string
  delimiter: string
}

function replaceRange(env: Env, field: HTMLInputElement | HTMLTextAreaElement, start: number, end: number, text: string) {
  field.setSelectionRange(start, end)
  // execCommand keeps the browser's own undo stack (Ctrl+Z) and fires the real input event that React listens to.
  const done = typeof env.document.execCommand === "function" && env.document.execCommand("insertText", false, text)
  if (!done) {
    const proto = field.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set
    const next = field.value.slice(0, start) + text + field.value.slice(end)
    if (setter) setter.call(field, next)
    else field.value = next
    field.setSelectionRange(start + text.length, start + text.length)
    field.dispatchEvent(new Event("input", { bubbles: true }))
  }
}

export function installAutoCorrect(env: Env = { document, getLexicon: loadLexicon, getInventoryNames: loadInventoryNames }): () => void {
  const doc = env.document
  const registry = doc.defaultView as (Window & { __hospaiAutoCorrectOff?: () => void }) | null
  registry?.__hospaiAutoCorrectOff?.()                                    // a hot reload or second install replaces the old listeners, never doubles them
  let lexicon: Lexicon | null = null
  let busy = false
  let last: LastCorrection | null = null

  const refreshInventory = () => {
    if (lexicon && env.getInventoryNames) void env.getInventoryNames().then((names) => lexicon && addInventoryWords(lexicon, names))
  }

  const onFocus = (event: Event) => {
    if (!fieldKind(event.target as Element)) return
    if (!lexicon) void env.getLexicon().then((lex) => { lexicon = lex; refreshInventory() })
    else refreshInventory()                                              // stock added since the last focus
  }

  const onKeyDown = (event: KeyboardEvent) => {
    const undo = last
    if (event.key !== "Backspace" || !undo || event.target !== undo.field || event.ctrlKey || event.metaKey || event.altKey) {
      if (!["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(event.key)) last = null
      return
    }
    const field = undo.field
    const caret = field.selectionStart
    const end = undo.start + undo.replacement.length + undo.delimiter.length
    last = null
    if (caret !== field.selectionEnd || caret !== end || field.value.slice(undo.start, end) !== undo.replacement + undo.delimiter) return
    event.preventDefault()
    lexicon?.ignore.add(undo.original)
    lexicon?.ignore.add(undo.original.toLowerCase())
    busy = true
    try {
      replaceRange(env, field, undo.start, end, undo.original + undo.delimiter)
    } finally {
      busy = false
    }
  }

  const onInput = (event: Event) => {
    if (busy || !lexicon) return
    const e = event as InputEvent
    if (e.isComposing) return
    const field = e.target as HTMLInputElement | HTMLTextAreaElement
    const delimiter = e.inputType === "insertLineBreak" ? "\n" : e.inputType === "insertText" && e.data && DELIMITERS.has(e.data) ? e.data : null
    if (!delimiter || !fieldKind(field)) {
      last = null
      return
    }
    const caret = field.selectionStart
    if (caret === null || caret !== field.selectionEnd || caret < 2) return
    const before = field.value.slice(0, caret - 1)
    const match = /[A-Za-z']+$/.exec(before)
    if (!match) return
    const start = caret - 1 - match[0].length
    if (start > 0 && !WORD_START_OK.test(before[start - 1])) return      // inside an email, path, code, hyphenated or numbered token
    const medicine = fieldKind(field) === "medicine"
    // A single-line medicine box holds only drug names: drug match first. A multi-line sheet mixes prose ("patint complaning") with drugs,
    // so ordinary words are fixed first and a drug match is only the fallback; otherwise "patint" would become some obscure brand.
    const sentenceStart = /(^|[\n.!?:;]\s*|^\s*[-*•\d.)]+\s*)$/.test(before.slice(0, start)) || before.slice(0, start).trim() === ""
    const afterTitle = /\b(dr|mr|mrs|ms|miss|prof|smt|shri|sri|master|baby|capt|col|maj)\.?\s*$/i.test(before.slice(0, start))   // "Dr. Ramesh": a name, never a typo
    const opts = { sentenceStart: sentenceStart && !afterTitle }
    const replacement = !medicine
      ? correctWord(match[0], lexicon, opts)
      : field.tagName === "TEXTAREA"
        ? correctWord(match[0], lexicon, opts) ?? correctDrugWord(match[0], lexicon)
        : correctDrugWord(match[0], lexicon) ?? correctWord(match[0], lexicon, opts)
    if (!replacement) return

    busy = true
    try {
      replaceRange(env, field, start, start + match[0].length, replacement)
      const after = start + replacement.length + 1
      field.setSelectionRange(after, after)                              // back to just after the space/punctuation the user typed
    } finally {
      busy = false
    }
    last = { field, start, replacement, original: match[0], delimiter }
  }

  // Load the dictionaries as soon as the app is idle, not on first focus: the first words typed in a session are corrected too.
  void env.getLexicon().then((lex) => { lexicon ||= lex; refreshInventory() })

  doc.addEventListener("focusin", onFocus, true)
  doc.addEventListener("keydown", onKeyDown as EventListener, true)
  doc.addEventListener("input", onInput, true)
  const off = () => {
    doc.removeEventListener("focusin", onFocus, true)
    doc.removeEventListener("keydown", onKeyDown as EventListener, true)
    doc.removeEventListener("input", onInput, true)
    if (registry && registry.__hospaiAutoCorrectOff === off) registry.__hospaiAutoCorrectOff = undefined
  }
  if (registry) registry.__hospaiAutoCorrectOff = off
  return off
}
