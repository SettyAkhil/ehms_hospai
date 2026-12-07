import { RadiologyStudyRecord } from "../services/billingDb"
import { getBranding } from "../lib/branding"
import { ReconstructedDocument } from "../services/templateExtractionService"
import { substitutePlaceholders, PatientReportContext } from "../components/radiology/ReconstructedReportRenderer"

export interface ImagingCatalogItemMinimal {
  study: string
  indication?: string
  technique?: string
  defaultFindings?: string[]
  defaultImpression?: string[]
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;")
}

export function renderReconstructedDocToHtml(
  doc: ReconstructedDocument,
  context: PatientReportContext
): string {
  const pagesHtml = doc.pages
    .map((page, pIdx) => {
      const elementsHtml = page.elements
        .map((el) => {
          const raw = el.content || ""
          const text = escapeHtml(substitutePlaceholders(raw, context))
          const fontSize = el.fontSize || 10
          const weight = el.fontWeight || "normal"
          const fontStyle = el.fontStyle || "normal"
          const align = el.textAlign || "left"
          const color = el.color || "#0f172a"
          const marginTop = el.marginTop ?? 2
          const marginBottom = el.marginBottom ?? 3

          if (el.type === "heading") {
            return `<div style="font-size: ${fontSize}pt; font-weight: ${weight}; text-align: ${align}; color: ${color}; text-transform: uppercase; margin-top: ${marginTop}px; margin-bottom: ${marginBottom}px; line-height: 1.35;">${text}</div>`
          }

          if (el.type === "divider") {
            return `<div style="margin-top: ${marginTop}px; margin-bottom: ${marginBottom}px;"><hr style="border: 0; border-top: ${el.border || '1.5px solid #cbd5e1'}; margin: 0;" /></div>`
          }

          if (el.type === "image" && el.src) {
            const alignClass = align === "center" ? "text-align: center;" : align === "right" ? "text-align: right;" : "text-align: left;"
            const imgWidth = el.width ? (typeof el.width === "number" ? `${el.width}px` : el.width) : "140px"
            return `<div style="${alignClass} margin-top: ${marginTop}px; margin-bottom: ${marginBottom}px;"><img src="${el.src}" alt="${el.alt || 'Logo'}" style="max-width: 100%; width: ${imgWidth}; height: auto;" /></div>`
          }

          if (el.type === "table" && el.tableData) {
            const borderStyle = el.tableData.borderStyle || "1px solid #cbd5e1"
            const headerCount = el.tableData.headerRowCount || 1
            const rows = (el.tableData.rows || [])
              .map((row, rIdx) => {
                const isHeader = rIdx < headerCount
                const cells = (row.cells || [])
                  .map((cell) => {
                    const cellText = escapeHtml(substitutePlaceholders(cell.content, context))
                    return `<td colspan="${cell.colSpan || 1}" rowspan="${cell.rowSpan || 1}" style="border: ${cell.border || borderStyle}; padding: 4px 6px; text-align: ${cell.align || 'left'}; font-weight: ${cell.bold || isHeader ? 'bold' : 'normal'}; font-style: ${cell.italic ? 'italic' : 'normal'}; background-color: ${cell.backgroundColor || (isHeader ? '#f8fafc' : '#ffffff')}; color: ${cell.color || '#0f172a'}; font-size: 8.5pt; vertical-align: top;">${cellText}</td>`
                  })
                  .join("")
                return `<tr style="background-color: ${isHeader ? '#f8fafc' : '#ffffff'};">${cells}</tr>`
              })
              .join("")
            return `<div style="margin-top: ${marginTop}px; margin-bottom: ${marginBottom}px; overflow-x: auto;"><table style="width: 100%; border-collapse: collapse; border: ${borderStyle};">${rows}</table></div>`
          }

          return `<div style="font-size: ${fontSize}pt; font-weight: ${weight}; font-style: ${fontStyle}; text-align: ${align}; color: ${color}; line-height: 1.5; margin-top: ${marginTop}px; margin-bottom: ${marginBottom}px; white-space: pre-wrap;">${text}</div>`
        })
        .join("")

      return `
        <section class="page">
          ${elementsHtml}
        </section>
      `
    })
    .join("")

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Radiology Diagnostic Report - ${escapeHtml(context.study || "Report")}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 0;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    @media print {
      body { padding: 12mm 14mm 16mm 14mm; }
    }
    .page { width: 100%; }
    .page + .page { page-break-before: always; }
    table { page-break-inside: auto; }
    tr, img { page-break-inside: avoid; }
    .print-footer {
      position: fixed;
      left: 0; right: 0; bottom: 0;
      font-size: 7.5pt;
      color: #94a3b8;
      border-top: 1px solid #e2e8f0;
      padding-top: 3px;
      background: #ffffff;
    }
    @media screen {
      body { background: #e2e8f0; }
      .page { width: 210mm; min-height: 297mm; margin: 12px auto; padding: 14mm; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.15); }
      .print-footer { display: none; }
    }
  </style>
</head>
<body>
  ${pagesHtml}
  <div class="print-footer">Radiology Diagnostic Report &bull; ${escapeHtml(context.patientName || "")} &bull; ${escapeHtml(context.accessionNo || "")}</div>
</body>
</html>`
}

export function printRadiologyDocument(
  study: RadiologyStudyRecord,
  defaultCatalog?: ImagingCatalogItemMinimal[],
  reconstructedDoc?: ReconstructedDocument,
  /** The context the on-screen preview used -- so print shows exactly what was previewed,
   *  including findings that live in structured field values rather than study.findings. */
  contextOverride?: PatientReportContext
): void {
  // If reconstructed document layout is supplied, print faithful reconstructed layout
  if (reconstructedDoc) {
    const findingsStr = study.findings && study.findings.length > 0
      ? (Array.isArray(study.findings) ? study.findings.join("\n") : String(study.findings))
      : ""
    const impressionStr = study.impression && study.impression.length > 0
      ? (Array.isArray(study.impression) ? study.impression.join("\n") : String(study.impression))
      : ""

    const context: PatientReportContext = {
      patientName: study.patient,
      mrn: study.mrn,
      umr: study.umr,
      study: study.study,
      modality: study.modality,
      indication: study.indication,
      technique: study.technique,
      comparison: study.comparison,
      findings: findingsStr,
      impression: impressionStr,
      radiologist: study.radiologist || "Consultant Radiologist",
      referringDoctor: study.provider,
      date: study.signedAt || study.finalizedAt || study.ordered || new Date().toLocaleDateString("en-IN"),
      accessionNo: study.accessionNo,
      billingStatus: study.paymentStatus || "Settled",
    }

    const effective: PatientReportContext = contextOverride ? { ...context, ...contextOverride } : context
    let html = renderReconstructedDocToHtml(reconstructedDoc, effective)
    // Templates without {{findings}} / {{impression}} slots used to print without the
    // radiologist's actual findings. Append them so nothing entered is lost.
    const docJson = JSON.stringify(reconstructedDoc)
    const hasSlot = (name: string) => new RegExp("\\{\\{\\s*" + name + "\\s*\\}\\}", "i").test(docJson)
    const toText = (v?: string | string[]) => (Array.isArray(v) ? v.join("\n") : v || "").trim()
    const missing: { title: string; body: string }[] = []
    if (!hasSlot("findings") && toText(effective.findings)) missing.push({ title: "Findings", body: toText(effective.findings) })
    if (!hasSlot("impression") && toText(effective.impression)) missing.push({ title: "Impression", body: toText(effective.impression) })
    if (missing.length) {
      const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      const block = missing
        .map(
          (m) =>
            `<div style="margin:10px 16mm;font:10pt/1.5 Arial,sans-serif"><strong style="text-transform:uppercase">${m.title}</strong><div style="white-space:pre-wrap">${esc(m.body)}</div></div>`,
        )
        .join("")
      html = html.replace("</body>", `${block}</body>`)
    }

    const iframe = document.createElement("iframe")
    iframe.style.position = "fixed"
    iframe.style.right = "0"
    iframe.style.bottom = "0"
    iframe.style.width = "0"
    iframe.style.height = "0"
    iframe.style.border = "0"
    document.body.appendChild(iframe)

    const doc = iframe.contentWindow?.document
    if (!doc) return

    doc.open()
    doc.write(html)
    doc.close()

    setTimeout(() => {
      iframe.contentWindow?.focus()
      iframe.contentWindow?.print()
      setTimeout(() => {
        try {
          document.body.removeChild(iframe)
        } catch {}
      }, 2000)
    }, 300)
    return
  }

  const catalogMatch = defaultCatalog?.find((c) => c.study === study.study)
  const branding = getBranding()
  const hospitalName = escapeHtml(branding.hospitalName || "Hospital")
  const logoHtml = branding.hospitalLogo
    ? `<img src="${branding.hospitalLogo.src}" alt="" style="height:42px;width:auto;" />`
    : ""

  // Structured field values (template reports) -> findings / impression
  let findingsFromFieldValues = ""
  let impressionFromFieldValues = ""
  if (study.fieldValues && typeof study.fieldValues === "object") {
    const list: string[] = []
    Object.entries(study.fieldValues).forEach(([k, v]) => {
      if (v && typeof v === "string" && v.trim()) {
        const keyLower = k.toLowerCase()
        if (keyLower.includes("impression") || keyLower.includes("conclusion")) {
          if (!impressionFromFieldValues) impressionFromFieldValues = v.trim()
        } else {
          const label = k.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()).trim()
          list.push(`${label}: ${v.trim()}`)
        }
      }
    })
    if (list.length > 0) findingsFromFieldValues = list.join("\n")
  }

  const toLines = (v: unknown): string[] =>
    (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => String(x).trim()).filter(Boolean)

  // Only what was actually reported (template defaults only if the radiologist left it blank).
  const findingLines = toLines(study.findings).length
    ? toLines(study.findings)
    : toLines(findingsFromFieldValues).length
      ? toLines(findingsFromFieldValues)
      : toLines(catalogMatch?.defaultFindings)
  const impressionLines = toLines(study.impression).length
    ? toLines(study.impression)
    : toLines(impressionFromFieldValues).length
      ? toLines(impressionFromFieldValues)
      : toLines(catalogMatch?.defaultImpression)

  const v = (x: unknown, fallback = "—") => escapeHtml(String(x ?? "").trim() || fallback)
  const patientName = v(study.patient, "Patient")
  const accessionNo = v(study.accessionNo)
  const umr = v(study.umr || study.mrn)
  const encounterId = v(study.encounterId)
  const referringDoc = v(study.provider)
  const department = v(study.department)
  const studyTitle = v(study.study, "Imaging Study")
  const modality = v(study.modality)
  const suite = v(study.room)
  const indication = v(study.indication || catalogMatch?.indication, "Not specified")
  const technique = v(study.technique || catalogMatch?.technique, "Standard protocol")
  const comparison = (study as any).comparison ? v((study as any).comparison) : ""
  const dateStr = v(study.signedAt || study.finalizedAt || study.ordered || new Date().toLocaleDateString("en-IN"))
  const statusRaw = String(study.status || study.reportStatus || "").toUpperCase()
  const isFinal = /FINAL|SIGNED/.test(statusRaw)
  const statusStr = escapeHtml(isFinal ? "FINAL REPORT" : statusRaw ? `${statusRaw} (PRELIMINARY)` : "PRELIMINARY")
  const ageSex = [
    (study as any).age ? `${(study as any).age} yrs` : "",
    (study as any).gender || (study as any).sex || "",
  ]
    .filter(Boolean)
    .join(" / ")
  const techName = v(study.technician)
  const radName = v(study.radiologist || study.finalizedBy, "Consultant Radiologist")
  const radReg = (study as any).radiologistRegNo ? v((study as any).radiologistRegNo) : ""
  const techNotes = String(study.operationalNotes || study.technicianNotes || (study as any).operatorNotes || "").trim()

  const cell = (label: string, value: string, mono = false) =>
    `<div class="cell"><div class="lbl">${label}</div><div class="val${mono ? " mono" : ""}">${value}</div></div>`

  const listHtml = (lines: string[], numbered: boolean) =>
    lines.length === 0
      ? `<p class="muted">Not recorded.</p>`
      : numbered
        ? `<ol>${lines.map((l) => `<li>${escapeHtml(l.replace(/^\d+[.)]\s*/, ""))}</li>`).join("")}</ol>`
        : lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("")

  const billDateStr = v((study as any).orderDate || study.ordered || new Date().toLocaleDateString("en-IN"))
  const collectedDtStr = v((study as any).scannedAt || (study as any).completedAt || study.ordered)
  const studyIdStr = v(study.accessionNo || study.id)
  const ageGenderStr = escapeHtml(contextOverride?.ageGender || ageSex || "—")

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Radiology Report - ${studyIdStr} - ${patientName}</title>
  <style>
    @page { size: A4 portrait; margin: 0; }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; background: #fff; color: #000;
      font-family: "Times New Roman", Times, Georgia, serif;
      font-size: 11pt; line-height: 1.45;
      -webkit-print-color-adjust: exact; print-color-adjust: exact;
    }
    body { padding: 14mm 16mm 16mm 16mm; }
    .letterhead {
      text-align: center;
      padding-bottom: 6px;
      border-bottom: 1.5px solid #000;
    }
    .hosp {
      font-size: 19pt; font-weight: 700; letter-spacing: 0.4px;
      text-transform: uppercase; color: #000; line-height: 1.15;
    }
    .addr {
      font-size: 9pt; font-weight: 700; text-transform: uppercase;
      color: #000; line-height: 1.3; margin-top: 2px;
    }
    .dept-title {
      text-align: center; font-size: 13pt; font-weight: 700;
      text-transform: uppercase; letter-spacing: 0.3px;
      padding: 7px 0; color: #000;
    }
    .info-box {
      border: 1px solid #000; padding: 7px 10px; font-size: 10pt;
    }
    .info-table { width: 100%; border-collapse: collapse; }
    .info-table td { padding: 1.5px 4px; vertical-align: top; }
    .info-lbl { width: 112px; white-space: nowrap; }
    .info-lbl-r { width: 128px; white-space: nowrap; padding-left: 14px !important; }
    .info-colon { width: 10px; text-align: center; }
    .study-banner {
      margin: 11px 0 14px; border: 1px solid #000;
      background: #f1f5f9; padding: 5px 10px;
      text-align: center; font-size: 12pt; font-weight: 700;
      text-transform: uppercase; color: #000;
    }
    .sec-underlined {
      font-size: 11.5pt; font-weight: 700; text-decoration: underline;
      margin: 10px 0 3px; color: #000;
    }
    .sec-ruled {
      font-size: 11.5pt; font-weight: 700; text-transform: uppercase;
      border-bottom: 1.5px solid #000; padding-bottom: 2px;
      margin: 14px 0 7px; color: #000; page-break-after: avoid;
    }
    .sec-body { margin: 0 0 8px; white-space: pre-wrap; color: #000; }
    .sec-body p { margin: 0 0 4px; }
    .findings-area { min-height: 90px; }
    .impression-area { min-height: 55px; font-weight: 600; }
    .muted { color: #555; font-style: italic; }
    .end-report {
      text-align: center; font-weight: 700; font-style: italic;
      font-size: 11pt; margin: 22px 0 18px; page-break-inside: avoid;
    }
    .sig-row {
      margin: 10px 0; font-size: 11pt; page-break-inside: avoid;
    }
    .sig-lbl {
      display: inline-block; width: 92px; font-weight: 700; font-style: italic;
    }
    .sig-line {
      display: inline-block; min-width: 210px; border-bottom: 1px solid #000;
      padding-bottom: 1px; font-weight: 600;
    }
    .footer-note {
      margin-top: 26px; text-align: center; font-style: italic;
      font-size: 9.5pt; color: #000; page-break-inside: avoid;
    }
  </style>
</head>
<body>
  <div class="letterhead">
    <div class="hosp">IMPERIAL HOSPITALS</div>
    <div class="addr"># 27-14-13/A, OPP. GANESH CANTEEN STREET,<br />BESIDE BHASYAM SCHOOL, BHIMAVARAM-534202</div>
  </div>
  <div class="dept-title">DEPARTMENT OF RADIOLOGY</div>

  <div class="info-box">
    <table class="info-table">
      <tr>
        <td class="info-lbl">Name</td><td class="info-colon">:</td><td><strong>${patientName}</strong></td>
        <td class="info-lbl-r">Age / Sex</td><td class="info-colon">:</td><td>${ageGenderStr}</td>
      </tr>
      <tr>
        <td class="info-lbl">Bill Date</td><td class="info-colon">:</td><td>${billDateStr}</td>
        <td class="info-lbl-r">UMR No.</td><td class="info-colon">:</td><td>${umr}</td>
      </tr>
      <tr>
        <td class="info-lbl">Ref. By</td><td class="info-colon">:</td><td>${referringDoc}</td>
        <td class="info-lbl-r">Report Date</td><td class="info-colon">:</td><td>${dateStr}</td>
      </tr>
      <tr>
        <td class="info-lbl">Study ID</td><td class="info-colon">:</td><td>${studyIdStr}</td>
        <td class="info-lbl-r">Sample collected Dt</td><td class="info-colon">:</td><td>${collectedDtStr}</td>
      </tr>
    </table>
  </div>

  <div class="study-banner">${studyTitle}</div>

  <div class="sec-underlined">Clinical Indication:</div>
  <div class="sec-body">${indication}</div>

  <div class="sec-underlined">Technique:</div>
  <div class="sec-body">${technique}</div>

  <div class="sec-ruled">FINDINGS</div>
  <div class="sec-body findings-area">${listHtml(findingLines, false)}</div>

  <div class="sec-ruled">IMPRESSION</div>
  <div class="sec-body impression-area">${listHtml(impressionLines, false)}</div>

  <div class="end-report">*** End of Report ***</div>

  <div class="sig-row"><span class="sig-lbl">Radiologist:</span><span class="sig-line">${radName}</span></div>
  <div class="sig-row"><span class="sig-lbl">Signature:</span><span class="sig-line">&nbsp;</span></div>

  <div class="footer-note">Verify all findings with clinical correlation.</div>
</body>
</html>`

  const iframe = document.createElement("iframe")
  iframe.style.position = "fixed"
  iframe.style.right = "0"
  iframe.style.bottom = "0"
  iframe.style.width = "0"
  iframe.style.height = "0"
  iframe.style.border = "0"
  document.body.appendChild(iframe)

  const doc = iframe.contentWindow?.document
  if (!doc) return

  doc.open()
  doc.write(html)
  doc.close()

  setTimeout(() => {
    iframe.contentWindow?.focus()
    iframe.contentWindow?.print()
    setTimeout(() => {
      try {
        document.body.removeChild(iframe)
      } catch {}
    }, 2000)
  }, 300)
}
