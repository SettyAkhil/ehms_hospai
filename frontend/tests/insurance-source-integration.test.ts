import "./shim"
import { InsuranceEngineService as E, classifyDocument } from "../src/services/insuranceDb"
import { BillingDatabase } from "../src/services/billingDb"
import {
  computeSourceHash,
  fetchHospAiDischargeSummarySource,
  getBillingSourceSnapshot,
} from "../src/utils/insuranceSourceDocs"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

;(async () => {
  // Seed a realistic case + billing claim matching CLM-2026-000014 structure
  const billingClaim = {
    id: "CLM-2026000014",
    invoiceNo: "INV-2026-0840",
    patientId: "ER-PAT-100008",
    patientName: "gowtham nandha",
    mrn: "100008",
    encounterId: "ADM-11",
    encounterType: "IP" as const,
    department: "General Surgery",
    attendingDoctor: "Dr. Ravi Kumar",
    dateOfService: "2026-11-30",
    insuranceProvider: "Kalpra Tech",
    policyNumber: "CARE-TEST-2026-008",
    status: "In Review" as const,
    totalAmount: 660,
    patientPortion: 453,
    items: [
      {
        id: "ITEM-1",
        description: "Room & Bed Charges: General Ward",
        category: "Room / Bed Charges",
        quantity: 1,
        unitPrice: 200,
        total: 200,
        insuranceCovered: 200,
        patientPayable: 0,
      },
      {
        id: "ITEM-2",
        description: "Room & Bed Charges: Cardiac ICU (CCU)",
        category: "Room / Bed Charges",
        quantity: 1,
        unitPrice: 230,
        total: 230,
        insuranceCovered: 230,
        patientPayable: 0,
      },
      {
        id: "ITEM-3",
        description: "Surgical Consumables & Dressing",
        category: "Consumables",
        quantity: 1,
        unitPrice: 230,
        total: 230,
        insuranceCovered: 0,
        patientPayable: 230,
      },
    ],
    createdAt: "2026-11-30T09:00:00.000Z",
    updatedAt: "2026-11-30T09:00:00.000Z",
  }
  localStorage.setItem("hosp_billing_claims_inr_v11", JSON.stringify([billingClaim]))

  const cases = [
    {
      id: "CLM-2026-000014",
      billingClaimId: "CLM-2026000014",
      invoiceNo: "INV-2026-0840",
      encounterId: "ADM-11",
      patientId: "ER-PAT-100008",
      patientName: "gowtham nandha",
      mrn: "100008",
      age: 35,
      gender: "Male",
      phone: "9999999999",
      encounterType: "IP",
      department: "General Surgery",
      attendingDoctor: "Dr. Ravi Kumar",
      dateOfService: "2026-11-30",
      admissionDate: "2026-11-30",
      claimType: "Cashless",
      policy: {
        insurerId: "INS-1",
        insurerName: "Kalpra Tech",
        policyNumber: "CARE-TEST-2026-008",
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
      totalHospitalBill: 660,
      packageBaseAmount: 0,
      approvedPreAuthAmount: 80000,
      consumedBillAmount: 660,
      nonPayableAmount: 230,
      patientShareAmount: 230,
      finalClaimAmount: 430,
      status: "DISCHARGE_INITIATED",
      documents: [
        {
          id: "DOC-0ds1e7h",
          category: "Patient",
          documentType: "Patient ID Proof (Aadhaar / PAN)",
          label: "Patient ID Proof (Aadhaar / PAN)",
          isMandatory: true,
          isUploaded: true,
          status: "Verified",
          version: 2,
          fileName: "aadhar for test.jpg",
        },
        {
          id: "DOC-xat5n63",
          category: "Discharge",
          documentType: "Discharge Summary",
          label: "Discharge Summary",
          isMandatory: true,
          isUploaded: true,
          status: "Uploaded",
          version: 1,
          fileName: "discharge-summary-CLM-2026-000014.pdf",
          sourceModule: "HospAI Clinical Summaries",
        },
        {
          id: "DOC-l74b9ak",
          category: "Billing",
          documentType: "Final Bill",
          label: "Final Bill",
          isMandatory: true,
          isUploaded: true,
          status: "Uploaded",
          version: 0,
          fileName: "INV-2026-0840-final-bill.pdf",
          sourceModule: "Billing",
        },
        {
          id: "DOC-qcnb3ob",
          category: "Billing",
          documentType: "Final Itemised Bill",
          label: "Final Itemised Bill",
          isMandatory: true,
          isUploaded: true,
          status: "Uploaded",
          version: 0,
          fileName: "INV-2026-0840-itemised-bill.pdf",
          sourceModule: "Billing",
        },
      ],
      queries: [],
      auditTrail: [],
      createdAt: "2026-11-30T09:00:00.000Z",
      updatedAt: "2026-11-30T09:00:00.000Z",
    },
  ]
  localStorage.setItem("hospai_insurance_cases_v2", JSON.stringify(cases))

  // Test A: HospAI Discharge Summary retrieval & manual verification (no auto-verify)
  // Seed a matching HospAI discharged patient record so compileDischargeSummary finds ADM-11
  localStorage.setItem(
    "hospai_discharged_patients_v3",
    JSON.stringify([
      {
        id: "ADM-11",
        patientId: "ER-PAT-100008",
        patientName: "gowtham nandha",
        admissionDate: "2026-11-30",
        dischargeDate: "2026-12-01",
        ward: "General Surgery",
        bedNo: "2",
        roomNo: "201",
        attendingDoctor: "Dr. Ravi Kumar",
        diagnosis: "Inguinal Hernia",
        condition: "Stable",
        dischargeType: "Normal Discharge",
      },
    ]),
  )
  const loaded = E.getClaimById("CLM-2026-000014")!
  const hospSrc = await fetchHospAiDischargeSummarySource(loaded)
  assert(hospSrc.contentHash.length === 16, "Expected deterministic HospAI content hash")
  const afterCompile = E.compileAndAttachDischargeSummary("CLM-2026-000014", undefined, {
    contentHash: hospSrc.contentHash,
    sourceRecordId: hospSrc.sourceRecordId,
  })
  const dsDocs = afterCompile.documents.filter((d) => classifyDocument(d.documentType).key === "discharge-summary")
  assert(dsDocs.length === 1, "No duplicate Discharge Summary allowed")
  assert(dsDocs[0].status === "Uploaded", `Discharge Summary must NOT auto-verify; got ${dsDocs[0].status}`)

  // Test B & C: Billing Final Bill & Final Itemised Bill retrieval, reconciliation & no auto-verify
  const billSnap = getBillingSourceSnapshot(afterCompile)
  assert(billSnap.bill.totalAmount === 660, `Expected 660 total, got ${billSnap.bill.totalAmount}`)
  const afterBill = E.generateFinalBill("CLM-2026-000014", {
    invoiceNo: billSnap.invoiceNo,
    finalBillHash: billSnap.finalBillHash,
    itemisedBillHash: billSnap.itemisedBillHash,
    sourceRecordId: billSnap.sourceRecordId,
  })
  assert(afterBill.invoiceNo === "INV-2026-0840", "Invoice number INV-2026-0840 must be preserved")
  const fb = afterBill.documents.find((d) => d.documentType === "Final Bill")!
  const ib = afterBill.documents.find((d) => d.documentType === "Final Itemised Bill")!
  assert(fb.status === "Uploaded", `Final Bill must NOT auto-verify; got ${fb.status}`)
  assert(ib.status === "Uploaded", `Final Itemised Bill must NOT auto-verify; got ${ib.status}`)

  // Manual verification of all 3 documents transitions status to FINAL_BILL_READY
  E.verifyDocument("CLM-2026-000014", dsDocs[0].id, true)
  E.verifyDocument("CLM-2026-000014", fb.id, true)
  const afterAllVerified = E.verifyDocument("CLM-2026-000014", ib.id, true)
  assert(afterAllVerified.status === "FINAL_BILL_READY", `Expected FINAL_BILL_READY, got ${afterAllVerified.status}`)

  // Test D: Source change detection invalidates Verified status & preserves verificationHistory
  const newHash = computeSourceHash({ changed: true })
  const afterChange = E.syncSourceDocumentHashes("CLM-2026-000014", [
    { docId: fb.id, contentHash: newHash, sourceModule: "Billing" },
  ])
  const fbChanged = afterChange.documents.find((d) => d.id === fb.id)!
  assert(fbChanged.status === "Uploaded" && fbChanged.needsReverification === true, "Expected re-verification required after source change")
  assert((fbChanged.verificationHistory?.length || 0) >= 2, "Expected preserved verificationHistory")

  // Re-verify and check Test E readiness
  const finalClaim = E.verifyDocument("CLM-2026-000014", fb.id, true)
  const readiness = E.dischargeReadiness(finalClaim)
  assert(readiness.missingDocuments.length === 0, `Expected 0 missing mandatory docs, got ${readiness.missingDocuments.join(", ")}`)

  console.log("PASS  HospAI & Billing source integration tests A-E (6/6)")
})()
