import React, { useState } from "react"
import { Download, RefreshCw, WifiOff, Wifi, X, CloudOff, AlertTriangle, Trash2 } from "lucide-react"
import {
  applyUpdate,
  installPromptSnoozed,
  promptInstall,
  setSimulatedOffline,
  snoozeInstallPrompt,
  useOnline,
  usePwaState,
} from "../../lib/pwa"
import {
  discardItem,
  flushQueue,
  resolveConflict,
  retryItem,
  useOfflineQueue,
  type QueueItem,
} from "../../lib/offlineQueue"

/** "Install HospAI" and "New version available" banners. Both are dismissible and never block work. */
export function PwaBanners() {
  const { installable, installed, updateReady } = usePwaState()
  const [installHidden, setInstallHidden] = useState(() => installPromptSnoozed())
  const [updateHidden, setUpdateHidden] = useState(false)

  return (
    <>
      {updateReady && !updateHidden && (
        <div role="status" className="flex items-center gap-3 bg-[#1B4FD8] text-white px-3 py-2 text-[13px]">
          <RefreshCw size={16} aria-hidden="true" />
          <span className="flex-1 min-w-0">A new version of HospAI is available. Save your work, then refresh.</span>
          <button
            type="button"
            onClick={applyUpdate}
            className="px-3 min-h-[36px] rounded-md bg-white text-[#1B4FD8] font-semibold cursor-pointer"
          >
            Refresh
          </button>
          <button type="button" onClick={() => setUpdateHidden(true)} aria-label="Dismiss" className="p-1 cursor-pointer">
            <X size={16} />
          </button>
        </div>
      )}
      {installable && !installed && !installHidden && (
        <div role="status" className="flex items-center gap-3 bg-[#E8EDF5] text-[#1E3A6E] border-b border-[#DDE2EC] px-3 py-2 text-[13px]">
          <Download size={16} aria-hidden="true" />
          <span className="flex-1 min-w-0">Install HospAI on this device for faster launch and a full-screen view.</span>
          <button
            type="button"
            onClick={() => void promptInstall()}
            className="px-3 min-h-[36px] rounded-md bg-[#1B4FD8] text-white font-semibold cursor-pointer"
          >
            Install
          </button>
          <button
            type="button"
            onClick={() => {
              snoozeInstallPrompt()
              setInstallHidden(true)
            }}
            aria-label="Not now"
            className="p-1 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>
      )}
    </>
  )
}

