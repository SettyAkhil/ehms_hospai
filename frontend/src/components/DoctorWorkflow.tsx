import React, { useState, useEffect } from "react"
import DictationInput from "./voice/DictationInput"
import DictationTextarea from "./voice/DictationTextarea"
import { handOff } from "../services/handoffs"
import { ALL_LAB_TESTS } from "./laboratory/labCatalogueSchema"
import { DiagnosticTariffDatabase } from "../services/diagnosticTariffDb"
import { PriceMaster, bindServicePrices } from "../services/priceMaster"
import { Icon } from "./icons"
import { Btn, Input, StatusBadge } from "./shared"
import { db, DBOPEncounter, DBPatient } from "../services/db"
import { doesDoctorMatchEncounter } from "../services/doctorPortalDb"
import { getDoctorMaster } from "../services/doctorMaster"
import { BillingDatabase, InvoiceItem } from "../services/billingDb"
import { LabOrderDatabase, priceForTest } from "../services/labOrdersDb"
import {
  isRadiologyTest,
  getModalityForTest,
  getRoomForModality,
  resolveInvestigationDepartment,
} from "../utils/testClassifier"
import { OpReportsService } from "../services/opReportsDb"
import {
  PharmacyDatabase,
  AppPrescription,
  AppPrescriptionItem,
  PrescriptionSource,
  AppPharmacyBill,
} from "../services/pharmacyDb"
import { AuditDatabase } from "../services/auditDb"
import { calculateMedicineQuantity } from "../utils/prescriptionQuantity"

interface DoctorProfile {
  id: string
  name: string
  specialty: string
  room: string
}

export interface OrderedClinicalService {
  id: string
  name: string
  category: "Procedure / Surgery" | "Nursing" | "Consultation" | "Consumables" | "Radiology / Imaging" | "Laboratory" | "Room / Bed Charges"
  cptCode: string
  price: number
  quantity: number
}

export interface HospitalServiceItem {
  id: string
  name: string
  category: OrderedClinicalService["category"]
  cpt: string
  price: number
}

export const MASTER_HOSPITAL_SERVICES: HospitalServiceItem[] = [
  {
    id: "SVC-01",
    name: "Minor Wound Dressing & Sterile Bandaging",
    category: "Procedure / Surgery",
    cpt: "12001",
    price: 0,
  },
  {
    id: "SVC-02",
    name: "Suture Removal & Wound Inspection",
    category: "Procedure / Surgery",
    cpt: "12002",
    price: 0,
  },
  {
    id: "SVC-03",
    name: "Nebulization Protocol Therapy (Single Session)",
    category: "Procedure / Surgery",
    cpt: "94640",
    price: 0,
  },
  {
    id: "SVC-04",
    name: "Therapeutic IM / IV Injection Administration",
    category: "Nursing",
    cpt: "96372",
    price: 0,
  },
  {
    id: "SVC-05",
    name: "12-Lead Diagnostic ECG Recording & Report",
    category: "Radiology / Imaging",
    cpt: "93000",
    price: 0,
  },
  {
    id: "SVC-06",
    name: "2D Transthoracic Echocardiography (Echo)",
    category: "Procedure / Surgery",
    cpt: "93306",
    price: 0,
  },
  {
    id: "SVC-07",
    name: "Bedside Focused Ultrasound Examination",
    category: "Radiology / Imaging",
    cpt: "76705",
    price: 0,
  },
  {
    id: "SVC-08",
    name: "Ear Syringing & Cerumen Removal",
    category: "Procedure / Surgery",
    cpt: "69210",
    price: 0,
  },
  {
    id: "SVC-09",
    name: "Minor Incision & Drainage (I&D)",
    category: "Procedure / Surgery",
    cpt: "10060",
    price: 0,
  },
  {
    id: "SVC-10",
    name: "STAT Glucometer Blood Sugar Test",
    category: "Laboratory",
    cpt: "82962",
    price: 0,
  },
  {
    id: "SVC-11",
    name: "IV Cannulation & Infusion Line Setup",
    category: "Nursing",
    cpt: "99505",
    price: 0,
  },
  {
    id: "SVC-12",
    name: "Foley Catheterization & Bladder Care",
    category: "Nursing",
    cpt: "51702",
    price: 0,
  },
  {
    id: "SVC-13",
    name: "Nasogastric (NG) Tube Insertion",
    category: "Nursing",
    cpt: "43752",
    price: 0,
  },
  {
    id: "SVC-14",
    name: "Plaster Slab / Splint Application",
    category: "Procedure / Surgery",
    cpt: "29125",
    price: 0,
  },
  {
    id: "SVC-15",
    name: "Foreign Body Removal (Skin / Subcutaneous)",
    category: "Procedure / Surgery",
    cpt: "10120",
    price: 0,
  },
  {
    id: "SVC-16",
    name: "Inpatient Bed Admission & Transfer Booking",
    category: "Room / Bed Charges",
    cpt: "99222",
    price: 0,
  },
]
// Amounts are set by Administration > Rates & Charges (read by service name), not written in the code.
bindServicePrices(MASTER_HOSPITAL_SERVICES, (i) => i.name)

/**
 * Everything a doctor can order as a service / procedure: the standard list, the department tariff lines and
 * the charges Administration added (Rates & Charges), minus anything Administration deleted. Prices are read
 * live from the rate master (0 = not set).
 */
export function getServiceCatalogue(): HospitalServiceItem[] {
  const seen = new Set<string>()
  const out: HospitalServiceItem[] = []
  const push = (it: HospitalServiceItem) => {
    const k = it.name.toLowerCase().trim()
    if (!k || seen.has(k) || PriceMaster.isHidden(`svc:${it.name}`)) return
    seen.add(k)
    out.push(it)
  }
  for (const m of MASTER_HOSPITAL_SERVICES) push({ ...m, price: PriceMaster.service(m.name) })
  const cat = BillingDatabase.getDepartmentTariffCatalog() as Record<string, { category: string; description: string; cpt: string }[]>
  for (const list of Object.values(cat))
    for (const t of list)
      push({ id: `svc:${t.description}`, name: t.description, category: t.category as HospitalServiceItem["category"], cpt: t.cpt, price: PriceMaster.service(t.description) })
  for (const c of PriceMaster.custom().filter((c) => !["Administrative", "Room / Bed"].includes(c.category)))
    push({ id: c.id, name: c.name, category: c.category as HospitalServiceItem["category"], cpt: "", price: c.price })
  return out
}

export interface OrderableTest {
  name: string
  kind: "Laboratory" | "Radiology"
  group: string
  price: number
}

// The imaging catalogue lives in the Radiology screen; it is loaded on demand (not bundled into this screen).
let imagingCache: { code: string; study: string; category: string }[] | null = null
let imagingLoading = false
function loadImaging() {
  if (imagingCache || imagingLoading || typeof window === "undefined" || (globalThis as any).__HOSPAI_TEST__) return
  imagingLoading = true
  import("./Radiology")
    .then((m) => {
      imagingCache = ((m as any).IMAGING_CATALOG || []).map((i: any) => ({ code: i.code, study: i.study, category: i.category }))
      window.dispatchEvent(new CustomEvent("hospai_imaging_catalogue_ready"))
    })
    .catch(() => {
      imagingLoading = false
    })
}

