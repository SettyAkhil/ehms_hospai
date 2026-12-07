declare module "nspell" {
  interface NSpell {
    correct(word: string): boolean
    suggest(word: string): string[]
    add(word: string): NSpell
    personal(dictionary: string): NSpell
  }
  export default function nspell(aff: string | Uint8Array, dic?: string | Uint8Array): NSpell
}
