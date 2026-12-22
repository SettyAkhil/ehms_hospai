/**
 * Dispatch of one consultation sheet to the two departments that own its halves.
 *
 * Medicines  -> PharmacyDatabase as a prescription in the existing pharmacy queue.
 * Lab tests  -> LabOrderDatabase as an order that reception must bill before the
 *               laboratory can see it.
 *
 * Kept out of the portal component so the ordering and the audit trail are the
 * same no matter which screen triggers a dispatch, and so a failure on one half
 * is reported rather than leaving the caller guessing which department received
 * what.
 */

import { db, DBOPEncounter } from "./db"
import { AuditDatabase } from "./auditDb"
import { LabOrderDatabase, priceForTest } from "./labOrdersDb"
import { BillingDatabase } from "./billingDb"
import { OpReportsService } from "./opReportsDb"
import {
  isRadiologyTest,
  getModalityForTest,
  getRoomForModality,
} from "../utils/testClassifier"
import {
  ConsultationRecord,
  DoctorAccount,
  DoctorPortalDatabase,
} from "./doctorPortalDb"
import {
  AppPrescription,
  AppPrescriptionItem,
  PharmacyDatabase,
} from "./pharmacyDb"
import { findMatchingMedicine } from "../utils/medicineMatcher"
import { handOff } from "./handoffs"
import { apiFetch } from "../lib/api"

export interface DispatchResult {
  prescriptionId?: string
  labOrderId?: string
  radiologyOrderRef?: string
  radiologyStudyIds?: string[]
  labTotal: number
  radiologyTotal?: number
  medicineCount: number
  labTestCount: number
  radiologyCount?: number
  /** Which halves actually went out on this call. */
  sentToPharmacy: boolean
  sentToLab: boolean
  sentToRadiology?: boolean
  errors: string[]
}

/**
 * Which halves of the sheet to send.
 *
 * A consultation routinely produces only one of them -- medicines with no
 * investigations, or investigations with no medicines -- and each half travels
 * to a different department on its own. Omit a field to let the content decide.
 */
export interface DispatchTargets {
  pharmacy?: boolean
  lab?: boolean
}

/**
 * What is worth sending where, given what is on the sheet and what has already
 * gone out. Each half is independent: the doctor can send the medicines now and
 * the investigations later, or only ever send one of them.
 */
export function dispatchableHalves(
  record: ConsultationRecord,
): {
  pharmacy: boolean
  lab: boolean
  /** A sheet was attached but nothing could be read off it. */
  unreadSheet: boolean
} {
  const medicines = record.medications.filter((m) => m.name.trim()).length
  const tests = record.labTests.filter((t) => t.name.trim()).length
  const hasSheetImage =
    !!record.uploadedPrescription || !!record.whiteboardImage
  const unreadSheet = medicines === 0 && tests === 0 && hasSheetImage

  const pureLabTests = record.labTests.filter((t) => !isRadiologyTest(t.name, t.category))
  const radTests = record.labTests.filter((t) => isRadiologyTest(t.name, t.category))

  const hasPendingLab = pureLabTests.length > 0 && !record.labOrderId
  const hasPendingRad = radTests.length > 0 && !record.radiologyOrderRef
  const investigationsPending = hasPendingLab || hasPendingRad || (tests > 0 && !record.labOrderId && !record.radiologyOrderRef)

  return {
    pharmacy: !record.prescriptionId && (medicines > 0 || unreadSheet),
    lab: investigationsPending,
    unreadSheet,
  }
}

/** One-line digest of the sheet, so the pharmacist sees the clinical context at a glance. */
function buildPharmacySummary(
  record: ConsultationRecord,
  encounter: DBOPEncounter,
): string {
  const parts = [
    `${encounter.patientName} (${encounter.age}${encounter.sex?.[0] || ""}, UMR ${encounter.umr}, ${encounter.opNumber})`,
    record.diagnosis ? `Dx: ${record.diagnosis}` : "",
    `${record.medications.length} medicine(s) prescribed by ${record.doctorName}`,
    record.labTests.length
      ? `${record.labTests.length} investigation(s) routed to lab billing`
      : "",
    record.advice ? `Advice: ${record.advice}` : "",
  ]
  return parts.filter(Boolean).join(" · ")
}

