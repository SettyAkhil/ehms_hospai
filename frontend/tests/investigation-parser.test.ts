import assert from "node:assert/strict"
import { localSplit, matchInvestigationCandidate, mergeRefinedLabTests, type InvestigationCatalogueItem } from "../src/lib/prescriptionAI"

const tests: Array<{ name: string; fn: () => void }> = []
function test(name: string, fn: () => void) {
  tests.push({ name, fn })
}

const CATALOGUE: InvestigationCatalogueItem[] = [
  { id: "LAB-1", code: "CBC", name: "Complete Blood Count (CBC)", category: "Pathology", department: "Laboratory", aliases: ["CBP", "Complete Blood Picture"], price: 350 },
  { id: "LAB-2", code: "LFT", name: "Liver Function Test (LFT)", category: "Pathology", department: "Laboratory", price: 650 },
  { id: "LAB-3", code: "RFT", name: "Renal Function Test (RFT)", category: "Pathology", department: "Laboratory", price: 600 },
  { id: "LAB-4", code: "HBA1C", name: "HbA1c", category: "Pathology", department: "Laboratory", price: null },
  { id: "RAD-1", code: "CXR-PA", name: "Chest X-Ray PA View", category: "Radiology", department: "Radiology", price: 500 },
  { id: "RAD-2", code: "CXR-LAT", name: "Chest X-Ray Lateral View", category: "Radiology", department: "Radiology", price: 500 },
]

test("single laboratory investigation", () => {
  const res = localSplit("Complete Blood Count (CBC)")
  assert.equal(res.labTests.length, 1)
  assert.match(res.labTests[0].name, /Complete Blood Count/i)
})

test("multiple comma-separated investigations", () => {
  const res = localSplit("Investigations:\nCBC, LFT, RFT")
  assert.equal(res.labTests.length, 3)
})

test("mixed medicine, lab, and radiology in same prescription", () => {
  const res = localSplit(
    "Diagnosis: Community-acquired pneumonia\n\nRx:\nAmoxicillin 500mg TDS 5 days\nParacetamol 650mg TDS 3 days\n\nInvestigations:\nComplete Blood Count (CBC)\nChest X-Ray PA View\nECG",
  )
  assert.equal(res.medications.length, 2)
  assert.equal(res.labTests.length, 3)
  assert.equal(res.labTests.find((t) => /Chest X-Ray/i.test(t.name))?.category, "Radiology")
  assert.equal(res.labTests.find((t) => /Complete Blood Count/i.test(t.name))?.category, "Pathology")
})

test("historical and negated investigations are not turned into orders", () => {
  const res = localSplit(
    "Rx:\nParacetamol 650mg TDS 3 days\nNo need for CBC today\nHistory of LFT done on 2025",
  )
  assert.equal(res.medications.length, 1)
  assert.equal(res.labTests.length, 0)
  assert.equal(res.unclassified.length, 2)
})

test("empty prescription returns empty lists", () => {
  const res = localSplit("")
  assert.equal(res.medications.length, 0)
  assert.equal(res.labTests.length, 0)
})

test("catalogue matching statuses: MATCHED, TARIFF_UNAVAILABLE, AMBIGUOUS, REQUIRES_CONFIRMATION, NOT_IN_CATALOGUE", () => {
  assert.equal(matchInvestigationCandidate("CBC", CATALOGUE).status, "MATCHED")
  assert.equal(matchInvestigationCandidate("CBP", CATALOGUE).status, "MATCHED")
  assert.equal(matchInvestigationCandidate("HbA1c", CATALOGUE).status, "TARIFF_UNAVAILABLE")
  assert.equal(matchInvestigationCandidate("CXR", CATALOGUE).status, "AMBIGUOUS")
  assert.equal(matchInvestigationCandidate("Chest X-Ray", CATALOGUE).status, "REQUIRES_CONFIRMATION")
  assert.equal(matchInvestigationCandidate("Unknown Exotic Assay", CATALOGUE).status, "NOT_IN_CATALOGUE")
})

test("async AI refinement cannot restore negated, historical, duplicate, or clinician-removed investigations", () => {
  const sheet = "Investigations:\nNo need for CBC today\nHistory of LFT done on 2025\nRFT\nChest X-Ray PA View"
  const instant = localSplit(sheet)
  const aiRefined = [
    { name: "CBC", urgency: "Routine" as const },
    { name: "LFT", urgency: "Routine" as const },
    { name: "RFT", urgency: "Routine" as const },
    { name: "RFT", urgency: "STAT" as const },
    { name: "Chest X-Ray PA View", urgency: "Routine" as const },
  ]
  const removed = new Set(["chest x-ray pa view"])
  const merged = mergeRefinedLabTests(aiRefined, instant.labTests, sheet, removed)
  assert.deepEqual(merged.map((t) => t.name), ["RFT"])
})

let failed = 0
for (const t of tests) {
  try {
    t.fn()
    console.log("PASS ", t.name)
  } catch (err) {
    failed++
    console.error("FAIL ", t.name, err)
  }
}
if (failed) process.exit(1)
console.log("ALL INVESTIGATION PARSER CHECKS PASSED")