/** Lab tests and imaging studies the hospital offers (catalogue + tests Administration added), minus deleted ones, with live prices. */
export function getOrderableTests(): OrderableTest[] {
  const seen = new Set<string>()
  const out: OrderableTest[] = []
  const push = (t: OrderableTest) => {
    const k = t.name.toLowerCase().trim()
    if (!k || seen.has(k)) return
    seen.add(k)
    out.push(t)
  }
  for (const t of ALL_LAB_TESTS) if (!PriceMaster.isHidden(`lab:${t.code}`)) push({ name: t.name, kind: "Laboratory", group: t.category, price: DiagnosticTariffDatabase.getPriceByCode(t.code) })
  loadImaging()
  for (const t of imagingCache || []) if (!PriceMaster.isHidden(`rad:${t.code}`)) push({ name: t.study, kind: "Radiology", group: t.category, price: DiagnosticTariffDatabase.getPriceByCode(t.code) })
  for (const t of DiagnosticTariffDatabase.getAllTariffs())
    if (t.hospitalAvailability !== "Unavailable" && !PriceMaster.isHidden(`lab:${t.code}`) && !PriceMaster.isHidden(`rad:${t.code}`)) push({ name: t.name, kind: t.category === "Laboratory" ? "Laboratory" : "Radiology", group: t.subCategory || t.department, price: t.price })
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export const ALL_DOCTORS_PROFILE: DoctorProfile = {
  id: "all",
  name: "All Doctors (Combined Hospital Queue)",
  specialty: "All Departments",
  room: "All Rooms",
}

export function getActiveDoctorProfiles(): DoctorProfile[] {
  const master = getDoctorMaster().filter((d) => d.verified)
  return master.map((d) => ({
    id: d.id,
    name: d.name,
    specialty: d.specialty || "General Medicine",
    room: d.room || "Room 101",
  }))
}

// Dummy prescription templates removed for production safety.

export default function DoctorWorkflow({
  onNavigateToOPWorkflow,
}: {
  onNavigateToOPWorkflow?: (encounterId?: string) => void
}) {
  const [registeredDoctors, setRegisteredDoctors] = useState<DoctorProfile[]>(
    () => getActiveDoctorProfiles(),
  )
  const [selectedDoctor, setSelectedDoctor] = useState<DoctorProfile | null>(
    () => {
      const list = getActiveDoctorProfiles()
      return list.length > 0 ? list[0] : null
    },
  )

  useEffect(() => {
    const updateDocs = () => {
      const docs = getActiveDoctorProfiles()
      setRegisteredDoctors(docs)
      setSelectedDoctor((prev) => {
        if (!prev) return docs.length > 0 ? docs[0] : null
        if (prev.id === "all") return docs.length > 0 ? prev : null
        const found = docs.find((d) => d.id === prev.id || d.name === prev.name)
        return found || (docs.length > 0 ? docs[0] : null)
      })
    }
    window.addEventListener("doctor_master_updated", updateDocs)
    return () => {
      window.removeEventListener("doctor_master_updated", updateDocs)
    }
  }, [])
  const [encounters, setEncounters] = useState<DBOPEncounter[]>([])
  const [patients, setPatients] = useState<DBPatient[]>([])
  const [activeEncounterId, setActiveEncounterId] = useState<string | null>(
    null,
  )

  // Consultation Form State
  const [clinicalAssessment, setClinicalAssessment] = useState("")
  const [diagnosis, setDiagnosis] = useState("")
  const [icd10, setIcd10] = useState("")
  const [medications, setMedications] = useState<{
    medicine: string
    strength: string
    dosage: string
    frequency: string
    route: string
    duration: string
    instructions?: string
    remarks?: string
    quantity: number
  }[]>([
    {
      medicine: "Aspirin",
      strength: "81mg",
      dosage: "1 tab",
      frequency: "OD (Once Daily)",
      route: "Oral",
      duration: "30 days",
      instructions: "Take after breakfast",
      quantity: 30,
    },
    {
      medicine: "Atorvastatin",
      strength: "40mg",
      dosage: "1 tab",
      frequency: "HS (Bedtime)",
      route: "Oral",
      duration: "30 days",
      instructions: "Take at bedtime",
      quantity: 30,
    },
  ])
  const [rxMode, setRxMode] = useState<"DIGITAL" | "UPLOAD">("DIGITAL")
  const [uploadedRxImage, setUploadedRxImage] = useState<string | null>(null)
  const [patientMedHistory, setPatientMedHistory] = useState<AppPharmacyBill[]>(
    [],
  )
  const [investigations, setInvestigations] = useState<string[]>([])
  const [orderedServices, setOrderedServices] =
    useState<OrderedClinicalService[]>([])
  const [selectedServiceId, setSelectedServiceId] = useState<string>("")
  const [testQuery, setTestQuery] = useState("")
  const [testError, setTestError] = useState("")
  // re-render when Administration changes a rate, or the pharmacy / tariff lists change
  const [, setRateTick] = useState(0)
  useEffect(() => {
    const bump = () => setRateTick((n) => n + 1)
    const offs = [PriceMaster.onUpdate(bump), DiagnosticTariffDatabase.onUpdate(bump)]
    window.addEventListener("hospai_pharmacy_updated", bump)
    window.addEventListener("hospai_imaging_catalogue_ready", bump)
    return () => {
      offs.forEach((f) => f())
      window.removeEventListener("hospai_pharmacy_updated", bump)
      window.removeEventListener("hospai_imaging_catalogue_ready", bump)
    }
  }, [])
  const [selectedServiceQty, setSelectedServiceQty] = useState<number>(1)

  const [advice, setAdvice] = useState("")

  const [submittedAlert, setSubmittedAlert] = useState<{
    patientName: string
    umr: string
    opNumber: string
    medCount: number
    servicesCount: number
    totalAmount: number
  } | null>(null)



  const [submitSuccess, setSubmitSuccess] = useState(false)
  const alertRef = React.useRef<HTMLDivElement>(null)

  // Sync with DB
  const refreshDb = (forceReload = false) => {
    const encs = db.getEncounters()
    const pats = db.getPatients()
    setEncounters(encs)
    setPatients(pats)

    const docQueue =
      !selectedDoctor
        ? []
        : selectedDoctor.id === "all"
          ? encs
          : encs.filter((e) => doesDoctorMatchEncounter(selectedDoctor, e))

    if (docQueue.length > 0) {
      const match =
        docQueue.find((e) => e.id === activeEncounterId) || docQueue[0]
      if (forceReload || !activeEncounterId) {
        setActiveEncounterId(match.id)
        loadEncounterData(match)
      }
    } else {
      setActiveEncounterId(null)
    }
  }

  useEffect(() => {
    setSubmittedAlert(null)
    setSubmitSuccess(false)
    refreshDb(true)
    const unsub = db.subscribe(() => {
      refreshDb(false)
    })
    return () => {
      unsub()
    }
  }, [selectedDoctor])

  const loadEncounterData = (enc: DBOPEncounter) => {
    setClinicalAssessment(
      enc.assessment ||
        `Patient presents with ${enc.chiefComplaint || enc.symptoms.join(", ") || "presenting symptoms"}. Vitals stable on evaluation.`,
    )
    setDiagnosis(
      enc.diagnosis ||
        (enc.dept === "Cardiology"
          ? "Stable Angina / Rule-out ACS"
          : "Musculoskeletal Lumbar Strain"),
    )
    setIcd10(enc.icd10 || "")
    if (enc.prescription && enc.prescription.length > 0) {
      setMedications(enc.prescription as any)
    } else {
      setMedications([])
    }
    if (enc.investigations && enc.investigations.length > 0) {
      setInvestigations(enc.investigations)
    } else {
      setInvestigations([])
    }
    if (
      enc.services &&
      Array.isArray(enc.services) &&
      enc.services.length > 0
    ) {
      setOrderedServices(
        enc.services.map((s, idx) => ({
          id: s.id || `svc-${idx}`,
          name: s.name,
          category: (s.category || "Procedure / Surgery") as any,
          cptCode: s.cptCode || "12001",
          price: Number(s.price || 0),
          quantity: Number(s.quantity || 1),
        })),
      )
    } else {
      setOrderedServices([])
    }
    if (enc.advice) {
      setAdvice(enc.advice)
    } else {
      setAdvice("")
    }
  }

  // Filter doctor queue strictly by assigned doctor
  const doctorQueue =
    !selectedDoctor
      ? []
      : selectedDoctor.id === "all"
        ? encounters
        : encounters.filter((e) => doesDoctorMatchEncounter(selectedDoctor, e))

  const activeEncounter =
    doctorQueue.find((e) => e.id === activeEncounterId) ||
    doctorQueue[0] ||
    null
  const activePatientRecord = activeEncounter
    ? patients.find((p) => p.umr === activeEncounter.umr)
    : null
  const previousEncounters = activeEncounter
    ? encounters.filter(
        (e) => e.umr === activeEncounter.umr && e.id !== activeEncounter.id,
      )
    : []

  const handleSelectPatient = (enc: DBOPEncounter) => {
    setSubmittedAlert(null)
    setSubmitSuccess(false)
    setActiveEncounterId(enc.id)
    loadEncounterData(enc)

    // If currently waiting, set to Under Consultation
    if (
      enc.status === "Awaiting Doctor" ||
      enc.status === "Doctor Assigned" ||
      enc.status === "In Queue"
    ) {
      db.updateEncounter(enc.id, { status: "Under Consultation" })
    }

    // Load Med History
    if (enc.umr) {
      const allBills = PharmacyDatabase.getBills()
      const ptBills = allBills.filter((b) => b.uhid === enc.umr)
      setPatientMedHistory(ptBills)
    }
  }

  const handleAddMedication = () => {
    setMedications((prev) => [
      ...prev,
      {
        medicine: "Pantoprazole",
        strength: "40mg",
        dosage: "1 tab",
        frequency: "OD",
        route: "Oral",
        duration: "14 days",
        instructions: "Before breakfast",
        quantity: 14,
      },
    ])
  }

  const handleRemoveMedication = (idx: number) => {
    setMedications((prev) => prev.filter((_, i) => i !== idx))
  }

  const toggleInvestigation = (test: string) => {
    setInvestigations((prev) =>
      prev.includes(test) ? prev.filter((t) => t !== test) : [...prev, test],
    )
  }

  // ── Clinical Services Handlers ──
  const handleAddSelectedService = () => {
    const catalogue = getServiceCatalogue()
    const serviceDef = catalogue.find((s) => s.id === selectedServiceId) || catalogue[0]
    if (!serviceDef) {
      alert("No services are set up yet. Administration adds them under Rates & Charges.")
      return
    }
    if (!(serviceDef.price > 0)) {
      alert(`The price of "${serviceDef.name}" has not been set. Ask Administration to set it under Rates & Charges.`)
      return
    }

    setOrderedServices((prev) => {
      const existing = prev.find((s) => s.name === serviceDef.name)
      if (existing) {
        return prev.map((s) =>
          s.name === serviceDef.name
            ? { ...s, quantity: s.quantity + selectedServiceQty }
            : s,
        )
      }
      return [
        ...prev,
        {
          id: `svc-${Date.now()}-${Math.random().toString(36).slice(-4)}`,
          name: serviceDef.name,
          category: serviceDef.category,
          cptCode: serviceDef.cpt,
          price: serviceDef.price, // Fixed hospital tariff
          quantity: selectedServiceQty,
        },
      ]
    })
    setSelectedServiceQty(1)
  }

  const handleRemoveService = (id: string) => {
    setOrderedServices((prev) => prev.filter((s) => s.id !== id))
  }

  const handleUpdateServiceQty = (id: string, delta: number) => {
    setOrderedServices((prev) =>
      prev.map((s) => {
        if (s.id === id) {
          const newQty = Math.max(1, s.quantity + delta)
          return { ...s, quantity: newQty }
        }
        return s
      }),
    )
  }

  // Submit Consultation Handler (Source of Truth)
  const handleSubmitConsultation = () => {
    if (!selectedDoctor) {
      alert("No registered doctor staff member selected. Please register a doctor in Doctor Master first.")
      return
    }
    if (!activeEncounter) {
      alert("No active patient selected from queue.")
      return
    }
    if (!diagnosis.trim()) {
      alert(
        "Please enter a Clinical Diagnosis before completing the consultation.",
      )
      return
    }

    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })

    try {
      // 1. Separate pure lab tests and radiology studies automatically using configured category / department mapping
      const labTests = investigations.filter((inv) => !isRadiologyTest(inv))
      const radTests = investigations.filter((inv) => isRadiologyTest(inv))

      let createdLabOrder: any = undefined
      const createdStudies: any[] = []

      // Route Laboratory Investigations strictly to Laboratory department
      if (labTests.length > 0) {
        createdLabOrder = LabOrderDatabase.createOrder({
          encounterId: activeEncounter.id,
          umr: activeEncounter.umr,
          patientName: activeEncounter.patientName,
          age: activeEncounter.age,
          sex: activeEncounter.sex,
          phone: activeEncounter.phone || activePatientRecord?.phone || "",
          opNumber: activeEncounter.opNumber,
          doctorId: selectedDoctor.id,
          doctorName: selectedDoctor.name,
          department: activeEncounter.dept || selectedDoctor.specialty,
          diagnosis: diagnosis || clinicalAssessment || activeEncounter.diagnosis || "",
          clinicalNotes: clinicalAssessment || advice || "",
          tests: labTests.map((tName) => ({
            name: tName,
            category: resolveInvestigationDepartment(tName) || "Laboratory",
            urgency: "Routine",
            price: priceForTest(tName),
          })),
        })
      }

      // Route Radiology Investigations strictly to Radiology department
      if (radTests.length > 0) {
        radTests.forEach((tName, idx) => {
          const modality = getModalityForTest(tName)
          const room = getRoomForModality(modality)
          const price = priceForTest(tName)
          const studyId = `RAD-${Date.now().toString().slice(-6)}-${idx + 1}`
          const study = BillingDatabase.createRadiologyStudy({
            id: studyId,
            patient: activeEncounter.patientName,
            age: activeEncounter.age,
            gender: activeEncounter.sex,
            opNumber: activeEncounter.opNumber,
            mrn: activeEncounter.umr,
            umr: activeEncounter.umr,
            encounterId: activeEncounter.id,
            department: activeEncounter.dept || selectedDoctor.specialty,
            diagnosis: diagnosis || clinicalAssessment || activeEncounter.diagnosis || "",
            study: tName,
            modality,
            priority: "Routine",
            ordered: `${OpReportsService.getEncounterDate(activeEncounter) || new Date().toISOString().split("T")[0]} · ${activeEncounter.registrationTime || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`,
            orderDate: OpReportsService.getEncounterDate(activeEncounter) || new Date().toISOString().split("T")[0],
            provider: selectedDoctor.name,
            status: "Orders",
            room,
            price,
            paymentStatus: "Payment Pending",
            paymentStatusDisplay: "PENDING",
            isPaid: false,
            indication: diagnosis || clinicalAssessment || "Doctor Outpatient Order",
            technique: `Diagnostic ${modality} imaging scan`,
          })
          createdStudies.push(study)
        })
      }

      // 2. Create or update centralized consolidated claim in Billing POS Cashier Desk
      const createdClaim = BillingDatabase.ensureConsolidatedInvestigationClaim({
        encounter: activeEncounter,
        doctor: selectedDoctor,
        labOrder: createdLabOrder,
        radiologyStudies: createdStudies,
      })

      // If doctor also added bedside clinical services, merge them into the consolidated claim
      if (orderedServices.length > 0) {
        orderedServices.forEach((svc, idx) => {
          const svcItemId = `ITM-SVC-${idx + 1}-${Date.now()}`
          if (!createdClaim.items.some((it) => it.description === svc.name)) {
            createdClaim.items.push({
              id: svcItemId,
              description: svc.name,
              category: svc.category,
              cptCode: svc.cptCode,
              quantity: svc.quantity,
              unitPrice: svc.price,
              total: svc.price * svc.quantity,
              insuranceCovered: 0,
              patientPayable: svc.price * svc.quantity,
            })
          }
        })
        const subtotal = createdClaim.items.reduce((sum, it) => sum + (it.total || 0), 0)
        createdClaim.subtotal = subtotal
        createdClaim.totalAmount = subtotal
        createdClaim.patientPortion = subtotal
        createdClaim.balanceDue = Math.max(0, subtotal - (createdClaim.amountPaid || 0))
        BillingDatabase.updateClaim(createdClaim.id, createdClaim)
      }

      const servicesTotal = createdClaim.totalAmount

      // 3. Update clinical encounter in DB
      const hasInvestigations = investigations.length > 0
      db.updateEncounter(activeEncounter.id, {
        assessment: clinicalAssessment,
        diagnosis: diagnosis,
        icd10: icd10,
        prescription: medications,
        investigations: investigations,
        services: orderedServices,
        advice: advice,
        status: hasInvestigations ? "Awaiting Billing" : "Consultation Completed",
        furtherAction: labTests.length > 0
          ? "Laboratory"
          : radTests.length > 0
            ? "Radiology"
            : rxMode === "DIGITAL" && medications.length > 0
              ? "Pharmacy"
              : "None",
        timestamps: {
          ...activeEncounter.timestamps,
          consultationEnd: nowTime,
        },
      })

      // 4. Update Department Charge record as Invoiced in Central Billing
      BillingDatabase.createDepartmentCharge({
        patientId: activeEncounter.umr,
        mrn: activeEncounter.umr.replace(/\D/g, "") || activeEncounter.umr,
        patientName: activeEncounter.patientName,
        age: activeEncounter.age,
        gender: activeEncounter.sex as any,
        phone: activePatientRecord?.phone || activeEncounter.phone || "",
        encounterId: activeEncounter.id,
        department: "Outpatient",
        carePathway: `OP Consultation & Procedures (${activeEncounter.dept || selectedDoctor.specialty})`,
        dateOfService: new Date().toISOString().split("T")[0],
        insuranceProvider:
          (activePatientRecord as any)?.insurance || "Self-Pay",
        attendingDoctor: selectedDoctor.name,
        diagnosisCodes: icd10 ? [icd10] : [],
        items: createdClaim.items,
        subtotal: servicesTotal,
        totalAmount: servicesTotal,
        status: "Invoiced in Central Billing",
        invoiceId: createdClaim.id,
        verifiedByNurse: "Nurse Lead (OPD)",
        notes: `Clinical consultation finalized by ${selectedDoctor.name}. Sent directly to Central Billing as Invoice ${createdClaim.invoiceNo} (Total: ₹${servicesTotal}).`,
      })

      // Create Pharmacy Prescription
      const rxId = "RX-" + Math.floor(100000 + Math.random() * 900000)
      let rxItems: AppPrescriptionItem[] = []
      let source: PrescriptionSource = "DIGITAL"
      let status: any = "Sent To Pharmacy"

      if (rxMode === "DIGITAL") {
        const validMeds = medications.filter(
          (m) => m && typeof m.medicine === "string" && m.medicine.trim().length > 0,
        )
        if (validMeds.length > 0) {
          rxItems = validMeds.map((m, idx) => {
            const medName = m.medicine.trim()
            const fullTitle =
              m.strength && !medName.toLowerCase().includes(m.strength.toLowerCase().trim())
                ? `${medName} ${m.strength.trim()}`
                : medName
            return {
              id: `RX-ITEM-${idx + 1}`,
              medicineName: fullTitle,
              strength: m.strength || "",
              dosage: m.dosage || "1 dose",
              frequency: m.frequency || "OD",
              duration: m.duration || "5 days",
              route: m.route || "Oral",
              instructions: m.instructions || "",
              remarks: m.remarks || "",
              quantity: Number(m.quantity) > 0 ? Number(m.quantity) : calculateMedicineQuantity(m.dosage, m.frequency, m.duration),
              substitutionAllowed: true,
            }
          })
        } else {
          rxItems = [
            {
              id: "RX-ITEM-1",
              medicineName: "Doctor Prescription Order",
              dosage: "As directed",
              duration: "5 days",
              quantity: 1,
              substitutionAllowed: true,
              instructions: advice || clinicalAssessment || "Consultation prescription order",
            },
          ]
        }
      } else {
        source = "UPLOADED_IMAGE"
        status = "OCR Processing"
        rxItems = [
          {
            id: "RX-ITEM-1",
            medicineName: "Uploaded Rx Sheet (Verify Image)",
            dosage: "As written on sheet",
            duration: "As written",
            quantity: 1,
            substitutionAllowed: false,
            instructions: advice || "Prescription uploaded as scanned image. Review attached sheet before dispensing.",
          },
        ]
      }

      const nowIso = new Date().toISOString()
      const rxDate = nowIso.split("T")[0]
      const rxArrival = new Date().toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: true,
      })

      const rx: AppPrescription = {
        id: rxId,
        patientId: activeEncounter.umr,
        patientName: activeEncounter.patientName,
        uhid: activeEncounter.umr,
        age: activeEncounter.age,
        gender: activeEncounter.sex,
        visitId: activeEncounter.opNumber,
        doctorId: selectedDoctor.id,
        doctorName: selectedDoctor.name,
        department: activeEncounter.dept || selectedDoctor.specialty,
        diagnosis: diagnosis,
        date: rxDate,
        arrivalTime: rxArrival,
        sourceType: source,
        priority: "Normal",
        status: status,
        dispensingStatus: "Waiting",
        imageUrl: uploadedRxImage || undefined,
        items: rxItems,
        verificationNotes: `Clinical consultation prescription finalized by ${selectedDoctor.name} (${selectedDoctor.specialty}) for visit ${activeEncounter.opNumber}. Diagnosis: ${diagnosis || "Clinical assessment completed"}.`,
        createdAt: nowIso,
      }

      const existingRx = PharmacyDatabase.getPrescriptions()
      PharmacyDatabase.savePrescriptions([
        rx,
        ...existingRx.filter((p) => p.id !== rx.id),
      ])
      if (rx.status === "Sent To Pharmacy" && !existingRx.some((p) => p.id === rx.id)) {
        handOff({
          to: "pharmacy",
          from: `${rx.department || "OP"} · ${selectedDoctor.name}`,
          patientName: rx.patientName,
          patientId: rx.patientId,
          kind: "Prescription to dispense",
          note: `${rxItems.length} medicine(s) · ${rx.id}${activeEncounter.opNumber ? ` · ${activeEncounter.opNumber}` : ""}`,
          ref: `${rx.id}:rx`,
        })
      }

      // Instant cross-tab and in-tab notification for Pharmacy department
      try {
        window.dispatchEvent(
          new CustomEvent("hospai_pharmacy_toast", {
            detail: {
              type: "info",
              message: `New prescription ${rxId} received for ${activeEncounter.patientName} (${rxItems.length} items)`,
            },
          }),
        )
      } catch {}

      AuditDatabase.logEvent(
        "Prescription Created",
        "Clinical",
        `Doctor created prescription ${rxId} for patient ${activeEncounter.patientName}`,
        "Success",
        selectedDoctor.id,
        selectedDoctor.name,
      )

      setSubmittedAlert({
        patientName: activeEncounter.patientName,
        umr: activeEncounter.umr,
        opNumber: activeEncounter.opNumber,
        medCount: rxMode === "DIGITAL" ? medications.length : 1,
        servicesCount: orderedServices.length,
        totalAmount: servicesTotal,
      })
      setSubmitSuccess(true)

      setTimeout(() => {
        alertRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
      }, 50)
    } catch (err: any) {
      console.error("Failed to submit consultation:", err)
      alert(`Error saving consultation: ${err?.message || "Please try again."}`)
    }
  }

  const handleUploadImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0]
      const reader = new FileReader()
      reader.onload = (uploadEvent) => {
        const rawDataUrl = uploadEvent.target?.result as string
        if (!rawDataUrl) return

        // Compress image via canvas to prevent localStorage quota exhaustion
        const img = new Image()
        img.onload = () => {
          const canvas = document.createElement("canvas")
          let width = img.width
          let height = img.height
          const maxDim = 1200
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width)
              width = maxDim
            } else {
              width = Math.round((width * maxDim) / height)
              height = maxDim
            }
          }
          canvas.width = width
          canvas.height = height
          const ctx = canvas.getContext("2d")
          if (ctx) {
            ctx.drawImage(img, 0, 0, width, height)
            const compressed = canvas.toDataURL("image/jpeg", 0.75)
            setUploadedRxImage(compressed)
          } else {
            setUploadedRxImage(rawDataUrl)
          }
        }
        img.onerror = () => {
          setUploadedRxImage(rawDataUrl)
        }
        img.src = rawDataUrl
      }
      reader.readAsDataURL(file)
    }
  }

  return (
    <div className="flex-1 flex flex-col lg:h-full bg-[#F0F2F5] lg:overflow-hidden">
      {/* ── TOP DOCTOR PORTAL HEADER ── */}
      <div className="bg-white border-b border-[#DDE2EC] px-6 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 flex-shrink-0 shadow-2xs">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-[#1E3A8A] to-[#1B4FD8] text-white flex items-center justify-center text-lg font-bold shadow-xs">
            👨‍⚕️
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-base font-bold text-gray-900">
                Doctor Portal &amp; Consultation Workspace
              </h1>
              <span className="text-[10px] font-mono font-bold bg-blue-100 text-[#1B4FD8] px-2 py-0.5 rounded border border-blue-200 uppercase">
                Clinical Authority
              </span>
            </div>
            <p className="text-[12px] text-[#64748B]">
              Primary clinical data-entry portal · All consultation records link
              to permanent UMR + OP Number.
            </p>
          </div>
        </div>

        {/* Doctor Switch Selector */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 bg-[#F8FAFC] border border-[#CBD5E1] px-3 py-1.5 rounded-xl">
            <span className="text-[11.5px] font-semibold text-[#64748B]">
              Logged in as:
            </span>
            {registeredDoctors.length === 0 ? (
              <span className="text-[12px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded border border-amber-200">
                No Doctor Staff Registered
              </span>
            ) : (
              <select
                value={selectedDoctor?.name || ""}
                onChange={(e) => {
                  const allOptions = [...registeredDoctors, ALL_DOCTORS_PROFILE]
                  const doc = allOptions.find((d) => d.name === e.target.value)
                  if (doc) {
                    setSelectedDoctor(doc)
                    const matchingEnc =
                      doc.id === "all"
                        ? encounters[0]
                        : encounters.find(
                            (enc) =>
                              enc.assignedDoctor === doc.name ||
                              enc.dept === doc.specialty,
                          )
                    if (matchingEnc) {
                      setActiveEncounterId(matchingEnc.id)
                      loadEncounterData(matchingEnc)
                    } else {
                      setActiveEncounterId(null)
                    }
                  }
                }}
                className="text-[12.5px] font-bold text-gray-900 bg-transparent focus:outline-none cursor-pointer"
              >
                {registeredDoctors.map((d) => (
                  <option key={d.id} value={d.name}>
                    {d.name} ({d.specialty} · {d.room})
                  </option>
                ))}
                <option value={ALL_DOCTORS_PROFILE.name}>
                  {ALL_DOCTORS_PROFILE.name}
                </option>
              </select>
            )}
          </div>

          {onNavigateToOPWorkflow && (
            <button
              type="button"
              onClick={() => onNavigateToOPWorkflow(activeEncounter?.id)}
              className="px-3.5 py-1.5 bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] text-[#1B4FD8] text-[12px] font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <span>📋</span> OP Journey Summary →
            </button>
          )}
        </div>
      </div>

      {/* ── MAIN WORKSPACE ── */}
      {/* Below lg the queue stacks above the consultation (capped height) and
        the page scrolls as one column. */}
      <div className="flex-1 lg:overflow-hidden p-5 flex flex-col lg:flex-row gap-5 w-full">
        {/* ── LEFT COLUMN: DOCTOR'S LIVE QUEUE ── */}
        <div className="w-full lg:w-80 max-h-[55dvh] lg:max-h-none flex flex-col gap-4 flex-shrink-0 min-h-0">
          <div className="bg-white border border-[#DDE2EC] rounded shadow-xs flex flex-col h-full min-h-0 overflow-hidden">
            <div className="px-4 py-3 border-b border-[#DDE2EC] bg-[#F8FAFC] flex justify-between items-center">
              <div>
                <h2 className="text-[13px] font-bold text-gray-900">
                  My Consultation Queue
                </h2>
                <div className="text-[11px] text-[#64748B]">
                  {selectedDoctor ? `${selectedDoctor.specialty} · ${selectedDoctor.room}` : "No Doctor Registered"}
                </div>
              </div>
              <span className="text-[11px] font-mono font-bold bg-[#DBEAFE] text-[#1B4FD8] px-2 py-0.5 rounded">
                {doctorQueue.length} Patients
              </span>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-[#F1F5F9] p-2 space-y-1.5">
              {registeredDoctors.length === 0 ? (
                <div className="p-6 text-center text-gray-500 space-y-2">
                  <div className="text-3xl">👨‍⚕️</div>
                  <div className="text-[13px] font-bold text-amber-800">
                    No Doctor Staff Registered
                  </div>
                  <div className="text-[11px] text-[#64748B] leading-relaxed">
                    There is currently no doctor staff registered in the hospital system. Please add doctors in <strong>Administration &rarr; Doctor Master</strong> or HRMS.
                  </div>
                </div>
              ) : doctorQueue.length === 0 ? (
                <div className="p-6 text-center text-gray-500 space-y-2">
                  <div className="text-3xl">☕</div>
                  <div className="text-[13px] font-bold text-gray-700">
                    No Patients in Queue
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    No patients currently assigned to {selectedDoctor?.name}.
                  </div>
                  {selectedDoctor?.id !== "all" && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedDoctor(ALL_DOCTORS_PROFILE)
                      }}
                      className="mt-2 text-[11.5px] font-semibold text-[#1B4FD8] bg-blue-50 px-3 py-1 rounded border border-blue-200 hover:bg-blue-100 transition-colors"
                    >
                      View All Hospital Patients →
                    </button>
                  )}
                </div>
              ) : (
                doctorQueue.map((enc, idx) => {
                  const isSelected = activeEncounter?.id === enc.id
                  const isCompleted =
                    enc.status === "Consultation Completed" ||
                    enc.status === "OP Completed" ||
                    enc.status === "Awaiting Billing" ||
                    enc.status === "Billing Completed" ||
                    enc.status === "Post-Consultation" ||
                    enc.status === "Prescription Sent" ||
                    enc.status === "Discharged"
                  return (
                    <div
                      key={enc.id}
                      onClick={() => handleSelectPatient(enc)}
                      className={`p-3 rounded cursor-pointer transition-all border ${
                        isSelected
                          ? "bg-[#EFF6FF] border-[#1B4FD8] ring-2 ring-blue-500/20 shadow-xs"
                          : "bg-white border-[#E2E8F0] hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <div className="flex justify-between items-start mb-1">
                        <span className="font-mono text-[11px] font-bold text-[#1B4FD8] bg-blue-50 px-1.5 py-0.5 rounded">
                          #{idx + 1} · {enc.queueToken || enc.opNumber}
                        </span>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            isCompleted
                              ? "bg-green-100 text-[#15803D]"
                              : enc.status === "Under Consultation"
                                ? "bg-blue-100 text-[#1D4ED8] animate-pulse"
                                : "bg-amber-100 text-[#B45309]"
                          }`}
                        >
                          {isCompleted
                            ? "Completed"
                            : enc.status === "Under Consultation"
                              ? "In Consult"
                              : "Waiting"}
                        </span>
                      </div>
                      <div className="font-bold text-[13px] text-gray-900">
                        {enc.patientName}
                      </div>
                      <div className="text-[11.5px] text-[#64748B]">
                        {enc.age} yrs · {enc.sex} · UMR: {enc.umr}
                      </div>
                      {enc.assignedDoctor && (
                        <div className="mt-1 flex items-center gap-1 text-[11px] font-semibold text-gray-700 bg-gray-50 border border-gray-200 px-1.5 py-0.5 rounded">
                          <span>👨‍⚕️</span> {enc.assignedDoctor} ({enc.dept})
                        </div>
                      )}
                      <div className="text-[11px] text-gray-600 truncate mt-1 bg-white/80 p-1 rounded border border-gray-200">
                        {enc.chiefComplaint ||
                          enc.symptoms.join(", ") ||
                          "OP Consultation"}
                      </div>
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>

        {/* ── RIGHT COLUMN: PRIMARY CLINICAL CONSULTATION FORM ── */}
        <div className="flex-1 flex flex-col gap-4 lg:overflow-y-auto pr-1 min-w-0">
          {activeEncounter ? (
            <div className="space-y-4">
              {/* Submission Success Alert */}
              {submittedAlert && (
                <div
                  ref={alertRef}
                  className="bg-[#F0FDF4] border-2 border-[#86EFAC] rounded p-4.5 text-center space-y-2 shadow-sm animate-in fade-in"
                >
                  <div className="text-xl">✓</div>
                  <div className="text-[15px] font-bold text-[#166534]">
                    Consultation &amp; Services Submitted Successfully!
                  </div>
                  <p className="text-[12px] text-[#15803D]">
                    Consultation recorded and linked to permanent{" "}
                    <strong>{submittedAlert.umr}</strong> (Visit OP No:{" "}
                    <strong>{submittedAlert.opNumber}</strong>). Included{" "}
                    <strong>{submittedAlert.medCount} Rx medications</strong>,{" "}
                    <strong>
                      {submittedAlert.servicesCount} clinical services &amp;
                      procedures
                    </strong>
                    , and auto-generated{" "}
                    <strong>
                      ₹{submittedAlert.totalAmount?.toLocaleString("en-IN")}
                    </strong>{" "}
                    in Department Charges linked to Central Billing ledger.
                  </p>
                  {onNavigateToOPWorkflow && (
                    <button
                      type="button"
                      onClick={() => onNavigateToOPWorkflow(activeEncounter.id)}
                      className="px-4 py-2 bg-[#16A34A] hover:bg-[#15803D] text-white text-[12px] font-bold rounded shadow-xs transition-colors inline-flex items-center gap-1.5 cursor-pointer mt-1"
                    >
                      <span>📋</span> View Summary in OP Clinical Journey →
                    </button>
                  )}
                </div>
              )}

              {/* 1. Patient Information & Current Complaints Card */}
              <div className="bg-white border border-[#CBD5E1] rounded p-5 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#E2E8F0] pb-3">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-full bg-blue-100 text-[#1B4FD8] flex items-center justify-center font-bold text-base">
                      {activeEncounter.patientName.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="font-bold text-[16px] text-gray-900 flex items-center gap-2">
                        <span>{activeEncounter.patientName}</span>
                        <span className="text-[12px] text-[#64748B] font-normal">
                          ({activeEncounter.age} yrs, {activeEncounter.sex})
                        </span>
                      </div>
                      <div className="text-[12px] text-[#64748B] flex items-center gap-2 mt-0.5">
                        <span>
                          Permanent UMR:{" "}
                          <strong className="text-gray-900 font-mono">
                            {activeEncounter.umr}
                          </strong>
                        </span>
                        <span>•</span>
                        <span>
                          Visit OP No:{" "}
                          <strong className="text-[#1B4FD8] font-mono">
                            {activeEncounter.opNumber}
                          </strong>
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[11.5px] font-mono font-bold bg-blue-50 text-[#1B4FD8] border border-blue-200 px-2.5 py-1 rounded">
                      Token:{" "}
                      {activeEncounter.queueToken || activeEncounter.opNumber}
                    </span>
                    <span
                      className={`text-[11.5px] font-semibold px-2.5 py-1 rounded ${
                        activeEncounter.status === "Consultation Completed"
                          ? "bg-green-100 text-[#15803D]"
                          : "bg-amber-100 text-[#B45309]"
                      }`}
                    >
                      {activeEncounter.status}
                    </span>
                  </div>
                </div>

                {/* Chief Complaints & Presenting Symptoms */}
                <div className="bg-[#F8FAFC] p-3.5 rounded border border-[#E2E8F0] text-[12.5px] space-y-1">
                  <div className="text-[11px] uppercase font-bold text-[#64748B] tracking-wider">
                    Chief Complaint / Triage Narrative
                  </div>
                  <div className="text-gray-800 font-medium">
                    {activeEncounter.chiefComplaint ||
                      "Routine consultation requested."}
                  </div>
                  {activeEncounter.symptoms &&
                    activeEncounter.symptoms.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {activeEncounter.symptoms.map((s) => (
                          <span
                            key={s}
                            className="text-[11px] bg-blue-50 text-[#1B4FD8] px-2 py-0.5 rounded font-medium border border-blue-200"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    )}
                </div>
              </div>

              {/* 2. Previous Patient History (Read-Only Preview from permanent UMR) */}
              <div className="bg-[#F8FAFC] border border-[#CBD5E1] rounded p-4.5 space-y-2.5 shadow-2xs">
                <div className="flex justify-between items-center">
                  <div className="text-[12.5px] font-bold text-gray-900 flex items-center gap-1.5">
                    <span>📜</span> Previous OP History (Permanent UMR:{" "}
                    {activeEncounter.umr})
                  </div>
                  <span className="text-[11px] font-mono font-bold text-[#1B4FD8]">
                    {previousEncounters.length} Previous Encounters
                  </span>
                </div>

                {previousEncounters.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[12px]">
                    {previousEncounters.map((pe) => (
                      <div
                        key={pe.id}
                        className="bg-white p-3 rounded border border-[#E2E8F0] shadow-2xs"
                      >
                        <div className="flex justify-between items-start font-bold">
                          <span className="text-[#1B4FD8] font-mono">
                            {pe.opNumber}
                          </span>
                          <span className="text-gray-500 font-normal text-[11px]">
                            {pe.registrationTime}
                          </span>
                        </div>
                        <div className="text-gray-800 font-medium mt-1 truncate">
                          Diagnosis: {pe.diagnosis || "General Evaluation"}
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          Attending: {pe.assignedDoctor || "Physician"}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[#64748B] italic bg-white p-2.5 rounded border border-[#E2E8F0]">
                    First outpatient visit for this permanent UMR. No previous
                    historical encounters.
                  </div>
                )}
              </div>

              {/* Medication History */}
              <div className="bg-[#FFFBEB] border border-[#FCD34D] rounded p-4.5 space-y-2.5 shadow-2xs">
                <div className="flex justify-between items-center">
                  <div className="text-[12.5px] font-bold text-gray-900 flex items-center gap-1.5">
                    <span>💊</span> Patient Medication History (Pharmacy
                    Records)
                  </div>
                </div>
                {patientMedHistory.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px] text-left border-collapse bg-white border border-[#FDE68A]">
                      <thead className="bg-[#FEF3C7] text-gray-800">
                        <tr>
                          <th className="p-2 border-b border-r border-[#FDE68A]">
                            Date
                          </th>
                          <th className="p-2 border-b border-r border-[#FDE68A]">
                            Medicine
                          </th>
                          <th className="p-2 border-b border-r border-[#FDE68A]">
                            Quantity Dispensed
                          </th>
                          <th className="p-2 border-b border-r border-[#FDE68A]">
                            Batch
                          </th>
                          <th className="p-2 border-b border-[#FDE68A]">
                            Pharmacist
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {patientMedHistory.map((b) =>
                          b.items?.map((item: any, i: number) => (
                            <tr
                              key={`${b.id}-${item.medicineId || i}`}
                              className="border-b border-[#FDE68A]"
                            >
                              <td className="p-2 border-r border-[#FDE68A]">
                                {new Date(b.createdAt).toLocaleDateString()}
                              </td>
                              <td className="p-2 border-r border-[#FDE68A] font-semibold">
                                {item.medicineName}
                              </td>
                              <td className="p-2 border-r border-[#FDE68A]">
                                {item.quantity}
                              </td>
                              <td className="p-2 border-r border-[#FDE68A] font-mono">
                                {item.batchNumber}
                              </td>
                              <td className="p-2">{b.createdBy}</td>
                            </tr>
                          )),
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="text-[11px] text-[#92400E] italic bg-white p-2.5 rounded border border-[#FDE68A]">
                    No past dispensed medications found in Pharmacy records for
                    this patient.
                  </div>
                )}
              </div>

              {/* 2. Nurse-Recorded Vital Signs (Pre-Consultation Assessment) */}
              <div className="bg-white border-2 border-[#93C5FD] rounded p-5 shadow-xs space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded bg-blue-100 text-[#1B4FD8] flex items-center justify-center font-bold text-lg">
                      🩺
                    </div>
                    <div>
                      <h3 className="text-[14.5px] font-bold text-gray-900 flex items-center gap-2">
                        Pre-Consultation Nurse Vital Signs
                      </h3>
                      <p className="text-[11.5px] text-[#64748B]">
                        Verified physiological vitals recorded by nursing triage
                        prior to physician examination.
                      </p>
                    </div>
                  </div>
                  <span className="text-[11px] font-bold bg-green-50 text-[#166534] border border-green-200 px-2.5 py-1 rounded flex items-center gap-1 self-start sm:self-auto">
                    <span>✓</span> Verified by Nursing Triage
                  </span>
                </div>

                {/* Vitals Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-[12px]">
                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] p-3 rounded">
                    <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                      Blood Pressure
                    </span>
                    <span className="text-[16px] font-mono font-bold text-gray-900 block mt-0.5">
                      {activeEncounter.vitals?.bp || "120/80 mmHg"}
                    </span>
                    <span className="text-[10px] font-semibold text-green-700 bg-green-50 px-1.5 py-0.5 rounded inline-block mt-1">
                      Recorded BP
                    </span>
                  </div>

                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] p-3 rounded">
                    <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                      Heart Rate / Pulse
                    </span>
                    <span className="text-[16px] font-mono font-bold text-gray-900 block mt-0.5">
                      {activeEncounter.vitals?.pulse || "76 bpm"}
                    </span>
                    <span className="text-[10px] font-semibold text-green-700 bg-green-50 px-1.5 py-0.5 rounded inline-block mt-1">
                      Pulse Rate
                    </span>
                  </div>

                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] p-3 rounded">
                    <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                      Temperature
                    </span>
                    <span className="text-[16px] font-mono font-bold text-gray-900 block mt-0.5">
                      {activeEncounter.vitals?.temp || "98.6 °F"}
                    </span>
                    <span className="text-[10px] font-semibold text-green-700 bg-green-50 px-1.5 py-0.5 rounded inline-block mt-1">
                      Body Temp
                    </span>
                  </div>

                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] p-3 rounded">
                    <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                      Oxygen SpO2
                    </span>
                    <span className="text-[16px] font-mono font-bold text-gray-900 block mt-0.5">
                      {activeEncounter.vitals?.spo2 || "99%"}
                    </span>
                    <span className="text-[10px] font-semibold text-green-700 bg-green-50 px-1.5 py-0.5 rounded inline-block mt-1">
                      Room Air
                    </span>
                  </div>

                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] p-3 rounded">
                    <span className="text-[#64748B] block text-[10.5px] uppercase font-bold">
                      Body Weight
                    </span>
                    <span className="text-[16px] font-mono font-bold text-gray-900 block mt-0.5">
                      {activeEncounter.vitals?.weight || "74 kg"}
                    </span>
                    <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded inline-block mt-1">
                      Triage Weight
                    </span>
                  </div>
                </div>

                {/* Nurse Triage Observation Notes */}
                {activeEncounter.vitals?.notes && (
                  <div className="bg-[#F0FDF4] border border-green-200 p-3 rounded text-[12px] text-[#166534] flex items-center gap-2">
                    <span className="font-bold">
                      👩‍⚕️ Nurse Assessment Note:
                    </span>
                    <span>{activeEncounter.vitals.notes}</span>
                  </div>
                )}
              </div>

              {/* 3. Clinical Consultation Form Pad */}
              <div className="bg-white border-2 border-[#93C5FD] rounded p-6 space-y-5 shadow-sm">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E2E8F0] pb-3">
                  <div>
                    <h3 className="text-[15px] font-bold text-gray-900 flex items-center gap-2">
                      <span>🩺</span> Clinical Examination &amp; Consultation
                    </h3>
                    <p className="text-[12px] text-[#64748B]">
                      Enter diagnosis, prescribed medications, diagnostic
                      orders, and advice.
                    </p>
                  </div>
                  <span className="text-[10.5px] font-mono font-bold bg-blue-100 text-[#1B4FD8] px-2.5 py-1 rounded border border-blue-200 uppercase self-start sm:self-auto">
                    Live Rx Pad
                  </span>
                </div>



                {/* Clinical Assessment */}
                <div>
                  <label className="text-[12px] font-bold text-gray-800 block mb-1">
                    Clinical Assessment Notes
                  </label>
                  <DictationTextarea
                    rows={2}
                    value={clinicalAssessment}
                    onChange={(e) => setClinicalAssessment(e.target.value)}
                    placeholder="Enter objective assessment, examination findings, and clinical reasoning..."
                    className="w-full border border-[#CBD5E1] rounded p-3 text-[13px] text-gray-900 focus:outline-none focus:border-[#1B4FD8] bg-white font-medium"
                  />
                </div>

                {/* Diagnosis & ICD-10 Code */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="text-[12px] font-bold text-gray-800 block mb-1">
                      Clinical Diagnosis <span className="text-red-500">*</span>
                    </label>
                    <Input
                      value={diagnosis}
                      onChange={setDiagnosis}
                      placeholder="e.g. Stable Angina / Acute Coronary Syndrome Rule-Out"
                    />
                  </div>
                  <div>
                    <label className="text-[12px] font-bold text-gray-800 block mb-1">
                      ICD-10 Code
                    </label>
                    <Input
                      value={icd10}
                      onChange={setIcd10}
                      placeholder="e.g. I20.9"
                    />
                  </div>
                </div>

                {/* Prescribed Medications Pad */}
                <div className="space-y-3 pt-1">
                  <div className="flex justify-between items-center">
                    <label className="text-[12px] font-bold text-gray-800">
                      Prescription Entry
                    </label>
                    <div className="flex items-center bg-[#F1F5F9] rounded p-1">
                      <button
                        type="button"
                        onClick={() => setRxMode("DIGITAL")}
                        className={`px-3 py-1 text-[11px] font-bold rounded transition-colors ${
                          rxMode === "DIGITAL"
                            ? "bg-white text-[#1B4FD8] shadow-sm"
                            : "text-[#64748B]"
                        }`}
                      >
                        Digital Entry
                      </button>
                      <button
                        type="button"
                        onClick={() => setRxMode("UPLOAD")}
                        className={`px-3 py-1 text-[11px] font-bold rounded transition-colors ${
                          rxMode === "UPLOAD"
                            ? "bg-white text-[#1B4FD8] shadow-sm"
                            : "text-[#64748B]"
                        }`}
                      >
                        Upload Image
                      </button>
                    </div>
                  </div>

                  {rxMode === "DIGITAL" ? (
                    <div className="space-y-2.5">
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={handleAddMedication}
                          className="text-[11px] font-semibold bg-blue-50 text-[#1B4FD8] px-2 py-1 rounded border border-blue-200 hover:bg-blue-100 transition-colors"
                        >
                          + Add Medicine
                        </button>
                      </div>
                      <datalist id="dw-pharmacy-meds">
                        {PharmacyDatabase.getMedicines()
                          .filter((pm) => pm.activeStatus !== "Inactive")
                          .map((pm) => (
                            <option key={pm.id} value={pm.medicineName || pm.brandName}>
                              {[pm.strength, pm.dosageForm].filter(Boolean).join(" · ")}
                            </option>
                          ))}
                      </datalist>
                      {medications.map((med, idx) => (
                        <div
                          key={idx}
                          className="bg-[#F8FAFC] border border-[#CBD5E1] rounded p-3 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-start text-[12px]"
                        >
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Medicine Name
                            </span>
                            <input
                              list="dw-pharmacy-meds"
                              placeholder="Pick from the pharmacy"
                              value={med.medicine}
                              onChange={(e) => {
                                const typed = e.target.value
                                const hit = PharmacyDatabase.getMedicines().find(
                                  (pm) => (pm.medicineName || pm.brandName || "").toLowerCase() === typed.trim().toLowerCase(),
                                )
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? { ...m, medicine: typed, strength: hit && !m.strength ? hit.strength || m.strength : m.strength }
                                      : m,
                                  ),
                                )
                              }}
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] font-semibold focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Strength
                            </span>
                            <input
                              value={med.strength}
                              onChange={(e) =>
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? { ...m, strength: e.target.value }
                                      : m,
                                  ),
                                )
                              }
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Dosage
                            </span>
                            <input
                              value={med.dosage}
                              onChange={(e) => {
                                const newDosage = e.target.value
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? {
                                          ...m,
                                          dosage: newDosage,
                                          quantity: calculateMedicineQuantity(
                                            newDosage,
                                            m.frequency,
                                            m.duration,
                                          ),
                                        }
                                      : m,
                                  ),
                                )
                              }}
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Frequency
                            </span>
                            <input
                              value={med.frequency}
                              onChange={(e) => {
                                const newFreq = e.target.value
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? {
                                          ...m,
                                          frequency: newFreq,
                                          quantity: calculateMedicineQuantity(
                                            m.dosage,
                                            newFreq,
                                            m.duration,
                                          ),
                                        }
                                      : m,
                                  ),
                                )
                              }}
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Duration
                            </span>
                            <input
                              value={med.duration}
                              onChange={(e) => {
                                const newDur = e.target.value
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? {
                                          ...m,
                                          duration: newDur,
                                          quantity: calculateMedicineQuantity(
                                            m.dosage,
                                            m.frequency,
                                            newDur,
                                          ),
                                        }
                                      : m,
                                  ),
                                )
                              }}
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Route
                            </span>
                            <input
                              value={med.route}
                              onChange={(e) =>
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? { ...m, route: e.target.value }
                                      : m,
                                  ),
                                )
                              }
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div>
                            <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                              Instructions
                            </span>
                            <DictationInput
                              value={med.instructions || ""}
                              onChange={(e) =>
                                setMedications((prev) =>
                                  prev.map((m, i) =>
                                    i === idx
                                      ? { ...m, instructions: e.target.value }
                                      : m,
                                  ),
                                )
                              }
                              className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="flex-1">
                              <span className="text-[10px] uppercase font-bold text-[#64748B] block">
                                Total Qty
                              </span>
                              <input
                                type="number"
                                value={med.quantity}
                                onChange={(e) =>
                                  setMedications((prev) =>
                                    prev.map((m, i) =>
                                      i === idx
                                        ? {
                                            ...m,
                                            quantity:
                                              parseInt(e.target.value) || 0,
                                          }
                                        : m,
                                    ),
                                  )
                                }
                                className="w-full bg-white border border-[#DDE2EC] rounded px-2.5 py-1.5 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => handleRemoveMedication(idx)}
                              className="text-red-500 hover:text-red-700 p-1 rounded bg-red-50 border border-red-200 mt-3.5 cursor-pointer"
                              title="Remove"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="bg-[#F8FAFC] border-2 border-dashed border-[#CBD5E1] rounded-xl p-8 text-center flex flex-col items-center justify-center">
                      <span className="text-4xl mb-3">📸</span>
                      <h4 className="text-[14px] font-bold text-gray-900">
                        Upload Handwritten Prescription
                      </h4>
                      <p className="text-[12px] text-[#64748B] mb-4 max-w-sm">
                        Upload an image of a handwritten prescription. The
                        Pharmacy will use OCR AI to extract the contents.
                      </p>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleUploadImage}
                        className="block w-full text-[12px] text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-[#1B4FD8] hover:file:bg-blue-100"
                      />
                      {uploadedRxImage && (
                        <div className="mt-4 p-2 border border-gray-300 bg-white rounded shadow-sm">
                          <img
                            src={uploadedRxImage}
                            alt="Uploaded Rx"
                            className="max-h-40 object-contain"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Investigations / Diagnostic Orders */}
                <div className="space-y-2 pt-1">
                  <label className="text-[12px] font-bold text-gray-800 block">
                    Diagnostic Investigations &amp; Lab Orders
                  </label>
                  {(() => {
                    const tests = getOrderableTests()
                    const find = (n: string) => tests.find((t) => t.name.toLowerCase() === n.trim().toLowerCase())
                    const addTest = () => {
                      const hit = find(testQuery)
                      if (!hit) {
                        setTestError(testQuery.trim() ? "Pick a test from the list (lab and radiology tests set up by the hospital)." : "")
                        return
                      }
                      if (!investigations.includes(hit.name)) toggleInvestigation(hit.name)
                      setTestQuery("")
                      setTestError("")
                    }
                    return (
                      <>
                        <div className="flex flex-wrap gap-2">
                          {investigations.length === 0 && <span className="text-[12px] text-[#64748B]">No tests ordered yet.</span>}
                          {investigations.map((test) => {
                            const t = find(test)
                            return (
                              <span key={test} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-[12px] font-semibold border bg-[#1B4FD8] text-white border-[#1B4FD8]">
                                {test}
                                <span className={`text-[10.5px] font-mono ${t && t.price > 0 ? "text-blue-100" : "text-amber-200"}`}>
                                  {t ? (t.price > 0 ? `₹${t.price.toLocaleString("en-IN")}` : "price not set") : ""}
                                </span>
                                <button type="button" onClick={() => toggleInvestigation(test)} aria-label={`Remove ${test}`} className="ml-1 text-white/80 hover:text-white cursor-pointer">
                                  ✕
                                </button>
                              </span>
                            )
                          })}
                        </div>
                        <div className="flex gap-2 items-start">
                          <div className="flex-1">
                            <input
                              list="dw-orderable-tests"
                              value={testQuery}
                              onChange={(e) => {
                                setTestQuery(e.target.value)
                                setTestError("")
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault()
                                  addTest()
                                }
                              }}
                              placeholder={tests.length ? "Search a lab test or imaging study" : "No tests set up yet"}
                              className="w-full bg-white border border-[#CBD5E1] rounded px-3 py-2 text-[12.5px] focus:outline-none focus:border-[#1B4FD8]"
                            />
                            <datalist id="dw-orderable-tests">
                              {tests.map((t) => (
                                <option key={`${t.kind}-${t.name}`} value={t.name}>
                                  {`${t.kind} · ${t.price > 0 ? `₹${t.price}` : "price not set"}`}
                                </option>
                              ))}
                            </datalist>
                            {testError && <p className="text-[11.5px] text-rose-700 mt-1">{testError}</p>}
                          </div>
                          <button type="button" onClick={addTest} className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-bold rounded cursor-pointer">
                            + Add test
                          </button>
                        </div>
                      </>
                    )
                  })()}
                </div>

                {/* ── Clinical Services & Bedside Procedures (Add Services with Fixed Tariff) ── */}
                <div className="space-y-3 pt-3 border-t border-[#E2E8F0]">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-bold text-gray-900 flex items-center gap-1.5">
                          <span>⚡</span> Clinical Services &amp; Bedside
                          Procedures
                        </span>
                        <span className="text-[10.5px] font-bold bg-blue-100 text-[#1B4FD8] px-2 py-0.5 rounded border border-blue-200">
                          {orderedServices.length} Attached
                        </span>
                      </div>
                      <p className="text-[11.5px] text-[#64748B]">
                        Select hospital clinical service / procedure to order.
                        Fixed hospital tariffs and CPT codes are applied
                        automatically.
                      </p>
                    </div>
                  </div>

                  {/* Add Service Selector Bar (Fixed Tariffs) */}
                  <div className="bg-[#F8FAFC] border border-[#CBD5E1] rounded p-3.5 flex flex-col sm:flex-row items-stretch sm:items-end gap-3 shadow-2xs">
                    <div className="flex-1">
                      <label className="text-[11px] font-bold text-[#64748B] block mb-1 uppercase tracking-wider">
                        Select Hospital Service / Procedure (Fixed Tariff)
                      </label>
                      <select
                        value={selectedServiceId}
                        onChange={(e) => setSelectedServiceId(e.target.value)}
                        className="w-full bg-white border border-[#CBD5E1] rounded px-3 py-2 text-[12.5px] font-semibold text-gray-900 focus:outline-none focus:border-[#1B4FD8] cursor-pointer shadow-2xs"
                      >
                        {getServiceCatalogue().length === 0 && <option value="">No services set up yet</option>}
                        {getServiceCatalogue().map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name} ({s.category}{s.cpt ? ` · CPT ${s.cpt}` : ""}) —{" "}
                            {s.price > 0 ? `₹${s.price.toLocaleString("en-IN")}` : "price not set"}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="w-24">
                      <label className="text-[11px] font-bold text-[#64748B] block mb-1 uppercase tracking-wider text-center">
                        Qty
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        value={selectedServiceQty}
                        onChange={(e) =>
                          setSelectedServiceQty(
                            Math.max(1, Number(e.target.value) || 1),
                          )
                        }
                        className="w-full bg-white border border-[#CBD5E1] rounded px-2.5 py-2 text-[12.5px] font-mono font-bold text-gray-900 text-center focus:outline-none focus:border-[#1B4FD8]"
                      />
                    </div>

                    <div>
                      <button
                        type="button"
                        onClick={handleAddSelectedService}
                        className="w-full sm:w-auto px-5 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[12.5px] font-bold rounded shadow-xs hover:shadow transition-all flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap h-[38px]"
                      >
                        <span>+</span> Add Service
                      </button>
                    </div>
                  </div>

                  {/* Live Itemized Table of Ordered Services */}
                  {orderedServices.length > 0 ? (
                    <div className="bg-white border border-[#CBD5E1] rounded overflow-hidden shadow-2xs">
                      <table className="w-full text-left border-collapse text-[12px]">
                        <thead>
                          <tr className="bg-[#F8FAFC] border-b border-[#CBD5E1] text-[#64748B] text-[10.5px] uppercase font-bold tracking-wider">
                            <th className="py-2 px-3">
                              Service / Procedure Description
                            </th>
                            <th className="py-2 px-2.5">Category</th>
                            <th className="py-2 px-2.5">CPT Code</th>
                            <th className="py-2 px-2.5 text-right">
                              Fixed Rate
                            </th>
                            <th className="py-2 px-2.5 text-center">Qty</th>
                            <th className="py-2 px-2.5 text-right">
                              Total (₹)
                            </th>
                            <th className="py-2 px-2 text-center">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#E2E8F0]">
                          {orderedServices.map((svc) => (
                            <tr
                              key={svc.id}
                              className="hover:bg-blue-50/40 transition-colors"
                            >
                              <td className="py-2 px-3 font-semibold text-gray-900">
                                {svc.name}
                              </td>
                              <td className="py-2 px-2.5">
                                <span className="text-[10px] font-semibold bg-gray-100 text-gray-700 px-1.5 py-0.5 rounded border border-gray-200">
                                  {svc.category}
                                </span>
                              </td>
                              <td className="py-2 px-2.5 font-mono text-[11px] text-gray-600">
                                {svc.cptCode}
                              </td>
                              <td className="py-2 px-2.5 text-right font-mono font-bold text-gray-800">
                                ₹{svc.price.toLocaleString("en-IN")}
                              </td>
                              <td className="py-2 px-2.5 text-center">
                                <div className="inline-flex items-center border border-[#CBD5E1] rounded bg-white overflow-hidden shadow-2xs">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleUpdateServiceQty(svc.id, -1)
                                    }
                                    className="px-1.5 py-0.5 hover:bg-gray-100 text-gray-700 font-bold cursor-pointer"
                                  >
                                    -
                                  </button>
                                  <span className="px-2 text-[11.5px] font-mono font-bold text-gray-900">
                                    {svc.quantity}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleUpdateServiceQty(svc.id, 1)
                                    }
                                    className="px-1.5 py-0.5 hover:bg-gray-100 text-gray-700 font-bold cursor-pointer"
                                  >
                                    +
                                  </button>
                                </div>
                              </td>
                              <td className="py-2 px-2.5 text-right font-mono font-bold text-[#1B4FD8]">
                                ₹
                                {(svc.price * svc.quantity).toLocaleString(
                                  "en-IN",
                                )}
                              </td>
                              <td className="py-2 px-2 text-center">
                                <button
                                  type="button"
                                  onClick={() => handleRemoveService(svc.id)}
                                  className="text-red-500 hover:text-red-700 p-1 rounded hover:bg-red-50 text-xs cursor-pointer"
                                  title="Remove service"
                                >
                                  ✕
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot>
                          <tr className="bg-[#F8FAFC] border-t-2 border-[#CBD5E1] font-bold text-[12px]">
                            <td
                              colSpan={5}
                              className="py-2.5 px-3 text-right text-[#64748B]"
                            >
                              Services Subtotal (
                              {orderedServices.reduce(
                                (a, b) => a + b.quantity,
                                0,
                              )}{" "}
                              items):
                            </td>
                            <td className="py-2.5 px-2.5 text-right font-mono text-[13px] font-bold text-[#166534]">
                              ₹
                              {orderedServices
                                .reduce(
                                  (sum, s) => sum + s.price * s.quantity,
                                  0,
                                )
                                .toLocaleString("en-IN")}
                            </td>
                            <td></td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  ) : (
                    <div className="bg-[#F8FAFC] border border-dashed border-[#CBD5E1] rounded p-4 text-center text-[#64748B] text-[12px] space-y-1">
                      <div className="font-semibold text-gray-700">
                        No clinical services attached yet
                      </div>
                      <div className="text-[11px]">
                        Select a service from the dropdown above and click
                        &ldquo;+ Add Service&rdquo;.
                      </div>
                    </div>
                  )}
                </div>

                {/* Doctor Advice & Instructions */}
                <div>
                  <label className="text-[12px] font-bold text-gray-800 block mb-1">
                    Doctor Advice &amp; Lifestyle Instructions
                  </label>
                  <DictationTextarea
                    rows={2}
                    value={advice}
                    onChange={(e) => setAdvice(e.target.value)}
                    placeholder="Enter lifestyle recommendations, follow-up timeline, precaution warnings..."
                    className="w-full border border-[#CBD5E1] rounded p-3 text-[13px] text-gray-900 focus:outline-none focus:border-[#1B4FD8] bg-white font-medium"
                  />
                </div>

                {/* Submit Action Button */}
                <div className="pt-3 border-t border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-[11.5px] text-[#64748B]">
                    Saving links this consultation to{" "}
                    <strong>{activeEncounter.umr}</strong> +{" "}
                    <strong>{activeEncounter.opNumber}</strong>.
                  </div>

                  <div className="flex items-center gap-2.5 flex-wrap">
                    {submitSuccess && (
                      <span className="text-[12px] font-bold text-[#166534] bg-green-100 border border-green-300 px-3 py-1.5 rounded flex items-center gap-1.5 animate-in fade-in">
                        <span>✓</span> Consultation Saved &amp; Synced!
                      </span>
                    )}

                    {submitSuccess && onNavigateToOPWorkflow && (
                      <button
                        type="button"
                        onClick={() =>
                          onNavigateToOPWorkflow(activeEncounter.id)
                        }
                        className="px-5 py-2.5 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[13px] font-bold rounded shadow-md transition-all flex items-center gap-1.5 cursor-pointer"
                      >
                        <span>📋</span> View Prescription Pad (Step 5) →
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleSubmitConsultation}
                      className="px-6 py-2.5 bg-gradient-to-r from-[#16A34A] to-[#15803D] hover:from-[#15803D] hover:to-[#166534] text-white text-[13px] font-bold rounded shadow-md hover:shadow-lg transition-all flex items-center gap-2 cursor-pointer"
                    >
                      <span>✓</span> Complete Consultation &amp; Issue
                      Prescription
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : registeredDoctors.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center bg-white border border-[#DDE2EC] rounded p-8 text-center text-[#64748B] space-y-3">
              <span className="text-4xl block">👨‍⚕️</span>
              <h3 className="text-[16px] font-bold text-gray-900">
                No Doctor Staff Registered
              </h3>
              <p className="text-[12.5px] text-[#64748B] max-w-md leading-relaxed">
                There are no doctors registered in the hospital. Register verified doctors in <strong>Administration &rarr; Doctor Master</strong> or HRMS Staff Directory to start conducting clinical consultations.
              </p>
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center bg-white border border-[#DDE2EC] rounded p-8 text-center text-[#64748B]">
              <div>
                <span className="text-3xl block mb-2">👨‍⚕️</span>
                <span className="text-[14px] font-semibold">
                  Select a patient from your queue to begin consultation
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
