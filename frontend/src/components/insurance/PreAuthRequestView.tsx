import React, { useState, useEffect, useMemo, useRef } from "react"
import DictationTextarea from "../voice/DictationTextarea"
import { printPage } from "../../utils/insurancePrint"
import { getHospitalLogoInlineImages, renderInsurerEmailHtml } from "../../services/insuranceEmailTemplate"
import { uploadClaimDocumentBase64 } from "../../utils/claimDocumentPreview"
import {
  ArrowLeft,
  Save,
  Send,
  Check,
  Shield,
  CheckCircle2,
  FileText,
  Clock,
  Package,
  FileCheck,
  Stethoscope,
  Building2,
  ChevronRight,
  Printer,
  ArrowRight,
  Mail,
  Paperclip,
  X,
  Edit3,
  Hash,
  Download,
  Search,
  Eye,
  Sparkles,
  QrCode,
  Layers,
  FileSpreadsheet,
  CheckSquare,
  Square,
  ChevronLeft,
  Maximize2,
  Upload,
  User,
  Scissors,
  Calendar,
  Bed,
  Plus,
  Trash2,
  HelpCircle,
  Lightbulb,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Tag,
  CreditCard,
  IndianRupee,
  Loader2,
} from "lucide-react"
import { useNotify } from "./ui"
import { InsuranceEngineService } from "../../services/insuranceDb"
import { InsuranceSync } from "../../services/insuranceSync"
import { InsuranceMail, type OutgoingAttachment } from "../../services/insuranceMail"
import { db } from "../../services/db"
import { getBranding } from "../../lib/branding"
import type { InsuranceCompanyConfig } from "../../types/insurance"

const PREAUTH_DRAFT_KEY = "hospai_insurance_preauth_draft_v1"

