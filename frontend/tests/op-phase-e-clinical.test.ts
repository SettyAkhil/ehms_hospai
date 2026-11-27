import assert from "node:assert/strict"
import {
  fetchErTrackBoard,
  escalateErVisitStat,
  releaseBedWithBillingGate,
  fetchIcuUnifiedTimeline,
  checkTpaCoverageAtCharge,
} from "../src/services/phaseEApi"

const store = new Map<string, string>()
;(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  addEventListener: () => {},
  removeEventListener: () => {},
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

;(globalThis as any).fetch = async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : undefined

  if (url.endsWith("/api/er/track-board")) {
    return new Response(
      JSON.stringify({
        visits: [{ id: 1, patient_id: "ER-TMP-1", triage_category: "orange", elapsed_minutes: 15, triage_sla_minutes: 10, sla_breached: true }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }
  if (url.endsWith("/stat-escalate")) {
    return new Response(JSON.stringify({ status: "escalated" }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  if (url.endsWith("/release")) {
    if (!body?.discharge_override_reason) {
      return new Response(JSON.stringify({ error: "billing_due", message: "Outstanding inpatient billing dues must be settled" }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      })
    }
    return new Response(JSON.stringify({ released: true }), { status: 200, headers: { "Content-Type": "application/json" } })
  }
  if (url.endsWith("/api/icu/UMR-1/timeline")) {
    return new Response(
      JSON.stringify({ events: [{ source: "flowsheet", event_type: "Daily Flowsheet", timestamp: "2026-11-27T09:00:00Z" }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }
  if (url.endsWith("/api/insurance/check-coverage")) {
    return new Response(
      JSON.stringify({ covered: true, insurer_name: "Star Health", policy_no: "POL-9", total_amount: 1000, insurance_covered: 800, patient_payable: 200, warnings: [] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
}

async function run() {
  const board = await fetchErTrackBoard()
  assert.equal(board[0].sla_breached, true)
  const esc = await escalateErVisitStat(1, "Airway compromise")
  assert.equal(esc.status, "escalated")
  console.log("PASS  ER track board timers and STAT escalation")

  const blockedRelease = await releaseBedWithBillingGate(5)
  assert.equal(blockedRelease.ok, false)
  const overrideRelease = await releaseBedWithBillingGate(5, { discharge_override_reason: "DAMA" })
  assert.equal(overrideRelease.ok, true)
  console.log("PASS  inpatient discharge tied to billing gate with override")

  const icuTl = await fetchIcuUnifiedTimeline("UMR-1")
  assert.equal(icuTl.length, 1)
  console.log("PASS  ICU unified timeline returns flowsheet and dashboard events")

  const cov = await checkTpaCoverageAtCharge("UMR-1", [{ description: "Ward Bed", category: "Room", total: 1000 }])
  assert.equal(cov.covered, true)
  assert.equal(cov.insurance_covered, 800)
  assert.equal(cov.patient_payable, 200)
  console.log("PASS  insurance/TPA coverage checked at charge time")
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
