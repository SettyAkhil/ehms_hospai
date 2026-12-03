import assert from "node:assert/strict"
import { InsuranceEngineService as E } from "../src/services/insuranceDb"
import { BillingDatabase } from "../src/services/billingDb"
import { BedDatabase } from "../src/services/bedDb"
import { PharmacyDatabase } from "../src/services/pharmacyDb"

function setupMocks() {
  const store = new Map<string, string>()
    ; (globalThis as any).localStorage = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    }
  BillingDatabase.getClaims = () => []
  BillingDatabase.getDepartmentCharges = () => []
  BedDatabase.getBeds = () => []
  BedDatabase.getDischargedPatients = () => []
  PharmacyDatabase.getBills = () => []
  PharmacyDatabase.getPrescriptions = () => []
}

// Test 1: Complete admission record matched strictly by encounterId (does not mix earlier encounter)
{
  setupMocks()
  const c: any = {
    id: "CLM-DISC-1",
    patientId: "PAT-D1",
    patientName: "Complete Patient",
    mrn: "PAT-D1",
    encounterId: "ADM-202",
    admissionDate: "",
    attendingDoctor: "",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-1", roomCategoryEligible: "" },
    documents: [],
  }

  const emr = {
    admissions: [
      { id: 101, admission_no: "ADM-101", attending_doctor: "Dr. Wrong Encounter", admission_date: "2026-10-01T08:00:00Z", room_category: "General" },
      { id: 202, admission_no: "ADM-202", attending_doctor: "Dr. Meera Nair", admission_date: "2026-11-29T14:30:00Z", room_category: "ICU" },
    ],
    bed_allocations: [
      { admission_id: 101, bed_type: "General", ward: "Ward A", room_no: "101" },
      { admission_id: 202, bed_type: "ICU", ward: "ICU", room_no: "ICU-3" },
    ],
  }

  const ctx = E.resolveAdmissionClinicalContext(c, emr)
  assert.equal(ctx.consultant, "Dr. Meera Nair")
  assert.equal(ctx.admissionDate, "2026-11-29T14:30:00Z")
  assert.equal(ctx.roomCategory, "ICU")
  assert.equal(ctx.sources.consultant, "HospAI Admission")
  console.log("PASS Test 1: complete admission matched by encounterId without mixing earlier encounter")
}

// Test 2: Incomplete admission record — missing fields return null (never inferred or fabricated)
{
  setupMocks()
  const c: any = {
    id: "CLM-DISC-2",
    patientId: "PAT-D2",
    patientName: "Incomplete Patient",
    mrn: "PAT-D2",
    encounterId: "ADM-999",
    admissionDate: "",
    attendingDoctor: "",
    policy: { insurerName: "Kalpra Tech", policyNumber: "POL-2", roomCategoryEligible: "" },
    documents: [],
  }

  const emr = {
    admissions: [
      { id: 999, admission_no: "ADM-999", attending_doctor: "", admission_date: "", room_category: "" },
    ],
    bed_allocations: [],
  }

  const ctx = E.resolveAdmissionClinicalContext(c, emr)
  assert.equal(ctx.consultant, null)
  assert.equal(ctx.admissionDate, null)
  assert.equal(ctx.roomCategory, null)
  console.log("PASS Test 2: incomplete admission returns null rather than placeholder/inferred values")
}
