import React, { useEffect, useState } from "react"
import { Delete, Lock, ShieldCheck, X } from "lucide-react"
import {
  AUTO_LOCK_CHOICES,
  MAX_ATTEMPTS,
  isValidPin,
  lockNow,
  removePin,
  setAutoLockMinutes,
  setPin,
  tryUnlock,
  useDeviceLock,
} from "../../lib/deviceLock"

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "back"] as const

function Keypad({ onDigit, onBack }: { onDigit: (d: string) => void; onBack: () => void }) {
  return (
    <div className="grid grid-cols-3 gap-3 w-full max-w-[280px] mx-auto">
      {KEYS.map((k, i) =>
        k === "" ? (
          <span key={i} />
        ) : (
          <button
            key={i}
            type="button"
            onClick={() => (k === "back" ? onBack() : onDigit(k))}
            aria-label={k === "back" ? "Delete last digit" : k}
            className="h-16 rounded-full bg-white/10 text-white text-2xl font-semibold active:bg-white/25 flex items-center justify-center cursor-pointer select-none"
          >
            {k === "back" ? <Delete size={22} aria-hidden="true" /> : k}
          </button>
        ),
      )}
    </div>
  )
}

/** Full-screen lock. The server session stays signed in underneath; five wrong PINs sign the user out. */
export function LockScreen({ userLabel, onSignOut }: { userLabel: string; onSignOut: () => void }) {
  const { locked } = useDeviceLock()
  const [pin, setPinText] = useState("")
  const [message, setMessage] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (locked) {
      setPinText("")
      setMessage("")
    }
  }, [locked])

  if (!locked) return null

  const submit = async (value: string) => {
    setBusy(true)
    try {
      const { result, left } = await tryUnlock(value)
      if (result === "too_many") {
        onSignOut()
      } else if (result === "wrong") {
        setMessage(`Wrong PIN. ${left} attempt${left === 1 ? "" : "s"} left.`)
        setPinText("")
      }
    } finally {
      setBusy(false)
    }
  }
  const add = (d: string) => {
    if (busy || pin.length >= 6) return
    const next = pin + d
    setPinText(next)
    setMessage("")
    if (next.length === 6) void submit(next)
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Screen locked"
      className="hosp-fade-in fixed inset-0 z-[100] bg-[#0C1524] text-white flex flex-col items-center justify-between px-6 py-10"
      style={{ paddingTop: "calc(40px + env(safe-area-inset-top))", paddingBottom: "calc(32px + env(safe-area-inset-bottom))" }}
    >
      <div className="text-center">
        <div className="mx-auto w-14 h-14 rounded-full bg-[#1B4FD8] flex items-center justify-center shadow-[0_8px_24px_rgba(27,79,216,0.5)]">
          <Lock size={24} aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-xl font-bold">HospAI is locked</h1>
        <p className="mt-1 text-[13px] text-slate-400">{userLabel}</p>
      </div>

      <div className="w-full">
        <div className="flex justify-center gap-3 mb-3" aria-live="polite" aria-label={`${pin.length} digits entered`}>
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} className={`w-3.5 h-3.5 rounded-full ${i < pin.length ? "bg-white" : "bg-white/20"}`} />
          ))}
        </div>
        <p role="alert" className="h-5 mb-3 text-center text-[13px] text-red-300">{message}</p>
        <Keypad onDigit={add} onBack={() => setPinText((p) => p.slice(0, -1))} />
        <div className="mt-4 flex justify-center gap-3">
          <button
            type="button"
            disabled={pin.length < 4 || busy}
            onClick={() => void submit(pin)}
            className="min-h-[46px] px-8 rounded-full bg-[#1B4FD8] text-[15px] font-semibold disabled:opacity-40 cursor-pointer"
          >
            Unlock
          </button>
        </div>
      </div>

      <button type="button" onClick={onSignOut} className="text-[13px] text-slate-400 underline cursor-pointer">
        Forgot PIN? Sign out
      </button>
      <span className="sr-only">{MAX_ATTEMPTS} wrong PINs sign you out.</span>
    </div>
  )
}

