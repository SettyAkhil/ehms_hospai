// Copies the English spelling dictionaries (an npm package that cannot be imported piecemeal) into public/ so the browser can fetch them.
import { copyFileSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = join(root, "public", "dictionaries")
mkdirSync(out, { recursive: true })
for (const [pkg, name] of [["dictionary-en", "en-us"], ["dictionary-en-gb", "en-gb"]]) {
  for (const ext of ["aff", "dic"]) copyFileSync(join(root, "node_modules", pkg, `index.${ext}`), join(out, `${name}.${ext}`))
}
console.log("dictionaries copied")
