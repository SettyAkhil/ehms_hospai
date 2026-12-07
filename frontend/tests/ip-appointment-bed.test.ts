import assert from "node:assert/strict"

const store = new Map<string, string>()
;(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, String(v)),
    removeItem: (k: string) => store.delete(k),
    clear: () => store.clear(),
  },
  sessionStorage: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
}
;(globalThis as any).localStorage = (globalThis as any).window.localStorage

import { bookAppointment } from "../src/services/appointmentBooking"
import { BedDatabase } from "../src/services/bedDb"
import { db } from "../src/services/db"
import { IpCare } from "../src/services/ipCare"

async function main() {
  // Seed existing patient + OP encounter
  store.set(
    "hospai_db_patients_v1",
    JSON.stringify([
      {
        umr: "PAT-100009",
        name: "Akhil Setty",
        age: 30,
        sex: "Male",
        phone: "9876543210",
        address: "Hyderabad",
        bloodGroup: "O+",
        createdAt: "2026-12-01T10:00:00Z",
      },
    ]),
  )
  store.set(
    "hospai_db_encounters_v1",
    JSON.stringify([
      {
        id: "ENC-5",
        umr: "PAT-100009",
        opNumber: "OP005",
        patientName: "Akhil Setty",
        age: 30,
        sex: "Male",
        phone: "9876543210",
        dept: "General Medicine",
        isNew: false,
        registrationTime: "10:00 AM",
        chiefComplaint: "Fever",
        symptoms: [],
        aiSpecialty: "",
        aiDoctor: "",
        aiConfidence: 0,
        doctorGenderPref: "Any",
        assignedDoctor: "",
        doctorStatus: "Available",
        queueToken: "",
        queuePosition: 0,
        room: "Room 101",
        diagnosis: "",
        icd10: "",
        prescription: [],
        investigations: [],
        advice: "",
        vitals: { bp: "", pulse: "", temp: "", spo2: "", weight: "", notes: "" },
        billing: { registrationFee: 20, consultationFee: 200, labFee: 0, total: 220, status: "Pending", mode: "Card" },
        status: "Registered",
        timestamps: { arrival: "10:00 AM", registration: "10:00 AM" },
      },
    ]),
  )

  const booked = await bookAppointment({
    encounterId: "ENC-5",
    time: "14:15",
    patient: "Akhil Setty",
    age: 30,
    sex: "Male",
    phone: "9876543210",
    complaint: "High fever needing admission",
    dept: "General Medicine",
    doctor: "Dr. Praveen",
    registryType: "IP",
  })

  assert.equal(booked.umr, "PAT-100009", "Existing patient UMR must be reused")
  assert.equal(booked.room, "Ward Pending")

  const encs = db.getEncounters()
  assert.equal(encs.length, 1, "No duplicate OP encounter must be created")
  assert.equal(encs[0].registryType, "IP")
  assert.equal(encs[0].room, "Ward Pending")
  assert.equal(encs[0].paymentHold, true, "Existing paymentHold rule preserved")

  const notifs = BedDatabase.getTransferNotifications()
  assert.equal(notifs.length, 1, "Pending Bed Management notification must be created")
  assert.equal(notifs[0].patient_id, "PAT-100009")
  assert.equal(notifs[0].status, "pending")

  const ref = IpCare.openReferralFor("PAT-100009")
  assert.ok(ref, "IP Care referral must be recorded")
  assert.equal(ref.concernDoctorName, "Dr. Praveen")

  // Re-booking / retry must NOT duplicate transfer notifications or referrals
  await bookAppointment({
    encounterId: "ENC-5",
    time: "14:16",
    patient: "Akhil Setty",
    age: 30,
    sex: "Male",
    phone: "9876543210",
    complaint: "High fever needing admission",
    dept: "General Medicine",
    doctor: "Dr. Praveen",
    registryType: "IP",
  })
  assert.equal(BedDatabase.getTransferNotifications().length, 1, "Must not duplicate Bed Management notification")
  assert.equal(db.getEncounters().length, 1, "Must not duplicate OP encounter")

  console.log("ALL IP APPOINTMENT TO BED MANAGEMENT TESTS PASSED")
}

main()
