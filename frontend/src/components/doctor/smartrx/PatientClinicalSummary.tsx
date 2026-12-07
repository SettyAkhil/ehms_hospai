import React from "react"
import { UserRound } from "lucide-react"
import type { PatientSnapshot } from "./assessmentModel"

export default function PatientClinicalSummary({
  patient,
  defaultOpen = false,
}: {
  patient?: PatientSnapshot
  defaultOpen?: boolean
}) {
  if (!patient) return null

  const items: { label: string; value: string }[] = [
    { label: "Patient ID", value: patient.patientId || "—" },
    { label: "Name", value: patient.patientName || "—" },
    {
      label: "Age / Gender",
      value: [patient.age !== undefined ? `${patient.age} yrs` : "", patient.sex || ""].filter(Boolean).join(" · ") || "—",
    },
    { label: "Weight", value: patient.weightKg !== undefined ? `${patient.weightKg} kg` : "Not recorded" },
    { label: "Diagnosis", value: patient.diagnosis?.trim() || "Not entered" },
    {
      label: "Known Allergies",
      value: patient.allergies?.length ? patient.allergies.join(", ") : "From consultation / not recorded",
    },
    {
      label: "Existing Meds",
      value: patient.existingMedications?.length ? patient.existingMedications.join(", ") : "None recorded",
    },
    {
      label: "Medical History",
      value: patient.medicalHistory?.length ? patient.medicalHistory.join(", ") : "None recorded",
    },
    {
      label: "Kidney Function",
      value:
        patient.egfr !== undefined || patient.creatinineMgDl !== undefined
          ? [
              patient.egfr !== undefined ? `eGFR ${patient.egfr} mL/min` : "",
              patient.creatinineMgDl !== undefined ? `Cr ${patient.creatinineMgDl} mg/dL` : "",
            ]
              .filter(Boolean)
              .join(" · ")
          : "Not recorded",
    },
    { label: "Liver Function", value: patient.liverStatus || "Not recorded" },
    { label: "Vitals", value: patient.vitals || "Not recorded" },
  ]

  return (
    <details className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-3 py-2" aria-label="Patient information summary" open={defaultOpen}>
      <summary className="cursor-pointer flex items-center justify-between gap-2 text-[11px] font-bold uppercase tracking-wider text-[#334155] select-none">
        <span className="inline-flex items-center gap-1.5">
          <UserRound className="h-3.5 w-3.5 text-[#0F766E]" />
          Patient Summary
        </span>
        <span className="font-normal normal-case text-[#64748B] truncate">
          {[patient.patientName, patient.age !== undefined ? `${patient.age}y` : "", patient.sex, patient.egfr !== undefined ? `eGFR ${patient.egfr}` : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </summary>
      <dl className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] border-t border-[#E2E8F0] pt-2">
        {items.map((it) => (
          <div key={it.label} className={it.label === "Diagnosis" || it.label === "Existing Meds" ? "col-span-2 sm:col-span-1" : ""}>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-[#64748B]">{it.label}</dt>
            <dd className="font-medium text-[#0F172A] truncate" title={it.value}>
              {it.value}
            </dd>
          </div>
        ))}
      </dl>
    </details>
  )
}