/** Set, change or remove the PIN; choose the auto-lock time. */
export function DeviceLockSettings({ open, onClose, owner }: { open: boolean; onClose: () => void; owner: string }) {
  const { enabled, autoLockMinutes } = useDeviceLock()
  const [pin, setPinText] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState("")
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (open) {
      setPinText("")
      setConfirm("")
      setError("")
      setSaved(false)
    }
  }, [open])
  if (!open) return null

  const save = async () => {
    setError("")
    if (!isValidPin(pin)) return setError("Use 4 to 6 digits.")
    if (pin !== confirm) return setError("The two PINs do not match.")
    await setPin(owner, pin, autoLockMinutes || 5)
    setPinText("")
    setConfirm("")
    setSaved(true)
  }

  const input =
    "w-full min-h-[46px] px-4 rounded-xl border border-[#DDE2EC] bg-white text-[18px] tracking-[0.4em] text-center outline-none focus:border-[#1B4FD8]"

  return (
    <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-slate-950/50 hosp-fade-in" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Device lock"
        onClick={(e) => e.stopPropagation()}
        className="hosp-sheet-up w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-5"
        style={{ paddingBottom: "calc(20px + env(safe-area-inset-bottom))" }}
      >
        <div className="flex items-center gap-2 mb-1">
          <ShieldCheck size={20} className="text-[#1B4FD8]" aria-hidden="true" />
          <h2 className="flex-1 text-[17px] font-bold text-[#0F1624]">Device lock</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-2 cursor-pointer">
            <X size={18} />
          </button>
        </div>
        <p className="text-[12.5px] text-[#64748B] mb-4">
          A PIN that hides the screen on this device. It does not replace signing in, and it is removed when you sign out.
        </p>

        <div className="space-y-2.5">
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={(e) => setPinText(e.target.value.replace(/\D/g, ""))}
            placeholder={enabled ? "New PIN" : "Choose a PIN"}
            aria-label="PIN"
            className={input}
          />
          <input
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ""))}
            placeholder="Repeat PIN"
            aria-label="Repeat PIN"
            className={input}
          />
          {error && <p role="alert" className="text-[12.5px] text-red-600">{error}</p>}
          {saved && <p role="status" className="text-[12.5px] text-emerald-700">PIN saved.</p>}
          <button
            type="button"
            onClick={() => void save()}
            className="w-full min-h-[46px] rounded-full bg-[#1B4FD8] text-white text-[14px] font-semibold cursor-pointer"
          >
            {enabled ? "Change PIN" : "Turn on device lock"}
          </button>
        </div>

        {enabled && (
          <div className="mt-5 pt-4 border-t border-[#EEF1F6] space-y-3">
            <label className="block text-[12.5px] font-semibold text-[#0F1624]">
              Lock automatically after
              <select
                value={autoLockMinutes}
                onChange={(e) => setAutoLockMinutes(Number(e.target.value))}
                className="mt-1 w-full min-h-[44px] px-3 rounded-xl border border-[#DDE2EC] bg-white text-[15px]"
              >
                {AUTO_LOCK_CHOICES.map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? "Only when I lock it" : `${m} minute${m === 1 ? "" : "s"} of inactivity`}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  onClose()
                  lockNow()
                }}
                className="min-h-[44px] rounded-full bg-[#0C1524] text-white text-[13px] font-semibold cursor-pointer"
              >
                Lock now
              </button>
              <button
                type="button"
                onClick={() => {
                  if (window.confirm("Remove the device lock PIN?")) removePin()
                }}
                className="min-h-[44px] rounded-full border border-red-200 text-red-700 text-[13px] font-semibold cursor-pointer"
              >
                Remove PIN
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
