import "./shim"
import { InsuranceEngineService as E, classifyDocument } from "../src/services/insuranceDb"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

;(async () => {
  // Seed a case with duplicate Discharge summary + Discharge Summary entries
  const cases = [
    {
      id: "CLM-2026-TESTDUP",
      billingClaimId: "",
      invoiceNo: "INV-2026-0840",
      encounterId: "ENC-1",
      patientId: "PAT-1",
      patientName: "Test Patient",
      mrn: "PAT-1",
      age: 40,
      gender: "Male",
      phone: "9999999999",
      encounterType: "IP",
      department: "General Surgery",
      dateOfService: "2026-12-01T00:00:00.000Z",
      claimType: "Cashless",
      policy: {
        insurerId: "INS-1",
        insurerName: "Kalpra Tech",
        policyNumber: "POL-1",
        coverageType: "Individual",
        sumInsured: 500000,
        balanceSumInsured: 500000,
        coPayPercent: 0,
        deductibleAmount: 0,
        roomRentLimitPerDay: 5000,
        icuLimitPerDay: 10000,
        preAuthRequired: true,
        policyStartDate: "2026-01-01",
        policyEndDate: "2026-12-31",
      },
      totalHospitalBill: 10000,
      packageBaseAmount: 0,
      approvedPreAuthAmount: 10000,
      consumedBillAmount: 10000,
      nonPayableAmount: 0,
      patientShareAmount: 0,
      finalClaimAmount: 10000,
      status: "DISCHARGE_INITIATED",
      documents: [
        {
          id: "DOC-xat5n63",
          category: "Discharge",
          documentType: "Discharge summary",
          label: "Discharge summary",
          isMandatory: true,
          isUploaded: true,
          status: "Verified",
          version: 1,
          fileName: "discharge-summary-CLM-2026-TESTDUP.pdf",
          uploadedAt: "2026-12-01T05:52:14.087Z",
          uploadedBy: "Insurance Desk",
        },
        {
          id: "DOC-ugl67cn",
          category: "Discharge",
          documentType: "Discharge Summary",
          label: "Discharge Summary",
          isMandatory: true,
          isUploaded: true,
          status: "Verified",
          version: 0,
          fileName: "discharge-summary-CLM-2026-TESTDUP.pdf",
          verifiedAt: "2026-12-01T05:52:08.883Z",
          verifiedBy: "Attending Physician / Medical Records",
        },
      ],
      queries: [],
      auditTrail: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ]

  localStorage.setItem("hospai_insurance_cases_v2", JSON.stringify(cases))

  const loaded = E.getClaimById("CLM-2026-TESTDUP")
  assert(loaded, "Expected test claim to load")

  const dsDocs = loaded!.documents.filter((d) => classifyDocument(d.documentType).key === "discharge-summary")
  assert(dsDocs.length === 1, `Expected 1 canonical Discharge Summary doc, got ${dsDocs.length}`)
  assert(dsDocs[0].id === "DOC-xat5n63", `Expected uploaded record DOC-xat5n63 to be preserved, got ${dsDocs[0].id}`)
  assert(dsDocs[0].documentType === "Discharge Summary", `Expected canonical documentType 'Discharge Summary', got ${dsDocs[0].documentType}`)
  assert(dsDocs[0].label === "Discharge Summary", `Expected canonical label 'Discharge Summary', got ${dsDocs[0].label}`)
  assert(dsDocs[0].status === "Verified" && dsDocs[0].isUploaded === true, "Expected Verified & isUploaded true")
  assert(dsDocs[0].verifiedBy === "Attending Physician / Medical Records", "Expected merged verifiedBy")

  // Re-running compileAndAttachDischargeSummary must not create a second entry
  E.compileAndAttachDischargeSummary("CLM-2026-TESTDUP")
  const afterCompile = E.getClaimById("CLM-2026-TESTDUP")!
  const dsAfterCompile = afterCompile.documents.filter((d) => classifyDocument(d.documentType).key === "discharge-summary")
  assert(dsAfterCompile.length === 1, `Expected 1 Discharge Summary after compile, got ${dsAfterCompile.length}`)

  // Readiness & mandatory counts should reflect 1 Discharge Summary
  const readiness = E.dischargeReadiness(afterCompile)
  const mandDs = afterCompile.documents.filter((d) => d.isMandatory && classifyDocument(d.documentType).key === "discharge-summary")
  assert(mandDs.length === 1, `Expected 1 mandatory Discharge Summary, got ${mandDs.length}`)
  assert(!readiness.missingDocuments.some((m) => /discharge summary/i.test(m)), "Discharge Summary should not be marked missing")

  console.log("PASS  Discharge Summary deduplication & readiness tests (5/5)")
})()
