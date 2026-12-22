import assert from "node:assert/strict"
import { isActiveErVisit } from "../src/services/erDb"

const visit = (status: string, outcome?: string) =>
  ({ status, disposition: outcome ? { outcome } : null }) as any

assert.equal(isActiveErVisit(visit("triaged")), true)
assert.equal(isActiveErVisit(visit("bed_requested", "admit_inpatient")), true)
for (const outcome of ["discharge", "death", "lama", "dama"]) {
  assert.equal(isActiveErVisit(visit("awaiting_disposition", outcome)), false, outcome)
}
assert.equal(isActiveErVisit(visit("closed")), false)
console.log("er-active-visit: PASS")
