/**
 * Visual preview of the SmartRx panel in its real states, with the app's own styles. Not part of the app.
 *
 *   cd frontend && npx vite --port 5199
 *   open http://localhost:5199/tests/preview/smartrx-preview.html
 *   (or screenshot it: chrome --headless=new --screenshot=out.png --window-size=1200,3000 <url>)
 */
import React from "react"
import { createRoot } from "react-dom/client"
import "../../src/index.css"
import SmartRxPanel from "../../src/components/doctor/SmartRxPanel"
import { GuidelineReferenceView } from "../../src/components/doctor/GuidelineReference"
import type { SmartRxAlert, SmartRxOutcome } from "../../src/services/smartrx"

const alert = (over: Partial<SmartRxAlert>): SmartRxAlert => ({
  id: "x", check: "allergy", drug_name: "Augmentin 625", severity: "critical", title: "", message: "", recommendation: "", is_blocking: false, ...over,
})
const ok = (alerts: SmartRxAlert[], extra: Record<string, unknown> = {}): SmartRxOutcome => ({
  kind: "ok",
  result: { status: "ok", check_status: "complete", partial_reasons: [], alerts, rule_set_version: "2026.11.24-f925a39f", engine_version: "1.1.0", ...extra },
})

const critical = alert({
  id: "allergy-0-PENICILLIN", title: "Critical Allergy Conflict: Penicillins",
  message: "Patient has a documented allergy to Penicillins ('penicillin'). 'Augmentin 625' contains amoxicillin, clavulanic acid. Recorded reaction: hives.",
  recommendation: "Choose an alternative from a different drug class, or document a clinical override.",
  source: "SmartRx Clinical Safety Engine / CDCI SubstanceMaster", provenance: "cited", source_jurisdiction: "India",
})
const renal = alert({
  id: "rule-1-1", check: "renal", drug_name: "Metformin 500mg", severity: "critical", title: "Renal Safety Alert (eGFR 25.0 mL/min/1.73m²)",
  message: "Metformin is contraindicated in severe renal impairment (eGFR < 30 mL/min) due to high risk of fatal lactic acidosis.",
  recommendation: "Discontinue Metformin. Switch to insulin or a safe DPP4 inhibitor.", provenance: "verified", source_ref: "SRC_073, p.25", source_jurisdiction: "India",
  source: "KDIGO 2024 CKD Diabetes Guideline, Section 1.3",
})
const warn = alert({
  id: "interaction-rx0-rx1", check: "interaction", severity: "warning", drug_name: "Warfarin 5mg, Ibuprofen 400",
  title: "Drug Interaction: Warfarin sodium + Ibuprofen", message: "Warfarin with an NSAID markedly increases the risk of serious bleeding, particularly gastrointestinal.",
  recommendation: "Avoid if possible; use paracetamol for analgesia.", knowledge_status: "draft", provenance: "cited", source: "Pending clinical review",
})
const note = alert({
  id: "unmapped-2", check: "coverage", severity: "info", drug_name: "Qwertyzol 10mg", title: "Manual / Unverified Formulary Drug",
  message: "'Qwertyzol 10mg' was not matched to the drug catalogue. Deterministic safety checks are limited for this item.", recommendation: "Verify the formulation, active ingredient and strength manually.",
})

const allergies = (over = {}) => ({ entries: [], noKnownAllergy: false, onAdd: () => {}, onRemove: () => {}, onNoKnownAllergy: () => {}, ...over })
const noop = () => {}

const scenes: { title: string; node: React.ReactNode }[] = [
  { title: "1. Before any medicine is added (no allergies on record)", node: <SmartRxPanel state={{ status: "idle" }} acks={{}} onAcknowledge={noop} allergies={allergies()} /> },
  {
    title: "2. Critical allergy + critical renal + warning + note, partly checked",
    node: (
      <SmartRxPanel
        state={{ status: "ready", outcome: ok([note, warn, critical, renal], { check_status: "partial", partial_reasons: ["unrecognised_drug:Qwertyzol 10mg", "allergy_status_not_recorded"] }) }}
        acks={{}}
        onAcknowledge={noop}
        allergies={allergies({ entries: [{ id: 1, text: "penicillin", kind: "class", severity: "severe", saved: true }, { text: "Peanuts", kind: "unmapped", saved: true, note: "Saved, but not recognised as a drug or drug class, so it will not be checked against prescriptions." }, { text: "Aspirin", saved: false, note: "Not saved to the patient record (the server could not be reached). It is used for this check only and will be lost on reload." }] })}
      />
    ),
  },
  {
    title: "3. After the doctor acknowledged both criticals",
    node: (
      <SmartRxPanel
        state={{ status: "ready", outcome: ok([critical, renal, warn]) }}
        acks={{ "allergy-0-PENICILLIN": { reasonCode: "benefit_outweighs_risk", at: "t", by: "Dr Rao" }, "rule-1-1": { reasonCode: "other", reasonText: "Nephrology agrees, on dialysis", at: "t", by: "Dr Rao" } }}
        onAcknowledge={noop}
        allergies={allergies({ noKnownAllergy: false, entries: [{ id: 1, text: "penicillin", kind: "class", saved: true }] })}
      />
    ),
  },
  { title: "4. Service unreachable", node: <SmartRxPanel state={{ status: "ready", outcome: { kind: "unavailable", message: "The safety service could not be reached." } }} acks={{}} onAcknowledge={noop} allergies={allergies({ noKnownAllergy: true })} /> },
  {
    title: "6. Patient details (woman of childbearing age) and what the Indian guidelines say about the diagnosis",
    node: (
      <div style={{ display: "grid", gap: 10 }}>
        <SmartRxPanel
          state={{ status: "ready", outcome: ok([], { check_status: "partial", partial_reasons: ["renal_function_unknown:Metformin"] }) }}
          acks={{}}
          onAcknowledge={noop}
          allergies={allergies({ noKnownAllergy: true })}
          details={{ sex: "Female", age: 32, values: { pregnant: true, weightKg: 58 }, onChange: noop }}
        />
        <GuidelineReferenceView
          query="Hypertension in pregnancy"
          scope="India"
          onScope={noop}
          state={{ status: "ready", outcome: { kind: "ok", scope: "India", items: [
            { source_id: "SRC_041", source_name: "MoHFW Standard Treatment Guidelines: Obstetrics", jurisdiction: "India", page: "50", method: "text", verifiable: true, snippet: "[[Hypertension]] in [[pregnancy]]: methyldopa or labetalol are first-line; avoid ACE inhibitors and ARBs" },
            { source_id: "SRC_126", source_name: "NTEP Standard Treatment Workflows", jurisdiction: "India", page: "7", method: "ocr", verifiable: false, snippet: "monitor blood pressure in [[pregnancy]]" }] } }}
        />
      </div>
    ),
  },
  { title: "5. Checked, nothing found", node: <SmartRxPanel state={{ status: "ready", outcome: ok([]) }} acks={{}} onAcknowledge={noop} allergies={allergies({ noKnownAllergy: true })} /> },
]

createRoot(document.getElementById("root")!).render(
  <div style={{ maxWidth: 820, margin: "0 auto", padding: 20, background: "#F0F2F5", fontFamily: "system-ui, sans-serif" }}>
    {scenes.map((s) => (
      <section key={s.title} style={{ marginBottom: 26 }}>
        <h2 style={{ font: "600 13px system-ui", color: "#475569", margin: "0 0 6px" }}>{s.title}</h2>
        {s.node}
      </section>
    ))}
  </div>,
)
