import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import DictationInput from "../voice/DictationInput"
import DictationTextarea from "../voice/DictationTextarea"
import InpatientRounds, { ErAssignedVisitItem, matchesDoctorVisit } from "./InpatientRounds"
import { apiFetch } from "../../lib/api"
import { useIpCare } from "../ip/useIpCare"
import { IpCare } from "../../services/ipCare"
import { getOrderableTests } from "../DoctorWorkflow"
import { PriceMaster } from "../../services/priceMaster"
import { DiagnosticTariffDatabase } from "../../services/diagnosticTariffDb"
import { Bed, CalendarClock, ChevronRight, ClipboardList, Droplet, FlaskConical, History, HeartPulse, PanelLeftClose, PanelLeftOpen, Pill, Stethoscope, Users } from "lucide-react"
import toast from "react-hot-toast"
import ConsultationCharges from "./ConsultationCharges"
import DoctorAvailabilityBar from "./DoctorAvailabilityBar"
import { Icon } from "../icons"
import { Btn, StatusBadge } from "../shared"
import ApplyLeaveModal from "../hrms/ApplyLeaveModal"
import { db, DBOPEncounter } from "../../services/db"
import {
  ConsultationDispositionPayload,
  ConsultationRecord,
  DoctorAccount,
  DoctorNotification,
  DoctorPortalDatabase,
  formatBytes,
  getAllDoctorAccounts,
  getDoctorById,
  ParsedLabTest,
  ParsedMedication,
  readPrescriptionFile,
  VisitTimelineEvent,
} from "../../services/doctorPortalDb"
import {
  dispatchableHalves,
  dispatchConsultation,
  DispatchResult,
  DispatchTargets,
} from "../../services/consultationDispatch"
import SafetyTimeline from "./smartrx/SafetyTimeline"
import { listOrderSets, removeOrderSet, saveOrderSet } from "../../services/doctorOrderSets"
import { stockStatusFor, type StockKind } from "../../services/stockStatus"
import { detectInterventions, matchesDrug, snapshotAlerted, type TrackedAlert } from "../../services/interventionTracker"
import { LabOrderDatabase, priceForTest } from "../../services/labOrdersDb"
import { RadiologyWorkflowDb } from "../../services/radiologyWorkflowDb"
import { screenRecords } from "../../lib/reviewRecords"
import { calculateMedicineQuantity, planSupplyLocal } from "../../utils/prescriptionQuantity"
import {
  checkPrescriptionAiStatus,
  splitPrescriptionFile,
  splitPrescriptionText,
  localSplit,
  mergeRefinedLabTests,
  PrescriptionSplit,
} from "../../lib/prescriptionAI"
import { cleanDictation } from "../../services/dictation"
import {
  createLiveVoiceSampler,
  LiveVoiceSampler,
  SpeakerVoiceProfile,
  VoiceStyleTracker,
} from "../../lib/voiceStyleAnalyzer"
import { PharmacyDatabase } from "../../services/pharmacyDb"
import { findMatchingMedicine, matchPrescriptionToInventory } from "../../utils/medicineMatcher"
import {
  buildTurn,
  ConsultationNoteSummary,
  diarizeTranscript,
  parsePastedConsultation,
  formatTranscript,
  setTurnSpeaker,
  Speaker,
  summariseConsultation,
  TranscriptTurn,
  transcribeAudioWithWhisper,
  WHISPER_LANGUAGES,
} from "../../lib/medicalVoiceAI"
import { missingInfo } from "../../lib/missingInfo"
import { buildFacts, effectiveLabel, FACT_STATE, locateTurns, unresolvedSpeakers, type ClinicalFact, type FactReviews, type FactVerdict } from "../../lib/clinicalFactsView"
import ContextReconciliation from "./ContextReconciliation"
import MedicineSupply, { useSupplyPlans } from "./MedicineSupply"
import UnifiedTimeline from "./UnifiedTimeline"
import { authorise, type Authorisation } from "../../lib/orderAuthorisation"
import { effectiveValue, unresolved as unresolvedOf, type ContextResolution, type ContextResolutions } from "../../lib/contextReconcile"
import { allergyView, contextIndicator, readVital, STATUS_LABEL } from "../../lib/dataStatus"
import { contextConflicts, describeReaction } from "../../lib/clinicalFacts"
import { formatElapsed, useLiveClinic } from "../../hooks/useLiveClinic"
import { isRadiologyTest } from "../../utils/testClassifier"
import {
  buildDoctorLiveBoard,
  LONG_WAIT_MINUTES,
} from "../../services/doctorLiveFeed"
import { TONE, gradient } from "./doctorTheme"

/**
 * The per-doctor portal.
 *
 * One doctor signs in and sees only their own patients. For each one they get the
 * context they need before speaking (admit card for a first visit, prior
 * consultations and medication for a revisit), then write ONE prescription sheet
 * -- typed, drawn on the whiteboard, or photographed -- which the AI splits into
 * medicines (-> pharmacy) and investigations (-> reception billing -> laboratory).
 *
 * The split is always reviewed and editable before dispatch: it is a first pass
 * over a doctor's handwriting, not an authority on what the patient receives.
 */

import PrescriptionWhiteboard from "./PrescriptionWhiteboard"
import SmartRxPanel from "./SmartRxPanel"
import FollowUpPanel from "./FollowUpPanel"
import AiCaseReview from "./AiCaseReview"
import SmartRxClinicalReport from "./smartrx/SmartRxClinicalReport"
import GuidelineReference from "./GuidelineReference"
import { useBaselineConditions } from "../../hooks/useBaselineConditions"
import TreatmentOptions from "./TreatmentOptions"
import { useSmartRx, type SmartRxState } from "../../hooks/useSmartRx"
import {
  addAllergy,
  allergyTexts,
  NO_KNOWN_ALLERGY,
  loadAllergies,
  loadOverrides,
  recordIntervention,
  screenSuggestions,
  type SuggestionScreen,
  recordOverride,
  requestClearance,
  removeAllergy,
  unacknowledgedCriticals,
  type Acknowledgements,
  type AllergyEntry,
  type AllergySeverity,
  type PatientDetails,
  type CaseReviewInput,
  type SmartRxAlert,
  type SmartRxPatient,
} from "../../services/smartrx"
import LiveBoard from "./LiveBoard"

/**
 * Four steps, in the order a consultation actually happens.
 *
 * `voice` and `sheet` are deliberately two steps rather than one. What is spoken
 * in the room is history, examination and advice; what is prescribed is written,
 * drawn or handed over on paper. Keeping them apart is not a layout preference
 * -- it is what stops a misheard word in a recording from turning into a
 * dispensed drug.
 */
type PortalTab = "patient" | "voice" | "sheet" | "review" | "timeline"
type SheetMode = "type" | "write" | "upload"

const TABS: {
  key: PortalTab
  stepNum: string
  short: string
  label: string
  hint: string
}[] = [
  {
    key: "patient",
    stepNum: "1",
    short: "Patient",
    label: "Patient History & Vitals",
    hint: "Admit card, vitals and past medical history",
  },
  {
    key: "voice",
    stepNum: "2",
    short: "Consultation",
    label: "Consultation & Notes",
    hint: "Record the conversation, separate the speakers, summarise the note",
  },
  {
    key: "sheet",
    stepNum: "3",
    short: "Prescription",
    label: "Prescription Sheet",
    hint: "Write, draw or upload the prescription -- the only source of orders",
  },
  {
    key: "review",
    stepNum: "4",
    short: "Review",
    label: "Review & Send",
    hint: "Check medicines and investigations before they leave the room",
  },
  {
    key: "timeline",
    stepNum: "5",
    short: "Timeline",
    label: "Unified Timeline",
    hint: "Server-recorded journey events for this visit",
  },
]

/**
 * A prescription the doctor photographed, scanned or picked off disk.
 *
 * `kind` is what separates something the portal can render inline from a PDF or
 * an undecodable file, which gets a file card instead of an `<img>` that would
 * render as a broken image and read as "the upload failed".
 */
interface UploadedRx {
  name: string
  size: number
  type: string
  dataUrl: string
  kind?: "image" | "document"
}

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, payload] = dataUrl.split(",")
  const mime = /:(.*?);/.exec(meta)?.[1] || "image/png"
  const binary = atob(payload)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

const EMPTY_MEDICATION: ParsedMedication = {
  name: "",
  strength: "",
  dosage: "",
  frequency: "",
  route: "Oral",
  duration: "",
  instructions: "",
  quantity: 1,
}

export default function DoctorPortal({
  doctor: initialDoctor,
  onOpenErVisit,
  isSuperAdmin = false,
  onBackToOverview,
  onSwitchDoctor,
  initialView,
  roleTitle,
  launch,
  onLaunchConsumed,
  focused = false,
  onExit,
}: {
  doctor: DoctorAccount
  onOpenErVisit?: (visitId: number) => void
  isSuperAdmin?: boolean
  onBackToOverview?: () => void
  onSwitchDoctor?: (doctorId: string) => void
  /** Open straight on the admitted patients (a notification about an admission lands here). */
  initialView?: "ip"
  roleTitle?: string
  /** Opens this visit straight away (from the My Patients page); "voice" also starts the consultation. */
  launch?: { encounterId: string; step: "patient" | "voice" | "sheet" } | null
  onLaunchConsumed?: () => void
  /** The dedicated consultation page: one patient, no queue or board, with a way back to My Patients. */
  focused?: boolean
  onExit?: () => void
}) {
  const [doctor, setDoctor] = useState<DoctorAccount>(initialDoctor)
  useEffect(() => {
    setDoctor(initialDoctor)
  }, [initialDoctor?.id, initialDoctor?.name, initialDoctor?.specialty])
  // One clock and one data revision for the whole portal: `revision` covers
  // changes made here, on another screen, or in another tab (reception billing,
  // the pharmacy, the lab); `now` ticks every second for the waiting timers.
  const { revision, now } = useLiveClinic()
  const [view, setView] = useState<"live" | "patient" | "ip">(initialView === "ip" ? "ip" : "live")
  useEffect(() => {
    if (initialView === "ip") setView("ip")
  }, [initialView])
  // Admitted patients this doctor is the concern doctor of (also reconciles new admissions with the bed board).
  const ipRev = useIpCare().rev
  const [erAssignedCount, setErAssignedCount] = useState(0)
  const ipCases = useMemo(() => IpCare.casesOfDoctor(doctor), [doctor, ipRev])
  useEffect(() => {
    let cancelled = false
    apiFetch<{ visits?: ErAssignedVisitItem[] }>("/api/er/visits?active_only=true")
      .then((res) => {
        if (cancelled) return
        const list = Array.isArray(res?.visits) ? res.visits : []
        const count = list.filter(
          (v) => matchesDoctorVisit(v.assigned_doctor_name, doctor.name) && !ipCases.some((c) => String((c as { erVisitId?: string | number }).erVisitId ?? "") === String(v.id))
        ).length
        setErAssignedCount(count)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [doctor.id, doctor.name, ipRev, revision, ipCases])
  const ipCount = ipCases.length + erAssignedCount
  const [tab, setTab] = useState<PortalTab>("patient")
  const [selectedEncounterId, setSelectedEncounterId] = useState<string | null>(
    null,
  )
  const [inboxTab, setInboxTab] = useState<InboxTab>("queue")
  const [patientsBarOpen, setPatientsBarOpen] = useState(true)
  // Result of taking an unclaimed patient -- shown in the inbox, not a blocking alert().
  const [inboxNotice, setInboxNotice] = useState<{ ok: boolean ;text: string } | null>(null)

  // The spoken consultation. Held as attributed turns rather than one blob of
  // text so a speaker can be corrected after the fact without re-running a
  // guess over the whole transcript.
  const [transcript, setTranscript] = useState<TranscriptTurn[]>([])
  const [voiceDuration, setVoiceDuration] = useState(0)

  // Consultation sheet
  const [sheetMode, setSheetMode] = useState<SheetMode>("type")
  const [sheetText, setSheetText] = useState("")
  const [whiteboardImage, setWhiteboardImage] = useState<string | null>(null)
  const [uploadedRx, setUploadedRx] = useState<UploadedRx | null>(null)
  const [video, setVideo] = useState<{
    name: string
    size: number
    type: string
    objectUrl: string
  } | null>(null)

  // AI split, then the doctor's edits on top of it
  const [split, setSplit] = useState<PrescriptionSplit | null>(null)
  const [medications, setMedications] = useState<ParsedMedication[]>([])
  const [labTests, setLabTests] = useState<ParsedLabTest[]>([])
  const removedLabNamesRef = useRef<Set<string>>(new Set())
  const handleLabTestsChange = useCallback((next: ParsedLabTest[]) => {
    setLabTests((prev) => {
      const nextKeys = new Set(next.map((t) => t.name.trim().toLowerCase()).filter(Boolean))
      for (const old of prev) {
        const k = old.name.trim().toLowerCase()
        if (k && !nextKeys.has(k)) removedLabNamesRef.current.add(k)
      }
      for (const k of nextKeys) {
        removedLabNamesRef.current.delete(k)
      }
      return next
    })
  }, [])
  const [diagnosis, setDiagnosis] = useState("")
  const [advice, setAdvice] = useState("")
  const [splitting, setSplitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dispatchResult, setDispatchResult] = useState<DispatchResult | null>(
    null,
  )
  const [disposition, setDisposition] = useState<ConsultationDispositionPayload>({
    action: "discharge",
    notes: "",
  })
  const [timelineEvents, setTimelineEvents] = useState<VisitTimelineEvent[]>([])
  const [timelineLoading, setTimelineLoading] = useState(false)
  const [timelineKey, setTimelineKey] = useState(0)

  useEffect(() => {
    void DoctorPortalDatabase.migrateLocalConsultationsToServer()
  }, [])
  // Whether server-side OCR is usable. A typed sheet falls back to the browser
  // splitter, but a photographed one cannot, so this is checked once up front
  // and shown on the sheet rather than discovered on a failed upload.
  const [aiStatus, setAiStatus] = useState<{
    online: boolean
    reason?: string
  } | null>(null)

  const rxInputRef = useRef<HTMLInputElement | null>(null)
  const videoInputRef = useRef<HTMLInputElement | null>(null)
  const videoUrlRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    checkPrescriptionAiStatus().then((status) => {
      if (!cancelled) setAiStatus(status)
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Object URLs are session-scoped; revoke the previous one so replacing a video
  // repeatedly doesn't leak the old blobs for the life of the tab.
  useEffect(() => {
    return () => {
      if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    }
  }, [])

  // Real-time live separation whenever the doctor types or updates the prescription sheet
  useEffect(() => {
    if (sheetMode !== "type") return
    const trimmed = sheetText.trim()
    if (!trimmed) {
      if (split) {
        setSplit(null)
        setMedications([])
        setLabTests([])
      }
      return
    }

    // 1. Instant local split (0ms synchronous preview)
    const instant = localSplit(sheetText)
    const filteredInstantLabs = mergeRefinedLabTests([], instant.labTests, sheetText, removedLabNamesRef.current)
    setSplit({ ...instant, labTests: filteredInstantLabs })
    setMedications(instant.medications)
    setLabTests(filteredInstantLabs)
    if (instant.diagnosis) setDiagnosis(instant.diagnosis)
    if (instant.advice) setAdvice(instant.advice)

    if (consultation) {
      DoctorPortalDatabase.updateConsultation(consultation.id, {
        rawText: sheetText,
        aiEngine: instant.engine,
        summary: instant.summary,
        diagnosis: instant.diagnosis || diagnosis,
        advice: instant.advice || advice,
        medications: instant.medications,
        labTests: instant.labTests,
        unclassified: instant.unclassified,
      })
    }

    // 2. Debounced backend AI refinement if reachable (500ms); never discard locally parsed meds/labs
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const refined = await splitPrescriptionText(sheetText)
        if (cancelled) return
        if (refined && (refined.medications.length > 0 || refined.labTests.length > 0)) {
          const mergedMeds = refined.medications.length > 0 ? refined.medications : instant.medications
          const mergedLabs = mergeRefinedLabTests(
            refined.labTests,
            instant.labTests,
            sheetText,
            removedLabNamesRef.current,
          )
          setSplit({ ...refined, medications: mergedMeds, labTests: mergedLabs })
          setMedications(mergedMeds)
          setLabTests(mergedLabs)
          if (refined.diagnosis) setDiagnosis(refined.diagnosis)
          if (refined.advice) setAdvice(refined.advice)
        }
      } catch {
        // Keeps the instant local split
      }
    }, 500)

    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [sheetText, sheetMode, selectedEncounterId])

  const notifications = useMemo(
    () => DoctorPortalDatabase.getNotifications(doctor.id),
    [doctor.id, revision],
  )
  // Visits this doctor has finished: everything assigned, minus the open queue.
  const finished = useMemo(() => {
    const open = new Set(notifications.map((n) => n.encounterId))
    return DoctorPortalDatabase.getNotifications(doctor.id, true).filter((n) => !open.has(n.encounterId))
  }, [doctor.id, notifications, revision])
  const unreadCount = useMemo(
    () =>
      DoctorPortalDatabase.getNotifications(doctor.id).filter((n) => !n.read)
        .length,
    [doctor.id, revision],
  )
  const unassigned = useMemo(
    () => DoctorPortalDatabase.getUnassigned(doctor.id),
    [doctor.id, revision],
  )

  // Taking an unassigned patient assigns them and opens them straight away, so
  // the click that claims the patient is also the click that starts the visit.
  const claimPatient = (notification: DoctorNotification) => {
    const result = DoctorPortalDatabase.claimEncounter(
      doctor.id,
      notification.encounterId,
    )
    setInboxNotice({ ok: result.ok, text: result.message })
    window.setTimeout(() => setInboxNotice(null), 4000)
    if (!result.ok) return
    setInboxTab("queue")
    openPatient(notification)
  }

  /**
   * The visit the doctor is working on.
   *
   * Falls back to the full list, closed visits included, rather than only the
   * open inbox. Dispatching moves the encounter to `Awaiting Billing`, which is
   * not an open status, so looking only at the inbox made the patient vanish
   * from under the doctor the instant they pressed send -- taking the
   * confirmation, the prescription id and the lab order id with it, so a
   * dispatch that had in fact succeeded looked exactly like one that failed.
   */
  const selected: DoctorNotification | undefined = useMemo(() => {
    if (!selectedEncounterId) return undefined
    return (
      notifications.find((n) => n.encounterId === selectedEncounterId) ||
      DoctorPortalDatabase.getNotifications(doctor.id, true).find(
        (n) => n.encounterId === selectedEncounterId,
      )
    )
  }, [notifications, selectedEncounterId, doctor.id, revision])

  const context = useMemo(
    () =>
      selected
        ? DoctorPortalDatabase.getPatientContext(
            selected.umr,
            selected.encounterId,
          )
        : null,
    [selected, revision],
  )

  // Work that finishes later (reading a sheet, transcribing, checking, sending) must not land on whichever patient is open by then.
  const visitRef = useRef<string | undefined>(undefined)
  visitRef.current = selected?.encounterId

  const consultation: ConsultationRecord | undefined = useMemo(
    () =>
      selected
        ? DoctorPortalDatabase.getConsultationForEncounter(selected.encounterId)
        : undefined,
    [selected, revision],
  )

  const patientLabOrders = useMemo(
    () => (selected ? LabOrderDatabase.getOrdersForPatient(selected.umr) : []),
    [selected, revision],
  )

  // The clinical note is derived from the turns on every change, never stored as
  // a separate editable copy -- so it cannot drift away from the conversation it
  // claims to summarise. Only the doctor's turn corrections change it.
  const voiceSummary: ConsultationNoteSummary | null = useMemo(
    () =>
      transcript.length
        ? summariseConsultation(transcript, {
            durationSeconds: voiceDuration,
            patientName: selected?.patientName,
          })
        : null,
    [transcript, voiceDuration, selected?.patientName],
  )

  /** Writes the conversation and its note into the visit's clinical record. */
  const persistVoice = useCallback(
    (turns: TranscriptTurn[], durationSeconds: number) => {
      if (!consultation) return
      if (!turns.length) {
        DoctorPortalDatabase.updateConsultation(consultation.id, {
          voice: undefined,
        })
        return
      }
      DoctorPortalDatabase.updateConsultation(consultation.id, {
        voice: {
          turns,
          summary: summariseConsultation(turns, {
            durationSeconds,
            patientName: selected?.patientName,
          }),
          durationSeconds,
          recordedAt:
            consultation.voice?.recordedAt || new Date().toISOString(),
        },
      })
    },
    [consultation, selected?.patientName],
  )

  const handleTranscript = useCallback(
    (turns: TranscriptTurn[], durationSeconds?: number) => {
      const seconds = durationSeconds ?? voiceDuration
      persistVoice(turns, seconds)   // always saved to the visit it was recorded for
      if (visitRef.current !== selected?.encounterId) return
      setTranscript(turns)
      if (durationSeconds !== undefined) setVoiceDuration(durationSeconds)
    },
    [persistVoice, voiceDuration, selected?.encounterId],
  )

  // Recomputed on data changes and at most twice a minute, not on every clock
  // tick -- the header only needs the count, and the board recomputes its own.
  const attentionCount = useMemo(
    () => buildDoctorLiveBoard(doctor, now).actionable.length,
    [doctor, revision, Math.floor(now / 30000)],
  )

  const resetSheet = useCallback(() => {
    setSheetMode("type")
    setSheetText("")
    setTranscript([])
    setVoiceDuration(0)
    setWhiteboardImage(null)
    setUploadedRx(null)
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    videoUrlRef.current = null
    setVideo(null)
    setSplit(null)
    setMedications([])
    setLabTests([])
    removedLabNamesRef.current.clear()
    setDiagnosis("")
    setAdvice("")
    setError(null)
    setDispatchResult(null)
  }, [])

  const leaveBoard = () => (focused && onExit ? onExit() : setView("live"))

  const openPatient = (
    notification: DoctorNotification,
    landOn: PortalTab = "patient",
  ) => {
    // On a phone the patient list would sit above the patient and push their details off the screen.
    if (landOn === "sheet" || (typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches)) {
      setPatientsBarOpen(false)
    }
    setSelectedEncounterId(notification.encounterId)
    DoctorPortalDatabase.markRead([notification.id])
    resetSheet()
    setView("patient")
    setTab(landOn)

    const encounter = db.getEncounterById(notification.encounterId)
    if (!encounter) return
    const record = DoctorPortalDatabase.openConsultation(encounter, doctor)

    // Reopening a visit restores whatever was drafted for it, so a doctor who
    // navigates away mid-consultation doesn't lose the sheet.
    setSheetText(record.rawText)
    setWhiteboardImage(record.whiteboardImage || null)
    setUploadedRx(
      record.uploadedPrescription?.dataUrl
        ? {
            name: record.uploadedPrescription.name,
            size: record.uploadedPrescription.size,
            type: record.uploadedPrescription.type,
            dataUrl: record.uploadedPrescription.dataUrl,
            kind:
              record.uploadedPrescription.type === "application/pdf"
                ? "document"
                : "image",
          }
        : null,
    )
    setTranscript(record.voice?.turns || [])
    setVoiceDuration(record.voice?.durationSeconds || 0)
    setDiagnosis(record.diagnosis)
    setAdvice(record.advice)
    setMedications(record.medications)
    setLabTests(record.labTests)
    if (record.medications.length || record.labTests.length) {
      setSplit({
        diagnosis: record.diagnosis,
        advice: record.advice,
        summary: record.summary,
        medications: record.medications,
        labTests: record.labTests,
        unclassified: record.unclassified,
        engine: record.aiEngine,
        ocrText: record.rawText,
      })
    }
    if (record.whiteboardImage) setSheetMode("write")
    else if (record.uploadedPrescription) setSheetMode("upload")
  }

  /** Opens a patient straight from the live board, which only knows the visit id. */
  const openEncounter = (
    encounterId: string,
    landOn: PortalTab = "patient",
  ) => {
    const notification = DoctorPortalDatabase.getNotifications(
      doctor.id,
      true,
    ).find((n) => n.encounterId === encounterId)
    if (!notification) return
    if (!notifications.some((n) => n.encounterId === encounterId)) {
      // The visit is already finished; reveal it rather than silently doing nothing.
      setInboxTab("finished")
    }
    openPatient(notification, landOn)
  }

  const startConsultation = () => {
    if (!selected) return
    const existingEnc = db.getEncounterById(selected.encounterId)
    const nowTime = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    })
    db.updateEncounter(selected.encounterId, {
      status: "Under Consultation",
      timestamps: {
        ...(existingEnc?.timestamps || {
          arrival: new Date().toISOString(),
        }),
        // Record consultation start only once at the actual start of consultation
        consultationStart: existingEnc?.timestamps?.consultationStart || nowTime,
      },
    })
    setPatientsBarOpen(false)
    setTab("voice")
  }

  // Arriving from My Patients: open that visit, and for Start Consultation begin it once it is selected.
  const [pendingStart, setPendingStart] = useState<string | null>(null)
  useEffect(() => {
    if (!launch) return
    const notification = DoctorPortalDatabase.getNotifications(doctor.id, true).find((n) => n.encounterId === launch.encounterId)
    if (notification) {
      if (!notifications.some((n) => n.encounterId === launch.encounterId)) setInboxTab("finished")
      openPatient(notification, launch.step === "sheet" ? "sheet" : "patient")
      if (launch.step === "voice") setPendingStart(launch.encounterId)
    }
    onLaunchConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launch?.encounterId, launch?.step])
  useEffect(() => {
    if (pendingStart && selected?.encounterId === pendingStart) {
      setPendingStart(null)
      startConsultation()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingStart, selected?.encounterId])

  // ── Attachments ───────────────────────────────────────────────────────────

  const handleVideoSelected = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current)
    const objectUrl = URL.createObjectURL(file)
    videoUrlRef.current = objectUrl
    setVideo({ name: file.name, size: file.size, type: file.type, objectUrl })

    if (consultation) {
      // Only the metadata is persisted. A consultation video is tens of
      // megabytes; inlining it as base64 would blow the whole storage quota and
      // take the rest of the chart down with it, so the file stays a blob URL
      // for this session and the record notes what was attached.
      DoctorPortalDatabase.updateConsultation(consultation.id, {
        video: {
          name: file.name,
          type: file.type,
          size: file.size,
          recordedAt: new Date().toISOString(),
        },
      })
    }
    event.target.value = ""
  }

  /**
   * Takes a photographed or scanned prescription and digitises it.
   *
   * Uploading *is* the action -- the doctor has handed over the sheet, so the
   * split runs immediately rather than waiting behind a second button, and any
   * failure is reported instead of swallowed. The earlier version dropped PDFs
   * on the floor (they cannot go through a canvas) and caught its own errors
   * into a comment, so a doctor who uploaded one saw nothing happen at all.
   */
  const handleRxUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ""
    setError(null)
    setSheetMode("upload")

    const visit = selected?.encounterId
    let attachment: UploadedRx
    try {
      const { dataUrl, kind } = await readPrescriptionFile(file)
      attachment = {
        name: file.name,
        size: file.size,
        type: file.type,
        dataUrl,
        kind,
      }
    } catch (err) {
      if (visitRef.current !== visit) return
      setError(
        err instanceof Error
          ? `${file.name} could not be read: ${err.message}`
          : `${file.name} could not be read. Try a JPG or PNG photo of the sheet.`,
      )
      return
    }

    const stillOpen = visitRef.current === visit
    if (stillOpen) setUploadedRx(attachment)
    if (consultation) {
      DoctorPortalDatabase.updateConsultation(consultation.id, {
        uploadedPrescription: {
          ...attachment,
          recordedAt: new Date().toISOString(),
        },
      })
    }
    if (stillOpen) await runSplitOn({ source: "upload", attachment })
  }

  const handleWhiteboardCommit = useCallback(
    (dataUrl: string | null) => {
      setWhiteboardImage(dataUrl)
      if (consultation) {
        DoctorPortalDatabase.updateConsultation(consultation.id, {
          whiteboardImage: dataUrl || undefined,
        })
      }
    },
    [consultation],
  )

  // ── AI split ──────────────────────────────────────────────────────────────
  // Orders come from the prescription sheet and from nowhere else. The voice
  // transcript is never fed to the splitter: a doctor does not read a
  // prescription out at the patient, and keyword-matching a conversation for
  // drug names invents orders nobody wrote.

  /**
   * Digitises one prescription sheet into medicines and investigations.
   *
   * `source` is passed explicitly rather than read off `sheetMode`, because the
   * upload handler calls this in the same tick it switches modes and would
   * otherwise race its own state update.
   */
const SHORT_FORM_MEDICINES: Record<string, string> = {
  para: "Paracetamol",
  pcm: "Paracetamol",
  dolo: "Paracetamol (Dolo)",
  cet: "Cetirizine",
  cetz: "Cetirizine",
  azi: "Azithromycin",
  azithro: "Azithromycin",
  amox: "Amoxicillin",
  amoxy: "Amoxicillin",
  aug: "Amoxicillin + Clavulanate",
  pant: "Pantoprazole",
  panto: "Pantoprazole",
  ome: "Omeprazole",
  omep: "Omeprazole",
  ibu: "Ibuprofen",
  diclo: "Diclofenac",
  ator: "Atorvastatin",
  atorva: "Atorvastatin",
  mont: "Montelukast",
  cipro: "Ciprofloxacin",
}

