import assert from "node:assert/strict"
import {
  getSafetyConfig,
  createSafetyAlert,
  acknowledgeSafetyAlert,
  requestIcuStepDown,
  fetchPatientTimeline,
} from "../src/services/safetyGatesApi"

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

let alertAcked = false

;(globalThis as any).fetch = async (url: string, init?: RequestInit) => {
  const body = init?.body ? JSON.parse(String(init.body)) : undefined

  if (url.endsWith("/safety-config")) {
    return new Response(
      JSON.stringify({
        config: {
          critical_lab_ack_minutes: 30,
          news2_alert_threshold: 5,
          news2_critical_threshold: 7,
          icu_stepdown_max_news2: 4,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/safety-alerts") && init?.method === "POST") {
    return new Response(
      JSON.stringify({
        alert: {
          id: 901,
          patient_id: "UMR-1001",
          alert_type: body.alert_type,
          severity: body.severity || "critical",
          title: body.title,
          status: "open",
        },
      }),
      { status: 201, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/acknowledge")) {
    alertAcked = true
    return new Response(
      JSON.stringify({
        alert: { id: 901, status: "acknowledged", ack_note: body.note },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/step-down")) {
    if (!alertAcked) {
      return new Response(
        JSON.stringify({ error: "step_down_blocked", reasons: ["1 unacknowledged critical safety alert(s) remain open"] }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      )
    }
    return new Response(
      JSON.stringify({ status: "cleared", target_ward: body.target_ward }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  if (url.endsWith("/timeline")) {
    return new Response(
      JSON.stringify({
        events: [
          { id: "alert-901", source: "safety", event_type: "Safety Alert (acknowledged)", description: "Potassium 6.8 mmol/L", severity: "critical", timestamp: "2026-11-27T10:00:00Z" },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } })
}

async function run() {
  const cfg = await getSafetyConfig()
  assert.equal(cfg.critical_lab_ack_minutes, 30)
  assert.equal(cfg.news2_critical_threshold, 7)
  console.log("PASS  configurable safety thresholds loaded from server")

  const alert = await createSafetyAlert("UMR-1001", {
    alert_type: "critical_lab",
    severity: "critical",
    title: "Potassium 6.8 mmol/L",
  })
  assert.equal(alert.status, "open")

  const blocked = await requestIcuStepDown("UMR-1001", {
    target_ward: "General Ward",
    news2_score: 2,
    checklist: { hemodynamics_stable: true, airway_secure: true },
  })
  assert.equal(blocked.cleared, false)
  console.log("PASS  ICU step-down blocked while critical alert is unacknowledged")

  const acked = await acknowledgeSafetyAlert(901, "Repeating K+ and starting insulin/dextrose")
  assert.equal(acked.status, "acknowledged")

  const cleared = await requestIcuStepDown("UMR-1001", {
    target_ward: "General Ward",
    news2_score: 2,
    checklist: { hemodynamics_stable: true, airway_secure: true },
  })
  assert.equal(cleared.cleared, true)
  console.log("PASS  ICU step-down cleared after critical alert acknowledgement")

  const timeline = await fetchPatientTimeline("UMR-1001")
  assert.equal(timeline.length, 1)
  assert.equal(timeline[0].source, "safety")
  console.log("PASS  per-patient unified timeline returns server events")
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
