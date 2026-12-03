import type { ComprehensiveClaimRecord, MailPurpose } from "../types/insurance"
import { getBranding } from "../lib/branding"
import type { InlineCidImage } from "./insuranceMail"

export interface EmailKvRow {
  label: string
  value: string
  highlight?: boolean
}

export interface InsurerEmailSectionInput {
  purposeLabel: string
  caseId: string
  recipientTitle: string
  introText: string
  patientRows: EmailKvRow[]
  clinicalRows: EmailKvRow[]
  financialRows: EmailKvRow[]
  attachments: string[]
  senderName: string
  senderSubtitle?: string
  note?: string
  hospitalName?: string
  hasLogo?: boolean
}

const esc = (s: unknown): string =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")

const inr = (n?: number | null): string =>
  typeof n === "number" && Number.isFinite(n) ? `₹${n.toLocaleString("en-IN")}` : "—"

const fmtDate = (d?: string | null): string => {
  if (!d) return "—"
  const dt = new Date(d)
  return Number.isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
}

function renderKvTable(title: string, rows: EmailKvRow[]): string {
  const valid = rows.filter((r) => r.value && r.value.trim() !== "")
  if (!valid.length) return ""
  const trs = valid
    .map((r, idx) => {
      const bg = r.highlight ? "#eff6ff" : idx % 2 === 0 ? "#ffffff" : "#f8fafc"
      const valColor = r.highlight ? "#1d4ed8" : "#0f172a"
      const valSize = r.highlight ? "14px" : "13px"
      return (
        `<tr style="background-color:${bg};">` +
        `<td style="padding:9px 12px;border-bottom:1px solid #e2e8f0;width:36%;font-size:12.5px;font-weight:700;color:#334155;vertical-align:top;">${esc(r.label)}</td>` +
        `<td style="padding:9px 12px;border-bottom:1px solid #e2e8f0;font-size:${valSize};font-weight:700;color:${valColor};vertical-align:top;">${esc(r.value)}</td>` +
        `</tr>`
      )
    })
    .join("")

  return (
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 18px 0;border:1px solid #cbd5e1;border-radius:6px;overflow:hidden;">` +
    `<thead><tr><th colspan="2" align="left" style="padding:10px 12px;background-color:#f1f5f9;border-bottom:2px solid #cbd5e1;font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#1e3a8a;">${esc(title)}</th></tr></thead>` +
    `<tbody>${trs}</tbody>` +
    `</table>`
  )
}

/** Extract configured hospital logo from branding as an inline CID image attachment. */
export function getHospitalLogoInlineImages(): InlineCidImage[] {
  const logoSrc = getBranding().hospitalLogo?.src
  if (!logoSrc) return []
  const match = /^data:(image\/(?:png|jpeg|jpg|gif|webp));base64,([\s\S]+)$/i.exec(logoSrc.trim())
  if (!match) return []
  const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase()
  const b64 = match[2].replace(/\s+/g, "")
  if (!b64) return []
  const ext = mime === "image/jpeg" ? "jpg" : mime.split("/")[1] || "png"
  return [
    {
      cid: "hospital-logo",
      name: `hospital-logo.${ext}`,
      type: mime,
      contentBase64: b64,
    },
  ]
}

