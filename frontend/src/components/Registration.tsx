import React, { useState, useEffect, useRef, useMemo } from "react"
import toast from "react-hot-toast"
import { useStickyState } from "../hooks/useStickyState"
import { AppointmentBookingModal } from "./Appointments"
import {
  bookAppointment,
  type BookedAppointment,
} from "../services/appointmentBooking"
import { Icon } from "./icons"
import { Btn, Input } from "./shared"
import PhoneInput from "./ui/PhoneInput"
import { apiFetch } from "../lib/api"
import { aadhaarDigits, aadhaarState, formatAadhaar, type AadhaarMatch } from "../utils/aadhaar"
import { validatePhoneNumber } from "./ui/countryCodes"
import {
  db,
  DBPatient,
  DBOPEncounter,
  findMatchingPatient,
} from "../services/db"
import PatientJourneyModal from "./PatientJourneyModal"
import { useBranding } from "./branding/DocumentBranding"
import { OpCardPreview, cardBarcodeValue, opCardDataFor, printOpCard } from "./opcard/OpCard"
import { openJourneyForCode } from "./opcard/JourneyScan"
import MessageDeliveryStatus from "./messaging/MessageDeliveryStatus"

// Accurate age calculation from Date of Birth
const calculateAge = (dobString: string): number => {
  if (!dobString) return 0
  const birthDate = new Date(dobString)
  if (isNaN(birthDate.getTime())) return 0
  const today = new Date()
  let age = today.getFullYear() - birthDate.getFullYear()
  const m = today.getMonth() - birthDate.getMonth()
  if (m < 0 || (m === 0 && today.getDate() < birthDate.getDate())) {
    age--
  }
  return Math.max(0, age)
}

