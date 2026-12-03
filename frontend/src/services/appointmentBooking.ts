import { db } from "./db"
import { getDoctorByName, getDoctorConsultationFee } from "./doctorMaster"
import { notifyAppointmentBooked } from "./patientMessaging"
import { BillingDatabase } from "./billingDb"
import { BedDatabase } from "./bedDb"
import { IpCare, currentActor } from "./ipCare"

/**
 * Booking an outpatient appointment -- the one place that turns a booking into a
 * doctor-assigned encounter.
 *
 * Reception can book from two screens (the Appointments desk, and the Appointment
 * tab on the registration desk), and both must produce exactly the same record:
 * same status, same room, same queue token, same timestamps. This used to live
 * inline in one component, where the "already registered" branch quietly skipped
 * the confirmation the other branch produced -- so booking for an existing patient
 * looked like nothing had happened, and reception never got the consultation-fee
 * step.
 *
 * Being the one place, it is also where the patient's confirmation SMS goes from
 * (if the hospital has it switched on -- see `patientMessaging.ts`).
 */

export interface AppointmentBooking {
  /** Set when the patient is already registered and only needs a doctor. */
  encounterId?: string
  time: string
  patient: string
  age: number
  sex: string
  phone: string
  complaint: string
  dept: string
  doctor: string
  registryType: "OP" | "IP"
}

export interface BookedAppointment {
  encounterId: string
  name: string
  umr: string
  opNumber: string
  doctor: string
  dept: string
  room: string
  token: string
  phone: string
  time: string
  /** Consultation fee now due in Billing; the patient is held until it is paid. */
  consultationFee: number
}

/** Create the pending consultation bill at once, so Billing shows it the moment the appointment is booked. */
function raiseConsultationBill(encounterId: string): void {
  try {
    BillingDatabase.getClaims() // derives the OP bill for every booked visit and saves it
  } catch (error) {
    console.warn("Could not raise the consultation bill for", encounterId, error)
  }
}

/**
 * Queue an IP Admission appointment in Bed Management & IP Care without
 * creating duplicate patients, referrals, or transfer notifications.
 */
function enqueueIpAdmission(params: {
  umr: string
  opNumber: string
  patientName: string
  age?: number
  sex?: string
  phone?: string
  dept: string
  doctor: string
  complaint: string
}): void {
  if (!params.umr) return
  try {
    const doc = getDoctorByName(params.doctor)
    const existingRef = IpCare.openReferralFor(params.umr)
    if (!existingRef) {
      IpCare.recordReferral({
        patientId: params.umr,
        patientName: params.patientName,
        concernDoctorId: doc?.id || null,
        concernDoctorName: doc?.name || params.doctor || null,
        specialty: params.dept,
        reason: params.complaint || "IP Admission booked via Doctor Appointment",
        levelOfCare: "Inpatient General Ward",
        decidedBy: currentActor().name,
      })
    }
  } catch (error) {
    console.warn("Could not record IP referral for", params.umr, error)
  }

  try {
    const alreadyInBed = BedDatabase.load().some(
      (b) => b.status === "Occupied" && b.patient_id === params.umr,
    )
    const hasPendingNotif = BedDatabase.getTransferNotifications().some(
      (n) =>
        n.patient_id === params.umr &&
        (n.status === "pending" || n.status === "in_transit"),
    )
    if (!alreadyInBed && !hasPendingNotif) {
      BedDatabase.addTransferNotification({
        patient_id: params.umr,
        patient_name: params.patientName,
        patient_age: params.age ?? null,
        patient_gender: params.sex || null,
        patient_phone: params.phone || null,
        source_department: `Appointment Booking (IP Admission · ${params.opNumber || params.umr})`,
        target_destination: `${params.dept || "Inpatient"} Ward`,
        target_bed_type: "General",
        target_ward: params.dept || "General Ward",
        priority: "Routine",
        clinical_reason: params.complaint || "IP Admission requested at appointment booking",
        sent_by: params.doctor || "Appointment Desk",
        status: "pending",
      })
    }
  } catch (error) {
    console.warn("Could not queue IP admission in Bed Management for", params.umr, error)
  }
}