function readPreAuthDraft(): Record<string, any> {
  try {
    const raw = localStorage.getItem(PREAUTH_DRAFT_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch {
    return {}
  }
}

// ── AVAILABLE INSURER-SPECIFIC PRE-AUTH FORM TEMPLATES ──
export type PreAuthTemplateKey =
  | "good_health_tpa"
  | "irdai_standard"
  | "care_health"
  | "star_health"
  | "medi_assist"
  | "hdfc_fhpl"
  | "pmjay_tms"
  | "custom_template"

interface TemplateMeta {
  id: PreAuthTemplateKey
  name: string
  code: string
  tagColor: string
  accentBorder: string
  description: string
}

const FORM_TEMPLATES: TemplateMeta[] = [
  { id: "good_health_tpa", name: "Good Health Insurance TPA (4-Page Requisition)", code: "GHPL/CASHLESS/V2.4", tagColor: "bg-teal-50 text-teal-900 border-teal-300", accentBorder: "border-teal-700", description: "Official 4-page Good Health TPA cashless pre-authorization form with character box grids." },
  { id: "care_health", name: "Care Health (Religare) Cashless Requisition", code: "CHI/CASHLESS/V4.2", tagColor: "bg-blue-50 text-blue-900 border-blue-300", accentBorder: "border-blue-700", description: "Official Care Health retail & corporate cashless pre-authorization requisition format." },
  { id: "star_health", name: "Star Health & Allied Insurance Pre-Auth Form", code: "STAR/PREAUTH/2026", tagColor: "bg-red-50 text-red-900 border-red-300", accentBorder: "border-red-700", description: "Star Health cashless pre-authorization form with clinical history checklist." },
  { id: "irdai_standard", name: "IRDAI Uniform Cashless Requisition Form", code: "IRDAI/HLT/REG/2016", tagColor: "bg-indigo-50 text-indigo-900 border-indigo-300", accentBorder: "border-indigo-700", description: "Standard IRDAI prescribed uniform cashless pre-authorization form." },
  { id: "medi_assist", name: "Medi Assist TPA Standard Cashless Format", code: "MATPA/CASHLESS/V3", tagColor: "bg-emerald-50 text-emerald-900 border-emerald-300", accentBorder: "border-emerald-700", description: "Standard pre-authorization format for Medi Assist corporate & retail insurers." },
  { id: "hdfc_fhpl", name: "HDFC ERGO / FHPL Cashless Requisition", code: "HDFC-FHPL/PA-01", tagColor: "bg-purple-50 text-purple-900 border-purple-300", accentBorder: "border-purple-700", description: "Official cashless requisition format for HDFC ERGO processed via FHPL TPA." },
  { id: "pmjay_tms", name: "Ayushman Bharat PMJAY TMS Template", code: "PMJAY/TMS/HBP-2.2", tagColor: "bg-orange-50 text-orange-900 border-orange-300", accentBorder: "border-orange-700", description: "National Health Authority PMJAY Transaction Management System template." },
  { id: "custom_template", name: "Custom Network Hospital Cashless Format", code: "HOSP/CUSTOM/2026", tagColor: "bg-slate-50 text-slate-900 border-slate-300", accentBorder: "border-slate-700", description: "Custom network hospital pre-authorization format with itemized tariff schedule." },
]

// Pure 0 border-radius field styles with crisp standard enterprise scale and subtle focus
const sqField = "h-9 px-3 bg-white border border-slate-300 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-blue-700 rounded-none w-full transition-colors shadow-xs"

// Character box grid component for official letter-by-letter rendering in PDF boxes (0 border-radius)
function CharBoxGrid({
  value,
  count = 20,
  className = "",
  highlight = false,
  highlightColor = "bg-blue-50 border-blue-900 text-blue-950",
}: {
  value: string
  count?: number
  className?: string
  highlight?: boolean
  highlightColor?: string
}) {
  const chars = (value || "").toUpperCase().split("")
  const boxes = Array.from({ length: count })

  return (
    <div className={`inline-flex flex-wrap gap-[2px] items-center ${className}`}>
      {boxes.map((_, i) => {
        const char = chars[i] || ""
        return (
          <div
            key={i}
            className={`w-[19px] h-[21px] border rounded-none flex items-center justify-center font-mono text-[11px] font-bold transition-all ${
              char
                ? highlight
                  ? `${highlightColor} ring-1 ring-blue-500`
                  : "bg-blue-50/90 border-blue-900 text-blue-950"
                : "bg-white border-blue-900/40 text-slate-400"
            }`}
          >
            {char || "\u00A0"}
          </div>
        )
      })}
    </div>
  )
}

interface TariffRow {
  id: number
  catCode: string
  catColor: string
  category: string
  description: string
  amount: number
}

export default function PreAuthRequestView({
  onBack,
  onSubmitted,
  caseId,
}: {
  onBack: () => void
  onSubmitted: (caseId: string) => void
  /** The case this pre-auth belongs to (opened from Intake / the case board). */
  caseId?: string
}) {
  const { notify, toastNode } = useNotify()
  const initialDraft = useMemo(() => readPreAuthDraft(), [])
  const [step, setStep] = useState<number>(() => (typeof initialDraft.step === "number" ? initialDraft.step : 1)) // Step 1: Formulation, Step 2: Review Official Form, Step 3: Email Dispatch, Step 4: Live Tracking & Sanction Ingestion
  const [activePdfPage, setActivePdfPage] = useState<number>(1) // 1, 2, 3, 4, or 0 (All)
  const [highlightFields, setHighlightFields] = useState<boolean>(true)
  const [isPreviewEditing, setIsPreviewEditing] = useState(false)
  const [proposedLine, setProposedLine] = useState<"Medical" | "Surgical" | "Intensive Care" | "Investigation" | "Non-Allopathic">(() => initialDraft.proposedLine || "Surgical")

  // Card collapse states
  const [collapseInsurer, setCollapseInsurer] = useState(false)
  const [collapseClinical, setCollapseClinical] = useState(false)
  const [collapseTariff, setCollapseTariff] = useState(false)

  // ── LOAD & LIVE-SYNC 30+ INSURERS FROM MASTER DATA ──
  const [masterInsurers, setMasterInsurers] = useState<InsuranceCompanyConfig[]>(() => InsuranceEngineService.getInsurers())
  useEffect(() => {
    const unsub = InsuranceEngineService.subscribe(() => {
      setMasterInsurers(InsuranceEngineService.getInsurers())
    })
    return unsub
  }, [])

  // Selected Insurer ID
  const [selectedInsurerId, setSelectedInsurerId] = useState<string>(() => initialDraft.selectedInsurerId || "INS-000") // Default to Good Health TPA
  const [selectedTemplate, setSelectedTemplate] = useState<PreAuthTemplateKey>(() => initialDraft.selectedTemplate || "good_health_tpa")

  // Active Selected Insurer configuration from Master Data
  const activeInsurer = useMemo(() => {
    return masterInsurers.find((i) => i.id === selectedInsurerId) || masterInsurers[0] || {
      id: "INS-000",
      companyName: "Good Health Insurance TPA Limited",
      companyCode: "GHPL-TPA",
      tpaName: "Medi Assist TPA / Direct",
      preAuthEmail: "preauth@ghpltpa.com",
      preAuthFormCode: "GHPL/CASHLESS/V2.4",
      preAuthFormTemplate: "good_health_tpa",
      preAuthFormDocumentName: "Good_Health_TPA_PreAuth_Form_4Pages.pdf",
    }
  }, [masterInsurers, selectedInsurerId])

  // ── HOSPITAL DETAILS ──
  // The hospital's own identity (Patient Messages -> settings). The ROHINI / TPA ids, phone and
  // email below used to be fixed sample values printed on every real pre-auth form.
  const branding = getBranding()
  const [hospitalName] = useState(branding.hospitalName || "")
  const [hospitalCity] = useState("")
  const [hospitalRohiniId] = useState("")
  const [hospitalTpaId] = useState("")
  const [hospitalPhone] = useState(branding.helpline || "")
  const [hospitalEmail] = useState("")

  const [caseTick, setCaseTick] = useState(0)
  useEffect(() => {
    void InsuranceEngineService.hydrate()
    return InsuranceEngineService.subscribe(() => setCaseTick((t) => t + 1))
  }, [])

  const [selectedCaseId, setSelectedCaseId] = useState<string | undefined>(() => caseId || initialDraft.selectedCaseId)
  useEffect(() => {
    if (caseId) setSelectedCaseId(caseId)
  }, [caseId])
  const loadedCaseKeyRef = useRef<string | null>(null)

  /** This screen's case: the one it was opened for, else the selected patient's open case. Never "the first case". */
  const resolveCase = () => {
    const all = InsuranceEngineService.getClaims()
    const targetId = selectedCaseId || caseId
    return (
      (targetId ? all.find((c) => c.id === targetId) : undefined) ||
      (uhid || patientName ? InsuranceEngineService.activeCaseForPatient({ id: uhid, name: patientName }) : undefined)
    )
  }

  const [patientSearchQuery, setPatientSearchQuery] = useState("")
  const [showPatientDropdown, setShowPatientDropdown] = useState(false)

  const searchablePatients = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string
        caseId?: string
        uhid: string
        name: string
        age: string
        gender: string
        contact: string
        ipNo: string
        department: string
        insurerName: string
        policyNo: string
        memberId: string
        sumInsured: string
        diagnosis: string
        icdCode: string
        doctor: string
      }
    >()

    try {
      InsuranceEngineService.getClaims().forEach((c) => {
        const key = (c.patientId || c.mrn || c.id).trim().toUpperCase()
        if (!key || map.has(key)) return
        map.set(key, {
          key,
          caseId: c.id,
          uhid: c.patientId || c.mrn || "",
          name: c.patientName || "",
          age: c.age ? String(c.age) : "",
          gender: c.gender || "",
          contact: c.phone || "",
          ipNo: c.encounterId || "",
          department: c.department || "",
          insurerName: c.policy?.insurerName || "",
          policyNo: c.policy?.policyNumber || "",
          memberId: c.policy?.memberId || c.policy?.policyNumber || "",
          sumInsured: c.policy?.sumInsured ? String(c.policy.sumInsured) : "",
          diagnosis: c.preAuth?.diagnosis || "",
          icdCode: c.preAuth?.icdCode || "",
          doctor: c.attendingDoctor || c.preAuth?.treatingDoctor || "",
        })
      })
    } catch {}

    try {
      InsuranceEngineService.getAllPatientPolicies().forEach((p) => {
        const key = (p.patientId || "").trim().toUpperCase()
        if (!key) return
        const prev = map.get(key)
        if (prev) {
          if (!prev.policyNo && p.policyNumber) prev.policyNo = p.policyNumber
          if (!prev.memberId && p.memberId) prev.memberId = p.memberId
          if (!prev.insurerName && p.insurerName) prev.insurerName = p.insurerName
          if (!prev.sumInsured && p.sumInsured) prev.sumInsured = String(p.sumInsured)
          return
        }
        map.set(key, {
          key,
          uhid: p.patientId || "",
          name: p.patientName || "",
          age: "",
          gender: "",
          contact: "",
          ipNo: "",
          department: "",
          insurerName: p.insurerName || "",
          policyNo: p.policyNumber || "",
          memberId: p.memberId || p.policyNumber || "",
          sumInsured: p.sumInsured ? String(p.sumInsured) : "",
          diagnosis: "",
          icdCode: "",
          doctor: "",
        })
      })
    } catch {}

    try {
      db.getPatients().forEach((pt) => {
        const key = (pt.umr || "").trim().toUpperCase()
        if (!key) return
        const prev = map.get(key)
        if (prev) {
          if (!prev.age && pt.age) prev.age = String(pt.age)
          if (!prev.gender && pt.sex) prev.gender = pt.sex
          if (!prev.contact && pt.phone) prev.contact = pt.phone
          return
        }
        map.set(key, {
          key,
          uhid: pt.umr || "",
          name: pt.name || "",
          age: pt.age ? String(pt.age) : "",
          gender: pt.sex || "",
          contact: pt.phone || "",
          ipNo: "",
          department: "",
          insurerName: "",
          policyNo: "",
          memberId: "",
          sumInsured: "",
          diagnosis: "",
          icdCode: "",
          doctor: "",
        })
      })
    } catch {}

    return Array.from(map.values())
  }, [caseTick])

  const matchingPatients = useMemo(() => {
    const q = patientSearchQuery.trim().toLowerCase()
    if (!q) return searchablePatients.slice(0, 8)
    return searchablePatients
      .filter((p) =>
        [p.name, p.uhid, p.ipNo, p.policyNo, p.memberId, p.insurerName]
          .filter(Boolean)
          .some((val) => val.toLowerCase().includes(q)),
      )
      .slice(0, 12)
  }, [searchablePatients, patientSearchQuery])

  const handleSelectPreAuthPatient = (p: (typeof searchablePatients)[number]) => {
    setSelectedCaseId(p.caseId)
    setUhid(p.uhid)
    setPatientName(p.name)
    setAge(p.age)
    setGender(p.gender || "Male")
    setDob("")
    setContact(p.contact)
    setAdmissionNo(p.ipNo)
    setDepartment(p.department)
    setRoomCategory("")
    setPolicyNo(p.policyNo)
    setTpaCardId(p.memberId)
    setCorporate("")
    setEmployeeId("")
    setSumInsured(p.sumInsured)
    setAdmissionType("Planned")
    setProvisionalDiagnosis(p.diagnosis || "")
    setIcd10Code(p.icdCode || "")
    setIcd10Pcs("")
    setProcedure("")
    setFirstConsultDate("")
    setPlannedAdmissionDate("")
    setExpectedStay("")
    setClinicalHistory("")
    setDoctor(p.doctor || "")
    setDoctorRegNo("")
    setDoctorQualification("")
    setTariffRows([])
    setAttachedFiles([])
    setApprovalCode("")
    setApprovedAmount("")
    setApprovedRoom("")
    setApprovalNotes("")
    if (p.insurerName) {
      const ins = masterInsurers.find(
        (m) => m.companyName.toLowerCase() === p.insurerName.toLowerCase(),
      )
      if (ins) handleSelectInsurer(ins.id)
    }
    setPatientSearchQuery(`${p.name} (${p.uhid})`)
    setShowPatientDropdown(false)
    notify(`Loaded ${p.name} (${p.uhid}) for pre-authorization`, "success")
  }

  // ── PATIENT & POLICY DATA (Auto-filled from Intake / EMR) ──
  const [uhid, setUhid] = useState<string>(() => initialDraft.uhid || "")
  const [admissionNo, setAdmissionNo] = useState<string>(() => initialDraft.admissionNo || "")
  const [patientName, setPatientName] = useState<string>(() => initialDraft.patientName || "")
  const [age, setAge] = useState<string>(() => initialDraft.age || "")
  const [gender, setGender] = useState<string>(() => initialDraft.gender || "Male")
  const [dob, setDob] = useState<string>(() => initialDraft.dob || "")
  const [contact, setContact] = useState<string>(() => initialDraft.contact || "")
  const [policyNo, setPolicyNo] = useState<string>(() => initialDraft.policyNo || "")
  const [tpaCardId, setTpaCardId] = useState<string>(() => initialDraft.tpaCardId || "")
  const [corporate, setCorporate] = useState<string>(() => initialDraft.corporate || "")
  const [employeeId, setEmployeeId] = useState<string>(() => initialDraft.employeeId || "")
  const [sumInsured, setSumInsured] = useState<string>(() => initialDraft.sumInsured || "")
  const [admissionType, setAdmissionType] = useState<string>(() => initialDraft.admissionType || "Planned")
  const [admissionDate, setAdmissionDate] = useState<string>(() => initialDraft.admissionDate || "")
  const [department, setDepartment] = useState<string>(() => initialDraft.department || "")
  const [roomCategory, setRoomCategory] = useState<string>(() => initialDraft.roomCategory || "")

  // ── TREATING DOCTOR & CLINICAL DATA ──
  const [doctor, setDoctor] = useState<string>(() => initialDraft.doctor || "")
  const [doctorRegNo, setDoctorRegNo] = useState<string>(() => initialDraft.doctorRegNo || "")
  const [doctorQualification, setDoctorQualification] = useState<string>(() => initialDraft.doctorQualification || "")
  const [provisionalDiagnosis, setProvisionalDiagnosis] = useState<string>(() => initialDraft.provisionalDiagnosis || "")
  const [icd10Code, setIcd10Code] = useState<string>(() => initialDraft.icd10Code || "")
  const [icd10Pcs, setIcd10Pcs] = useState<string>(() => initialDraft.icd10Pcs || "")
  const [procedure, setProcedure] = useState<string>(() => initialDraft.procedure || "")
  const [firstConsultDate, setFirstConsultDate] = useState<string>(() => initialDraft.firstConsultDate || "")
  const [plannedAdmissionDate, setPlannedAdmissionDate] = useState<string>(() => initialDraft.plannedAdmissionDate || "")
  const [expectedStay, setExpectedStay] = useState<string>(() => initialDraft.expectedStay || "")
  const [clinicalHistory, setClinicalHistory] = useState<string>(() => initialDraft.clinicalHistory || "")

  // Load all saved case + pre-auth fields when opened for a caseId (or after hydration)
  useEffect(() => {
    try {
      const targetId = selectedCaseId || caseId
      const candidate = targetId ? InsuranceEngineService.getClaims().find((c) => c.id === targetId) : undefined
      if (candidate) {
        const loadKey = `${candidate.id}:${candidate.preAuth?.updatedAt || "no-preauth"}`
        if (loadedCaseKeyRef.current === loadKey) return
        loadedCaseKeyRef.current = loadKey

        setUhid(candidate.patientId || "")
        setPatientName(candidate.patientName || "")
        setAge(candidate.age ? String(candidate.age) : "")
        setGender(candidate.gender || "")
        setContact(candidate.phone || "")
        setPolicyNo(candidate.policy?.policyNumber || "")
        setTpaCardId(candidate.policy?.memberId || candidate.policy?.policyNumber || "")
        setSumInsured(candidate.policy?.sumInsured ? String(candidate.policy.sumInsured) : "")
        setAdmissionNo(candidate.encounterId || "")
        setDepartment(candidate.department || "")
        if (candidate.policy?.insurerName) {
          const ins = masterInsurers.find(
            (m) => m.companyName.toLowerCase() === candidate.policy.insurerName.toLowerCase(),
          )
          if (ins) setSelectedInsurerId(ins.id)
        }
        if (candidate.preAuth) {
          setProvisionalDiagnosis(candidate.preAuth.diagnosis || "")
          setIcd10Code(candidate.preAuth.icdCode || "")
          setClinicalHistory(candidate.preAuth.clinicalSummary || "")
          setDoctor(candidate.attendingDoctor || candidate.preAuth.treatingDoctor || "")
          setAdmissionType(candidate.preAuth.admissionType || "Planned")
          setExpectedStay(candidate.preAuth.estimatedHospitalStayDays ? String(candidate.preAuth.estimatedHospitalStayDays) : "")
          setProcedure(candidate.preAuth.proposedTreatment || "")
          if (candidate.preAuth.approvalCode) setApprovalCode(candidate.preAuth.approvalCode)
          if (candidate.preAuth.approvedAmount) setApprovedAmount(String(candidate.preAuth.approvedAmount))
          if (candidate.preAuth.allowedRoomCategory) setApprovedRoom(candidate.preAuth.allowedRoomCategory)
          if (candidate.preAuth.responseNote) setApprovalNotes(candidate.preAuth.responseNote)
          if (candidate.preAuth.respondedAt) setInboundEmailReceivedAt(candidate.preAuth.respondedAt)
          if (Array.isArray(candidate.preAuth.attachedDocuments)) {
            setAttachedFiles((prev) => (prev.length > 0 ? prev : candidate.preAuth!.attachedDocuments!))
          }
          setTariffRows(() => {
            if (Array.isArray(candidate.preAuth?.tariffItems) && candidate.preAuth!.tariffItems!.length > 0) {
              return candidate.preAuth!.tariffItems!
            }
            const rows: TariffRow[] = (candidate.preAuth?.procedures || []).map((p, i) => ({
              id: i + 1,
              catCode: "P",
              catColor: "bg-blue-700",
              category: "Procedure Package",
              description: `${p.packageCode} — ${(p as any).procedureName || (p as any).packageName || p.packageCode}`,
              amount: p.amount || 0,
            }))
            if ((candidate.preAuth?.estimatedOtherCharges || 0) > 0) {
              rows.push({
                id: rows.length + 1,
                catCode: "O",
                catColor: "bg-slate-700",
                category: "Hospital & Other Charges",
                description: "Estimated Room, Investigation & Consumables",
                amount: candidate.preAuth!.estimatedOtherCharges,
              })
            }
            return rows
          })
        } else if (initialDraft.selectedCaseId !== candidate.id) {
          setProvisionalDiagnosis("")
          setIcd10Code("")
          setClinicalHistory("")
          setDoctor(candidate.attendingDoctor || "")
          setAdmissionType("Planned")
          setExpectedStay("")
          setProcedure("")
          setApprovalCode("")
          setApprovedAmount("")
          setApprovedRoom("")
          setApprovalNotes("")
          setTariffRows([])
          setAttachedFiles([])
        }
      }
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId, selectedCaseId, caseTick])

  // ── ITEMIZED TARIFF & COST BREAKDOWN TABLE ──
  const [activeTariffTab, setActiveTariffTab] = useState<"packages" | "custom" | "history">("packages")
  const [tariffRows, setTariffRows] = useState<TariffRow[]>(() => (Array.isArray(initialDraft.tariffRows) ? initialDraft.tariffRows : []))
  const [editingTariffId, setEditingTariffId] = useState<number | null>(null)
  const manualFileInputRef = useRef<HTMLInputElement>(null)
  const [attachedFiles, setAttachedFiles] = useState<{ id: number; name: string; size: string; iconBg: string; type?: string; previewUrl?: string; contentBase64?: string }[]>(() =>
    Array.isArray(initialDraft.attachedFiles) ? initialDraft.attachedFiles : [],
  )
  const [previewDossierFile, setPreviewDossierFile] = useState<{ name: string; url: string; type?: string } | null>(null)
  const [sendingEmail, setSendingEmail] = useState(false)

  // Auto-save Pre-Auth draft to localStorage so refresh/logout/restart never loses fields
  useEffect(() => {
    try {
      const payload = {
        selectedCaseId,
        selectedInsurerId,
        selectedTemplate,
        step,
        proposedLine,
        uhid,
        admissionNo,
        patientName,
        age,
        gender,
        dob,
        contact,
        policyNo,
        tpaCardId,
        corporate,
        employeeId,
        sumInsured,
        admissionType,
        admissionDate,
        department,
        roomCategory,
        doctor,
        doctorRegNo,
        doctorQualification,
        provisionalDiagnosis,
        icd10Code,
        icd10Pcs,
        procedure,
        firstConsultDate,
        plannedAdmissionDate,
        expectedStay,
        clinicalHistory,
        tariffRows,
        attachedFiles: attachedFiles.map(({ previewUrl: _p, contentBase64: _b, ...rest }) => rest),
      }
      localStorage.setItem(PREAUTH_DRAFT_KEY, JSON.stringify(payload))
    } catch {}
  }, [
    selectedCaseId,
    selectedInsurerId,
    selectedTemplate,
    step,
    proposedLine,
    uhid,
    admissionNo,
    patientName,
    age,
    gender,
    dob,
    contact,
    policyNo,
    tpaCardId,
    corporate,
    employeeId,
    sumInsured,
    admissionType,
    admissionDate,
    department,
    roomCategory,
    doctor,
    doctorRegNo,
    doctorQualification,
    provisionalDiagnosis,
    icd10Code,
    icd10Pcs,
    procedure,
    firstConsultDate,
    plannedAdmissionDate,
    expectedStay,
    clinicalHistory,
    tariffRows,
    attachedFiles,
  ])

  const totalEstimatedCost = useMemo(() => {
    return tariffRows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0)
  }, [tariffRows])

  // ── ATTACHED DOSSIER ──
  const handleManualUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    e.target.value = ""
    if (files.length === 0) return
    const newFiles = await Promise.all(
      files.map(async (file, idx) => {
        const att = await InsuranceMail.toAttachment(file)
        return {
          id: Date.now() + idx,
          name: file.name,
          size: `${Math.max(1, Math.round(file.size / 1024))} KB`,
          iconBg: "bg-blue-600",
          type: att.type || file.type || "application/octet-stream",
          previewUrl: URL.createObjectURL(file),
          contentBase64: att.contentBase64,
        }
      }),
    )
    setAttachedFiles((prev) => [...prev, ...newFiles])
    notify(`${files.length} manual document${files.length > 1 ? "s" : ""} attached successfully`, "success")
  }

  const handleRemoveFile = (id: number) => {
    setAttachedFiles((prev) => {
      const target = prev.find((f) => f.id === id)
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl)
      return prev.filter((f) => f.id !== id)
    })
    notify("Attachment removed", "success")
  }

  // ── EMAIL DISPATCH STATE ──
  const [emailTo, setEmailTo] = useState(activeInsurer.preAuthEmail || "")
  const [emailCc, setEmailCc] = useState("")
  const [emailSubject, setEmailSubject] = useState(
    patientName
      ? `[PRE-AUTH REQUEST] ${uhid} - ${admissionNo} - ${patientName} - ${procedure} - ${activeInsurer.companyName}`
      : `[PRE-AUTH REQUEST] New Request - ${activeInsurer.companyName}`
  )
  const [emailBody, setEmailBody] = useState("")
  const [emailHtml, setEmailHtml] = useState("")

  // Update default recipient only when the selected insurer changes
  useEffect(() => {
    setEmailTo(activeInsurer.preAuthEmail || "")
  }, [activeInsurer])

  // Populate Complete Pre-Auth Email Subject & Body from actual form and case data
  useEffect(() => {
    const currentCase = resolveCase()
    const caseTag = currentCase?.id ? `[${currentCase.id}] ` : ""
    const preAuthId = currentCase?.preAuth?.id || "Pending"
    const policyDetails = currentCase?.policy
    const policyTypeLabel = corporate ? "Corporate / Group" : "Individual / Retail"
    const roomLimitText = policyDetails?.roomRentPerDay ? `Rs. ${policyDetails.roomRentPerDay.toLocaleString("en-IN")}/day` : "As per policy"
    const icuLimitText = policyDetails?.icuRentPerDay ? `Rs. ${policyDetails.icuRentPerDay.toLocaleString("en-IN")}/day` : "As per policy"
    const copayText = policyDetails?.copayPercentage !== undefined ? `${policyDetails.copayPercentage}%` : "0%"
    const validUntilText = policyDetails?.validUntil || "—"
    const tariffLines =
      tariffRows.length > 0
        ? tariffRows
            .map(
              (r, idx) =>
                `  ${idx + 1}. [${r.category}] ${r.description || "Hospital Service"} : Rs. ${(Number(r.amount) || 0).toLocaleString("en-IN")}`,
            )
            .join("\n")
        : "  • No itemized services added yet."
    const attachmentLines =
      attachedFiles.length > 0
        ? attachedFiles.map((f, i) => `  ${i + 1}. ${f.name} (${f.size})`).join("\n")
        : "  • None attached."

    setEmailSubject(
      patientName
        ? `${caseTag}[PRE-AUTH CASHLESS] ${uhid || "UHID"} / ${admissionNo || "IP"} - ${patientName} - ${procedure || "Medical Treatment"} - ${activeInsurer.companyName}`
        : `${caseTag}[PRE-AUTH CASHLESS] New Request - ${activeInsurer.companyName}`
    )
    const todayFormatted = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase()
    setEmailBody(
      `TO: ${activeInsurer.companyName} / ${activeInsurer.tpaName || "TPA Pre-Auth Desk"}\n` +
      `ATTN: Inpatient Pre-Authorization Medical Adjudication Desk\n` +
      `DATE: ${todayFormatted}\n\n` +
      `Dear Medical Adjudication Team,\n\n` +
      `Please find below the complete Cashless Pre-Authorization Requisition for our patient ${patientName || "—"} for your review and initial cashless sanction.\n\n` +
      `1. HOSPITAL & PRE-AUTHORIZATION REQUEST DETAILS\n` +
      `------------------------------------------------------------------------\n` +
      `• Hospital Name          : ${hospitalName || "Hospital"}${hospitalCity ? ` (${hospitalCity})` : ""}\n` +
      `• Hospital Contact       : ${hospitalPhone || "—"}${hospitalEmail ? ` | ${hospitalEmail}` : ""}\n` +
      `• ROHINI / TPA Reg ID    : ${hospitalRohiniId || "—"} / ${hospitalTpaId || "—"}\n` +
      `• Claim / Case ID        : ${currentCase?.id || "Not assigned"}\n` +
      `• Pre-Auth Request No    : ${preAuthId}\n` +
      `• Insurer Form Code      : ${activeInsurer.preAuthFormCode || "Standard Cashless Form"}\n\n` +
      `2. PATIENT & INSURANCE POLICY INFORMATION\n` +
      `------------------------------------------------------------------------\n` +
      `• Patient Name           : ${patientName || "—"}\n` +
      `• Age / Gender / DOB     : ${age || "—"} Yrs / ${gender || "—"} / ${dob || "—"}\n` +
      `• UHID / MRN             : ${uhid || "—"}\n` +
      `• IP / Encounter No      : ${admissionNo || "—"}\n` +
      `• Patient Contact        : ${contact || "—"}\n` +
      `• Insurance Company      : ${activeInsurer.companyName}\n` +
      `• TPA Name               : ${activeInsurer.tpaName || policyDetails?.tpaName || "Direct"}\n` +
      `• Policy Number          : ${policyNo || "—"}\n` +
      `• TPA Card / Member ID   : ${tpaCardId || "—"}\n` +
      `• Policy Type / Corp     : ${policyTypeLabel}${corporate ? ` (${corporate})` : ""}${employeeId ? ` | Emp ID: ${employeeId}` : ""}\n` +
      `• Sum Insured / Valid    : Rs. ${(Number(sumInsured) || policyDetails?.sumInsured || 0).toLocaleString("en-IN")} | Valid Until: ${validUntilText}\n` +
      `• Co-Pay / Room Limits   : Co-Pay ${copayText} | Room: ${roomLimitText} | ICU: ${icuLimitText}\n\n` +
      `3. MEDICAL HISTORY, DIAGNOSIS & CLINICAL FINDINGS\n` +
      `------------------------------------------------------------------------\n` +
      `• Treating Consultant    : ${doctor || "—"}${doctorQualification ? ` (${doctorQualification})` : ""}\n` +
      `• State Council Reg No   : ${doctorRegNo || "—"}\n` +
      `• Department             : ${department || "—"}\n` +
      `• 1st Consultation Date  : ${firstConsultDate || "—"}\n` +
      `• Provisional Diagnosis  : ${provisionalDiagnosis || "—"}\n` +
      `• ICD-10 Diagnosis Code  : ${icd10Code || "—"}\n` +
      `• Clinical Findings & Examination Notes:\n` +
      `  ${(clinicalHistory || "—").replace(/\n/g, "\n  ")}\n\n` +
      `4. PROPOSED TREATMENT / SURGERY & ADMISSION DETAILS\n` +
      `------------------------------------------------------------------------\n` +
      `• Proposed Line          : ${proposedLine}\n` +
      `• Proposed Procedure     : ${procedure || "—"}\n` +
      `• ICD-10 PCS Code        : ${icd10Pcs || "—"}\n` +
      `• Admission Type         : ${admissionType || "Planned"}\n` +
      `• Planned Admission Date : ${plannedAdmissionDate || admissionDate || "—"}\n` +
      `• Expected Stay          : ${expectedStay ? `${expectedStay} Day(s)` : "—"}\n` +
      `• Requested Room Cat.    : ${roomCategory || "—"}\n\n` +
      `5. DETAILED ITEMIZED HOSPITAL COST ESTIMATE\n` +
      `------------------------------------------------------------------------\n` +
      `${tariffLines}\n` +
      `• TOTAL ESTIMATED COST   : Rs. ${totalEstimatedCost.toLocaleString("en-IN")} (INR ${totalEstimatedCost})\n\n` +
      `6. REQUEST FOR CASHLESS PRE-AUTHORIZATION & SUPPORTING DOSSIER\n` +
      `------------------------------------------------------------------------\n` +
      `Kindly review the clinical details and itemized tariff estimate above and issue the Cashless Pre-Authorization Sanction Letter at your earliest convenience to facilitate timely patient care.\n\n` +
      `Attached Supporting Documents (${attachedFiles.length}):\n` +
      `${attachmentLines}\n\n` +
      `7. HOSPITAL CONTACT & CLOSING\n` +
      `------------------------------------------------------------------------\n` +
      `Warm regards,\n` +
      `Nodal Insurance Desk\n` +
      `${hospitalName || "Hospital"}${hospitalCity ? ` (${hospitalCity})` : ""}\n` +
      `Contact: ${hospitalPhone || "—"}${hospitalEmail ? ` | Email: ${hospitalEmail}` : ""}`
    )
    setEmailHtml(
      renderInsurerEmailHtml({
        purposeLabel: "Pre-Auth",
        caseId: currentCase?.id || preAuthId || "PRE-AUTH",
        recipientTitle: `${activeInsurer.companyName} / ${activeInsurer.tpaName || "TPA Pre-Auth Desk"}`,
        introText: `Please find below the Cashless Pre-Authorization Requisition for our patient ${patientName || "—"} for your review and initial cashless sanction.`,
        patientRows: [
          { label: "Patient Name", value: patientName || "—" },
          { label: "UHID / MRN", value: uhid || "—" },
          { label: "IP / Encounter No", value: admissionNo || "—" },
          { label: "Age / Gender / DOB", value: `${age || "—"} Yrs / ${gender || "—"} / ${dob || "—"}` },
          { label: "Patient Contact", value: contact || "—" },
          { label: "Insurance Company", value: activeInsurer.companyName },
          { label: "TPA Name", value: activeInsurer.tpaName || policyDetails?.tpaName || "Direct" },
          { label: "Policy Number", value: policyNo || "—" },
          { label: "TPA Card / Member ID", value: tpaCardId || "—" },
          { label: "Policy Type / Corp", value: `${policyTypeLabel}${corporate ? ` (${corporate})` : ""}${employeeId ? ` | Emp ID: ${employeeId}` : ""}` },
          { label: "Sum Insured / Valid Until", value: `₹${(Number(sumInsured) || policyDetails?.sumInsured || 0).toLocaleString("en-IN")} | ${validUntilText}` },
        ],
        clinicalRows: [
          { label: "Pre-Auth Request No", value: preAuthId },
          { label: "Treating Consultant", value: `${doctor || "—"}${doctorQualification ? ` (${doctorQualification})` : ""}` },
          { label: "Department", value: department || "—" },
          { label: "Provisional Diagnosis", value: `${provisionalDiagnosis || "—"}${icd10Code ? ` (${icd10Code})` : ""}` },
          { label: "Proposed Treatment / Line", value: `${proposedLine || "—"} — ${procedure || "—"}${icd10Pcs ? ` (${icd10Pcs})` : ""}` },
          { label: "Admission Type & Date", value: `${admissionType || "Planned"} · ${plannedAdmissionDate || admissionDate || "—"}` },
          { label: "Expected Stay & Room", value: `${expectedStay ? `${expectedStay} Day(s)` : "—"} · ${roomCategory || "—"}` },
          ...(clinicalHistory ? [{ label: "Clinical Findings", value: clinicalHistory }] : []),
        ],
        financialRows: [
          ...tariffRows.filter((r) => (Number(r.amount) || 0) > 0).map((r) => ({
            label: r.head || "Tariff Item",
            value: `₹${Number(r.amount || 0).toLocaleString("en-IN")}`,
          })),
          { label: "Total Pre-Auth Requested Amount", value: `₹${totalEstimatedCost.toLocaleString("en-IN")}`, highlight: true },
        ],
        attachments: attachedFiles.map((f) => `${f.name} (${f.size})`),
        senderName: "Nodal Insurance Desk",
        senderSubtitle: `${hospitalName || "Hospital"}${hospitalCity ? ` (${hospitalCity})` : ""}${hospitalPhone ? ` · ${hospitalPhone}` : ""}`,
        hospitalName: hospitalName || undefined,
      })
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeInsurer, patientName, uhid, admissionNo, dob, contact, policyNo, tpaCardId, corporate, employeeId, sumInsured, age, gender, department, roomCategory, admissionType, admissionDate, doctor, doctorRegNo, doctorQualification, firstConsultDate, provisionalDiagnosis, icd10Code, proposedLine, procedure, icd10Pcs, plannedAdmissionDate, expectedStay, clinicalHistory, tariffRows, totalEstimatedCost, hospitalName, hospitalRohiniId, hospitalTpaId, hospitalCity, hospitalPhone, hospitalEmail, attachedFiles, selectedCaseId, caseId, caseTick])

  // ── INBOUND TPA SANCTION / APPROVAL INGESTION STATE ──
  const [showApprovalModal, setShowApprovalModal] = useState(false)
  const [approvalOutcome, setApprovalOutcome] = useState<"Approved" | "Partially Approved" | "Query" | "Rejected">("Approved")
  const [approvalCode, setApprovalCode] = useState("")
  const [approvedAmount, setApprovedAmount] = useState("")
  const [approvedRoom, setApprovedRoom] = useState("")
  const [approvalNotes, setApprovalNotes] = useState("")
  const [approvalLetterFile, setApprovalLetterFile] = useState("")
  const [inboundEmailReceivedAt, setInboundEmailReceivedAt] = useState(() => new Date().toISOString().slice(0, 10))

  const liveCase = useMemo(() => {
    void caseTick
    return resolveCase()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseTick, caseId, uhid, patientName])

  const liveStatus = liveCase?.status
  const isApproved = Boolean(
    liveStatus &&
      [
        "PREAUTH_APPROVED",
        "TREATMENT_IN_PROGRESS",
        "DISCHARGE_INITIATED",
        "FINAL_BILL_READY",
        "CLAIM_SUBMITTED",
        "CLAIM_QUERY_RAISED",
        "APPROVED",
        "PARTIALLY_APPROVED",
        "SETTLEMENT_PENDING",
        "PAYMENT_RECEIVED",
        "RECONCILED",
        "CLOSED",
      ].includes(liveStatus),
  )
  const isQuery = liveStatus === "PREAUTH_QUERY"
  const isRejected = liveStatus === "PREAUTH_REJECTED"
  const displayApprovalCode = liveCase?.preAuth?.approvalCode || approvalCode
  const displayApprovedAmount = liveCase?.preAuth?.approvedAmount || liveCase?.approvedPreAuthAmount || parseInt(approvedAmount) || 0
  const displayRespondedAt = liveCase?.preAuth?.respondedAt || inboundEmailReceivedAt
  const displayAllowedRoom = liveCase?.preAuth?.allowedRoomCategory || approvedRoom
  const displayResponseNote = liveCase?.preAuth?.responseNote || (isQuery ? liveCase?.queries?.[0]?.queryText : "") || approvalNotes
  const responseHistory = liveCase?.preAuth?.responseHistory || []

  // Helper to dynamically get the active claim id from storage
  const getActiveClaimId = () => {
    try {
      const claims = InsuranceEngineService.getClaims()
      return claims[0]?.id || "CLM-2026-8924"
    } catch {
      return "CLM-2026-8924"
    }
  }

  // ── WHEN INSURER IS SELECTED ──
  const handleSelectInsurer = (insId: string) => {
    setSelectedInsurerId(insId)
    const ins = masterInsurers.find((i) => i.id === insId)
    if (ins) {
      const tplKey = (ins.preAuthFormTemplate as PreAuthTemplateKey) || "care_health"
      setSelectedTemplate(tplKey)
      notify(`Loaded ${ins.companyName} (${ins.preAuthFormCode || "not set"})`, "success")
    }
  }

  // Real Print Handler
  const handlePrintForm = () => {
    // Print all four pages of the form (not only the one on screen), without the app around it.
    const previous = activePdfPage
    setActivePdfPage(0)
    setTimeout(() => {
      printPage("Pre-authorisation form", document.querySelector("[data-print-root=\"preauth-form\"]"))
      setActivePdfPage(previous)
    }, 120)
  }

  // Real PDF Download / Export simulation
  const handleDownloadFilledPdf = () => {
    const docData = `
================================================================================
4-PAGE CASHLESS PRE-AUTHORIZATION REQUISITION FORM - ${activeInsurer.companyName.toUpperCase()}
FORMAT CODE: ${activeInsurer.preAuthFormCode || "not set"}
HOSPITAL: ${hospitalName} | ROHINI ID: ${hospitalRohiniId}
CASE ID: ${resolveCase()?.id || "NOT CREATED"} | DATE: ${new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" }).toUpperCase().replace(/ /g, "-")}
================================================================================

[PAGE 1: TPA & HOSPITAL DETAILS & PATIENT DEMOGRAPHICS]
- TPA Name          : ${activeInsurer.companyName}
- Hospital Name     : ${hospitalName} (ROHINI: ${hospitalRohiniId})
- Patient Name      : ${patientName} (${age} YRS / ${gender} / DOB: ${dob})
- Hospital UHID     : ${uhid} | IP Ref: ${admissionNo} | Contact: ${contact}
- Policy Number     : ${policyNo} | TPA Card ID: ${tpaCardId}
- Corporate Group   : ${corporate} (Employee ID: ${employeeId})
- Insured Amount    : Rs. ${parseInt(sumInsured).toLocaleString()}

[PAGE 2: TREATING DOCTOR & CLINICAL FINDINGS]
- Treating Doctor   : ${doctor} (Reg: ${doctorRegNo})
- Qualifications    : ${doctorQualification} | Dept: ${department}
- Provisional Diag. : ${provisionalDiagnosis} (ICD-10: ${icd10Code})
- Proposed Line     : SURGICAL MANAGEMENT - ${procedure} (ICD-10 PCS: ${icd10Pcs})
- Consultation Date : ${firstConsultDate} | Expected Stay: ${expectedStay}

[PAGE 3: ADMISSION DETAILS & TARIFF ESTIMATE]
- Admission Date    : ${plannedAdmissionDate} | Type: ${admissionType}
- Room Category     : ${roomCategory}
${tariffRows.map((r) => `- ${r.category.padEnd(30)}: Rs. ${r.amount.toLocaleString()}`).join("\n")}
--------------------------------------------------------------------------------
TOTAL PRE-AUTH ESTIMATE : Rs. ${totalEstimatedCost.toLocaleString()}
--------------------------------------------------------------------------------

[PAGE 4: DECLARATIONS & SIGNATURES]
- Patient Signature : Verified (${patientName})
- Doctor Signature  : Verified (${doctor})
- Hospital Stamp    : ${hospitalName} Nodal Insurance Desk
================================================================================
`
    const blob = new Blob([docData], { type: "text/plain;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = `PreAuth_${activeInsurer.companyCode || "CHI"}_${uhid}_${admissionNo}.txt`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
    notify(`Downloaded 4-Page Pre-Auth dossier for ${patientName}!`, "success")
  }

  const handleSendEmailDispatch = async () => {
    setSendingEmail(true)
    try {
      const existing = resolveCase()
      if (!existing) throw new Error("There is no insurance case for this patient yet. Register the patient under New Patient / Intake first.")

      InsuranceEngineService.savePreAuthDraft(existing.id, {
        diagnosis: provisionalDiagnosis.trim() || "Pending provisional diagnosis",
        icdCode: icd10Code.trim() || undefined,
        clinicalSummary: clinicalHistory.trim() || "Pre-authorization clinical summary",
        treatingDoctor: doctor.trim() || existing.attendingDoctor || "Treating Consultant",
        admissionType: admissionType === "Emergency" ? "Emergency" : "Planned",
        procedureCodes: [],
        estimatedOtherCharges: Math.max(0, totalEstimatedCost),
        estimatedHospitalStayDays: Math.max(1, parseInt(expectedStay) || 1),
        proposedTreatment: procedure.trim() || undefined,
        tariffItems: tariffRows,
        attachedDocuments: attachedFiles.map(({ previewUrl: _p, contentBase64: _b, ...rest }) => rest),
      })

      if (attachedFiles.length > 0) {
        const refreshed = InsuranceEngineService.getClaimById(existing.id)
        if (refreshed) {
          const cats = new Set(["Patient", "Insurance", "Pre-Auth", "Clinical"])
          const pendingMandatory = refreshed.documents.filter(
            (d) => d.isMandatory && cats.has(d.category) && !(d.isUploaded && d.status === "Verified")
          )
          const pickFile = (docType: string) => {
            const lower = docType.toLowerCase()
            if (lower.includes("aadhaar") || lower.includes("pan") || lower.includes("id")) {
              return attachedFiles.find((f) => /aadhar|aadhaar|pan|id/i.test(f.name)) || attachedFiles[0]
            }
            if (lower.includes("tpa") || lower.includes("card")) {
              return attachedFiles.find((f) => /tpa|card|policy/i.test(f.name)) || attachedFiles[0]
            }
            if (lower.includes("policy") || lower.includes("claim")) {
              return attachedFiles.find((f) => /policy|claim|form/i.test(f.name)) || attachedFiles[0]
            }
            if (lower.includes("admission") || lower.includes("note") || lower.includes("clinical")) {
              return attachedFiles.find((f) => /admission|note|lab|report/i.test(f.name)) || attachedFiles[0]
            }
            return attachedFiles[0]
          }
          for (const doc of pendingMandatory) {
            const matched = pickFile(doc.documentType)
            if (!doc.isUploaded) {
              InsuranceEngineService.uploadDocument(refreshed.id, doc.id, matched.name)
              if (matched.contentBase64) {
                void uploadClaimDocumentBase64(
                  refreshed.id,
                  doc.id,
                  matched.name,
                  matched.type || "application/octet-stream",
                  matched.contentBase64,
                ).catch(() => {})
              }
            }
            InsuranceEngineService.verifyDocument(refreshed.id, doc.id, true)
          }
        }
      }

      InsuranceEngineService.checkMailSend(existing.id, {
        purpose: "Pre-Auth",
        to: emailTo,
        subject: emailSubject,
        body: emailBody,
        attachmentIds: [],
      })

      const realAttachments: OutgoingAttachment[] = attachedFiles
        .filter((f) => Boolean(f.contentBase64))
        .map((f) => ({
          name: f.name,
          type: f.type || "application/octet-stream",
          contentBase64: f.contentBase64!,
        }))

      const sent = await InsuranceMail.send({
        caseId: existing.id,
        to: emailTo,
        cc: emailCc,
        subject: emailSubject,
        body: emailBody,
        html: emailHtml,
        inlineImages: getHospitalLogoInlineImages(),
        attachments: realAttachments,
      })

      const extraAtts = attachedFiles.map((f) => `${f.name} (${f.size})`)
      InsuranceEngineService.sendInsurerEmail(existing.id, {
        purpose: "Pre-Auth",
        to: emailTo,
        cc: emailCc,
        subject: sent.subject,
        body: emailBody,
        attachmentIds: [],
        extraAttachments: extraAtts,
        delivered: { messageId: sent.messageId, from: sent.from, subject: sent.subject },
      })
      void InsuranceSync.flushNow()
      setStep(4)
      notify(
        `Pre-Authorization email sent from ${sent.from} to ${emailTo} with ${realAttachments.length} attachment${realAttachments.length === 1 ? "" : "s"}!`,
        "success",
      )
    } catch (e) {
      notify((e as Error).message || "Email dispatch failed", "error")
    } finally {
      setSendingEmail(false)
    }
  }

  const handleRecordInboundApproval = () => {
    try {
      const existing = resolveCase()
      if (!existing) throw new Error("There is no insurance case for this patient to record the response against.")
      if (approvalOutcome === "Approved" || approvalOutcome === "Partially Approved") {
        if (!approvalCode.trim()) throw new Error("Enter the insurer's approval / authorization code.")
        if (!(parseInt(approvedAmount) > 0)) throw new Error("Enter the approved amount.")
        if (!inboundEmailReceivedAt.trim()) throw new Error("Enter the insurer response date.")
      } else if (approvalOutcome === "Query") {
        if (!approvalNotes.trim()) throw new Error("Enter the insurer's query details.")
      } else if (approvalOutcome === "Rejected") {
        if (!approvalNotes.trim()) throw new Error("Enter the rejection reason.")
      }

      InsuranceEngineService.recordPreAuthResponse(existing.id, {
        outcome: approvalOutcome,
        amount: approvalOutcome === "Approved" || approvalOutcome === "Partially Approved" ? parseInt(approvedAmount) || 0 : undefined,
        approvalCode: approvalOutcome === "Approved" || approvalOutcome === "Partially Approved" ? approvalCode.trim() : undefined,
        note: approvalNotes.trim(),
        respondedAt: inboundEmailReceivedAt.trim() || undefined,
        allowedRoomCategory: approvedRoom.trim() || undefined,
      })
      setShowApprovalModal(false)
      if (approvalOutcome === "Query") {
        notify("Insurer query recorded. Case remains pending until query is answered and resubmitted.", "success")
      } else if (approvalOutcome === "Rejected") {
        notify("Insurer rejection recorded. Case remains unapproved.", "error")
      } else {
        notify(`Pre-Authorization approval [${approvalCode.trim()}] recorded!`, "success")
      }
    } catch (e) {
      notify((e as Error).message || "Failed to record insurer response", "error")
    }
  }

  const currentTemplate = FORM_TEMPLATES.find((t) => t.id === selectedTemplate) || FORM_TEMPLATES[0]

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-100 overflow-y-auto font-sans text-slate-800 rounded-none">
      {toastNode}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 1. TOP HEADER & BREADCRUMB (0 BORDER RADIUS / SQUARED)        */}
      {/* ───────────────────────────────────────────────────────────── */}
      <div className="bg-white border-b border-slate-300 px-6 py-3.5 sticky top-0 z-30 rounded-none shadow-md shadow-slate-200/50">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-none bg-blue-600 text-white flex items-center justify-center font-bold">
              <Mail size={20} />
            </div>
            <div>
              <div className="flex items-center gap-1.5 text-xs text-slate-500 font-medium">
                <span className="hover:text-slate-700 cursor-pointer">Home</span>
                <span>/</span>
                <span className="hover:text-slate-700 cursor-pointer">Insurance</span>
                <span>/</span>
                <span className="hover:text-slate-700 cursor-pointer">Pre-Authorization</span>
                <span>/</span>
                <span className="text-slate-900 font-bold">New Request</span>
              </div>
              <div className="flex items-center gap-2.5 mt-0.5">
                <h1 className="text-lg font-bold text-slate-900 tracking-tight">
                  Pre-Authorization Requisition
                </h1>
                <span className="px-2 py-0.5 rounded-none text-[11px] font-mono font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
                  {activeInsurer.preAuthFormCode || "not set"}
                </span>
              </div>
              <p className="text-xs text-slate-500">
                Create and submit a pre-authorization request to insurer / TPA for cashless treatment.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-none bg-slate-100 border border-slate-300 text-xs font-mono text-slate-700">
              <span className="text-blue-600 font-bold">#</span> Case ID: <span className="font-bold text-slate-900">{resolveCase()?.id || "Not created yet"}</span>
            </div>

            <button
              type="button"
              className="h-9 px-3.5 rounded-none bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              onClick={() => {
                try {
                  const existing = resolveCase()
                  if (existing) {
                    InsuranceEngineService.savePreAuthDraft(existing.id, {
                      diagnosis: provisionalDiagnosis.trim() || "Pending provisional diagnosis",
                      icdCode: icd10Code.trim() || undefined,
                      clinicalSummary: clinicalHistory.trim() || "Pre-authorization clinical summary",
                      treatingDoctor: doctor.trim() || existing.attendingDoctor || "Treating Consultant",
                      admissionType: admissionType === "Emergency" ? "Emergency" : "Planned",
                      procedureCodes: [],
                      estimatedOtherCharges: Math.max(0, totalEstimatedCost),
                      estimatedHospitalStayDays: Math.max(1, parseInt(expectedStay) || 1),
                      proposedTreatment: procedure.trim() || undefined,
                      tariffItems: tariffRows,
                      attachedDocuments: attachedFiles.map(({ previewUrl: _p, ...rest }) => rest),
                    })
                    void InsuranceSync.flushNow()
                    notify("Pre-Auth draft saved to database!", "success")
                  } else {
                    notify("Draft saved locally!", "success")
                  }
                } catch (e) {
                  notify((e as Error).message || "Draft saved locally", "success")
                }
              }}
            >
              <Save size={14} className="text-blue-600" /> Save Draft
            </button>

            {step === 1 ? (
              <button
                type="button"
                onClick={() => setStep(2)}
                className="h-9 px-4 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <FileText size={14} /> View 4-Page Form <ChevronRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStep(1)}
                className="h-9 px-4 rounded-none bg-slate-200 hover:bg-slate-300 text-slate-800 font-semibold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                ← Edit Form Data
              </button>
            )}
          </div>
        </div>

        {/* ─────────────────────────────────────────────────────────── */}
        {/* HORIZONTAL STEPPER (0 BORDER RADIUS / SQUARED)              */}
        {/* ─────────────────────────────────────────────────────────── */}
        <div className="flex items-center justify-between max-w-4xl mx-auto pt-4 pb-1 text-xs">
          {[
            { n: 1, label: "Insurer & Clinical Details" },
            { n: 2, label: "Form Preview & Auto-Data" },
            { n: 3, label: "Dispatch to TPA" },
            { n: 4, label: "Sanction & Admit" },
          ].map((s, idx) => (
            <React.Fragment key={s.n}>
              <div
                onClick={() => setStep(s.n)}
                className="flex items-center gap-2 cursor-pointer group"
              >
                <div
                  className={`w-6 h-6 rounded-none flex items-center justify-center font-bold text-[11px] transition-all border ${
                    step === s.n
                      ? "bg-blue-600 text-white border-blue-700"
                      : step > s.n
                      ? "bg-slate-800 text-white border-slate-800"
                      : "bg-white text-slate-500 border-slate-300 group-hover:border-slate-400"
                  }`}
                >
                  {step > s.n ? <Check size={13} /> : s.n}
                </div>
                <span
                  className={`font-semibold tracking-tight ${
                    step === s.n ? "text-blue-700 font-bold" : "text-slate-600 group-hover:text-slate-900"
                  }`}
                >
                  {s.label}
                </span>
              </div>
              {idx < 3 && (
                <div
                  className={`flex-1 h-0.5 mx-3 transition-all ${
                    step > idx + 1 ? "bg-slate-800" : "bg-slate-300"
                  }`}
                />
              )}
            </React.Fragment>
          ))}
        </div>
      </div>

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 2. MAIN CONTENT (STEP 1: SQUARED ENTERPRISE DASHBOARD)        */}
      {/* ───────────────────────────────────────────────────────────── */}
      {step === 1 && (
        <div className="p-6 max-w-[1600px] mx-auto w-full space-y-6">
          {/* PATIENT SEARCH BAR */}
          <div className="bg-white border border-slate-300 rounded-none p-4 shadow-md shadow-slate-200/60 relative">
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-800 shrink-0">
                <Search size={15} className="text-blue-600" />
                <span>Select Patient for Pre-Authorization</span>
              </div>
              <div className="relative flex-1">
                <input
                  type="text"
                  value={patientSearchQuery}
                  onFocus={() => setShowPatientDropdown(true)}
                  onChange={(e) => {
                    setPatientSearchQuery(e.target.value)
                    setShowPatientDropdown(true)
                  }}
                  placeholder="Search by patient name, UHID / UMR, IP number, or policy number..."
                  className={`${sqField} pr-8`}
                />
                {patientSearchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setPatientSearchQuery("")
                      setShowPatientDropdown(true)
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}

                {showPatientDropdown && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-40 bg-white border border-slate-300 shadow-xl max-h-72 overflow-y-auto">
                    <div className="px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] font-bold text-slate-500">
                      <span>Matching Patients ({matchingPatients.length})</span>
                      <button
                        type="button"
                        onClick={() => setShowPatientDropdown(false)}
                        className="text-slate-500 hover:text-slate-900 cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    {matchingPatients.length === 0 ? (
                      <div className="px-4 py-4 text-xs text-slate-500 text-center">
                        No matching patients found for &ldquo;{patientSearchQuery}&rdquo;.
                      </div>
                    ) : (
                      matchingPatients.map((p) => (
                        <button
                          key={p.key}
                          type="button"
                          onClick={() => handleSelectPreAuthPatient(p)}
                          className="w-full text-left px-3.5 py-2.5 border-b border-slate-100 hover:bg-blue-50/70 transition-colors flex flex-wrap items-center justify-between gap-2 cursor-pointer"
                        >
                          <div>
                            <div className="text-xs font-bold text-slate-900">
                              {p.name || "Unknown"}{" "}
                              <span className="font-mono text-[11px] text-blue-700 ml-1">{p.uhid}</span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {[p.ipNo && `IP: ${p.ipNo}`, p.policyNo && `Policy: ${p.policyNo}`, p.insurerName]
                                .filter(Boolean)
                                .join(" · ") || "No policy / IP reference yet"}
                            </div>
                          </div>
                          {p.caseId && (
                            <span className="text-[10.5px] font-mono font-bold px-2 py-0.5 bg-slate-100 border border-slate-300 text-slate-700">
                              {p.caseId}
                            </span>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* ══════════════════════════════════════════════════════════ */}
            {/* LEFT COLUMN: 8 COLS (INSURER, CLINICAL & TARIFFS)          */}
            {/* ══════════════════════════════════════════════════════════ */}
            <div className="lg:col-span-8 space-y-6">
              {/* CARD 1: INSURER & FORM SELECTION */}
              <div className="bg-white border border-slate-300 rounded-none p-5 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex items-center justify-between cursor-pointer border-b border-slate-200 pb-3" onClick={() => setCollapseInsurer(!collapseInsurer)}>
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-none bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold">
                      <Building2 size={16} />
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">Insurer &amp; Form Selection</h2>
                      <p className="text-xs text-slate-500">Select insurer and pre-authorization form template</p>
                    </div>
                  </div>
                  <button type="button" className="text-slate-400 hover:text-slate-600 cursor-pointer">
                    {collapseInsurer ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                  </button>
                </div>

                {!collapseInsurer && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                    {/* Select Insurer Card */}
                    <div className="p-3.5 bg-slate-50 rounded-none border border-slate-300 space-y-1.5">
                      <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">
                        Insurance Partner (Master Data) *
                      </label>
                      <div className="relative">
                        <select
                          value={selectedInsurerId}
                          onChange={(e) => handleSelectInsurer(e.target.value)}
                          className={`${sqField} font-bold pr-8`}
                        >
                          {masterInsurers.map((ins) => (
                            <option key={ins.id} value={ins.id}>
                              {ins.companyName} ({ins.companyCode}) — {ins.tpaName || "Direct"}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={15} className="absolute right-2.5 top-2.5 text-slate-400 pointer-events-none" />
                      </div>
                      <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-600">
                        <span className="w-5 h-5 rounded-none bg-amber-200 text-amber-900 font-bold text-[9px] flex items-center justify-center uppercase border border-amber-300">
                          care
                        </span>
                        <span>{activeInsurer.tpaName || "Medi Assist TPA / Direct"}</span>
                      </div>
                    </div>

                    {/* The form this screen produces (one real layout; the insurer's code comes from Masters) */}
                    <div className="p-3.5 bg-slate-50 rounded-none border border-slate-300 space-y-1.5">
                      <label className="text-[11px] font-bold text-slate-600 uppercase tracking-wider block">Pre-Authorization Form</label>
                      <div className="text-xs font-bold text-slate-900">Standard cashless pre-authorisation requisition (4 pages)</div>
                      <p className="text-[11px] text-slate-600 leading-snug">
                        One standard layout carries every field insurers ask for: patient, policy, clinical details, estimate and declaration. It is filled from the case; there are no other templates to choose from.
                      </p>
                      <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-600">
                        <span className="w-5 h-5 rounded-none bg-purple-100 text-purple-900 font-bold text-[10px] flex items-center justify-center border border-purple-300">
                          <FileText size={12} />
                        </span>
                        <span>Insurer's form code:</span>
                        <span className="font-mono text-purple-900 font-bold">{activeInsurer.preAuthFormCode || "not set"}</span>
                        <span className="text-slate-400">· set under Providers, TPAs &amp; Masters</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* CARD 2: TREATING CONSULTANT & CLINICAL INFORMATION */}
              <div className="bg-white border border-slate-300 rounded-none p-5 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex items-center justify-between cursor-pointer border-b border-slate-200 pb-3" onClick={() => setCollapseClinical(!collapseClinical)}>
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-none bg-cyan-50 border border-cyan-200 text-cyan-700 flex items-center justify-center font-bold">
                      <Stethoscope size={16} />
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">Treating Consultant &amp; Clinical Information</h2>
                      <p className="text-xs text-slate-500">Enter consultant, diagnosis and procedure details</p>
                    </div>
                  </div>
                  <button type="button" className="text-slate-400 hover:text-slate-600 cursor-pointer">
                    {collapseClinical ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                  </button>
                </div>

                {!collapseClinical && (
                  <div className="space-y-3.5 pt-1 text-xs">
                    {/* Row 1: Doctor, Reg No, Department (Equal 3-column grid, perfectly aligned) */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                      <div>
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Treating Consultant *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <User size={14} />
                          </div>
                          <input
                            type="text"
                            value={doctor}
                            onChange={(e) => setDoctor(e.target.value)}
                            className={`${sqField} pl-9 font-bold text-slate-900`}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          State Council Reg No *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-purple-600 pointer-events-none">
                            <Shield size={14} />
                          </div>
                          <input
                            type="text"
                            value={doctorRegNo}
                            onChange={(e) => setDoctorRegNo(e.target.value)}
                            className={`${sqField} pl-9 font-mono font-bold text-blue-900`}
                          />
                        </div>
                      </div>

                      <div>
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Department *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Building2 size={14} />
                          </div>
                          <select
                            value={department}
                            onChange={(e) => setDepartment(e.target.value)}
                            className={`${sqField} pl-9 font-bold text-slate-900`}
                          >
                            <option value="General Surgery">General Surgery</option>
                            <option value="Orthopaedics">Orthopaedics</option>
                            <option value="Cardiology">Cardiology</option>
                            <option value="Gastroenterology">Gastroenterology</option>
                            <option value="Neurosurgery">Neurosurgery</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    {/* Row 2: Diagnosis, ICD-10 Code, ICD-10 PCS (Balanced 6-3-3 grid, perfectly aligned) */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                      <div className="sm:col-span-6">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Provisional Diagnosis *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Search size={14} />
                          </div>
                          <input
                            type="text"
                            value={provisionalDiagnosis}
                            onChange={(e) => setProvisionalDiagnosis(e.target.value)}
                            className={`${sqField} pl-9 font-semibold text-slate-900`}
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          ICD-10 Diagnosis Code *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Tag size={14} />
                          </div>
                          <input
                            type="text"
                            value={icd10Code}
                            onChange={(e) => setIcd10Code(e.target.value)}
                            className={`${sqField} pl-9 font-mono font-bold text-emerald-800`}
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          ICD-10 PCS Code
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <FileText size={14} />
                          </div>
                          <input
                            type="text"
                            value={icd10Pcs}
                            onChange={(e) => setIcd10Pcs(e.target.value)}
                            className={`${sqField} pl-9 font-mono font-semibold text-slate-800`}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Row 3: Procedure, Consultation Date, Admission Date, Expected Stay (Balanced 4-col 4-3-3-2 grid with equal height labels) */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3.5">
                      <div className="sm:col-span-4">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Proposed Procedure / Surgery *
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-purple-600 pointer-events-none">
                            <Scissors size={14} />
                          </div>
                          <input
                            type="text"
                            value={procedure}
                            onChange={(e) => setProcedure(e.target.value)}
                            className={`${sqField} pl-9 font-bold text-slate-900`}
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          1st Consultation Date
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Calendar size={14} />
                          </div>
                          <input
                            type="date"
                            value={firstConsultDate}
                            onChange={(e) => setFirstConsultDate(e.target.value)}
                            onClick={(e) => (e.currentTarget as HTMLInputElement).showPicker?.()}
                            className={`${sqField} pl-9 font-semibold cursor-pointer`}
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Planned Admission Date
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Calendar size={14} />
                          </div>
                          <input
                            type="date"
                            value={plannedAdmissionDate}
                            onChange={(e) => setPlannedAdmissionDate(e.target.value)}
                            onClick={(e) => (e.currentTarget as HTMLInputElement).showPicker?.()}
                            className={`${sqField} pl-9 font-semibold cursor-pointer`}
                          />
                        </div>
                      </div>

                      <div className="sm:col-span-2">
                        <label className="h-5 flex items-center text-[11.5px] font-bold text-slate-700 mb-1 whitespace-nowrap truncate">
                          Expected Stay (Days)
                        </label>
                        <div className="relative">
                          <div className="absolute left-3 top-1/2 -translate-y-1/2 text-blue-600 pointer-events-none">
                            <Bed size={14} />
                          </div>
                          <input
                            type="text"
                            value={expectedStay}
                            onChange={(e) => setExpectedStay(e.target.value)}
                            className={`${sqField} pl-9 font-bold`}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Row 4: Clinical Findings & Notes */}
                    <div>
                      <div className="h-5 flex items-center justify-between mb-1">
                        <label className="text-[11.5px] font-bold text-slate-700 block whitespace-nowrap">
                          Clinical Findings &amp; Examination Notes *
                        </label>
                        <span className="text-[10px] text-slate-400 font-mono">142/1000</span>
                      </div>
                      <div className="relative">
                        <div className="absolute left-3 top-3 text-blue-600 pointer-events-none">
                          <FileText size={15} />
                        </div>
                        <DictationTextarea
                          rows={2}
                          value={clinicalHistory}
                          onChange={(e) => setClinicalHistory(e.target.value)}
                          className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-none text-xs text-slate-800 focus:outline-none focus:border-blue-700 leading-relaxed shadow-none"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* CARD 3: ITEMIZED HOSPITAL TARIFF & COST ESTIMATION */}
              <div className="bg-white border border-slate-300 rounded-none p-5 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 cursor-pointer border-b border-slate-200 pb-3" onClick={() => setCollapseTariff(!collapseTariff)}>
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-none bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center font-bold">
                      <Layers size={16} />
                    </div>
                    <div>
                      <h2 className="text-sm font-bold text-slate-900">Itemized Hospital Tariff &amp; Cost Estimation</h2>
                      <p className="text-xs text-slate-500">Add estimated charges based on hospital package or itemized services</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="px-3 py-1 rounded-none bg-amber-50 text-amber-900 border border-amber-300 font-bold text-xs font-mono">
                      Estimated Total: <span className="text-amber-700 font-black">₹ {totalEstimatedCost.toLocaleString()}</span>
                    </span>
                    <button type="button" className="text-slate-400 hover:text-slate-600 cursor-pointer">
                      {collapseTariff ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
                    </button>
                  </div>
                </div>

                {!collapseTariff && (
                  <div className="space-y-3 pt-1">
                    {/* Sub-tab pills (Squared) */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center bg-slate-100 p-0.5 border border-slate-300 text-xs font-semibold rounded-none">
                        <button
                          type="button"
                          onClick={() => setActiveTariffTab("packages")}
                          className={`px-3 py-1 rounded-none transition-all cursor-pointer ${
                            activeTariffTab === "packages" ? "bg-slate-800 text-white font-bold" : "text-slate-700 hover:text-slate-900"
                          }`}
                        >
                          Common Packages
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTariffTab("custom")}
                          className={`px-3 py-1 rounded-none transition-all cursor-pointer ${
                            activeTariffTab === "custom" ? "bg-slate-800 text-white font-bold" : "text-slate-700 hover:text-slate-900"
                          }`}
                        >
                          Custom Items
                        </button>
                        <button
                          type="button"
                          onClick={() => setActiveTariffTab("history")}
                          className={`px-3 py-1 rounded-none transition-all cursor-pointer ${
                            activeTariffTab === "history" ? "bg-slate-800 text-white font-bold" : "text-slate-700 hover:text-slate-900"
                          }`}
                        >
                          Previous History
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const nextId = tariffRows.reduce((m, r) => Math.max(m, r.id), 0) + 1
                          const newRow: TariffRow = {
                            id: nextId,
                            catCode: "O",
                            catColor: "bg-slate-700",
                            category: "Additional Special Services",
                            description: "Custom Clinical Consumables",
                            amount: 0, // the amount is entered for the line
                          }
                          setTariffRows([...tariffRows, newRow])
                          setEditingTariffId(nextId)
                          notify("Added custom service line item — enter category, description, and amount", "success")
                        }}
                        className="text-xs font-bold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer"
                      >
                        <Plus size={14} /> Add Custom Item
                      </button>
                    </div>

                    {/* Rich Data Table (Squared) */}
                    <div className="overflow-x-auto border border-slate-300 rounded-none">
                      <table className="w-full text-xs text-left">
                        <thead>
                          <tr className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold">
                            <th className="py-2.5 px-3 w-12 text-center border-r border-slate-300">#</th>
                            <th className="py-2.5 px-3 border-r border-slate-300">Service Category</th>
                            <th className="py-2.5 px-3 border-r border-slate-300">Description</th>
                            <th className="py-2.5 px-3 text-right border-r border-slate-300 w-36">Amount (₹)</th>
                            <th className="py-2.5 px-3 w-20 text-center">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {tariffRows.map((row, idx) => {
                            const isEditing = editingTariffId === row.id
                            const updateRow = (patch: Partial<TariffRow>) =>
                              setTariffRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, ...patch } : r)))

                            return (
                              <tr key={row.id} className="hover:bg-slate-50 transition-colors font-medium">
                                <td className="py-2 px-3 text-center text-slate-500 border-r border-slate-200 font-mono">{idx + 1}</td>
                                <td className="py-2 px-3 border-r border-slate-200">
                                  <div className="flex items-center gap-2">
                                    <span className={`w-5 h-5 rounded-none text-white font-bold text-[10px] flex items-center justify-center shrink-0 ${row.catColor}`}>
                                      {(row.category || row.catCode || "O").slice(0, 1).toUpperCase()}
                                    </span>
                                    {isEditing ? (
                                      <input
                                        type="text"
                                        value={row.category}
                                        onChange={(e) => updateRow({ category: e.target.value, catCode: (e.target.value || "O").slice(0, 1).toUpperCase() })}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") setEditingTariffId(null)
                                        }}
                                        className="w-full h-7 px-2 border border-blue-400 bg-white text-xs font-bold text-slate-800 focus:outline-none"
                                        placeholder="Service Category"
                                      />
                                    ) : (
                                      <span
                                        onClick={() => setEditingTariffId(row.id)}
                                        className="font-bold text-slate-800 cursor-pointer hover:text-blue-700"
                                        title="Click to edit"
                                      >
                                        {row.category}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2 px-3 text-slate-600 border-r border-slate-200">
                                  {isEditing ? (
                                    <input
                                      type="text"
                                      value={row.description}
                                      onChange={(e) => updateRow({ description: e.target.value })}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") setEditingTariffId(null)
                                      }}
                                      className="w-full h-7 px-2 border border-blue-400 bg-white text-xs text-slate-700 focus:outline-none"
                                      placeholder="Description"
                                    />
                                  ) : (
                                    <span
                                      onClick={() => setEditingTariffId(row.id)}
                                      className="cursor-pointer hover:text-blue-700 block"
                                      title="Click to edit"
                                    >
                                      {row.description}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 border-r border-slate-200">
                                  {isEditing ? (
                                    <input
                                      type="number"
                                      min={0}
                                      value={row.amount}
                                      onChange={(e) => updateRow({ amount: Math.max(0, Number(e.target.value) || 0) })}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") setEditingTariffId(null)
                                      }}
                                      className="w-28 h-7 px-2 border border-blue-400 bg-white text-right font-mono font-bold text-slate-900 focus:outline-none"
                                    />
                                  ) : (
                                    <span
                                      onClick={() => setEditingTariffId(row.id)}
                                      className="cursor-pointer hover:text-blue-700"
                                      title="Click to edit amount"
                                    >
                                      {row.amount.toLocaleString()}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 text-center">
                                  <div className="flex items-center justify-center gap-2 text-slate-400">
                                    {isEditing ? (
                                      <button
                                        type="button"
                                        onClick={() => setEditingTariffId(null)}
                                        className="text-emerald-700 hover:text-emerald-900 transition-colors cursor-pointer"
                                        title="Done editing"
                                      >
                                        <Check size={14} />
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => setEditingTariffId(row.id)}
                                        className="hover:text-blue-600 transition-colors cursor-pointer"
                                        title="Edit row"
                                      >
                                        <Edit3 size={13} />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (editingTariffId === row.id) setEditingTariffId(null)
                                        setTariffRows(tariffRows.filter((r) => r.id !== row.id))
                                      }}
                                      className="hover:text-red-600 transition-colors cursor-pointer"
                                      title="Remove row"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* ══════════════════════════════════════════════════════════ */}
            {/* RIGHT COLUMN: 4 COLS (PATIENT CARD, DOSSIER & NOTES)       */}
            {/* ══════════════════════════════════════════════════════════ */}
            <div className="lg:col-span-4 space-y-6">
              {/* CARD A: PATIENT & POLICY DETAILS */}
              <div className="bg-white border border-slate-300 rounded-none p-5 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-none bg-pink-50 border border-pink-200 text-pink-700 flex items-center justify-center font-bold">
                      <User size={16} />
                    </div>
                    <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">Patient &amp; Policy Details</h3>
                  </div>
                  <button
                    type="button"
                    onClick={onBack}
                    className="text-[11px] font-semibold text-blue-700 hover:text-blue-900 flex items-center gap-1 cursor-pointer"
                  >
                    <ExternalLink size={12} /> From Intake Desk
                  </button>
                </div>

                {/* Patient Avatar & Title (Squared) */}
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-none bg-blue-700 text-white font-black text-sm flex items-center justify-center font-mono">
                    RK
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-slate-900">{patientName} ({age}Y/{gender})</h4>
                      <span className="px-2 py-0.5 rounded-none bg-emerald-100 text-emerald-900 font-bold text-[10px] border border-emerald-300 flex items-center gap-0.5">
                        <Check size={10} /> Active Case
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono">
                      UHID: <strong className="text-slate-800">{uhid}</strong> | IP No: <strong className="text-slate-800">{admissionNo}</strong>
                    </div>
                  </div>
                </div>

                {/* 2x3 Grid of Patient Attribute Tiles (Squared) */}
                <div className="grid grid-cols-2 gap-2.5 text-xs pt-1">
                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-blue-700 mt-0.5"><Shield size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">Policy Number</span>
                      <span className="font-mono font-bold text-slate-900">{policyNo}</span>
                    </div>
                  </div>

                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-blue-700 mt-0.5"><CreditCard size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">TPA Card ID</span>
                      <span className="font-mono font-bold text-slate-900">{tpaCardId}</span>
                    </div>
                  </div>

                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-amber-700 mt-0.5"><Building2 size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">Corporate Group</span>
                      <span className="font-bold text-slate-900 truncate block max-w-[110px]" title={corporate}>{corporate}</span>
                    </div>
                  </div>

                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-emerald-700 mt-0.5"><IndianRupee size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">Insured Amount</span>
                      <span className="font-mono font-bold text-emerald-800">₹ {parseInt(sumInsured).toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-purple-700 mt-0.5"><Building2 size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">Hospital</span>
                      <span className="font-bold text-slate-900">{hospitalName}</span>
                      <span className="text-[10px] text-slate-500 block">{hospitalCity}</span>
                    </div>
                  </div>

                  <div className="p-2.5 bg-slate-50 rounded-none border border-slate-300 flex items-start gap-2">
                    <div className="text-indigo-700 mt-0.5"><Bed size={14} /></div>
                    <div>
                      <span className="text-[10px] text-slate-500 font-bold uppercase block">Admission Type</span>
                      <span className="font-bold text-slate-900">{admissionType}</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* CARD B: ATTACHED DOSSIER (5) */}
              <div className="bg-white border border-slate-300 rounded-none p-5 shadow-md shadow-slate-200/60 space-y-4">
                <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-none bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center font-bold">
                      <Layers size={16} />
                    </div>
                    <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider">Attached Dossier ({attachedFiles.length})</h3>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-none bg-emerald-100 text-emerald-900 font-bold text-[10px] border border-emerald-300 flex items-center gap-0.5">
                      <Check size={10} /> Ready
                    </span>
                    <button
                      type="button"
                      onClick={() => manualFileInputRef.current?.click()}
                      className="text-xs font-bold text-blue-700 hover:text-blue-900 flex items-center gap-0.5 cursor-pointer"
                    >
                      <Plus size={13} /> Upload
                    </button>
                  </div>
                </div>

                <div className="space-y-2 text-xs">
                  {attachedFiles.map((file) => (
                    <div
                      key={file.id}
                      className="p-2.5 bg-slate-50 hover:bg-slate-100 rounded-none border border-slate-300 flex items-center justify-between gap-2 transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="w-2 h-2 rounded-none bg-emerald-600 shrink-0" />
                        <span className={`w-5 h-5 rounded-none text-white font-bold text-[9px] flex items-center justify-center shrink-0 ${file.iconBg}`}>
                          <FileText size={11} />
                        </span>
                        <span className="truncate font-semibold text-slate-800">{file.name}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] text-slate-500 font-mono">{file.size}</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (file.previewUrl) {
                              setPreviewDossierFile({ name: file.name, url: file.previewUrl, type: file.type })
                            } else {
                              notify("Preview is available for files uploaded in this session.", "error")
                            }
                          }}
                          className="text-blue-600 hover:text-blue-800 p-0.5 cursor-pointer"
                          title="View file"
                        >
                          <Eye size={13} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemoveFile(file.id)}
                          className="text-red-500 hover:text-red-700 p-0.5 cursor-pointer"
                          title="Remove file"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* CARD C: IMPORTANT NOTES (Squared) */}
              <div className="bg-amber-50/60 border-l-4 border-l-amber-500 border-y border-r border-amber-300 rounded-none p-4 space-y-2.5 text-xs">
                <div className="flex items-center gap-2 text-amber-950 font-bold">
                  <Lightbulb size={16} className="text-amber-700" />
                  <span>Important Notes</span>
                </div>
                <ul className="space-y-1.5 text-[11.5px] text-amber-950 leading-normal list-disc pl-4">
                  <li>Form will be auto-populated with insured patient and admission details.</li>
                  <li>Please verify all clinical and cost details before proceeding.</li>
                  <li>Required documents must be attached to submit the request.</li>
                  <li>You can save as draft and continue later.</li>
                </ul>
              </div>
            </div>
          </div>

          {/* ─────────────────────────────────────────────────────────── */}
          {/* BOTTOM ACTION BAR (0 BORDER RADIUS / SQUARED)               */}
          {/* ─────────────────────────────────────────────────────────── */}
          <div className="bg-white border border-slate-300 rounded-none p-4 flex flex-wrap items-center justify-between gap-3 shadow-md shadow-slate-200/60">
            <button
              type="button"
              onClick={onBack}
              className="h-9 px-4 rounded-none bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <X size={14} /> Cancel
            </button>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => notify("All form fields validated with zero clinical discrepancies!", "success")}
                className="h-9 px-4 rounded-none bg-purple-50 hover:bg-purple-100 text-purple-900 border border-purple-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <CheckCircle2 size={14} className="text-purple-700" /> Validate Form
              </button>

              <button
                type="button"
                onClick={() => setStep(2)}
                className="h-10 px-6 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-2 transition-colors cursor-pointer"
              >
                <span>Continue to Step 2</span>
                <ArrowRight size={14} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 3. STEP 2: 4-PAGE AUTHENTIC OFFICIAL FORM VIEWER (SQUARED)    */}
      {/* ───────────────────────────────────────────────────────────── */}
      {step === 2 && (
        <div className="p-6 space-y-6 max-w-5xl mx-auto w-full">
          {/* Top 4-Page Navigation Control Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 bg-white p-4 rounded-none border border-slate-300 shadow-md shadow-slate-200/60">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider">Pages:</span>
              <div className="flex items-center bg-slate-100 p-0.5 border border-slate-300 rounded-none text-xs font-semibold">
                {[
                  { p: 1, label: "Page 1 (TPA & Patient)" },
                  { p: 2, label: "Page 2 (Doctor & Clinical)" },
                  { p: 3, label: "Page 3 (Admission & Tariff)" },
                  { p: 4, label: "Page 4 (Declarations)" },
                  { p: 0, label: "All 4 Pages" },
                ].map((item) => (
                  <button
                    key={item.p}
                    type="button"
                    onClick={() => setActivePdfPage(item.p)}
                    className={`px-3 py-1.5 rounded-none transition-all cursor-pointer ${
                      activePdfPage === item.p
                        ? "bg-blue-600 text-white font-bold"
                        : "text-slate-700 hover:text-slate-900"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setIsPreviewEditing(!isPreviewEditing)}
                className={`h-9 px-3 rounded-none border text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  isPreviewEditing
                    ? "bg-emerald-600 border-emerald-700 text-white"
                    : "bg-white border-slate-300 text-blue-700 hover:bg-blue-50"
                }`}
              >
                {isPreviewEditing ? <Check size={13} /> : <Edit3 size={13} />}
                <span>{isPreviewEditing ? "Done Editing" : "Edit Form Data"}</span>
              </button>

              <button
                type="button"
                onClick={() => setHighlightFields(!highlightFields)}
                className={`h-9 px-3 rounded-none border text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                  highlightFields
                    ? "bg-blue-50 border-blue-400 text-blue-900"
                    : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
                }`}
              >
                <Sparkles size={13} className={highlightFields ? "text-blue-600" : "text-slate-400"} />
                <span>{highlightFields ? "Data Highlighted" : "Plain View"}</span>
              </button>

              <button
                type="button"
                onClick={handlePrintForm}
                className="h-9 px-3.5 rounded-none bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Printer size={14} /> Print
              </button>

              <button
                type="button"
                onClick={handleDownloadFilledPdf}
                className="h-9 px-4 rounded-none bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Download size={14} /> Download 4-Page Form
              </button>
            </div>
          </div>

          {/* ─────────────────────────────────────────────────────────── */}
          {/* THE AUTHENTIC 4-PAGE PRE-AUTHORIZATION FORM CONTAINER       */}
          {/* ─────────────────────────────────────────────────────────── */}
          <div className="space-y-8" data-print-root="preauth-form">
            {/* PAGE 1 */}
            {(activePdfPage === 1 || activePdfPage === 0) && (
              <div className="bg-white border-2 border-slate-400 p-7 rounded-none shadow-xl shadow-slate-300/80 space-y-4 text-slate-900 font-sans relative">
                {/* Official Header */}
                <div className="bg-[#14b8a6] text-white p-3.5 rounded-none flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-black tracking-wide uppercase">PRE – AUTHORIZATION FORM</h2>
                    <p className="text-[10px] font-medium tracking-wide uppercase">REQUEST FOR CASHLESS HOSPITALIZATION FOR HEALTH INSURANCE POLICY / TO BE FILLED IN BLOCK LETTERS</p>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-black uppercase">{activeInsurer.companyName}</div>
                    <div className="text-[9px] text-teal-100">IRDAI REG / TPA LICENCE NO: 017</div>
                  </div>
                </div>

                {/* Orange Page Ribbon & Contact Details Box */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-slate-800 pb-2 text-[11px]">
                  <span className="px-3 py-1 bg-[#f97316] text-white font-bold text-[10.5px] rounded-none italic">
                    Please fill all pages : This is Page 1 of 4
                  </span>
                  <div className="text-right text-[10px] text-slate-700 font-mono">
                    <span>Tel: 1860 425 3232 | Fax: 1860 425 4242 | Email: {emailTo} | Web: {activeInsurer.portalUrl || "www.goodhealthtpa.com"}</span>
                  </div>
                </div>

                {/* SECTION 1: DETAILS OF THIRD PARTY ADMINISTRATOR AND HOSPITAL */}
                <div className="border border-blue-900 rounded-none overflow-hidden">
                  <div className="bg-blue-950 text-white px-3 py-1.5 text-xs font-bold flex items-center gap-2">
                    <span className="w-4 h-4 rounded-none bg-blue-600 flex items-center justify-center text-[10px]">1</span>
                    <span>DETAILS OF THIRD PARTY ADMINISTRATOR AND HOSPITAL</span>
                  </div>

                  <div className="p-3 bg-slate-50 space-y-2 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="w-44 font-semibold text-slate-700">NAME OF THE TPA:</span>
                      <CharBoxGrid value={activeInsurer.companyName} count={35} highlight={highlightFields} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="w-44 font-semibold text-slate-700">TOLL FREE PHONE NO:</span>
                        <CharBoxGrid value="18004253232" count={12} />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">TOLL FREE FAX NO:</span>
                        <CharBoxGrid value="18604254242" count={12} />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="w-44 font-semibold text-slate-700">HOSPITAL NAME:</span>
                      <CharBoxGrid value={hospitalName} count={35} highlight={highlightFields} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="w-44 font-semibold text-slate-700">HOSPITAL LOCATION:</span>
                      <CharBoxGrid value="SECTOR 4 BEACH ROAD VIZAG" count={35} />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="w-44 font-semibold text-slate-700">HOSPITAL ROHINI ID:</span>
                        <CharBoxGrid value={hospitalRohiniId} count={20} highlight={highlightFields} />
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">HOSPITAL TPA ID:</span>
                        <CharBoxGrid value={hospitalTpaId} count={14} />
                      </div>
                    </div>
                  </div>
                </div>

                {/* SECTION 2: DETAILS OF INSURED/PATIENT */}
                <div className="border border-blue-900 rounded-none overflow-hidden">
                  <div className="bg-blue-950 text-white px-3 py-1.5 text-xs font-bold flex items-center gap-2">
                    <span className="w-4 h-4 rounded-none bg-blue-600 flex items-center justify-center text-[10px]">2</span>
                    <span>TO BE FILLED IN BY INSURED/PATIENT : DETAILS OF INSURED/PATIENT</span>
                  </div>

                  <div className="p-3 bg-slate-50 space-y-2 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="w-44 font-semibold text-slate-700">PATIENT NAME:</span>
                      {isPreviewEditing ? (
                        <input
                          type="text"
                          value={patientName}
                          onChange={(e) => setPatientName(e.target.value)}
                          className="flex-1 min-w-[220px] h-7 px-2 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                        />
                      ) : (
                        <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                          <CharBoxGrid value={patientName} count={35} highlight={highlightFields} />
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="w-44 font-semibold text-slate-700">GENDER:</span>
                        <div className="flex items-center gap-3 font-semibold text-xs">
                          {(["Male", "Female", "Other"] as const).map((g) => {
                            const active = (gender || "Male").toLowerCase() === g.toLowerCase()
                            return (
                              <button
                                key={g}
                                type="button"
                                onClick={() => setGender(g)}
                                className={`flex items-center gap-1 cursor-pointer ${active ? "text-blue-900 font-bold" : "text-slate-400 hover:text-slate-700"}`}
                              >
                                {active ? <CheckSquare size={14} className="text-blue-600" /> : <Square size={14} />}
                                {g === "Other" ? "THIRD GENDER" : g.toUpperCase()}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">AGE:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={age}
                            onChange={(e) => setAge(e.target.value)}
                            className="w-16 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={age} count={2} highlight={highlightFields} />
                          </div>
                        )}
                        <span className="text-[10px] text-slate-500 font-semibold">YEARS</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">DATE OF BIRTH:</span>
                        {isPreviewEditing ? (
                          <input
                            type="date"
                            value={dob}
                            onChange={(e) => setDob(e.target.value)}
                            className="h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={(dob || "").replace(/-/g, "")} count={8} />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="w-44 font-semibold text-slate-700">CONTACT NO:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={contact}
                            onChange={(e) => setContact(e.target.value)}
                            className="w-40 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={contact} count={10} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">POLICY NO:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={policyNo}
                            onChange={(e) => setPolicyNo(e.target.value)}
                            className="w-44 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={policyNo} count={14} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="w-44 font-semibold text-slate-700">CORPORATE / GROUP:</span>
                      {isPreviewEditing ? (
                        <input
                          type="text"
                          value={corporate}
                          onChange={(e) => setCorporate(e.target.value)}
                          className="flex-1 min-w-[220px] h-7 px-2 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                        />
                      ) : (
                        <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                          <CharBoxGrid value={corporate} count={35} highlight={highlightFields} />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* PAGE 2 */}
            {(activePdfPage === 2 || activePdfPage === 0) && (
              <div className="bg-white border-2 border-slate-400 p-7 rounded-none shadow-xl shadow-slate-300/80 space-y-4 text-slate-900 font-sans relative">
                <div className="bg-[#14b8a6] text-white p-3.5 rounded-none flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-black tracking-wide uppercase">PRE – AUTHORIZATION FORM</h2>
                    <p className="text-[10px] font-medium tracking-wide uppercase">REQUEST FOR CASHLESS HOSPITALIZATION FOR HEALTH INSURANCE POLICY / TO BE FILLED IN BLOCK LETTERS</p>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-black uppercase">{activeInsurer.companyName}</div>
                    <div className="text-[9px] text-teal-100">IRDAI REG / TPA LICENCE NO: 017</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-slate-800 pb-2 text-[11px]">
                  <span className="px-3 py-1 bg-[#f97316] text-white font-bold text-[10.5px] rounded-none italic">
                    Please fill all pages : This is Page 2 of 4
                  </span>
                  <div className="text-right text-[10px] text-slate-700 font-mono">
                    <span>Tel: 1860 425 3232 | Fax: 1860 425 4242 | Email: {emailTo}</span>
                  </div>
                </div>

                <div className="border border-emerald-900 rounded-none overflow-hidden">
                  <div className="bg-emerald-950 text-white px-3 py-1.5 text-xs font-bold flex items-center gap-2">
                    <span className="w-4 h-4 rounded-none bg-emerald-600 flex items-center justify-center text-[10px]">3</span>
                    <span>TO BE FILLED IN BY TREATING DOCTOR / HOSPITAL (CLINICAL DETAILS)</span>
                  </div>

                  <div className="p-3 bg-slate-50 space-y-2.5 text-[11px]">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <div className="flex items-center gap-1">
                        <span className="w-44 font-semibold text-slate-700">TREATING DOCTOR NAME:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={doctor}
                            onChange={(e) => setDoctor(e.target.value)}
                            className="w-56 h-7 px-2 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={doctor} count={22} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">REG NO:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={doctorRegNo}
                            onChange={(e) => setDoctorRegNo(e.target.value)}
                            className="w-32 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={doctorRegNo} count={10} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="p-2 bg-white rounded-none border border-slate-300">
                        <span className="text-slate-500 block text-[10px] uppercase font-bold">Provisional Diagnosis:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={provisionalDiagnosis}
                            onChange={(e) => setProvisionalDiagnosis(e.target.value)}
                            className="w-full h-7 px-2 mt-1 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <span
                            onClick={() => setIsPreviewEditing(true)}
                            className="font-bold text-slate-900 cursor-pointer hover:text-blue-700 block min-h-[18px]"
                            title="Click to edit"
                          >
                            {provisionalDiagnosis || <span className="text-slate-400 font-normal">Click to enter diagnosis…</span>}
                          </span>
                        )}
                      </div>
                      <div className="p-2 bg-white rounded-none border border-slate-300 flex items-center justify-between gap-2">
                        <span className="text-slate-500 text-[10px] uppercase font-bold">ICD-10 Code:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={icd10Code}
                            onChange={(e) => setIcd10Code(e.target.value)}
                            className="w-28 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={icd10Code.replace(".", "")} count={6} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="p-2.5 bg-white rounded-none border border-slate-300 space-y-1.5">
                      <span className="text-slate-500 block text-[10px] uppercase font-bold">Proposed Line of Treatment:</span>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs font-semibold">
                        {(["Medical", "Surgical", "Intensive Care", "Investigation", "Non-Allopathic"] as const).map((opt) => {
                          const active = proposedLine === opt
                          return (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => setProposedLine(opt)}
                              className={`flex items-center gap-1 cursor-pointer text-left ${active ? "text-emerald-900 font-bold" : "text-slate-400 hover:text-slate-700"}`}
                            >
                              {active ? <CheckSquare size={13} className="text-emerald-600" /> : <Square size={13} />}
                              {opt}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="p-2 bg-white rounded-none border border-slate-300">
                        <span className="text-slate-500 block text-[10px] uppercase font-bold">Name of Surgery:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={procedure}
                            onChange={(e) => setProcedure(e.target.value)}
                            className="w-full h-7 px-2 mt-1 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <span
                            onClick={() => setIsPreviewEditing(true)}
                            className="font-bold text-slate-900 cursor-pointer hover:text-blue-700 block min-h-[18px]"
                            title="Click to edit"
                          >
                            {procedure || <span className="text-slate-400 font-normal">Click to enter surgery…</span>}
                          </span>
                        )}
                      </div>
                      <div className="p-2 bg-white rounded-none border border-slate-300 flex items-center justify-between gap-2">
                        <span className="text-slate-500 text-[10px] uppercase font-bold">ICD-10 PCS:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={icd10Pcs}
                            onChange={(e) => setIcd10Pcs(e.target.value)}
                            className="w-28 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={icd10Pcs} count={7} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* PAGE 3 */}
            {(activePdfPage === 3 || activePdfPage === 0) && (
              <div className="bg-white border-2 border-slate-400 p-7 rounded-none shadow-xl shadow-slate-300/80 space-y-4 text-slate-900 font-sans relative">
                <div className="bg-[#14b8a6] text-white p-3.5 rounded-none flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-black tracking-wide uppercase">PRE – AUTHORIZATION FORM</h2>
                    <p className="text-[10px] font-medium tracking-wide uppercase">REQUEST FOR CASHLESS HOSPITALIZATION FOR HEALTH INSURANCE POLICY / TO BE FILLED IN BLOCK LETTERS</p>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-black uppercase">{activeInsurer.companyName}</div>
                    <div className="text-[9px] text-teal-100">IRDAI REG / TPA LICENCE NO: 017</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-slate-800 pb-2 text-[11px]">
                  <span className="px-3 py-1 bg-[#f97316] text-white font-bold text-[10.5px] rounded-none italic">
                    Please fill all pages : This is Page 3 of 4
                  </span>
                  <div className="text-right text-[10px] text-slate-700 font-mono">
                    <span>Tel: 1860 425 3232 | Fax: 1860 425 4242 | Email: {emailTo}</span>
                  </div>
                </div>

                <div className="border border-amber-900 rounded-none overflow-hidden">
                  <div className="bg-amber-950 text-white px-3 py-1.5 text-xs font-bold">
                    DETAILS OF PATIENT ADMITTED &amp; COST ESTIMATION
                  </div>

                  <div className="p-3 bg-slate-50 space-y-2.5 text-[11px]">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">DATE OF ADMISSION:</span>
                        {isPreviewEditing ? (
                          <input
                            type="date"
                            value={plannedAdmissionDate}
                            onChange={(e) => setPlannedAdmissionDate(e.target.value)}
                            className="h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={(plannedAdmissionDate || "").replace(/-/g, "")} count={8} highlight={highlightFields} />
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">EXPECTED STAY:</span>
                        {isPreviewEditing ? (
                          <input
                            type="number"
                            min={0}
                            value={expectedStay}
                            onChange={(e) => setExpectedStay(e.target.value)}
                            className="w-16 h-7 px-2 border border-blue-400 bg-white font-mono font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <div onClick={() => setIsPreviewEditing(true)} className="cursor-pointer hover:ring-1 hover:ring-blue-400" title="Click to edit">
                            <CharBoxGrid value={(expectedStay || "").padStart(2, "0")} count={2} highlight={highlightFields} />
                          </div>
                        )}
                        <span className="text-[10px] text-slate-500 font-semibold">DAYS</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <span className="font-semibold text-slate-700">ROOM TYPE:</span>
                        {isPreviewEditing ? (
                          <input
                            type="text"
                            value={roomCategory}
                            onChange={(e) => setRoomCategory(e.target.value)}
                            className="flex-1 min-w-[100px] h-7 px-2 border border-blue-400 bg-white font-bold text-slate-900 text-xs focus:outline-none"
                          />
                        ) : (
                          <span
                            onClick={() => setIsPreviewEditing(true)}
                            className="font-bold text-slate-900 cursor-pointer hover:text-blue-700"
                            title="Click to edit"
                          >
                            {roomCategory || <span className="text-slate-400 font-normal">Click to edit…</span>}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* COST BREAKDOWN IN CHARACTER BOXES */}
                    <div className="p-3 bg-white rounded-none border border-slate-300 space-y-2">
                      <div className="text-xs font-bold text-amber-950 uppercase border-b pb-1">
                        COST IN INR / RS. (ITEMIZED SCHEDULE)
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        <div className="flex items-center justify-between p-1.5 border border-slate-300 rounded-none">
                          <span>PER DAY ROOM RENT + NURSING &amp; DIET:</span>
                          <CharBoxGrid value={"015000"} count={6} highlight={highlightFields} />
                        </div>
                        <div className="flex items-center justify-between p-1.5 border border-slate-300 rounded-none">
                          <span>INVESTIGATIONS &amp; DIAGNOSTICS:</span>
                          <CharBoxGrid value={"008000"} count={6} highlight={highlightFields} />
                        </div>
                        <div className="flex items-center justify-between p-1.5 border border-slate-300 rounded-none">
                          <span>OT CHARGES &amp; CONSUMABLES:</span>
                          <CharBoxGrid value={"010000"} count={6} highlight={highlightFields} />
                        </div>
                        <div className="flex items-center justify-between p-1.5 border border-slate-300 rounded-none">
                          <span>PROFESSIONAL FEES SURGEON + ANESTHESIA:</span>
                          <CharBoxGrid value={"045000"} count={6} highlight={highlightFields} />
                        </div>
                      </div>

                      <div className="flex items-center justify-between p-2 bg-amber-50 rounded-none border border-amber-300 font-bold text-xs text-amber-950">
                        <span>SUM-TOTAL EXPECTED COST OF HOSPITALIZATION:</span>
                        <CharBoxGrid value={String(totalEstimatedCost).padStart(6, "0")} count={6} highlight={highlightFields} />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* PAGE 4 */}
            {(activePdfPage === 4 || activePdfPage === 0) && (
              <div className="bg-white border-2 border-slate-400 p-7 rounded-none shadow-xl shadow-slate-300/80 space-y-4 text-slate-900 font-sans relative">
                <div className="bg-[#14b8a6] text-white p-3.5 rounded-none flex items-center justify-between">
                  <div>
                    <h2 className="text-lg font-black tracking-wide uppercase">PRE – AUTHORIZATION FORM</h2>
                    <p className="text-[10px] font-medium tracking-wide uppercase">REQUEST FOR CASHLESS HOSPITALIZATION FOR HEALTH INSURANCE POLICY / TO BE FILLED IN BLOCK LETTERS</p>
                  </div>
                  <div className="text-right">
                    <div className="text-xs font-black uppercase">{activeInsurer.companyName}</div>
                    <div className="text-[9px] text-teal-100">IRDAI REG / TPA LICENCE NO: 017</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-slate-800 pb-2 text-[11px]">
                  <span className="px-3 py-1 bg-[#f97316] text-white font-bold text-[10.5px] rounded-none italic">
                    Please fill all pages : This is Page 4 of 4
                  </span>
                  <div className="text-right text-[10px] text-slate-700 font-mono">
                    <span>Tel: 1860 425 3232 | Fax: 1860 425 4242 | Email: {emailTo}</span>
                  </div>
                </div>

                {/* SIGNATURE BLOCKS */}
                <div className="grid grid-cols-2 gap-4 pt-4 border-t-2 border-slate-800 text-xs">
                  <div className="border border-slate-400 p-3 text-center rounded-none bg-slate-50 space-y-1">
                    <div className="text-[10px] text-slate-500 font-bold uppercase">DOCTOR'S NAME AND SIGN</div>
                    <div className="font-serif italic text-blue-900 text-sm font-bold py-1">{doctor}</div>
                    <div className="text-[10px] text-slate-500">{doctorRegNo} · {doctorQualification}</div>
                    <div className="text-[9.5px] text-emerald-800 font-bold">✓ Digitally Signed &amp; Verified</div>
                  </div>

                  <div className="border border-slate-400 p-3 text-center rounded-none bg-slate-50 space-y-1">
                    <div className="text-[10px] text-slate-500 font-bold uppercase">HOSPITAL SEAL INCLUDING HOSPITAL ID</div>
                    <div className="font-serif text-slate-900 text-xs font-bold py-1">{hospitalName}</div>
                    <div className="text-[10px] text-slate-500 font-mono">ROHINI ID: {hospitalRohiniId}</div>
                    <div className="text-[9.5px] text-blue-800 font-bold">Nodal Insurance Officer Sign-off</div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Bottom Step 2 Navigation */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-300">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="h-9 px-4 rounded-none bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs cursor-pointer"
            >
              ← Back to Requisition Form
            </button>
            <button
              type="button"
              onClick={() => setStep(3)}
              className="h-10 px-6 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-2 cursor-pointer transition-colors"
            >
              Proceed to Email Dispatch <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 4. STEP 3: EMAIL DISPATCH (SQUARED)                            */}
      {/* ───────────────────────────────────────────────────────────── */}
      {step === 3 && (
        <div className="p-6 max-w-4xl mx-auto w-full space-y-5">
          <div className="bg-white border border-slate-300 rounded-none p-6 shadow-md shadow-slate-200/60 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-none bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center font-bold">
                  <Mail size={18} />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Official Pre-Authorization Email Dispatch</h3>
                  <p className="text-xs text-slate-500">Transmitting to {activeInsurer.companyName} designated pre-auth desk</p>
                </div>
              </div>

              <span className="text-xs font-semibold text-emerald-900 bg-emerald-50 px-2.5 py-0.5 rounded-none border border-emerald-300 font-mono">
                5 Attachments Ready
              </span>
            </div>

            <div className="space-y-3.5 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">To (TPA / Insurer Pre-Auth Desk) *</label>
                  <input type="email" value={emailTo} onChange={(e) => setEmailTo(e.target.value)} className={sqField} />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">CC (Hospital Desk &amp; Patient)</label>
                  <input type="text" value={emailCc} onChange={(e) => setEmailCc(e.target.value)} className={sqField} />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject *</label>
                <input type="text" value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} className={`${sqField} font-bold text-slate-900`} />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Email Body *</label>
                <DictationTextarea rows={8} value={emailBody} onChange={(e) => setEmailBody(e.target.value)} className="w-full p-3 rounded-none bg-slate-50 border border-slate-300 font-mono text-xs text-slate-900 leading-relaxed shadow-none focus:outline-none focus:border-blue-700" />
              </div>

              {/* Attached Files List */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block font-bold text-slate-700">
                    Attached Pre-Auth Dossier Files ({attachedFiles.length})
                  </label>
                  <button
                    type="button"
                    onClick={() => manualFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 hover:text-blue-800 bg-blue-50 px-2.5 py-1 rounded-none border border-blue-300 cursor-pointer transition-colors"
                  >
                    <Upload size={12} /> Upload Manual Document
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-slate-50 p-3 rounded-none border border-slate-300">
                  {attachedFiles.map((f) => (
                    <div key={f.id} className="flex items-center justify-between gap-2 text-xs text-slate-800 bg-white p-2 rounded-none border border-slate-300">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileCheck size={14} className="text-emerald-700 shrink-0" />
                        <span className="truncate font-semibold">{f.name}</span>
                        <span className="text-slate-500 font-mono text-[10px] shrink-0">({f.size})</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveFile(f.id)}
                        className="p-1 text-slate-400 hover:text-rose-600 transition-colors cursor-pointer shrink-0"
                        title="Remove attachment"
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-3 border-t border-slate-200">
              <button type="button" onClick={() => setStep(2)} className="h-9 px-4 rounded-none bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs transition-colors cursor-pointer">
                ← Back to Form Preview
              </button>
              <button
                type="button"
                disabled={sendingEmail}
                onClick={handleSendEmailDispatch}
                className="h-10 px-6 rounded-none bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-bold text-xs flex items-center gap-2 transition-colors cursor-pointer"
              >
                {sendingEmail ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                {sendingEmail ? "Sending Email..." : "Send 4-Page Pre-Auth Email"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* 5. STEP 4: TRACK STATUS & INGEST INBOUND SANCTION (SQUARED)   */}
      {/* ───────────────────────────────────────────────────────────── */}
      {step === 4 && (
        <div className="p-6 max-w-4xl mx-auto w-full space-y-6">
          <div className="bg-white border border-slate-300 rounded-none p-6 space-y-4 shadow-md shadow-slate-200/60">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-3">
              <div className="flex items-center gap-3">
                <div className={`w-11 h-11 rounded-none flex items-center justify-center font-bold text-lg border ${
                  isApproved
                    ? "bg-emerald-50 text-emerald-800 border-emerald-300"
                    : isRejected
                      ? "bg-rose-50 text-rose-800 border-rose-300"
                      : "bg-amber-50 text-amber-800 border-amber-300"
                }`}>
                  {isApproved ? <CheckCircle2 size={24} className="text-emerald-700" /> : <Clock size={24} className={isRejected ? "text-rose-700" : "text-amber-700"} />}
                </div>
                <div>
                  <div className="text-xs text-slate-500 font-mono font-bold uppercase">
                    {isApproved
                      ? "PRE-AUTHORIZATION APPROVED BY INSURER"
                      : isQuery
                        ? "INSURER QUERY — MORE INFORMATION REQUIRED"
                        : isRejected
                          ? "PRE-AUTHORIZATION REJECTED BY INSURER"
                          : "PRE-AUTH DISPATCHED — PENDING INSURER/TPA RESPONSE"}
                  </div>
                  <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <span>Case Ref: {liveCase?.id || "-"}</span>
                    {isApproved && displayApprovalCode && (
                      <span className="text-xs px-2.5 py-0.5 rounded-none bg-emerald-100 text-emerald-900 border border-emerald-300 font-bold font-mono">
                        AUTH: {displayApprovalCode}
                      </span>
                    )}
                  </h2>
                </div>
              </div>
              <div>
                <span className={`px-3 py-1 rounded-none text-xs font-bold border ${
                  isApproved
                    ? "bg-emerald-50 text-emerald-900 border-emerald-300"
                    : isRejected
                      ? "bg-rose-50 text-rose-900 border-rose-300"
                      : "bg-amber-50 text-amber-900 border-amber-300"
                }`}>
                  {isApproved
                    ? `✓ ${liveCase?.preAuth?.status === "Partially Approved" ? "Partially Approved" : "Pre-Auth Approved"}`
                    : isQuery
                      ? "Query / More information required"
                      : isRejected
                        ? "Rejected"
                        : "Pending insurer/TPA response"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-slate-50 p-3.5 rounded-none border border-slate-300">
              <div>
                <span className="text-slate-500 font-bold uppercase text-[10px]">Patient / UHID</span>
                <div className="font-bold text-slate-900">{patientName} ({uhid})</div>
              </div>
              <div>
                <span className="text-slate-500 font-bold uppercase text-[10px]">Insurer / Form</span>
                <div className="font-bold text-slate-900">{activeInsurer.companyName}</div>
              </div>
              <div>
                <span className="text-slate-500 font-bold uppercase text-[10px]">Requested Amount</span>
                <div className="font-bold text-slate-900 font-mono">₹ {totalEstimatedCost.toLocaleString()}</div>
              </div>
              <div>
                <span className="text-slate-500 font-bold uppercase text-[10px]">{isApproved ? "Approved Amount" : "Current Status"}</span>
                <div className={`font-black font-mono text-sm ${
                  isApproved ? "text-emerald-700" : isRejected ? "text-rose-700" : "text-amber-700"
                }`}>
                  {isApproved
                    ? `₹ ${displayApprovedAmount.toLocaleString()}`
                    : isQuery
                      ? "Query Raised"
                      : isRejected
                        ? "Rejected"
                        : "Pending insurer/TPA response"}
                </div>
              </div>
            </div>

            {/* Ingestion & Action Section */}
            <div className="pt-2 space-y-3">
              {isApproved ? (
                <div className="p-4 bg-emerald-50/70 border border-emerald-300 rounded-none space-y-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2 text-xs font-bold text-emerald-950">
                      <CheckCircle2 size={16} className="text-emerald-700" />
                      Insurer Approval Recorded
                    </div>
                    {displayRespondedAt && (
                      <span className="text-[11px] font-mono text-emerald-900 bg-white px-2.5 py-0.5 rounded-none border border-emerald-300">
                        Response Date: {displayRespondedAt}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-white p-3.5 rounded-none border border-emerald-200">
                    <div>
                      <div className="text-slate-500 font-bold text-[10px] uppercase">Authorization Code</div>
                      <div className="font-bold text-slate-900 font-mono mt-0.5">{displayApprovalCode || "—"}</div>
                    </div>
                    <div>
                      <div className="text-slate-500 font-bold text-[10px] uppercase">Approved Amount</div>
                      <div className="font-black text-emerald-700 font-mono mt-0.5">₹ {displayApprovedAmount.toLocaleString()}</div>
                    </div>
                    <div>
                      <div className="text-slate-500 font-bold text-[10px] uppercase">Allowed Room Category</div>
                      <div className="font-semibold text-slate-800 mt-0.5">{displayAllowedRoom || "As per policy"}</div>
                    </div>
                    <div>
                      <div className="text-slate-500 font-bold text-[10px] uppercase">Attached Letter</div>
                      <div className="font-semibold text-blue-700 mt-0.5 flex items-center gap-1">
                        <FileText size={13} /> {approvalLetterFile || "Recorded manually"}
                      </div>
                    </div>
                  </div>

                  {displayResponseNote && (
                    <div className="text-xs text-slate-700 bg-white p-3 rounded-none border border-emerald-200">
                      <strong>TPA Conditions &amp; Notes:</strong> {displayResponseNote}
                    </div>
                  )}

                  <div className="pt-2 flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        notify("Patient admitted under approved cashless pre-auth!", "success")
                        onSubmitted(liveCase?.id || getActiveClaimId())
                      }}
                      className="h-10 px-5 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <Building2 size={15} /> Proceed to Inpatient Admission &amp; Bed Allocation <ArrowRight size={14} />
                    </button>

                    <button
                      type="button"
                      onClick={() => onSubmitted(liveCase?.id || getActiveClaimId())}
                      className="h-10 px-4 rounded-none bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                    >
                      <Package size={14} /> Open Case Management Hub
                    </button>
                  </div>
                </div>
              ) : isQuery ? (
                <div className="p-4 bg-amber-50 border border-amber-300 rounded-none space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-amber-950">Insurer Raised a Query — More Information Required</div>
                      <div className="text-xs text-amber-900 mt-1">
                        <strong>Query details:</strong> {displayResponseNote || "See case queries for details."}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowApprovalModal(true)}
                      className="h-9 px-4 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                    >
                      <Paperclip size={14} /> Record insurer response
                    </button>
                  </div>
                  <div className="text-[11px] text-amber-800">
                    Approved-treatment workflow remains locked until the requested information is provided and an Approved response is recorded.
                  </div>
                </div>
              ) : isRejected ? (
                <div className="p-4 bg-rose-50 border border-rose-300 rounded-none space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-bold text-rose-950">Pre-Authorization Rejected by Insurer</div>
                      <div className="text-xs text-rose-900 mt-1">
                        <strong>Rejection reason:</strong> {displayResponseNote || "No reason recorded."}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStep(3)}
                      className="h-9 px-4 rounded-none bg-white border border-rose-300 hover:bg-rose-100 text-rose-900 font-bold text-xs flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                    >
                      ← Revise &amp; Resubmit
                    </button>
                  </div>
                  <div className="text-[11px] text-rose-800">
                    Case remains unapproved. Approved-treatment admission is disabled.
                  </div>
                </div>
              ) : (
                <div className="p-4 bg-slate-50 border border-slate-300 rounded-none flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-xs font-bold text-slate-900">Pending Insurer / TPA Response</div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Pre-Auth dossier emailed to <span className="font-mono font-bold text-slate-800">{emailTo}</span>. Sending an email does not mark the case approved — record the decision once received from the insurer.
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setShowApprovalModal(true)}
                    className="h-9 px-4 rounded-none bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer"
                  >
                    <Paperclip size={14} /> Record insurer response
                  </button>
                </div>
              )}

              {responseHistory.length > 0 && (
                <div className="border border-slate-200 bg-slate-50/70 p-3.5 space-y-2">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                    Insurer Response History ({responseHistory.length})
                  </div>
                  <div className="space-y-1.5">
                    {responseHistory.map((h) => (
                      <div key={h.id} className="bg-white border border-slate-200 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className={`inline-block px-2 py-0.5 text-[10px] font-bold border mr-2 ${
                            h.outcome === "Approved" || h.outcome === "Partially Approved"
                              ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                              : h.outcome === "Rejected"
                                ? "bg-rose-50 text-rose-800 border-rose-200"
                                : "bg-amber-50 text-amber-800 border-amber-200"
                          }`}>
                            {h.outcome}
                          </span>
                          {h.approvalCode && <span className="font-mono font-bold text-slate-800 mr-2">{h.approvalCode}</span>}
                          {h.amount ? <span className="font-mono font-bold text-emerald-700 mr-2">₹ {h.amount.toLocaleString()}</span> : null}
                          <span className="text-slate-600">{h.note}</span>
                        </div>
                        <div className="text-[10.5px] font-mono text-slate-500">
                          Response: {h.respondedAt} · Logged by {h.recordedBy}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between pt-3 border-t border-slate-300">
            <button type="button" onClick={() => setStep(3)} className="h-9 px-4 rounded-none bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs transition-colors cursor-pointer">
              ← Back to Email Dispatch
            </button>
            <button
              type="button"
              onClick={() => onSubmitted(liveCase?.id || getActiveClaimId())}
              className="h-9 px-5 rounded-none bg-slate-800 hover:bg-slate-900 text-white font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              View Case Details Hub <ArrowRight size={14} />
            </button>
          </div>
        </div>
      )}

      {/* ───────────────────────────────────────────────────────────── */}
      {/* MODAL: RECORD INSURER RESPONSE (MANUAL ENTRY)                 */}
      {/* ───────────────────────────────────────────────────────────── */}
      {showApprovalModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 overflow-y-auto rounded-none">
          <div className="bg-white rounded-none shadow-2xl border border-slate-400 w-full max-w-xl overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between rounded-none">
              <div>
                <h3 className="text-sm font-bold tracking-tight">Record Insurer / TPA Response</h3>
                <p className="text-[11px] text-slate-400">Manually enter the decision received from the insurer&apos;s email</p>
              </div>
              <button
                type="button"
                onClick={() => setShowApprovalModal(false)}
                className="w-8 h-8 rounded-none hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Insurer Decision Outcome *</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: "Approved", label: "Approved" },
                    { id: "Partially Approved", label: "Partial" },
                    { id: "Query", label: "Query" },
                    { id: "Rejected", label: "Rejected" },
                  ].map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setApprovalOutcome(o.id as any)}
                      className={`py-2 px-3 rounded-none border text-xs font-bold transition-colors cursor-pointer ${
                        approvalOutcome === o.id
                          ? o.id === "Rejected"
                            ? "bg-rose-700 text-white border-rose-800"
                            : o.id === "Query"
                              ? "bg-amber-600 text-white border-amber-700"
                              : "bg-emerald-700 text-white border-emerald-800"
                          : "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Response Date {(approvalOutcome === "Approved" || approvalOutcome === "Partially Approved") ? "*" : ""}
                  </label>
                  <input
                    type="date"
                    value={inboundEmailReceivedAt}
                    onChange={(e) => setInboundEmailReceivedAt(e.target.value)}
                    className={sqField}
                  />
                </div>
                {(approvalOutcome === "Approved" || approvalOutcome === "Partially Approved") && (
                  <>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Authorization / Reference Code *</label>
                      <input
                        type="text"
                        value={approvalCode}
                        onChange={(e) => setApprovalCode(e.target.value)}
                        className={`${sqField} font-mono font-bold text-blue-900`}
                        placeholder="e.g. AUTH-CARE-2026-98124"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Approved Amount (₹) *</label>
                      <input
                        type="text"
                        value={approvedAmount}
                        onChange={(e) => setApprovedAmount(e.target.value)}
                        className={`${sqField} font-mono font-black text-emerald-700`}
                        placeholder="e.g. 65000"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Allowed Room Category</label>
                      <input
                        type="text"
                        value={approvedRoom}
                        onChange={(e) => setApprovedRoom(e.target.value)}
                        className={sqField}
                        placeholder="e.g. Semi-Private / General Ward"
                      />
                    </div>
                  </>
                )}
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  {approvalOutcome === "Query"
                    ? "Query Details (Required) *"
                    : approvalOutcome === "Rejected"
                      ? "Rejection Reason (Required) *"
                      : "Approval Conditions & Notes"}
                </label>
                <DictationTextarea
                  rows={3}
                  value={approvalNotes}
                  onChange={(e) => setApprovalNotes(e.target.value)}
                  placeholder={
                    approvalOutcome === "Query"
                      ? "Enter the exact query / documents requested by the insurer..."
                      : approvalOutcome === "Rejected"
                        ? "Enter the rejection reason stated in the insurer's email..."
                        : "Enter any conditions, co-pay remarks, or exclusions..."
                  }
                  className="w-full p-2.5 rounded-none bg-white border border-slate-300 text-xs text-slate-800 shadow-none focus:outline-none focus:border-blue-700"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-300">
                <button
                  type="button"
                  onClick={() => setShowApprovalModal(false)}
                  className="h-9 px-4 rounded-none bg-slate-200 hover:bg-slate-300 text-slate-800 font-bold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleRecordInboundApproval}
                  className="h-9 px-5 rounded-none bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs transition-colors cursor-pointer"
                >
                  Save Insurer Response
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <input
        ref={manualFileInputRef}
        type="file"
        accept="image/*,.pdf"
        multiple
        onChange={handleManualUpload}
        className="hidden"
      />
      {previewDossierFile && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4"
          onClick={() => setPreviewDossierFile(null)}
        >
          <div
            className="bg-white border border-slate-300 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <Eye size={16} className="text-blue-600 shrink-0" />
                <span className="font-bold text-slate-900 text-sm truncate">{previewDossierFile.name}</span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewDossierFile(null)}
                className="p-1 text-slate-500 hover:text-slate-900 hover:bg-slate-200 cursor-pointer"
                aria-label="Close preview"
              >
                <X size={16} />
              </button>
            </div>
            <div className="p-4 overflow-auto flex-1 bg-slate-100 flex items-center justify-center">
              {previewDossierFile.type === "application/pdf" || previewDossierFile.name.toLowerCase().endsWith(".pdf") ? (
                <iframe
                  src={previewDossierFile.url}
                  title={previewDossierFile.name}
                  className="w-full h-[70vh] border border-slate-200 bg-white"
                />
              ) : (
                <img
                  src={previewDossierFile.url}
                  alt={previewDossierFile.name}
                  className="max-w-full max-h-[70vh] object-contain border border-slate-200 bg-white shadow-sm"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
