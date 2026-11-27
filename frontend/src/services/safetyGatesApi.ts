import { apiFetch } from "../lib/api"

export interface SafetyGateConfig {
  hospital_id?: number
  critical_lab_ack_minutes: number
  news2_alert_threshold: number
  news2_critical_threshold: number
  icu_stepdown_max_news2: number
  clinical_signoff_by?: string | null
  clinical_signoff_at?: string | null
}

export interface SafetyAlert {
  id: number
  patient_id: string
  alert_type: "critical_lab" | "abnormal_vitals"
  severity: "warning" | "critical"
  title: string
  status: "open" | "acknowledged" | "escalated"
  ack_deadline_at?: string | null
  acknowledged_by?: string | null
  acknowledged_at?: string | null
  ack_note?: string | null
  escalated_to?: string | null
  created_at: string
}

export interface PatientTimelineEvent {
  id: string
  source: string
  event_type: string
  description: string
  actor?: string | null
  severity: string
  timestamp: string
}

export async function getSafetyConfig(): Promise<SafetyGateConfig> {
  const res = await apiFetch<{ config: SafetyGateConfig }>("/api/clinical/safety-config")
  return res.config
}

export async function updateSafetyConfig(patch: Partial<SafetyGateConfig>): Promise<SafetyGateConfig> {
  const res = await apiFetch<{ config: SafetyGateConfig }>("/api/clinical/safety-config", {
    method: "PUT",
    body: JSON.stringify(patch),
  })
  return res.config
}

export async function listPatientSafetyAlerts(patientId: string): Promise<SafetyAlert[]> {
  const res = await apiFetch<{ alerts: SafetyAlert[] }>(`/api/clinical/${encodeURIComponent(patientId)}/safety-alerts`)
  return res.alerts || []
}

export async function createSafetyAlert(
  patientId: string,
  payload: {
    alert_type: "critical_lab" | "abnormal_vitals"
    severity?: "warning" | "critical"
    title: string
    news2_score?: number
    detail?: Record<string, unknown>
  },
): Promise<SafetyAlert> {
  const res = await apiFetch<{ alert: SafetyAlert }>(`/api/clinical/${encodeURIComponent(patientId)}/safety-alerts`, {
    method: "POST",
    body: JSON.stringify(payload),
  })
  return res.alert
}

export async function acknowledgeSafetyAlert(alertId: number, note?: string): Promise<SafetyAlert> {
  const res = await apiFetch<{ alert: SafetyAlert }>(`/api/clinical/safety-alerts/${encodeURIComponent(String(alertId))}/acknowledge`, {
    method: "POST",
    body: JSON.stringify({ note: note || "" }),
  })
  return res.alert
}

export async function requestIcuStepDown(
  patientId: string,
  payload: {
    target_ward: string
    news2_score?: number
    checklist: { hemodynamics_stable: boolean; airway_secure: boolean }
  },
): Promise<{ cleared: boolean; reasons?: string[]; target_ward?: string }> {
  try {
    const res = await apiFetch<{ status: string; target_ward: string }>(
      `/api/icu/${encodeURIComponent(patientId)}/step-down`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    )
    return { cleared: true, target_ward: res.target_ward }
  } catch (error: any) {
    return {
      cleared: false,
      reasons: error?.payload?.reasons || [error?.message || "Step-down blocked"],
    }
  }
}

export async function fetchPatientTimeline(patientId: string): Promise<PatientTimelineEvent[]> {
  const res = await apiFetch<{ events: PatientTimelineEvent[] }>(`/api/clinical/${encodeURIComponent(patientId)}/timeline`)
  return res.events || []
}