function rescueShortFormMedications(
  rawText: string,
  existingMeds: PrescriptionSplit["medications"],
  existingLabs: PrescriptionSplit["labTests"],
): PrescriptionSplit["medications"] {
  if (!rawText.trim()) return existingMeds
  const medNames = new Set(existingMeds.map((m) => m.name.trim().toLowerCase()))
  const labNames = new Set(existingLabs.map((t) => t.name.trim().toLowerCase()))
  const invMeds = PharmacyDatabase.getMedicines()
  const invBatches = PharmacyDatabase.getBatches()
  const rescued = [...existingMeds]

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.length < 2) continue
    const lower = line.toLowerCase()
    if (labNames.has(lower) || medNames.has(lower)) continue
    if ([...medNames].some((n) => n.includes(lower) || lower.includes(n))) continue
    if ([...labNames].some((n) => n.includes(lower) || lower.includes(n))) continue

    const firstToken = lower.split(/\s+/)[0].replace(/[^a-z0-9]/g, "")
    const expanded = SHORT_FORM_MEDICINES[firstToken]
    const match = findMatchingMedicine({ medicineName: expanded || line }, invMeds, invBatches)
    const resolvedName =
      match.matchedMedicine?.medicineName ||
      match.matchedMedicine?.brandName ||
      expanded
    if (!resolvedName) continue

    const key = resolvedName.toLowerCase()
    if (medNames.has(key)) continue
    medNames.add(key)
    rescued.push({
      name: resolvedName,
      strength: match.prescribedStrength || match.matchedMedicine?.strength || "",
      // What the doctor did not write is left blank for them to fill in: the pharmacy never receives a dose, frequency or duration nobody wrote.
      dosage: "",
      frequency: "",
      duration: "",
      route: "Oral",
      instructions: "",
      quantity: EMPTY_MEDICATION.quantity,
    })
  }
  return rescued
}

  const runSplitOn = async (
    options: {
      source?: SheetMode
      attachment?: UploadedRx | null
      whiteboardDataUrl?: string | null
      goToReview?: boolean
    } = {},
  ): Promise<PrescriptionSplit | null> => {
    if (!selected || !consultation) return null
    const source = options.source || sheetMode
    const attachment =
      options.attachment !== undefined ? options.attachment : uploadedRx
    const wbData = options.whiteboardDataUrl || whiteboardImage

    setError(null)
    setSplitting(true)

    // Watchdog safety timeout: allow up to 25s for image/whiteboard OCR, 12s for text
    const watchdog = setTimeout(
      () => {
        setSplitting(false)
      },
      source === "upload" || source === "write" ? 25_000 : 12_000,
    )

    try {
      let result: PrescriptionSplit
      if (source === "upload" && attachment) {
        result = await splitPrescriptionFile(
          dataUrlToBlob(attachment.dataUrl),
          attachment.name,
        )
      } else if (source === "write" && wbData) {
        result = await splitPrescriptionFile(
          dataUrlToBlob(wbData),
          "whiteboard-prescription.jpg",
        )
      } else if (sheetText.trim()) {
        result = await splitPrescriptionText(sheetText)
      } else {
        setError(
          "Write, type or upload the prescription sheet before digitising it.",
        )
        return null
      }

      const sourceText = result.ocrText || sheetText
      const mergedMedications = rescueShortFormMedications(
        sourceText,
        result.medications,
        result.labTests,
      )
      if (mergedMedications.length !== result.medications.length) {
        result = { ...result, medications: mergedMedications }
      }

      // Saved to the visit the sheet belongs to; shown only if that visit is still open.
      const stillOpen = visitRef.current === selected.encounterId
      if (stillOpen) {
        setSplit(result)
        setMedications(result.medications)
        setLabTests(result.labTests)
        if (result.diagnosis) setDiagnosis(result.diagnosis)
        if (result.advice) setAdvice(result.advice)
        if (result.ocrText && !sheetText.trim()) setSheetText(result.ocrText)
      }

      DoctorPortalDatabase.updateConsultation(consultation.id, {
        rawText: result.ocrText || sheetText,
        aiEngine: result.engine,
        summary: result.summary,
        diagnosis: result.diagnosis || diagnosis,
        advice: result.advice || advice,
        medications: result.medications,
        labTests: result.labTests,
        unclassified: result.unclassified,
      })
      if (!stillOpen) return null

      if (result.degradedReason) setError(result.degradedReason)
      // A split that read nothing leaves the doctor on the sheet, where the fix
      // is; only a split with something in it is worth a trip to the review tab.
      if (
        options.goToReview !== false &&
        (result.medications.length || result.labTests.length)
      ) {
        setTab("review")
      }
      return result
    } catch (err) {
      if (visitRef.current !== selected.encounterId) return null
      setError(
        err instanceof Error
          ? err.message
          : "The prescription could not be digitised.",
      )
      return null
    } finally {
      clearTimeout(watchdog)
      setSplitting(false)
    }
  }

  const runSplit = (options?: { whiteboardDataUrl?: string; source?: SheetMode }) =>
    runSplitOn({
      source: options?.source || sheetMode,
      whiteboardDataUrl: options?.whiteboardDataUrl,
      goToReview: false,
    })

  /**
   * What is still waiting to go out, judged from the edited tables on screen
   * rather than the last saved record -- the doctor may have just added a
   * medicine to a sheet that only had investigations on it.
   */
  const pending = useMemo(() => {
    if (!consultation)
      return { pharmacy: false, lab: false, unreadSheet: false }
    return dispatchableHalves({
      ...consultation,
      medications,
      labTests,
      uploadedPrescription: uploadedRx
        ? { ...uploadedRx, recordedAt: new Date().toISOString() }
        : consultation.uploadedPrescription,
      whiteboardImage: whiteboardImage || undefined,
    })
  }, [consultation, medications, labTests, uploadedRx, whiteboardImage])

  // ── Medication safety check (SmartRx) ───────────────────────────────────────
  // A critical alert has to be acknowledged, with a reason that is
  // written to the audit trail, before the prescription is sent. If the check cannot run, medicines are blocked unless a reason is audited (investigations still go): the
  // panel says plainly that it did not run.
  // Allergies as shown on this screen: the record's, plus anything entered now (also used when it could not be saved).
  const [allergies, setAllergies] = useState<AllergyEntry[]>([])
  const [noKnownAllergy, setNoKnownAllergy] = useState(false)
  const [allergyBusy, setAllergyBusy] = useState(false)
  const [allergyError, setAllergyError] = useState<string | null>(null)
  // Pregnancy, weight and kidney values typed for this visit: nothing is assumed when they are blank.
  const [details, setDetails] = useState<PatientDetails>({})
  // Reactions the patient described in the conversation: suspected until the doctor confirms or dismisses them. Dismissed ones are remembered per visit.
  const [dismissedReactions, setDismissedReactions] = useState<string[]>([])
  const [contextResolutions, setContextResolutions] = useState<ContextResolutions>({})
  const [ctxDrawer, setCtxDrawer] = useState(false)
  // The doctor's verdicts on facts read from the conversation. The transcript itself is never edited.
  const [factReviews, setFactReviews] = useState<FactReviews>({})
  useEffect(() => {
    setDismissedReactions([])
    setContextResolutions({})
    setCtxDrawer(false)
    setFactReviews({})
  }, [selected?.encounterId])
  const reportedReactions = useMemo(
    () => (voiceSummary?.drugReactions ?? []).filter((r) => !dismissedReactions.includes(r.drug.toLowerCase())),
    [voiceSummary, dismissedReactions],
  )
  const conflicts = useMemo(
    () =>
      selected && voiceSummary
        ? contextConflicts(
            { age: Number.isFinite(selected.age) ? selected.age : undefined, weightKg: weightFromVitals(selected.vitals?.weight) },
            voiceSummary.claimed ?? {},
          )
        : [],
    [selected?.age, selected?.vitals, voiceSummary], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const unresolvedConflicts = unresolvedOf(conflicts, contextResolutions)
  const contextConfirmed = conflicts.length > 0 && unresolvedConflicts.length === 0
  // The checks use the record's value unless the doctor chose otherwise; the patient's record itself is never rewritten here.
  const ctxAge = effectiveValue(conflicts.find((c) => c.field === "age"), contextResolutions.age)
  const ctxWeight = effectiveValue(conflicts.find((c) => c.field === "weight"), contextResolutions.weight)

  const smartRxPatient: SmartRxPatient | null = useMemo(
    () =>
      selected
        ? {
            patientId: selected.umr,
            encounterId: selected.encounterId,
            diagnosis: diagnosis || selected.chiefComplaint || undefined,
            age: ctxAge ?? (Number.isFinite(selected.age) ? selected.age : undefined),
            sex: selected.sex,
            // A reaction said in the conversation counts as a suspected allergy even when "no known allergy" is ticked.
            allergies: (() => {
              const base = allergyTexts(allergies, false)
              const said = reportedReactions.map((r) => r.drug).filter((d) => !base.some((b) => b.toLowerCase().includes(d.toLowerCase())))
              const all = [...base, ...said]
              return all.length ? all : noKnownAllergy ? [NO_KNOWN_ALLERGY] : []
            })(),
            // What the nurse recorded at the station goes to the safety check without retyping. A weight typed on the check panel wins.
            vitals: selected.vitals,
            ...details,
            weightKg: ctxWeight ?? details.weightKg ?? weightFromVitals(selected.vitals?.weight),
          }
        : null,
    [selected?.umr, selected?.encounterId, selected?.age, selected?.sex, selected?.vitals, diagnosis, allergies, noKnownAllergy, details, reportedReactions, ctxAge, ctxWeight], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const smartRx = useSmartRx(smartRxPatient, medications)
  // What the check panel shows is what was sent to the check: the nurse's weight counts even when the doctor has typed nothing.
  const effectiveDetails: PatientDetails = useMemo(
    () => ({ ...details, weightKg: smartRxPatient?.weightKg ?? details.weightKg }),
    [details, smartRxPatient?.weightKg],
  )
  const stillMissing = useMemo(
    () =>
      smartRxPatient
        ? missingInfo({
            age: smartRxPatient.age,
            sex: smartRxPatient.sex,
            allergies: smartRxPatient.allergies,
            weightKg: smartRxPatient.weightKg,
            creatinineMgDl: smartRxPatient.creatinineMgDl,
            pregnant: smartRxPatient.pregnant,
            vitals: selected?.vitals as never,
            symptoms: (voiceSummary?.symptoms ?? []).map((x) => x.term),
            diagnosis: smartRxPatient.diagnosis,
            medicines: medications.map((m) => m.name),
          })
        : [],
    [smartRxPatient, selected?.vitals, voiceSummary, medications],
  )
  const baselineConditions = useBaselineConditions()

  // What the prescriber did about an alert (removed, swapped or re-dosed the medicine) goes to the audit trail.
  const trackedAlerts = useRef<TrackedAlert[]>([])
  useEffect(() => {
    trackedAlerts.current = []
  }, [smartRxPatient?.patientId, smartRxPatient?.encounterId])
  useEffect(() => {
    if (!smartRxPatient) return
    const st = smartRx.state
    const outcome = st.outcome
    const ready = st.status === "ready" && smartRx.isCurrent && outcome?.kind === "ok"
    const emptied = !medications.some((m) => m.name.trim())
    if (!ready && !emptied) return
    if (trackedAlerts.current.length) {
      const version = outcome?.kind === "ok" ? outcome.result.rule_set_version : undefined
      for (const found of detectInterventions(trackedAlerts.current, medications)) {
        void recordIntervention(smartRxPatient, found.action, {
          drugName: found.drugName,
          replacementDrug: found.replacementDrug,
          alert: found.alert,
          ruleSetVersion: version,
        })
      }
    }
    trackedAlerts.current = ready && outcome?.kind === "ok" ? snapshotAlerted(outcome.result.alerts, medications) : []
  }, [smartRx.state, smartRx.isCurrent, medications]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleRemoveMedicine = (alert: SmartRxAlert) => {
    setMedications((prev) => prev.filter((m) => !matchesDrug(m.name, alert.drug_name)))
  }
  const [acks, setAcks] = useState<Acknowledgements>({})
  const [ackBusy, setAckBusy] = useState<string | null>(null)
  const [ackError, setAckError] = useState<string | null>(null)

  useEffect(() => {
    setAcks({})
    setAckError(null)
    if (!smartRxPatient) return
    let cancelled = false
    loadOverrides(smartRxPatient).then((previous) => {
      if (!cancelled) setAcks(previous)
    })
    return () => {
      cancelled = true
    }
  }, [smartRxPatient?.patientId, smartRxPatient?.encounterId]) // eslint-disable-line react-hooks/exhaustive-deps

  // The safety check's "symptoms" field follows the consultation note: only symptoms the patient HAS (a denied or unmentioned symptom is
  // not sent). What the doctor typed themselves is never overwritten.
  const autoSymptomsRef = useRef("")
  useEffect(() => {
    autoSymptomsRef.current = ""
  }, [selectedEncounterId])
  useEffect(() => {
    const fromNote = (voiceSummary?.symptoms ?? []).map((s) => s.term).join(", ")
    setDetails((prev) => {
      const current = (prev.reportedSymptoms ?? "").trim()
      if (current && current !== autoSymptomsRef.current) return prev   // the doctor's own text
      if (current === fromNote) return prev
      autoSymptomsRef.current = fromNote
      return { ...prev, reportedSymptoms: fromNote || undefined }
    })
  }, [voiceSummary])

  useEffect(() => {
    setAllergies([])
    setNoKnownAllergy(false)
    setAllergyError(null)
    setDetails({})
    if (!selected) return
    let cancelled = false
    loadAllergies(selected.umr).then((onRecord) => {
      if (!cancelled) setAllergies(onRecord)
    })
    return () => {
      cancelled = true
    }
  }, [selected?.umr, selected?.encounterId]) // eslint-disable-line react-hooks/exhaustive-deps

  const selectedUmrRef = useRef<string | null>(null)
  selectedUmrRef.current = selected?.umr ?? null

  const handleAddAllergy = async (text: string, severity: AllergySeverity) => {
    if (!selected) return
    const targetUmr = selected.umr
    setAllergyBusy(true)
    setAllergyError(null)
    const entry = await addAllergy(targetUmr, text, severity)
    setAllergyBusy(false)
    if (selectedUmrRef.current !== targetUmr) return
    setNoKnownAllergy(false)
    setAllergies((prev) => (prev.some((e) => e.text.toLowerCase() === entry.text.toLowerCase()) ? prev : [...prev, entry]))
  }

  const handleRemoveAllergy = async (entry: AllergyEntry) => {
    if (!selected) return
    setAllergyError(null)
    const targetUmr = selected.umr
    if (!(await removeAllergy(targetUmr, entry))) {
      if (selectedUmrRef.current !== targetUmr) return
      setAllergyError(`${entry.text} could not be removed from the record. Try again.`)
      return
    }
    setAllergies((prev) => prev.filter((e) => e !== entry))
  }

  const handleAcknowledge = async (alert: SmartRxAlert, reasonCode: string, reasonText: string) => {
    if (!smartRxPatient) return
    setAckBusy(alert.id)
    setAckError(null)
    const version = smartRx.state.outcome?.kind === "ok" ? smartRx.state.outcome.result.rule_set_version : undefined
    // The acknowledgement counts only once the audit trail has it.
    const saved = await recordOverride(smartRxPatient, alert, { reasonCode, reasonText }, version)
    setAckBusy(null)
    if (visitRef.current !== smartRxPatient.encounterId) return   // alert ids repeat between patients
    if (!saved.ok) {
      setAckError(`The acknowledgement could not be saved (${saved.message}). Try again.`)
      return
    }
    setAcks((prev) => ({ ...prev, [alert.id]: { reasonCode, reasonText, at: new Date().toISOString(), by: doctor.name } }))
  }

  // One send at a time: a double click, or a second button, must not create two prescriptions.
  const [dispatchBusy, setDispatchBusy] = useState(false)
  const dispatchLock = useRef(false)
  const clearanceTokenRef = useRef<string | undefined>(undefined)
  // Shown when the safety check could not run: medicines go only with a written reason, which is audited.
  const [engineDown, setEngineDown] = useState<null | {
    visit: string   // the dialog and its medicines belong to this visit only
    message: string
    targets: DispatchTargets
    override?: { medications: typeof medications; labTests: typeof labTests }
  }>(null)
  const [engineReason, setEngineReason] = useState("")

  const guardedDispatch = async (
    targets: DispatchTargets = {},
    override?: { medications: typeof medications; labTests: typeof labTests },
    engineUnavailableReason?: string,
  ) => {
    if (dispatchLock.current) return
    dispatchLock.current = true
    setDispatchBusy(true)
    try {
      clearanceTokenRef.current = undefined
      const onlyInvestigations = targets.lab === true && !targets.pharmacy
      const meds = (override?.medications ?? medications).filter((m) => m.name.trim())
      if (unresolvedConflicts.length) {
        setError(
          `The consultation does not match this patient's record (${unresolvedConflicts.map((c) => c.field).join(", ")}). Verify the patient before sending any order.`,
        )
        setCtxDrawer(true)
        return
      }
      if (!onlyInvestigations && meds.length) {
        const unreadable = meds.filter((m) => planSupplyLocal(m.dosage, m.frequency, m.duration).status === "needs_frequency")
        if (unreadable.length) {
          setError(`The frequency of ${unreadable.map((m) => m.name).join(", ")} cannot be read. Choose a frequency before sending medicines.`)
          return
        }
      }
      if (smartRxPatient && !onlyInvestigations && meds.length) {
        const movedOn = () => {
          if (visitRef.current === smartRxPatient.encounterId) return false
          toast.error(`Nothing was sent for ${selected?.patientName}: another patient was opened while the safety check ran.`)
          return true
        }
        const outcome = await smartRx.evaluateNow(smartRxPatient, override?.medications ?? medications)
        if (movedOn()) return
        const waiting = unacknowledgedCriticals(outcome ?? undefined, acks)
        if (waiting.length) {
          setRefDrawer("safety")
          setError(
            `Acknowledge the ${waiting.length} critical medication safety alert${waiting.length > 1 ? "s" : ""} (with a reason) before sending. They are in the Clinical Safety Check panel.`,
          )
          return
        }
        // The server checks again on its own and signs the clearance the pharmacy API requires.
        const clearance = await requestClearance(smartRxPatient, override?.medications ?? medications, engineUnavailableReason)
        if (movedOn()) return
        if (clearance.kind === "blocked") {
          setRefDrawer("safety")
          setError("The server found critical medication safety alerts that are not acknowledged. Open the Clinical Safety Check panel.")
          return
        }
        if (clearance.kind === "engine_unavailable" || clearance.kind === "error") {
          setEngineReason("")
          setEngineDown({ visit: smartRxPatient.encounterId ?? "", message: clearance.message, targets, override })
          return
        }
        clearanceTokenRef.current = clearance.token
      }
      await handleDispatch(targets, override)
    } finally {
      clearanceTokenRef.current = undefined
      dispatchLock.current = false
      setDispatchBusy(false)
    }
  }

  const engineDownDialog = engineDown && engineDown.visit === (selected?.encounterId ?? "") && (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-label="Safety check did not run">
      <div className="w-full max-w-[460px] rounded-xl bg-white p-4 shadow-2xl space-y-3">
        <h3 className="text-[14px] font-bold text-[#991B1B]">The medication safety check did not run</h3>
        <p className="text-[12.5px] text-[#334155]">
          {engineDown.message} Medicines are not sent unchecked. You can send the investigations now, or send the medicines with a written
          reason; the reason is kept in the audit trail.
        </p>
        <textarea
          value={engineReason}
          onChange={(e) => setEngineReason(e.target.value)}
          rows={3}
          placeholder="Reason for sending without the safety check (at least 5 characters)"
          className="w-full rounded-lg border border-[#CBD5E1] p-2 text-[12.5px]"
        />
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={() => setEngineDown(null)} className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-[12px] font-semibold cursor-pointer">
            Cancel
          </button>
          {engineDown.targets.lab && (
            <button
              type="button"
              onClick={() => {
                const d = engineDown
                setEngineDown(null)
                void guardedDispatch({ lab: true }, d.override)
              }}
              className="rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1.5 text-[12px] font-semibold text-[#1E3A8A] cursor-pointer"
            >
              Send investigations only
            </button>
          )}
          <button
            type="button"
            disabled={engineReason.trim().length < 5}
            onClick={() => {
              const d = engineDown
              setEngineDown(null)
              void guardedDispatch(d.targets, d.override, engineReason)
            }}
            className="rounded-lg bg-[#DC2626] px-3 py-1.5 text-[12px] font-bold text-white disabled:opacity-40 cursor-pointer"
          >
            Send medicines with reason
          </button>
        </div>
      </div>
    </div>
  )

  // The clinical safety check and the national guidelines live in a side drawer the doctor opens when they want them,
  // instead of filling the prescription page. A launcher bar with the alert count stays on the page, and a blocked
  // send (an unacknowledged critical alert) opens the drawer by itself.
  const [refDrawer, setRefDrawer] = useState<null | "safety" | "guidelines">(null)
  useEffect(() => setRefDrawer(null), [selectedEncounterId])

  const safetyCheck = (
    <SmartRxPanel
      state={smartRx.state}
      acks={acks}
      onAcknowledge={handleAcknowledge}
      onRemoveMedicine={handleRemoveMedicine}
      busyAlertId={ackBusy}
      error={ackError}
      stale={smartRx.state.status === "ready" && !smartRx.isCurrent}
      diagnosis={diagnosis}
      doctorId={doctor?.name}
      patientInfo={
        selected
          ? {
              patientId: selected.umr,
              patientName: selected.patientName,
              age: Number.isFinite(selected.age) ? selected.age : undefined,
              sex: selected.sex,
              diagnosis: diagnosis || undefined,
              weightKg: smartRxPatient?.weightKg ?? details.weightKg,
              allergies: allergies.map((a) => a.text),
              creatinineMgDl: details.creatinineMgDl,
              liverStatus: details.liverDisease ? details.liverDisease : undefined,
              pregnant: details.pregnant,
              lactating: details.lactating,
            }
          : undefined
      }
      medicationsMeta={medications.map((m) => ({
        name: m.name,
        strength: m.strength,
        dosage: m.dosage,
        frequency: m.frequency,
        route: m.route,
        duration: m.duration,
      }))}
      details={{ sex: selected?.sex, age: selected && Number.isFinite(selected.age) ? selected.age : undefined, values: details, onChange: setDetails, baselineOptions: baselineConditions.options, baselineStatus: baselineConditions.status }}
    />
  )

  const guidelines = (
    <div className="space-y-2.5">
      <TreatmentOptions query={diagnosis} />
      <GuidelineReference query={diagnosis} medicines={medications.map((m) => m.name)} />
    </div>
  )

  const smartRxOutcome = smartRx.state.outcome
  const alertCount = smartRxOutcome?.kind === "ok" ? smartRxOutcome.result.alerts.length : 0
  const criticalWaiting = unacknowledgedCriticals(smartRxOutcome ?? undefined, acks).length
  const authorisation: Authorisation = authorise({
    checkStatus: smartRx.state.status,
    engineRan: smartRxOutcome?.kind === "ok",
    unacknowledgedCriticals: criticalWaiting,
    unresolvedContextConflicts: unresolvedConflicts.length,
    linesWithUnreadableFrequency: medications.filter((m) => m.name.trim() && planSupplyLocal(m.dosage, m.frequency, m.duration).status === "needs_frequency").length,
    medicineCount: medications.filter((m) => m.name.trim()).length,
    investigationCount: labTests.length,
    hasDiagnosis: !!diagnosis.trim(),
    allergyRecorded: (smartRxPatient?.allergies ?? []).length > 0,
  })
  const checkLabel =
    smartRx.state.status === "loading"
      ? { text: "Checking…", cls: "bg-[#DBEAFE] text-[#1E40AF]" }
      : smartRxOutcome?.kind === "unavailable"
        ? { text: "Did not run", cls: "bg-[#FEE2E2] text-[#991B1B]" }
        : criticalWaiting
          ? { text: `${criticalWaiting} critical to acknowledge`, cls: "bg-[#DC2626] text-white" }
          : alertCount
            ? { text: `${alertCount} alert${alertCount > 1 ? "s" : ""}`, cls: "bg-[#D97706] text-white" }
            : smartRxOutcome?.kind === "ok"
              ? { text: "No alerts", cls: "bg-[#DCFCE7] text-[#166534]" }
              : { text: "Add medicines", cls: "bg-[#F1F5F9] text-[#475569]" }

  // What the AI case review may read: the same facts the safety check has, plus the consultation. Only what was entered or said.
  // Lab results and radiology reports already on this screen's data; they go to the review labelled with that source.
  const reviewRecords = useMemo(() => {
    const id = String(smartRxPatient?.patientId ?? "").toUpperCase()
    if (!id) return undefined
    try {
      const mine = (v?: string) => String(v ?? "").toUpperCase() === id
      return screenRecords(LabOrderDatabase.getOrdersForPatient(id), RadiologyWorkflowDb.getStudies().filter((st) => mine(st.umr) || mine(st.mrn)))
    } catch {
      return undefined
    }
  }, [smartRxPatient?.patientId, medications])

  const caseReviewInput = useMemo<CaseReviewInput | null>(
    () =>
      smartRxPatient
        ? {
            records: reviewRecords,
            patient: { ...smartRxPatient, diagnosis: diagnosis || smartRxPatient.diagnosis },
            symptomsPresent: (voiceSummary?.symptoms ?? []).map((s) => s.term).filter((t) => factReviews[`symptom:${factSlug(t)}`]?.verdict !== "rejected"),
            symptomsDenied: (voiceSummary?.deniedSymptoms ?? []).filter((t) => factReviews[`symptom:${factSlug(t)}`]?.verdict !== "rejected"),
            history: voiceSummary?.historyOfPresentIllness,
            examination: voiceSummary?.doctorObservations?.join(" "),
            vitals: vitalsText(selected?.vitals),
            investigations: labTests.map((t) => t.name),
            prescriptionText: sheetText,
            medicines: medications,
          }
        : null,
    [smartRxPatient, diagnosis, voiceSummary, sheetText, medications, reviewRecords, labTests, selected?.vitals, factReviews],
  )


  const aiReview = <AiCaseReview input={caseReviewInput} turns={transcript} onTurns={handleTranscript} />

  const reviewFact = (id: string, v: FactVerdict | null) => {
    setFactReviews((prev) => { const next = { ...prev }; if (v) next[id] = v; else delete next[id]; return next })
    if (!v || !smartRxPatient || !voiceSummary) return
    const fact = buildFacts(voiceSummary, transcript).find((f) => f.id === id)
    if (!fact) return
    const action = v.verdict === "verified" ? "FACT_VERIFIED" : v.verdict === "rejected" ? "FACT_REJECTED" : "FACT_EDITED"
    const text = `${fact.kind}: ${fact.label}${v.verdict === "edited" && v.edited ? ` -> ${v.edited}` : ""}`
    void recordIntervention(smartRxPatient, action, { drugName: "(consultation fact)", reasonText: text.slice(0, 480) })
  }
  const refreshTimeline = async () => {
    if (!selected) return
    const enc = db.getEncounters().find((e) => e.id === selected.encounterId)
    setTimelineLoading(true)
    const events = await DoctorPortalDatabase.fetchVisitTimeline((enc as any)?.dbAppointmentId)
    if (visitRef.current !== selected.encounterId) return
    setTimelineEvents(events)
    setTimelineKey((k) => k + 1)
    setTimelineLoading(false)
  }
  useEffect(() => {
    if (tab === "timeline") void refreshTimeline()
  }, [tab, selected?.encounterId]) // eslint-disable-line react-hooks/exhaustive-deps

  const recordReaction = async (r: { drug: string; saidAs: string }) => {
    if (!selected) return
    if (smartRxPatient) void recordIntervention(smartRxPatient, "ALLERGY_FROM_CONSULT", { drugName: r.drug, reasonText: r.saidAs.slice(0, 480) })
    await handleAddAllergy(r.drug, "unknown")
    setDismissedReactions((d) => [...d, r.drug.toLowerCase()])
  }
  const dismissReaction = (r: { drug: string; saidAs: string }) => {
    if (smartRxPatient) void recordIntervention(smartRxPatient, "REACTION_DISMISSED", { drugName: r.drug, reasonText: r.saidAs.slice(0, 480) })
    setDismissedReactions((d) => [...d, r.drug.toLowerCase()])
  }
  const resolveContext = (field: "age" | "weight", resolution: ContextResolution) => {
    setContextResolutions((prev) => ({ ...prev, [field]: resolution }))
    const c = conflicts.find((x) => x.field === field)
    if (!smartRxPatient || !c) return
    const action =
      resolution.choice === "uncertain" ? "CONTEXT_UNCERTAIN" : resolution.choice === "use_consultation" || resolution.choice === "new_value" ? "CONTEXT_CORRECTED" : "CONTEXT_CONFIRMED"
    const text = `${field}: record ${c.registeredValue}, consultation ${c.saidValue}; ${resolution.choice}${resolution.value ? ` ${resolution.value}` : ""}`
    void recordIntervention(smartRxPatient, action, { drugName: "(patient context)", reasonText: text.slice(0, 480) })
  }

  const safetyPanel = (
    <>
    {(reportedReactions.length > 0 || unresolvedConflicts.length > 0) && (
      <div className="mb-2 space-y-2 rounded-xl border border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-2.5 text-[12px] text-[#7F1D1D]" role="alert">
        {unresolvedConflicts.map((c) => (
          <div key={c.field} className="flex flex-wrap items-center gap-2">
            <span className="font-bold">Record and conversation disagree:</span> {c.message}
            <button type="button" onClick={() => setCtxDrawer(true)} className="rounded border border-[#DC2626] px-2 py-0.5 font-bold cursor-pointer">
              Verify the patient…
            </button>
          </div>
        ))}
        {reportedReactions.map((r) => (
          <div key={r.drug} className="flex flex-wrap items-center gap-2">
            <span>{describeReaction(r)}</span>
            <button
              type="button"
              onClick={() => void recordReaction(r)}
              className="rounded border border-[#DC2626] px-2 py-0.5 font-bold cursor-pointer"
            >
              Record as allergy
            </button>
            <button type="button" onClick={() => dismissReaction(r)} className="rounded border border-[#94A3B8] px-2 py-0.5 cursor-pointer">
              Not an allergy
            </button>
          </div>
        ))}
      </div>
    )}
    {stillMissing.length > 0 && medications.some((m) => m.name.trim()) && (
      <div className="mb-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3.5 py-2.5 text-[12px] text-[#78350F]">
        <div className="mb-1 font-bold">Still unknown</div>
        <ul className="space-y-0.5">
          {stillMissing.map((m) => (
            <li key={m.id}>
              <span className={`mr-1.5 rounded px-1.5 py-0.5 text-[10.5px] font-extrabold uppercase ${m.tier === "critical" ? "bg-[#FEE2E2] text-[#991B1B]" : m.tier === "relevant" ? "bg-[#FEF3C7] text-[#92400E]" : "bg-[#F1F5F9] text-[#475569]"}`}>{m.tier}</span>
              {m.text} {m.because}
            </li>
          ))}
        </ul>
      </div>
    )}
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-3.5 py-2.5">
      <button
        type="button"
        onClick={() => setRefDrawer("safety")}
        className="inline-flex items-center gap-2 rounded-lg border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-1.5 text-[12px] font-bold text-[#1E3A8A] hover:bg-[#DBEAFE] cursor-pointer"
      >
        Clinical Safety Check
        <span className={`rounded-full px-2 py-0.5 text-[11.5px] font-bold ${checkLabel.cls}`}>{checkLabel.text}</span>
      </button>
      <button
        type="button"
        onClick={() => setRefDrawer("guidelines")}
        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#334155] hover:bg-[#F8FAFC] cursor-pointer"
      >
        National Guidelines
      </button>
    </div>
    </>
  )

  const referenceDrawer = refDrawer && (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-label="Safety check and guidelines">
      <button type="button" aria-label="Close" className="flex-1 bg-black/30 cursor-default" onClick={() => setRefDrawer(null)} />
      <aside className="w-full max-w-[560px] bg-white shadow-2xl flex flex-col">
        <header className="flex items-center justify-between gap-2 border-b border-[#E2E8F0] px-4 py-3">
          <div className="flex gap-1 rounded-lg bg-[#F1F5F9] p-1">
            {([["safety", "Clinical Safety Check"], ["guidelines", "National Guidelines"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setRefDrawer(key)}
                className={`rounded-md px-3 py-1.5 text-[12px] font-semibold cursor-pointer ${refDrawer === key ? "bg-white text-[#0F172A] shadow-sm" : "text-[#526276]"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setRefDrawer(null)} className="text-[13px] font-semibold text-[#475569] hover:text-[#0F172A] cursor-pointer">Close ✕</button>
        </header>
        <div className="flex-1 overflow-y-auto p-4">
          {refDrawer === "safety" ? safetyCheck : guidelines}
          {refDrawer === "safety" && smartRxPatient && (
            <SafetyTimeline patient={smartRxPatient} refreshKey={`${Object.keys(acks).length}:${smartRx.state.signature}`} />
          )}
        </div>
      </aside>
    </div>
  )

  const canDispatch = pending.pharmacy || pending.lab

  /**
   * Sends the sheet, or just one half of it.
   *
   * A consultation often produces only medicines or only investigations, and the
   * two go to different departments, so neither waits on the other: `targets`
   * picks a half, and omitting it sends whatever is still outstanding.
   */
  const handleDispatch = async (
    targets: DispatchTargets = {},
    // Used by "Digitise & send both": the digitised lists are not in state yet in this same tick.
    override?: { medications: typeof medications; labTests: typeof labTests },
  ) => {
    if (!consultation || !selected) return
    if (disposition.action === "admit" && !disposition.concern_doctor?.trim()) {
      setError("Concern doctor is required when disposition is Admit to IPD.")
      return
    }
    const rawMedications = (override?.medications ?? medications).filter((m) => m.name.trim())
    const cleanedLabTests = (override?.labTests ?? labTests).filter((t) => t.name.trim())

    // Auto-resolve any short-form, partial or prefix medication names against active pharmacy inventory
    const invMeds = PharmacyDatabase.getMedicines()
    const invBatches = PharmacyDatabase.getBatches()
    const cleanedMedications = rawMedications.map((m) => {
      if ((m as any).medicineId) return m
      const query = m.strength && !m.name.includes(m.strength) ? `${m.name} ${m.strength}` : m.name
      const match = findMatchingMedicine({ medicineName: query, strength: m.strength }, invMeds, invBatches)
      if (match.matchedMedicine) {
        return {
          ...m,
          name: match.matchedMedicine.medicineName || match.matchedMedicine.brandName || m.name,
          strength: m.strength || match.prescribedStrength || match.matchedMedicine.strength || "",
          dosage: m.dosage || "",
          route: m.route || "Oral",
          medicineId: match.matchedMedicine.id,
        }
      }
      return m
    })

    const saved = DoctorPortalDatabase.saveConsultation({
      ...consultation,
      rawText: sheetText,
      diagnosis,
      advice,
      medications: cleanedMedications,
      labTests: cleanedLabTests,
      summary: split?.summary || "",
      aiEngine: split?.engine || "manual",
      whiteboardImage: whiteboardImage || undefined,
      uploadedPrescription: uploadedRx
        ? { ...uploadedRx, recordedAt: new Date().toISOString() }
        : consultation.uploadedPrescription,
      voice:
        transcript.length && voiceSummary
          ? {
              turns: transcript,
              summary: voiceSummary,
              durationSeconds: voiceDuration,
              recordedAt:
                consultation.voice?.recordedAt || new Date().toISOString(),
            }
          : consultation.voice,
    })

    const currentEnc = db.getEncounters().find((e) => e.id === selected.encounterId)
    const serverSyncRes = await DoctorPortalDatabase.syncConsultationToServer(
      saved,
      currentEnc ? { dbAppointmentId: currentEnc.dbAppointmentId != null ? Number(currentEnc.dbAppointmentId) || undefined : undefined, chiefComplaint: currentEnc.chiefComplaint } : undefined,
      {
      soap: {
        subjective: selected.chiefComplaint || "",
        objective: selected.vitals ? JSON.stringify(selected.vitals) : "",
        assessment: diagnosis,
        plan: advice,
      },
      smartrxChecked: smartRx.state.status === "ready",
      smartrxAcks: acks,
      disposition,
    })
    const stillOpen = () => visitRef.current === selected.encounterId
    const fail = (message: string) => (stillOpen() ? setError(message) : toast.error(`${selected.patientName}: ${message}`))
    if (!serverSyncRes.ok) {
      fail(serverSyncRes.error || "The server did not accept the consultation.")
      return
    }
    if ((currentEnc as any)?.dbAppointmentId != null) {
      const dispRes = await DoctorPortalDatabase.saveDispositionToServer(
        (currentEnc as any).dbAppointmentId,
        disposition,
      )
      if (!dispRes.ok) {
        fail(dispRes.error || "The server did not accept the disposition.")
        return
      }
    }

    const result = dispatchConsultation(saved, doctor, targets, clearanceTokenRef.current)
    if (stillOpen()) setDispatchResult(result)
    if (result.errors.length) {
      fail(result.errors.join(" "))
    } else {
      // Ensure consultation is cleanly marked complete and moves patient out of active queue
      try {
        db.updateEncounter(selected.encounterId, {
          status: "Consultation Completed",
          furtherAction: cleanedLabTests.length > 0 ? "Laboratory" : cleanedMedications.length > 0 ? "Pharmacy" : "None",
        })
      } catch {}

      toast.success(`Consultation completed for ${selected.patientName}. Moved to Finished portal.`, {
        duration: 4000,
        id: `consultation-done-${selected.encounterId}`,
      })
      if (!stillOpen()) return
      resetSheet()
      setSelectedEncounterId(null)
      leaveBoard()
      setInboxTab("finished")
    }
  }

  /**
   * Digitise the sheet and send it in one action.
   *
   * The split runs first and its result is dispatched directly, rather than
   * relying on the state it sets -- a React state update is not visible to the
   * same tick, and the previous version worked around that by re-splitting the
   * text locally, which is how spoken words ended up being scanned for drugs.
   */
  const handleDigitiseAndSend = async () => {
    if (!consultation || !selected) return
    await runSplitOn({ goToReview: false })
    setTab("review")
  }

  /**
   * One click: digitise the sheet and send BOTH halves -- medicines to the pharmacy and
   * investigations to billing/lab -- then finish the consultation.
   */
  const handleDigitiseAndSendBoth = async () => {
    if (!consultation || !selected) return
    const result = await runSplitOn({ goToReview: false })
    if (!result) return
    if (!result.medications.length && !result.labTests.length) {
      setTab("review") // nothing was read: let the doctor fix the sheet instead of sending nothing
      return
    }
    void guardedDispatch({ pharmacy: true, lab: true }, { medications: result.medications, labTests: result.labTests })
  }

  // ── Rendering ─────────────────────────────────────────────────────────────

  return (
    <div className="flex-1 flex flex-col lg:h-full bg-[#F0F2F5] lg:overflow-hidden">
      {referenceDrawer}
      {ctxDrawer && (
        <ContextReconciliation
          conflicts={conflicts}
          resolutions={contextResolutions}
          patientLabel={`${selected?.patientName ?? "Patient"} · ${selected?.umr ?? ""}`}
          onResolve={resolveContext}
          onClose={() => setCtxDrawer(false)}
        />
      )}
      {engineDownDialog}
      {isSuperAdmin && onBackToOverview && (
        <div className="bg-[#0F172A] text-white px-4 lg:px-6 py-2 flex items-center justify-between border-b border-slate-700 shrink-0">
          <div className="flex items-center gap-2.5">
            <span className="px-2 py-0.5 rounded bg-blue-600 text-white font-bold text-[11.5px] uppercase tracking-wider">
              Super Admin Mode
            </span>
            <span className="text-[12px] text-slate-300">
              Inspecting consultation workspace for <strong className="text-white">{doctor.name}</strong> ({doctor.specialty} · {doctor.room})
            </span>
          </div>
          <button
            type="button"
            onClick={onBackToOverview}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded bg-[#1E293B] hover:bg-[#334155] text-white text-[12px] font-semibold transition-colors cursor-pointer border border-slate-600 shadow-sm"
          >
            <span>← Back to Complete Doctors Oversight & Patient Assignment</span>
          </button>
        </div>
      )}
      {focused && onExit && (
        <div className="bg-white border-b border-[#DDE2EC] px-4 lg:px-6 py-2.5 flex items-center justify-between shrink-0">
          <button type="button" onClick={onExit} className="text-[13px] font-semibold text-[#1B4FD8] hover:underline cursor-pointer">← Back to My Patients</button>
          <span className="text-[13px] font-bold text-[#0F172A]">Consultation</span>
          <span className="w-32" />
        </div>
      )}
      {!focused && <PortalHeader
        doctor={doctor}
        roleTitle={roleTitle}
        isSuperAdmin={isSuperAdmin}
        unreadCount={unreadCount}
        waitingCount={notifications.filter((n) => n.status !== "Under Consultation").length}
        inRoomCount={notifications.filter((n) => n.status === "Under Consultation").length}
        unclaimedCount={unassigned.length}
        seenTodayCount={finished.filter((n) => isToday(n.arrivedAt)).length}
        attentionCount={attentionCount}
        now={now}
        view={view}
        ipCount={ipCount}
        onView={(next) => {
          setView(next)
          if (next === "patient" && !selected && notifications.length)
            openPatient(notifications[0])
        }}
        onSwitchDoctor={(newDocId) => {
          if (onSwitchDoctor) {
            onSwitchDoctor(newDocId)
          } else {
            const nextDoc = getDoctorById(newDocId)
            if (nextDoc) {
              setDoctor(nextDoc)
              setSelectedEncounterId(null)
            }
          }
        }}
      />}

      {/* Below lg the inbox stacks above the workspace (capped height) and the
        page scrolls as one column instead of squeezing the workspace. */}
      <div className="flex-1 flex flex-col lg:flex-row lg:min-h-0">
        {view !== "ip" && !focused && <PatientInbox
          notifications={notifications}
          unassigned={unassigned}
          finished={finished}
          onClaim={claimPatient}
          selectedEncounterId={view === "patient" ? selectedEncounterId : null}
          tab={inboxTab}
          onTab={setInboxTab}
          notice={inboxNotice}
          onDismissNotice={() => setInboxNotice(null)}
          onSelect={openPatient}
          onMarkAllRead={() => DoctorPortalDatabase.markAllRead(doctor.id)}
          now={now}
          isOpen={patientsBarOpen}
          onToggleOpen={() => setPatientsBarOpen((v) => !v)}
        />}

        <div className="flex-1 flex flex-col min-w-0">
          {view === "ip" ? (
            <InpatientRounds doctor={doctor} readOnly={isSuperAdmin} now={now} onOpenErVisit={onOpenErVisit} />
          ) : view === "live" ? (
            <LiveBoard
              doctor={doctor}
              now={now}
              revision={revision}
              onOpenPatient={(encounterId) => openEncounter(encounterId)}
              onGoToSheet={(encounterId) => openEncounter(encounterId, "sheet")}
              onOpenErVisit={onOpenErVisit}
            />
          ) : !selected ? (
            <EmptyWorkspace
              unreadCount={unreadCount}
              onBackToBoard={leaveBoard}
            />
          ) : (
            <>
              {tab !== "patient" && (
                <PatientBanner
                  notification={selected}
                  consultation={consultation}
                  onStartConsultation={startConsultation}
                />
              )}

              {/* Step rail */}
              <ol className="bg-white border-b border-[#E2E8F0] px-4 lg:px-5 py-2.5 flex items-center gap-1 overflow-x-auto">
                {TABS.map((t, index) => {
                  const isActive = tab === t.key
                  const currentIndex = TABS.findIndex((x) => x.key === tab)
                  const isPast = index < currentIndex
                  const badge =
                    t.key === "voice"
                      ? transcript.length
                      : t.key === "review"
                        ? medications.length + labTests.length
                        : 0

                  return (
                    <li
                      key={t.key}
                      className="flex items-center gap-1 min-w-max"
                    >
                      {index > 0 && (
                        <span
                          aria-hidden
                          className={`w-6 h-px ${
                            isPast || isActive ? "bg-[#1B4FD8]" : "bg-[#E2E8F0]"
                          }`}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => setTab(t.key)}
                        title={t.hint}
                        aria-current={isActive ? "step" : undefined}
                        className={`group flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-full border transition-colors cursor-pointer ${
                          isActive
                            ? "bg-[#1B4FD8] border-[#1B4FD8] text-white"
                            : isPast
                              ? "bg-white border-[#BFDBFE] text-[#1E40AF] hover:bg-[#EFF6FF]"
                              : "bg-white border-[#E2E8F0] text-[#64748B] hover:border-[#CBD5E1]"
                        }`}
                      >
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold ${
                            isActive
                              ? "bg-white/20 text-white"
                              : isPast
                                ? "bg-[#DBEAFE] text-[#1D4ED8]"
                                : "bg-[#F1F5F9] text-[#526276]"
                          }`}
                        >
                          {isPast ? "✓" : t.stepNum}
                        </span>
                        <span className="text-[12px] font-semibold whitespace-nowrap">
                          <span className="lg:hidden">{t.short}</span>
                          <span className="hidden lg:inline">{t.label}</span>
                        </span>
                        {badge > 0 && (
                          <span
                            className={`text-[11px] font-bold font-mono px-1.5 rounded-full ${
                              isActive
                                ? "bg-white text-[#1B4FD8]"
                                : "bg-[#EFF6FF] text-[#1B4FD8]"
                            }`}
                          >
                            {badge}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ol>

              {error && (
                <div className="mx-5 mt-4 bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] text-[12.5px] px-3.5 py-2.5 rounded flex items-start gap-2">
                  <span className="font-bold">⚠</span>
                  <span className="flex-1">{error}</span>
                  <button
                    type="button"
                    onClick={() => setError(null)}
                    className="font-bold text-[#B45309]"
                  >
                    ✕
                  </button>
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-5">
                {tab === "patient" && context && (
                  <PatientContextPanel
                    notification={selected}
                    context={context}
                    labOrders={patientLabOrders}
                    recordedAllergies={allergyTexts(allergies, false)}
                    noKnownAllergy={noKnownAllergy}
                    reportedAllergies={reportedReactions.map((r) => r.drug)}
                    conflictCount={conflicts.length}
                    contextConfirmed={contextConfirmed}
                    onOpenContext={conflicts.length ? () => setCtxDrawer(true) : undefined}
                    hasConsultation={!!voiceSummary}
                    onProceed={startConsultation}
                    onOpenPrescription={() => {
                      setPatientsBarOpen(false)
                      setTab("sheet")
                    }}
                  />
                )}

                {tab === "voice" && (
                  <ConsultationConversation
                    key={`voice-${selected.encounterId}`}
                    notification={selected}
                    doctor={doctor}
                    turns={transcript}
                    durationSeconds={voiceDuration}
                    summary={voiceSummary}
                    factReviews={factReviews}
                    onFactReview={reviewFact}
                    conflicts={conflicts}
                    contextConfirmed={contextConfirmed}
                    onConfirmContext={() => setCtxDrawer(true)}
                    reportedReactions={reportedReactions}
                    onRecordReaction={recordReaction}
                    onDismissReaction={dismissReaction}
                    historySummary={{
                      diagnoses: Array.from(
                        new Set(
                          [
                            ...(context?.consultations || []).map((c) => c.diagnosis).filter(Boolean),
                            ...(context?.previousVisits || []).map((v) => v.diagnosis).filter(Boolean),
                          ] as string[],
                        ),
                      ),
                      medications: Array.from(
                        new Set(
                          (context?.consultations || [])
                            .flatMap((c) => c.medications || [])
                            .map((m) => [m.name, m.strength].filter(Boolean).join(" ").trim())
                            .filter(Boolean),
                        ),
                      ),
                      allergies: (allergies || []).map((a) => a.text).filter(Boolean),
                    }}
                    onApplyDiagnosis={(d) => setDiagnosis(d)}
                    onTurns={handleTranscript}
                    onBack={() => setTab("patient")}
                    onProceed={() => {
                      if (!diagnosis) {
                        const inferred =
                          voiceSummary?.assessment ||
                          voiceSummary?.chiefComplaint ||
                          voiceSummary?.symptoms?.[0]?.term ||
                          ""
                        if (inferred) setDiagnosis(inferred)
                      }
                      setTab("sheet")
                    }}
                  />
                )}

                {tab === "sheet" && (
                  <PrescriptionSheetStep
                    // Re-keyed per visit so panel state (the optional video
                    // disclosure) starts fresh for each patient.
                    key={selected.encounterId}
                    notification={selected}
                    doctor={doctor}
                    diagnosis={diagnosis}
                    onDiagnosis={setDiagnosis}
                    safetyPanel={safetyPanel}
                    smartRxPatient={smartRxPatient}
                    voiceSummary={voiceSummary}
                    transcript={transcript}
                    onTranscript={handleTranscript}
                    aiStatus={aiStatus}
                    sheetMode={sheetMode}
                    onSheetMode={setSheetMode}
                    sheetText={sheetText}
                    onSheetText={(value) => {
                      setSheetText(value)
                      if (consultation)
                        DoctorPortalDatabase.updateConsultation(
                          consultation.id,
                          { rawText: value },
                        )
                    }}
                    whiteboardImage={whiteboardImage}
                    onWhiteboardCommit={handleWhiteboardCommit}
                    uploadedRx={uploadedRx}
                    onRemoveUploadedRx={() => {
                      setUploadedRx(null)
                      if (consultation)
                        DoctorPortalDatabase.updateConsultation(
                          consultation.id,
                          { uploadedPrescription: undefined },
                        )
                    }}
                    video={video}
                    persistedVideo={consultation?.video}
                    rxInputRef={rxInputRef}
                    videoInputRef={videoInputRef}
                    onRxUpload={handleRxUpload}
                    onVideoSelected={handleVideoSelected}
                    onRemoveVideo={() => {
                      if (videoUrlRef.current)
                        URL.revokeObjectURL(videoUrlRef.current)
                      videoUrlRef.current = null
                      setVideo(null)
                      if (consultation)
                        DoctorPortalDatabase.updateConsultation(
                          consultation.id,
                          { video: undefined },
                        )
                    }}
                    splitting={splitting}
                    split={split}
                    medications={medications}
                    onMedications={setMedications}
                    labTests={labTests}
                    onRunSplit={runSplit}
                    onDigitiseAndSend={handleDigitiseAndSend}
                    onDigitiseAndSendBoth={handleDigitiseAndSendBoth}
                    onBackToVoice={() => setTab("voice")}
                    onStartFresh={() => {
                      setSheetMode("type")
                      setSheetText("")
                      setWhiteboardImage(null)
                      setUploadedRx(null)
                      setSplit(null)
                      setMedications([])
                      setLabTests([])
                      setError(null)
                      if (consultation) {
                        DoctorPortalDatabase.updateConsultation(
                          consultation.id,
                          {
                            rawText: "",
                            whiteboardImage: undefined,
                            uploadedPrescription: undefined,
                            medications: [],
                            labTests: [],
                            unclassified: [],
                          },
                        )
                      }
                    }}
                  />
                )}

                {tab === "review" && (
                  <div className="space-y-4">
                    <div className="bg-white border border-[#E2E8F0] p-4 rounded-sm space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-[13px] font-bold text-[#0F172A]">
                          Finish Consultation Disposition
                        </h3>
                        <select
                          aria-label="Disposition action"
                          value={disposition.action}
                          onChange={(e) =>
                            setDisposition((prev) => ({
                              ...prev,
                              action: e.target.value as ConsultationDispositionPayload["action"],
                            }))
                          }
                          className="h-9 px-3 border border-[#CBD5E1] bg-white text-[13px] font-semibold"
                        >
                          <option value="discharge">Discharge Home</option>
                          <option value="follow_up">Schedule Follow-up</option>
                          <option value="admit">Admit to IPD</option>
                          <option value="refer">Refer to Specialist</option>
                        </select>
                      </div>

                      {disposition.action === "follow_up" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="date"
                            value={disposition.follow_up_date || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, follow_up_date: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                          <input
                            type="text"
                            placeholder="Follow-up instructions"
                            value={disposition.notes || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, notes: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                        </div>
                      )}

                      {disposition.action === "admit" && (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <input
                            type="text"
                            placeholder="Concern Doctor*"
                            value={disposition.concern_doctor || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, concern_doctor: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                          <input
                            type="text"
                            placeholder="Bed / Ward Request (e.g. General Ward, ICU)"
                            value={disposition.bed_request?.ward || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({
                                ...prev,
                                bed_request: { ...prev.bed_request, ward: e.target.value },
                              }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                          <input
                            type="text"
                            placeholder="Admission notes"
                            value={disposition.notes || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, notes: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                        </div>
                      )}

                      {disposition.action === "refer" && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <input
                            type="text"
                            placeholder="Referred Doctor / Department"
                            value={disposition.referred_to || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, referred_to: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                          <input
                            type="text"
                            placeholder="Referral reason"
                            value={disposition.notes || ""}
                            onChange={(e) =>
                              setDisposition((prev) => ({ ...prev, notes: e.target.value }))
                            }
                            className="h-9 px-3 border border-[#CBD5E1] text-[13px]"
                          />
                        </div>
                      )}
                    </div>

                    <ReviewAndDispatch
                    split={split}
                    splitting={splitting}
                    diagnosis={diagnosis}
                    advice={advice}
                    onDiagnosis={setDiagnosis}
                    onAdvice={setAdvice}
                    medications={medications}
                    labTests={labTests}
                    onMedications={setMedications}
                    onLabTests={handleLabTestsChange}
                    voiceSummary={voiceSummary}
                    consultation={consultation}
                    canDispatch={canDispatch}
                    pending={pending}
                    dispatchResult={dispatchResult}
                    onDispatch={guardedDispatch}
                    dispatchBusy={dispatchBusy}
                    safetyPanel={safetyPanel}
                    aiReview={aiReview}
                    authorisation={authorisation}
                    patientName={selected.patientName}
                    patientAge={Number.isFinite(selected.age) ? selected.age : undefined}
                    patientSex={selected.sex}
                    smartRxState={smartRx.state}
                    allergies={allergies}
                    noKnownAllergy={noKnownAllergy}
                    details={effectiveDetails}
                    onAddAllergy={handleAddAllergy}
                    onSetNoKnownAllergy={setNoKnownAllergy}
                    onUpdateDetails={(patch) => setDetails((prev) => ({ ...prev, ...patch }))}
                    onBackToSheet={() => setTab("sheet")}
                    onNextPatient={() => {
                      const nextWaiting = notifications.find(
                        (n) =>
                          n.encounterId !== selected.encounterId &&
                          n.status !== "Consultation Completed" &&
                          n.status !== "Under Consultation",
                      )
                      if (nextWaiting) {
                        openPatient(nextWaiting)
                      } else {
                        leaveBoard()
                      }
                    }}
                  />
                  </div>
                )}

                {tab === "timeline" && (
                  <UnifiedTimeline
                    visitEvents={timelineEvents}
                    patient={{ patientId: selected.umr, encounterId: selected.encounterId }}
                    refreshKey={`${timelineKey}:${factReviews ? Object.keys(factReviews).length : 0}`}
                    loading={timelineLoading}
                    onRefresh={refreshTimeline}
                  />
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Header ───────────────────────────────────────────────────────────────────

type InboxTab = "queue" | "unclaimed" | "finished"

function isToday(iso: string): boolean {
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return false
  const d = new Date(t)
  const n = new Date()
  return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()
}

const doctorInitials = (name: string) =>
  name
    .replace(/^Dr\.?\s*/i, "")
    .split(/[\s.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("")

function PortalHeader({
  doctor,
  roleTitle,
  isSuperAdmin = false,
  unreadCount,
  waitingCount,
  inRoomCount,
  unclaimedCount,
  seenTodayCount,
  attentionCount,
  now,
  view,
  ipCount,
  onView,
  onSwitchDoctor,
}: {
  doctor: DoctorAccount
  roleTitle?: string
  isSuperAdmin?: boolean
  unreadCount: number
  waitingCount: number
  inRoomCount: number
  unclaimedCount: number
  seenTodayCount: number
  attentionCount: number
  now: number
  view: "live" | "patient" | "ip"
  ipCount: number
  onView: (view: "live" | "patient" | "ip") => void
  onSwitchDoctor?: (doctorId: string) => void
}) {
  const [isLeaveModalOpen, setIsLeaveModalOpen] = useState(false)
  const stats: { label: string ;value: number ;tone: string }[] = [
    { label: "Waiting", value: waitingCount, tone: waitingCount ? "text-[#C2410C]" : "text-[#0F172A]" },
    { label: "In room", value: inRoomCount, tone: inRoomCount ? "text-[#1D4ED8]" : "text-[#0F172A]" },
    { label: "Unclaimed", value: unclaimedCount, tone: unclaimedCount ? "text-[#B45309]" : "text-[#0F172A]" },
    { label: "Seen today", value: seenTodayCount, tone: "text-[#0F172A]" },
  ]

  return (
    <div className="bg-white border-b border-[#DDE2EC] px-4 lg:px-6 py-3 flex flex-wrap items-center gap-x-5 gap-y-3 flex-shrink-0">
      <div className="flex items-center gap-3 min-w-0">
        <div className="w-11 h-11 rounded-full bg-gradient-to-br from-[#1B4FD8] to-[#1E3A8A] text-white flex items-center justify-center text-[15px] font-bold shrink-0">
          {doctorInitials(doctor.name)}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-[15.5px] font-bold text-[#0F172A] leading-tight truncate">{doctor.name}</h1>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] text-[11.5px] font-bold bg-[#EEF2FF] text-[#4338CA] border border-[#C7D2FE]">
              <span className="w-1.5 h-1.5 rounded-full bg-[#4F46E5]" />
              {roleTitle ? `Individual ${roleTitle} Workspace` : "Individual Doctor Workspace"}
            </span>
          </div>
          <p className="text-[12px] text-[#64748B] truncate mt-0.5">
            {doctor.specialty} · {doctor.room} · {roleTitle && (!doctor.qualification || doctor.qualification === "Consultant Physician") ? roleTitle : doctor.qualification}
          </p>
        </div>
      </div>

      <div className="hidden md:flex items-stretch divide-x divide-[#EEF1F6] rounded-none border border-[#EEF1F6] bg-[#F8FAFC]">
        {stats.map((st) => (
          <div key={st.label} className="px-3 py-1.5 text-center min-w-[70px]">
            <div className={`text-[16px] font-bold leading-none tabular-nums ${st.tone}`}>{st.value}</div>
            <div className="text-[11.5px] text-[#64748B] mt-1">{st.label}</div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2 ml-auto flex-wrap">
        {!isSuperAdmin && <DoctorAvailabilityBar />}
        <div className="flex p-0.5 rounded-none bg-[#F1F5F9]" role="tablist" aria-label="Workspace view">
          {[
            { key: "live" as const, label: "Live board", badge: attentionCount },
            { key: "patient" as const, label: "Patient", badge: 0 },
            { key: "ip" as const, label: "IP patients", badge: ipCount, neutral: true },
          ].map((option) => (
            <button
              key={option.key}
              type="button"
              role="tab"
              aria-selected={view === option.key}
              onClick={() => onView(option.key)}
              className={`h-8 px-3 text-[12.5px] font-semibold rounded-none transition-colors flex items-center gap-1.5 cursor-pointer ${
                view === option.key
                  ? "bg-white text-[#1B4FD8] shadow-[0_1px_2px_rgba(15,23,42,0.08)]"
                  : "text-[#526276] hover:text-[#334155]"
              }`}
            >
              {option.key === "live" && <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A] animate-pulse" />}
              {option.label}
              {option.badge > 0 && (
                <span className={`text-[11px] font-bold px-1.5 rounded-full ${"neutral" in option && option.neutral ? "bg-[#DBEAFE] text-[#1E40AF]" : "bg-[#FEE2E2] text-[#B91C1C]"}`}>{option.badge}</span>
              )}
            </button>
          ))}
        </div>
        {unreadCount > 0 && (
          <span className="h-8 px-2.5 rounded-none bg-[#EFF6FF] text-[#1D4ED8] text-[12px] font-semibold inline-flex items-center gap-1.5" title="New appointments you have not opened yet">
            <Icon.Bell className="w-3.5 h-3.5" /> {unreadCount} new
          </span>
        )}
        <button
          type="button"
          onClick={() => setIsLeaveModalOpen(true)}
          className="h-8 px-3 text-[12.5px] font-semibold rounded-none border border-[#DDE2EC] bg-white text-[#334155] hover:bg-[#F8FAFC] inline-flex items-center gap-1.5 cursor-pointer"
          title="Apply for clinical or personal leave"
        >
          <Icon.Calendar className="w-3.5 h-3.5 text-[#64748B]" /> Apply leave
        </button>
        <div className="hidden sm:block text-right pl-1">
          <div className="text-[13px] font-semibold text-[#0F172A] tabular-nums leading-tight">
            {new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
          </div>
          <div className="text-[11.5px] text-[#526276]">
            {new Date(now).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
          </div>
        </div>
      </div>

      {isLeaveModalOpen && (
        <ApplyLeaveModal
          isOpen={isLeaveModalOpen}
          onClose={() => setIsLeaveModalOpen(false)}
          loggedInStaffId={doctor.staffId}
          loggedInStaffName={doctor.name}
          isSelfService={true}
        />
      )}
    </div>
  )
}

// ── Inbox ────────────────────────────────────────────────────────────────────

/** Where the patient physically is, in the doctor's terms. */
function queueState(status: DoctorNotification["status"]): { label: string ;className: string } | null {
  switch (status) {
    case "Doctor Assigned":
      return { label: "With the nurse · vitals pending", className: "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]" }
    case "In Queue":
    case "Vitals Recorded":
    case "Awaiting Consultation":
      return { label: "Ready for you", className: "bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]" }
    case "Under Consultation":
      return { label: "In your room", className: "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]" }
    default:
      return null
  }
}

const MEDICAL_ACRONYMS: Record<string, string[]> = {
  bp: ["blood pressure", "hypertension", "htn", "hypotension"],
  htn: ["hypertension", "high bp", "blood pressure"],
  dm: ["diabetes", "sugar", "diabetic", "t2dm", "t1dm"],
  ha: ["headache", "migraine", "cephalea"],
  fvr: ["fever", "pyrexia", "febrile", "temperature"],
  sob: ["shortness of breath", "breathlessness", "dyspnea", "asthma"],
  cp: ["chest pain", "angina", "cardiac"],
  ap: ["abdominal pain", "stomach pain", "abdomen"],
  cf: ["cough", "cold", "flu", "respiratory"],
  cgh: ["cough", "cold"],
  uti: ["urinary", "urine", "burning micturition", "dysuria"],
  vom: ["vomiting", "emesis", "nausea"],
  gen: ["general", "routine", "checkup"],
}

function matchesDoctorQuery(n: DoctorNotification, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true

  const norm = (s?: string) => (s || "").toLowerCase().replace(/[^a-z0-9]/g, "")
  const qClean = norm(q)
  if (!qClean) return true

  const pName = n.patientName.toLowerCase()
  const umr = n.umr.toLowerCase()
  const op = (n.opNumber || "").toLowerCase()
  const complaint = (n.chiefComplaint || "").toLowerCase()
  const dept = (n.dept || "").toLowerCase()

  // 1. Direct substrings
  if (pName.includes(q) || umr.includes(q) || op.includes(q) || complaint.includes(q) || dept.includes(q)) {
    return true
  }

  // 2. Normalized alphanumeric search (ignores hyphens, slashes, spaces)
  if (norm(pName).includes(qClean) || norm(umr).includes(qClean) || norm(op).includes(qClean) || norm(complaint).includes(qClean)) {
    return true
  }

  // 3. Prefix matching (starting 3-4 letters)
  const tokens = pName.split(/\s+/).concat(complaint.split(/[\s,;/]+/), umr.split(/[-_]/))
  for (const t of tokens) {
    if (t.startsWith(q) || (q.length >= 3 && t.startsWith(q.slice(0, 3))) || (q.length >= 4 && t.startsWith(q.slice(0, 4)))) {
      return true
    }
  }

  // 4. Medical acronym expansion
  const expansions = MEDICAL_ACRONYMS[q] || MEDICAL_ACRONYMS[qClean] || []
  for (const exp of expansions) {
    if (complaint.includes(exp) || pName.includes(exp)) {
      return true
    }
  }

  return false
}

function PatientInbox({
  notifications,
  unassigned,
  finished,
  onClaim,
  selectedEncounterId,
  tab,
  onTab,
  notice,
  onDismissNotice,
  onSelect,
  onMarkAllRead,
  now,
  isOpen = true,
  onToggleOpen,
}: {
  notifications: DoctorNotification[]
  unassigned: DoctorNotification[]
  finished: DoctorNotification[]
  onClaim: (notification: DoctorNotification) => void
  selectedEncounterId: string | null
  tab: InboxTab
  onTab: (tab: InboxTab) => void
  notice: { ok: boolean ;text: string } | null
  onDismissNotice: () => void
  onSelect: (notification: DoctorNotification) => void
  onMarkAllRead: () => void
  now: number
  isOpen?: boolean
  onToggleOpen?: () => void
}) {
  const [query, setQuery] = useState("")
  const [queueFilter, setQueueFilter] = useState<"all" | "waiting" | "room">("all")
  const q = query.trim()
  const waitingList = notifications.filter((n) => n.status !== "Under Consultation")
  const roomList = notifications.filter((n) => n.status === "Under Consultation")
  const lists: Record<InboxTab, DoctorNotification[]> = {
    queue: queueFilter === "waiting" ? waitingList : queueFilter === "room" ? roomList : notifications,
    unclaimed: unassigned,
    finished,
  }
  const shown = lists[tab].filter((n) => matchesDoctorQuery(n, query))
  const empty: Record<InboxTab, { title: string ;text: string }> = {
    queue: { title: "No patients waiting", text: "Patients appointed to you appear here the moment reception assigns them." },
    unclaimed: { title: "Nobody unclaimed", text: "Patients in your specialty who have no doctor yet appear here for you to take." },
    finished: { title: "No finished visits", text: "Visits you complete are kept here for reference." },
  }

  if (!isOpen) {
    return (
      <aside className="w-full lg:w-11 flex-shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#DDE2EC] flex lg:flex-col items-center justify-between lg:justify-start py-2 px-3 lg:px-0 lg:py-3 gap-2">
        <button
          type="button"
          onClick={onToggleOpen}
          title="Open My patients"
          aria-label="Open My patients"
          className="inline-flex items-center justify-center w-8 h-8 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] text-[#334155] hover:border-[#1B4FD8] hover:text-[#1B4FD8] cursor-pointer transition-colors"
        >
          <PanelLeftOpen className="w-4 h-4" />
        </button>
        <span className="text-[11px] font-semibold text-[#64748B] lg:[writing-mode:vertical-rl] lg:rotate-180 select-none">
          My patients ({notifications.length})
        </span>
      </aside>
    )
  }

  return (
    <aside className="w-full lg:w-[340px] max-h-[50dvh] lg:max-h-none flex-shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-[#DDE2EC] flex flex-col min-h-0">
      <div className="px-3.5 pt-3 pb-2.5 border-b border-[#EEF1F6] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-[#0F9488] flex-shrink-0" />
            <h2 className="text-[14px] font-bold text-[#0F172A] whitespace-nowrap">
              Patient Queue ({notifications.length})
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-[#DCFCE7] px-2 py-0.5 text-[11.5px] font-semibold text-[#15803D] flex-shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-[#16A34A]" /> Live
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            {tab === "queue" && notifications.some((n) => !n.read) && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className="text-[11px] text-[#1B4FD8] font-semibold hover:underline cursor-pointer whitespace-nowrap"
              >
                Mark read
              </button>
            )}
            {onToggleOpen && (
              <button
                type="button"
                onClick={onToggleOpen}
                title="Close Patient Queue"
                aria-label="Close Patient Queue"
                className="inline-flex items-center justify-center w-7 h-7 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] hover:border-[#1B4FD8] hover:text-[#1B4FD8] cursor-pointer transition-colors"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        <div className="relative">
          <Icon.Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#526276]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, MRN or OP no."
            aria-label="Search my patients"
            className="w-full h-9 pl-8 pr-3 rounded-lg border border-[#DDE2EC] bg-[#F8FAFC] text-[12.5px] focus:outline-none focus:border-[#1B4FD8] focus:bg-white"
          />
        </div>
        <div className="flex items-center gap-1 overflow-x-auto pb-0.5 no-scrollbar" role="tablist" aria-label="Patient lists">
          {(
            [
              ["queue", "all", "All", notifications.length],
              ["queue", "waiting", "Waiting", waitingList.length],
              ["queue", "room", "In Room", roomList.length],
              ["finished", "all", "Done", finished.length],
              ["unclaimed", "all", "Unclaimed", unassigned.length],
            ] as const
          ).map(([key, filter, label, count]) => {
            const selected = tab === key && (key !== "queue" || queueFilter === filter)
            return (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => {
                  onTab(key)
                  if (key === "queue") setQueueFilter(filter as "all" | "waiting" | "room")
                }}
                className={`px-2 py-1 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  selected
                    ? "bg-[#EFF6FF] text-[#1B4FD8] border border-[#BFDBFE]"
                    : "text-[#475569] hover:bg-[#F8FAFC] border border-transparent"
                }`}
              >
                {label} ({count})
              </button>
            )
          })}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={`mx-3 mt-3 rounded-none border px-3 py-2 text-[12px] flex items-start gap-2 ${
            notice.ok ? "bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]" : "bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]"
          }`}
        >
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={onDismissNotice} className="font-bold cursor-pointer" aria-label="Dismiss">×</button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {shown.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <Users size={24} className="mx-auto text-[#CBD5E1]" />
            <p className="text-[12.5px] font-semibold text-[#334155] mt-2">{q ? `No match for "${query.trim()}"` : empty[tab].title}</p>
            <p className="text-[11.5px] text-[#526276] mt-1">{q ? "Try a UMR, an OP number or part of the name." : empty[tab].text}</p>
          </div>
        ) : (
          shown.map((notification) => {
            const active = notification.encounterId === selectedEncounterId
            const state = tab === "finished" ? null : queueState(notification.status)
            const waitingMinutes = Math.max(0, Math.floor((now - (Date.parse(notification.arrivedAt) || now)) / 60000))
            const inRoom = notification.status === "Under Consultation"
            const isOverdue = tab === "queue" && waitingMinutes >= LONG_WAIT_MINUTES
            const isReady = notification.status === "In Queue" || notification.status === "Vitals Recorded" || notification.status === "Awaiting Consultation"
            const isNurse = notification.status === "Doctor Assigned"

            const avatarBg = inRoom
              ? gradient(TONE.blue)
              : isOverdue
              ? gradient(TONE.red)
              : isReady
              ? gradient(TONE.green)
              : isNurse
              ? gradient(TONE.amber)
              : tab === "unclaimed"
              ? gradient(TONE.orange)
              : gradient(TONE.slate)

            const card = (
              <>
                <div className="flex items-start gap-2.5">
                  <span
                    className="w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 text-white shadow-xs"
                    style={{ background: avatarBg }}
                  >
                    {notification.patientName.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {!notification.read && tab === "queue" && (
                        <span className="w-2 h-2 rounded-full bg-[#2563EB] ring-2 ring-blue-300 animate-pulse shrink-0" aria-label="New" />
                      )}
                      <span className="font-bold text-[13px] text-[#0F172A] truncate">{notification.patientName}</span>
                      <span
                        className={`ml-auto text-[11px] font-semibold px-1.5 py-[1px] rounded-none border shrink-0 ${
                          notification.isNewPatient ? "bg-[#DCFCE7] text-[#15803D] border-[#BBF7D0]" : "bg-[#EEF2FF] text-[#4338CA] border-[#C7D2FE]"
                        }`}
                      >
                        {notification.isNewPatient ? "New" : "Revisit"}
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-[#64748B] mt-0.5 truncate">
                      {[notification.umr, notification.opNumber, `${notification.age || "—"}${notification.sex?.[0] || ""}`, tab !== "queue" ? notification.dept : ""].filter(Boolean).join(" · ")}
                    </div>
                    <p className="text-[12px] text-[#334155] mt-1 line-clamp-2">{notification.chiefComplaint || "No chief complaint recorded"}</p>
                    <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                      {inRoom ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#DBEAFE] text-[#1D4ED8] border border-[#BFDBFE] animate-pulse">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB]" />
                          In Room
                        </span>
                      ) : state ? (
                        <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full border ${state.className}`}>
                          {state.label}
                        </span>
                      ) : null}

                      {tab === "finished" && (
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#15803D] border border-[#BBF7D0]">
                          {notification.status}
                        </span>
                      )}

                      <span
                        className={`ml-auto text-[11.5px] tabular-nums ${
                          tab === "finished"
                            ? "text-[#64748B] bg-slate-100 px-2 py-0.5 rounded-full"
                            : inRoom
                            ? "bg-[#DBEAFE] text-[#1D4ED8] font-bold px-2 py-0.5 rounded-full border border-[#BFDBFE]"
                            : isOverdue
                            ? "bg-[#FEE2E2] text-[#B91C1C] font-bold px-2 py-0.5 rounded-full border border-[#FECACA] animate-pulse"
                            : isReady
                            ? "bg-[#DCFCE7] text-[#15803D] font-medium px-2 py-0.5 rounded-full border border-[#BBF7D0]"
                            : "bg-[#F8FAFC] text-[#475569] font-medium px-2 py-0.5 rounded-full border border-[#E2E8F0]"
                        }`}
                      >
                        {tab === "finished"
                          ? Number.isFinite(Date.parse(notification.arrivedAt))
                            ? new Date(notification.arrivedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
                            : ""
                          : `${inRoom ? "in room" : "wait"} ${formatElapsed(notification.arrivedAt, now)}`}
                      </span>
                    </div>
                  </div>
                </div>
              </>
            )
            return tab === "unclaimed" ? (
              <div key={notification.id} className="rounded-none border border-[#FDE68A] bg-gradient-to-br from-[#FFFDF5] to-[#FEF3C7]/20 p-3 shadow-xs">
                {card}
                <button
                  type="button"
                  onClick={() => onClaim(notification)}
                  className="mt-2.5 w-full h-8 rounded-none bg-[#1B4FD8] text-white text-[12px] font-semibold hover:bg-[#1740B4] cursor-pointer shadow-xs transition-colors"
                >
                  Take patient
                </button>
              </div>
            ) : (
              <button
                key={notification.id}
                type="button"
                onClick={() => onSelect(notification)}
                className={`w-full text-left rounded-none border px-3 py-2.5 transition-all cursor-pointer border-l-[4px] ${
                  active
                    ? "bg-white border-[#2563EB] ring-2 ring-[#2563EB]/30 shadow-sm"
                    : inRoom
                    ? "border-l-[#2563EB] bg-[#F0F7FF] border-[#BFDBFE] hover:shadow-xs"
                    : isOverdue
                    ? "border-l-[#DC2626] bg-[#FEF2F2]/40 border-[#FECACA] hover:shadow-xs"
                    : isReady
                    ? "border-l-[#16A34A] bg-[#F0FDF4]/30 border-[#BBF7D0] hover:shadow-xs"
                    : isNurse
                    ? "border-l-[#D97706] bg-[#FFFBEB]/30 border-[#FDE68A] hover:shadow-xs"
                    : "border-l-[#64748B] bg-white border-[#EEF1F6] hover:border-[#DDE2EC] hover:bg-[#FAFBFD]"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="w-10 h-10 rounded-full bg-[#DBEAFE] text-[#1D4ED8] flex items-center justify-center text-[12px] font-bold shrink-0">
                    {notification.patientName.split(" ").map((p) => p[0]).join("").slice(0, 2).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {!notification.read && tab === "queue" && <span className="w-2 h-2 rounded-full bg-[#2563EB] shrink-0" aria-label="New" />}
                      <span className="font-bold text-[14px] text-[#0F172A] truncate">{notification.patientName}</span>
                    </div>
                    <div className="text-[11.5px] text-[#475569] mt-0.5 truncate">
                      MRN: {notification.umr} <span className="px-1">|</span> {notification.age || "—"} yrs, {notification.sex || "—"}
                    </div>
                    {notification.chiefComplaint && <div className="text-[11.5px] text-[#475569] mt-0.5 truncate">{notification.chiefComplaint}</div>}
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className="text-[11.5px] font-semibold text-[#334155] tabular-nums">
                      {Number.isFinite(Date.parse(notification.arrivedAt))
                        ? new Date(notification.arrivedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
                        : ""}
                    </span>
                    <span
                      className={`text-[11.5px] font-semibold px-2.5 py-0.5 rounded-full ${
                        tab === "finished"
                          ? "bg-[#DCFCE7] text-[#15803D]"
                          : inRoom
                          ? "bg-[#DCFCE7] text-[#15803D]"
                          : isOverdue
                          ? "bg-[#FEE2E2] text-[#B91C1C]"
                          : "bg-[#DBEAFE] text-[#1D4ED8]"
                      }`}
                    >
                      {tab === "finished" ? "Completed" : inRoom ? "In Progress" : isOverdue ? `Waiting ${formatElapsed(notification.arrivedAt, now)}` : "Waiting"}
                    </span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-[#526276] shrink-0" />
                </div>
              </button>
            )
          })
        )}
      </div>
    </aside>
  )
}

function EmptyWorkspace({
  unreadCount,
  onBackToBoard,
}: {
  unreadCount: number
  onBackToBoard: () => void
}) {
  return (
    <div className="flex-1 flex items-center justify-center p-10">
      <div className="text-center max-w-md">
        <div className="w-14 h-14 mx-auto rounded-none bg-[#EFF6FF] border border-[#DBEAFE] flex items-center justify-center">
          <Icon.Stethoscope className="w-6 h-6 text-[#1B4FD8]" />
        </div>
        <h2 className="mt-4 text-[16px] font-semibold text-[#0F172A]">Select a patient to begin</h2>
        <p className="text-[12.5px] text-[#64748B] mt-1.5">
          {unreadCount > 0
            ? `${unreadCount} new appointment${unreadCount === 1 ? "" : "s"} waiting on the left. Opening one shows their symptoms, plus an admit card if they are new or their full history if they have been here before.`
            : "Patients appointed to you appear in the list on the left, with their symptoms attached."}
        </p>
        <button
          type="button"
          onClick={onBackToBoard}
          className="mt-4 h-9 px-4 rounded-none border border-[#DDE2EC] bg-white text-[12.5px] font-medium text-[#334155] hover:bg-[#F8FAFC] cursor-pointer"
        >
          Back to the live board
        </button>
      </div>
    </div>
  )
}

// ── Patient banner ───────────────────────────────────────────────────────────

function PatientBanner({
  notification,
  consultation,
  onStartConsultation,
}: {
  notification: DoctorNotification
  consultation?: ConsultationRecord
  onStartConsultation: () => void
}) {
  const dispatched = consultation?.dispatch === "Dispatched"
  return (
    <div className="bg-white border-b border-[#DDE2EC] px-5 py-3 flex flex-wrap items-center justify-between gap-3 shadow-xs">
      <div className="flex items-center gap-3 min-w-0">
        <div
          className="w-11 h-11 rounded-full flex items-center justify-center font-bold text-[14px] text-white shadow-sm flex-shrink-0"
          style={{ background: gradient(TONE.blue) }}
        >
          {notification.patientName
            .split(" ")
            .map((p) => p[0])
            .join("")
            .slice(0, 2)}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 className="text-[15px] font-bold text-gray-900 truncate">
              {notification.patientName}
            </h2>
            <span
              className={`text-[11.5px] font-bold px-2 py-0.5 rounded-full border ${
                notification.isNewPatient
                  ? "bg-[#DCFCE7] text-[#15803D] border-[#BBF7D0]"
                  : "bg-[#EEF2FF] text-[#4338CA] border-[#C7D2FE]"
              }`}
            >
              {notification.isNewPatient ? "New Patient" : "Revisit"}
            </span>
            <StatusBadge status={notification.status} />
          </div>
          <div className="text-[11.5px] text-[#64748B] font-mono flex items-center gap-2 flex-wrap mt-0.5">
            <span>
              {notification.umr} · {notification.opNumber} · {notification.age}{" "}
              yrs {notification.sex} · {notification.dept} · {notification.room}
            </span>
            {notification.vitals && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-[#EFF6FF] text-[#1E40AF] px-2 py-0.5 rounded border border-[#BFDBFE]">
                  <span className="font-bold text-[#2563EB]">BP:</span>
                  {notification.vitals.bp || "--"}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-[#FFF1F2] text-[#9F1239] px-2 py-0.5 rounded border border-[#FECDD3]">
                  <span className="font-bold text-[#BE123C]">Pulse:</span>
                  {notification.vitals.pulse || "--"}
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold bg-[#ECFDF5] text-[#065F46] px-2 py-0.5 rounded border border-[#A7F3D0]">
                  <span className="font-bold text-[#047857]">SpO₂:</span>
                  {notification.vitals.spo2 || "--"}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="flex items-center gap-2">
        {dispatched ? (
          <span className="text-[12px] font-semibold text-[#15803D] bg-[#F0FDF4] border border-[#BBF7D0] px-3 py-1.5 rounded-full">
            Orders sent
          </span>
        ) : notification.status === "Under Consultation" ? (
          <span className="text-[12px] font-semibold text-[#1B4FD8] bg-[#EFF6FF] border border-[#BFDBFE] px-3 py-1.5 rounded-full">
            In consultation
          </span>
        ) : (
          <Btn variant="primary" size="sm" onClick={onStartConsultation}>
            Start Consultation
          </Btn>
        )}
      </div>
    </div>
  )
}

// ── Tab 1: patient context ───────────────────────────────────────────────────

function PatientContextPanel({
  notification,
  context,
  labOrders,
  recordedAllergies = [],
  noKnownAllergy = false,
  reportedAllergies = [],
  conflictCount = 0,
  contextConfirmed = false,
  onOpenContext,
  hasConsultation = false,
  onProceed,
  onOpenPrescription,
  hideProceedButton = false,
}: {
  notification: DoctorNotification
  context: NonNullable<ReturnType<typeof DoctorPortalDatabase.getPatientContext>>
  labOrders: ReturnType<typeof LabOrderDatabase.getOrdersForPatient>
  recordedAllergies?: string[]
  noKnownAllergy?: boolean
  reportedAllergies?: string[]
  conflictCount?: number
  contextConfirmed?: boolean
  onOpenContext?: () => void
  hasConsultation?: boolean
  onProceed: () => void
  onOpenPrescription?: () => void
  hideProceedButton?: boolean
}) {
  const { patient, previousVisits, consultations, isNewPatient } = context
  const [subTab, setSubTab] = useState<"summary" | "history" | "meds" | "reports" | "vitals">("summary")

  const initials = notification.patientName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("") || "PT"

  const recentMeds = Array.from(
    new Set(consultations.flatMap((c) => (c.medications || []).map((m) => `${m.name}${m.strength ? ` ${m.strength}` : ""}`))),
  )
  const allergyText = (patient as { allergies?: string } | undefined)?.allergies
  const arrivedLabel = notification.arrivedAt
    ? new Date(notification.arrivedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "Today"

  const SUB_TABS: { id: typeof subTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: "summary", label: "Patient Summary", icon: ClipboardList },
    { id: "history", label: `Medical History (${previousVisits.length})`, icon: History },
    { id: "meds", label: `Current Medications (${recentMeds.length})`, icon: Pill },
    { id: "reports", label: `Reports (${labOrders.length})`, icon: FlaskConical },
    { id: "vitals", label: "Vitals", icon: HeartPulse },
  ]

  // Latest result of a lab test whose name matches, for the Key Information strip.
  const latestResult = (pattern: RegExp): string => {
    for (const order of [...labOrders].reverse()) {
      const test = order.tests.find((t) => pattern.test(t.name) && t.result)
      if (test) return `${test.result}${test.resultUnit ? ` ${test.resultUnit}` : ""}`
    }
    return "--"
  }
  const allergy = allergyView({
    recorded: [...recordedAllergies, ...(allergyText ? [allergyText] : [])],
    noKnown: noKnownAllergy,
    reported: reportedAllergies,
  })
  const ctx = contextIndicator({ hasConsultation, conflictCount, confirmed: contextConfirmed })
  const CTX_STYLE: Record<string, string> = {
    verified: "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]",
    unchecked: "bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]",
    conflict: "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]",
  }
  const CTX_ICON: Record<string, string> = { verified: "✓", unchecked: "○", conflict: "⚠" }
  const dobLabel = patient?.dob && !Number.isNaN(Date.parse(patient.dob)) ? new Date(patient.dob).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "--"

  return (
    <div className="space-y-4 w-full">
      {/* Top Patient Header Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl shadow-2xs p-4 space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-14 h-14 rounded-full bg-[#DBEAFE] text-[#1D4ED8] font-bold text-[18px] flex items-center justify-center flex-shrink-0">
              {initials}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[20px] font-bold text-[#0F172A] truncate">{notification.patientName}</h2>
                <span className="rounded-full bg-[#DBEAFE] px-2.5 py-0.5 text-[11px] font-bold uppercase text-[#1D4ED8]">OPD</span>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${isNewPatient ? "bg-[#DCFCE7] text-[#15803D]" : "bg-[#EEF2FF] text-[#4338CA]"}`}
                >
                  {isNewPatient ? "New patient" : "Revisit"}
                </span>
                <button type="button" onClick={onOpenContext} disabled={!onOpenContext} className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${CTX_STYLE[ctx.state]} ${onOpenContext ? "cursor-pointer" : "cursor-default"}`} title="Whether the record matches what was said in the consultation">
                  {CTX_ICON[ctx.state]} {ctx.label}
                </button>
              </div>
              <div className="text-[12.5px] text-[#64748B]">
                MRN: {notification.umr} <span className="px-1.5">|</span> OP: {notification.opNumber}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#CCFBF1] bg-[#F0FDFA] px-4 py-2.5 min-w-[220px] flex-shrink-0">
            <div className="flex items-center gap-2 text-[12.5px] font-bold text-[#0F172A]">
              <CalendarClock className="w-4 h-4 text-[#0F766E]" /> Next Appointment
            </div>
            <div className="mt-1.5 text-[15px] font-bold text-[#0F172A]">Today, {arrivedLabel}</div>
            <div className="text-[11px] font-semibold text-[#0F766E]">{notification.status}</div>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 divide-x divide-[#EEF1F6] border-t border-[#EEF1F6] pt-3">
          <div className="flex items-center gap-3 px-3">
            <ClipboardList className="w-5 h-5 text-[#64748B] flex-shrink-0" />
            <div className="text-[13px] text-[#0F172A]">
              <div className="font-semibold">{notification.age} Years</div>
              <div className="text-[#64748B]">{notification.sex}</div>
            </div>
          </div>
          <div className="flex items-center gap-3 px-3 min-w-0">
            <Stethoscope className="w-5 h-5 text-[#64748B] flex-shrink-0" />
            <div className="text-[14px] font-semibold text-[#0F172A] truncate" title={notification.chiefComplaint || "General consultation"}>
              {notification.chiefComplaint || "General consultation"}
            </div>
          </div>
          <div className="flex items-center gap-3 px-3">
            <Droplet className="w-5 h-5 flex-shrink-0 text-[#64748B]" />
            <div className="text-[13px]">
              <div className="font-semibold text-[#0F172A]">Allergies</div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={`rounded border px-1.5 py-0.5 text-[10.5px] font-bold ${STATUS_LABEL[allergy.status].cls}`}>{STATUS_LABEL[allergy.status].icon} {allergy.headline}</span>
              </div>
              <div className="text-[11.5px] text-[#475569]">{allergy.detail}</div>
            </div>
          </div>
          <div className="flex items-center gap-3 px-3">
            <Bed className="w-5 h-5 text-[#64748B] flex-shrink-0" />
            <div className="text-[13px] text-[#0F172A]">
              <div className="text-[#64748B]">{notification.dept}</div>
              <div className="font-semibold">Room {notification.room || "--"} · Token {notification.token || "--"}</div>
            </div>
          </div>
        </div>
      </section>

      {/* Sub-navigation Tabs */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl shadow-2xs overflow-hidden">
        <div className="px-4 border-b border-[#E2E8F0] flex items-center gap-5 overflow-x-auto">
          {SUB_TABS.map((t) => {
            const active = subTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`py-3 text-[12.5px] font-semibold border-b-2 whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? "border-[#1B4FD8] text-[#1B4FD8]"
                    : "border-transparent text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <t.icon className="w-4 h-4" />
                  {t.label}
                </span>
              </button>
            )
          })}
        </div>

        <div className="p-4 space-y-4">
          {subTab === "summary" && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Patient Clinical Summary Card */}
                <div className="lg:col-span-7 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-bold text-[#0F172A]">Patient Clinical Summary</h3>
                    <span className="text-[11px] font-semibold text-[#64748B]">
                      {isNewPatient ? "First visit" : `${previousVisits.length} prior visit(s)`}
                    </span>
                  </div>
                  <div className="flex items-start gap-3.5">
                    <div className="w-16 h-16 rounded-xl bg-white border border-[#E2E8F0] text-[#1D4ED8] font-bold text-[20px] flex items-center justify-center flex-shrink-0">
                      {initials}
                    </div>
                    <div className="min-w-0 space-y-1.5">
                      <div className="text-[14px] font-bold text-[#0F172A]">{notification.patientName}</div>
                      <div className="text-[12px] text-[#475569]">
                        {notification.age} Years · {notification.sex} · UMR: {notification.umr}
                      </div>
                      {notification.symptoms.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {notification.symptoms.map((sym) => (
                            <span
                              key={sym}
                              className="rounded-full bg-[#FEF3C7] border border-[#FDE68A] px-2.5 py-0.5 text-[11px] font-semibold text-[#92400E]"
                            >
                              {sym}
                            </span>
                          ))}
                        </div>
                      )}
                      <p className="text-[12px] text-[#334155]">
                        {notification.chiefComplaint || "No chief complaint recorded at registration."}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Quick Actions 2x2 Grid */}
                <div className="lg:col-span-5 rounded-xl border border-[#E2E8F0] bg-white p-4 space-y-2.5">
                  <h3 className="text-[13px] font-bold text-[#0F172A]">Quick Actions</h3>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={onProceed}
                      className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] hover:bg-[#DBEAFE] p-3 text-center cursor-pointer transition-colors"
                    >
                      <div className="text-[12.5px] font-bold text-[#1D4ED8]">Start Consultation</div>
                      <div className="text-[11.5px] text-[#1D4ED8] mt-0.5">Begin visit &amp; notes</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubTab("history")}
                      className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1] p-3 text-center cursor-pointer transition-colors"
                    >
                      <div className="text-[12.5px] font-bold text-[#0F172A]">View Patient History</div>
                      <div className="text-[11.5px] text-[#64748B] mt-0.5">{previousVisits.length} prior visit(s)</div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubTab("reports")}
                      className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1] p-3 text-center cursor-pointer transition-colors"
                    >
                      <div className="text-[12.5px] font-bold text-[#0F172A]">View Reports</div>
                      <div className="text-[11.5px] text-[#64748B] mt-0.5">{labOrders.length} lab order(s)</div>
                    </button>
                    <button
                      type="button"
                      onClick={onOpenPrescription || onProceed}
                      className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#CBD5E1] p-3 text-center cursor-pointer transition-colors"
                    >
                      <div className="text-[12.5px] font-bold text-[#0F172A]">Add Prescription</div>
                      <div className="text-[11.5px] text-[#64748B] mt-0.5">Open Rx sheet</div>
                    </button>
                  </div>
                </div>
              </div>

              {/* Key Information Strip */}
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5">
                <div className="text-[11.5px] font-bold text-[#0F766E] mb-2.5">Key Information</div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                  {[
                    { label: "DOB", value: dobLabel },
                    { label: "Weight", value: notification.vitals?.weight || "--" },
                    { label: "Blood Group", value: patient?.bloodGroup || "--" },
                    { label: "Creatinine", value: latestResult(/creatinine/i) },
                    { label: "LFT", value: latestResult(/\blft\b|liver function|sgpt|\balt\b/i) },
                    { label: "BP", value: notification.vitals?.bp || "--" },
                  ].map((k) => (
                    <div key={k.label} className="bg-white border border-[#E2E8F0] rounded-lg px-3 py-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">{k.label}</div>
                      <div className="text-[13px] font-bold text-[#0F172A] mt-0.5">{k.value}</div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}

          {subTab === "history" && (
            <div className="space-y-3">
              {isNewPatient || previousVisits.length === 0 ? (
                <p className="text-[12.5px] text-[#64748B] italic py-2">
                  No previous OP consultation records are available for this patient.
                </p>
              ) : (
                <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0] rounded-xl overflow-hidden">
                  {previousVisits.map((visit) => (
                    <PreviousVisitRow key={visit.id} visit={visit} />
                  ))}
                </div>
              )}
              {consultations.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {consultations.map((record) => (
                    <div key={record.id} className="border border-[#E2E8F0] rounded-xl overflow-hidden bg-white">
                      {(record.whiteboardImage || record.uploadedPrescription?.dataUrl) && (
                        <img
                          src={record.whiteboardImage || record.uploadedPrescription?.dataUrl}
                          alt={`Prescription sheet from ${new Date(record.createdAt).toLocaleDateString()}`}
                          className="w-full h-32 object-cover object-top bg-white"
                        />
                      )}
                      <div className="px-3 py-2">
                        <div className="text-[11.5px] font-semibold text-gray-900">
                          {new Date(record.createdAt).toLocaleDateString()}
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          {record.doctorName} · {record.medications.length} medicine(s) · {record.labTests.length} test(s)
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {subTab === "meds" && (
            <div>
              {recentMeds.length === 0 ? (
                <p className="text-[12.5px] text-[#64748B] italic py-2">No previous medications recorded on file.</p>
              ) : (
                <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {recentMeds.map((m) => (
                    <li key={m} className="rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2 text-[12.5px] font-medium text-[#0F172A]">
                      {m}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {subTab === "reports" && (
            <div>
              {labOrders.length === 0 ? (
                <p className="text-[12.5px] text-[#64748B] italic py-2">No laboratory orders or reports on record.</p>
              ) : (
                <div className="divide-y divide-[#F1F5F9] border border-[#E2E8F0] rounded-xl overflow-hidden">
                  {labOrders.map((order) => (
                    <div key={order.id} className="px-4 py-3 bg-white">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="text-[12px] font-semibold text-gray-900 font-mono">{order.id}</div>
                        <StatusBadge status={order.status} />
                      </div>
                      <div className="mt-1.5 space-y-1">
                        {order.tests.map((test) => (
                          <div key={test.id} className="flex items-center justify-between text-[11.5px]">
                            <span className="text-[#475569]">{test.name}</span>
                            <span className={`font-mono ${test.flag === "Critical" ? "text-[#B91C1C] font-bold" : "text-gray-800"}`}>
                              {test.result ? `${test.result} ${test.resultUnit || ""}` : test.status}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {subTab === "vitals" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
                {[
                  { label: "BP", unit: "mmHg", value: notification.vitals?.bp },
                  { label: "Pulse", unit: "/min", value: notification.vitals?.pulse },
                  { label: "Temp", unit: "°", value: notification.vitals?.temp },
                  { label: "SpO₂", unit: "%", value: notification.vitals?.spo2 },
                  { label: "Weight", unit: "kg", value: notification.vitals?.weight },
                ].map((vital) => {
                  const r = readVital(vital.value, notification.vitalsBy, notification.vitalsAt)
                  const st = STATUS_LABEL[r.status]
                  return (
                    <div key={vital.label} className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2">
                      <div className="text-[11px] uppercase tracking-wide text-[#64748B] font-bold">{vital.label}</div>
                      <div className="text-[15px] font-mono font-semibold text-gray-900">
                        {r.value || "—"} {r.value && !/[a-z°%]/i.test(r.value) ? <span className="text-[11px] text-[#64748B]">{vital.unit}</span> : null}
                      </div>
                      <span className={`mt-1 inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${st.cls}`}>{st.icon} {st.label}</span>
                      {r.source && (
                        <div className="mt-1 text-[10.5px] text-[#64748B]">
                          {r.source}
                          {r.at && !Number.isNaN(Date.parse(r.at)) ? ` · ${new Date(r.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
              {notification.vitals?.notes?.trim() && (
                <div className="bg-[#F0F9FF] border border-[#BAE6FD] rounded-lg px-3 py-2">
                  <div className="text-[11px] uppercase tracking-wide text-[#0369A1] font-bold">Nurse note</div>
                  <p className="text-[12.5px] text-[#0C4A6E] mt-0.5">{notification.vitals.notes}</p>
                </div>
              )}
              {notification.aiReasoning && (
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3">
                  <div className="text-[11.5px] uppercase tracking-wide text-[#526276] font-bold mb-1">
                    Triage reasoning · {notification.aiConfidence}% confidence
                  </div>
                  <p className="text-[12px] text-[#475569]">{notification.aiReasoning}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Ready-to-Start CTA Banner */}
      {!hideProceedButton && (
        <div className="rounded-xl border border-[#BAE6FD] bg-[#F0F9FF] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[13px] font-bold text-[#0F172A]">
              Ready to start consultation with {notification.patientName}?
            </div>
            <div className="text-[11.5px] text-[#475569]">
              Review the patient details and click on &ldquo;Start Consultation&rdquo; to begin.
            </div>
          </div>
          <Btn
            variant="primary"
            size="sm"
            onClick={onProceed}
            className="bg-[#1B4FD8] hover:bg-[#1E40AF] text-white font-bold px-4 py-2 rounded-lg cursor-pointer"
          >
            ▷ Start Consultation →
          </Btn>
        </div>
      )}
    </div>
  )
}

function PreviousVisitRow({ visit }: { visit: DBOPEncounter }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="px-4 py-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-start justify-between gap-3 text-left"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[12.5px] font-semibold text-gray-900">
              {visit.diagnosis || "No diagnosis recorded"}
            </span>
            {visit.icd10 && (
              <span className="text-[11.5px] font-mono bg-[#F1F5F9] text-[#475569] px-1.5 py-0.5 rounded">
                {visit.icd10}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            {new Date(
              visit.timestamps?.arrival || visit.registrationTime,
            ).toLocaleDateString()}{" "}
            · {visit.opNumber} · {visit.assignedDoctor || "Unassigned"} ·{" "}
            {visit.dept}
          </div>
        </div>
        <span className="text-[11px] text-[#1B4FD8] font-semibold flex-shrink-0">
          {open ? "Hide" : "View"}
        </span>
      </button>

      {open && (
        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3">
            <div className="text-[11.5px] uppercase tracking-wide text-[#526276] font-bold mb-1.5">
              Medication then
            </div>
            {visit.prescription?.length ? (
              <ul className="space-y-1">
                {visit.prescription.map((med, index) => (
                  <li key={index} className="text-[11.5px] text-[#334155]">
                    <span className="font-semibold">{med.medicine}</span>
                    <span className="text-[#64748B]">
                      {[med.dosage, med.frequency, med.duration]
                        .filter(Boolean)
                        .join(" · ")}
                      {med.instructions ? ` — ${med.instructions}` : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11.5px] text-[#526276]">None recorded</p>
            )}
          </div>

          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3">
            <div className="text-[11.5px] uppercase tracking-wide text-[#526276] font-bold mb-1.5">
              Investigations then
            </div>
            {visit.investigations?.length ? (
              <ul className="space-y-1">
                {visit.investigations.map((test) => (
                  <li key={test} className="text-[11.5px] text-[#334155]">
                    {test}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[11.5px] text-[#526276]">None recorded</p>
            )}
          </div>

          <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3">
            <div className="text-[11.5px] uppercase tracking-wide text-[#526276] font-bold mb-1.5">
              Assessment &amp; advice
            </div>
            <p className="text-[11.5px] text-[#334155]">
              {visit.assessment || "No assessment recorded"}
            </p>
            {visit.advice && (
              <p className="text-[11.5px] text-[#64748B] mt-1.5">
                {visit.advice}
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

// ── Tab 2: consultation sheet ────────────────────────────────────────────────

// ── Step 2: the spoken consultation ──────────────────────────────────────────

/** How long a silence ends one speaker's turn and starts another's. */
const TURN_GAP_MS = 1500

const SPEAKER_STYLE: Record<Speaker, {
  label: string
  chip: string
  bubble: string
  rail: string
  initial: string
}> = {
  doctor: {
    label: "Doctor",
    chip: "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]",
    bubble: "bg-[#F8FAFF] border-[#DBEAFE]",
    rail: "bg-[#1B4FD8]",
    initial: "D",
  },
  patient: {
    label: "Patient",
    chip: "bg-[#F0FDF4] text-[#15803D] border-[#BBF7D0]",
    bubble: "bg-[#F8FEF9] border-[#DCFCE7]",
    rail: "bg-[#16A34A]",
    initial: "P",
  },
}

/**
 * Records the consultation, separates the two voices, and summarises the note.
 *
 * Speaker separation is the hard part and no browser API does it, so this works
 * three ways at once, strongest first:
 *
 *  1. The doctor holds the Doctor/Patient switch while someone is talking. That
 *     is a human in the room, and it overrides everything else.
 *  2. In Auto, each utterance is scored on how it is phrased -- who it is about,
 *     whether it asks or answers -- and a pause longer than `TURN_GAP_MS` is
 *     taken as the floor changing hands.
 *  3. Whatever is left, the doctor fixes with one click on the turn. Low-
 *     confidence turns are marked, so the ones worth checking are obvious
 *     instead of hidden in a wall of text.
 *
 * Nothing here becomes a medicine or an investigation. This step captures what
 * was said; step 3 captures what was prescribed.
 */
function ConsultationConversation({
  notification,
  doctor,
  turns,
  durationSeconds,
  summary,
  factReviews,
  onFactReview,
  conflicts = [],
  contextConfirmed = false,
  onConfirmContext,
  reportedReactions = [],
  onRecordReaction,
  onDismissReaction,
  historySummary,
  onApplyDiagnosis,
  onTurns,
  onBack,
  onProceed,
}: {
  notification: DoctorNotification
  doctor: DoctorAccount
  turns: TranscriptTurn[]
  durationSeconds: number
  summary: ConsultationNoteSummary | null
  factReviews: FactReviews
  onFactReview: (id: string, verdict: FactVerdict | null) => void
  conflicts?: { field: string; message: string }[]
  contextConfirmed?: boolean
  onConfirmContext?: () => void
  reportedReactions?: { drug: string; reaction: string; saidAs: string; when: string; historical: boolean }[]
  onRecordReaction?: (r: { drug: string; saidAs: string }) => void
  onDismissReaction?: (r: { drug: string; saidAs: string }) => void
  historySummary?: { diagnoses: string[]; medications: string[]; allergies: string[] }
  onApplyDiagnosis?: (diag: string) => void
  onTurns: (turns: TranscriptTurn[], durationSeconds?: number) => void
  onBack: () => void
  onProceed: () => void
}) {
  const [sttEngine, setSttEngine] = useState<"whisper" | "webspeech">("webspeech")
  const [whisperAvailable, setWhisperAvailable] = useState<boolean>(false)
  const [whisperLanguage, setWhisperLanguage] = useState("auto")

  useEffect(() => {
    let cancelled = false
    apiFetch<{ available?: boolean }>("/api/ai/transcribe/status")
      .then((res) => {
        if (cancelled) return
        setWhisperAvailable(res?.available === true)
      })
      .catch(() => {
        if (!cancelled) setWhisperAvailable(false)
      })
    return () => {
      cancelled = true
    }
  }, [])
  const [transcribingWhisper, setTranscribingWhisper] = useState(false)
  const [listening, setListening] = useState(false)
  const [speakerMode, setSpeakerMode] = useState<"auto" | Speaker>("auto")
  const [speakerViewFilter, setSpeakerViewFilter] = useState<"all" | "doctor" | "patient">("all")
  const [language, setLanguage] =
    useState<"auto" | "en-IN" | "te-IN" | "hi-IN" | "ta-IN" | "kn-IN">("auto")
  const [elapsed, setElapsed] = useState(durationSeconds)
  const [interim, setInterim] = useState("")
  const [micError, setMicError] = useState<string | null>(null)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState("")
  const [noteView, setNoteView] = useState<"note" | "soap" | "meds" | "allergies" | "conflicts">("note")
  const [selectedFact, setSelectedFact] = useState<string | null>(null)
  const [editingFact, setEditingFact] = useState("")
  const [highlight, setHighlight] = useState<string[]>([])
  const facts = useMemo(() => (summary ? buildFacts(summary, turns) : []), [summary, turns])
  const unresolved = useMemo(() => unresolvedSpeakers(turns), [turns])
  const showFact = (fact: ClinicalFact) => {
    setSelectedFact(fact.id)
    setEditingFact(factReviews[fact.id]?.edited ?? fact.label)
    setHighlight(fact.turnIds)
    const first = fact.turnIds[0]
    if (first) document.getElementById(`turn-${first}`)?.scrollIntoView({ behavior: "smooth", block: "center" })
  }

  const recognitionRef = useRef<any>(null)
  const interimRef = useRef("")
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const startedAtRef = useRef<number>(0)
  const lastUtteranceAtRef = useRef<number>(0)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const transcriptEndRef = useRef<HTMLDivElement | null>(null)
  const voiceTrackerRef = useRef<VoiceStyleTracker>(new VoiceStyleTracker())
  const voiceSamplerRef = useRef<LiveVoiceSampler | null>(null)
  const [voiceProfiles, setVoiceProfiles] = useState<{
    doctor: SpeakerVoiceProfile | null
    patient: SpeakerVoiceProfile | null
  }>({ doctor: null, patient: null })
  const [livePitchHz, setLivePitchHz] = useState<number | null>(null)

  // These are read inside the recogniser's callbacks, which are installed once
  // and would otherwise close over the state as it was when recording started.
  // The live transcript as the recogniser's callbacks see it. They are installed
  // once, so they cannot read `turns` directly. The ref runs ahead of props
  // during a burst of speech (see `commitUtterance`) and is re-synced the moment
  // the parent changes the list for any other reason -- a speaker corrected, a
  // turn removed, another patient opened -- so a correction is never undone by
  // the next thing the patient says.
  const turnsRef = useRef(turns)
  const emittedRef = useRef(turns)
  if (turns !== emittedRef.current) {
    turnsRef.current = turns
    emittedRef.current = turns
  }
  const speakerModeRef = useRef(speakerMode)
  speakerModeRef.current = speakerMode

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current)
      try {
        recognitionRef.current?.stop()
      } catch {
        /* already stopped */
      }
      try {
        if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop()
        }
      } catch {
        /* already stopped */
      }
      voiceSamplerRef.current?.stop()
      voiceSamplerRef.current = null
      streamRef.current?.getTracks().forEach((track) => track.stop())
    }
  }, [])

  useEffect(() => {
    if (listening)
      transcriptEndRef.current?.scrollIntoView({ block: "nearest" })
  }, [turns.length, interim, listening])

  const speechSupported =
    typeof window !== "undefined" &&
    !!(
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition
    )

  const commitUtterance = useCallback(
    (rawText: string) => {
      const now = Date.now()
      const sinceLast = now - (lastUtteranceAtRef.current || now)
      const previous = turnsRef.current[turnsRef.current.length - 1]

      const previousSpeaker =
        sinceLast > TURN_GAP_MS ? undefined : previous?.speaker

      const cleanedText = cleanDictation(rawText) || rawText
      const voiceFeatures = voiceSamplerRef.current?.consumeUtteranceFeatures() ?? null
      const forcedSpeaker =
        speakerModeRef.current === "auto" ? null : speakerModeRef.current

      // Split combined multi-sentence speech bursts so Doctor & Patient turns separate immediately by content
      const segments = forcedSpeaker
        ? [cleanedText]
        : cleanedText
            .split(/\n+|(?<=[.?!])\s+(?=[A-Z\u0900-\u097F\u0C00-\u0C7F])/)
            .map((s) => s.trim())
            .filter(Boolean)

      const newTurns: TranscriptTurn[] = []
      let runningPrev = previousSpeaker
      for (const seg of segments) {
        const voiceMatch = forcedSpeaker
          ? null
          : voiceTrackerRef.current.classify(voiceFeatures)
        const turn = buildTurn(seg, {
          atMs: now - startedAtRef.current,
          previousSpeaker: runningPrev,
          forcedSpeaker,
          voiceMatch,
          voiceFeatures,
        })
        if (!turn) continue
        newTurns.push(turn)
        runningPrev = turn.speaker

        if (voiceFeatures) {
          const shouldEnroll =
            Boolean(forcedSpeaker) ||
            turn.basis === "label" ||
            (turn.basis === "cues" && turn.confidence >= 0.5)
          if (shouldEnroll) {
            voiceTrackerRef.current.enroll(forcedSpeaker || turn.speaker, voiceFeatures)
          }
        }
      }
      if (!newTurns.length) return

      lastUtteranceAtRef.current = now
      const next = [...turnsRef.current, ...newTurns]
      turnsRef.current = next
      emittedRef.current = next
      onTurns(next, Math.round((now - startedAtRef.current) / 1000))
    },
    [onTurns],
  )

  // ── Whisper Large V3 Audio Transcription ──────────────────────────────────

  const processAudioWithWhisper = async (audioBlob: Blob, recordingDuration: number) => {
    setTranscribingWhisper(true)
    setMicError(null)
    try {
      const rawText = await transcribeAudioWithWhisper(audioBlob, whisperLanguage)
      if (!rawText.trim()) {
        setMicError("Whisper STT processed the audio but found no spoken text.")
        return
      }
      const cleanedWhisper = cleanDictation(rawText) || rawText
      const parsedTurns = diarizeTranscript(cleanedWhisper)
      if (parsedTurns.length > 0) {
        const updatedTurns = [...turnsRef.current, ...parsedTurns]
        turnsRef.current = updatedTurns
        emittedRef.current = updatedTurns
        onTurns(updatedTurns, elapsed + recordingDuration)
      } else {
        setMicError("Speech recognized by Whisper, but could not split into consultation turns.")
      }
    } catch (err: any) {
      const msg = String(err?.message || "")
      if (/not installed|faster-whisper|unavailable|503/i.test(msg)) {
        setWhisperAvailable(false)
        setSttEngine("webspeech")
        setMicError("Server Whisper is unavailable on this host — switched to live Browser WebSpeech. Click ● to record live.")
      } else {
        setMicError(msg || "Failed to transcribe audio recording with Whisper Large V3.")
      }
    } finally {
      setTranscribingWhisper(false)
    }
  }

  const stopWhisper = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    const finalDuration = Math.round((Date.now() - startedAtRef.current) / 1000)
    setListening(false)

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      mediaRecorderRef.current.onstop = () => {
        streamRef.current?.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        const audioBlob = new Blob(audioChunksRef.current, {
          type: mediaRecorderRef.current?.mimeType || "audio/webm",
        })
        processAudioWithWhisper(audioBlob, finalDuration)
      }
      mediaRecorderRef.current.stop()
    } else {
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
  }, [elapsed, whisperLanguage])

  const startWhisper = useCallback(async () => {
    setMicError(null)
    audioChunksRef.current = []
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setMicError("Microphone access blocked. Please allow microphone permission or upload an audio file.")
      return
    }

    startedAtRef.current = Date.now()
    const recorder = new MediaRecorder(streamRef.current)
    mediaRecorderRef.current = recorder

    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) {
        audioChunksRef.current.push(event.data)
      }
    }

    recorder.start(1000)
    setListening(true)
    timerRef.current = setInterval(() => {
      setElapsed((prev) => prev + 1)
    }, 1000)
  }, [])

  const handleAudioFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    setMicError(null)
    setTranscribingWhisper(true)
    try {
      await processAudioWithWhisper(file, 0)
    } catch (err: any) {
      setMicError(err.message || "Error reading audio file.")
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  // ── WebSpeech Browser Native Handlers ─────────────────────────────────────

  const stopWebSpeech = useCallback(() => {
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = null
    if (interimRef.current.trim()) {
      const pending = interimRef.current.trim()
      interimRef.current = ""
      commitUtterance(pending)
    }
    try {
      recognitionRef.current?.stop()
    } catch {
      /* already stopped */
    }
    recognitionRef.current = null
    voiceSamplerRef.current?.stop()
    voiceSamplerRef.current = null
    setLivePitchHz(null)
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    interimRef.current = ""
    setInterim("")
    setListening(false)
  }, [commitUtterance])

  const startWebSpeech = useCallback(() => {
    setMicError(null)
    const SpeechRecognitionCtor =
      (window as any).SpeechRecognition ||
      (window as any).webkitSpeechRecognition
    if (!SpeechRecognitionCtor) {
      const msg =
        "This browser does not support live WebSpeech recognition (use Chrome/Edge or Type / Paste)."
      setMicError(msg)
      toast.error(msg)
      setPasteOpen(true)
      return
    }

    // Stop any lingering recognition or audio stream before starting fresh.
    try {
      recognitionRef.current?.stop()
    } catch {
      /* ignore */
    }
    recognitionRef.current = null
    voiceSamplerRef.current?.stop()
    voiceSamplerRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null

    startedAtRef.current = Date.now() - elapsed * 1000
    lastUtteranceAtRef.current = 0
    interimRef.current = ""

    const pickBestAlternative = (result: any): string => {
      if (!result || result.length <= 1) return result?.[0]?.transcript || ""
      let bestText = result[0].transcript || ""
      let bestScore = -1
      for (let k = 0; k < result.length; k++) {
        const alt = result[k]
        const raw = String(alt?.transcript || "").trim()
        if (!raw) continue
        const cleaned = cleanDictation(raw) || raw
        const conf =
          typeof alt.confidence === "number" && alt.confidence > 0
            ? alt.confidence
            : 0.7 - k * 0.08
        const medicalBonus =
          /\b(bp|spo2|pulse|temp|fever|cough|pain|mg|tablet|tab|syrup|diabetes|sugar|allergy|doctor|patient)\b/i.test(
            cleaned,
          )
            ? 0.15
            : 0
        const score = conf + medicalBonus
        if (score > bestScore) {
          bestScore = score
          bestText = raw
        }
      }
      return bestText
    }

    const recognition = new SpeechRecognitionCtor()
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 3
    recognition.lang = language === "auto" ? "en-IN" : language

    recognition.onresult = (event: any) => {
      let pending = ""
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal) {
          interimRef.current = ""
          commitUtterance(pickBestAlternative(result))
        } else {
          pending += result[0].transcript
        }
      }
      interimRef.current = pending
      setInterim(pending)
    }
    recognition.onend = () => {
      if (interimRef.current.trim()) {
        const pending = interimRef.current.trim()
        interimRef.current = ""
        setInterim("")
        commitUtterance(pending)
      }
      if (recognitionRef.current === recognition) {
        try {
          recognition.start()
        } catch {
          /* browser refused restart */
        }
      }
    }
    recognition.onerror = (event: any) => {
      const err = event?.error
      if (err === "not-allowed" || err === "service-not-allowed") {
        const msg =
          "Microphone / speech recognition was denied. Allow mic permission or use Type / Paste."
        setMicError(msg)
        toast.error(msg)
        stopWebSpeech()
      } else if (err === "audio-capture") {
        const msg =
          "No microphone was detected. Check your mic connection and try again."
        setMicError(msg)
        toast.error(msg)
        stopWebSpeech()
      } else if (err === "network") {
        const msg =
          "Browser speech service could not reach the network. Check internet or use Type / Paste."
        setMicError(msg)
        toast.error(msg)
      }
    }

    try {
      recognition.start()
    } catch (err: any) {
      const msg =
        err?.message ||
        "Could not start microphone speech recognition. Try again or use Type / Paste."
      setMicError(msg)
      toast.error(msg)
      return
    }

    recognitionRef.current = recognition
    setListening(true)
    if (timerRef.current) clearInterval(timerRef.current)
    timerRef.current = setInterval(() => {
      setElapsed(Math.round((Date.now() - startedAtRef.current) / 1000))
    }, 1000)

    // Attach acoustic voice-style sampler in the background without blocking recognition.start()
    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        })
        .catch(() => navigator.mediaDevices.getUserMedia({ audio: true }))
        .then((stream) => {
          if (recognitionRef.current !== recognition) {
            stream.getTracks().forEach((track) => track.stop())
            return
          }
          streamRef.current = stream
          voiceSamplerRef.current?.stop()
          voiceSamplerRef.current = createLiveVoiceSampler(stream, setLivePitchHz)
        })
        .catch(() => {
          /* Acoustic voice-style sampler optional; WebSpeech still runs */
        })
    }
  }, [commitUtterance, elapsed, language, stopWebSpeech])

  const toggleRecording = () => {
    if (listening) {
      if (sttEngine === "whisper") stopWhisper()
      else stopWebSpeech()
    } else {
      if (sttEngine === "whisper") startWhisper()
      else startWebSpeech()
    }
  }

  const stop = sttEngine === "whisper" ? stopWhisper : stopWebSpeech
  const start = sttEngine === "whisper" ? startWhisper : startWebSpeech


  const reassign = (turnId: string, speaker: Speaker) => {
    const target = turns.find((t) => t.id === turnId)
    if (target?.voiceFeatures) {
      voiceTrackerRef.current.enroll(speaker, target.voiceFeatures)
      setVoiceProfiles(voiceTrackerRef.current.getProfiles())
    }
    onTurns(setTurnSpeaker(turns, turnId, speaker))
  }
  const removeTurn = (turnId: string) =>
    onTurns(turns.filter((t) => t.id !== turnId))

  const importPasted = () => {
    const parsed = parsePastedConsultation(pasteText)
    if (!parsed.length) return
    onTurns([...turns, ...parsed])
    setPasteText("")
    setPasteOpen(false)
  }

  const clearAll = () => {
    stop()
    setElapsed(0)
    onTurns([], 0)
  }

  const copyNote = () => {
    if (!summary) return
    const note = [
      `Consultation note -- ${notification.patientName} (${notification.umr}), ${doctor.name}`,
      `Recorded ${summary.durationFormatted} · ${summary.language}`,
      "",
      `Chief complaint: ${summary.chiefComplaint || "--"}`,
      `S: ${summary.soap.subjective}`,
      `O: ${summary.soap.objective}`,
      `A: ${summary.soap.assessment}`,
      `P: ${summary.soap.plan}`,
      "",
      "Transcript",
      formatTranscript(turns),
    ].join("\n")
    navigator.clipboard?.writeText(note)
  }

  const uncertain = turns.filter(
    (t) => t.basis !== "manual" && t.basis !== "label" && t.confidence < 0.5,
  ).length
  const mmss = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`

  return (
    <div className="max-w-[1400px] mx-auto space-y-4">
      {/* Unified Consultation Control Card */}
      <section className="bg-white border border-[#E2E8F0] rounded-lg shadow-sm overflow-hidden">
        {/* Top Row: Record Button, Status, Timer & Tools */}
        <div className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <button
              type="button"
              onClick={toggleRecording}
              disabled={transcribingWhisper}
              className={`relative w-11 h-11 rounded-full flex items-center justify-center transition-all flex-shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                listening
                  ? "bg-[#DC2626] text-white shadow-lg shadow-red-200"
                  : "bg-[#1B4FD8] text-white hover:bg-[#1E40AF] shadow-sm"
              }`}
              aria-label={listening ? "Stop recording" : "Start recording"}
            >
              {listening && (
                <span className="absolute inset-0 rounded-full bg-[#DC2626] animate-ping opacity-40" />
              )}
              <span className="relative text-base">{listening ? "■" : "●"}</span>
            </button>

            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[14.5px] font-bold text-[#0F172A]">
                  Consultation Recording & Notes
                </h2>
                {listening && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] px-2 py-0.5 rounded-full">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626] animate-pulse" />
                    Live
                  </span>
                )}
              </div>
              <p className="text-[12px] text-[#64748B] mt-0.5">
                {transcribingWhisper
                  ? "Transcribing audio recording..."
                  : listening
                    ? "Listening — Doctor and Patient voices are separated automatically."
                    : turns.length
                      ? `${turns.length} exchanges recorded. Review or switch any speaker below.`
                      : "Press record to start. Doctor and Patient voices are separated automatically."}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div
              className={`font-mono text-[14px] font-bold tabular-nums px-2.5 py-1.5 rounded border ${
                listening
                  ? "bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]"
                  : "bg-[#F8FAFC] border-[#E2E8F0] text-[#475569]"
              }`}
            >
              {mmss}
            </div>

            {whisperAvailable && (
              <div className="inline-flex border border-[#E2E8F0] rounded p-0.5 bg-[#F8FAFC]">
                <button
                  type="button"
                  onClick={() => {
                    if (listening) stop()
                    setSttEngine("webspeech")
                  }}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                    sttEngine === "webspeech"
                      ? "bg-white text-[#1B4FD8] shadow-2xs"
                      : "text-[#64748B] hover:text-[#0F172A]"
                  }`}
                >
                  Live Mic
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (listening) stop()
                    setSttEngine("whisper")
                  }}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded transition-colors cursor-pointer ${
                    sttEngine === "whisper"
                      ? "bg-white text-[#1B4FD8] shadow-2xs"
                      : "text-[#64748B] hover:text-[#0F172A]"
                  }`}
                >
                  Whisper AI
                </button>
              </div>
            )}

            {sttEngine === "whisper" ? (
              <select
                value={whisperLanguage}
                onChange={(event) => setWhisperLanguage(event.target.value)}
                disabled={listening || transcribingWhisper}
                title="Language"
                className="text-[12px] font-semibold border border-[#E2E8F0] rounded px-2.5 py-1.5 bg-white text-[#334155] cursor-pointer disabled:opacity-60 focus:outline-none focus:border-[#1B4FD8]"
              >
                {WHISPER_LANGUAGES.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.label}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={language}
                onChange={(event) =>
                  setLanguage(event.target.value as typeof language)
                }
                disabled={listening}
                title="Recognition language"
                className="text-[12px] font-semibold border border-[#E2E8F0] rounded px-2.5 py-1.5 bg-white text-[#334155] cursor-pointer disabled:opacity-60 focus:outline-none focus:border-[#1B4FD8]"
              >
                <option value="auto">Auto (English-India)</option>
                <option value="en-IN">English</option>
                <option value="te-IN">తెలుగు Telugu</option>
                <option value="hi-IN">हिंदी Hindi</option>
                <option value="ta-IN">தமிழ் Tamil</option>
                <option value="kn-IN">ಕನ್ನಡ Kannada</option>
              </select>
            )}

            <input
              type="file"
              ref={fileInputRef}
              onChange={handleAudioFileUpload}
              accept="audio/*"
              className="hidden"
            />

            <button
              type="button"
              onClick={() => setPasteOpen((open) => !open)}
              className="text-[12px] font-semibold border border-[#E2E8F0] rounded px-2.5 py-1.5 bg-white text-[#334155] hover:bg-[#F8FAFC] cursor-pointer"
            >
              Type / Paste
            </button>

            {whisperAvailable && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={listening || transcribingWhisper}
                title="Upload an audio recording (.mp3, .wav, .m4a, .webm)"
                className="text-[12px] font-semibold border border-[#E2E8F0] rounded px-2.5 py-1.5 bg-white text-[#334155] hover:bg-[#F8FAFC] cursor-pointer disabled:opacity-50"
              >
                Upload Audio
              </button>
            )}

            {turns.length > 0 && (
              <button
                type="button"
                onClick={clearAll}
                className="text-[12px] font-semibold border border-[#FECACA] rounded px-2.5 py-1.5 bg-white text-[#B91C1C] hover:bg-[#FEF2F2] cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {/* Second Row: Speaker Mode & Voice Recognition Status */}
        <div className="px-5 py-2.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
              Speaker
            </span>
            <div className="flex bg-white border border-[#E2E8F0] rounded p-0.5">
              {[
                {
                  key: "auto" as const,
                  label: "Auto (By Content)",
                  hint: "Instantly separates Doctor and Patient based on clinical terms and what is said",
                },
                {
                  key: "doctor" as const,
                  label: "Doctor",
                  hint: "Attribute everything spoken to Doctor",
                },
                {
                  key: "patient" as const,
                  label: "Patient",
                  hint: "Attribute everything spoken to Patient",
                },
              ].map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => {
                    setSpeakerMode(option.key)
                    if (option.key === "doctor") setSpeakerViewFilter("doctor")
                    else if (option.key === "patient") setSpeakerViewFilter("patient")
                    else setSpeakerViewFilter("all")
                  }}
                  title={option.hint}
                  className={`px-3 py-1 text-[11.5px] font-semibold rounded transition-colors cursor-pointer ${
                    speakerMode === option.key
                      ? option.key === "patient"
                        ? "bg-[#16A34A] text-white"
                        : "bg-[#1B4FD8] text-white"
                      : "text-[#526276] hover:text-[#334155]"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="px-2.5 py-0.5 rounded border border-[#DBEAFE] bg-[#EFF6FF] text-[#1D4ED8] font-semibold">
              {speakerMode === "auto"
                ? "Instant Content & Medical Term Separation"
                : `Locked to ${speakerMode === "doctor" ? "Doctor" : "Patient"}`}
            </span>
            {listening && livePitchHz && (
              <span
                className="px-2 py-0.5 rounded border border-[#C7D2FE] bg-[#EEF2FF] text-[#4338CA] font-semibold"
                title={`Live mic audio detected (${livePitchHz} Hz)`}
              >
                Mic Active
              </span>
            )}
            {!speechSupported && (
              <span className="font-semibold text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] px-2 py-0.5 rounded">
                Browser speech unavailable
              </span>
            )}
          </div>
        </div>

        {/* Prominent live speech feedback bar while recording */}
        {listening && (
          <div className="px-5 py-2.5 bg-[#EEF2FF] border-t border-[#C7D2FE] flex items-center gap-2.5 text-[12.5px]">
            <span className="w-2 h-2 rounded-full bg-[#DC2626] animate-ping flex-shrink-0" />
            <span className="font-bold text-[#3730A3] flex-shrink-0">
              {interim ? "Hearing:" : "Listening…"}
            </span>
            <span className="text-[#1E1B4B] italic truncate">
              {interim || "Speak clearly into the microphone — words will appear here live."}
            </span>
          </div>
        )}

        {/* Compact Patient History Snapshot (if prior records exist) */}
        {historySummary &&
          (historySummary.diagnoses.length > 0 ||
            historySummary.medications.length > 0 ||
            historySummary.allergies.length > 0) && (
            <div className="px-5 py-2.5 bg-[#EFF6FF]/60 border-t border-[#DBEAFE] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11.5px]">
              <span className="text-[11.5px] font-bold uppercase tracking-wider text-[#1D4ED8]">
                Past History
              </span>
              {historySummary.allergies.length > 0 && (
                <span className="font-semibold bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA] px-2 py-0.5 rounded">
                  Allergies: {historySummary.allergies.join(", ")}
                </span>
              )}
              {historySummary.diagnoses.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-[#334155]">
                  <span className="font-semibold">Prior Dx:</span>
                  {historySummary.diagnoses.slice(0, 4).map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => onApplyDiagnosis?.(d)}
                      title="Click to carry forward as working diagnosis"
                      className="px-2 py-0.5 rounded bg-white border border-[#BFDBFE] text-[#1E40AF] hover:bg-[#EFF6FF] font-semibold cursor-pointer"
                    >
                      + {d}
                    </button>
                  ))}
                </div>
              )}
              {historySummary.medications.length > 0 && (
                <span className="text-[#475569]">
                  <span className="font-semibold text-[#334155]">Past Meds:</span>{" "}
                  {historySummary.medications.slice(0, 4).join(", ")}
                </span>
              )}
            </div>
          )}

        {micError && (
          <div className="px-5 py-2.5 bg-[#FFFBEB] border-t border-[#FDE68A] text-[12px] text-[#92400E]">
            {micError}
          </div>
        )}

        {pasteOpen && (
          <div className="px-5 py-4 border-t border-[#E2E8F0] bg-white space-y-2">
            <label className="text-[11.5px] font-semibold text-[#334155]">
              Type or paste conversation (prefix with{" "}
              <span className="font-mono">Doctor:</span> or{" "}
              <span className="font-mono">Patient:</span> if needed).
            </label>
            <DictationTextarea
              value={pasteText}
              onChange={(event) => setPasteText(event.target.value)}
              rows={4}
              placeholder={
                "Since when has this been going on?\nI have had fever since 3 days, doctor.\nAny cough or throat pain?\nMy throat pain is there from yesterday."
              }
              className="w-full border border-[#E2E8F0] rounded p-3 text-[12.5px] leading-relaxed focus:outline-none focus:border-[#1B4FD8] text-[#0F172A]"
            />
            <div className="flex gap-2">
              <Btn
                variant="primary"
                size="sm"
                onClick={importPasted}
                disabled={!pasteText.trim()}
              >
                Add to Conversation
              </Btn>
              <Btn
                variant="outline"
                size="sm"
                onClick={() => setPasteOpen(false)}
              >
                Cancel
              </Btn>
            </div>
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Conversation Transcript */}
        <section className="xl:col-span-7 bg-white border border-[#E2E8F0] rounded-lg shadow-sm flex flex-col min-h-[420px] overflow-hidden">
          <header className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2.5 flex-wrap">
              <h3 className="text-[13.5px] font-bold text-[#0F172A]">
                Conversation
              </h3>

              {/* Filter view tabs */}
              <div className="flex bg-[#F1F5F9] border border-[#E2E8F0] rounded p-0.5">
                <button
                  type="button"
                  onClick={() => setSpeakerViewFilter("all")}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-none transition-colors cursor-pointer ${
                    speakerViewFilter === "all"
                      ? "bg-white text-[#0F172A] shadow-2xs"
                      : "text-[#526276] hover:text-[#0F172A]"
                  }`}
                >
                  All ({turns.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSpeakerViewFilter("doctor")}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-none transition-colors cursor-pointer ${
                    speakerViewFilter === "doctor"
                      ? "bg-[#1B4FD8] text-white shadow-2xs"
                      : "text-[#526276] hover:text-[#0F172A]"
                  }`}
                >
                  Doctor ({turns.filter((t) => t.speaker === "doctor").length})
                </button>
                <button
                  type="button"
                  onClick={() => setSpeakerViewFilter("patient")}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-none transition-colors cursor-pointer ${
                    speakerViewFilter === "patient"
                      ? "bg-[#16A34A] text-white shadow-2xs"
                      : "text-[#526276] hover:text-[#0F172A]"
                  }`}
                >
                  Patient ({turns.filter((t) => t.speaker === "patient").length})
                </button>
              </div>
            </div>
            {uncertain > 0 && (
              <span className="text-[11px] font-semibold text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] px-2 py-0.5 rounded">
                {uncertain} to check
              </span>
            )}
          </header>

          <div className="flex-1 overflow-y-auto p-4 space-y-2.5 max-h-[560px]">
            {(() => {
              const displayedTurns = turns.filter((turn) => {
                if (speakerViewFilter === "doctor") return turn.speaker === "doctor"
                if (speakerViewFilter === "patient") return turn.speaker === "patient"
                return true
              })

              if (displayedTurns.length === 0 && !interim) {
                return (
                  <div className="h-full flex flex-col items-center justify-center text-center py-12 px-6">
                    <div className="w-12 h-12 rounded-full bg-[#F1F5F9] flex items-center justify-center mb-3">
                      <Icon.Stethoscope className="w-5 h-5 text-[#526276]" />
                    </div>
                    <p className="text-[13px] font-semibold text-[#334155]">
                      {speakerViewFilter === "doctor"
                        ? "No doctor conversation recorded yet"
                        : speakerViewFilter === "patient"
                          ? "No patient conversation recorded yet"
                          : "Nothing recorded yet"}
                    </p>
                    <p className="text-[11.5px] text-[#526276] mt-1 max-w-xs">
                      {speakerViewFilter !== "all"
                        ? `Click "All" or speak as ${speakerViewFilter === "doctor" ? "Doctor" : "Patient"} to view conversation.`
                        : "Press record and talk to the patient as you normally would. Each utterance lands here under whoever said it."}
                    </p>
                  </div>
                )
              }

              return (
                <>
                  {displayedTurns.map((turn) => {
                    const style = SPEAKER_STYLE[turn.speaker]
                    const shaky =
                      turn.basis !== "manual" &&
                      turn.basis !== "label" &&
                      turn.basis !== "voice" &&
                      turn.confidence < 0.5
                    const other: Speaker =
                      turn.speaker === "doctor" ? "patient" : "doctor"
                    const mine = turn.speaker === "doctor"
                    return (
                      <article
                        key={turn.id}
                        id={`turn-${turn.id}`}
                        className={`flex gap-2.5 rounded ${
                          mine ? "" : "flex-row-reverse"
                        } ${highlight.includes(turn.id) ? "ring-2 ring-[#7C3AED] bg-[#F5F3FF]" : ""}`}
                      >
                      <div
                        className={`w-7 h-7 rounded-full ${style.rail} text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5`}
                        title={style.label}
                      >
                        {style.initial}
                      </div>

                      <div
                        className={`min-w-0 max-w-[85%] ${
                          mine ? "" : "flex flex-col items-end"
                        }`}
                      >
                        <div
                          className={`border rounded-none px-3 py-2 ${style.bubble} ${
                            mine ? "" : ""
                          } ${
                            shaky
                              ? "border-dashed border-[#FCD34D] bg-[#FFFDF5]"
                              : ""
                          }`}
                        >
                          <p className="text-[12.5px] text-[#0F172A] leading-relaxed break-words text-left">
                            {turn.text}
                          </p>
                        </div>

                        <div
                          className={`flex items-center gap-2 mt-1 flex-wrap ${
                            mine ? "" : "justify-end"
                          }`}
                        >
                          <span
                            className={`text-[11px] font-bold uppercase tracking-wide border px-1.5 rounded-none ${style.chip}`}
                          >
                            {style.label}
                          </span>

                          {/* How sure the attribution is, as a bar rather than a
                              bare number -- a doctor scanning the column needs to
                              spot the shaky ones, not read percentages. */}
                          {turn.basis === "manual" || turn.basis === "label" ? (
                            <span className="text-[11px] text-[#15803D] font-semibold">
                              ✓ confirmed
                            </span>
                          ) : (
                            <span
                              className="flex items-center gap-1"
                              title={turn.cues.join(", ") || "turn order only"}
                            >
                              <span className="w-8 h-1 rounded-full bg-[#E2E8F0] overflow-hidden">
                                <span
                                  className={`block h-full rounded-full ${
                                    shaky ? "bg-[#F59E0B]" : "bg-[#94A3B8]"
                                  }`}
                                  style={{
                                    width: `${Math.round(turn.confidence * 100)}%`,
                                  }}
                                />
                              </span>
                              <span
                                className={`text-[11px] font-mono ${
                                  shaky
                                    ? "text-[#B45309] font-bold"
                                    : "text-[#526276]"
                                }`}
                              >
                                {turn.cues[0] || "turn order"}
                              </span>
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() => reassign(turn.id, other)}
                            title={`Move this line to the ${other}`}
                            className="text-[11px] font-semibold text-[#64748B] hover:text-[#1B4FD8] border border-[#E2E8F0] hover:border-[#1B4FD8] rounded px-1.5 py-px transition-colors cursor-pointer"
                          >
                            → {SPEAKER_STYLE[other].label}
                          </button>
                          <button
                            type="button"
                            onClick={() => removeTurn(turn.id)}
                            title="Remove this line"
                            className="text-[11px] font-semibold text-[#526276] hover:text-[#B91C1C] cursor-pointer"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    </article>
                  )
                })}

                {interim && (
                  <div className="flex gap-2.5 opacity-60">
                    <div className="w-7 h-7 rounded-full bg-[#CBD5E1] text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0 mt-0.5">
                      …
                    </div>
                    <p className="text-[12.5px] text-[#64748B] italic border border-dashed border-[#E2E8F0] rounded-none px-3 py-2">
                      {interim}
                    </p>
                  </div>
                )}
                <div ref={transcriptEndRef} />
              </>
            )
          })()}
          </div>
        </section>

        {/* Clinical Note */}
        <section className="xl:col-span-5 bg-white border border-[#E2E8F0] rounded-lg shadow-sm sticky top-4 overflow-hidden">
          <header className="px-4 py-3 border-b border-[#F1F5F9] flex items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-bold text-[#0F172A]">
              Clinical Note
            </h3>
            <div className="flex items-center gap-2">
              {summary && (
                <button
                  type="button"
                  onClick={copyNote}
                  title="Copy the note and the transcript"
                  className="text-[11px] font-semibold text-[#1B4FD8] hover:underline cursor-pointer"
                >
                  Copy
                </button>
              )}
              <div className="flex bg-[#F1F5F9] rounded p-0.5">
                {[
                  { key: "note" as const, label: "Insights" },
                  { key: "soap" as const, label: "SOAP" },
                  { key: "meds" as const, label: "Medicines" },
                  { key: "allergies" as const, label: `Allergies${reportedReactions.length ? ` (${reportedReactions.length})` : ""}` },
                  { key: "conflicts" as const, label: `Conflicts${conflicts.length + unresolved.length ? ` (${conflicts.length + unresolved.length})` : ""}` },
                ].map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    onClick={() => setNoteView(option.key)}
                    className={`px-2.5 py-1 text-[11px] font-bold rounded-none transition-colors cursor-pointer ${
                      noteView === option.key
                        ? "bg-white text-[#1B4FD8] shadow-sm"
                        : "text-[#526276]"
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
          </header>

          {!summary ? (
            <div className="px-4 py-10 text-center">
              <p className="text-[12.5px] font-semibold text-[#334155]">
                The note writes itself
              </p>
              <p className="text-[11.5px] text-[#526276] mt-1">
                Complaint, history, examination and advice are pulled from the
                conversation as it is recorded.
              </p>
            </div>
          ) : (
            <div className="p-4 space-y-3">
              <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
                <span className="font-mono font-bold bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] px-1.5 py-0.5 rounded">
                  {summary.language}
                </span>
                <span className="font-mono bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0] px-1.5 py-0.5 rounded">
                  {summary.durationFormatted}
                </span>
                <span className="font-mono bg-[#F8FAFC] text-[#64748B] border border-[#E2E8F0] px-1.5 py-0.5 rounded">
                  {Math.round(summary.patientShare * 100)}% patient
                </span>
              </div>

              {noteView === "meds" ? (
                <div className="space-y-2 text-[12.5px] text-[#334155]">
                  <p><b>The patient says they take:</b> {summary.currentMedicines.length ? summary.currentMedicines.join(", ") : "nothing mentioned"}</p>
                  <p className="text-[11.5px] text-[#64748B]">These are the patient's words. They are not checked against the record and are not orders.</p>
                  <p><b>Medicines named in a written note:</b> {summary.medicinesMentioned.length ? summary.medicinesMentioned.join(", ") : "none"}</p>
                </div>
              ) : noteView === "allergies" ? (
                <div className="space-y-2 text-[12.5px] text-[#334155]">
                  {reportedReactions.length === 0 && <p>No reaction to a medicine was described in this conversation.</p>}
                  {reportedReactions.map((r) => (
                    <div key={r.drug} className="rounded-lg border border-[#FDBA74] bg-[#FFF7ED] p-2.5 space-y-1">
                      <p><b>◔ {r.drug}</b>: {r.reaction}{r.historical ? " (in the past)" : ""} <span className="text-[#9A3412]">· reported, not confirmed</span></p>
                      <p className="text-[11.5px] italic text-[#64748B]">“{r.saidAs}”</p>
                      <div className="flex gap-1.5">
                        <button type="button" onClick={() => onRecordReaction?.(r)} className="h-7 px-2.5 rounded border border-[#DC2626] bg-white text-[11.5px] font-bold text-[#991B1B] cursor-pointer">Record as allergy</button>
                        <button type="button" onClick={() => onDismissReaction?.(r)} className="h-7 px-2.5 rounded border border-[#94A3B8] bg-white text-[11.5px] cursor-pointer">Not an allergy</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : noteView === "conflicts" ? (
                <div className="space-y-2 text-[12.5px] text-[#334155]">
                  {conflicts.length === 0 && unresolved.length === 0 && <p>No disagreement with the record, and every line has a confirmed speaker.</p>}
                  {conflicts.map((c) => (
                    <div key={c.field} className="rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] p-2.5 space-y-1">
                      <p><b>⚠ {c.field === "age" ? "Age" : "Weight"}:</b> {c.message}</p>
                      {contextConfirmed ? <p className="text-[#166534] font-semibold">Answered by the doctor.</p> : null}
                      <button type="button" onClick={() => onConfirmContext?.()} className="h-7 px-2.5 rounded border border-[#DC2626] bg-white text-[11.5px] font-bold text-[#991B1B] cursor-pointer">{contextConfirmed ? "Review the answer" : "Verify the patient…"}</button>
                    </div>
                  ))}
                  {unresolved.length > 0 && (
                    <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-2.5 space-y-1">
                      <p><b>{unresolved.length} line{unresolved.length > 1 ? "s" : ""} where the speaker is a guess.</b> Check who said {unresolved.length > 1 ? "them" : "it"}; the note depends on it.</p>
                      <button type="button" onClick={() => { setHighlight(unresolved.map((t) => t.id)); document.getElementById(`turn-${unresolved[0].id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }) }} className="h-7 px-2.5 rounded border border-[#F59E0B] bg-white text-[11.5px] font-bold text-[#92400E] cursor-pointer">Show them in the conversation</button>
                    </div>
                  )}
                </div>
              ) : noteView === "note" ? (
                <div className="space-y-2.5">
                  <NoteField
                    label="Chief complaint"
                    value={summary.chiefComplaint}
                    emphasis
                  />
                  {facts.length > 0 && (
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#526276]">
                        Understood from the conversation (click one to see where it was said)
                      </span>
                      <div className="flex flex-wrap gap-1.5 mt-1">
                        {facts.map((fact) => {
                          const st = FACT_STATE[fact.state]
                          const rv = factReviews[fact.id]
                          const label = effectiveLabel(fact, factReviews)
                          return (
                            <button
                              key={fact.id}
                              type="button"
                              onClick={() => showFact(fact)}
                              aria-pressed={selectedFact === fact.id}
                              title={`${st.label}${fact.detail ? `: ${fact.detail}` : ""}`}
                              className={`text-[11px] font-semibold border px-2 py-0.5 rounded-full cursor-pointer ${st.cls} ${selectedFact === fact.id ? "ring-2 ring-[#7C3AED]" : ""} ${rv?.verdict === "rejected" ? "line-through opacity-50" : ""}`}
                            >
                              {st.icon} {label ?? fact.label}
                              <span className="font-normal"> · {rv?.verdict === "verified" ? "verified" : rv?.verdict === "edited" ? "edited" : rv?.verdict === "rejected" ? "rejected" : st.label}</span>
                            </button>
                          )
                        })}
                      </div>
                      {(() => {
                        const fact = facts.find((f) => f.id === selectedFact)
                        if (!fact) return null
                        return (
                          <div className="mt-2 rounded-lg border border-[#DDD6FE] bg-[#FAF5FF] p-2.5 space-y-1.5">
                            <p className="text-[12px] text-[#334155]">
                              <b>{fact.label}</b> · {FACT_STATE[fact.state].label}
                              {fact.detail ? ` · ${fact.detail}` : ""}
                            </p>
                            <p className="text-[11px] text-[#64748B]">
                              {fact.turnIds.length ? `Said in ${fact.turnIds.length} line${fact.turnIds.length > 1 ? "s" : ""} (highlighted on the left).` : "No single line could be matched to this fact."} Changing a fact never edits the transcript.
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button type="button" onClick={() => onFactReview(fact.id, { verdict: "verified" })} className="h-7 px-2.5 rounded border border-[#86EFAC] bg-white text-[11.5px] font-bold text-[#166534] cursor-pointer">✓ Verify</button>
                              <button type="button" onClick={() => onFactReview(fact.id, { verdict: "rejected" })} className="h-7 px-2.5 rounded border border-[#FCA5A5] bg-white text-[11.5px] font-bold text-[#991B1B] cursor-pointer">✕ Reject</button>
                              <input value={editingFact} onChange={(e) => setEditingFact(e.target.value)} aria-label="Edit this fact" className="h-7 w-44 rounded border border-[#CBD5E1] px-2 text-[11.5px]" />
                              <button type="button" onClick={() => onFactReview(fact.id, { verdict: "edited", edited: editingFact })} className="h-7 px-2.5 rounded border border-[#C4B5FD] bg-white text-[11.5px] font-bold text-[#5B21B6] cursor-pointer">Save edit</button>
                              {factReviews[fact.id] && <button type="button" onClick={() => onFactReview(fact.id, null)} className="text-[11px] text-[#64748B] underline cursor-pointer">Undo</button>}
                            </div>
                          </div>
                        )
                      })()}
                    </div>
                  )}
                  <FollowUpPanel turns={turns} summary={summary} onTurns={onTurns} />
                  <NoteField
                    label="History"
                    value={summary.historyOfPresentIllness}
                  />
                  <NoteField
                    label="Examination spoken"
                    value={summary.doctorObservations.join(" ")}
                  />
                  <NoteField
                    label="Impression"
                    value={summary.assessment}
                    emphasis
                  />
                  <NoteField
                    label="Advice given"
                    value={summary.advice.join(" ")}
                  />
                  <NoteField label="Follow-up" value={summary.followUp} />
                </div>
              ) : (
                <div className="space-y-2">
                  {([
                    ["S", "Subjective", summary.soap.subjective],
                    ["O", "Objective", summary.soap.objective],
                    ["A", "Assessment", summary.soap.assessment],
                    ["P", "Plan", summary.soap.plan],
                  ] as const).map(([letter, label, text]) => (
                    <div key={letter} className="flex gap-2.5">
                      <span className="w-6 h-6 rounded bg-[#1B4FD8] text-white text-[11px] font-bold flex items-center justify-center flex-shrink-0">
                        {letter}
                      </span>
                      <div className="min-w-0">
                        <div className="text-[11px] font-bold uppercase tracking-wider text-[#526276]">
                          {label}
                        </div>
                        <p className="text-[12px] text-[#334155] leading-relaxed">
                          {text}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* What the conversation did not cover. Prompts, not scores. */}
              {Object.values(summary.coverage).some((covered) => !covered) && (
                <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-none p-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#92400E]">
                    Not heard in this conversation
                  </div>
                  <div className="flex flex-wrap gap-1.5 mt-1.5">
                    {([
                      ["symptoms", "the complaint"],
                      ["onset", "how long for"],
                      ["examination", "examination findings"],
                      ["advice", "advice"],
                      ["followUp", "follow-up"],
                    ] as const)
                      .filter(([key]) => !summary.coverage[key])
                      .map(([key, label]) => (
                        <span
                          key={key}
                          className="text-[11px] text-[#92400E] bg-white border border-[#FDE68A] px-2 py-0.5 rounded-full"
                        >
                          {label}
                        </span>
                      ))}
                  </div>
                </div>
              )}

              <p className="text-[11px] text-[#64748B] bg-[#F8FAFC] border border-[#E2E8F0] rounded-none p-2.5 leading-relaxed">
                <span className="font-semibold text-[#334155]">
                  Nothing here is an order.
                </span>{" "}
                Medicines and investigations are read from the prescription
                sheet in the next step — never from this recording.
              </p>
            </div>
          )}
        </section>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E2E8F0] rounded-none px-4 py-3 shadow-sm">
        <Btn variant="outline" size="sm" onClick={onBack}>
          ← Patient history
        </Btn>
        <div className="flex items-center gap-3">
          <span className="text-[11.5px] text-[#64748B]">
            {turns.length
              ? "Note saved to the patient's record."
              : "You can prescribe without recording."}
          </span>
          <Btn variant="primary" size="sm" onClick={onProceed}>
            Prescription sheet →
          </Btn>
        </div>
      </div>
    </div>
  )
}

function NoteField({
  label,
  value,
  emphasis,
}: {
  label: string
  value: string
  emphasis?: boolean
}) {
  return (
    <div>
      <span className="text-[11px] font-bold uppercase tracking-wider text-[#526276]">
        {label}
      </span>
      <p
        className={`text-[12px] leading-relaxed mt-0.5 ${
          value
            ? emphasis
              ? "text-[#0F172A] font-semibold"
              : "text-[#334155]"
            : "text-[#CBD5E1] italic"
        }`}
      >
        {value || "not stated"}
      </p>
    </div>
  )
}

const factSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")

/** The nurse's readings as one line for the review (only the ones that were recorded). */
function vitalsText(v?: { bp?: string; pulse?: string; temp?: string; spo2?: string; weight?: string } | null): string | undefined {
  if (!v) return undefined
  const parts: [string, string | undefined][] = [["BP", v.bp], ["Pulse", v.pulse], ["Temp", v.temp], ["SpO2", v.spo2], ["Weight", v.weight]]
  const text = parts.filter(([, x]) => x && x.trim() && x.trim() !== "--").map(([k, x]) => `${k} ${x!.trim()}`).join(", ")
  return text || undefined
}

/** A weight in kilograms from the nurse's free-text field ("3.5", "3.5 kg"), or undefined when it cannot be read with certainty. */
function weightFromVitals(text?: string): number | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:kg|kgs)?\s*$/i.exec(text ?? "")
  const kg = m ? Number(m[1]) : NaN
  return Number.isFinite(kg) && kg >= 0.3 && kg <= 400 ? kg : undefined
}

// No built-in order sets or medicine chips: they carried doses nobody on this hospital's staff had signed off.
// The doctor's own saved sets (listOrderSets) are the only sets shown. Test names below carry no dose.
const QUICK_LAB_CHIPS = [
  "Complete Blood Count (CBC)",
  "Liver Function Test (LFT)",
  "Kidney Function Test (KFT)",
  "HbA1c (Glycated Hemoglobin)",
  "Chest X-Ray PA View",
  "ECG 12-Lead",
  "Lipid Profile",
  "Urine Routine & Microscopy",
]

/**
 * Step 3: the prescription sheet -- the one and only source of orders.
 *
 * Whatever the doctor produces here (typed, drawn, or a photo of the paper they
 * just handed over) is digitised into medicines and investigations. An upload
 * runs the split the moment the file lands, because handing over the sheet *is*
 * the instruction; making the doctor press a second button to make an uploaded
 * prescription count was the difference between "it works" and "nothing
 * happened".
 */
function PrescriptionSheetStep({
  notification,
  doctor,
  diagnosis,
  onDiagnosis,
  voiceSummary,
  transcript,
  onTranscript,
  aiStatus,
  sheetMode,
  onSheetMode,
  sheetText,
  onSheetText,
  whiteboardImage,
  onWhiteboardCommit,
  uploadedRx,
  onRemoveUploadedRx,
  video,
  persistedVideo,
  rxInputRef,
  videoInputRef,
  onRxUpload,
  onVideoSelected,
  onRemoveVideo,
  splitting,
  split,
  medications,
  onMedications,
  labTests,
  onRunSplit,
  onDigitiseAndSend,
  onDigitiseAndSendBoth,
  onBackToVoice,
  onStartFresh,
  safetyPanel,
  smartRxPatient,
}: {
  notification: DoctorNotification
  doctor: DoctorAccount
  diagnosis: string
  onDiagnosis: (value: string) => void
  voiceSummary: ConsultationNoteSummary | null
  transcript: TranscriptTurn[]
  onTranscript: (turns: TranscriptTurn[], durationSeconds?: number) => void
  aiStatus: { online: boolean ;reason?: string } | null
  sheetMode: SheetMode
  onSheetMode: (mode: SheetMode) => void
  sheetText: string
  onSheetText: (value: string) => void
  whiteboardImage: string | null
  onWhiteboardCommit: (dataUrl: string | null) => void
  uploadedRx: UploadedRx | null
  onRemoveUploadedRx: () => void
  video: { name: string ;size: number ;type: string ;objectUrl: string } | null
  persistedVideo?: ConsultationRecord["video"]
  rxInputRef: React.RefObject<HTMLInputElement | null>
  videoInputRef: React.RefObject<HTMLInputElement | null>
  onRxUpload: (event: React.ChangeEvent<HTMLInputElement>) => void
  onVideoSelected: (event: React.ChangeEvent<HTMLInputElement>) => void
  onRemoveVideo: () => void
  splitting: boolean
  split: PrescriptionSplit | null
  medications: ParsedMedication[]
  onMedications: (value: ParsedMedication[]) => void
  labTests: ParsedLabTest[]
  onRunSplit: (options?: { whiteboardDataUrl?: string; source?: SheetMode }) => void
  onDigitiseAndSend: () => void
  onDigitiseAndSendBoth: () => void
  onBackToVoice: () => void
  onStartFresh: () => void
  safetyPanel?: React.ReactNode
  smartRxPatient?: SmartRxPatient | null
}) {
  const hasVideo = !!video || !!persistedVideo
  const [videoOpen, setVideoOpen] = useState(hasVideo)
  const [dragging, setDragging] = useState(false)

  // The doctor's own saved order sets
  const doctorSetKey = doctor.id || doctor.username || doctor.name
  const [mySets, setMySets] = useState(() => listOrderSets(doctorSetKey))
  const [savingSet, setSavingSet] = useState(false)
  const [setName, setSetName] = useState("")

  // Lab quick-add input state
  const [rxLabName, setRxLabName] = useState("")

  // AI Guideline Rx suggestions state (/api/ai/suggest-medications)
  const [aiRxLoading, setAiRxLoading] = useState(false)
  const [aiRxError, setAiRxError] = useState<string | null>(null)
  const [aiRxResult, setAiRxResult] = useState<{
    provisional_diagnosis?: string[]
    safety_guards?: string[]
    medication_suggestions?: Array<{
      clinical_role?: string
      generic_name: string
      strength_and_form?: string
      dosage_frequency?: string
      duration?: string
      rationale?: string
      safety_status?: string
      evidence?: { source_name?: string; source_page?: number | string; provenance?: string }
    }>
  } | null>(null)

  // Each suggestion is screened with what is already prescribed, so one that would raise a new critical alert is not a one-click add.
  const [aiScreens, setAiScreens] = useState<SuggestionScreen[]>([])
  useEffect(() => {
    const suggestions = aiRxResult?.medication_suggestions
    setAiScreens([])
    if (!suggestions?.length || !smartRxPatient) return
    let cancelled = false
    const candidates = suggestions.map((m) => ({
      name: m.generic_name,
      strength: m.strength_and_form,
      frequency: m.dosage_frequency,
      duration: m.duration,
    }))
    screenSuggestions(smartRxPatient, medications, candidates).then((res) => {
      if (!cancelled) setAiScreens(res)
    })
    return () => {
      cancelled = true
    }
  }, [aiRxResult, smartRxPatient?.patientId]) // eslint-disable-line react-hooks/exhaustive-deps

  const fetchAiRxSuggestions = async () => {
    const symptomParts = [
      diagnosis.trim(),
      voiceSummary?.chiefComplaint || "",
      ...(voiceSummary?.symptoms || []).map((s) => s.term),
    ].filter(Boolean)
    const queryText = symptomParts.join(", ")
    if (!queryText) {
      toast.error("Record the consultation or write the diagnosis on the prescription first.")
      return
    }
    setAiRxLoading(true)
    setAiRxError(null)
    try {
      const res = await apiFetch<NonNullable<typeof aiRxResult>>(
        "/api/ai/suggest-medications",
        {
          method: "POST",
          body: JSON.stringify({
            current_symptoms: queryText,
            diagnosis: diagnosis.trim(),
            // What the patient is already known to have, and what they are allergic to, so the list can be screened. "NKDA" is not an allergen.
            past_diagnoses: smartRxPatient?.baselineConditions || [],
            allergies: (smartRxPatient?.allergies || []).filter((a) => a && a.trim().toUpperCase() !== "NKDA"),
            past_reports:
              typeof smartRxPatient?.creatinineMgDl === "number"
                ? [{ test_name: "Serum Creatinine", value: `${smartRxPatient.creatinineMgDl} mg/dL` }]
                : [],
          }),
        },
      )
      // The diagnosis is the doctor's to write: a guideline match is shown as a suggestion, never filled in.
      setAiRxResult(res)
    } catch (err: any) {
      setAiRxError(err?.message || "Could not fetch AI Rx suggestions right now.")
    } finally {
      setAiRxLoading(false)
    }
  }

  const modes: { key: SheetMode ;label: string ;hint: string ;glyph: string }[] = [
    {
      key: "type",
      label: "Type it",
      hint: "Keyboard, with order sets",
      glyph: "⌨",
    },
    { key: "write", label: "Write it", hint: "Pen or stylus", glyph: "✎" },
    {
      key: "upload",
      label: "Upload it",
      hint: "Photo or scan of the paper",
      glyph: "⇪",
    },
  ]

  const append = (line: string) =>
    onSheetText(sheetText ? `${sheetText}\n${line}` : line)

  const ready =
    (sheetMode === "type" && sheetText.trim().length > 0) ||
    (sheetMode === "write" && !!whiteboardImage) ||
    (sheetMode === "upload" && !!uploadedRx)

  const orderCount = medications.length + labTests.length
  const supplyPlans = useSupplyPlans(medications)

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault()
    setDragging(false)
    const file = event.dataTransfer.files?.[0]
    if (!file || !rxInputRef.current) return
    // Route a dropped file through the same handler as the picker, so the
    // upload, the persistence and the split all behave identically.
    const transfer = new DataTransfer()
    transfer.items.add(file)
    rxInputRef.current.files = transfer.files
    rxInputRef.current.dispatchEvent(new Event("change", { bubbles: true }))
  }

  return (
    <div className="max-w-[1400px] mx-auto space-y-4">
      {/* Context carried forward from the consultation */}
      {(voiceSummary?.chiefComplaint ||
        (voiceSummary?.symptoms && voiceSummary.symptoms.length > 0)) && (
        <div className="bg-[#F0F9FF] border border-[#7DD3FC] border-l-4 border-l-[#0284C7] rounded-xl px-4 py-3 flex flex-wrap items-center gap-x-3 gap-y-2 shadow-2xs">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#0369A1] bg-white border border-[#BAE6FD] px-2.5 py-0.5 rounded-full">
            Patient Symptoms &amp; Consultation Context
          </span>
          {voiceSummary?.chiefComplaint && (
            <span className="text-[13px] text-[#0F172A] font-bold">
              {voiceSummary.chiefComplaint}
            </span>
          )}
          {voiceSummary?.symptoms?.slice(0, 6).map((sym) => (
            <span
              key={sym.term}
              className="text-[11.5px] font-bold bg-[#FEF3C7] text-[#92400E] border border-[#FCD34D] px-2.5 py-0.5 rounded-full"
            >
              ● {sym.term}
              {sym.onset ? ` (${sym.onset})` : ""}
            </span>
          ))}
          {voiceSummary?.assessment && (
            <span className="text-[12px] font-medium text-[#1E293B]">
              · {voiceSummary.assessment}
            </span>
          )}
          <button
            type="button"
            onClick={onBackToVoice}
            className="ml-auto text-[11.5px] font-bold text-[#0369A1] hover:underline cursor-pointer"
          >
            Open consultation note
          </button>
        </div>
      )}

      <FollowUpPanel
        turns={transcript}
        summary={voiceSummary}
        medicines={medications.map((m) => m.name).filter(Boolean)}
        onTurns={onTranscript}
      />

      {aiStatus && !aiStatus.online && (
        <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-none px-4 py-3 flex flex-wrap items-start gap-x-3 gap-y-1">
          <span className="text-[11px] font-bold uppercase tracking-wider text-[#92400E] mt-0.5">
            Reading offline
          </span>
          <p className="text-[12px] text-[#92400E] flex-1 min-w-[260px] leading-relaxed">
            A photographed prescription cannot be read right now (
            {aiStatus.reason}) — there is no OCR in the browser. Type the sheet
            instead and it will still be split into medicines and
            investigations.
          </p>
          <button
            type="button"
            onClick={() => onSheetMode("type")}
            className="text-[11.5px] font-semibold text-[#92400E] underline cursor-pointer"
          >
            Switch to typing
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left column: Prescription Sheet (full 7-col width) */}
        <div className="lg:col-span-7 space-y-4">
        <section className="bg-white border border-[#E2E8F0] rounded-xl shadow-sm overflow-hidden">
          <header className="px-4 py-3 border-b border-[#F1F5F9] flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[14.5px] font-bold text-[#0F172A]">
                Prescription Sheet
              </h2>
              <p className="text-[11.5px] text-[#64748B] mt-0.5">
                {notification.patientName} · {notification.age}y{" "}
                {notification.sex} ·{" "}
                <span className="font-mono">{notification.umr}</span> ·{" "}
                {doctor.name}
              </p>
            </div>
            <button
              type="button"
              onClick={fetchAiRxSuggestions}
              disabled={aiRxLoading}
              className="px-3 py-1.5 rounded bg-[#1B4FD8] hover:bg-[#1E40AF] text-white text-[11.5px] font-semibold transition-colors cursor-pointer disabled:opacity-60"
              title="Suggest medicines based on Diagnosis, Consultation Symptoms, and National Clinical Guidelines"
            >
              {aiRxLoading ? "Thinking…" : "AI Suggest Rx"}
            </button>
          </header>

          <div className="px-4 pt-3 space-y-2.5">
            {aiRxError && (
              <div className="text-[11.5px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded px-3 py-2">
                {aiRxError}
              </div>
            )}

            {aiRxResult && (
              <div className="bg-[#F8FAFF] border border-[#BFDBFE] rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-bold uppercase tracking-wider text-[#1D4ED8]">
                    AI Guideline Rx Suggestions
                    {aiRxResult.provisional_diagnosis?.length
                      ? ` · ${aiRxResult.provisional_diagnosis.join(", ")}`
                      : ""}
                  </span>
                  <button
                    type="button"
                    onClick={() => setAiRxResult(null)}
                    className="text-[11px] text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>

                {aiRxResult.safety_guards && aiRxResult.safety_guards.length > 0 && (
                  <div className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded px-2.5 py-1.5 space-y-0.5">
                    {aiRxResult.safety_guards.map((g, idx) => (
                      <div key={idx}>{g}</div>
                    ))}
                  </div>
                )}

                {aiRxResult.medication_suggestions &&
                aiRxResult.medication_suggestions.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {aiRxResult.medication_suggestions.map((med, idx) => {
                      const rxLine = [
                        med.generic_name,
                        med.strength_and_form,
                        med.dosage_frequency,
                        med.duration,
                      ]
                        .filter(Boolean)
                        .join(" ")
                      return (
                        <div
                          key={idx}
                          className="bg-white border border-[#DBEAFE] rounded p-2.5 flex flex-col justify-between gap-1.5"
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-[12px] font-bold text-[#0F172A]">
                                {med.generic_name}
                              </span>
                              {med.clinical_role && (
                                <span className="text-[11px] font-semibold uppercase bg-[#EFF6FF] text-[#1D4ED8] px-1.5 py-0.5 rounded">
                                  {med.clinical_role}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-semibold text-[#15803D] mt-0.5">
                              {[med.strength_and_form, med.dosage_frequency, med.duration]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                            {med.rationale && (
                              <p className="text-[11.5px] text-[#64748B] mt-1 line-clamp-2">
                                {med.rationale}
                              </p>
                            )}
                            {med.evidence?.source_name && (
                              <p className="text-[10.5px] text-[#64748B] mt-0.5">
                                Listed in: {med.evidence.source_name}
                                {med.evidence.source_page ? `, p. ${med.evidence.source_page}` : ""}. The dose is yours to enter.
                              </p>
                            )}
                          </div>
                          {(() => {
                            const screen = aiScreens[idx]
                            if (!screen) return smartRxPatient ? <p className="text-[10.5px] text-[#64748B]">Checking safety…</p> : null
                            if (screen.verdict === "clear") return <p className="text-[10.5px] font-semibold text-[#166534]">No new safety alerts</p>
                            if (screen.verdict === "unchecked")
                              return <p className="text-[10.5px] font-semibold text-[#92400E]">Safety check did not run: review it yourself</p>
                            const worst = screen.verdict === "blocked"
                            return (
                              <div className={`rounded border px-2 py-1 text-[10.5px] ${worst ? "border-[#FCA5A5] bg-[#FEF2F2] text-[#991B1B]" : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"}`}>
                                <b>{worst ? "Not offered: critical safety alert" : "Caution"}</b>
                                {screen.alerts.slice(0, 2).map((a) => (
                                  <div key={a.id}>{a.title}</div>
                                ))}
                              </div>
                            )
                          })()}
                          {aiScreens[idx]?.verdict === "blocked" ? null : (
                          <button
                            type="button"
                            onClick={() => {
                              onSheetMode("type")
                              append(rxLine)
                              toast.success(`Added ${med.generic_name} to sheet`)
                            }}
                            className="w-full text-center text-[11px] font-semibold text-[#1B4FD8] bg-[#EFF6FF] hover:bg-[#DBEAFE] border border-[#BFDBFE] rounded py-1 cursor-pointer transition-colors"
                          >
                            + Add to Prescription
                          </button>
                          )}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <p className="text-[11.5px] text-[#64748B]">
                    No approved guideline listing matched this diagnosis. Nothing is suggested; write the prescription yourself or use Quick Add below.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Three equal ways to produce the sheet. Cards rather than a toggle:
              the doctor picks a working method here, and uploading a photo of
              the paper they just signed is a first-class one, not a fallback. */}
          <div className="px-4 pt-3 grid grid-cols-3 gap-2.5">
            {modes.map((mode) => {
              const active = sheetMode === mode.key
              const filled =
                (mode.key === "type" && sheetText.trim().length > 0) ||
                (mode.key === "write" && !!whiteboardImage) ||
                (mode.key === "upload" && !!uploadedRx)
              return (
                <button
                  key={mode.key}
                  type="button"
                  onClick={() => onSheetMode(mode.key)}
                  className={`relative text-left border rounded-xl px-3.5 py-2.5 transition-all cursor-pointer ${
                    active
                      ? "border-[#1B4FD8] bg-[#EFF6FF] shadow-2xs ring-1 ring-[#1B4FD8]/25"
                      : "border-[#E2E8F0] bg-white hover:border-[#CBD5E1] hover:bg-[#F8FAFC]"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-[15px] leading-none ${
                        active ? "text-[#1B4FD8]" : "text-[#526276]"
                      }`}
                    >
                      {mode.glyph}
                    </span>
                    <span
                      className={`text-[12.5px] font-bold ${
                        active ? "text-[#1B4FD8]" : "text-[#334155]"
                      }`}
                    >
                      {mode.label}
                    </span>
                    {filled && (
                      <span className="ml-auto text-[11px] font-bold text-[#15803D] bg-[#DCFCE7] px-1.5 rounded-full">
                        ✓
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-[#526276] mt-0.5">
                    {mode.hint}
                  </p>
                </button>
              )
            })}
          </div>

          <div className="p-4 space-y-3">
            {sheetMode === "type" && (
              <>
                {/* Lab / Investigation quick-add */}
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded p-2">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={rxLabName}
                      onChange={(e) => setRxLabName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault()
                          const lab = rxLabName.trim()
                          if (!lab) return
                          onSheetText(sheetText ? `${sheetText}\n${lab}` : lab)
                          setRxLabName("")
                        }
                      }}
                      placeholder="Add Lab / Investigation (e.g. CBC, LFT, Chest X-Ray)"
                      className="flex-1 h-8 bg-white border border-[#CBD5E1] rounded px-2.5 text-[12px] text-[#0F172A] focus:outline-none focus:border-[#1B4FD8]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const lab = rxLabName.trim()
                        if (!lab) return
                        onSheetText(sheetText ? `${sheetText}\n${lab}` : lab)
                        setRxLabName("")
                      }}
                      disabled={!rxLabName.trim()}
                      className="h-8 px-3 bg-[#B45309] hover:bg-[#92400E] text-white text-[11.5px] font-bold rounded cursor-pointer disabled:opacity-40 transition-colors whitespace-nowrap"
                    >
                      + Add Lab
                    </button>
                  </div>
                </div>

                {/* Always-visible 1-click Clinical Order Sets */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-[#526276] mr-1">
                    Order sets:
                  </span>
                  {mySets.map((set) => (
                    <span key={set.id} className="inline-flex items-center overflow-hidden rounded-full border border-[#BBF7D0] bg-[#F0FDF4]">
                      <button
                        type="button"
                        onClick={() => onSheetText(sheetText ? `${sheetText}\n\n${set.text}` : set.text)}
                        className="px-2.5 py-1 text-[11px] font-semibold text-[#15803D] hover:bg-[#DCFCE7] cursor-pointer"
                        title="Your saved set"
                      >
                        ★ {set.title}
                      </button>
                      <button
                        type="button"
                        aria-label={`Delete ${set.title}`}
                        onClick={() => {
                          removeOrderSet(doctorSetKey, set.id)
                          setMySets(listOrderSets(doctorSetKey))
                        }}
                        className="px-1.5 py-1 text-[11px] text-[#64748B] hover:text-[#B91C1C] cursor-pointer"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  {savingSet ? (
                    <span className="inline-flex items-center gap-1">
                      <input
                        value={setName}
                        onChange={(e) => setSetName(e.target.value)}
                        maxLength={60}
                        placeholder="Name this set"
                        data-autocorrect="off"
                        className="h-7 w-36 rounded border border-[#CBD5E1] px-2 text-[11px]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const res = saveOrderSet(doctorSetKey, setName, sheetText, { patientName: notification.patientName, umr: notification.umr })
                          if (!res.ok) return toast.error(res.message)
                          setMySets(listOrderSets(doctorSetKey))
                          setSavingSet(false)
                          setSetName("")
                          toast.success("Order set saved")
                        }}
                        className="rounded bg-[#15803D] px-2 py-1 text-[11px] font-semibold text-white cursor-pointer"
                      >
                        Save
                      </button>
                      <button type="button" onClick={() => setSavingSet(false)} className="text-[11px] text-[#64748B] cursor-pointer">
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={!sheetText.trim()}
                      onClick={() => setSavingSet(true)}
                      title="Save the text on this sheet as your own reusable set. Do not include patient details."
                      className="text-[11px] font-semibold border border-dashed border-[#94A3B8] text-[#475569] hover:border-[#15803D] hover:text-[#15803D] px-2.5 py-1 rounded-full disabled:opacity-40 cursor-pointer"
                    >
                      + Save this sheet as my set
                    </button>
                  )}
                </div>

                <DictationTextarea
                  value={sheetText}
                  onChange={(event) => onSheetText(event.target.value)}
                  rows={12}
                  spellCheck={false}
                  data-autocorrect="medicine"
                  placeholder={
                    "Diagnosis: Acute pharyngitis\n\nRx:\nAzithromycin 500mg OD 3 days after food\nParacetamol 650mg TDS 5 days\n\nInvestigations:\nComplete Blood Count (CBC)\n\nAdvice: warm saline gargles, review in 5 days"
                  }
                  className="w-full border border-[#E2E8F0] rounded p-3.5 text-[13px] font-mono leading-relaxed focus:outline-none focus:border-[#1B4FD8] focus:ring-2 focus:ring-[#1B4FD8]/10 text-[#0F172A] bg-[#FCFCFD]"
                />

                <details className="group">
                  <summary className="text-[11.5px] font-semibold text-[#1B4FD8] cursor-pointer list-none select-none">
                    <span className="group-open:hidden">
                      + Common medicine &amp; lab chips
                    </span>
                    <span className="hidden group-open:inline">
                      − Hide quick chips
                    </span>
                  </summary>
                  <div className="mt-2.5 space-y-3">
                    <div>
                      <div className="text-[11px] font-bold uppercase tracking-wider text-[#526276] mb-1.5">
                        Investigations
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {QUICK_LAB_CHIPS.map((chip) => (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => append(chip)}
                            className="text-[11px] font-medium bg-[#FFFBEB] border border-[#FDE68A] text-[#92400E] hover:bg-[#FEF3C7] px-2 py-0.5 rounded-full transition-colors cursor-pointer"
                          >
                            + {chip}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </details>
              </>
            )}

            {sheetMode === "write" && (
              <PrescriptionWhiteboard
                header={{
                  patientName: notification.patientName,
                  umr: notification.umr,
                  opNumber: notification.opNumber,
                  age: notification.age,
                  sex: notification.sex,
                  doctorName: doctor.name,
                  date: new Date().toLocaleDateString(),
                }}
                onCommit={onWhiteboardCommit}
                onDigitise={(dataUrl) => {
                  onWhiteboardCommit(dataUrl)
                  onRunSplit({ whiteboardDataUrl: dataUrl, source: "write" })
                }}
                isDigitising={splitting}
              />
            )}

            {sheetMode === "upload" && (
              <>
                <input
                  ref={rxInputRef}
                  type="file"
                  accept="image/*,application/pdf,.pdf"
                  className="hidden"
                  onChange={onRxUpload}
                />
                {uploadedRx ? (
                  <div className="space-y-3">
                    {uploadedRx.kind === "document" ? (
                      <div className="border border-[#E2E8F0] rounded-none bg-[#F8FAFC] p-8 text-center">
                        <div className="text-3xl mb-2">📄</div>
                        <div className="text-[13px] font-bold text-[#334155]">
                          {uploadedRx.name}
                        </div>
                        <p className="text-[11.5px] text-[#64748B] mt-1">
                          A PDF cannot be previewed here, but it is attached to
                          the visit and was sent for reading.
                        </p>
                      </div>
                    ) : (
                      <img
                        src={uploadedRx.dataUrl}
                        alt={`Prescription for ${notification.patientName}`}
                        className="w-full max-h-[460px] object-contain bg-[#F8FAFC] border border-[#E2E8F0] rounded-none"
                      />
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-none px-3 py-2">
                      <span className="text-[#475569] font-medium truncate">
                        {uploadedRx.name} · {formatBytes(uploadedRx.size)}
                        {splitting && (
                          <span className="ml-2 text-[#1B4FD8] font-semibold">
                            reading…
                          </span>
                        )}
                      </span>
                      <div className="flex gap-3">
                        <button
                          type="button"
                          onClick={() => onRunSplit()}
                          disabled={splitting}
                          className="text-[#1B4FD8] font-semibold hover:underline disabled:opacity-50 cursor-pointer"
                        >
                          Read again
                        </button>
                        <button
                          type="button"
                          onClick={() => rxInputRef.current?.click()}
                          className="text-[#1B4FD8] font-semibold hover:underline cursor-pointer"
                        >
                          Replace
                        </button>
                        <button
                          type="button"
                          onClick={onRemoveUploadedRx}
                          className="text-[#B91C1C] font-semibold hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => rxInputRef.current?.click()}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={handleDrop}
                    className={`w-full border-2 border-dashed rounded-none p-12 text-center transition-colors cursor-pointer ${
                      dragging
                        ? "border-[#1B4FD8] bg-[#EFF6FF]"
                        : "border-[#CBD5E1] hover:border-[#1B4FD8] hover:bg-[#F8FAFF]"
                    }`}
                  >
                    <div className="w-12 h-12 rounded-full bg-[#EFF6FF] flex items-center justify-center mx-auto mb-3">
                      <Icon.Plus className="w-5 h-5 text-[#1B4FD8]" />
                    </div>
                    <div className="text-[13.5px] font-bold text-[#334155]">
                      Drop the prescription here, or click to choose
                    </div>
                    <div className="text-[11.5px] text-[#526276] mt-1">
                      JPG, PNG or PDF · it is read and split into medicines and
                      investigations straight away
                    </div>
                  </button>
                )}
              </>
            )}
          </div>

          {/* Optional video, kept below the sheet so it never competes with it */}
          <div className="border-t border-[#F1F5F9]">
            <button
              type="button"
              onClick={() => setVideoOpen((open) => !open)}
              className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[#F8FAFC] transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[12.5px] font-semibold text-[#334155]">
                  Consultation video
                </span>
                <span className="text-[11px] font-bold uppercase tracking-wide bg-[#F1F5F9] text-[#64748B] border border-[#E2E8F0] px-1.5 py-0.5 rounded-none">
                  Optional
                </span>
                {hasVideo && (
                  <span className="text-[11.5px] font-semibold text-[#15803D]">
                    attached
                  </span>
                )}
              </div>
              <span className="text-[11px] text-[#64748B] font-semibold">
                {videoOpen ? "Hide" : hasVideo ? "Show" : "Attach"}
              </span>
            </button>

            {videoOpen && (
              <div className="px-4 pb-4">
                <input
                  ref={videoInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={onVideoSelected}
                />
                {video ? (
                  <div className="space-y-2">
                    <video
                      src={video.objectUrl}
                      controls
                      className="w-full max-h-72 bg-black rounded-none"
                    />
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="text-[#475569] font-medium truncate">
                        {video.name} · {formatBytes(video.size)}
                      </span>
                      <button
                        type="button"
                        onClick={onRemoveVideo}
                        className="text-[#B91C1C] font-semibold hover:underline cursor-pointer"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => videoInputRef.current?.click()}
                    className="w-full border border-dashed border-[#CBD5E1] rounded-none p-4 text-center text-[12px] font-semibold text-[#475569] hover:border-[#1B4FD8] hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                  >
                    Upload a consultation video
                  </button>
                )}
              </div>
            )}
          </div>
        </section>
        </div>

        {/* Safety check / guidelines launcher + Parsed Orders */}
        <section className="lg:col-span-5 space-y-3.5 lg:sticky lg:top-4 lg:max-h-[calc(100vh-5.5rem)] lg:overflow-y-auto pr-0.5">
          {safetyPanel}

          <div className="bg-white border border-[#E2E8F0] rounded-xl shadow-sm overflow-hidden">
            <header className="px-4 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h3 className="text-[13.5px] font-bold text-[#0F172A]">
                  Parsed Prescription &amp; Labs
                </h3>
                {(medications.length > 0 || labTests.length > 0) && (
                  <span className="text-[11px] font-bold bg-[#DCFCE7] text-[#15803D] border border-[#BBF7D0] px-2 py-0.5 rounded-full flex items-center gap-1">
                    ✓ Live Separated
                  </span>
                )}
              </div>
              {split && (
                <span
                  title="Which engine produced this split"
                  className={`text-[11px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded border ${
                    isAiEngine(split.engine)
                      ? "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]"
                      : "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]"
                  }`}
                >
                  {ENGINE_LABELS[split.engine] || split.engine}
                </span>
              )}
            </header>

            <div className="p-4 space-y-3">
              {splitting && (
                <div className="flex items-center gap-2 text-[12px] text-[#1B4FD8] font-semibold">
                  <span className="w-3 h-3 rounded-full border-2 border-[#1B4FD8] border-t-transparent animate-spin" />
                  Digitising the sheet…
                </div>
              )}

              <OrderGroup
                tone="emerald"
                title="Medicines"
                destination="Pharmacy"
                count={medications.length}
                empty="Nothing recognised yet. Write or upload the sheet, then digitise it."
              >
                {medications.map((medication, index) => (
                  <li
                    key={index}
                    className="bg-white border border-[#DCFCE7] rounded-none px-2.5 py-2 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="text-[12px] font-bold text-[#0F172A]">
                        {medication.name}
                      </span>
                      {medication.strength && (
                        <span className="text-[11.5px] text-[#64748B] ml-1">
                          {medication.strength}
                        </span>
                      )}
                      <div className="text-[11.5px] text-[#15803D] font-semibold mt-0.5">
                        {[
                          medication.frequency,
                          medication.duration,
                          medication.instructions,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "as directed"}
                      </div>
                      <MedicineSupply
                        frequency={medication.frequency}
                        quantity={medication.quantity}
                        plan={supplyPlans[index] ?? planSupplyLocal(medication.dosage, medication.frequency, medication.duration)}
                        onFrequency={(value) =>
                          onMedications(medications.map((m, i) => (i === index ? { ...m, frequency: value, quantity: calculateMedicineQuantity(m.dosage, value, m.duration) } : m)))
                        }
                        onUseQuantity={(units) => onMedications(medications.map((m, i) => (i === index ? { ...m, quantity: units } : m)))}
                      />
                    </div>
                    <span className="text-[11px] font-mono font-bold bg-[#F0FDF4] text-[#15803D] px-1.5 py-0.5 rounded-none flex-shrink-0" title="Units to dispense">
                      ×{medication.quantity}
                    </span>
                  </li>
                ))}
              </OrderGroup>

              <OrderGroup
                tone="amber"
                title="Investigations"
                destination="Billing → Lab"
                count={labTests.length}
                empty="No investigations on this sheet."
              >
                {labTests.map((test, index) => (
                  <li
                    key={index}
                    className="bg-white border border-[#FDE68A] rounded-none px-2.5 py-2 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="text-[12px] font-bold text-[#0F172A]">
                        {test.name}
                      </span>
                      <div className="text-[11.5px] text-[#92400E] font-semibold mt-0.5">
                        {test.category}
                        {test.urgency === "STAT" && (
                          <span className="text-[#DC2626]"> · STAT</span>
                        )}
                      </div>
                    </div>
                    <span className="text-[11.5px] font-semibold text-amber-800 bg-amber-100 px-2 py-0.5 rounded-none flex-shrink-0">
                      Lab Order
                    </span>
                  </li>
                ))}
              </OrderGroup>

              {split?.diagnosis && (
                <div className="bg-[#F0FDF4] border border-[#DCFCE7] rounded-none p-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#15803D] mb-0.5">
                    Provisional Diagnosis
                  </div>
                  <div className="text-[11.5px] font-semibold text-[#0F172A]">
                    {split.diagnosis}
                  </div>
                </div>
              )}

              {split?.advice && (
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-none p-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#475569] mb-0.5">
                    Patient Advice &amp; Follow-up
                  </div>
                  <div className="text-[11.5px] text-[#334155] leading-relaxed whitespace-pre-line">
                    {split.advice}
                  </div>
                </div>
              )}

              {split?.unclassified.length ? (
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-none p-2.5">
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#526276] mb-1">
                    Could not be placed — file these by hand
                  </div>
                  <ul className="space-y-0.5">
                    {split.unclassified.map((line, index) => (
                      <li
                        key={index}
                        className="text-[11px] text-[#475569] font-mono"
                      >
                        {line}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>

            <div className="px-4 py-3 border-t border-[#F1F5F9] bg-[#FAFBFC] flex flex-wrap items-center gap-2">
              <Btn
                variant="outline"
                size="sm"
                onClick={() => onRunSplit()}
                disabled={!ready || splitting}
              >
                {splitting
                  ? "Digitising…"
                  : orderCount
                    ? "Digitise again"
                    : "Digitise the sheet"}
              </Btn>
              <Btn
                variant="primary"
                size="sm"
                onClick={onDigitiseAndSend}
                disabled={!ready || splitting}
              >
                Review &amp; send →
              </Btn>
              <Btn
                variant="primary"
                size="sm"
                onClick={onDigitiseAndSendBoth}
                disabled={!ready || splitting}
              >
                Digitise &amp; send both ✓
              </Btn>
              <button
                type="button"
                onClick={onStartFresh}
                className="ml-auto text-[11.5px] font-semibold text-[#64748B] hover:text-[#B91C1C] cursor-pointer"
              >
                Clear sheet
              </button>
            </div>
          </div>

          {/* Where the two halves of this sheet go. Stated on the screen where
              the sheet is written, because the routing is the part of the
              workflow a doctor cannot see from their own desk -- particularly
              that an unpaid investigation never reaches the laboratory. */}
          <div className="bg-white border border-[#E2E8F0] rounded-none shadow-sm p-4">
            <h3 className="text-[12px] font-bold text-[#0F172A] mb-3">
              When you send this
            </h3>
            <ol className="space-y-3">
              {[
                {
                  tone: "#15803D",
                  bg: "#DCFCE7",
                  step: "Medicines",
                  to: "Pharmacy queue",
                  detail:
                    "Arrives with the patient's details and a one-line clinical summary. The pharmacist verifies an image-sourced sheet against the original.",
                  count: medications.length,
                },
                {
                  tone: "#92400E",
                  bg: "#FEF3C7",
                  step: "Investigations",
                  to: "Reception billing → Laboratory",
                  detail:
                    "The lab cannot see the order until reception collects payment — an unpaid investigation is invisible to them by design.",
                  count: labTests.length,
                },
                {
                  tone: "#1D4ED8",
                  bg: "#DBEAFE",
                  step: "This visit",
                  to: labTests.length
                    ? "Awaiting Billing"
                    : "Consultation Completed",
                  detail: labTests.length
                    ? "Closed out as awaiting billing, because there are investigations to pay for."
                    : "Closed out as completed — nothing to bill.",
                  count: null as number | null,
                },
              ].map((row) => (
                <li key={row.step} className="flex gap-2.5">
                  <span
                    className="w-1 rounded-full flex-shrink-0"
                    style={{ backgroundColor: row.tone }}
                    aria-hidden
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[11.5px] font-bold text-[#0F172A]">
                        {row.step}
                      </span>
                      {row.count !== null && (
                        <span
                          className="text-[11px] font-mono font-bold px-1.5 rounded-full"
                          style={{ backgroundColor: row.bg, color: row.tone }}
                        >
                          {row.count}
                        </span>
                      )}
                      <span className="text-[11px] text-[#64748B]">
                        → {row.to}
                      </span>
                    </div>
                    <p className="text-[11.5px] text-[#526276] leading-relaxed mt-0.5">
                      {row.detail}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          <div className="flex items-center justify-between gap-2">
            <Btn variant="outline" size="sm" onClick={onBackToVoice}>
              ← Consultation notes
            </Btn>
            <span className="text-[11px] text-[#526276]">
              Every line is editable in the next step.
            </span>
          </div>
        </section>
      </div>
    </div>
  )
}

// "vision": the model read the sheet's image and split it in one pass
// (split_prescription_file in the backend) -- an AI split like "llm", not one
// of the weaker fallbacks the amber styling below warns about.
const isAiEngine = (engine: string) => engine === "llm" || engine === "vision"

const ENGINE_LABELS: Record<string, string> = {
  llm: "AI model",
  vision: "AI model",
  smart_ocr: "Smart OCR",
  heuristic: "Keyword match",
  browser: "Offline match",
  unavailable: "Not digitised",
  manual: "Entered by hand",
}

function OrderGroup({
  tone,
  title,
  destination,
  count,
  empty,
  children,
}: {
  tone: "emerald" | "amber"
  title: string
  destination: string
  count: number
  empty: string
  children: React.ReactNode
}) {
  const palette =
    tone === "emerald"
      ? {
          head: "text-[#15803D]",
          pill: "bg-[#DCFCE7] text-[#15803D]",
          box: "bg-[#F8FEF9] border-[#DCFCE7]",
        }
      : {
          head: "text-[#92400E]",
          pill: "bg-[#FEF3C7] text-[#92400E]",
          box: "bg-[#FFFDF5] border-[#FDE68A]",
        }

  return (
    <div className={`border rounded-none p-3 ${palette.box}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5">
          <span className={`text-[12px] font-bold ${palette.head}`}>
            {title}
          </span>
          <span
            className={`text-[11px] font-mono font-bold px-1.5 rounded-full ${palette.pill}`}
          >
            {count}
          </span>
        </div>
        <span className="text-[11px] font-bold uppercase tracking-wider text-[#526276]">
          {destination}
        </span>
      </div>
      {count === 0 ? (
        <p className="text-[11px] text-[#526276] italic">{empty}</p>
      ) : (
        <ul className="space-y-1.5 max-h-52 overflow-y-auto">{children}</ul>
      )}
    </div>
  )
}

// ── Tab 3: review and dispatch ───────────────────────────────────────────────

function ReviewAndDispatch({
  split,
  splitting,
  diagnosis,
  advice,
  onDiagnosis,
  onAdvice,
  medications,
  labTests,
  onMedications,
  onLabTests,
  voiceSummary,
  consultation,
  canDispatch,
  pending,
  dispatchResult,
  onDispatch,
  dispatchBusy,
  onBackToSheet,
  onGoToCharges,
  onNextPatient,
  safetyPanel,
  aiReview,
  authorisation,
  patientName,
  patientAge,
  patientSex,
  smartRxState,
  allergies = [],
  noKnownAllergy = false,
  details = {},
  onAddAllergy,
  onSetNoKnownAllergy,
  onUpdateDetails,
}: {
  split: PrescriptionSplit | null
  splitting: boolean
  diagnosis: string
  advice: string
  onDiagnosis: (value: string) => void
  onAdvice: (value: string) => void
  medications: ParsedMedication[]
  labTests: ParsedLabTest[]
  onMedications: (value: ParsedMedication[]) => void
  onLabTests: (value: ParsedLabTest[]) => void
  voiceSummary: ConsultationNoteSummary | null
  consultation?: ConsultationRecord
  canDispatch: boolean
  pending: { pharmacy: boolean ;lab: boolean ;unreadSheet: boolean }
  dispatchResult: DispatchResult | null
  onDispatch: (targets?: DispatchTargets) => void
  dispatchBusy?: boolean
  onBackToSheet: () => void
  onGoToCharges?: () => void
  onNextPatient?: () => void
  safetyPanel?: React.ReactNode
  aiReview?: React.ReactNode
  authorisation?: Authorisation
  patientName?: string
  patientAge?: number
  patientSex?: string
  smartRxState?: SmartRxState
  allergies?: AllergyEntry[]
  noKnownAllergy?: boolean
  details?: PatientDetails
  onAddAllergy?: (text: string, severity: AllergySeverity) => void
  onSetNoKnownAllergy?: (val: boolean) => void
  onUpdateDetails?: (patch: Partial<PatientDetails>) => void
}) {
  // The hospital's own tests (lab catalogue, imaging, tests Administration added) with their live prices.
  const [, setTestListTick] = useState(0)
  useEffect(() => {
    const bump = () => setTestListTick((n) => n + 1)
    const offs = [PriceMaster.onUpdate(bump), DiagnosticTariffDatabase.onUpdate(bump)]
    window.addEventListener("hospai_imaging_catalogue_ready", bump)
    return () => {
      offs.forEach((f) => f())
      window.removeEventListener("hospai_imaging_catalogue_ready", bump)
    }
  }, [])
  const orderable = getOrderableTests()
  const findOrderable = (name: string) => orderable.find((t) => t.name.toLowerCase() === name.trim().toLowerCase())
  const labTotal = labTests.reduce(
    (sum, test) => sum + priceForTest(test.name),
    0,
  )
  const alreadyDispatched = consultation?.dispatch === "Dispatched"
  // Each half locks on its own receipt. Medicines already at the pharmacy must
  // not be edited here -- the pharmacist is looking at them -- but investigations
  // that have not gone anywhere yet are still the doctor's to change.
  const pharmacySent = !!consultation?.prescriptionId
  const hasPureLab = labTests.some((t) => !isRadiologyTest(t.name, t.category))
  const hasRadiology = labTests.some((t) => isRadiologyTest(t.name, t.category))
  const pureLabSent = !!consultation?.labOrderId
  const radSent = !!consultation?.radiologyOrderRef
  const labSent =
    (!hasPureLab || pureLabSent) &&
    (!hasRadiology || radSent) &&
    (hasPureLab || hasRadiology)

  const investigationsDestination =
    hasPureLab && hasRadiology
      ? "Reception billing → Laboratory & Radiology Worklist"
      : hasRadiology
      ? "Reception billing → Radiology Examination Worklist"
      : "Reception billing → Laboratory"

  const investigationsSentLabel = [
    consultation?.labOrderId,
    consultation?.radiologyOrderRef,
  ]
    .filter(Boolean)
    .join(" · ")

  const medicineCount = medications.filter((m) => m.name.trim()).length
  const labTestCount = labTests.filter((t) => t.name.trim()).length

  const inventoryMeds = useMemo(() => {
    try {
      return PharmacyDatabase.getMedicines()
    } catch {
      return []
    }
  }, [])

  const handleMedNameBlur = (idx: number, typedVal: string) => {
    if (!typedVal || !typedVal.trim()) return
    const match = matchPrescriptionToInventory(typedVal, inventoryMeds)
    if (match.matchedMedicine) {
      const med = match.matchedMedicine
      const updated = medications.map((m, i) => {
        if (i !== idx) return m
        return {
          ...m,
          name: med.medicineName || med.brandName || typedVal,
          strength: m.strength || match.prescribedStrength || med.strength || "",
          dosage: m.dosage || "",
          route: m.route || "Oral",
          medicineId: med.id,
        }
      })
      onMedications(updated)
    }
  }

  if (!split && !medications.length && !labTests.length) {
    return (
      <div className="max-w-xl bg-white border border-[#DDE2EC] rounded p-8 text-center">
        <div className="text-3xl mb-2">🤖</div>
        <h3 className="text-[14px] font-bold text-gray-900">
          Nothing to review yet
        </h3>
        <p className="text-[12.5px] text-[#64748B] mt-1.5">
          {splitting
            ? "The sheet is being digitised…"
            : "Write, draw or upload the prescription sheet first — the medicines and the investigations read off it appear here for you to check."}
        </p>
        <div className="mt-4">
          <Btn variant="outline" size="sm" onClick={onBackToSheet}>
            ← Back to the prescription sheet
          </Btn>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-4 w-full">
      {split && (
        <div
          className={`border rounded px-4 py-3 ${
            isAiEngine(split.engine)
              ? "bg-[#EFF6FF] border-[#BFDBFE]"
              : "bg-[#FFFBEB] border-[#FDE68A]"
          }`}
        >
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[12.5px] font-bold text-gray-900">
              Extracted Items
            </span>
            <span className="text-[11px] font-bold uppercase px-1.5 py-0.5 rounded bg-white border border-[#CBD5E1] text-[#475569]">
              {isAiEngine(split.engine)
                ? "AI Model"
                : split.engine === "smart_ocr"
                  ? "Smart OCR Engine"
                  : split.engine === "heuristic"
                    ? "Keyword match"
                    : split.engine === "browser"
                      ? "Offline keyword match"
                      : split.engine}
            </span>
          </div>
          <p className="text-[12px] text-[#475569] mt-1">
            {split.summary ||
              `${medications.length} medicine(s) and ${labTests.length} investigation(s) identified.`}
          </p>
          {split.engine !== "llm" && (
            <p className="text-[11.5px] text-[#92400E] mt-1">
              The language model was not reachable, so this split came from
              keyword matching. Check every row before dispatching.
            </p>
          )}
          {split.unclassified.length > 0 && (
            <div className="mt-2 bg-white border border-[#E2E8F0] rounded p-2.5">
              <div className="text-[11.5px] uppercase tracking-wide text-[#526276] font-bold mb-1">
                Could not be placed — add these by hand
              </div>
              <ul className="space-y-0.5">
                {split.unclassified.map((line, index) => (
                  <li
                    key={index}
                    className="text-[11.5px] text-[#475569] font-mono"
                  >
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {authorisation && (
        <section className="bg-white border border-[#DDE2EC] rounded p-4 space-y-2" aria-label="Before you send">
          <h3 className="text-[13px] font-bold text-gray-900">Before you send</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12.5px] text-[#334155]">
            <div>
              <p><b>Diagnosis:</b> {diagnosis?.trim() || <span className="text-[#B45309]">not written yet</span>}</p>
              <p><b>Follow-up:</b> {voiceSummary?.followUp || <span className="text-[#64748B]">not stated</span>}</p>
              <p><b>Orders:</b> {medicineCount} medicine{medicineCount === 1 ? "" : "s"}, {labTestCount} investigation{labTestCount === 1 ? "" : "s"}</p>
            </div>
            <div className="space-y-1">
              {([["Medicines", authorisation.medicines], ["Investigations", authorisation.investigations]] as const).map(([label, st]) => (
                <div key={label}>
                  <span className={`mr-1.5 rounded border px-1.5 py-0.5 text-[10.5px] font-bold ${st.state === "ready" ? "bg-[#DCFCE7] text-[#166534] border-[#86EFAC]" : st.state === "checking" ? "bg-[#DBEAFE] text-[#1E40AF] border-[#93C5FD]" : st.state === "needs_reason" ? "bg-[#FEF3C7] text-[#92400E] border-[#FDE68A]" : "bg-[#FEE2E2] text-[#991B1B] border-[#FCA5A5]"}`}>
                    {st.state === "ready" ? "✓ Ready" : st.state === "checking" ? "… Checking" : st.state === "needs_reason" ? "◔ Needs a reason" : "⚠ Blocked"}
                  </span>
                  <b>{label}</b>
                  {st.reasons.map((r) => <p key={r} className="ml-1 text-[11.5px] text-[#7F1D1D]">• {r}</p>)}
                </div>
              ))}
              {authorisation.warnings.map((w) => <p key={w} className="text-[11.5px] text-[#92400E]">◔ {w}</p>)}
            </div>
          </div>
          <p className="text-[11px] text-[#64748B]">The server checks again when you send, and only then are the orders confirmed.</p>
        </section>
      )}

      <section className="bg-white border border-[#DDE2EC] rounded p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wide text-[#526276] mb-1">
            Diagnosis
          </label>
          <DictationInput
            value={diagnosis}
            onChange={(event) => onDiagnosis(event.target.value)}
            disabled={alreadyDispatched}
            placeholder="Clinical diagnosis"
            className="w-full border border-[#DDE2EC] rounded px-3 py-2 text-[13px] focus:outline-none focus:border-[#1B4FD8] disabled:bg-[#F8FAFC]"
          />
          {/* The note is offered, never written in: an impression pulled out of a
              recording is a suggestion, and the diagnosis on the chart is the
              doctor's. */}
          {!alreadyDispatched &&
            voiceSummary?.assessment &&
            voiceSummary.assessment !== diagnosis && (
              <button
                type="button"
                onClick={() => onDiagnosis(voiceSummary.assessment)}
                className="mt-1 text-[11px] text-[#1B4FD8] font-semibold hover:underline text-left cursor-pointer"
              >
                Use from the note: "{voiceSummary.assessment}"
              </button>
            )}
        </div>
        <div>
          <label className="block text-[11px] font-bold uppercase tracking-wide text-[#526276] mb-1">
            Advice
          </label>
          <DictationTextarea
            value={advice}
            onChange={(event) => onAdvice(event.target.value)}
            disabled={alreadyDispatched}
            rows={2}
            placeholder="General advice / follow-up instructions"
            className="w-full border border-[#DDE2EC] rounded px-3 py-2 text-[13px] focus:outline-none focus:border-[#1B4FD8] disabled:bg-[#F8FAFC] resize-y"
          />
          {!alreadyDispatched &&
            voiceSummary &&
            (voiceSummary.advice.length > 0 || voiceSummary.followUp) && (
              <button
                type="button"
                onClick={() =>
                  onAdvice(
                    [...voiceSummary.advice, voiceSummary.followUp]
                      .filter(Boolean)
                      .join(" "),
                  )
                }
                className="mt-1 text-[11px] text-[#1B4FD8] font-semibold hover:underline text-left cursor-pointer"
              >
                Use the advice you gave in the room
              </button>
            )}
        </div>
      </section>

      {voiceSummary && (
        <section className="bg-white border border-[#DDE2EC] rounded">
          <header className="px-4 py-2.5 border-b border-[#F1F5F9] flex items-center justify-between gap-2 flex-wrap">
            <h3 className="text-[13px] font-bold text-gray-900">
              Consultation note
            </h3>
            <span className="text-[11.5px] font-mono text-[#526276]">
              {voiceSummary.durationFormatted} · {voiceSummary.language} ·{" "}
              {voiceSummary.turnCount} exchanges
            </span>
          </header>
          <p className="px-4 py-3 text-[12.5px] text-[#475569] leading-relaxed">
            {voiceSummary.narrative}
          </p>
          <p className="px-4 pb-3 text-[11px] text-[#526276]">
            Filed with this visit. The orders below come from the prescription
            sheet, not from the recording.
          </p>
        </section>
      )}

      {smartRxState ? (
        <SmartRxClinicalReport
          diagnosis={diagnosis}
          advice={advice}
          patientId={consultation?.umr}
          encounterId={consultation?.encounterId}
          patientName={patientName || "Patient"}
          patientAge={patientAge}
          patientSex={patientSex}
          medications={medications}
          labTests={labTests}
          smartRxState={smartRxState}
          allergies={allergies}
          noKnownAllergy={noKnownAllergy}
          details={details}
          onAddAllergy={(text, sev) => onAddAllergy?.(text, sev)}
          onSetNoKnownAllergy={(v) => onSetNoKnownAllergy?.(v)}
          onUpdateDetails={(patch) => onUpdateDetails?.(patch)}
          onUpdateMedication={(idx, patch) => {
            onMedications(
              medications.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
            )
          }}
          onBackToSheet={onBackToSheet}
          onSendPlan={(decision, justification) => {
            if (decision === "reject") {
              toast("Prescription rejected and logged to SmartRx audit trail. Returning to Prescription Sheet.")
              onBackToSheet()
              return
            }
            if (justification.trim()) {
              onAdvice(advice ? `${advice}\n[SmartRx ${decision.toUpperCase()}: ${justification.trim()}]` : `[SmartRx ${decision.toUpperCase()}: ${justification.trim()}]`)
            }
            onDispatch()
          }}
          sending={dispatchBusy}
          alreadySent={alreadyDispatched}
          aiReview={aiReview}
        />
      ) : (
        <>
          {safetyPanel}
          {aiReview}
        </>
      )}

      {/* Medicines -> pharmacy */}
      <section className="bg-white border border-[#DDE2EC] rounded">
        <div className="px-4 py-2.5 border-b border-[#DDE2EC] flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h3 className="text-[13px] font-bold text-gray-900">
              💊 Medicines → Pharmacy
            </h3>
            <p className="text-[11px] text-[#64748B]">
              Digitised and summarised with the patient's details for the
              pharmacist.
            </p>
          </div>
          {!pharmacySent && (
            <Btn
              variant="outline"
              size="xs"
              onClick={() =>
                onMedications([...medications, { ...EMPTY_MEDICATION }])
              }
            >
              + Add medicine
            </Btn>
          )}
        </div>

        {medications.length === 0 ? (
          <p className="px-4 py-6 text-center text-[12px] text-[#526276]">
            No medicines on this sheet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead className="bg-[#F8FAFC] text-[11.5px] uppercase tracking-wide text-[#526276]">
                <tr>
                  {[
                    "Medicine",
                    "Strength",
                    "Dose",
                    "Frequency",
                    "Duration",
                    "Qty",
                    "Instructions",
                    "",
                  ].map((header) => (
                    <th
                      key={header}
                      className="text-left font-bold px-3 py-2 whitespace-nowrap"
                    >
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {medications.map((medication, index) => {
                  const update = (
                    field: keyof ParsedMedication,
                    value: string | number,
                  ) =>
                    onMedications(
                      medications.map((m, i) => {
                        if (i !== index) return m
                        const updated = { ...m, [field]: value }
                        if (field === "dosage" || field === "frequency" || field === "duration") {
                          updated.quantity = calculateMedicineQuantity(
                            field === "dosage" ? String(value) : updated.dosage,
                            field === "frequency" ? String(value) : updated.frequency,
                            field === "duration" ? String(value) : updated.duration,
                          )
                        }
                        return updated
                      }),
                    )
                  const cell =
                    "w-full bg-transparent border border-transparent hover:border-[#DDE2EC] focus:border-[#1B4FD8] focus:bg-white rounded px-1.5 py-1 focus:outline-none disabled:hover:border-transparent"
                  return (
                    <tr key={index}>
                      <td className="px-3 py-1.5 min-w-[170px]">
                        <input
                          value={medication.name}
                          disabled={pharmacySent}
                          list="rx-inventory-suggestions"
                          onChange={(e) => update("name", e.target.value)}
                          onBlur={(e) => handleMedNameBlur(index, e.target.value)}
                          placeholder="e.g. Paracetamol or par 650"
                          className={`${cell} font-semibold text-gray-900`}
                        />
                        {!pharmacySent && (
                          <StockBadge
                            name={medication.name}
                            strength={medication.strength}
                            quantity={medication.quantity}
                            onPick={(name) => update("name", name)}
                          />
                        )}
                      </td>
                      <td className="px-3 py-1.5 w-24">
                        <input
                          value={medication.strength}
                          disabled={pharmacySent}
                          onChange={(e) => update("strength", e.target.value)}
                          className={cell}
                        />
                      </td>
                      <td className="px-3 py-1.5 w-24">
                        <input
                          value={medication.dosage}
                          disabled={pharmacySent}
                          onChange={(e) => update("dosage", e.target.value)}
                          className={cell}
                        />
                      </td>
                      <td className="px-3 py-1.5 w-28">
                        <input
                          value={medication.frequency}
                          disabled={pharmacySent}
                          onChange={(e) => update("frequency", e.target.value)}
                          className={cell}
                        />
                      </td>
                      <td className="px-3 py-1.5 w-24">
                        <input
                          value={medication.duration}
                          disabled={pharmacySent}
                          onChange={(e) => update("duration", e.target.value)}
                          className={cell}
                        />
                      </td>
                      <td className="px-3 py-1.5 w-16">
                        <input
                          type="number"
                          min={1}
                          value={medication.quantity}
                          disabled={pharmacySent}
                          onChange={(e) =>
                            update(
                              "quantity",
                              Math.max(1, parseInt(e.target.value, 10) || 1),
                            )
                          }
                          className={`${cell} font-mono`}
                        />
                      </td>
                      <td className="px-3 py-1.5 min-w-[150px]">
                        <DictationInput
                          value={medication.instructions}
                          disabled={pharmacySent}
                          onChange={(e) =>
                            update("instructions", e.target.value)
                          }
                          className={cell}
                        />
                      </td>
                      <td className="px-3 py-1.5 w-8">
                        {!pharmacySent && (
                          <button
                            type="button"
                            onClick={() =>
                              onMedications(
                                medications.filter((_, i) => i !== index),
                              )
                            }
                            title="Remove"
                            className="text-[#B91C1C] font-bold px-1"
                          >
                            ✕
                          </button>
                        )}
                      </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <datalist id="rx-inventory-suggestions">
                {inventoryMeds.slice(0, 100).map((m) => (
                  <option
                    key={m.id}
                    value={`${m.medicineName || m.brandName || ""}${m.strength ? " " + m.strength : ""}`}
                  >
                    {m.brandName && m.brandName !== m.medicineName
                      ? `${m.brandName} (${m.medicineName})`
                      : m.medicineName}
                  </option>
                ))}
              </datalist>
            </div>
          )}
        </section>

        {/* Lab tests -> reception billing -> lab */}
        <section className="bg-white border border-[#DDE2EC] rounded">
          <div className="px-4 py-2.5 border-b border-[#DDE2EC] flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h3 className="text-[13px] font-bold text-gray-900">
                🧪 Lab tests → Reception billing → Laboratory
              </h3>
              <p className="text-[11px] text-[#64748B]">
                The lab sees these only once reception has collected payment.
              </p>
            </div>
            {!labSent && (
              <Btn
                variant="outline"
                size="xs"
                onClick={() =>
                  onLabTests([
                    ...labTests,
                    { name: "", category: "Pathology", urgency: "Routine" },
                  ])
                }
              >
                + Add test
              </Btn>
            )}
          </div>

          <datalist id="dp-orderable-tests">
            {orderable.map((t) => (
              <option key={`${t.kind}-${t.name}`} value={t.name}>
                {`${t.kind} · ${t.price > 0 ? `₹${t.price}` : "price not set"}`}
              </option>
            ))}
          </datalist>
          {labTests.length === 0 ? (
            <p className="px-4 py-6 text-center text-[12px] text-[#526276]">
              No investigations on this sheet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead className="bg-[#F8FAFC] text-[11.5px] uppercase tracking-wide text-[#526276]">
                  <tr>
                    {["Investigation", "Category", "Price", "Urgency", "Order Status", ""].map(
                      (header) => (
                        <th
                          key={header}
                          className="text-left font-bold px-3 py-2 whitespace-nowrap"
                        >
                          {header}
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1F5F9]">
                  {labTests.map((test, index) => {
                    const update = (
                      field: keyof ParsedLabTest,
                      value: string,
                    ) =>
                      onLabTests(
                        labTests.map((t, i) =>
                          i === index ? { ...t, [field]: value } : t,
                        ),
                      )
                    const cell =
                      "w-full bg-transparent border border-transparent hover:border-[#DDE2EC] focus:border-[#1B4FD8] focus:bg-white rounded px-1.5 py-1 focus:outline-none"
                    return (
                      <tr key={index}>
                        <td className="px-3 py-1.5 min-w-[240px]">
                          <input
                            value={test.name}
                            disabled={labSent}
                            list="dp-orderable-tests"
                            placeholder="Type or pick a test"
                            onChange={(e) => {
                              const typed = e.target.value
                              const hit = findOrderable(typed)
                              onLabTests(
                                labTests.map((t, i) =>
                                  i === index
                                    ? { ...t, name: typed, category: hit ? (hit.kind === "Radiology" ? "Radiology" : "Pathology") : t.category }
                                    : t,
                                ),
                              )
                            }}
                            className={`${cell} font-semibold text-gray-900`}
                          />
                        </td>
                        <td className="px-3 py-1.5 w-36">
                          <select
                            value={test.category}
                            disabled={labSent}
                            onChange={(e) => update("category", e.target.value)}
                            className={`${cell} cursor-pointer`}
                          >
                            {[
                              "Pathology",
                              "Radiology",
                              "Cardiology",
                              "Other",
                              ].map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-3 py-1.5 w-24 font-mono text-[11.5px]">
                          {(() => {
                            const price = priceForTest(test.name)
                            return test.name.trim() ? (
                              price > 0 ? (
                                <span className="text-slate-800">₹{price.toLocaleString("en-IN")}</span>
                              ) : (
                                <span className="text-amber-700" title="Administration has not set a price for this test (Rates & Charges)">not set</span>
                              )
                            ) : null
                          })()}
                        </td>
                        <td className="px-3 py-1.5 w-28">
                          <select
                            value={test.urgency}
                            disabled={labSent}
                            onChange={(e) => update("urgency", e.target.value)}
                            className={`${cell} cursor-pointer ${
                              test.urgency === "STAT"
                                ? "text-[#DC2626] font-bold"
                                : ""
                            }`}
                          >
                            <option value="Routine">Routine</option>
                            <option value="STAT">STAT</option>
                          </select>
                        </td>
                        <td className="px-3 py-1.5 w-28 font-medium text-[#475569]">
                          <span className="text-[11px] bg-slate-100 text-slate-700 font-semibold px-2 py-0.5 rounded">
                            {labSent ? "Sent to Billing" : "Ready"}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 w-8">
                          {!labSent && (
                            <button
                              type="button"
                              onClick={() =>
                                onLabTests(
                                  labTests.filter((_, i) => i !== index),
                                )
                              }
                              title="Remove"
                              className="text-[#B91C1C] font-bold px-1"
                            >
                              ✕
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <datalist id="rx-inventory-suggestions">
                {inventoryMeds.slice(0, 100).map((m) => (
                  <option
                    key={m.id}
                    value={`${m.medicineName || m.brandName || ""}${m.strength ? " " + m.strength : ""}`}
                  >
                    {m.brandName && m.brandName !== m.medicineName
                      ? `${m.brandName} (${m.medicineName})`
                      : m.medicineName}
                  </option>
                ))}
              </datalist>
            </div>
          )}
        </section>

      {/* Dispatch -- each half on its own button, because a consultation often
          produces only one of them and neither should wait on the other. */}
      <section className="bg-white border border-[#DDE2EC] rounded overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#DDE2EC]">
          <h3 className="text-[13px] font-bold text-gray-900">
            Send the orders
          </h3>
          <p className="text-[11px] text-[#64748B]">
            Medicines and investigations travel separately. Send whichever this
            sheet has — or one now and the other after you have added it.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[#F1F5F9]">
          <DispatchHalf
            title="Medicines"
            destination="Pharmacy"
            tone="emerald"
            count={medicineCount}
            sent={pharmacySent}
            sentLabel={consultation?.prescriptionId}
            pending={pending.pharmacy}
            emptyLabel={
              pending.unreadSheet
                ? "Sheet could not be read"
                : "No medicines on this sheet"
            }
            note={
              pending.unreadSheet
                ? "Nothing could be digitised. Sending puts the original image in front of the pharmacist to read."
                : undefined
            }
            onSend={() => onDispatch({ pharmacy: true, lab: false })}
            busy={dispatchBusy}
          />
          <DispatchHalf
            title="Investigations"
            destination={investigationsDestination}
            tone="amber"
            count={labTestCount}
            sent={labSent}
            sentLabel={investigationsSentLabel || consultation?.labOrderId || consultation?.radiologyOrderRef}
            pending={pending.lab}
            emptyLabel="No investigations on this sheet"
            note={
              labTestCount > 0 && !labSent
                ? "Sent to reception for centralized billing before departmental processing."
                : undefined
            }
            onSend={() => onDispatch({ pharmacy: false, lab: true })}
            busy={dispatchBusy}
          />
        </div>

        <div className="px-4 py-3 bg-[#F8FAFC] border-t border-[#DDE2EC] flex flex-wrap items-center justify-between gap-3">
          <Btn variant="outline" size="sm" onClick={onBackToSheet}>
            ← Prescription sheet
          </Btn>

          <div className="flex items-center gap-2 flex-wrap">
            {dispatchResult &&
              !dispatchResult.errors.length &&
              onNextPatient && (
                <Btn variant="outline" size="sm" onClick={onNextPatient}>
                  Call next patient →
                </Btn>
              )}
            {canDispatch ? (
              <Btn variant="primary" size="sm" disabled={dispatchBusy} onClick={() => onDispatch()}>
                {pending.pharmacy && pending.lab ? "Send both →" : "Send all pending →"}
              </Btn>
            ) : !canDispatch ? (
              // "All sent" and "nothing to send" look identical from the button's
              // point of view and mean opposite things to the doctor.
              pharmacySent || labSent ? (
                <span className="text-[12px] font-semibold text-[#15803D]">
                  ✓ Everything on this sheet has been sent
                </span>
              ) : (
                <span className="text-[12px] text-[#526276]">
                  Nothing to send yet — add a medicine or an investigation
                  above.
                </span>
              )
            ) : null}
          </div>
        </div>
      </section>

      {dispatchResult && !dispatchResult.errors.length && (
        <div className="bg-[#F0FDF4] border border-[#BBF7D0] rounded p-4">
          <h3 className="text-[13px] font-bold text-[#15803D] mb-2">
            ✓{" "}
            {dispatchResult.sentToPharmacy && (dispatchResult.sentToLab || dispatchResult.sentToRadiology)
              ? "All orders dispatched to reception billing and departments"
              : dispatchResult.sentToPharmacy
                ? "Medicines sent to pharmacy"
                : "Investigations sent for billing"}
          </h3>
          <ul className="space-y-1 text-[12.5px] text-[#166534]">
            {dispatchResult.sentToPharmacy && dispatchResult.prescriptionId && (
              <li>
                <span className="font-mono font-bold">
                  {dispatchResult.prescriptionId}
                </span>{" "}
                — {dispatchResult.medicineCount} medicine(s) are in the pharmacy
                queue with the patient's details and a summary.
              </li>
            )}
            {dispatchResult.sentToLab && dispatchResult.labOrderId && (
              <li>
                <span className="font-mono font-bold">
                  {dispatchResult.labOrderId}
                </span>{" "}
                — {dispatchResult.labTestCount} laboratory investigation(s) sent to reception
                for patient billing. They reach the laboratory worklist as soon as
                payment is collected at reception.
              </li>
            )}
            {dispatchResult.sentToRadiology && (dispatchResult.radiologyOrderRef || dispatchResult.radiologyCount) && (
              <li>
                <span className="font-mono font-bold">
                  {dispatchResult.radiologyOrderRef || "RAD-ORDER"}
                </span>{" "}
                — {dispatchResult.radiologyCount} radiology study(ies) sent to reception
                for patient billing. They appear in the Radiology Examination Worklist with Pending Payment status, and unlock for scanning upon payment confirmation.
              </li>
            )}
            {pending.pharmacy && (
              <li className="text-[#92400E]">
                The medicines on this sheet have not been sent yet.
              </li>
            )}
            {pending.lab && (
              <li className="text-[#92400E]">
                The investigations on this sheet have not been sent yet.
              </li>
            )}
          </ul>
        </div>
      )}

      {/* Always in reach: where the orders stand and the buttons that send them. */}
      <div className="sticky bottom-0 z-30 -mx-1 border-t border-[#CBD5E1] bg-white/95 px-4 py-2.5 shadow-[0_-4px_12px_rgba(15,23,42,0.08)] backdrop-blur flex flex-wrap items-center gap-2" role="region" aria-label="Send orders">
        <Btn variant="outline" size="sm" onClick={onBackToSheet}>← Sheet</Btn>
        <button type="button" onClick={() => document.querySelector('[data-testid="ai-case-review"]')?.scrollIntoView({ behavior: "smooth", block: "start" })} className="h-8 px-3 rounded-lg border border-[#C4B5FD] bg-white text-[12px] font-bold text-[#5B21B6] cursor-pointer">SmartRx review ↑</button>
        <span className="text-[11.5px] text-[#475569]">
          {authorisation ? (authorisation.medicines.state === "blocked" || authorisation.investigations.state === "blocked" ? "⚠ Something must be settled first" : authorisation.medicines.state === "checking" ? "… Safety check running" : "✓ Nothing is stopping you") : ""}
        </span>
        <span className="ml-auto flex flex-wrap gap-2">
          <Btn variant="outline" size="sm" disabled={dispatchBusy || !pending.pharmacy || authorisation?.medicines.state === "blocked" || authorisation?.medicines.state === "checking"} onClick={() => onDispatch({ pharmacy: true, lab: false })}>Send medicines</Btn>
          <Btn variant="outline" size="sm" disabled={dispatchBusy || !pending.lab || authorisation?.investigations.state === "blocked"} onClick={() => onDispatch({ pharmacy: false, lab: true })}>Send investigations</Btn>
          <Btn variant="primary" size="sm" disabled={dispatchBusy || !canDispatch || authorisation?.medicines.state === "blocked" || authorisation?.medicines.state === "checking" || authorisation?.investigations.state === "blocked"} onClick={() => onDispatch()}>{pending.pharmacy && pending.lab ? "Send both →" : "Send all pending →"}</Btn>
        </span>
      </div>
    </div>
  )
}

const STOCK_STYLE: Record<StockKind, string> = {
  in_stock: "bg-[#DCFCE7] text-[#166534]",
  low: "bg-[#FEF3C7] text-[#92400E]",
  out_of_stock: "bg-[#FEE2E2] text-[#991B1B]",
  unclassified: "bg-[#F1F5F9] text-[#475569]",
  unknown: "",
}

/** Pharmacy stock for one prescribed medicine, with one-click close names when it is missing or unclassified. Information only. */
const StockBadge = React.memo(function StockBadge({
  name,
  strength,
  quantity,
  onPick,
}: {
  name: string
  strength?: string
  quantity: number
  onPick: (name: string) => void
}) {
  const status = useMemo(() => {
    if (!name.trim()) return null
    const query = strength && !name.includes(strength) ? `${name} ${strength}` : name
    return stockStatusFor(
      findMatchingMedicine({ medicineName: query, strength }, PharmacyDatabase.getMedicines(), PharmacyDatabase.getBatches()),
      quantity,
    )
  }, [name, strength, quantity])
  if (!status || status.kind === "unknown" || status.kind === "in_stock") {
    return status?.kind === "in_stock" ? (
      <span className={`mt-0.5 inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${STOCK_STYLE.in_stock}`}>{status.label}</span>
    ) : null
  }
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-1">
      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${STOCK_STYLE[status.kind]}`}>{status.label}</span>
      {status.suggestions.length > 0 && <span className="text-[10px] text-[#64748B]">Use:</span>}
      {status.suggestions.map((sugg) => (
        <button
          key={sugg}
          type="button"
          onClick={() => onPick(sugg)}
          className="rounded border border-[#CBD5E1] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#1E3A8A] hover:bg-[#EFF6FF] cursor-pointer"
        >
          {sugg}
        </button>
      ))}
    </div>
  )
})

/** One destination on the review screen: what it gets, whether it has it yet. */
function DispatchHalf({
  title,
  destination,
  tone,
  count,
  sent,
  sentLabel,
  pending,
  emptyLabel,
  note,
  onSend,
  busy,
}: {
  title: string
  destination: string
  tone: "emerald" | "amber"
  count: number
  sent: boolean
  sentLabel?: string
  pending: boolean
  emptyLabel: string
  note?: string
  onSend: () => void
  busy?: boolean
}) {
  const palette =
    tone === "emerald"
      ? { text: "text-[#15803D]", pill: "bg-[#DCFCE7] text-[#15803D]" }
      : { text: "text-[#92400E]", pill: "bg-[#FEF3C7] text-[#92400E]" }

  return (
    <div className="p-4 flex flex-col gap-2">
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`text-[12.5px] font-bold ${palette.text}`}>
          {title}
        </span>
        <span
          className={`text-[11px] font-mono font-bold px-1.5 rounded-full ${palette.pill}`}
        >
          {count}
        </span>
        <span className="text-[11px] text-[#64748B]">→ {destination}</span>
      </div>

      {note && (
        <p className="text-[11px] text-[#64748B] leading-relaxed">{note}</p>
      )}

      {sent ? (
        <div className="flex items-center gap-2 mt-auto pt-1">
          <span className="text-[12px] font-semibold text-[#15803D]">
            ✓ Sent
          </span>
          {sentLabel && (
            <span className="text-[11px] font-mono text-[#64748B]">
              {sentLabel}
            </span>
          )}
        </div>
      ) : pending ? (
        <div className="mt-auto pt-1">
          <Btn variant="primary" size="sm" disabled={busy} onClick={onSend}>
            Send to {destination.split(" → ")[0].toLowerCase()} →
          </Btn>
        </div>
      ) : (
        <p className="text-[11.5px] text-[#526276] italic mt-auto pt-1">
          {emptyLabel}
        </p>
      )}
    </div>
  )
}
