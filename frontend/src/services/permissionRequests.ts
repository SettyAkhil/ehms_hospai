import { apiFetch } from "../lib/api"

export type PermissionRequestStatus = "PENDING" | "APPROVED" | "REJECTED"
export type ApprovalScope = "INDIVIDUAL" | "ROLE_WIDE"

export interface PermissionRequestRecord {
  id: number
  hospitalId: number
  employeeUserId?: number | null
  employeeId: string
  employeeUsername: string
  employeeName: string
  assignedRole: string
  requestedModule: string
  requestedModuleLabel: string
  reason: string
  status: PermissionRequestStatus
  approvalScope?: ApprovalScope | null
  reviewedByUserId?: number | null
  reviewedBy?: string | null
  reviewedAt?: string | null
  rejectionReason?: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface AccessNotification {
  id: number
  audience: "ADMIN" | "USER"
  kind: "REQUESTED" | "APPROVED" | "REJECTED"
  title: string
  message: string
  requestId?: number | null
  isRead: boolean
  createdAt?: string | null
}

type AccessNotificationList = { success: boolean; notifications: AccessNotification[]; unreadCount: number }

export const AccessNotificationsApi = {
  /** Admin inbox: new access requests. Requires admin.use (403 otherwise). */
  adminList: () => apiFetch<AccessNotificationList>("/api/admin/access-notifications"),
  adminMarkRead: (ids?: number[]) =>
    apiFetch<{ success: boolean }>("/api/admin/access-notifications/read", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
  /** Requester inbox: approved / rejected decisions. */
  myList: () => apiFetch<AccessNotificationList>("/api/access-notifications/my"),
  myMarkRead: (ids?: number[]) =>
    apiFetch<{ success: boolean }>("/api/access-notifications/my/read", {
      method: "POST",
      body: JSON.stringify({ ids }),
    }),
}

export const PermissionRequestsApi = {
  submit: (payload: { requestedModule: string; requestedModuleLabel?: string; reason: string }) =>
    apiFetch<{ success: boolean; request: PermissionRequestRecord }>("/api/permission-requests", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listMine: () =>
    apiFetch<{ success: boolean; requests: PermissionRequestRecord[] }>("/api/permission-requests/my"),

  adminList: (status?: PermissionRequestStatus | "") =>
    apiFetch<{ success: boolean; requests: PermissionRequestRecord[] }>(
      `/api/admin/permission-requests${status ? `?status=${encodeURIComponent(status)}` : ""}`,
    ),

  adminSummary: () =>
    apiFetch<{ success: boolean; pendingCount: number }>("/api/admin/permission-requests/summary"),

  approve: (id: number, scope: ApprovalScope = "INDIVIDUAL") =>
    apiFetch<{
      success: boolean
      request: PermissionRequestRecord
      scope: ApprovalScope
      grantsAdded: string[]
      affectedUsers: number
    }>(`/api/admin/permission-requests/${id}/approve`, {
      method: "POST",
      body: JSON.stringify({ scope }),
    }),

  reject: (id: number, rejectionReason: string) =>
    apiFetch<{ success: boolean; request: PermissionRequestRecord }>(`/api/admin/permission-requests/${id}/reject`, {
      method: "POST",
      body: JSON.stringify({ rejectionReason }),
    }),
}
