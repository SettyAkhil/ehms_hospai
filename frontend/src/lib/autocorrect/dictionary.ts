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
  return { speller: combineSpellers(spellers), brands, preferred, ignore: new Set<string>() }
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
