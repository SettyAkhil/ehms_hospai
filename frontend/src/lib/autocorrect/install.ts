import { correctWord, type Lexicon } from "./engine"
import { isEligibleField } from "./fieldPolicy"
import { loadLexicon } from "./dictionary"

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

export function installAutoCorrect(env: Env = { document, getLexicon: loadLexicon }): () => void {
  const doc = env.document
  let lexicon: Lexicon | null = null
  let busy = false
  let last: LastCorrection | null = null

  const onFocus = (event: Event) => {
    if (!lexicon && isEligibleField(event.target as Element)) void env.getLexicon().then((lex) => (lexicon = lex))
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
    if (!delimiter || !isEligibleField(field)) {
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
    const replacement = correctWord(match[0], lexicon)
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

  doc.addEventListener("focusin", onFocus, true)
  doc.addEventListener("keydown", onKeyDown as EventListener, true)
  doc.addEventListener("input", onInput, true)
  return () => {
    doc.removeEventListener("focusin", onFocus, true)
    doc.removeEventListener("keydown", onKeyDown as EventListener, true)
    doc.removeEventListener("input", onInput, true)
  }
}
