import React, { useState } from "react"
import { UniversalRadiologyDb } from "../../services/universalRadiologyDb"

const MODALITIES = ["X-Ray", "CT Scan", "MRI", "Ultrasound (USG)", "Doppler", "Mammography", "Fluoroscopy", "Nuclear Medicine", "DEXA", "Dental"]

/** Registers the hospital's own imaging equipment: nothing is pre-filled. */
export default function RadiologySuiteEditor({ onChange }: { onChange: () => void }) {
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState({ code: "", name: "", room: "", modality: "" })
  const [error, setError] = useState<string | null>(null)
  const set = (k: keyof typeof form, v: string) => setForm((f) => ({ ...f, [k]: v }))

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="mt-3 cursor-pointer text-[12px] font-bold text-[#1B4FD8] hover:underline" data-testid="add-suite-open">
        + Add imaging equipment
      </button>
    )
  }
  const input = "border border-[#CBD5E1] bg-white px-2 py-1.5 text-[12px]"
  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2 border border-[#E2E8F0] bg-[#F8FAFC] p-3"
      onSubmit={(e) => {
        e.preventDefault()
        const problem = UniversalRadiologyDb.addSuite(form)
        setError(problem)
        if (!problem) {
          setForm({ code: "", name: "", room: "", modality: "" })
          setOpen(false)
          onChange()
        }
      }}
    >
      <input className={input} placeholder="Code (e.g. CT-01)" aria-label="Equipment code" value={form.code} onChange={(e) => set("code", e.target.value)} />
      <input className={input} placeholder="Equipment name" aria-label="Equipment name" value={form.name} onChange={(e) => set("name", e.target.value)} />
      <input className={input} placeholder="Room" aria-label="Room" value={form.room} onChange={(e) => set("room", e.target.value)} />
      <input className={input} placeholder="Modality" aria-label="Modality" list="rad-modalities" value={form.modality} onChange={(e) => set("modality", e.target.value)} />
      <datalist id="rad-modalities">{MODALITIES.map((m) => <option key={m} value={m} />)}</datalist>
      <button type="submit" className="cursor-pointer bg-[#1B4FD8] px-3 py-1.5 text-[12px] font-bold text-white">Save</button>
      <button type="button" onClick={() => { setOpen(false); setError(null) }} className="cursor-pointer px-2 py-1.5 text-[12px] text-[#475569]">Cancel</button>
      {error && <span className="w-full text-[11.5px] text-[#B91C1C]" role="alert">{error}</span>}
    </form>
  )
}
