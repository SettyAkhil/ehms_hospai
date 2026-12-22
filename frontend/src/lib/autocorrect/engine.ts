import { COMMON_TYPOS } from "./commonTypos"

/**
 * Decides whether ONE typed word should be replaced, and by what. Pure: no DOM, no network, no storage.
 *
 * The rule of thumb is "when in doubt, leave it alone". A wrong silent correction in a clinical system (a drug, a name, a dose) is worse
 * than a missed typo, so a word is changed only when ALL of these hold:
 *   - it is plain lowercase letters (so never a name, an abbreviation, an ID, a number, an email or a URL)
 *   - it is not a word in the English (US or UK) or clinical dictionaries, nor a brand name, nor one the user chose to keep
 *   - there is exactly one dictionary word one edit away (two for a long word), sharing its first letter, or the fix is in the curated list
 */
export interface Speller {
  correct(word: string): boolean
  suggest(word: string): string[]
}

export interface Lexicon {
  speller: Speller
  /** First words of brand names: protected, never offered as a correction. */
  brands: ReadonlySet<string>
  /** Clinical and everyday words the hospital writes (drugs, sig words like "twice", abbreviations), indexed by first letter. */
  preferred?: ReadonlyMap<string, readonly string[]>
  /** Every known drug name (generic, clinical term or brand), indexed by first letter. Only used in medicine fields. */
  drugs?: ReadonlyMap<string, readonly string[]>
  drugSet?: ReadonlySet<string>
  /** Words from this hospital's own pharmacy inventory: known drugs, and they win a tie between equally close drugs. */
  inventory?: Set<string>
  /** Words the user reverted a correction of in this session: never corrected again. */
  ignore: Set<string>
}

const PLAIN_WORD = /^[a-z]+(?:'[a-z]+)?$/

/** Edit distance counting an adjacent swap as one edit (a typo like "recieve"). */
export function editDistance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const d: number[][] = Array.from({ length: rows }, () => new Array<number>(cols).fill(0))
  for (let i = 0; i < rows; i++) d[i][0] = i
  for (let j = 0; j < cols; j++) d[0][j] = j
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
    }
  }
  return d[a.length][b.length]
}

function isAdjacentSwap(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  const diff: number[] = []
  for (let i = 0; i < a.length && diff.length <= 2; i++) if (a[i] !== b[i]) diff.push(i)
  return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]
}

/**
 * The replacement for `word`, or null to leave it exactly as typed. A capitalised word ("Pateint") is only touched where a sentence or a
 * line begins (`sentenceStart`): anywhere else a capital means a name, and a name is never "corrected".
 */
