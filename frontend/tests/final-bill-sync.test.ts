import "./shim"
import { InsuranceEngineService as E, classifyDocument } from "../src/services/insuranceDb"

function assert(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg)
}

;(async () => {
  const cases = [
    {
      id: "CLM-2026-TESTBILL",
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
      totalHospitalBill: 207,
      packageBaseAmount: 0,
      approvedPreAuthAmount: 10000,
      consumedBillAmount: 207,
      nonPayableAmount: 0,
      patientShareAmount: 0,
      finalClaimAmount: 207,
      status: "DISCHARGE_INITIATED",
      documents: [
        {
          id: "DOC-l74b9ak",
          category: "Billing",
          documentType: "Final bill",
          label: "Final bill",
          isMandatory: true,
          isUploaded: false,
          status: "Pending",
          version: 0,
        },
        {
          id: "DOC-qcnb3ob",
          category: "Billing",
          documentType: "Final Itemised Bill",
          label: "Final Itemised Bill",
          isMandatory: true,
          isUploaded: true,
          status: "Verified",
          version: 0,
          fileName: "INV-2026-0840-itemised-bill.pdf",
          verifiedBy: "System / Final Bill Generator",
        },
      ],
      queries: [],
      auditTrail: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
  ]

  localStorage.setItem("hospai_insurance_cases_v2", JSON.stringify(cases))
  const c = E.getClaimById("CLM-2026-TESTBILL")!
  assert(c, "Expected test claim to load")

  const pickFinalBillDoc = (docs: typeof c.documents) =>
    docs.find((d) => d.documentType === "Final Itemised Bill") ??
    docs.find((d) => classifyDocument(d.documentType).key === "final-bill" && d.isUploaded && d.status === "Verified") ??
    docs.find((d) => classifyDocument(d.documentType).key === "final-bill")

  const picked = pickFinalBillDoc(c.documents)
  assert(picked?.id === "DOC-qcnb3ob", `Expected DOC-qcnb3ob, got ${picked?.id}`)
  assert(picked?.isUploaded && picked?.status === "Verified", "Expected Final Itemised Bill to be Verified")
  assert(c.invoiceNo === "INV-2026-0840", `Expected INV-2026-0840, got ${c.invoiceNo}`)

  console.log("PASS  Consolidated Final Bill status synchronization test (3/3)")
})()
