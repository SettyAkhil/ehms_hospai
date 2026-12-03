import React, { useEffect, useRef, useState } from "react"
import * as pdfjsLib from "pdfjs-dist"
import {
  X,
  Download,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Minimize2,
  ChevronLeft,
  ChevronRight,
  Loader2,
  AlertTriangle,
  FileText,
  RotateCcw,
} from "lucide-react"
import type { ComprehensiveClaimRecord, DocumentChecklistItem } from "../../types/insurance"
import { fetchClaimDocumentPreview, type LoadedDocumentPreview } from "../../utils/claimDocumentPreview"

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).href

interface ClaimDocumentPreviewModalProps {
  isOpen: boolean
  claim: ComprehensiveClaimRecord
  document: DocumentChecklistItem | null
  onClose: () => void
}

export default function ClaimDocumentPreviewModal({
  isOpen,
  claim,
  document: docItem,
  onClose,
}: ClaimDocumentPreviewModalProps) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState<LoadedDocumentPreview | null>(null)
  const [imageUrl, setImageUrl] = useState<string | null>(null)

  // PDF state
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null)
  const [pageNum, setPageNum] = useState(1)
  const [numPages, setNumPages] = useState(0)
  const [zoom, setZoom] = useState(1.1)
  const [fitWidth, setFitWidth] = useState(true)
  const [fullscreen, setFullscreen] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const viewportContainerRef = useRef<HTMLDivElement>(null)
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null)

  // Load document when modal opens
  useEffect(() => {
    if (!isOpen || !docItem) return
    let cancelled = false
    let objUrl: string | null = null

    setLoading(true)
    setError(null)
    setLoaded(null)
    setPdfDoc(null)
    setNumPages(0)
    setPageNum(1)
    setImageUrl(null)
    setZoom(1.1)
    setFitWidth(true)

    const load = async () => {
      try {
        const res = await fetchClaimDocumentPreview(claim, docItem)
        if (cancelled) return
        setLoaded(res)

        if (res.kind === "pdf") {
          const buf = await res.blob.arrayBuffer()
          if (cancelled) return
          const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise
          if (cancelled) {
            void pdf.destroy()
            return
          }
          setPdfDoc(pdf)
          setNumPages(pdf.numPages)
          setPageNum(1)
        } else {
          objUrl = URL.createObjectURL(res.blob)
          setImageUrl(objUrl)
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Could not load document preview.")
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void load()

    return () => {
      cancelled = true
      if (objUrl) URL.revokeObjectURL(objUrl)
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {}
      }
    }
  }, [isOpen, claim, docItem])

  // Render active PDF page onto canvas
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return
    let cancelled = false

    const renderPage = async () => {
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {}
        }
        const page = await pdfDoc.getPage(pageNum)
        if (cancelled || !canvasRef.current) return

        const baseVp = page.getViewport({ scale: 1 })
        let scale = zoom
        if (fitWidth && viewportContainerRef.current) {
          const availWidth = Math.max(320, viewportContainerRef.current.clientWidth - 48)
          scale = availWidth / baseVp.width
        }

        const vp = page.getViewport({ scale })
        const canvas = canvasRef.current
        const ctx = canvas.getContext("2d")
        if (!ctx) return

        const dpr = window.devicePixelRatio || 1
        canvas.width = Math.floor(vp.width * dpr)
        canvas.height = Math.floor(vp.height * dpr)
        canvas.style.width = `${Math.floor(vp.width)}px`
        canvas.style.height = `${Math.floor(vp.height)}px`
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

        const task = page.render({ canvasContext: ctx, viewport: vp, canvas })
        renderTaskRef.current = task
        await task.promise
      } catch (err: any) {
        if (err?.name !== "RenderingCancelledException" && !cancelled) {
          setError(err instanceof Error ? err.message : "Failed to render PDF page.")
        }
      }
    }

    void renderPage()

    return () => {
      cancelled = true
    }
  }, [pdfDoc, pageNum, zoom, fitWidth, fullscreen])

  if (!isOpen || !docItem) return null

  const handleDownload = () => {
    if (!loaded) return
    const url = URL.createObjectURL(loaded.blob)
    const a = window.document.createElement("a")
    a.href = url
    a.download = loaded.fileName || docItem.fileName || `${docItem.documentType}.pdf`
    window.document.body.appendChild(a)
    a.click()
    window.document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className={`bg-white border border-slate-300 shadow-2xl flex flex-col overflow-hidden transition-all ${
          fullscreen ? "w-full h-full rounded-none" : "w-full max-w-5xl h-[88vh] rounded-2xl"
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header Bar */}
        <div className="px-5 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText size={17} className="text-blue-400 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold truncate">{docItem.documentType}</div>
              <div className="text-[11px] text-slate-300 font-mono truncate">
                {docItem.fileName || loaded?.fileName || "Document Preview"} · {docItem.status}
              </div>
            </div>
          </div>

          {/* Controls */}
          <div className="flex flex-wrap items-center gap-1.5">
            {loaded?.kind === "pdf" && numPages > 0 && (
              <div className="flex items-center gap-1 bg-slate-800 rounded-lg px-2 py-1 mr-1">
                <button
                  type="button"
                  disabled={pageNum <= 1}
                  onClick={() => setPageNum((p) => Math.max(1, p - 1))}
                  className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  title="Previous page"
                >
                  <ChevronLeft size={14} />
                </button>
                <span className="text-xs font-mono px-1.5">
                  Page {pageNum} of {numPages}
                </span>
                <button
                  type="button"
                  disabled={pageNum >= numPages}
                  onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
                  className="p-1 rounded hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
                  title="Next page"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            )}

            {loaded && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFitWidth(false)
                    setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))
                  }}
                  className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
                  title="Zoom out"
                >
                  <ZoomOut size={14} />
                </button>
                <span className="text-xs font-mono px-1.5 min-w-[46px] text-center">
                  {fitWidth && loaded.kind === "pdf" ? "Fit" : `${Math.round(zoom * 100)}%`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setFitWidth(false)
                    setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))
                  }}
                  className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
                  title="Zoom in"
                >
                  <ZoomIn size={14} />
                </button>
                {loaded.kind === "pdf" ? (
                  <button
                    type="button"
                    onClick={() => setFitWidth((v) => !v)}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-lg cursor-pointer ${
                      fitWidth ? "bg-blue-600 text-white" : "bg-slate-800 hover:bg-slate-700 text-slate-200"
                    }`}
                  >
                    Fit to Width
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setZoom(1)}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
                    title="Reset zoom"
                  >
                    <RotateCcw size={14} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleDownload}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-lg cursor-pointer ml-1"
                >
                  <Download size={13} /> Download
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setFullscreen((f) => !f)}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-lg cursor-pointer"
              title={fullscreen ? "Exit fullscreen" : "Fullscreen"}
            >
              {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 bg-slate-800 hover:bg-rose-600 rounded-lg cursor-pointer"
              title="Close preview"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Viewport */}
        <div
          ref={viewportContainerRef}
          className="flex-1 overflow-auto bg-slate-100 flex items-start justify-center p-6"
        >
          {loading && (
            <div className="my-auto flex flex-col items-center gap-3 text-slate-600">
              <Loader2 size={28} className="animate-spin text-blue-600" />
              <span className="text-xs font-semibold">Loading {docItem.fileName || docItem.documentType}…</span>
            </div>
          )}

          {!loading && error && (
            <div className="my-auto max-w-md bg-white border border-rose-200 rounded-xl p-6 text-center space-y-3 shadow-sm">
              <AlertTriangle size={28} className="text-rose-500 mx-auto" />
              <div className="text-sm font-bold text-slate-900">Document Preview Unavailable</div>
              <p className="text-xs text-slate-600 leading-relaxed">{error}</p>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-1.5 bg-slate-900 text-white text-xs font-semibold rounded-lg cursor-pointer"
              >
                Close
              </button>
            </div>
          )}

          {!loading && !error && loaded?.kind === "pdf" && (
            <div className="bg-white shadow-lg border border-slate-200">
              <canvas ref={canvasRef} className="block" />
            </div>
          )}

          {!loading && !error && loaded?.kind === "image" && imageUrl && (
            <div className="my-auto flex items-center justify-center">
              <img
                src={imageUrl}
                alt={docItem.fileName || docItem.documentType}
                style={{ transform: `scale(${zoom})`, transformOrigin: "center center" }}
                className="max-w-full max-h-[74vh] object-contain shadow-lg border border-slate-200 bg-white transition-transform"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
