import React, { useState } from "react"
import SmartRxPanel from "../doctor/SmartRxPanel"
import type { SmartRxState } from "../../hooks/useSmartRx"
import { evaluatePrescription, parseDetail, type MedicationLine, type SmartRxPatient } from "../../services/smartrx"
import { Button, Card, Field, Notice, inputCls } from "./ui"

/** "name | strength | dosage | frequency | duration", one medicine per line. */
export function parseLines(text: string): MedicationLine[] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const [name = "", strength = "", dosage = "", frequency = "", duration = ""] = line.split("|").map((p) => p.trim())
    return { name, strength, dosage, frequency, duration }
  }).filter((m) => m.name)
}

export default function PreviewTab() {
  const [age, setAge] = useState("45")
  const [sex, setSex] = useState("Male")
  const [allergy, setAllergy] = useState("")
  const [creatinine, setCreatinine] = useState("")
  const [weight, setWeight] = useState("")
  const [pregnant, setPregnant] = useState(false)
  const [lines, setLines] = useState("Augmentin 625 | 625mg | 1 tablet | BD | 5 days\nMetformin | 500mg | 1 tablet | BD")
  const [state, setState] = useState<SmartRxState>({ status: "idle" })

  const run = async () => {
    const meds = parseLines(lines)
    if (!meds.length) return
    setState({ status: "loading" })
    const patient: SmartRxPatient = {
      patientId: "PREVIEW", age: parseDetail(age, 0, 120), sex, allergies: allergy.trim() ? [allergy.trim()] : undefined, pregnant: pregnant || undefined,
      weightKg: parseDetail(weight, 0.3, 400), creatinineMgDl: parseDetail(creatinine, 0.1, 25),
    }
    const outcome = await evaluatePrescription(patient, meds, undefined, { shadow: true })
    setState({ status: "ready", outcome, signature: "preview" })
  }
  const shadow = state.outcome && state.outcome.kind === "ok" ? state.outcome.result : null

  return (
    <div className="space-y-3">
      <Notice tone="caution">
        <b>Preview of draft rules.</b> This runs a made-up patient through the checks <i>including rules that are still waiting for approval</i>. Prescribers never see
        these results, and nothing here is saved to a patient.
      </Notice>
      <Card title="Test patient and prescription">
        <div className="grid gap-3 md:grid-cols-5">
          <Field label="Age"><input className={inputCls} value={age} onChange={(e) => setAge(e.target.value)} aria-label="Preview age" /></Field>
          <Field label="Sex"><select className={inputCls} value={sex} onChange={(e) => setSex(e.target.value)} aria-label="Preview sex"><option>Male</option><option>Female</option></select></Field>
          <Field label="Weight (kg)"><input className={inputCls} value={weight} onChange={(e) => setWeight(e.target.value)} aria-label="Preview weight" /></Field>
          <Field label="Creatinine (mg/dL)"><input className={inputCls} value={creatinine} onChange={(e) => setCreatinine(e.target.value)} aria-label="Preview creatinine" /></Field>
          <Field label="Allergy"><input className={inputCls} value={allergy} placeholder="e.g. penicillin" onChange={(e) => setAllergy(e.target.value)} aria-label="Preview allergy" /></Field>
        </div>
        {sex === "Female" && <label className="mt-2 flex items-center gap-1 text-[12px]"><input type="checkbox" checked={pregnant} onChange={(e) => setPregnant(e.target.checked)} />Pregnant</label>}
        <div className="mt-3">
          <Field label="Medicines" hint="One per line: name | strength | dosage | frequency | duration">
            <textarea className="min-h-[96px] border border-[#CBD5E1] bg-white px-2 py-1 font-mono text-[12px]" value={lines} onChange={(e) => setLines(e.target.value)} aria-label="Preview medicines" />
          </Field>
        </div>
        <div className="mt-2"><Button kind="primary" onClick={run} disabled={state.status === "loading" || !parseLines(lines).length}>{state.status === "loading" ? "Checking…" : "Run the checks (with draft rules)"}</Button></div>
      </Card>
      {shadow && <p className="text-[11.5px] font-semibold text-[#92400E]" data-testid="preview-mode">Mode: {shadow.mode || "shadow"}: includes draft rules</p>}
      <SmartRxPanel state={state} acks={{}} onAcknowledge={() => {}} readOnly />
    </div>
  )
}