export default function Registration({
  onComplete,
  onBack,
  onBookAppointment,
  onGoToBilling,
  /** Reception's next step: symptom triage picks the doctor on the appointment desk. */
}: {
  onComplete?: () => void
  onBack?: () => void
  onBookAppointment?: (patient: DBOPEncounter) => void
  /** Opens OP Billing with this visit's bill selected. */
  onGoToBilling?: (encounterId?: string) => void
}) {
  const [activeTab, setActiveTab] =
    useStickyState<"new" | "revisit" | "appointment" | "records">(
      "registration_tab",
      "new",
    )
  const [searchQuery, setSearchQuery] = useStickyState(
    "registration_search",
    "",
  )

  // Database live state
  const [patients, setPatients] = useState<DBPatient[]>([])
  const [encounters, setEncounters] = useState<DBOPEncounter[]>([])
  const branding = useBranding()
  const [cardCode, setCardCode] = useState("")
  const [selectedEncounter, setSelectedEncounter] =
    useState<DBOPEncounter | null>(null)

  // Appointment tab: reception books the doctor without leaving this desk.
  const [bookingOpen, setBookingOpen] = useState(false)
  const [booked, setBooked] = useState<BookedAppointment | null>(null)
  const [selectedJourneyEncounter, setSelectedJourneyEncounter] =
    useState<DBOPEncounter | null>(null)

  // Generation Audit alert state
  const [generationAlert, setGenerationAlert] = useState<{
    type: "new" | "revisit"
    encounterId?: string
    umr: string
    opNumber: string
    name: string
    age: number
    phone: string
  } | null>(null)

  // Edit Existing Patient Modal State
  const [editingPatient, setEditingPatient] = useState<DBPatient | null>(null)
  const [editFormData, setEditFormData] = useState({
    name: "",
    dob: "",
    age: 0,
    sex: "Male" as "Male" | "Female" | "Other",
    bloodGroup: "",
    phone: "",
    address: "",
  })

  const handleOpenEditPatient = (p: DBPatient) => {
    setEditingPatient(p)
    setEditFormData({
      name: p.name || "",
      dob: p.dob || "",
      age: p.age || 0,
      sex: (p.sex as any) || "Male",
      bloodGroup: p.bloodGroup || "",
      phone: p.phone || "",
      address: p.address || "",
    })
  }

  const handleEditDobChange = (newDob: string) => {
    const computedAge = calculateAge(newDob)
    setEditFormData((prev) => ({
      ...prev,
      dob: newDob,
      age: computedAge,
    }))
  }

  const handleSaveEditPatient = (e: React.FormEvent) => {
    e.preventDefault()
    if (!editingPatient) return
    if (!editFormData.name.trim()) {
      toast.error("Please enter patient name.")
      return
    }
    const phoneVal = validatePhoneNumber(editFormData.phone)
    if (!phoneVal.isValid) {
      toast.error(phoneVal.error || "Please enter a valid mobile phone number.")
      return
    }

    try {
      db.updatePatient(editingPatient.umr, {
        name: editFormData.name.trim(),
        dob: editFormData.dob || undefined,
        age:
          editFormData.age > 0
            ? editFormData.age
            : editFormData.dob
              ? calculateAge(editFormData.dob)
              : editingPatient.age,
        sex: editFormData.sex,
        bloodGroup: editFormData.bloodGroup || undefined,
        phone: editFormData.phone.trim(),
        address: editFormData.address.trim() || undefined,
      })
      refreshFromDb()
      toast.success(
        `Patient details updated for ${editingPatient.name} (${editingPatient.umr})`,
      )
      setEditingPatient(null)
    } catch (err: any) {
      toast.error(err?.message || "Failed to update patient details.")
    }
  }

  // Sync with DB
  const refreshFromDb = () => {
    const allPatients = db.getPatients()
    const allEncounters = db.getEncounters()
    setPatients(allPatients)
    setEncounters(allEncounters)
    setSelectedEncounter((prev) => prev || (allEncounters.length > 0 ? allEncounters[0] : null))
  }

  useEffect(() => {
    refreshFromDb()
    const unsubscribe = db.subscribe(refreshFromDb)
    return () => {
      unsubscribe()
    }
  }, [])

  const isEncounterToday = (e: DBOPEncounter) => {
    const todayStr = new Date().toISOString().split("T")[0]
    const todayLocale = new Date().toLocaleDateString("en-CA")
    if (e.date && (e.date === todayStr || e.date === todayLocale)) return true
    if (e.createdAt) {
      const encDate = new Date(e.createdAt).toISOString().split("T")[0]
      if (encDate === todayStr || encDate === todayLocale) return true
    }
    return false
  }

  const unassignedToday = useMemo(
    () =>
      encounters.filter(
        (e) =>
          !e.assignedDoctor?.trim() &&
          isEncounterToday(e) &&
          e.status !== "Cancelled" &&
          e.status !== "Discharged",
      ),
    [encounters],
  )

  // Form State
  // Draft-backed: App.tsx unmounts this screen when the user navigates, so plain
  // component state meant a half-filled patient form vanished the moment
  // reception glanced at the queue. Cleared by `resetForm` once registered.
  const [formData, setFormData, clearFormDraft] = useStickyState(
    "registration_form",
    {
      // Personal Information
      firstName: "",
      middleName: "",
      lastName: "",
      dob: "",
      age: 0,
      sex: "" as "Male" | "Female" | "Other" | "",
      bloodGroup: "",
      // Contact Information
      phone: "",
      email: "",
      address: "",
      // Emergency Contact
      emergencyName: "",
      emergencyRelationship: "Spouse",
      emergencyPhone: "",
    },
  )

  const cardPreviewRef = useRef<HTMLDivElement>(null)

  // Aadhaar is the patient's identity key. Held only in this component's memory: it is not part of the saved form draft
  // (which lives in the browser) and is sent to the server only when the patient is registered or looked up.
  const [aadhaar, setAadhaar] = useState("")
  const [noAadhaar, setNoAadhaar] = useState(false)
  const [noAadhaarReason, setNoAadhaarReason] = useState("")
  const [aadhaarMatch, setAadhaarMatch] = useState<AadhaarMatch | null>(null)
  const [aadhaarChecking, setAadhaarChecking] = useState(false)
  const aadhaarStatus = aadhaarState(aadhaar)

  // A complete, valid number identifies a returning patient at once.
  useEffect(() => {
    if (aadhaarStatus !== "valid") {
      setAadhaarMatch(null)
      setAadhaarChecking(false)
      return
    }
    let live = true
    setAadhaarChecking(true)
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch<{ found: boolean ;patient: AadhaarMatch | null }>(`/api/patients/by-aadhaar?number=${aadhaarDigits(aadhaar)}`)
        if (live) setAadhaarMatch(res?.found ? res.patient : null)
      } catch {
        if (live) setAadhaarMatch(null)
      } finally {
        if (live) setAadhaarChecking(false)
      }
    }, 250)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [aadhaar, aadhaarStatus])

  // Handle DOB Change -> Dynamically updates Age
  const handleDobChange = (newDob: string) => {
    const computedAge = calculateAge(newDob)
    setFormData((prev) => ({
      ...prev,
      dob: newDob,
      age: computedAge,
    }))
  }

  // Handle Age Change -> Dynamically updates DOB
  const handleAgeChange = (val: string) => {
    const parsedAge = parseInt(val, 10)
    if (isNaN(parsedAge) || parsedAge < 0) {
      setFormData((prev) => ({ ...prev, age: 0 }))
      return
    }
    const currentYear = new Date().getFullYear()
    const birthYear = Math.max(1900, currentYear - parsedAge)
    const defaultDob = `${birthYear}-01-01`
    setFormData((prev) => ({
      ...prev,
      age: parsedAge,
      dob: prev.dob && calculateAge(prev.dob) === parsedAge ? prev.dob : defaultDob,
    }))
  }

  // Handle Phone Input with Country Code
  const handlePhoneChange = (val: string) => {
    setFormData((prev) => ({ ...prev, phone: val }))
  }

  const handleEmergencyPhoneChange = (val: string) => {
    setFormData((prev) => ({ ...prev, emergencyPhone: val }))
  }

  const handleNumericKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Allow navigation and edit keys (Backspace, Tab, Delete, Arrow keys, Enter, Ctrl+A/C/V/X)
    if (
      [
        "Backspace",
        "Delete",
        "Tab",
        "Escape",
        "Enter",
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ].includes(e.key) ||
      e.ctrlKey ||
      e.metaKey
    ) {
      return
    }
    // Block any non-digit character (words, letters, symbols)
    if (!/^\d$/.test(e.key)) {
      e.preventDefault()
    }
  }

  // Duplicate / Existing Patient Check via Matching Logic
  const enteredFullName = [
    formData.firstName,
    formData.middleName,
    formData.lastName,
  ]
    .filter(Boolean)
    .join(" ")
    .trim()
  const matchResult = findMatchingPatient(patients, {
    fullName: enteredFullName,
    dob: formData.dob || undefined,
    age: formData.dob ? formData.age : undefined,
    sex: formData.sex || undefined,
    phone: formData.phone.trim() || undefined,
  })

  const matchingExistingPatient = matchResult.match
  const candidatePatient = matchResult.nameMatchedPatient
  const mismatches = matchResult.mismatches

  // 1. Handle New Patient Registration Flow -> Creates Record -> Generates Patient ID (UMR) & OP No -> Next Step
  const handleRegisterNewPatient = async (e: React.FormEvent) => {
    e.preventDefault()
    // Identified by Aadhaar: a returning patient gets today's visit under their existing UMR, nothing else is asked.
    if (aadhaarMatch) {
      await handleVisitForAadhaarMatch()
      return
    }
    if (!noAadhaar && aadhaarStatus !== "valid") {
      toast.error(
        aadhaarStatus === "invalid"
          ? "That Aadhaar number is not valid (a digit may be mistyped)."
          : "Enter the patient's 12-digit Aadhaar number, or tick 'Patient has no Aadhaar'.",
      )
      return
    }
    if (noAadhaar && !noAadhaarReason) {
      toast.error("Select why the patient has no Aadhaar number.")
      return
    }
    const firstName = formData.firstName.trim()
    const lastName = formData.lastName.trim()
    if (!firstName) {
      toast.error("Please enter patient First Name.")
      return
    }
    if (!lastName) {
      toast.error("Please enter patient Last Name.")
      return
    }

    let finalDob = formData.dob
    let finalAge = formData.age
    if (!finalDob && (!finalAge || finalAge <= 0)) {
      toast.error("Please enter patient Date of Birth or Age.")
      return
    }
    if (!finalDob && finalAge > 0) {
      const birthYear = Math.max(1900, new Date().getFullYear() - finalAge)
      finalDob = `${birthYear}-01-01`
    } else if (finalDob && (!finalAge || finalAge <= 0)) {
      finalAge = calculateAge(finalDob)
    }

    if (!formData.sex) {
      toast.error("Please select patient Sex at Birth.")
      return
    }

    const rawPhone = formData.phone || ""
    const phoneVal = validatePhoneNumber(rawPhone)
    if (!phoneVal.isValid) {
      toast.error(phoneVal.error || "Please enter a valid mobile phone number.")
      return
    }
    const finalPhone = rawPhone.trim()

    // If ALL entered details match an existing record -> Route through Revisit under existing UMR
    if (matchingExistingPatient) {
      try {
        await handleCreateRevisitEncounter(matchingExistingPatient)
        toast.success(
          `Revisit encounter generated for ${matchingExistingPatient.name} (${matchingExistingPatient.umr})`,
        )
        resetForm()
      } catch (err: any) {
        console.error("Revisit registration error:", err)
        toast.error(err?.message || "Failed to create revisit encounter.")
      }
      return
    }

    const computedAge = finalAge || (finalDob ? calculateAge(finalDob) : 30)

    try {
      const { patient: createdPatient, encounter: createdEncounter, matchedByAadhaar } =
        await db.registerNewPatientConfirmed({
          firstName,
          middleName: formData.middleName.trim() || undefined,
          lastName,
          dob: finalDob,
          age: computedAge,
          sex: (formData.sex as "Male" | "Female" | "Other") || "Male",
          bloodGroup: formData.bloodGroup || undefined,
          phone: finalPhone,
          email: formData.email.trim() || undefined,
          address: formData.address.trim(),
          emergencyName: formData.emergencyName.trim() || undefined,
          emergencyRelationship: formData.emergencyRelationship || undefined,
          emergencyPhone: formData.emergencyPhone.trim() || undefined,
          aadhaar: noAadhaar ? undefined : aadhaarDigits(aadhaar),
          noAadhaarReason: noAadhaar ? noAadhaarReason.trim() || undefined : undefined,
        })

      if (matchedByAadhaar) toast.success(`Identified by Aadhaar as an existing patient: ${createdPatient.name} (${createdPatient.umr}). Visit created.`)
      setSelectedEncounter(createdEncounter)
      // Registration message: sent by patientMessaging when db announces the
      // registration (after the server write), so every desk path is covered once.
      refreshFromDb()
      toast.success(
        `Patient registered successfully! UMR: ${createdPatient.umr}, OP#: ${createdEncounter.opNumber}`,
      )
      setGenerationAlert({
        type: "new",
        encounterId: createdEncounter.id,
        umr: createdPatient.umr,
        opNumber: createdEncounter.opNumber,
        name: createdPatient.name,
        age: computedAge,
        phone: createdPatient.phone,
      })

      // Directly display the Digital Card / OP Pass of the newly registered patient
      setActiveTab("records")
      setTimeout(() => {
        cardPreviewRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        })
      }, 100)

      resetForm()
    } catch (err: any) {
      console.error("Patient registration error:", err)
      toast.error(err?.message || "Failed to register patient.")
    }
  }

  const resetForm = () => {
    clearFormDraft()
    setAadhaar("")
    setNoAadhaar(false)
    setNoAadhaarReason("")
    setAadhaarMatch(null)
    setFormData({
      firstName: "",
      middleName: "",
      lastName: "",
      dob: "",
      age: 0,
      sex: "",
      bloodGroup: "",
      phone: "",
      email: "",
      address: "",
      emergencyName: "",
      emergencyRelationship: "Spouse",
      emergencyPhone: "",
    })
  }

  // Identified by Aadhaar -> today's visit under the existing UMR
  const handleVisitForAadhaarMatch = async () => {
    if (!aadhaarMatch) return
    try {
      let p = db.getPatientByUmr(aadhaarMatch.patient_id)
      if (!p) {
        const now = new Date().toISOString()
        p = {
          umr: aadhaarMatch.patient_id,
          name: aadhaarMatch.full_name,
          dob: aadhaarMatch.dob || undefined,
          age: Number(aadhaarMatch.age) || 0,
          sex: aadhaarMatch.gender === "Female" || aadhaarMatch.gender === "Male" ? aadhaarMatch.gender : "Other",
          phone: aadhaarMatch.phone || "",
          address: "",
          bloodGroup: "",
          createdAt: now,
          updatedAt: now,
        }
        db.addPatient(p)
      }
      await handleCreateRevisitEncounter(p)
      toast.success(`Visit created for ${p.name} (${p.umr}), identified by Aadhaar.`)
      resetForm()
    } catch (err: any) {
      toast.error(err?.message || "Failed to create the visit.")
    }
  }

  // 2. Handle Existing Patient Workflow -> View Record -> Generate Visit Pass -> Show Digital Card
  const handleCreateRevisitEncounter = async (p: DBPatient) => {
    const newEncounter = await db.createRevisitEncounterConfirmed(p)
    // Registration message: sent by patientMessaging when db announces the
    // registration (after the server write), so every desk path is covered once.

    setSelectedEncounter(newEncounter)
    setGenerationAlert({
      type: "revisit",
      encounterId: newEncounter.id,
      umr: p.umr,
      opNumber: newEncounter.opNumber,
      name: p.name,
      age: p.age,
      phone: p.phone,
    })

    // Directly display the Digital Card / OP Pass of the existing patient
    setActiveTab("records")
    setTimeout(() => {
      cardPreviewRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    }, 100)
    return newEncounter
  }

  const handleViewOpBook = (encounter: DBOPEncounter) => {
    setSelectedEncounter(encounter)
    setActiveTab("records")
    setTimeout(() => {
      cardPreviewRef.current?.scrollIntoView({
        behavior: "smooth",
        block: "start",
      })
    }, 100)
  }

  // Filtered patients for revisit search tab
  // What is shown in the search box. A number that looks like an Aadhaar number (11+ digits) is kept out of the saved
  // search draft, so identity digits never sit in browser storage.
  const [searchText, setSearchText] = useState(searchQuery)
  const [searchAadhaarHit, setSearchAadhaarHit] = useState<AadhaarMatch | null>(null)
  useEffect(() => {
    if (aadhaarState(searchText) !== "valid") {
      setSearchAadhaarHit(null)
      return
    }
    let live = true
    apiFetch<{ found: boolean ;patient: AadhaarMatch | null }>(`/api/patients/by-aadhaar?number=${aadhaarDigits(searchText)}`)
      .then((res) => live && setSearchAadhaarHit(res?.found ? res.patient : null))
      .catch(() => live && setSearchAadhaarHit(null))
    return () => {
      live = false
    }
  }, [searchText])
  const filteredPatients = db.searchPatients(aadhaarState(searchText) === "valid" ? "" : searchText)

  return (
    <div className="flex-1 flex flex-col h-full bg-[#F0F2F5] overflow-hidden">
      {/* Top Header */}
      <div className="bg-white border-b border-[#DDE2EC] px-4 md:px-6 py-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3 flex-shrink-0">
        <div className="flex items-center gap-3">
          {onBack && (
            <button
              onClick={onBack}
              className="text-[#64748B] hover:text-gray-900 transition-colors rotate-180 cursor-pointer"
            >
              <Icon.ChevronRight />
            </button>
          )}
          <div>
            <h1 className="text-[20px] md:text-base font-bold md:font-semibold text-gray-900">
              Patient Registration Desk
            </h1>
            <p className="hidden md:block text-[11.5px] text-[#64748B]">
              Register new patients, issue permanent UMR &amp; OP passes, or
              manage return revisits.
            </p>
          </div>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2 min-w-0 max-w-full">
          <div className="flex items-center bg-gray-100 p-1 rounded-full md:rounded-lg border border-[#DDE2EC] overflow-x-auto no-scrollbar max-w-full">
            <button
              onClick={() => setActiveTab("new")}
              className={`shrink-0 whitespace-nowrap px-3.5 md:px-3 py-2 md:py-1 rounded-full md:rounded-md text-[12px] font-semibold transition-all cursor-pointer ${
                activeTab === "new"
                  ? "bg-white text-[#1B4FD8] shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              + Registration
            </button>
            <button
              onClick={() => setActiveTab("revisit")}
              className={`shrink-0 whitespace-nowrap px-3.5 md:px-3 py-2 md:py-1 rounded-full md:rounded-md text-[12px] font-semibold transition-all cursor-pointer ${
                activeTab === "revisit"
                  ? "bg-white text-[#1B4FD8] shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              🔄 Existing Patient Revisit
            </button>
            <button
              onClick={() => setActiveTab("appointment")}
              className={`shrink-0 whitespace-nowrap px-3.5 md:px-3 py-2 md:py-1 rounded-full md:rounded-md text-[12px] font-semibold transition-all cursor-pointer ${
                activeTab === "appointment"
                  ? "bg-white text-[#1B4FD8] shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              🗓 Book Appointment
            </button>
            <button
              onClick={() => setActiveTab("records")}
              className={`shrink-0 whitespace-nowrap px-3.5 md:px-3 py-2 md:py-1 rounded-full md:rounded-md text-[12px] font-semibold transition-all cursor-pointer ${
                activeTab === "records"
                  ? "bg-white text-[#1B4FD8] shadow-xs"
                  : "text-gray-600 hover:text-gray-900"
              }`}
            >
              📋 OP Book &amp; Registry ({encounters.length})
            </button>
          </div>
        </div>
      </div>

      {/* Clinical Journey Modal */}
      {selectedJourneyEncounter && (
        <PatientJourneyModal
          encounter={selectedJourneyEncounter}
          onClose={() => setSelectedJourneyEncounter(null)}
        />
      )}

      {/* Edit Existing Patient Details Modal */}
      {editingPatient && (
        <div className="fixed inset-0 bg-gray-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border-2 border-[#CBD5E1] shadow-2xl w-full max-w-lg rounded-none overflow-hidden animate-in fade-in">
            <div className="px-5 py-3.5 bg-[#0F172A] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-lg">✏️</span>
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Edit Patient Details
                  </h3>
                  <span className="text-[11px] font-mono text-sky-300">
                    UMR: {editingPatient.umr}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingPatient(null)}
                className="text-slate-400 hover:text-white text-lg p-1 cursor-pointer"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveEditPatient} className="p-5 space-y-4">
              <div>
                <label className="block text-[12px] font-bold text-[#334155] mb-1">
                  Full Name <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="text"
                  value={editFormData.name}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, name: e.target.value })
                  }
                  className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-bold text-[#334155] mb-1">
                    Date of Birth
                  </label>
                  <input
                    type="date"
                    value={editFormData.dob}
                    onChange={(e) => handleEditDobChange(e.target.value)}
                    max={new Date().toISOString().split("T")[0]}
                    className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-[#334155] mb-1">
                    Age (Years)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="130"
                    value={editFormData.age > 0 ? editFormData.age : ""}
                    onChange={(e) =>
                      setEditFormData({
                        ...editFormData,
                        age: parseInt(e.target.value, 10) || 0,
                      })
                    }
                    className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] font-bold text-[#334155] mb-1">
                    Sex at Birth <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={editFormData.sex}
                    onChange={(e) =>
                      setEditFormData({
                        ...editFormData,
                        sex: e.target.value as any,
                      })
                    }
                    className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                    required
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-bold text-[#334155] mb-1">
                    Blood Group
                  </label>
                  <select
                    value={editFormData.bloodGroup}
                    onChange={(e) =>
                      setEditFormData({
                        ...editFormData,
                        bloodGroup: e.target.value,
                      })
                    }
                    className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                  >
                    <option value="">Select Blood Group...</option>
                    <option value="A+">A+</option>
                    <option value="A-">A-</option>
                    <option value="B+">B+</option>
                    <option value="B-">B-</option>
                    <option value="AB+">AB+</option>
                    <option value="AB-">AB-</option>
                    <option value="O+">O+</option>
                    <option value="O-">O-</option>
                    <option value="Unknown">Unknown / Not Tested</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-bold text-[#334155] mb-1">
                  Mobile Phone <span className="text-red-500">*</span>
                </label>
                <input
                  required
                  type="tel"
                  value={editFormData.phone}
                  onChange={(e) =>
                    setEditFormData({ ...editFormData, phone: e.target.value })
                  }
                  placeholder="+91 98765 43210"
                  className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-bold text-[#334155] mb-1">
                  Address
                </label>
                <input
                  type="text"
                  value={editFormData.address}
                  onChange={(e) =>
                    setEditFormData({
                      ...editFormData,
                      address: e.target.value,
                    })
                  }
                  placeholder="Street / City address"
                  className="w-full border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8]"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setEditingPatient(null)}
                  className="px-4 py-2 bg-white hover:bg-gray-100 border border-[#CBD5E1] text-[#334155] text-[12.5px] font-semibold rounded cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-semibold rounded shadow-xs cursor-pointer flex items-center gap-1.5"
                >
                  <span>💾</span> Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 overflow-y-auto p-3.5 md:p-6 w-full space-y-6">
        {/* ── GENERATION AUDIT BANNER ─────────────────────────────────── */}
        {bookingOpen && (
          <AppointmentBookingModal
            initialEncounter={selectedEncounter}
            onClose={() => setBookingOpen(false)}
            onSchedule={async (booking) => {
              let result
              try {
                result = await bookAppointment(booking)
              } catch (error) {
                toast.error(
                  `Appointment was not booked: ${error instanceof Error ? error.message : "server did not confirm the registration."}`,
                )
                return
              }
              setBooked(result)
              setBookingOpen(false)
              setActiveTab("appointment")
              refreshFromDb()
              toast.success(
                `Appointment booked for ${result.name} with ${result.doctor} (token ${result.token}). Redirecting to Billing...`,
              )
              if (onGoToBilling) {
                onGoToBilling(result.encounterId)
              }
            }}
            onGoToBilling={onGoToBilling}
          />
        )}

        {generationAlert && (
          <div
            className={`p-4 rounded-xl border flex items-center justify-between shadow-xs animate-in fade-in ${
              generationAlert.type === "new"
                ? "bg-[#F0FDF4] border-[#86EFAC] text-[#166534]"
                : "bg-[#EFF6FF] border-[#BFDBFE] text-[#1E3A8A]"
            }`}
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold">
                  {generationAlert.type === "new"
                    ? "🎉 Patient Registration Completed"
                    : "🔄 Revisit Encounter Generated"}
                </span>
                <span className="text-[11px] font-mono uppercase px-2 py-0.5 rounded bg-white/80 border font-bold">
                  {generationAlert.name} ({generationAlert.age} yrs)
                </span>
              </div>
              <div className="text-[12px] flex items-center gap-3">
                <span>
                  Permanent UMR:{" "}
                  <strong className="font-mono text-[#1B4FD8]">
                    {generationAlert.umr}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Visit OP Number:{" "}
                  <strong className="font-mono text-[#D97706]">
                    {generationAlert.opNumber}
                  </strong>
                </span>
                <span>·</span>
                <span>
                  Phone: <strong>{generationAlert.phone}</strong>
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* Reception's job ends at registration. The doctor is chosen on
                  the appointment desk, where symptom triage runs, and payment is
                  taken at billing -- so those are the two ways out of here. */}
              {onBookAppointment && selectedEncounter && (
                <button
                  type="button"
                  onClick={() => setActiveTab("appointment")}
                  className="text-xs px-3.5 py-1.5 rounded-lg bg-[#1B4FD8] hover:bg-[#1740B4] text-white font-semibold shadow-xs transition-colors flex items-center gap-1 cursor-pointer"
                >
                  Book appointment &amp; triage →
                </button>
              )}
              {onGoToBilling && (
                <button
                  type="button"
                  onClick={() => onGoToBilling(generationAlert.encounterId || selectedEncounter?.id)}
                  className="text-xs px-3.5 py-1.5 rounded-lg bg-white hover:bg-[#F8FAFC] border border-[#DDE2EC] text-[#334155] font-semibold transition-colors cursor-pointer"
                >
                  💳 Collect Billing →
                </button>
              )}
              <button
                onClick={() => setGenerationAlert(null)}
                className="text-xs px-2.5 py-1.5 rounded bg-white/80 hover:bg-white border font-semibold cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* ── TAB 1: REGISTRATION FLOW (NAME SEARCH -> EXISTING VS NEW RESOLUTION -> NEXT STEP) ── */}
        {activeTab === "new" && (
          <div className="bg-white border-2 border-[#CBD5E1] rounded p-7 shadow-md space-y-6">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-4">
              <div>
                <h2 className="text-[16px] font-bold text-gray-900 flex items-center gap-2">
                  <span className="w-6 h-6 rounded bg-[#1B4FD8] text-white text-[12px] flex items-center justify-center font-mono">
                    1
                  </span>
                  Patient Registration &amp; Identity Verification
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Enter patient name. The database automatically checks if the
                  patient already exists or is a new patient.
                </p>
              </div>
            </div>

            <form onSubmit={handleRegisterNewPatient} className="space-y-6">
              {/* 0. AADHAAR: the patient's identity key */}
              <div className="space-y-3">
                <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider pb-1 border-b border-[#E2E8F0]">
                  Aadhaar Number (identity key)
                </div>
                {!noAadhaar && (
                  <div className="max-w-md">
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Aadhaar number <span className="text-red-500">*</span>
                    </label>
                    <input
                      inputMode="numeric"
                      autoComplete="off"
                      value={formatAadhaar(aadhaar)}
                      onChange={(e) => setAadhaar(aadhaarDigits(e.target.value))}
                      placeholder="XXXX XXXX XXXX"
                      maxLength={14}
                      className={`w-full border rounded px-3 py-2 text-[14px] font-mono tracking-wider focus:outline-none focus:ring-2 ${
                        aadhaarStatus === "invalid"
                          ? "border-red-400 focus:ring-red-100"
                          : aadhaarStatus === "valid"
                            ? "border-emerald-500 focus:ring-emerald-100"
                            : "border-[#CBD5E1] focus:ring-blue-100"
                      }`}
                    />
                    <p className={`text-[11.5px] mt-1 ${aadhaarStatus === "invalid" ? "text-red-600" : "text-[#64748B]"}`}>
                      {aadhaarStatus === "invalid"
                        ? "Not a valid Aadhaar number: check the digits."
                        : aadhaarChecking
                          ? "Checking the patient register..."
                          : aadhaarStatus === "valid" && !aadhaarMatch
                            ? "Valid number. Not registered yet: continue with the details below."
                            : "A returning patient is recognised as soon as the 12 digits are entered. Only the last 4 digits are kept on screen and in records."}
                    </p>
                  </div>
                )}
                <label className="flex items-center gap-2 text-[12px] text-gray-700 cursor-pointer select-none w-fit">
                  <input
                    type="checkbox"
                    checked={noAadhaar}
                    onChange={(e) => {
                      setNoAadhaar(e.target.checked)
                      if (e.target.checked) setAadhaar("")
                    }}
                  />
                  Patient has no Aadhaar (child, foreigner, not available)
                </label>
                {noAadhaar && (
                  <select
                    value={noAadhaarReason}
                    onChange={(e) => setNoAadhaarReason(e.target.value)}
                    className="border border-[#CBD5E1] rounded px-3 py-2 text-[13px] bg-white"
                  >
                    <option value="">Select the reason</option>
                    <option>Child without Aadhaar</option>
                    <option>Foreign national</option>
                    <option>Not carrying it / refused</option>
                    <option>Emergency, identity unknown</option>
                  </select>
                )}
                {aadhaarMatch && (
                  <div className="bg-emerald-50 border-2 border-emerald-500 rounded p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-[13px] text-emerald-950">
                      <div className="font-bold text-[14px]">✓ Identified by Aadhaar: {aadhaarMatch.full_name}</div>
                      <div className="mt-0.5">
                        UMR <strong className="font-mono">{aadhaarMatch.patient_id}</strong>
                        {aadhaarMatch.age ? ` · ${aadhaarMatch.age} yrs` : ""}
                        {aadhaarMatch.gender ? ` · ${aadhaarMatch.gender}` : ""}
                        {aadhaarMatch.phone ? ` · ${aadhaarMatch.phone}` : ""}
                        {aadhaarMatch.aadhar_masked ? ` · ${aadhaarMatch.aadhar_masked}` : ""}
                      </div>
                      <div className="text-[11.5px] text-emerald-800 mt-0.5">
                        {aadhaarMatch.last_visit ? `Last visit ${String(aadhaarMatch.last_visit).slice(0, 10)}. ` : ""}
                        Already registered: no new record is created.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handleVisitForAadhaarMatch}
                      className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[13px] rounded cursor-pointer"
                    >
                      Create today's visit for this patient
                    </button>
                  </div>
                )}
              </div>

              {/* 1. ENTER PATIENT NAME & AUTO SEARCH DATABASE */}
              <div className="space-y-4">
                <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider pb-1 border-b border-[#E2E8F0]">
                  1. Enter Patient Name
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      First Name <span className="text-red-500">*</span>
                    </label>
                    <Input
                      value={formData.firstName}
                      onChange={(v) =>
                        setFormData({ ...formData, firstName: v })
                      }
                      placeholder="Given name"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Middle Name{" "}
                      <span className="text-[11px] text-[#64748B] font-normal">
                        (Optional)
                      </span>
                    </label>
                    <Input
                      value={formData.middleName}
                      onChange={(v) =>
                        setFormData({ ...formData, middleName: v })
                      }
                      placeholder="e.g. Robert"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Last Name <span className="text-red-500">*</span>
                    </label>
                    <Input
                      value={formData.lastName}
                      onChange={(v) =>
                        setFormData({ ...formData, lastName: v })
                      }
                      placeholder="Family name"
                      required
                    />
                  </div>
                </div>

                {/* ── FLOW BRANCH: SEARCH PATIENT DATABASE ── */}
                {enteredFullName.length >= 2 && (
                  <div className="mt-2">
                    {/* CASE 1: ALL DETAILS MATCH EXACTLY -> EXISTING PATIENT (YES BRANCH) */}
                    {matchingExistingPatient && mismatches.length === 0 ? (
                      <div className="bg-[#EFF6FF] border-2 border-[#3B82F6] rounded p-5 shadow-md space-y-4 animate-in fade-in">
                        <div className="flex items-start justify-between gap-3 flex-wrap border-b border-blue-200/80 pb-3">
                          <div className="flex items-center gap-3">
                            <div className="w-10 h-10 rounded bg-[#1B4FD8] text-white flex items-center justify-center text-lg font-bold shadow-xs">
                              👤
                            </div>
                            <div>
                              <div className="font-bold text-[15px] text-[#1E3A8A] flex items-center gap-2">
                                <span>Patient Already Exists in Database</span>
                                <span className="text-[11.5px] font-mono font-bold bg-[#1B4FD8] text-white px-2 py-0.5 rounded">
                                  {matchingExistingPatient.umr}
                                </span>
                              </div>
                              <div className="text-[12px] text-[#2563EB] font-medium mt-0.5">
                                Verified Existing Patient:{" "}
                                <strong>{matchingExistingPatient.name}</strong>{" "}
                                ({matchingExistingPatient.age} yrs ·{" "}
                                {matchingExistingPatient.sex} ·{" "}
                                {matchingExistingPatient.phone})
                              </div>
                            </div>
                          </div>

                          {/* Existing Patient Workflow -> Next Step Action */}
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => handleOpenEditPatient(matchingExistingPatient)}
                              className="px-3.5 py-2.5 bg-white hover:bg-blue-50 text-blue-900 border border-blue-300 text-[12.5px] font-semibold rounded-xl shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                              title="Edit patient demographics & contact information"
                            >
                              <span>✏️</span> Edit Details
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                handleCreateRevisitEncounter(
                                  matchingExistingPatient,
                                )
                                resetForm()
                              }}
                              className="px-5 py-2.5 bg-gradient-to-r from-[#1E3A8A] to-[#1B4FD8] hover:from-[#1E40AF] hover:to-[#2563EB] text-white text-[13px] font-semibold rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer"
                            >
                              <span>🔄</span> Continue with Existing Patient (
                              {matchingExistingPatient.umr}) ➔ Proceed to Next
                              Step
                            </button>
                          </div>
                        </div>

                        {/* View Existing Patient Record Details */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-white p-3 rounded-xl border border-blue-200 text-[12px]">
                          <div>
                            <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                              Permanent ID (UMR)
                            </span>
                            <span className="font-mono font-bold text-[#1B4FD8]">
                              {matchingExistingPatient.umr}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                              Phone Number
                            </span>
                            <span className="font-semibold text-gray-900">
                              {matchingExistingPatient.phone}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                              Demographics
                            </span>
                            <span className="font-semibold text-gray-900">
                              {matchingExistingPatient.age} yrs ·{" "}
                              {matchingExistingPatient.sex}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                              Address
                            </span>
                            <span className="font-semibold text-gray-900 truncate block">
                              {matchingExistingPatient.address}
                            </span>
                          </div>
                        </div>

                        <div className="text-[11.5px] text-[#64748B]">
                          All details match registered record. Click above to
                          issue an OP visit pass for this patient.
                        </div>
                      </div>
                    ) : candidatePatient && mismatches.length > 0 ? (
                      /* CASE 2: NAME MATCHES BUT DETAILS (AGE/DOB/PHONE/GENDER) DIFFER -> COMPACT NEW PATIENT BADGE */
                      <div className="bg-[#F0FDF4] border border-[#86EFAC] px-3.5 py-2 rounded-xl text-[12px] text-[#166534] flex items-center justify-between shadow-2xs animate-in fade-in">
                        <div className="flex items-center gap-2">
                          <span>✨</span>
                          <span>
                            <strong>New Patient:</strong> (
                            {mismatches.join(", ")}) — Will be registered with a
                            new Patient ID (UMR).
                          </span>
                        </div>
                        <span className="text-[10px] font-mono font-bold bg-green-100 text-green-800 border border-green-300 px-2 py-0.5 rounded">
                          NEW PATIENT
                        </span>
                      </div>
                    ) : candidatePatient &&
                      !formData.dob &&
                      !formData.phone.trim() ? (
                      /* CASE 3: NAME MATCHES, BUT OTHER DETAILS NOT YET ENTERED */
                      <div className="bg-[#EFF6FF] border border-[#93C5FD] rounded-xl p-3 shadow-2xs space-y-2 animate-in fade-in">
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <div>
                            <div className="font-bold text-[12.5px] text-[#1E3A8A] flex items-center gap-2">
                              <span>
                                ⚠️ Patient Name "{candidatePatient.name}" on File
                              </span>
                              <span className="text-[10.5px] font-mono font-bold bg-[#1B4FD8] text-white px-1.5 py-0.5 rounded">
                                {candidatePatient.umr}
                              </span>
                            </div>
                            <div className="text-[11.5px] text-[#2563EB] mt-0.5">
                              {candidatePatient.age} yrs ·{" "}
                              {candidatePatient.sex} · {candidatePatient.phone}
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => {
                              handleCreateRevisitEncounter(candidatePatient)
                              resetForm()
                            }}
                            className="px-3 py-1 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[11.5px] font-semibold rounded-lg shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                          >
                            <span>🔄</span> Use Existing Record (
                            {candidatePatient.umr}) →
                          </button>
                        </div>
                      </div>
                    ) : enteredFullName.length >= 3 ? (
                      /* CASE 4: PURE NEW PATIENT (NAME NOT IN DB) */
                      <div className="bg-[#F0FDF4] border border-[#86EFAC] px-3.5 py-2 rounded-xl text-[12px] text-[#166534] flex items-center justify-between shadow-2xs animate-in fade-in">
                        <div className="flex items-center gap-2">
                          <span>✓</span>
                          <span>
                            <strong>New Patient:</strong> No existing record
                            found for "{enteredFullName}".
                          </span>
                        </div>
                        <span className="text-[10px] font-mono font-bold bg-green-100 text-green-800 border border-green-300 px-2 py-0.5 rounded">
                          NEW PATIENT
                        </span>
                      </div>
                    ) : null}
                  </div>
                )}
              </div>

              {/* 2. ENTER PATIENT DETAILS (DOB, AGE, GENDER) */}
              <div className="space-y-4">
                <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider pb-1 border-b border-[#E2E8F0]">
                  2. Patient Details
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-4">
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Date of Birth (DOB)
                    </label>
                    <input
                      type="date"
                      value={formData.dob}
                      onChange={(e) => handleDobChange(e.target.value)}
                      max={new Date().toISOString().split("T")[0]}
                      className="w-full border border-[#94A3B8] rounded-lg px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-medium text-gray-900"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5 flex items-center justify-between">
                      <span>Age (Years)</span>
                      {formData.age > 0 && formData.age < 18 && (
                        <span className="text-[10px] bg-amber-100 text-amber-800 font-bold px-1.5 py-0.5 rounded">
                          Pediatric
                        </span>
                      )}
                    </label>
                    <div className="relative">
                      <input
                        type="number"
                        min="0"
                        max="130"
                        value={formData.age > 0 ? formData.age : ""}
                        onChange={(e) => handleAgeChange(e.target.value)}
                        placeholder="Age"
                        className="w-full border border-[#94A3B8] rounded-lg px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-bold text-gray-900 pr-12"
                      />
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 text-xs font-semibold">
                        yrs
                      </span>
                    </div>
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Sex at Birth <span className="text-red-500">*</span>
                    </label>
                    <select
                      value={formData.sex}
                      onChange={(e) =>
                        setFormData({ ...formData, sex: e.target.value as any })
                      }
                      className="w-full border border-[#94A3B8] rounded-lg px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-medium text-gray-900"
                      required
                    >
                      <option value="">Select...</option>
                      <option value="Male">Male</option>
                      <option value="Female">Female</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Blood Group
                    </label>
                    <select
                      value={formData.bloodGroup}
                      onChange={(e) =>
                        setFormData({ ...formData, bloodGroup: e.target.value })
                      }
                      className="w-full border border-[#94A3B8] rounded-lg px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-medium text-gray-900"
                    >
                      <option value="">Select Blood Group...</option>
                      <option value="A+">A+</option>
                      <option value="A-">A-</option>
                      <option value="B+">B+</option>
                      <option value="B-">B-</option>
                      <option value="AB+">AB+</option>
                      <option value="AB-">AB-</option>
                      <option value="O+">O+</option>
                      <option value="O-">O-</option>
                      <option value="Unknown">Unknown / Not Tested</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* 3. CONTACT INFORMATION */}
              <div className="space-y-4">
                <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider pb-1 border-b border-[#E2E8F0]">
                  3. Contact Information
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Mobile Phone <span className="text-red-500">*</span>
                    </label>
                    <PhoneInput
                      value={formData.phone}
                      onChange={handlePhoneChange}
                      placeholder="98765 43210"
                      required
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Email Address{" "}
                      <span className="text-[11px] text-[#64748B] font-normal">
                        (Optional)
                      </span>
                    </label>
                    <Input
                      type="email"
                      value={formData.email}
                      onChange={(v) => setFormData({ ...formData, email: v })}
                      placeholder="patient@example.com"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                    Address / City{" "}
                    <span className="text-[11px] text-[#64748B] font-normal">
                      (Street address, City)
                    </span>
                  </label>
                  <Input
                    value={formData.address}
                    onChange={(v) => setFormData({ ...formData, address: v })}
                    placeholder="e.g. 24 Park Avenue, Boston, MA"
                  />
                </div>
              </div>

              {/* 4. EMERGENCY CONTACT */}
              <div className="space-y-4">
                <div className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider pb-1 border-b border-[#E2E8F0]">
                  4. Emergency Contact
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Contact Name
                    </label>
                    <Input
                      value={formData.emergencyName}
                      onChange={(v) =>
                        setFormData({ ...formData, emergencyName: v })
                      }
                      placeholder="Full name"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Relationship
                    </label>
                    <select
                      value={formData.emergencyRelationship}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          emergencyRelationship: e.target.value,
                        })
                      }
                      className="w-full border border-[#94A3B8] rounded-lg px-3 py-2 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-medium text-gray-900"
                    >
                      <option value="Spouse">Spouse</option>
                      <option value="Parent">Parent</option>
                      <option value="Child">Child</option>
                      <option value="Sibling">Sibling</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-[12px] font-semibold text-gray-800 block mb-1.5">
                      Emergency Phone
                    </label>
                    <PhoneInput
                      value={formData.emergencyPhone}
                      onChange={handleEmergencyPhoneChange}
                      placeholder="98765 43210"
                    />
                  </div>
                </div>
              </div>

              {/* Action Buttons (New Patient Flow -> Generate Patient ID & Proceed to Next Step) */}
              <div className="flex justify-end gap-3 pt-4 border-t border-[#E2E8F0]">
                {onBack && (
                  <Btn variant="outline" type="button" onClick={onBack}>
                    Cancel
                  </Btn>
                )}
                <Btn
                  variant="primary"
                  type="submit"
                >
                  <span>✓</span> Create Patient Record, Generate Patient ID
                  &amp; Proceed to Next Step →
                </Btn>
              </div>
            </form>
          </div>
        )}

        {/* ── TAB 2: EXISTING PATIENT REVISIT ─────────────────────────── */}
        {activeTab === "revisit" && (
          <div className="bg-white border-2 border-[#CBD5E1] rounded p-7 shadow-md space-y-6">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-4">
              <div>
                <h2 className="text-[16px] font-bold text-gray-900 flex items-center gap-2">
                  <span>🔄</span> Existing Patient Revisit Search
                </h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Search by permanent UMR, Patient Name, or Phone to create a
                  new visit encounter while retaining their lifetime UMR.
                </p>
              </div>
            </div>

            {/* Search Input */}
            <div className="relative">
              <input
                type="text"
                value={searchText}
                onChange={(e) => {
                  const v = e.target.value
                  setSearchText(v)
                  if (!(/^[\d\s-]+$/.test(v) && v.replace(/\D/g, "").length >= 11)) setSearchQuery(v)
                }}
                placeholder="Search by UMR, patient name, phone number or Aadhaar number..."
                className="w-full border-2 border-[#94A3B8] rounded px-4 py-2.5 text-[13px] bg-white focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-blue-100 font-medium text-gray-900 placeholder:text-gray-400"
              />
              <span className="absolute right-3.5 top-2.5 text-gray-400 text-sm">
                🔍
              </span>
            </div>

            {searchAadhaarHit && (
              <div className="bg-emerald-50 border border-emerald-400 rounded px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px] text-emerald-950">
                <span>
                  ✓ Aadhaar match: <strong>{searchAadhaarHit.full_name}</strong> · UMR <strong className="font-mono">{searchAadhaarHit.patient_id}</strong>
                  {searchAadhaarHit.aadhar_masked ? ` · ${searchAadhaarHit.aadhar_masked}` : ""}
                </span>
                <button
                  type="button"
                  className="px-3 py-1 bg-emerald-700 text-white font-bold rounded cursor-pointer"
                  onClick={() => {
                    setSearchText(searchAadhaarHit.patient_id)
                    setSearchQuery(searchAadhaarHit.patient_id)
                  }}
                >
                  Open this patient
                </button>
              </div>
            )}

            {/* Results Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredPatients.length === 0 ? (
                <div className="col-span-2 text-center py-10 text-gray-500 text-[13px]">
                  No registered patients matched your search. Switch to{" "}
                  <strong>Registration</strong> to add them.
                </div>
              ) : (
                filteredPatients.map((p) => {
                  const pEncounters = db.getEncountersForPatient(p.umr)
                  return (
                    <div
                      key={p.umr}
                      className="border-2 border-[#E2E8F0] hover:border-[#1B4FD8] rounded p-4.5 bg-white shadow-sm transition-all flex flex-col justify-between"
                    >
                      <div>
                        <div className="flex justify-between items-start mb-2">
                          <div>
                            <div className="font-bold text-[14.5px] text-gray-900">
                              {p.name}
                            </div>
                            <div className="text-[11.5px] text-[#64748B]">
                              {p.age} yrs · {p.sex} · {p.phone}
                              {p.bloodGroup ? ` · Blood: ${p.bloodGroup}` : ""}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleOpenEditPatient(p)}
                              className="text-xs px-2.5 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold border border-slate-300 transition-colors cursor-pointer flex items-center gap-1 shadow-2xs"
                              title="Edit patient details"
                            >
                              <span>✏️</span> Edit
                            </button>
                            <span className="font-mono text-[12.5px] font-bold text-[#1B4FD8] bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                              {p.umr}
                            </span>
                          </div>
                        </div>

                        {/* Past Visits history preview */}
                        <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-2.5 my-2.5 text-[11.5px] space-y-1">
                          <div className="font-semibold text-gray-700 flex justify-between">
                            <span>Past OP Visits On Record:</span>
                            <span className="font-mono text-[#D97706]">
                              {pEncounters.length} Visits in Database
                            </span>
                          </div>
                          {pEncounters.length > 0 ? (
                            pEncounters.slice(0, 3).map((pv) => (
                              <div
                                key={pv.id}
                                className="flex justify-between text-[#475569]"
                              >
                                <span>
                                  • {pv.opNumber} ({pv.date || pv.createdAt?.split("T")[0] || pv.registrationTime})
                                </span>
                                <span className="text-[#64748B]">
                                  {pv.dept}
                                </span>
                              </div>
                            ))
                          ) : (
                            <div className="text-gray-400 italic">
                              No past encounters
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="flex justify-between items-center pt-2 border-t border-[#F1F5F9] mt-2 gap-2 flex-wrap">
                        <span className="text-[11.5px] text-[#166534] font-semibold">
                          ✓ Retain {p.umr}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenEditPatient(p)}
                            className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 border border-[#CBD5E1] text-[12px] font-semibold rounded transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
                            title="Edit patient demographics & contact information"
                          >
                            <span>✏️</span> Edit Details
                          </button>
                          <button
                            onClick={() => handleCreateRevisitEncounter(p)}
                            className="px-3.5 py-1.5 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12px] font-semibold rounded transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                          >
                            <span>🔄</span> Generate New Visit OP Number ➔
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        )}

        {/* ── TAB 3: DIGITAL OP BOOK & TODAYS REGISTRATIONS ───────────── */}
        {/* ── TAB: BOOK APPOINTMENT ──────────────────────────────────────────
            Reception registers and books in one place. The doctor is chosen
            here (directly off the roster, or by AI symptom triage), the visit
            moves to "Doctor Assigned", and the OP nurse and the assigned doctor
            both see the patient immediately -- the nurse in her waiting list,
            the doctor in their workspace inbox. */}
        {activeTab === "appointment" && (
          <div className="p-5 space-y-4">
            {booked ? (
              <div className="rounded border border-[#BBF7D0] bg-[#F0FDF4] p-5">
                <h3 className="text-[15px] font-bold text-[#15803D]">
                  Appointment booked — {booked.name} with {booked.doctor}
                </h3>
                <p className="text-[12.5px] text-[#166534] mt-1">
                  {booked.umr} · {booked.opNumber} · {booked.dept} ·{" "}
                  {booked.room} · token{" "}
                  <span className="font-mono">{booked.token}</span>
                </p>

                <div className="mt-4 grid gap-2 sm:grid-cols-4">
                  <div className="bg-white border border-[#BBF7D0] rounded px-3 py-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#15803D]">
                      Sent to OP department
                    </p>
                    <p className="text-[11.5px] text-[#166534] mt-0.5">
                      Nurse station, for baseline vitals
                    </p>
                  </div>
                  <div className="bg-white border border-[#BBF7D0] rounded px-3 py-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#15803D]">
                      Doctor notified
                    </p>
                    <p className="text-[11.5px] text-[#166534] mt-0.5">
                      {booked.doctor} — in their workspace
                    </p>
                  </div>
                  <div className="bg-white border border-[#86EFAC] rounded px-3 py-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#15803D]">
                      📱 Patient Alert
                    </p>
                    <div className="mt-0.5">
                      <MessageDeliveryStatus encounterId={booked.encounterId} kind="appointment_booked" phone={booked.phone} compact />
                    </div>
                  </div>
                  <div className="bg-white border border-[#FDE68A] rounded px-3 py-2">
                    <p className="text-[10.5px] font-bold uppercase tracking-wide text-[#92400E]">
                      Next at this desk
                    </p>
                    <p className="text-[11.5px] text-[#B45309] mt-0.5">
                      Collect the consultation fee
                    </p>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {onGoToBilling && (
                    <button
                      type="button"
                      onClick={() => onGoToBilling(booked.encounterId)}
                      className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-semibold rounded shadow-xs transition-colors cursor-pointer"
                    >
                      💳 Collect consultation fee →
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setBooked(null)
                      setActiveTab("new")
                    }}
                    className="px-4 py-2 bg-white hover:bg-[#F8FAFC] border border-[#DDE2EC] text-[#334155] text-[12.5px] font-semibold rounded transition-colors cursor-pointer"
                  >
                    Register next patient
                  </button>
                  <button
                    type="button"
                    onClick={() => setBooked(null)}
                    className="text-[11.5px] font-semibold text-[#15803D] cursor-pointer"
                  >
                    Book another appointment
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="bg-white border border-[#DDE2EC] rounded p-4">
                  <h3 className="text-[13px] font-bold text-gray-900">
                    Book a doctor for this patient
                  </h3>
                  <p className="text-[11.5px] text-[#64748B] mt-0.5">
                    {selectedEncounter
                      ? `Booking for ${selectedEncounter.patientName} (${selectedEncounter.umr} · ${selectedEncounter.opNumber}).`
                      : "Register a patient or pick one from the OP book first, or book a walk-in below."}
                  </p>
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => setBookingOpen(true)}
                      className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-semibold rounded shadow-xs transition-colors cursor-pointer"
                    >
                      🗓{" "}
                      {selectedEncounter
                        ? "Choose doctor & book"
                        : "Book walk-in appointment"}
                    </button>
                  </div>
                </div>

                <div className="bg-white border border-[#DDE2EC] rounded">
                  <div className="px-4 py-2.5 border-b border-[#DDE2EC]">
                    <h3 className="text-[12.5px] font-bold text-gray-900">
                      Registered today, no doctor booked yet (
                      {unassignedToday.length}
                      )
                    </h3>
                  </div>
                  <div className="max-h-72 overflow-y-auto">
                    {unassignedToday
                      .slice(0, 25)
                      .map((e) => (
                        <button
                          key={e.id}
                          type="button"
                          onClick={() => {
                            setSelectedEncounter(e)
                            setBookingOpen(true)
                          }}
                          className="w-full text-left px-4 py-2.5 border-b border-[#F1F5F9] hover:bg-[#F8FAFC] flex items-center justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <p className="text-[12.5px] font-semibold text-gray-900 truncate">
                              {e.patientName}
                            </p>
                            <p className="text-[11px] font-mono text-[#64748B]">
                              {e.umr} · {e.opNumber} · {e.age}
                              {e.sex?.[0]} ·{" "}
                              {e.chiefComplaint || "No complaint recorded"}
                            </p>
                          </div>
                          <span className="text-[11.5px] font-semibold text-[#1B4FD8] whitespace-nowrap">
                            Book →
                          </span>
                        </button>
                      ))}
                    {unassignedToday.length === 0 && (
                      <p className="p-5 text-center text-[12px] text-[#94A3B8]">
                        Everyone registered today already has a doctor booked.
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {activeTab === "records" && (
          <div className="space-y-6">
            {/* OP Book Card Preview */}
            {selectedEncounter && (
              <div
                ref={cardPreviewRef}
                className="bg-white border-2 border-[#CBD5E1] rounded p-4 md:p-6 shadow-md space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-2 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <h3 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
                      <span>🪪</span> OP Card
                    </h3>
                    <p className="text-[11.5px] text-[#64748B]">
                      One card for life, valid at every department. Scanning its
                      QR opens the patient&apos;s complete record &mdash; no login needed.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setActiveTab("new")}
                      className="px-3 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-[12px] font-semibold rounded transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <span>+</span> New Registration
                    </button>
                    <Btn
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        printOpCard(
                          opCardDataFor(selectedEncounter.umr, {
                            patientName: selectedEncounter.patientName,
                            age: selectedEncounter.age,
                            sex: selectedEncounter.sex,
                            phone: selectedEncounter.phone,
                            bloodGroup: selectedEncounter.bloodGroup,
                          }),
                          branding,
                        )
                      }
                    >
                      <Icon.Download /> Print OP Card
                    </Btn>
                    {/* Reception's next desk is Appointments, where symptom triage
                        picks the doctor. This used to open the OP Clinical Journey
                        -- a six-panel clinical pathway that is not reception's
                        screen -- so registering a patient dumped the front desk
                        into a workflow meant for the wards. */}
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedJourneyEncounter(selectedEncounter)
                      }
                      className="px-3 py-1.5 bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#1B4FD8] text-[12px] font-bold rounded-none border border-blue-200 transition-colors flex items-center gap-1 cursor-pointer"
                    >
                      <span>✨</span> Clinical Journey →
                    </button>
                    {onBookAppointment && (
                      <button
                        type="button"
                        onClick={() => setActiveTab("appointment")}
                        className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-semibold rounded-none shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>✨</span> Book appointment &amp; triage →
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-col items-center gap-3 py-2">
                  <OpCardPreview
                    card={opCardDataFor(selectedEncounter.umr, {
                      patientName: selectedEncounter.patientName,
                      age: selectedEncounter.age,
                      sex: selectedEncounter.sex,
                      phone: selectedEncounter.phone,
                      bloodGroup: selectedEncounter.bloodGroup,
                    })}
                    branding={branding}
                  />
                  <button
                    type="button"
                    onClick={() => openJourneyForCode(cardBarcodeValue(selectedEncounter.umr))}
                    title="Opens the patient's complete record in a new tab"
                    className="text-[12px] font-semibold text-[#1B4FD8] hover:underline cursor-pointer"
                  >
                    Open patient record (same as scanning the card) →
                  </button>
                  {/* The registration message: sent automatically once the
                      registration reaches the server; its real outcome here. */}
                  <div className="w-full max-w-xl border-t border-[#E2E8F0] pt-2">
                    <MessageDeliveryStatus
                      encounterId={selectedEncounter.id}
                      kind="op_registered"
                      phone={selectedEncounter.phone}
                    />
                  </div>
                </div>
              </div>
            )}

            {/* Card scan / lookup. A USB or Bluetooth scanner works on any
                screen; this field is for typing a code by hand. */}
            <form
              className="bg-white border-2 border-[#CBD5E1] rounded p-4 shadow-md flex flex-wrap items-center gap-3"
              onSubmit={(e) => {
                e.preventDefault()
                if (cardCode.trim()) openJourneyForCode(cardCode.trim())
                setCardCode("")
              }}
            >
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-bold text-gray-900">Scan OP card</div>
                <div className="text-[11.5px] text-[#64748B]">
                  Scan the card&apos;s QR with a phone or a 2-D desk scanner, or type the UMR / OP number here. Opens the
                  patient&apos;s complete record in a new tab, with the full history download and card print.
                </div>
              </div>
              <input
                value={cardCode}
                onChange={(e) => setCardCode(e.target.value)}
                placeholder="UMR or OP number"
                className="border border-[#CBD5E1] rounded px-3 py-2 text-[12.5px] font-mono w-56 focus:outline-none focus:border-[#1B4FD8]"
              />
              <Btn variant="primary" size="sm" type="submit" disabled={!cardCode.trim()}>
                Open record
              </Btn>
            </form>

            {/* Today's Registration Log Table */}
            <div className="bg-white border-2 border-[#CBD5E1] rounded shadow-md overflow-hidden">
              <div className="px-5 py-3 border-b border-[#DDE2EC] bg-[#F8FAFC] flex justify-between items-center">
                <div>
                  <h3 className="text-[13.5px] font-bold text-gray-900">
                    Database Encounter Registry
                  </h3>
                  <p className="text-[11px] text-[#64748B]">
                    All registered outpatients with permanent UMR and visit OP
                    numbers.
                  </p>
                </div>
                <span className="text-[11.5px] text-[#64748B]">
                  Total: {encounters.length} Records
                </span>
              </div>
              <table className="w-full text-left">
                <thead className="border-b border-[#DDE2EC] bg-[#FAFAFA]">
                  <tr>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Permanent UMR
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Current OP No
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Patient Name
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Age
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Phone
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Type
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider">
                      Time
                    </th>
                    <th className="px-4 py-2.5 text-[11px] font-semibold text-[#64748B] uppercase tracking-wider text-right">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9] text-[12.5px]">
                  {encounters.map((e) => (
                    <tr
                      key={e.id}
                      onClick={() => handleViewOpBook(e)}
                      className={`hover:bg-[#F8FAFC] cursor-pointer transition-colors ${
                        selectedEncounter?.id === e.id ? "bg-[#EFF6FF]" : ""
                      }`}
                    >
                      <td className="px-4 py-3 font-mono font-bold text-[#1B4FD8]">
                        {e.umr}
                      </td>
                      <td className="px-4 py-3 font-mono font-bold text-[#D97706]">
                        {e.opNumber}
                      </td>
                      <td className="px-4 py-3 font-semibold text-gray-900">
                        {e.patientName}
                      </td>
                      <td className="px-4 py-3 font-mono text-gray-700">
                        {e.age} yrs
                      </td>
                      <td className="px-4 py-3 text-gray-700">{e.phone}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                            e.isNew
                              ? "bg-[#DCFCE7] text-[#15803D]"
                              : "bg-[#FEF3C7] text-[#B45309]"
                          }`}
                        >
                          {e.isNew ? "New Patient" : "Revisit Encounter"}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-mono text-gray-500 whitespace-nowrap">
                        {e.date ? `${e.date} ${e.registrationTime}` : e.registrationTime}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={(ev) => {
                              ev.stopPropagation()
                              setSelectedJourneyEncounter(e)
                            }}
                            className="px-2.5 py-1 bg-purple-50 text-purple-700 hover:bg-purple-100 rounded-none text-[11.5px] font-bold border border-purple-200 transition-colors cursor-pointer"
                            title="View Complete Outpatient Clinical Journey Timeline"
                          >
                            ✨ Journey →
                          </button>
                          <button
                            onClick={(ev) => {
                              ev.stopPropagation()
                              handleViewOpBook(e)
                            }}
                            className="px-2.5 py-1 bg-blue-50 text-[#1B4FD8] hover:bg-blue-100 rounded-none text-[11.5px] font-semibold border border-blue-200 transition-colors"
                          >
                            View Pass
                          </button>
                          <button
                            onClick={(ev) => {
                              ev.stopPropagation()
                              if (
                                window.confirm(
                                  `Delete patient record and encounter for ${e.patientName} (${e.umr})?`,
                                )
                              ) {
                                db.deletePatientByUmr(e.umr)
                                refreshFromDb()
                              }
                            }}
                            className="px-2 py-1 text-red-600 hover:bg-red-50 rounded text-[11px] font-semibold border border-red-200 transition-colors"
                            title="Delete patient and encounter from database"
                          >
                            🗑️
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