export function correctWord(word: string, lex: Lexicon, opts: { sentenceStart?: boolean } = {}): string | null {
  if (opts.sentenceStart && /^[A-Z][a-z]+(?:'[a-z]+)?$/.test(word)) {
    const fixed = correctWord(word.toLowerCase(), lex)
    return fixed ? fixed[0].toUpperCase() + fixed.slice(1) : null
  }
  if (word.length < 3 || word.length > 30) return null
  if (!PLAIN_WORD.test(word)) return null                        // capitals (names, abbreviations), digits, hyphens, symbols: untouched
  if (lex.ignore.has(word) || lex.brands.has(word)) return null
  const curated = COMMON_TYPOS[word]                               // certain mistakes, even ones a dictionary might list ("dat")
  if (curated && curated !== word) return curated
  if (lex.speller.correct(word)) return null
  if (word.length < 4 || word.includes("'")) return null          // too short or too ambiguous to guess

  const maxDistance = word.length >= 9 ? 2 : 1
  const candidates: { word: string; distance: number }[] = []
  for (const suggestion of lex.speller.suggest(word).slice(0, 15)) {
    if (!PLAIN_WORD.test(suggestion) || suggestion[0] !== word[0] || suggestion === word) continue   // proper nouns, phrases, a changed first letter
    if (lex.brands.has(suggestion)) continue
    const distance = editDistance(word, suggestion)
    if (distance >= 1 && distance <= maxDistance) candidates.push({ word: suggestion, distance })
  }
  for (const known of lex.preferred?.get(word[0]) ?? []) {          // the dictionary's suggestion list can miss the obvious word ("twice")
    if (Math.abs(known.length - word.length) > maxDistance || known === word || candidates.some((c) => c.word === known)) continue
    const distance = editDistance(word, known)
    if (distance >= 1 && distance <= maxDistance) candidates.push({ word: known, distance })
  }
  // The dictionary's suggestion list often misses the plain word ("feverr" -> "fever"): look at every one-letter fix ourselves.
  for (const fix of oneEditWords(word)) {
    if (fix === word || candidates.some((c) => c.word === fix) || !lex.speller.correct(fix)) continue
    candidates.push({ word: fix, distance: editDistance(word, fix) })
  }
  if (!candidates.length) return null
  const best = Math.min(...candidates.map((c) => c.distance))
  const closest = candidates.filter((c) => c.distance === best)
  if (closest.length === 1) return closest[0].word
  const doubled = closest.filter((c) => c.word.length === word.length - 1 && isDoubledLetterFix(word, c.word))   // "feverr" -> "fever", not "fevers"
  if (doubled.length === 1) return doubled[0].word
  const known = closest.filter((c) => lex.preferred?.get(c.word[0])?.includes(c.word))   // ties go to the clinical word
  if (known.length === 1) return known[0].word
  const swaps = closest.filter((c) => isAdjacentSwap(word, c.word))
  if (swaps.length === 1) return swaps[0].word
  return null                                                     // several equally close words: do not guess
}


const ALPHABET = "abcdefghijklmnopqrstuvwxyz"

/** Every string one deletion, swap, replacement or insertion away that keeps the first letter. */
function oneEditWords(word: string): string[] {
  const out = new Set<string>()
  for (let i = 1; i <= word.length; i++) {
    if (i < word.length) out.add(word.slice(0, i) + word.slice(i + 1))                                    // delete
    if (i < word.length - 1) out.add(word.slice(0, i) + word[i + 1] + word[i] + word.slice(i + 2))        // swap
    for (const ch of ALPHABET) {
      if (i < word.length) out.add(word.slice(0, i) + ch + word.slice(i + 1))                              // replace
      out.add(word.slice(0, i) + ch + word.slice(i))                                                       // insert
    }
  }
  return [...out].filter((w) => w.length >= 3 && w[0] === word[0])
}

function isDoubledLetterFix(typed: string, fixed: string): boolean {
  for (let i = 1; i < typed.length; i++) if (typed[i] === typed[i - 1] && typed.slice(0, i) + typed.slice(i + 1) === fixed) return true
  return false
}

function matchCase(typed: string, fixed: string): string | null {
  if (typed === typed.toLowerCase()) return fixed
  if (typed === typed.toUpperCase()) return fixed.toUpperCase()
  if (typed === typed[0].toUpperCase() + typed.slice(1).toLowerCase()) return fixed[0].toUpperCase() + fixed.slice(1)
  return null                                                     // mixed case such as "PaRacetamol": do not guess
}

/**
 * Medicine fields only. A typed word that is not a known drug and not an English word becomes a known drug name ONLY when exactly one drug
 * is the closest (one edit, two for a long word, same first letter). Two equally close drugs, or none, leave the word exactly as typed:
 * a wrong drug in a prescription is worse than a typo, so the engine never guesses between candidates.
 */
export function correctDrugWord(word: string, lex: Lexicon): string | null {
  const lower = word.toLowerCase()
  if (lower.length < 4 || lower.length > 30 || !/^[a-z]+$/.test(lower) || !lex.drugs || !lex.drugSet) return null
  if (lex.ignore.has(lower) || lex.drugSet.has(lower) || lex.speller.correct(lower)) return null
  const maxDistance = lower.length >= 9 ? 2 : 1
  let best = maxDistance + 1
  let found: string[] = []
  for (const known of lex.drugs.get(lower[0]) ?? []) {
    if (Math.abs(known.length - lower.length) > maxDistance) continue
    const distance = editDistance(lower, known)
    if (distance < 1 || distance > best) continue
    if (distance < best) { best = distance; found = [] }
    found.push(known)
  }
  if (found.length > 1 && lex.inventory) found = found.filter((w) => lex.inventory!.has(w))   // equally close: the one this pharmacy stocks
  return found.length === 1 ? matchCase(word, found[0]) : null
}
