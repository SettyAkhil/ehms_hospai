import { useQuery } from "@tanstack/react-query"
import { apiFetch } from "../lib/api"

export interface PatientsQueryParams {
  page?: number
  limit?: number
  search?: string
}

export function useOpQueueQuery() {
  return useQuery({
    queryKey: ["op", "queue"],
    queryFn: () => apiFetch<{ queue: any[] }>("/api/queue"),
  })
}

export function useOpDoctorsQuery(department?: string) {
  const qs = department ? `?department=${encodeURIComponent(department)}` : ""
  return useQuery({
    queryKey: ["op", "doctors", department || "all"],
    queryFn: () => apiFetch<{ doctors: any[] }>(`/api/op/doctors${qs}`),
  })
}

export function usePatientsQuery(params: PatientsQueryParams = {}) {
  const qs = new URLSearchParams()
  if (params.page) qs.set("page", String(params.page))
  if (params.limit) qs.set("limit", String(params.limit))
  if (params.search) qs.set("search", params.search)
  const query = qs.toString()

  return useQuery({
    queryKey: ["patients", params],
    queryFn: () =>
      apiFetch<{ patients: any[]; total?: number }>(
        `/api/patients${query ? `?${query}` : ""}`,
      ),
  })
}
