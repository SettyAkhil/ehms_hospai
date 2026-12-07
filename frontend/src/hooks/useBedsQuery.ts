import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import toast from "react-hot-toast"
import { apiFetch } from "../lib/api"

export interface BedApiRecord {
  id: number
  ward: string
  room_no: string
  bed_no: string
  bed_type?: string
  status: "Available" | "Occupied" | "Maintenance"
  daily_rate?: number
  version?: number
  patient_id?: string | null
  patient_name?: string | null
  patient_umr?: string | null
}

export interface BedsQueryParams {
  page?: number
  limit?: number
  search?: string
  ward?: string
  status?: string
}

export interface BedsApiResponse {
  beds: BedApiRecord[]
  total: number
  page: number
  limit: number
  summary: {
    total: number
    available: number
    occupied: number
    maintenance: number
  }
}

export function useBedsQuery(params: BedsQueryParams = {}) {
  const qs = new URLSearchParams()
  if (params.page) qs.set("page", String(params.page))
  if (params.limit) qs.set("limit", String(params.limit))
  if (params.search) qs.set("search", params.search)
  if (params.ward && params.ward !== "all") qs.set("ward", params.ward)
  if (params.status && params.status !== "all") qs.set("status", params.status)
  const query = qs.toString()

  return useQuery({
    queryKey: ["beds", params],
    queryFn: () => apiFetch<BedsApiResponse>(`/api/beds${query ? `?${query}` : ""}`),
  })
}

function handleBedConflict(err: any, qc: ReturnType<typeof useQueryClient>) {
  if (err?.status === 409) {
    toast.error(
      err?.message || "This bed was updated by another user. Refreshing latest state.",
    )
    qc.invalidateQueries({ queryKey: ["beds"] })
  }
}

export function useUpdateBedMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      bedId,
      version,
      ...fields
    }: {
      bedId: number
      version?: number
      ward?: string
      room_no?: string
      bed_no?: string
      bed_type?: string
      daily_rate?: number
      status?: "Available" | "Maintenance"
    }) =>
      apiFetch(`/api/beds/${bedId}`, {
        method: "PUT",
        body: JSON.stringify({ ...fields, ...(version !== undefined ? { version } : {}) }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["beds"] }),
    onError: (err) => handleBedConflict(err, qc),
  })
}

export function useAssignBedMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({
      bedId,
      patient_id,
      notes,
      expected_los_days,
    }: {
      bedId: number
      patient_id: string
      notes?: string
      expected_los_days?: number
    }) =>
      apiFetch(`/api/beds/${bedId}/assign`, {
        method: "POST",
        body: JSON.stringify({ patient_id, notes, expected_los_days }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["beds"] }),
    onError: (err) => handleBedConflict(err, qc),
  })
}

export function useReleaseBedMutation() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ bedId, reason }: { bedId: number; reason?: string }) =>
      apiFetch(`/api/beds/${bedId}/release`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["beds"] }),
    onError: (err) => handleBedConflict(err, qc),
  })
}
