import { apiFetch } from "../lib/api"

export interface PharmacyDispenseLine {
  name: string
  quantity: number
  unit_price: number
  batch_no?: string
  expiry_date?: string
}

export async function verifyPrescriptionOnServer(
  prescriptionId: number,
  medicines: PharmacyDispenseLine[],
): Promise<{ ok: boolean; invoiceId?: number | null; invoiceNo?: string | null; error?: string }> {
  try {
    const res = await apiFetch<{ status: string; invoice_id?: number | null; invoice_no?: string | null }>(
      `/api/pharmacy/prescriptions/${encodeURIComponent(String(prescriptionId))}/verify`,
      {
        method: "POST",
        body: JSON.stringify({ medicines }),
      },
    )
    return { ok: true, invoiceId: res.invoice_id, invoiceNo: res.invoice_no }
  } catch (error: any) {
    return {
      ok: false,
      error: error?.payload?.message || error?.payload?.error || error?.message || "Verification failed.",
    }
  }
}

export async function dispensePrescriptionOnServer(
  prescriptionId: number,
  payload: { patientCheck: string; medicines: PharmacyDispenseLine[] },
): Promise<{ ok: boolean; dispensedBatches?: unknown[]; error?: string }> {
  try {
    const res = await apiFetch<{ status: string; dispensed_batches?: unknown[] }>(
      `/api/pharmacy/prescriptions/${encodeURIComponent(String(prescriptionId))}/fulfill`,
      {
        method: "POST",
        body: JSON.stringify({
          patient_check: payload.patientCheck,
          medicines: payload.medicines,
        }),
      },
    )
    return { ok: true, dispensedBatches: res.dispensed_batches }
  } catch (error: any) {
    return {
      ok: false,
      error: error?.payload?.message || error?.payload?.error || error?.message || "Dispense failed.",
    }
  }
}
