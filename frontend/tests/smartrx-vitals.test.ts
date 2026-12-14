import "./shim"
import { buildRequest, vitalsForRequest, type SmartRxResult } from "../src/services/smartrx"
import { deriveSafetyChecks } from "../src/components/doctor/smartrx/assessmentModel"

let failed = 0
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failed++
  console.log((ok ? "PASS  " : "FAIL  ") + name + (ok ? "" : " -> " + detail))
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// ── what is sent: only what can be read with certainty ─────────────────────────────────────────────
check("blood pressure text is passed through for the server to split", eq(vitalsForRequest({ bp: "154/94" }), { bp: "154/94" }))
check("numbers with units are read", eq(vitalsForRequest({ pulse: "88 bpm", spo2: "97%", respiratoryRate: "18" }), { pulse: 88, spo2: 97, resp_rate: 18 }))
check("Celsius with no unit is read as Celsius", eq(vitalsForRequest({ temp: "37.2" }), { temp_c: 37.2 }))
check("Fahrenheit with no unit is converted", eq(vitalsForRequest({ temp: "98.6" }), { temp_c: 37 }))
check("an explicit F is converted", eq(vitalsForRequest({ temp: "101 F" }), { temp_c: 38.3 }))
check("a temperature that could be either unit is not guessed", vitalsForRequest({ temp: "60" }) === undefined)
check("words and blanks are left out", vitalsForRequest({ bp: "", pulse: "fast", spo2: "normal", temp: "" }) === undefined)
check("no vitals sends nothing", vitalsForRequest(undefined) === undefined)

const base = { patientId: "P1", age: 62, sex: "Male" }
check("the request carries vitals when there are any", eq((buildRequest({ ...base, vitals: { bp: "154/94", pulse: "90" } }, []) as any).vitals, { bp: "154/94", pulse: 90 }))
check("the request has no vitals key when there are none", !("vitals" in buildRequest(base, [])))
check("a changed reading changes the question being asked", JSON.stringify(buildRequest({ ...base, vitals: { bp: "120/80" } }, [])) !== JSON.stringify(buildRequest({ ...base, vitals: { bp: "154/94" } }, [])))

// ── how the Vital and laboratory check reads ───────────────────────────────────────────────────────
const result = (ctx: Record<string, unknown>, alerts: unknown[] = []) =>
  ({ status: "ok", check_status: "complete", partial_reasons: [], alerts, rule_set_version: "t", engine_version: "t", items: [], coverage: {}, context: ctx }) as unknown as SmartRxResult
const vitalCheck = (r: SmartRxResult, details?: any, snapshot?: any) => deriveSafetyChecks(r, details, snapshot).find((c) => c.id === "vital_lab_checks")!

const infantNoWeight = vitalCheck(result({ age_years: 0 }), {}, { age: 0 })
check("an infant with no weight is Insufficient data, never Passed", infantNoWeight.status === "insufficient_data" && /weight/i.test(infantNoWeight.detail), JSON.stringify(infantNoWeight))
const infantWithWeight = vitalCheck(result({ age_years: 0, vitals: { pulse: 130 } }), { weightKg: 3.5 }, { age: 0, weightKg: 3.5 })
check("an infant with a weight and vitals is reviewed", infantWithWeight.status === "passed", JSON.stringify(infantWithWeight))
const adultVitals = vitalCheck(result({ age_years: 62, vitals: { systolic_bp: 154, diastolic_bp: 94 } }), {}, { age: 62 })
check("an adult with vitals sent is reviewed and says which", adultVitals.status === "passed" && /systolic bp/.test(adultVitals.detail), JSON.stringify(adultVitals))
const adultNothing = vitalCheck(result({ age_years: 62 }), {}, { age: 62 })
check("an adult with no vitals and no labs is Insufficient data", adultNothing.status === "insufficient_data", JSON.stringify(adultNothing))
const flagged = vitalCheck(result({ age_years: 62, vitals: { systolic_bp: 190 } }, [{ id: "a", check: "vital", severity: "warning", drug_name: "X", title: "t", message: "m", is_blocking: false }]), {}, { age: 62 })
check("a vital-triggered alert flags the check", flagged.status === "warning", JSON.stringify(flagged))

// ── richer check results: rationale, evidence, remediations ────────────────────────────────────────
{
  const al = { id: "allergy-0-PEN", check: "allergy", drug_name: "Augmentin", severity: "critical", title: "t", message: "Penicillin allergy recorded.", recommendation: "Choose a non-penicillin.", source_ref: "CDSCO-123", provenance: "cited", is_blocking: false }
  const withAlert = deriveSafetyChecks({ ...result({}, [al]), rule_set_version: "v9" } as any).find((c) => c.id === "allergy_screening")!
  check("an alert becomes the rationale", withAlert.rationale.includes("Penicillin allergy"))
  check("its source and rule set are listed as evidence", withAlert.evidence.some((e) => e.label === "CDSCO-123") && withAlert.evidence.some((e) => e.label.includes("v9")))
  check("the engine's recommendation is the remediation", withAlert.remediations.includes("Choose a non-penicillin."))
  check("the alert ids are kept", eq(withAlert.alertIds, ["allergy-0-PEN"]))
  const missing = deriveSafetyChecks(result({})).find((c) => c.id === "renal_safety")!
  check("a check that could not run says what to supply", missing.status === "insufficient_data" && missing.remediations.some((r) => /creatinine/i.test(r)) && /did not run/.test(missing.rationale))
}

console.log(failed ? `\n${failed} FAILED` : "\nall passed")
process.exit(failed ? 1 : 0)
