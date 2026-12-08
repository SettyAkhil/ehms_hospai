import React, { useState } from "react"
import {
  deleteFormulary,
  listDrugClasses,
  listFormulary,
  setAntibioticPolicy,
  setClassDuplicatePolicy,
  setFormulary,
  type DrugClassPolicyRow,
} from "../../services/smartrxAdmin"
import { Badge, Button, Card, Field, Notice, humanize, inputCls, useCall } from "./ui"

const STATUS_TONE = { formulary: "good", restricted: "caution", non_formulary: "bad" } as const

export default function PolicyTab() {
  const list = useCall(listFormulary)
  const classes = useCall(listDrugClasses)
  const [form, setForm] = useState({ drug: "", status: "restricted", note: "", alternative: "" })
  const [policy, setPolicy] = useState({ drug: "", tier: "reserve", restricted_to: "" })
  const [savingClass, setSavingClass] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ tone: "good" | "bad"; text: string } | null>(null)

  const toggleClassDuplicate = async (
    row: DrugClassPolicyRow,
    patch: { alert_on_duplicate?: boolean; duplicate_severity?: "critical" | "warning" | "info" },
  ) => {
    setSavingClass(row.class_code)
    const r = await setClassDuplicatePolicy(row.class_code, {
      alert_on_duplicate: patch.alert_on_duplicate ?? row.alert_on_duplicate,
      duplicate_severity: patch.duplicate_severity ?? row.duplicate_severity,
      duplicate_note: row.duplicate_note,
    })
    setSavingClass(null)
    if (r.ok) {
      setMsg({
        tone: "good",
        text: `${row.class_name}: same-class duplicate alert ${(patch.alert_on_duplicate ?? row.alert_on_duplicate) ? "enabled" : "disabled"}.`,
      })
      void classes.reload()
    } else {
      setMsg({ tone: "bad", text: r.message })
    }
  }

  const saveFormulary = async () => {
    const r = await setFormulary(form.drug.trim(), form.status, form.note, form.alternative)
    if (r.ok) { setMsg({ tone: "good", text: `${form.drug} saved as ${humanize(form.status).toLowerCase()}.` }); setForm({ ...form, drug: "", note: "", alternative: "" }); void list.reload() }
    else setMsg({ tone: "bad", text: r.message })
  }
  const savePolicy = async () => {
    const r = await setAntibioticPolicy(policy.drug.trim(), policy.tier, policy.restricted_to)
    setMsg(r.ok ? { tone: "good", text: `${policy.drug}: ${policy.tier} tier saved for this hospital.` } : { tone: "bad", text: r.message })
    if (r.ok) setPolicy({ ...policy, drug: "", restricted_to: "" })
  }
  return (
    <div className="space-y-3">
      <Notice tone="info">These two settings belong to <b>this hospital</b>. They are the hospital's own policy, not national guidance, and they are shown to prescribers as such.</Notice>
      {msg && <Notice tone={msg.tone} testId="policy-message">{msg.text}</Notice>}
      <Card title="Hospital formulary" aside={<span className="text-[11px] text-[#64748B]">Prescribers are told when a medicine is restricted or not stocked</span>}>
        {list.error && <Notice tone="bad">{list.error}</Notice>}
        {list.data?.items.length === 0 && <p className="text-[12px] text-[#64748B]" data-testid="no-formulary">Nothing set: every medicine is treated as available.</p>}
        <ul className="divide-y divide-[#F1F5F9]">
          {list.data?.items.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-2 py-1.5 text-[12.5px]">
              <b className="min-w-[10rem]">{r.drug}</b><Badge tone={STATUS_TONE[r.status]}>{humanize(r.status)}</Badge>
              <span className="text-[#475569]">{r.note}{r.alternative && ` · alternative: ${r.alternative}`}</span>
              <Button kind="danger" className="ml-auto" onClick={async () => { await deleteFormulary(r.id); void list.reload() }}>Remove</Button>
            </li>
          ))}
        </ul>
        <div className="mt-3 grid gap-2 md:grid-cols-4">
          <Field label="Drug (generic name)"><input className={inputCls} value={form.drug} onChange={(e) => setForm({ ...form, drug: e.target.value })} aria-label="Formulary drug" /></Field>
          <Field label="Status">
            <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })} aria-label="Formulary status">
              <option value="formulary">Formulary</option><option value="restricted">Restricted</option><option value="non_formulary">Not on formulary</option>
            </select>
          </Field>
          <Field label="Note"><input className={inputCls} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label="Formulary note" /></Field>
          <Field label="Suggested alternative"><input className={inputCls} value={form.alternative} onChange={(e) => setForm({ ...form, alternative: e.target.value })} aria-label="Formulary alternative" /></Field>
        </div>
        <div className="mt-2"><Button kind="primary" disabled={form.drug.trim().length < 2} onClick={saveFormulary}>Save</Button></div>
      </Card>
      <Card title="Antibiotic stewardship tier" aside={<span className="text-[11px] text-[#64748B]">Overrides the default for this hospital only</span>}>
        <div className="grid gap-2 md:grid-cols-3">
          <Field label="Antibiotic (generic name)"><input className={inputCls} value={policy.drug} onChange={(e) => setPolicy({ ...policy, drug: e.target.value })} aria-label="Antibiotic" /></Field>
          <Field label="Tier">
            <select className={inputCls} value={policy.tier} onChange={(e) => setPolicy({ ...policy, tier: e.target.value })} aria-label="Tier">
              <option value="access">Access</option><option value="watch">Watch</option><option value="reserve">Reserve</option><option value="unrestricted">Unrestricted</option>
            </select>
          </Field>
          <Field label="Restricted to / approval needed from"><input className={inputCls} value={policy.restricted_to} onChange={(e) => setPolicy({ ...policy, restricted_to: e.target.value })} aria-label="Restricted to" /></Field>
        </div>
        <div className="mt-2"><Button kind="primary" disabled={policy.drug.trim().length < 2} onClick={savePolicy}>Save</Button></div>
      </Card>
      <Card
        title="Same-class duplicate therapy alerts"
        aside={<span className="text-[11px] text-[#64748B]">Only checked classes alert (e.g. keep Antiplatelets off for Aspirin + Clopidogrel)</span>}
      >
        {classes.error && <Notice tone="bad">{classes.error}</Notice>}
        <ul className="divide-y divide-[#F1F5F9]">
          {classes.data?.items.map((c) => (
            <li key={c.class_code} className="flex flex-wrap items-center gap-2 py-1.5 text-[12px]">
              <label className="flex items-center gap-2 min-w-[14rem] cursor-pointer">
                <input
                  type="checkbox"
                  checked={c.alert_on_duplicate}
                  disabled={savingClass === c.class_code || c.status !== "approved"}
                  onChange={(e) => void toggleClassDuplicate(c, { alert_on_duplicate: e.target.checked })}
                />
                <span className="font-semibold text-[#0F172A]">{c.class_name}</span>
              </label>
              <Badge tone={c.status === "approved" ? "good" : "neutral"}>{c.status}</Badge>
              <span className="text-[11px] text-[#64748B]">{c.member_count} drugs</span>
              <select
                className="h-7 border border-[#CBD5E1] bg-white px-1.5 text-[11.5px]"
                value={c.duplicate_severity}
                disabled={savingClass === c.class_code || !c.alert_on_duplicate}
                onChange={(e) =>
                  void toggleClassDuplicate(c, { duplicate_severity: e.target.value as "critical" | "warning" | "info" })
                }
                aria-label={`${c.class_name} severity`}
              >
                <option value="warning">Warning</option>
                <option value="critical">Critical</option>
                <option value="info">Info</option>
              </select>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  )
}
