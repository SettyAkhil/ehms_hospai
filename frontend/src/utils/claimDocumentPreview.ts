import type { ComprehensiveClaimRecord, DocumentChecklistItem } from "../types/insurance"
import type { PatientDocument } from "../services/patientMessaging"
import { getCsrfToken, getHospitalCode } from "../lib/api"
import { API_BASE } from "../lib/constants"
import { buildBillDocument, buildCompiledDischargeSummaryDocument } from "../lib/patientDocuments"
import { fetchBillingSourceSnapshot, fetchHospAiDischargeSummarySource } from "./insuranceSourceDocs"

export interface LoadedDocumentPreview {
  kind: "pdf" | "image"
  blob: Blob
  mimeType: string
  fileName: string
  source: "server" | "generated"
}

async function ensureCsrfToken(): Promise<string | undefined> {
  let token = getCsrfToken()
  if (!token && typeof fetch !== "undefined") {
    try {
      await fetch(`${API_BASE}/api/auth/me`, {
        method: "GET",
        credentials: "include",
        headers: { "X-Hospital-Code": getHospitalCode() },
      })
      token = getCsrfToken()
    } catch {}
  }
  return token
}

export async function uploadClaimDocumentFile(
  caseId: string,
  docId: string,
  file: File | Blob,
  fileName?: string,
): Promise<{ fileName: string; fileUrl: string; mimeType: string; sizeBytes: number }> {
  const form = new FormData()
  if (file instanceof File) {
    form.append("file", file)
  } else {
    form.append("file", file, fileName || `${docId}.pdf`)
  }
  if (fileName) form.append("fileName", fileName)
  const csrfToken = await ensureCsrfToken()
  const res = await fetch(
    `${API_BASE}/api/insurance/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(docId)}/file`,
    {
      method: "POST",
      credentials: "include",
      headers: {
        "X-Hospital-Code": getHospitalCode(),
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: form,
    },
  )
  if (!res.ok) {
    let msg = `Failed to upload document (${res.status})`
    try {
      const body = await res.json()
      if (body?.error) msg = body.error
    } catch {}
    throw new Error(msg)
  }
  return res.json()
}

export async function uploadClaimDocumentBase64(
  caseId: string,
  docId: string,
  fileName: string,
  dataUrlOrBase64: string,
): Promise<{ fileName: string; fileUrl: string; mimeType: string; sizeBytes: number }> {
  const csrfToken = await ensureCsrfToken()
  const res = await fetch(
    `${API_BASE}/api/insurance/cases/${encodeURIComponent(caseId)}/documents/${encodeURIComponent(docId)}/file`,
    {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "X-Hospital-Code": getHospitalCode(),
        ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: JSON.stringify({ fileName, contentBase64: dataUrlOrBase64 }),
    },
  )
  if (!res.ok) {
    let msg = `Failed to save attached document (${res.status})`
    try {
      const body = await res.json()
      if (body?.error) msg = body.error
    } catch {}
    throw new Error(msg)
  }
  return res.json()
}

function isSourceIntegratedDoc(d: DocumentChecklistItem): boolean {
  const t = d.documentType.toLowerCase().trim()
  const fn = (d.fileName || "").toLowerCase()
  return (
    t === "final itemised bill" ||
    t === "final bill" ||
    t === "discharge summary" ||
    t === "generated discharge summary" ||
    fn.endsWith("-itemised-bill.pdf") ||
    fn.endsWith("-final-bill.pdf") ||
    fn.startsWith("discharge-summary-")
  )
}

function patientDocumentToBlob(doc: PatientDocument): Blob {
  if (!doc || typeof doc.base64 !== "string" || !doc.base64.trim()) {
    throw new Error("Source PDF generation returned empty content.")
  }
  const binary = atob(doc.base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  const blob = new Blob([bytes], { type: "application/pdf" })
  if (blob.size === 0) {
    throw new Error("Generated PDF Blob is empty.")
  }
  return blob
}

/**
 * Fetch the original source PDF directly from HospAI Clinical Summaries
 * (buildCompiledDischargeSummaryDocument) or Billing (buildBillDocument).
 * Never generates placeholder or Insurance-synthesized substitutes.
 */
export async function buildSourceDocumentPdfBlob(
  c: ComprehensiveClaimRecord,
  d: DocumentChecklistItem,
): Promise<Blob> {
  const t = d.documentType.toLowerCase().trim()
  if (t.includes("discharge summary")) {
    const src = await fetchHospAiDischargeSummarySource(c)
    const doc = await buildCompiledDischargeSummaryDocument(src.data, src.narrative, src.review)
    return patientDocumentToBlob(doc)
  }
  const snap = await fetchBillingSourceSnapshot(c, d.invoiceNo)
  const billDoc = await buildBillDocument(snap.bill)
  return patientDocumentToBlob(billDoc)
}

export async function fetchClaimDocumentPreview(
  c: ComprehensiveClaimRecord,
  d: DocumentChecklistItem,
): Promise<LoadedDocumentPreview> {
  const fileName = d.fileName || `${d.documentType}.pdf`
  const lowerName = fileName.toLowerCase()

  const url = `${API_BASE}/api/insurance/cases/${encodeURIComponent(c.id)}/documents/${encodeURIComponent(d.id)}/file?fileName=${encodeURIComponent(fileName)}`
  const res = await fetch(url, {
    method: "GET",
    credentials: "include",
    headers: { "X-Hospital-Code": getHospitalCode() },
  })

  if (res.ok) {
    const blob = await res.blob()
    const mime = res.headers.get("content-type") || blob.type || "application/octet-stream"
    const isPdf = mime.includes("pdf") || lowerName.endsWith(".pdf")
    return {
      kind: isPdf ? "pdf" : "image",
      blob,
      mimeType: mime,
      fileName,
      source: "server",
    }
  }

  // Fallback to fetching directly from the original HospAI / Billing source builder
  if (res.status === 404 && isSourceIntegratedDoc(d)) {
    const blob = await buildSourceDocumentPdfBlob(c, d)
    return {
      kind: "pdf",
      blob,
      mimeType: "application/pdf",
      fileName,
      source: "generated",
    }
  }

  let errMsg = `Unable to load document (${res.status})`
  try {
    const body = await res.json()
    if (body?.error) errMsg = body.error
  } catch {}
  if (res.status === 404) {
    errMsg = `The file binary for "${fileName}" was not stored on the server. Click Replace to upload the file so it can be previewed.`
  }
  throw new Error(errMsg)
}
