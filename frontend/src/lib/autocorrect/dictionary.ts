import nspell from "nspell"
import type { Lexicon, Speller } from "./engine"

type Spell = ReturnType<typeof nspell>

const NEWLINE = String.fromCharCode(10)
const BASE = "/dictionaries/"

async function text(path: string): Promise<string> {
  const response = await fetch(BASE + path)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.text()
}

/** Combines the US and UK spellers: a word is right if either accepts it (colour/color, anaemia/anemia). */
export function combineSpellers(spellers: Spell[]): Speller {
  return {
    correct: (word) => spellers.some((s) => s.correct(word)),
    suggest: (word) => {
      const out: string[] = []
      for (const s of spellers) for (const w of s.suggest(word)) if (!out.includes(w)) out.push(w)
      return out
    },
  }
}

export function buildLexicon(sources: { aff: string; dic: string }[], medicalTerms: string, brandWords: string): Lexicon {
  const spellers = sources.map(({ aff, dic }) => {
    const spell = nspell(aff, dic)
    spell.personal(medicalTerms)
    return spell
  })
  const brands = new Set(brandWords.split("\n").map((w) => w.trim()).filter(Boolean))
  const preferred = new Map<string, string[]>()
  for (const w of medicalTerms.split(NEWLINE).map((x) => x.trim()).filter((x) => /^[a-z]{3,}$/.test(x))) {
    const list = preferred.get(w[0])
    if (list) list.push(w)
    else preferred.set(w[0], [w])
  }
  const drugSet = new Set<string>()
  const drugs = new Map<string, string[]>()
  for (const w of [...medicalTerms.split(NEWLINE), ...brandWords.split(NEWLINE)].map((x) => x.trim())) {
    if (!/^[a-z]{4,30}$/.test(w) || drugSet.has(w)) continue
    drugSet.add(w)
    const list = drugs.get(w[0])
    if (list) list.push(w)
    else drugs.set(w[0], [w])
  }
  return { speller: combineSpellers(spellers), brands, preferred, drugs, drugSet, ignore: new Set<string>(), inventory: new Set<string>() }
}

/** Adds the words of the hospital's own medicine names (brand, generic, item) as known drugs. Safe to call repeatedly. */
export function addInventoryWords(lex: Lexicon, names: Iterable<string>): void {
  if (!lex.drugs || !lex.drugSet || !lex.inventory) return
  const drugs = lex.drugs as Map<string, string[]>
  const drugSet = lex.drugSet as Set<string>
  for (const name of names) {
    for (const w of (name || "").toLowerCase().match(/[a-z]{4,30}/g) ?? []) {
      lex.inventory.add(w)
      ;(lex.brands as Set<string>).add(w)                   // never "corrected" as a typed word
      if (drugSet.has(w)) continue
      drugSet.add(w)
      const list = drugs.get(w[0])
      if (list) list.push(w)
      else drugs.set(w[0], [w])
    }
  }
}

/** Medicine, generic and brand names currently in the pharmacy inventory (empty if the pharmacy store is unavailable). */
export async function loadInventoryNames(): Promise<string[]> {
  try {
    const { PharmacyDatabase } = await import("../../services/pharmacyDb")
    return PharmacyDatabase.getMedicines().flatMap((m) => [m.medicineName, m.genericName, m.brandName, m.name || ""])
  } catch {
    return []
  }
}

let loading: Promise<Lexicon | null> | null = null

/** Loads the dictionaries once (about 1 MB, cached by the browser). Resolves null if they cannot be fetched: typing is then left alone. */
export function loadLexicon(): Promise<Lexicon | null> {
  loading ||= (async () => {
    try {
      const [usAff, usDic, gbAff, gbDic, terms, brands] = await Promise.all(
        ["en-us.aff", "en-us.dic", "en-gb.aff", "en-gb.dic", "medical-terms.txt", "brand-words.txt"].map(text),
      )
      return buildLexicon([{ aff: usAff, dic: usDic }, { aff: gbAff, dic: gbDic }], terms, brands)
    } catch {
      return null
    }
  })()
  return loading
}