/** Remember whether the server holds its own record of a prescription, so the pharmacist can see when it does not. */
function markServerRecord(prescriptionId: string, record: { status: "recorded" | "refused" | "failed" | "not_sent"; id?: number; message?: string }) {
  try {
    const all = PharmacyDatabase.getPrescriptions()
    if (!all.some((p) => p.id === prescriptionId)) return
    PharmacyDatabase.savePrescriptions(
      all.map((p) => (p.id === prescriptionId ? { ...p, serverRecord: { ...record, at: new Date().toISOString() } } : p)),
    )
  } catch (err) {
    console.warn("Could not note the server record on the prescription:", err)
  }
}

export function dispatchConsultation(
  record: ConsultationRecord,
  doctor: DoctorAccount,
  targets: DispatchTargets = {},
  /** Signed SmartRx clearance from the server; the pharmacy API refuses a doctor's prescription without it. */
  clearanceToken?: string,
): DispatchResult {
  const encounter =
    db.getEncounterById(record.encounterId) ||
    db
      .getEncounters()
      .find(
        (e) =>
          (record.umr && e.umr === record.umr) ||
          (record.opNumber && e.opNumber === record.opNumber),
      )
  if (!encounter) {
    return {
      labTotal: 0,
      medicineCount: 0,
      labTestCount: 0,
      sentToPharmacy: false,
      sentToLab: false,
      errors: ["The visit this consultation belongs to no longer exists."],
    }
  }

  const medications = record.medications.filter((m) => m.name.trim())
  // A sheet pasted from a table arrives as "Test<TAB>Sample<TAB>Purpose". Only the first column is
  // the test; the rest used to become part of its name ("Ultrasound Abdomen	Abdomen	Abdominal pain"),
  // which then showed up that way in lab, radiology and billing.
  const columnFree = (n: string) => n.split(/	|\s{3,}/)[0].trim() || n.trim()
  const labTests = record.labTests.filter((t) => t.name.trim()).map((t) => ({ ...t, name: columnFree(t.name) }))
  const available = dispatchableHalves(record)

  // An explicit choice wins; otherwise send whichever half has something on it.
  // A half is never sent twice -- `prescriptionId`/`labOrderId` on the record are
  // the receipts, so sending the medicines now and the investigations later is
  // just two calls.
  const toPharmacy =
    (targets.pharmacy ?? available.pharmacy) && available.pharmacy
  const toLab = (targets.lab ?? available.lab) && available.lab

  const result: DispatchResult = {
    labTotal: 0,
    medicineCount: toPharmacy ? medications.length : 0,
    labTestCount: toLab ? labTests.length : 0,
    sentToPharmacy: false,
    sentToLab: false,
    errors: [],
  }

  if (!toPharmacy && !toLab) {
    result.errors.push(
      "There is nothing left to send: add a medicine or an investigation to the sheet, or both halves have already gone.",
    )
    return result
  }

  // ── Medicines -> pharmacy ────────────────────────────────────────────────
  // Only when there are medicines (or an unreadable sheet the pharmacist must
  // read themselves). A sheet carrying investigations and nothing else used to
  // land in the pharmacy queue anyway, as a placeholder item named "Doctor
  // Prescription Sheet" -- a phantom drug to dispense against a lab-only order.
  if (toPharmacy) {
    try {
      const invMeds = PharmacyDatabase.getMedicines()
      const invBatches = PharmacyDatabase.getBatches()
      const items: AppPrescriptionItem[] =
        medications.length > 0
          ? medications.map((med, index) => {
              const directId = (med as any).medicineId
              let resolvedMedName = med.name
              let resolvedStrength = med.strength
              let matchedMedId = directId

              if (!directId) {
                const query = med.strength ? `${med.name} ${med.strength}` : med.name
                const match = findMatchingMedicine(
                  { medicineName: query, strength: med.strength },
                  invMeds,
                  invBatches,
                )
                if (match.matchedMedicine) {
                  matchedMedId = match.matchedMedicine.id
                  resolvedMedName =
                    match.matchedMedicine.medicineName ||
                    match.matchedMedicine.brandName ||
                    med.name
                  resolvedStrength =
                    med.strength ||
                    match.prescribedStrength ||
                    match.matchedMedicine.strength ||
                    ""
                }
              }

              return {
                id: `RX-ITEM-${index + 1}`,
                medicineId: matchedMedId || undefined,
                medicineName: resolvedMedName,
                strength: resolvedStrength,
                dosage: med.dosage || "1 dose",
                frequency: med.frequency,
                duration: med.duration,
                route: med.route,
                instructions: med.instructions,
                quantity: med.quantity > 0 ? med.quantity : 1,
                substitutionAllowed: true,
              }
            })
          : [
              {
                id: "RX-ITEM-1",
                // Reached only for a sheet nothing could be read off, so this
                // stands for "read the attached image", not for a drug. It says
                // so, because a pharmacist should never see an item that looks
                // like something to dispense when no drug was actually named.
                medicineName:
                  "Unread prescription sheet - read the attached image",
                dosage: "As written on the sheet",
                duration: "As written",
                quantity: 1,
                substitutionAllowed: false,
                instructions:
                  record.advice ||
                  record.summary ||
                  "The sheet could not be digitised. Dispense from the attached image and confirm with the prescriber.",
              },
            ]

      const nowIso = new Date().toISOString()
      const prescription: AppPrescription = {
        id: `RX-${Date.now().toString(36).toUpperCase()}`,
        patientId: encounter.umr,
        patientName: encounter.patientName,
        uhid: encounter.umr,
        age: encounter.age,
        gender: encounter.sex,
        visitId: encounter.opNumber,
        doctorId: doctor.id,
        doctorName: doctor.name,
        department: encounter.dept || doctor.specialty,
        diagnosis: record.diagnosis || encounter.diagnosis,
        date: nowIso.split("T")[0],
        arrivalTime: new Date().toLocaleTimeString("en-IN", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        }),
        ...({
          prescribedAt: new Date().toLocaleTimeString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: true,
          }),
        } as object),
        // A sheet that came in as an image was digitised by the AI split, so the
        // pharmacist is looking at machine-read text and should verify it against
        // the original -- which is what the OCR source type means in that queue.
        sourceType:
          record.uploadedPrescription || record.whiteboardImage
            ? "OCR"
            : "DIGITAL",
        priority: labTests.some((t) => t.urgency === "STAT")
          ? "Urgent"
          : "Normal",
        status: "Sent To Pharmacy",
        dispensingStatus: "Waiting",
        imageUrl:
          record.uploadedPrescription?.dataUrl || record.whiteboardImage,
        items,
        verificationNotes: buildPharmacySummary(record, encounter),
        createdAt: nowIso,
      }

      PharmacyDatabase.savePrescriptions([
        prescription,
        ...PharmacyDatabase.getPrescriptions(),
      ])
      result.prescriptionId = prescription.id
      result.sentToPharmacy = true

      const serverApptId = (encounter as any)?.dbAppointmentId
      if (serverApptId != null && medications.length > 0) {
        const pricedMeds = items.map((it) => {
          const matchedMed = invMeds.find((m) => m.id === it.medicineId)
          const batch = invBatches.find((b) => b.medicineId === it.medicineId && Number((b as { stockQty?: number; quantity?: number }).stockQty ?? (b as { quantity?: number }).quantity ?? 0) > 0)
          return {
            name: it.medicineName,
            quantity: it.quantity,
            unit_price: Number((batch as any)?.mrp ?? (batch as any)?.sellingPrice ?? (matchedMed as any)?.mrp ?? 0),
          }
        })
        void apiFetch<{ prescription_id?: number }>("/api/pharmacy/prescriptions", {
          method: "POST",
          body: JSON.stringify({
            patient_id: encounter.umr,
            appointment_id: serverApptId,
            medicines_json: pricedMeds,
            clearance_token: clearanceToken,
          }),
        })
          .then((res) => markServerRecord(prescription.id, { status: "recorded", id: res?.prescription_id }))
          .catch((err) => {
            console.warn("Server pharmacy prescription sync failed:", err)
            const refused = err?.status === 409 || err?.payload?.error === "smartrx_clearance_required"
            markServerRecord(prescription.id, {
              status: refused ? "refused" : "failed",
              message: err?.payload?.message || err?.message,
            })
          })
      } else {
        markServerRecord(prescription.id, { status: "not_sent", message: "Patient has no server appointment." })
      }
      handOff({
        to: "pharmacy",
        from: `${encounter.dept || doctor.specialty || "OP"} · ${doctor.name}`,
        patientName: encounter.patientName,
        patientId: encounter.umr,
        kind: "Prescription to dispense",
        note: `${items.length} medicine(s) · ${prescription.id}${encounter.opNumber ? ` · ${encounter.opNumber}` : ""}`,
        ref: `${prescription.id}:rx`,
        urgent: prescription.priority === "Urgent",
      })
    } catch (err) {
      result.errors.push(
        `Medicines could not be sent to pharmacy: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      )
    }
  }

  const createdStudies: any[] = []
  let createdLabOrder: any = undefined

  // ── Investigations -> reception/billing, laboratory & radiology ─────────────
  if (toLab) {
    try {
      const radiologyTests = labTests.filter((t) => isRadiologyTest(t.name, t.category))
      const pureLabTests = labTests.filter((t) => !isRadiologyTest(t.name, t.category))

      // Route Radiology Tests strictly to Radiology
      if (radiologyTests.length > 0) {
        let radTotal = 0
        radiologyTests.forEach((t, idx) => {
          const modality = getModalityForTest(t.name)
          const room = getRoomForModality(modality)
          const price = priceForTest(t.name)
          radTotal += price
          const studyId = `RAD-${Date.now().toString().slice(-6)}-${idx + 1}`
          const study = BillingDatabase.createRadiologyStudy({
            id: studyId,
            patient: encounter.patientName,
            age: encounter.age,
            gender: encounter.sex,
            opNumber: encounter.opNumber,
            mrn: encounter.umr,
            umr: encounter.umr,
            encounterId: encounter.id,
            department: encounter.dept || doctor.specialty,
            diagnosis: record.diagnosis || encounter.diagnosis,
            study: t.name,
            modality,
            priority: t.urgency === "STAT" ? "STAT" : "Routine",
            ordered: `${OpReportsService.getEncounterDate(encounter) || new Date().toISOString().split("T")[0]} · ${encounter.registrationTime || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
            orderDate: OpReportsService.getEncounterDate(encounter) || new Date().toISOString().split("T")[0],
            provider: doctor.name,
            status: "Orders",
            room,
            price,
            paymentStatus: "Payment Pending",
            paymentStatusDisplay: "PENDING",
            ...({ isPaid: false } as object),
            indication: record.summary || record.diagnosis || "Doctor Consultation Order",
            technique: `Diagnostic ${modality} imaging scan`,
          })
          createdStudies.push(study)
        })
        const radRef = createdStudies[0]?.accessionNo || createdStudies[0]?.id || `RAD-ORD-${Date.now().toString().slice(-4)}`
        result.radiologyOrderRef = radRef
        result.radiologyStudyIds = createdStudies.map((s) => s.id)
        result.sentToRadiology = true
        result.radiologyCount = radiologyTests.length
        result.radiologyTotal = radTotal
        handOff({
          to: "labBilling",
          from: `${encounter.dept || doctor.specialty || "OP"} · ${doctor.name}`,
          patientName: encounter.patientName,
          patientId: encounter.umr,
          kind: "Radiology order — payment pending",
          note: `${radiologyTests.length} stud${radiologyTests.length === 1 ? "y" : "ies"}: ${radiologyTests.slice(0, 3).map((t) => t.name).join(", ")}`,
          ref: `${radRef}:bill`,
          urgent: radiologyTests.some((t) => t.urgency === "STAT"),
        })
      }

      // Route Laboratory Investigations strictly to Laboratory (ONLY pureLabTests)
      if (pureLabTests.length > 0) {
        createdLabOrder = LabOrderDatabase.createOrder({
          consultationId: record.id,
          encounterId: encounter.id,
          umr: encounter.umr,
          patientName: encounter.patientName,
          age: encounter.age,
          sex: encounter.sex,
          phone: encounter.phone,
          opNumber: encounter.opNumber,
          doctorId: doctor.id,
          doctorName: doctor.name,
          department: encounter.dept || doctor.specialty,
          diagnosis: record.diagnosis || encounter.diagnosis,
          clinicalNotes: record.summary,
          tests: pureLabTests,
        })
        result.labOrderId = createdLabOrder.id
        result.labTotal = createdLabOrder.billing.total
        result.sentToLab = true
      }

      // Generate or update Centralized Consolidated Claim for Billing
      if (createdLabOrder || createdStudies.length > 0) {
        BillingDatabase.ensureConsolidatedInvestigationClaim({
          encounter,
          doctor,
          labOrder: createdLabOrder,
          radiologyStudies: createdStudies,
        })
      }

      const serverApptId = (encounter as any)?.dbAppointmentId
      if (serverApptId != null && (pureLabTests.length > 0 || radiologyTests.length > 0)) {
        const serverOrders = [
          ...pureLabTests.map((t) => ({
            test_name: t.name,
            order_type: "lab",
            amount: priceForTest(t.name),
            priority: t.urgency === "STAT" ? "stat" : "routine",
          })),
          ...radiologyTests.map((t) => ({
            test_name: t.name,
            order_type: "radiology",
            modality: getModalityForTest(t.name),
            amount: priceForTest(t.name),
            priority: t.urgency === "STAT" ? "stat" : "routine",
          })),
        ]
        void apiFetch(`/api/op/visits/${encodeURIComponent(String(serverApptId))}/orders`, {
          method: "POST",
          body: JSON.stringify({ orders: serverOrders }),
        }).catch((err) => console.warn("Server diagnostic orders sync failed:", err))
      }
    } catch (err) {
      result.errors.push(
        `Investigations could not be sent for billing: ${
          err instanceof Error ? err.message : "unknown error"
        }`,
      )
    }
  }

  // ── Close the loop on the visit itself ───────────────────────────────────
  // Everything below reasons about the sheet as a whole -- what has gone out on
  // any dispatch, not just this one -- so sending the two halves separately
  // leaves the visit in the same state as sending them together.
  const prescriptionId = record.prescriptionId || result.prescriptionId
  const labOrderId = record.labOrderId || result.labOrderId
  const radiologyOrderRef = record.radiologyOrderRef || result.radiologyOrderRef
  const radiologyStudyIds = record.radiologyStudyIds || result.radiologyStudyIds
  const hasRadiology = labTests.some((t) => isRadiologyTest(t.name, t.category))
  const hasPureLab = labTests.some((t) => !isRadiologyTest(t.name, t.category))
  const investigationsOrdered = labTests.length > 0
  const investigationsDispatched =
    (!hasPureLab || !!labOrderId) &&
    (!hasRadiology || !!radiologyOrderRef || createdStudies.length > 0)
  const labsStillToSend = investigationsOrdered && !investigationsDispatched
  const medicinesStillToSend = medications.length > 0 && !prescriptionId

  try {
    db.updateEncounter(encounter.id, {
      diagnosis: record.diagnosis || encounter.diagnosis,
      assessment: record.summary || encounter.assessment,
      advice: record.advice || encounter.advice,
      prescription: medications.map((m) => ({
        medicine: [m.name, m.strength].filter(Boolean).join(" "),
        dosage: m.dosage,
        frequency: m.frequency,
        duration: m.duration,
        instructions: m.instructions,
      })),
      investigations: labTests.map((t) => t.name),
      // Doctor has completed consultation with the patient and dispatched prescription/orders
      status: "Consultation Completed",
      furtherAction: hasPureLab
        ? "Laboratory"
        : hasRadiology
          ? "Radiology"
          : prescriptionId
            ? "Pharmacy"
            : "None",
      timestamps: {
        ...encounter.timestamps,
        consultationEnd: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    })
  } catch (err) {
    result.errors.push(
      `The visit record could not be updated: ${
        err instanceof Error ? err.message : "unknown error"
      }`,
    )
  }

  DoctorPortalDatabase.updateConsultation(record.id, {
    // "Dispatched" means nothing is left to send. A sheet with one half still
    // waiting stays a draft, so the portal keeps offering to send the rest
    // instead of locking the consultation on the first half out of the door.
    dispatch: labsStillToSend || medicinesStillToSend ? "Draft" : "Dispatched",
    dispatchedAt: new Date().toISOString(),
    prescriptionId,
    labOrderId,
    radiologyOrderRef,
    radiologyStudyIds,
  })

  const sent = [
    result.sentToPharmacy
      ? `${result.medicineCount} medicine(s) to pharmacy (${result.prescriptionId})`
      : "",
    result.sentToLab
      ? `${result.labTestCount} laboratory investigation(s) to billing (${result.labOrderId})`
      : "",
    result.sentToRadiology
      ? `${result.radiologyCount} radiology study(ies) to billing (${result.radiologyOrderRef || "RAD"})`
      : "",
  ].filter(Boolean)

  AuditDatabase.logEvent(
    "Consultation Dispatched",
    "Clinical",
    `${doctor.name} sent ${sent.join(" and ")} for ${encounter.patientName} (${encounter.umr}).`,
    result.errors.length ? "Failed" : "Success",
    doctor.staffId,
    doctor.name,
  )

  return result
}
