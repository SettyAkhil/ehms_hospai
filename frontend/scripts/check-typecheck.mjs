import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const frontendDir = path.resolve(__dirname, "..")
const baselinePath = path.join(__dirname, "typecheck-baseline.json")

const res = spawnSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["tsc", "--noEmit", "--pretty", "false"],
  { cwd: frontendDir, encoding: "utf8", shell: process.platform === "win32" },
)

const output = `${res.stdout || ""}\n${res.stderr || ""}`
const errorLines = output
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter((l) => /: error TS\d+:/.test(l))
  .map((l) => l.replace(/^\.?\//, "").replace(/^([^:(]+)\(\d+,\d+\):/, "$1:"))

if (process.argv.includes("--update")) {
  const counts = {}
  for (const key of errorLines) counts[key] = (counts[key] || 0) + 1
  fs.writeFileSync(baselinePath, JSON.stringify({ total: errorLines.length, counts }, null, 2) + "\n")
  console.log(`Updated typecheck baseline: ${errorLines.length} errors across ${Object.keys(counts).length} signatures.`)
  process.exit(0)
}

if (!fs.existsSync(baselinePath)) {
  console.error("Missing typecheck-baseline.json. Run with --update first.")
  process.exit(1)
}

const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"))
const currentCounts = {}
for (const key of errorLines) currentCounts[key] = (currentCounts[key] || 0) + 1

const newErrors = []
for (const [sig, count] of Object.entries(currentCounts)) {
  const allowed = (baseline.counts && baseline.counts[sig]) || 0
  if (count > allowed) {
    newErrors.push({ sig, count, allowed })
  }
}

if (newErrors.length > 0) {
  console.error(`Typecheck failed with ${newErrors.length} new error signature(s) not in baseline:`)
  for (const e of newErrors) {
    console.error(`  [count=${e.count}, baseline=${e.allowed}] ${e.sig}`)
  }
  process.exit(1)
}

console.log(`Typecheck passed against baseline (${errorLines.length} <= ${baseline.total} baseline errors; 0 new errors).`)
