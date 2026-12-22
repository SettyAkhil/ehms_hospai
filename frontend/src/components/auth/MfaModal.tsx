import React, { useEffect, useRef, useState } from "react"
import QRCode from "qrcode"
import { KeyRound, ShieldCheck, X } from "lucide-react"
import { apiFetch } from "../../lib/api"

interface MfaModalProps {
  mode: "challenge" | "enroll"
  mfaToken: string
  onSuccess: (user: any) => void
  onCancel: () => void
}

export default function MfaModal({ mode, mfaToken, onSuccess, onCancel }: MfaModalProps) {
  const [step, setStep] = useState<"challenge" | "enroll" | "recovery_saved">(
    mode === "enroll" ? "enroll" : "challenge",
  )
  const [code, setCode] = useState("")
  const [useRecovery, setUseRecovery] = useState(false)
  const [secret, setSecret] = useState("")
  const [qrDataUrl, setQrDataUrl] = useState("")
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([])
  const [savedConfirmed, setSavedConfirmed] = useState(false)
  const [pendingUser, setPendingUser] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onCancel])

  useEffect(() => {
    inputRef.current?.focus()
  }, [step])

  useEffect(() => {
    if (mode !== "enroll") return
    let cancelled = false
    setLoading(true)
    setError("")
    apiFetch<{ secret: string; otpauth_uri: string }>("/api/auth/mfa/enroll", {
      method: "POST",
      body: JSON.stringify({ mfa_token: mfaToken }),
      timeoutMs: 15000,
    })
      .then(async (res) => {
        if (cancelled) return
        setSecret(res.secret || "")
        if (res.otpauth_uri) {
          const url = await QRCode.toDataURL(res.otpauth_uri, { width: 192, margin: 1 })
          if (!cancelled) setQrDataUrl(url)
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || "Failed to initialize MFA enrollment.")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [mode, mfaToken])

  const formatMfaError = (err: any) => {
    const status = err?.status
    if (status === 429) {
      return "Too many MFA attempts. Please wait a minute and try again."
    }
    if (status === 423) {
      return "Account temporarily locked due to repeated failed attempts."
    }
    return err?.message || "Invalid verification code."
  }

  const handleChallengeSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code.trim()) {
      setError("Please enter your verification code.")
      return
    }
    setLoading(true)
    setError("")
    try {
      const res = await apiFetch<{ user?: any; error?: string }>("/api/auth/mfa/challenge", {
        method: "POST",
        body: JSON.stringify({ mfa_token: mfaToken, code: code.trim() }),
        timeoutMs: 15000,
      })
      if (res?.user) {
        onSuccess(res.user)
        return
      }
      setError(res?.error || "Invalid verification code.")
    } catch (err: any) {
      setError(formatMfaError(err))
    } finally {
      setLoading(false)
    }
  }

  const handleEnrollVerify = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code.trim()) {
      setError("Enter the 6-digit code from your authenticator app.")
      return
    }
    setLoading(true)
    setError("")
    try {
      const res = await apiFetch<{
        enabled?: boolean
        recovery_codes?: string[]
        user?: any
        error?: string
      }>("/api/auth/mfa/verify-enable", {
        method: "POST",
        body: JSON.stringify({ mfa_token: mfaToken, code: code.trim() }),
        timeoutMs: 15000,
      })
      if (res?.enabled && Array.isArray(res.recovery_codes)) {
        setRecoveryCodes(res.recovery_codes)
        setPendingUser(res.user || null)
        setStep("recovery_saved")
        return
      }
      setError(res?.error || "Verification failed.")
    } catch (err: any) {
      setError(formatMfaError(err))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mfa-modal-title"
    >
      <div className="bg-white border border-[#DDE2EC] w-full max-w-md p-6 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 bg-[#EFF6FF] text-[#1B4FD8] flex items-center justify-center">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 id="mfa-modal-title" className="text-[15px] font-bold text-[#0F172A]">
                {step === "enroll"
                  ? "Set Up Two-Factor Authentication"
                  : step === "recovery_saved"
                    ? "Save Your Recovery Codes"
                    : "Two-Factor Verification"}
              </h2>
              <p className="text-[12px] text-[#64748B]">
                {step === "enroll"
                  ? "Scan the QR code in Google Authenticator or Microsoft Authenticator."
                  : step === "recovery_saved"
                    ? "Each recovery code can be used once if you lose your authenticator."
                    : "Enter the 6-digit code from your authenticator app."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close two-factor authentication dialog"
            className="text-[#64748B] hover:text-[#0F172A] p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="bg-rose-50 border border-rose-200 text-rose-800 px-3 py-2 text-[12.5px]"
          >
            {error}
          </div>
        )}

        {step === "challenge" && (
          <form onSubmit={handleChallengeSubmit} className="space-y-4">
            <div>
              <label htmlFor="mfa-challenge-code" className="block text-[12px] font-semibold text-[#334155] mb-1">
                {useRecovery ? "One-Time Recovery Code" : "6-Digit Authenticator Code"}
              </label>
              <input
                ref={inputRef}
                id="mfa-challenge-code"
                type="text"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={useRecovery ? "A1B2-C3D4" : "123456"}
                className="w-full border border-[#CBD5E1] px-3 py-2 text-[14px] font-mono tracking-widest focus:outline-none focus:border-[#1B4FD8]"
              />
            </div>
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setUseRecovery((v) => !v)
                  setCode("")
                  setError("")
                }}
                className="text-[12px] font-semibold text-[#1B4FD8] hover:underline flex items-center gap-1 cursor-pointer"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {useRecovery ? "Use authenticator code instead" : "Use a recovery code"}
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[13px] font-semibold disabled:opacity-60 cursor-pointer"
              >
                {loading ? "Verifying…" : "Verify & Sign In"}
              </button>
            </div>
          </form>
        )}

        {step === "enroll" && (
          <form onSubmit={handleEnrollVerify} className="space-y-4">
            {qrDataUrl && (
              <div className="flex flex-col items-center bg-[#F8FAFC] border border-[#E2E8F0] p-3">
                <img src={qrDataUrl} alt="TOTP QR Code" className="w-44 h-44" />
                {secret && (
                  <div className="mt-2 text-center">
                    <div className="text-[11px] text-[#64748B]">Manual setup key:</div>
                    <code className="text-[11.5px] font-mono text-[#0F172A] select-all break-all">
                      {secret}
                    </code>
                  </div>
                )}
              </div>
            )}
            <div>
              <label htmlFor="mfa-enroll-code" className="block text-[12px] font-semibold text-[#334155] mb-1">
                Confirm 6-Digit Code
              </label>
              <input
                ref={inputRef}
                id="mfa-enroll-code"
                type="text"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                className="w-full border border-[#CBD5E1] px-3 py-2 text-[14px] font-mono tracking-widest focus:outline-none focus:border-[#1B4FD8]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={onCancel}
                className="px-3 py-2 border border-[#CBD5E1] text-[12.5px] font-semibold text-[#334155] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading || !secret}
                className="px-4 py-2 bg-[#1B4FD8] hover:bg-[#1740B4] text-white text-[13px] font-semibold disabled:opacity-60 cursor-pointer"
              >
                {loading ? "Activating…" : "Enable MFA"}
              </button>
            </div>
          </form>
        )}

        {step === "recovery_saved" && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2 bg-[#F8FAFC] border border-[#E2E8F0] p-3 font-mono text-[12.5px] text-[#0F172A]">
              {recoveryCodes.map((rc) => (
                <div key={rc} className="px-2 py-1 bg-white border border-[#E2E8F0] text-center">
                  {rc}
                </div>
              ))}
            </div>
            <label className="flex items-center gap-2 text-[12.5px] text-[#334155] cursor-pointer">
              <input
                type="checkbox"
                checked={savedConfirmed}
                onChange={(e) => setSavedConfirmed(e.target.checked)}
              />
              <span>I have saved these one-time recovery codes in a safe place.</span>
            </label>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={!savedConfirmed}
                onClick={() => {
                  if (pendingUser) onSuccess(pendingUser)
                  else onCancel()
                }}
                className="px-4 py-2 bg-[#16A34A] hover:bg-[#15803D] text-white text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                Continue to Application
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
