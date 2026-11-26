import React, { useCallback, useEffect, useRef, useState } from "react"
import type { Call } from "../../services/smartrxAdmin"

/** Loads data from a call and lets the screen reload it. Errors become a message, never an exception. */
export function useCall<T>(fn: () => Promise<Call<T>>, deps: unknown[] = []) {
  const [state, setState] = useState<{ loading: boolean; data?: T; error?: string }>({ loading: true })
  const fnRef = useRef(fn)
  fnRef.current = fn
  const reload = useCallback(async () => {
    setState((s) => ({ ...s, loading: true }))
    const result = await fnRef.current()
    setState(result.ok ? { loading: false, data: result.data } : { loading: false, error: result.message })
  }, [])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void reload() }, deps)
  return { ...state, reload }
}

const TONES: Record<string, string> = {
  good: "bg-[#DCFCE7] text-[#166534]",
  caution: "bg-[#FEF3C7] text-[#92400E]",
  bad: "bg-[#FEE2E2] text-[#991B1B]",
  info: "bg-[#DBEAFE] text-[#1E40AF]",
  muted: "bg-[#E2E8F0] text-[#475569]",
}
export const Badge = ({ tone = "muted", children }: { tone?: keyof typeof TONES; children: React.ReactNode }) => (
  <span className={`inline-block px-1.5 py-0.5 text-[10.5px] font-semibold ${TONES[tone]}`}>{children}</span>
)
export const jurisdictionTone = (j: string) => (j === "India" ? "good" : j === "Unknown" ? "bad" : "caution")

export const Card = ({ title, aside, children, testId }: { title?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode; testId?: string }) => (
  <section className="border border-[#DDE2EC] bg-white" data-testid={testId}>
    {(title || aside) && (
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F1F5F9] px-4 py-2.5">
        <h3 className="text-[13px] font-bold text-[#0F172A]">{title}</h3>
        {aside}
      </header>
    )}
    <div className="p-4">{children}</div>
  </section>
)

export const Notice = ({ tone = "info", children, testId }: { tone?: "info" | "bad" | "good" | "caution"; children: React.ReactNode; testId?: string }) => {
  const cls = { info: "border-[#BFDBFE] bg-[#EFF6FF] text-[#1E3A8A]", bad: "border-[#FCA5A5] bg-[#FEF2F2] text-[#7F1D1D]", good: "border-[#86EFAC] bg-[#F0FDF4] text-[#14532D]", caution: "border-[#FDE68A] bg-[#FFFBEB] text-[#78350F]" }[tone]
  return <div role={tone === "bad" ? "alert" : undefined} data-testid={testId} className={`border px-3 py-2 text-[12px] ${cls}`}>{children}</div>
}

export const inputCls = "h-8 border border-[#CBD5E1] bg-white px-2 text-[12.5px] w-full"
export const Button = ({ kind = "default", ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "default" | "primary" | "danger" }) => {
  // each kind carries its own background: a shared bg-white here once beat the blue and left white text on white
  const cls = {
    default: "border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC]",
    primary: "border-[#1B4FD8] bg-[#1B4FD8] text-white hover:bg-[#1A45BF]",
    danger: "border-[#B91C1C] bg-white text-[#B91C1C] hover:bg-[#FEF2F2]",
  }[kind]
  return <button type="button" {...p} className={`h-8 cursor-pointer border px-3 text-[12.5px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${cls} ${p.className || ""}`} />
}
export const Field = ({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: React.ReactNode }) => (
  <label className="flex flex-col gap-0.5 text-[11.5px] font-semibold text-[#334155]">
    <span>{label}{required && <span className="text-[#B91C1C]"> *</span>}</span>
    {children}
    {hint && <span className="text-[10.5px] font-normal text-[#64748B]">{hint}</span>}
  </label>
)

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "")
export const humanize = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())

/** Renders a snippet with [[match]] markers as highlighted text (never as HTML). */
export function Highlighted({ text }: { text: string }) {
  const parts = text.split(/(\[\[.*?\]\])/gs)
  return (
    <>
      {parts.map((p, i) => (p.startsWith("[[") && p.endsWith("]]") ? <mark key={i} className="bg-[#FEF08A] px-0.5">{p.slice(2, -2)}</mark> : <span key={i}>{p}</span>))}
    </>
  )
}