export async function bookAppointment(
  booking: AppointmentBooking,
): Promise<BookedAppointment> {
  const sex =
    booking.sex === "Female"
      ? "Female"
      : booking.sex === "Other"
        ? "Other"
        : "Male"
  const doctorRoom = getDoctorByName(booking.doctor)?.room
  const room =
    booking.registryType === "IP" ? "Ward Pending" : doctorRoom || "Room 103"

  // Existing patient: attach the doctor to the encounter reception already made.
  if (booking.encounterId) {
    const existing = db.getEncounterById(booking.encounterId)
    const token = `${booking.dept.charAt(0).toUpperCase()}-${existing?.opNumber || "OP"}`

    db.updateEncounter(booking.encounterId, {
      dept: booking.dept,
      assignedDoctor: booking.doctor,
      room,
      registryType: booking.registryType,
      queueToken: token,
      // Stops at "Doctor Assigned": the OP nurse still has to take vitals before
      // the patient is handed to the consulting room.
      status: "Doctor Assigned",
      // Held at reception until the consultation bill is paid.
      paymentHold: true,
      chiefComplaint: booking.complaint,
      timestamps: {
        ...(existing?.timestamps || {
          arrival: new Date().toLocaleTimeString(),
        }),
        doctorAssigned: booking.time,
      },
    })

    const phone = existing?.phone || booking.phone
    const booked: BookedAppointment = {
      encounterId: booking.encounterId,
      name: existing?.patientName || booking.patient,
      umr: existing?.umr || "",
      opNumber: existing?.opNumber || "",
      doctor: booking.doctor,
      dept: booking.dept,
      room,
      token,
      phone,
      time: booking.time,
      consultationFee: getDoctorConsultationFee(booking.doctor),
    }
    raiseConsultationBill(booking.encounterId)
    if (booking.registryType === "IP") {
      enqueueIpAdmission({
        umr: booked.umr,
        opNumber: booked.opNumber,
        patientName: booked.name,
        age: existing?.age ?? booking.age,
        sex: existing?.sex ?? sex,
        phone: booked.phone,
        dept: booking.dept,
        doctor: booking.doctor,
        complaint: booking.complaint,
      })
    }
    notifyAppointmentBooked(booked)
    return booked
  }

  // Walk-in: register the patient and the encounter, then assign the doctor.
  const parts = booking.patient.trim().split(" ")
  // Registered on the server first; nothing is shown as booked if this fails.
  const { encounter } = await db.registerNewPatientConfirmed({
    firstName: parts[0],
    lastName: parts.slice(1).join(" ") || "Patient",
    age: booking.age,
    sex,
    phone: booking.phone,
    dept: booking.dept,
    chiefComplaint: booking.complaint,
  })

  const token = `${booking.dept.charAt(0).toUpperCase()}-${encounter.opNumber}`
  db.updateEncounter(encounter.id, {
    dept: booking.dept,
    assignedDoctor: booking.doctor,
    room,
    registryType: booking.registryType,
    queueToken: token,
    status: "Doctor Assigned",
    paymentHold: true,
    timestamps: { ...encounter.timestamps, doctorAssigned: booking.time },
  })

  const booked: BookedAppointment = {
    encounterId: encounter.id,
    name: encounter.patientName,
    umr: encounter.umr,
    opNumber: encounter.opNumber,
    doctor: booking.doctor,
    dept: booking.dept,
    room,
    token,
    phone: booking.phone,
    time: booking.time,
    consultationFee: getDoctorConsultationFee(booking.doctor),
  }
  raiseConsultationBill(encounter.id)
  if (booking.registryType === "IP") {
    enqueueIpAdmission({
      umr: booked.umr,
      opNumber: booked.opNumber,
      patientName: booked.name,
      age: encounter.age ?? booking.age,
      sex: encounter.sex ?? sex,
      phone: booked.phone,
      dept: booking.dept,
      doctor: booking.doctor,
      complaint: booking.complaint,
    })
  }
  notifyAppointmentBooked(booked)
  return booked
}