/** Render a Gmail-compatible inline-styled HTML email with structured tables and bulleted attachments. */
export function renderInsurerEmailHtml(input: InsurerEmailSectionInput): string {
  const branding = getBranding()
  const hospitalName = (input.hospitalName ?? branding.hospitalName ?? "").trim()
  const hasLogo = input.hasLogo ?? getHospitalLogoInlineImages().length > 0

  const attachmentsHtml = input.attachments.length
    ? `<ul style="margin:8px 0 0 0;padding-left:20px;color:#0f172a;font-size:13px;line-height:1.6;">` +
      input.attachments.map((a) => `<li style="margin:3px 0;"><strong>${esc(a)}</strong></li>`).join("") +
      `</ul>`
    : `<p style="margin:6px 0 0 0;font-size:13px;color:#64748b;">No supporting documents attached.</p>`

  const noteHtml = input.note?.trim()
    ? `<div style="margin:0 0 18px 0;padding:10px 12px;background-color:#fffbeb;border-left:3px solid #d97706;font-size:13px;color:#78350f;line-height:1.5;"><strong>Note:</strong> ${esc(input.note).replace(/\n/g, "<br/>")}</div>`
    : ""

  const logoCellHtml = hasLogo
    ? `<td valign="middle" style="padding-right:14px;width:1%;white-space:nowrap;">` +
      `<img src="cid:hospital-logo" alt="${esc(hospitalName || "Hospital Logo")}" style="display:block;max-height:44px;max-width:150px;width:auto;height:auto;border-radius:4px;background-color:#ffffff;padding:3px;" />` +
      `</td>`
    : ""

  const hospitalNameHtml = hospitalName
    ? `<div style="color:#ffffff;font-size:15.5px;font-weight:700;letter-spacing:0.01em;line-height:1.25;">${esc(hospitalName)}</div>` +
      `<div style="color:#93c5fd;font-size:12.5px;font-weight:700;letter-spacing:0.01em;margin-top:2px;">Hospital Insurance &amp; TPA Desk</div>`
    : `<div style="color:#ffffff;font-size:16px;font-weight:700;letter-spacing:0.01em;">Hospital Insurance &amp; TPA Desk</div>`

  const senderClean = input.senderName.trim()
  const subtitleClean = (input.senderSubtitle || "Insurance & TPA Coordination Desk").trim()
  const showSubtitle = subtitleClean.toLowerCase() !== senderClean.toLowerCase() && !(senderClean.toLowerCase() === "insurance desk" && !input.senderSubtitle)

  return (
    `<!DOCTYPE html><html><body style="margin:0;padding:0;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:20px 12px;">` +
    `<tr><td align="center">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background-color:#ffffff;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;">` +
    // Header banner
    `<tr><td style="background-color:#0f172a;padding:18px 24px;border-bottom:4px solid #2563eb;">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>` +
    logoCellHtml +
    `<td valign="middle">` +
    hospitalNameHtml +
    `<div style="padding-top:4px;color:#cbd5e1;font-size:12px;">Claim Reference: <strong style="color:#ffffff;">${esc(input.caseId)}</strong></div>` +
    `</td>` +
    `<td valign="top" align="right" style="padding-left:12px;white-space:nowrap;"><span style="display:inline-block;padding:4px 10px;background-color:#1e40af;color:#eff6ff;font-size:11px;font-weight:700;border-radius:4px;text-transform:uppercase;letter-spacing:0.04em;">${esc(input.purposeLabel)}</span></td>` +
    `</tr></table>` +
    `</td></tr>` +
    // Body
    `<tr><td style="padding:22px 24px;">` +
    `<p style="margin:0 0 10px 0;font-size:14px;color:#0f172a;">Dear <strong>${esc(input.recipientTitle)}</strong>,</p>` +
    `<p style="margin:0 0 18px 0;font-size:13.5px;line-height:1.55;color:#334155;">${esc(input.introText)}</p>` +
    noteHtml +
    renderKvTable("Patient Details", input.patientRows) +
    renderKvTable("Admission & Clinical Details", input.clinicalRows) +
    renderKvTable("Financial Summary", input.financialRows) +
    `<div style="margin:0 0 20px 0;padding:12px 14px;background-color:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;">` +
    `<div style="font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#1e3a8a;margin-bottom:4px;">Attached Documents</div>` +
    attachmentsHtml +
    `</div>` +
    // Closing
    `<p style="margin:0 0 14px 0;font-size:13px;line-height:1.5;color:#334155;">Kindly review the details and attached documents, and reply to this email thread keeping the claim reference <strong>[${esc(input.caseId)}]</strong> in the subject line.</p>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-top:1px solid #e2e8f0;padding-top:14px;">` +
    `<tr><td style="font-size:13px;color:#0f172a;line-height:1.5;">` +
    `Regards,<br/><strong>${esc(senderClean)}</strong>` +
    (showSubtitle ? `<br/><span style="color:#475569;font-weight:600;">${esc(subtitleClean)}</span>` : "") +
    `</td></tr></table>` +
    `</td></tr>` +
    `</table>` +
    `</td></tr></table>` +
    `</body></html>`
  )
}

