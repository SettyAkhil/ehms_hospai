import "./shim"
import { InsuranceEngineService as E } from "../src/services/insuranceDb"
import { BillingDatabase, type ClaimRecord } from "../src/services/billingDb"
import { PharmacyDatabase, type AppPharmacyBill, type AppPrescription } from "../src/services/pharmacyDb"
import { BedDatabase, type BedRecord } from "../src/services/bedDb"
import { stepEvidence } from "../src/components/insurance/deskGuide"

const results: string[] = []
const ok = (m: string) => {
  results.push("PASS  " + m)
  console.log("PASS  " + m)
}
const bad = (m: string, e: unknown) => {
  results.push("FAIL  " + m + " -> " + ((e as Error)?.message || e))
  console.error("FAIL  " + m + " -> ", e)
}

async function step(name: string, fn: () => unknown) {
  try {
    await fn()
    ok(name)
  } catch (e) {
    bad(name, e)
  }
}

; (async () => {
  console.log("Starting Comprehensive Treatment / Surgery & Running Ledger E2E Tests...")

  // Setup test patient and case
  const testPatient = {
    patientId: "UMR-TEST-501",
    patientName: "Vikram Malhotra",
    mrn: "MRN-501",
    encounterId: "ENC-IP-501",
    encounterType: "IP" as const,
    department: "Surgery" as const,
    admissionDate: "2026-11-28",
  }

  const policy = {
    insurerName: "Star Health & Allied Insurance",
    tpaName: "MediAssist TPA",
    policyNumber: "STAR-POL-2026-999",
    memberId: "MEM-STAR-501",
    sumInsured: 1000000,
    copayPercentage: 10,
    preAuthRequired: true,
  }

  let caseId = ""

  await step("1. Open encounter case for inpatient admission", () => {
    const c = E.openEncounterCase(testPatient, policy)
    caseId = c.id
    if (!caseId) throw new Error("Case ID not generated")
    if (c.status !== "ELIGIBILITY_PENDING") throw new Error(`Status is ${c.status}`)
  })

  await step("2. Verify eligibility and approve Pre-Authorisation (Limit: ₹1,50,000)", () => {
    E.recordEligibility(caseId, {
      status: "Eligible",
      balanceAvailable: 1000000,
      inNetwork: true,
    } as any)

    E.savePreAuthDraft(caseId, {
      diagnosis: "Acute Cholecystitis with Gallstones",
      clinicalSummary: "Laparoscopic Cholecystectomy scheduled",
      treatingDoctor: "Dr. Arvind Rao",
      admissionType: "Planned",
      procedureCodes: ["B-11"],
      estimatedOtherCharges: 150000,
      estimatedHospitalStayDays: 4,
    })

    const claim = E.getClaimById(caseId)!
    claim.documents.forEach((d) => {
      if (d.isMandatory) {
        E.uploadDocument(caseId, d.id, "preauth-doc.pdf")
        E.verifyDocument(caseId, d.id, true)
      }
    })

    E.submitPreAuth(caseId, "Portal", "PA-REQ-501")
    E.recordPreAuthResponse(caseId, {
      outcome: "Approved",
      amount: 150000,
      approvalCode: "STAR-AUTH-88210",
      note: "Approved for Lap Cholecystectomy up to ₹1,50,000",
    })

    const updated = E.getClaimById(caseId)!
    if (updated.status !== "TREATMENT_IN_PROGRESS") {
      throw new Error(`Expected TREATMENT_IN_PROGRESS, got ${updated.status}`)
    }
    if (updated.approvedPreAuthAmount !== 150000) {
      throw new Error(`Expected approvedPreAuthAmount 150000, got ${updated.approvedPreAuthAmount}`)
    }
  })

  await step("3. Empty ledger check before charges are accrued", () => {
    const c = E.getClaimById(caseId)!
    const ledger = E.getPatientTreatmentExpenses(c)
    if (ledger.hospitalCharges !== 0) throw new Error("Expected 0 hospital charges initially")
    if (ledger.pharmacyCharges !== 0) throw new Error("Expected 0 pharmacy charges initially")
    if (ledger.totalBilledAmount !== 0) throw new Error("Expected 0 total billed initially")
    if (ledger.remainingLimit !== 150000) throw new Error(`Expected remainingLimit 150000, got ${ledger.remainingLimit}`)
    if (ledger.isOverLimit) throw new Error("Should not be over limit initially")
  })

  await step("4. Treatment completion is BLOCKED when no clinical/billing records exist", () => {
    try {
      E.completeTreatment(caseId, { notes: "Premature attempt" })
      throw new Error("Should have thrown error when no treatment records exist")
    } catch (e: any) {
      if (!e.message.includes("No treatment or hospital billing records found")) {
        throw new Error(`Unexpected error message: ${e.message}`)
      }
    }
  })

  await step("5. Record actual hospital billing items (Consultation, OT, Surgeon, Bed)", () => {
    // Add central billing claim with clinical items
    const billingClaim: ClaimRecord = {
      id: "BILL-IP-501",
      invoiceNo: "INV-IP-501",
      encounterId: "ENC-IP-501",
      patientId: testPatient.patientId,
      patientName: testPatient.patientName,
      mrn: testPatient.mrn,
      age: 45,
      gender: "Male",
      phone: "9876543210",
      department: "Surgery",
      attendingDoctor: "Dr. Arvind Rao",
      dateOfService: "2026-11-28",
      insuranceProvider: policy.insurerName,
      policyNumber: policy.policyNumber,
      status: "Submitted",
      preAuthCode: "STAR-AUTH-88210",
      items: [
        {
          id: "SRV-OT-1",
          description: "Operation Theatre Major Charges (Lap Chole)",
          category: "OT Charges",
          quantity: 1,
          unitPrice: 45000,
          total: 45000,
          insuranceCovered: 45000,
          patientPayable: 0,
        },
        {
          id: "SRV-SURG-1",
          description: "Chief Surgeon Fee - Laparoscopic Cholecystectomy",
          category: "Surgeon Fees",
          quantity: 1,
          patientPayable: 0,
          unitPrice: 40000,
          total: 40000,
          insuranceCovered: 400
        },
        {
          id: "SRV-ANES-1",
          description: "Anesthesia Charges & Monitoring",
          category: "Doctor Visit",
          quantity: 1,
          unitPrice: 15000,
          total: 15000,
          insuranceCovered: 15000,
          patientPayable: 0,
        },
        {
          id: "SRV-BED-1",
          description: "Deluxe Private Room Bed Charges (2 Days)",
          category: "Room & Bed",
          quantity: 2,
          unitPrice: 6000,
          total: 12000,
          insuranceCovered: 12000,
          patientPayable: 0,
        },
      ],
      totalAmount: 112000,
      patientPortion: 11200,
      createdAt: "2026-11-28T10:00:00Z",
    }
    BillingDatabase.createClaim(billingClaim)

    // Add an un-invoiced department charge from Laboratory using official storage key
    BillingDatabase.createDepartmentCharge({
      patientId: testPatient.patientId,
      mrn: testPatient.mrn,
      patientName: testPatient.patientName,
      age: 45,
      gender: "Male",
      phone: "9876543210",
      encounterId: "ENC-IP-501",
      department: "Laboratory" as any,
      dateOfService: "2026-11-29",
      insuranceProvider: policy.insurerName,
      policyNumber: policy.policyNumber,
      attendingDoctor: "Dr. Arvind Rao",
      diagnosisCodes: ["K80.20"],
      items: [
        {
          id: "LAB-CBC-1",
          description: "Complete Blood Count (CBC) with Platelets",
          category: "Laboratory",
          quantity: 1,
          unitPrice: 1200,
          total: 1200,
          insuranceCovered: 1200,
          patientPayable: 0,
        },
        {
          id: "LAB-LFT-1",
          description: "Liver Function Tests (LFT)",
          category: "Laboratory",
          quantity: 1,
          unitPrice: 2800,
          total: 2800,
          insuranceCovered: 2800,
          patientPayable: 0,
        },
      ],
      subtotal: 4000,
      totalAmount: 4000,
      status: "Accumulating Charges",
    })

    // Verify hospital items appear in ledger without duplication
    const c = E.getClaimById(caseId)!
    const ledger = E.getPatientTreatmentExpenses(c)
    if (ledger.hospitalCharges !== 116000) {
      throw new Error(`Expected hospital charges 116000 (112000 + 4000), got ${ledger.hospitalCharges}`)
    }
    if (ledger.hospitalItems.length !== 6) {
      throw new Error(`Expected 6 hospital items, got ${ledger.hospitalItems.length}`)
    }
  })

  await step("6. Prescribe medicines in Pharmacy and verify UN-DISPENSED prescriptions do NOT count", () => {
    const rxs = PharmacyDatabase.getPrescriptions()
    const undispensedRx: AppPrescription = {
      id: "RX-UNDISP-501",
      patientId: testPatient.patientId,
      patientName: testPatient.patientName,
      uhid: testPatient.patientId,
      doctorId: "DOC-1",
      doctorName: "Dr. Arvind Rao",
      department: "Surgery",
      date: "2026-11-29",
      sourceType: "DIGITAL",
      priority: "Normal",
      status: "Approved",
      dispensingStatus: "Waiting", // NOT dispensed
      items: [
        {
          id: "RXI-1",
          medicineName: "Inj. Meropenem 1g",
          dosage: "1g IV TDS",
          duration: "3 days",
          quantity: 9,
          substitutionAllowed: false,
        },
      ],
      createdAt: "2026-11-29T08:00:00Z",
    }
    rxs.push(undispensedRx)
    PharmacyDatabase.savePrescriptions(rxs)

    const c = E.getClaimById(caseId)!
    const ledger = E.getPatientTreatmentExpenses(c)
    if (ledger.pharmacyCharges !== 0) {
      throw new Error(`Un-dispensed prescription was counted! pharmacyCharges is ${ledger.pharmacyCharges}`)
    }
    if (ledger.pharmacyItems.length !== 0) {
      throw new Error(`Un-dispensed items appeared in ledger! count is ${ledger.pharmacyItems.length}`)
    }
  })

  await step("7. Dispense medicines in Pharmacy and verify ledger updates automatically", () => {
    // Pharmacy bills representing actually dispensed medicines
    PharmacyDatabase.savePrescriptions([
      ...PharmacyDatabase.getPrescriptions(),
      {
        id: "RX-DISP-501",
        patientId: testPatient.patientId,
        patientName: testPatient.patientName,
        uhid: testPatient.patientId,
        visitId: "IP-501",
        doctorName: "Dr. Arvind Rao",
        date: "2026-11-29",
        status: "Dispensed",
        dispensingStatus: "Dispensed",
        items: [],
        createdAt: "2026-11-29T13:00:00Z",
      } as unknown as AppPrescription,
    ])
    const bills = PharmacyDatabase.getBills()
    const dispensedBill: AppPharmacyBill = {
      id: "PHARM-BILL-501",
      billNumber: "PB-2026-901",
      patientId: testPatient.patientId,
      patientName: testPatient.patientName,
      uhid: testPatient.patientId,
      doctorName: "Dr. Arvind Rao",
      department: "Surgery",
      billType: "IP_Ward",
      paymentStatus: "Insurance Pending",
      prescriptionId: "RX-DISP-501",
      items: [
        {
          medicineId: "MED-CEFT-1",
          medicineName: "Inj. Ceftriaxone 1g IV",
          batchNumber: "BAT-9921",
          expiryDate: "2027-10",
          quantity: 4,
          unitPrice: 450,
          grossAmount: 1800,
          discount: 0,
          taxableAmount: 1800,
          cgstAmount: 0,
          sgstAmount: 0,
          tax: 0,
          totalPrice: 1800,
        },
        {
          medicineId: "MED-PANT-1",
          medicineName: "Inj. Pantoprazole 40mg IV",
          batchNumber: "BAT-7734",
          expiryDate: "2027-08",
          quantity: 4,
          unitPrice: 250,
          grossAmount: 1000,
          discount: 0,
          taxableAmount: 1000,
          cgstAmount: 0,
          sgstAmount: 0,
          tax: 0,
          totalPrice: 1000,
        },
        {
          medicineId: "MED-PCM-1",
          medicineName: "IV Paracetamol Infusion 100ml",
          batchNumber: "BAT-4412",
          expiryDate: "2027-12",
          quantity: 6,
          unitPrice: 300,
          grossAmount: 1800,
          discount: 0,
          taxableAmount: 1800,
          cgstAmount: 0,
          sgstAmount: 0,
          tax: 0,
          totalPrice: 1800,
        },
      ],
      subTotal: 4600,
      discount: 0,
      tax: 0,
      taxableTotal: 4600,
      cgstTotal: 0,
      sgstTotal: 0,
      totalAmount: 4600,
      createdBy: "Pharmacist Rajesh",
      createdAt: "2026-11-29T14:00:00Z",
    }
    bills.push(dispensedBill)
    PharmacyDatabase.saveBills(bills)

    // Re-evaluate ledger
    const c = E.getClaimById(caseId)!
    const ledger = E.getPatientTreatmentExpenses(c)
    if (ledger.pharmacyCharges !== 4600) {
      throw new Error(`Expected pharmacy charges 4600, got ${ledger.pharmacyCharges}`)
    }
    if (ledger.pharmacyItems.length !== 3) {
      throw new Error(`Expected 3 dispensed pharmacy items, got ${ledger.pharmacyItems.length}`)
    }
    if (ledger.totalBilledAmount !== 120600) {
      throw new Error(`Expected total billed 120600 (116000 + 4600), got ${ledger.totalBilledAmount}`)
    }
    if (ledger.remainingLimit !== 29400) {
      throw new Error(`Expected remaining limit 29400 (150000 - 120600), got ${ledger.remainingLimit}`)
    }
    if (ledger.isOverLimit) throw new Error("Should not be over limit yet (120600 <= 150000)")
  })

  await step("8. Exceed approved limit and trigger enhancement request", () => {
    // Add additional surgical ICU and high-end antibiotics
    const packet = BillingDatabase.getDepartmentCharges().find((d) => d.encounterId === "ENC-IP-501")!
    BillingDatabase.createDepartmentCharge({
      patientId: testPatient.patientId,
      mrn: testPatient.mrn,
      patientName: testPatient.patientName,
      age: 45,
      gender: "Male",
      phone: "9876543210",
      encounterId: "ENC-IP-501",
      department: "ICU" as any,
      dateOfService: "2026-11-30",
      insuranceProvider: policy.insurerName,
      policyNumber: policy.policyNumber,
      attendingDoctor: "Dr. Arvind Rao",
      diagnosisCodes: ["K80.20"],
      items: [
        ...packet.items,
        {
          id: "ICU-CARE-1",
          description: "Post-Operative Surgical ICU Day Care & Monitoring",
          category: "ICU Charges",
          quantity: 2,
          unitPrice: 18000,
          total: 36000,
          insuranceCovered: 36000,
          patientPayable: 0,
        },
      ],
      subtotal: 36000,
      totalAmount: 36000,
      status: "Accumulating Charges",
    })

    // Re-evaluate ledger: 120600 + 36000 = 156600 (exceeds 150000 by 6600)
    const c = E.getClaimById(caseId)!
    const ledger = E.getPatientTreatmentExpenses(c)
    if (ledger.totalBilledAmount !== 156600) {
      throw new Error(`Expected total billed 156600, got ${ledger.totalBilledAmount}`)
    }
    if (!ledger.isOverLimit) {
      throw new Error("Expected isOverLimit to be true when total billed > approvedPreAuth")
    }
    if (ledger.remainingLimit !== 0) {
      throw new Error(`Expected remaining limit 0, got ${ledger.remainingLimit}`)
    }

    // Request enhancement to ₹1,80,000
    E.requestEnhancement(caseId, 180000, "Extended post-operative surgical ICU stay required")
    const afterReq = E.getClaimById(caseId)!
    const enh = afterReq.preAuth?.enhancements.find((e) => e.status === "Requested")
    if (!enh || enh.amount !== 180000) {
      throw new Error("Enhancement not found or amount incorrect")
    }

    // Insurer approves enhancement
    E.resolveEnhancement(caseId, true, 180000)
    const afterApproval = E.getClaimById(caseId)!
    if (afterApproval.approvedPreAuthAmount !== 180000) {
      throw new Error(`Expected approved amount 180000, got ${afterApproval.approvedPreAuthAmount}`)
    }
    const freshLedger = E.getPatientTreatmentExpenses(afterApproval)
    if (freshLedger.isOverLimit) {
      throw new Error("Should no longer be over limit after enhancement approval")
    }
    if (freshLedger.remainingLimit !== 23400) {
      throw new Error(`Expected remaining limit 23400 (180000 - 156600), got ${freshLedger.remainingLimit}`)
    }
  })

  await step("9. Treatment Completion action and transition to Discharge & Final Bill", () => {
    // Desk step evidence before completion
    const cBefore = E.getClaimById(caseId)!
    if (stepEvidence(cBefore, "treatment") !== false) {
      throw new Error("Treatment should not be marked evidence-complete before treatment completion")
    }

    // Mark treatment completed
    E.completeTreatment(caseId, {
      completedBy: "Dr. Arvind Rao",
      notes: "Laparoscopic cholecystectomy completed successfully. Post-op recovery in SICU satisfactory. Stable for discharge.",
    })

    const cAfter = E.getClaimById(caseId)!
    if (cAfter.status !== "DISCHARGE_INITIATED") {
      throw new Error(`Expected status DISCHARGE_INITIATED, got ${cAfter.status}`)
    }
    if (!cAfter.treatmentCompletedAt) {
      throw new Error("treatmentCompletedAt timestamp was not recorded")
    }
    if (stepEvidence(cAfter, "treatment") !== true) {
      throw new Error("Treatment step evidence should be true after completion with records")
    }
  })

  await step("10. Generate Final Bill and Discharge Summary", () => {
    // Generate consolidated final bill
    E.generateFinalBill(caseId)
    const cWithBill = E.getClaimById(caseId)!
    if (!cWithBill.invoiceNo) {
      throw new Error("Invoice number was not assigned")
    }
    if (cWithBill.totalHospitalBill !== 156600) {
      throw new Error(`Expected totalHospitalBill 156600, got ${cWithBill.totalHospitalBill}`)
    }
    // generated documents wait for a person to verify them; the case must not move on by itself
    const billTypes = ["Final Bill", "Final Itemised Bill"]
    for (const type of billTypes) {
      const doc = cWithBill.documents.find((d) => d.documentType === type)
      if (!doc || doc.status !== "Uploaded") throw new Error(`${type} should await verification, got ${doc?.status}`)
    }

    // Compile and attach discharge summary
    E.compileAndAttachDischargeSummary(caseId, "Patient discharged in stable hemodynamic condition. Oral diet tolerated.")
    const awaiting = E.getClaimById(caseId)!
    if (awaiting.status !== "DISCHARGE_INITIATED") {
      throw new Error(`Unverified documents must not make the bill ready, got ${awaiting.status}`)
    }

    for (const type of ["Discharge Summary", ...billTypes]) {
      const doc = awaiting.documents.find((d) => d.documentType === type)
      if (!doc) throw new Error(`${type} is missing`)
      E.verifyDocument(caseId, doc.id, true)
    }
    const cFinal = E.getClaimById(caseId)!
    if (cFinal.status !== "FINAL_BILL_READY") {
      throw new Error(`Expected FINAL_BILL_READY, got ${cFinal.status}`)
    }
    if (stepEvidence(cFinal, "discharge") !== true) {
      throw new Error("Discharge step evidence should be true after final bill and discharge summary")
    }
  })

  await step("11. Verify document count integrity (uploaded + toUpload === docsTotal)", () => {
    const c = E.getClaimById(caseId)!
    const docsTotal = c.documents.length
    const uploadedCount = c.documents.filter((d) => d.isUploaded).length
    const verifiedCount = c.documents.filter((d) => d.isUploaded && d.status === "Verified").length
    const toUploadCount = c.documents.filter((d) => !d.isUploaded).length

    if (uploadedCount + toUploadCount !== docsTotal) {
      throw new Error(`Inconsistent document counts: uploaded(${uploadedCount}) + toUpload(${toUploadCount}) !== total(${docsTotal})`)
    }
    if (verifiedCount > uploadedCount) {
      throw new Error(`Verified count (${verifiedCount}) cannot exceed uploaded count (${uploadedCount})`)
    }
  })

  await step("12. Progression to Claim Submission", () => {
    const c = E.getClaimById(caseId)!
    // Verify any remaining mandatory documents
    c.documents.forEach((d) => {
      if (d.isMandatory && d.status !== "Verified") {
        E.uploadDocument(caseId, d.id, "mandatory-claim-doc.pdf")
        E.verifyDocument(caseId, d.id, true)
      }
    })

    E.submitClaim(caseId, "Portal", "STAR-FINAL-CLM-501")
    const submittedCase = E.getClaimById(caseId)!
    if (submittedCase.status !== "CLAIM_SUBMITTED") {
      throw new Error(`Expected CLAIM_SUBMITTED, got ${submittedCase.status}`)
    }
    if (stepEvidence(submittedCase, "submission") !== true) {
      throw new Error("Submission step evidence should be true")
    }
  })

  const failed = results.filter((r) => r.startsWith("FAIL")).length
  console.log(`Summary: ${results.length - failed} of ${results.length} treatment & surgery workflow checks passed`)
  process.exit(failed ? 1 : 0) // the billing services keep timers running
})()
