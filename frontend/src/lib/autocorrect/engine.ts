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

/** The replacement for `word`, or null to leave it exactly as typed. */
export function correctWord(word: string, lex: Lexicon): string | null {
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
  if (!candidates.length) return null
  const best = Math.min(...candidates.map((c) => c.distance))
  const closest = candidates.filter((c) => c.distance === best)
  if (closest.length === 1) return closest[0].word
  const known = closest.filter((c) => lex.preferred?.get(c.word[0])?.includes(c.word))   // ties go to the clinical word
  if (known.length === 1) return known[0].word
  const swaps = closest.filter((c) => isAdjacentSwap(word, c.word))
  return swaps.length === 1 ? swaps[0].word : null                 // several equally close words: do not guess
}