export function buildClaimEmailPackage(
  c: ComprehensiveClaimRecord,
  purpose: MailPurpose,
  opts?: {
    queryId?: string
    senderName?: string
    attachments?: string[]
    extraNote?: string
  },
): { text: string; html: string; inlineImages: InlineCidImage[] } {
  const pa = c.preAuth
  const q = opts?.queryId ? c.queries.find((x) => x.id === opts.queryId) : undefined
  const recipientTitle = `${c.policy.tpaName || c.policy.insurerName || "Insurer / TPA"} Team`
  const senderName = opts?.senderName || "Insurance Coordinator"

  const docs =
    opts?.attachments ??
    c.documents
      .filter((d) => d.status === "Verified")
      .map((d) => (d.fileName ? `${d.documentType} — ${d.fileName}` : d.documentType))

  const introText =
    purpose === "Pre-Auth"
      ? "Please find attached the cashless pre-authorization request and supporting clinical documents for the patient below."
      : purpose === "Claim"
        ? "Please find attached the final claim submission along with the finalized billing and discharge documents for the patient below."
        : purpose === "Eligibility"
          ? "Kindly confirm policy status, available sum insured balance, and room eligibility for the patient below."
          : purpose === "Query Response"
            ? `In response to your query${q ? ` (${q.id}): “${q.queryText}”` : ""}, please find our reply and the requested supporting documents below.`
            : purpose === "Enhancement"
              ? "We request an enhancement of the approved cashless authorization amount for the patient below."
              : "Please find the insurance case update and supporting documents for the patient below."

  const patientRows: EmailKvRow[] = [
    { label: "Patient Name", value: c.patientName || "—" },
    { label: "UHID / Patient ID", value: c.patientId || "—" },
    { label: "Age / Gender", value: [c.age ? `${c.age} Yrs` : "", c.gender || ""].filter(Boolean).join(" · ") || "—" },
    { label: "Insurer / TPA", value: [c.policy.insurerName, c.policy.tpaName].filter(Boolean).join(" / ") || "—" },
    { label: "Policy Number", value: c.policy.policyNumber || "—" },
    ...(c.policy.memberId ? [{ label: "Member / TPA Card ID", value: c.policy.memberId }] : []),
  ]

  const clinicalRows: EmailKvRow[] = [
    { label: "Encounter / Department", value: [c.encounterType, c.department].filter(Boolean).join(" · ") || "—" },
    { label: "Admission Date", value: fmtDate(c.admissionDate) },
    ...(c.dischargeDate ? [{ label: "Discharge Date", value: fmtDate(c.dischargeDate) }] : []),
    ...(pa && purpose !== "Eligibility"
      ? [
          { label: "Diagnosis", value: `${pa.diagnosis || "—"}${pa.icdCode ? ` (${pa.icdCode})` : ""}` },
          ...(pa.procedures?.length
            ? [{ label: "Procedures", value: pa.procedures.map((l) => `${l.packageCode} ${l.procedureName} @ ${l.ratePercent}%`).join("; ") }]
            : []),
        ]
      : []),
    ...(q ? [{ label: "Query Reference", value: `${q.id}: ${q.queryText}` }] : []),
  ]

  const financialRows: EmailKvRow[] = []
  if (pa && purpose === "Pre-Auth") {
    financialRows.push({ label: "Estimated Pre-Auth Requested", value: inr(pa.requestedAmount), highlight: true })
  }
  if (pa?.approvalCode && purpose !== "Pre-Auth") {
    financialRows.push({ label: "Pre-Auth Approval Code", value: pa.approvalCode })
    financialRows.push({ label: "Pre-Auth Approved Amount", value: inr(pa.approvedAmount), highlight: true })
  }
  if (purpose === "Claim" || c.invoiceNo || c.finalClaimAmount > 0) {
    if (c.invoiceNo) financialRows.push({ label: "Final Invoice Number", value: c.invoiceNo })
    if (c.totalHospitalBill > 0) financialRows.push({ label: "Total Hospital Bill", value: inr(c.totalHospitalBill) })
    if (c.finalClaimAmount > 0) financialRows.push({ label: "Final Claim Amount", value: inr(c.finalClaimAmount), highlight: true })
  }
  if (!financialRows.length && c.policy.sumInsured) {
    financialRows.push({ label: "Sum Insured", value: inr(c.policy.sumInsured) })
  }

  const textLines = [
    `Dear ${recipientTitle},`,
    "",
    introText,
    ...(opts?.extraNote ? ["", `Note: ${opts.extraNote}`] : []),
    "",
    "PATIENT DETAILS",
    ...patientRows.map((r) => `  ${r.label}: ${r.value}`),
    "",
    "ADMISSION & CLINICAL DETAILS",
    ...clinicalRows.map((r) => `  ${r.label}: ${r.value}`),
    ...(financialRows.length ? ["", "FINANCIAL SUMMARY", ...financialRows.map((r) => `  ${r.label}: ${r.value}`)] : []),
    "",
    "ATTACHED DOCUMENTS",
    ...(docs.length ? docs.map((d) => `  • ${d}`) : ["  • None"]),
    "",
    "Regards,",
    senderName,
    ...(senderName.trim().toLowerCase() === "insurance desk" ? [] : ["Insurance Desk"]),
  ]

  const inlineImages = getHospitalLogoInlineImages()
  const html = renderInsurerEmailHtml({
    purposeLabel: purpose,
    caseId: c.id,
    recipientTitle,
    introText,
    patientRows,
    clinicalRows,
    financialRows,
    attachments: docs,
    senderName,
    note: opts?.extraNote,
    hasLogo: inlineImages.length > 0,
  })

  return { text: textLines.join("\n"), html, inlineImages }
}
