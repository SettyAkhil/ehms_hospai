import * as React from "react"
import { VoiceMic } from "./VoiceMic"

/**
 * A drop-in replacement for a one-line <input> with a microphone at the right end. Same props and the same onChange
 * (dictated text arrives through a real input event); the field stays fully editable. For clinical one-liners: diagnosis,
 * allergies, chief complaint, medicine instructions.
 */
const DictationInput = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(function DictationInput(props, ref) {
  const inner = React.useRef<HTMLInputElement | null>(null)
  const sessionBaseRef = React.useRef<string | null>(null)
  const committedRef = React.useRef("")
  const [interim, setInterim] = React.useState("")
  const [error, setError] = React.useState("")

  const setRefs = (el: HTMLInputElement | null) => {
    inner.current = el
    if (typeof ref === "function") ref(el)
    else if (ref) (ref as React.MutableRefObject<HTMLInputElement | null>).current = el
  }

  const writeValue = (next: string) => {
    const el = inner.current
    if (!el) return
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    setter?.call(el, next)
    el.dispatchEvent(new Event("input", { bubbles: true }))
  }

  const joinParts = (base: string, ...parts: string[]) => {
    const tail = parts.map((p) => p.replace(/\s*\n+\s*/g, " ").trim()).filter(Boolean).join(" ")
    if (!tail) return base
    return !base.trim() ? tail : base.replace(/\s+$/, "") + " " + tail
  }

  const handleSessionStart = () => {
    sessionBaseRef.current = inner.current?.value ?? ""
    committedRef.current = ""
  }

  const handleInterim = (text: string) => {
    setInterim(text)
    if (sessionBaseRef.current === null) return
    writeValue(joinParts(sessionBaseRef.current, committedRef.current, text))
  }

  const insert = (text: string) => {
    const add = text.replace(/\s*\n+\s*/g, " ").trim()
    if (!add) return
    if (sessionBaseRef.current !== null) {
      committedRef.current = committedRef.current ? `${committedRef.current} ${add}` : add
      writeValue(joinParts(sessionBaseRef.current, committedRef.current))
      return
    }
    const cur = inner.current?.value ?? ""
    writeValue(joinParts(cur, add))
  }

  const replaceSession = (text: string) => {
    const clean = text.replace(/\s*\n+\s*/g, " ").trim()
    const base = sessionBaseRef.current ?? (inner.current?.value ?? "")
    sessionBaseRef.current = null
    committedRef.current = ""
    if (clean) writeValue(joinParts(base, clean))
  }

  const { disabled, readOnly, type } = props
  const textual = !type || type === "text" || type === "search"
  if (!textual) return <input {...props} ref={setRefs} />
  return (
    <span className="relative block w-full">
      <input {...props} ref={setRefs} style={{ paddingRight: "2.4rem", ...props.style }} />
      {!disabled && !readOnly && (
        <span className="absolute right-1 top-1/2 -translate-y-1/2 z-10">
          <VoiceMic
            compact
            onText={insert}
            onInterim={handleInterim}
            onSessionStart={handleSessionStart}
            onReplaceSession={replaceSession}
            onError={setError}
          />
        </span>
      )}
      {(interim || error) && <span className={`block text-[11.5px] mt-0.5 ${error ? "text-red-700" : "text-slate-500 italic"}`}>{error || `Hearing: ${interim}`}</span>}
    </span>
  )
})

export default DictationInput