/** Online/offline pill in the top bar; the number is how many offline entries wait to sync. */
export function ConnectivityPill({ onClick }: { onClick: () => void }) {
  const online = useOnline()
  const queue = useOfflineQueue()
  const waiting = queue.length
  if (online && waiting === 0) {
    return (
      <button
        type="button"
        onClick={onClick}
        title="Online"
        aria-label="Online. Open sync queue"
        className="hidden sm:flex items-center gap-1 px-2 h-7 rounded-full text-[11px] font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 cursor-pointer"
      >
        <Wifi size={12} aria-hidden="true" /> Online
      </button>
    )
  }
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${online ? "Online" : "Offline"}. ${waiting} waiting to sync. Open sync queue`}
      className={`flex items-center gap-1 px-2 h-7 rounded-full text-[11px] font-semibold border cursor-pointer ${
        online
          ? "text-amber-200 bg-amber-500/15 border-amber-500/40"
          : "text-red-200 bg-red-500/15 border-red-500/40"
      }`}
    >
      {online ? <Wifi size={12} aria-hidden="true" /> : <WifiOff size={12} aria-hidden="true" />}
      {online ? "Syncing" : "Offline"}
      {waiting > 0 && <span className="ml-0.5 px-1.5 rounded-full bg-white/20 font-mono">{waiting}</span>}
    </button>
  )
}

const STATUS_LABEL: Record<QueueItem["status"], string> = {
  pending: "Saved offline, will sync",
  syncing: "Syncing…",
  failed: "Not accepted by the server",
  conflict: "Changed by someone else",
}

function summarize(data: Record<string, unknown> | undefined): string {
  if (!data) return ""
  return Object.entries(data)
    .filter(([k, v]) => v !== null && v !== undefined && typeof v !== "object" && !/token|password|secret/i.test(k))
    .slice(0, 6)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join(" · ")
}

export function OfflineQueueModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const online = useOnline()
  const { simulatedOffline } = usePwaState()
  const queue = useOfflineQueue()
  const [busy, setBusy] = useState(false)
  if (!open) return null

  const syncNow = async () => {
    setBusy(true)
    try {
      await flushQueue()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/50 hosp-fade-in" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Offline and sync queue"
        onClick={(e) => e.stopPropagation()}
        className="hosp-sheet-up sm:hosp-pop-in w-full sm:max-w-lg max-h-[85dvh] overflow-y-auto overscroll-contain bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl"
      >
        <div className="sticky top-0 bg-white flex items-center gap-2 px-4 py-3 border-b border-[#DDE2EC]">
          {online ? <Wifi size={18} className="text-emerald-600" /> : <WifiOff size={18} className="text-red-600" />}
          <h2 className="flex-1 text-[15px] font-bold text-[#0F1624]">
            {online ? "Online" : "Offline"} · {queue.length} waiting
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 cursor-pointer">
            <X size={18} />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-[12.5px] text-[#64748B]">
            Only low-risk entries (vitals, observations, attendance) can be saved offline. Billing, payments,
            prescription signing, dispensing, discharge and administration always need a connection.
          </p>

          {import.meta.env.DEV && (
            <label className="flex items-center gap-2 text-[12.5px] text-[#0F1624]">
              <input type="checkbox" checked={simulatedOffline} onChange={(e) => setSimulatedOffline(e.target.checked)} />
              Simulate offline mode (development builds only)
            </label>
          )}

          {queue.length === 0 ? (
            <div className="py-8 text-center text-[13px] text-[#64748B]">
              <CloudOff className="mx-auto mb-2" size={22} aria-hidden="true" />
              Nothing is waiting to sync.
            </div>
          ) : (
            <ul className="space-y-2">
              {queue.map((item) => (
                <li key={item.id} className="border border-[#DDE2EC] rounded-lg p-3">
                  <div className="flex items-start gap-2">
                    <div className="flex-1 min-w-0">
                      <div className="text-[13px] font-semibold text-[#0F1624]">{item.label}</div>
                      <div className="text-[11.5px] text-[#64748B]">
                        {new Date(item.createdAt).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}
                      </div>
                    </div>
                    <span
                      className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                        item.status === "conflict" || item.status === "failed" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-700"
                      }`}
                    >
                      {STATUS_LABEL[item.status]}
                    </span>
                  </div>

                  {item.status === "conflict" && (
                    <div className="mt-2 grid grid-cols-2 gap-2 text-[11.5px]">
                      <div className="rounded-md bg-[#F5F7FA] p-2">
                        <div className="font-semibold mb-1">Your offline edit</div>
                        <div className="break-words text-[#475569]">{summarize(item.body) || "—"}</div>
                      </div>
                      <div className="rounded-md bg-[#F5F7FA] p-2">
                        <div className="font-semibold mb-1">Newer server version</div>
                        <div className="break-words text-[#475569]">{summarize(item.serverVersion) || "—"}</div>
                      </div>
                    </div>
                  )}
                  {item.error && item.status !== "conflict" && (
                    <div className="mt-2 flex items-start gap-1.5 text-[12px] text-red-700">
                      <AlertTriangle size={13} className="mt-0.5 flex-shrink-0" /> {item.error}
                    </div>
                  )}

                  <div className="mt-2 flex flex-wrap gap-2 justify-end">
                    {item.status === "conflict" ? (
                      <>
                        <button
                          type="button"
                          disabled={!online}
                          onClick={() => void resolveConflict(item.id, "mine")}
                          className="px-3 min-h-[36px] rounded-md bg-[#1B4FD8] text-white text-[12.5px] font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          Keep mine
                        </button>
                        <button
                          type="button"
                          onClick={() => void resolveConflict(item.id, "server")}
                          className="px-3 min-h-[36px] rounded-md border border-[#DDE2EC] text-[12.5px] font-semibold cursor-pointer"
                        >
                          Use server
                        </button>
                      </>
                    ) : (
                      <>
                        {item.status !== "syncing" && (
                          <button
                            type="button"
                            disabled={!online}
                            onClick={() => void retryItem(item.id)}
                            className="px-3 min-h-[36px] rounded-md border border-[#DDE2EC] text-[12.5px] font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            Retry
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm("Discard this entry? It has not reached the server.")) void discardItem(item.id)
                          }}
                          aria-label="Discard entry"
                          className="p-2 rounded-md text-red-600 hover:bg-red-50 cursor-pointer"
                        >
                          <Trash2 size={15} />
                        </button>
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}

          <button
            type="button"
            disabled={!online || busy || queue.length === 0}
            onClick={() => void syncNow()}
            className="w-full min-h-[44px] rounded-lg bg-[#1B4FD8] text-white text-[14px] font-semibold disabled:opacity-50 cursor-pointer"
          >
            {busy ? "Syncing…" : "Sync now"}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Shown instead of a page whose actions must never run offline (payments, administration). */
export function NeedsConnection({ what }: { what: string }) {
  return (
    <div className="m-4 p-6 rounded-xl border border-amber-300 bg-amber-50 text-center">
      <WifiOff className="mx-auto mb-2 text-amber-700" size={26} aria-hidden="true" />
      <h2 className="text-[15px] font-bold text-[#0F1624]">Needs connection</h2>
      <p className="mt-1 text-[13px] text-[#475569]">
        {what} is unavailable offline so that a payment, prescription or permission change can never be lost or
        applied twice. It will work again as soon as you are back online.
      </p>
    </div>
  )
}
