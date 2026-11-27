import { apiFetch } from "../lib/api"

export interface ErTrackBoardVisit {
  id: number
  patient_id: string
  triage_category?: string
  status?: string
  elapsed_minutes: number
  triage_sla_minutes: number
  sla_breached: boolean
  stat_escalated?: number | boolean
}

export interface TpaCoverageResult {
  covered: boolean
  insurer_name: string | null
  policy_no: string | null
  total_amount: number
  insurance_covered: number
  patient_payable: number
  warnings: string[]
}

export async function fetchErTrackBoard(): Promise<ErTrackBoardVisit[]> {
  const res = await apiFetch<{ visits: ErTrackBoardVisit[] }>("/api/er/track-board")
  return res.visits || []
}

export async function escalateErVisitStat(visitId: number, reason: string): Promise<{ status: string }> {
  return apiFetch<{ status: string }>(`/api/er/visits/${encodeURIComponent(String(visitId))}/stat-escalate`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  })
}

export async function mergeErTempPatientToUhid(visitId: number, patientId: string): Promise<any> {
  return apiFetch(`/api/er/visits/${encodeURIComponent(String(visitId))}/merge-patient`, {
    method: "POST",
    body: JSON.stringify({ patient_id: patientId }),
  })
}

export async function assignBedLinkedToVisit(
  bedId: number,
  payload: { patient_id: string; appointment_id?: number; encounter_id?: number; notes?: string },
): Promise<any> {
  return apiFetch(`/api/beds/${encodeURIComponent(String(bedId))}/assign`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
}

export async function releaseBedWithBillingGate(
  bedId: number,
  options?: { discharge_override_reason?: string; room_charge_total?: number },
): Promise<{ ok: boolean; error?: string }> {
  try {
    await apiFetch(`/api/beds/${encodeURIComponent(String(bedId))}/release`, {
      method: "POST",
      body: JSON.stringify(options || {}),
    })
    return { ok: true }
  } catch (error: any) {
    return {
      ok: false,
      error: error?.payload?.message || error?.payload?.error || error?.message || "Bed release blocked",
    }
  }
}

export async function fetchIcuUnifiedTimeline(patientId: string): Promise<any[]> {
  const res = await apiFetch<{ events: any[] }>(`/api/icu/${encodeURIComponent(patientId)}/timeline`)
  return res.events || []
}

export async function checkTpaCoverageAtCharge(
  patientId: string,
  items: { description: string; category?: string; total: number }[],
): Promise<TpaCoverageResult> {
  return apiFetch<TpaCoverageResult>("/api/insurance/check-coverage", {
    method: "POST",
    body: JSON.stringify({ patient_id: patientId, items }),
  })
}
