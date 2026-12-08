"""Permission Request & Approval Management for EHMS RBAC."""
import json
from flask import g, jsonify, request

from core.auth import normalize_module_access
from shared.audit import log_audit_event
from shared.hospital import current_hospital_id
from shared.session_auth import require_permissions, require_session
from utils.database import (
    _to_sql_params,
    get_admin_role as db_get_admin_role,
    get_connection,
)

admin_access_required = require_permissions("admin.use")
_table_ready = False

FORBIDDEN_SELF_REQUEST_MODULES = {"*", "admin", "admin_doctors"}


def ensure_permission_requests_table():
    global _table_ready
    if _table_ready:
        return
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS permission_requests (
                id BIGSERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                employee_user_id INTEGER,
                employee_id TEXT NOT NULL,
                employee_username TEXT NOT NULL,
                employee_name TEXT NOT NULL,
                assigned_role TEXT NOT NULL,
                requested_module TEXT NOT NULL,
                requested_module_label TEXT,
                reason TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'PENDING',
                approval_scope TEXT,
                reviewed_by_user_id INTEGER,
                reviewed_by TEXT,
                reviewed_at TIMESTAMP,
                rejection_reason TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS ix_perm_req_hosp_status "
            "ON permission_requests (hospital_id, status, created_at DESC)"
        )
        cur.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS ux_perm_req_pending "
            "ON permission_requests (hospital_id, LOWER(employee_username), LOWER(requested_module)) "
            "WHERE status = 'PENDING'"
        )
        conn.commit()
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS access_notifications (
                id BIGSERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                audience TEXT NOT NULL,              -- 'ADMIN' (all admins) or 'USER'
                recipient_user_id INTEGER,           -- set when audience = 'USER'
                recipient_username TEXT,
                kind TEXT NOT NULL,                  -- REQUESTED | APPROVED | REJECTED
                title TEXT NOT NULL,
                message TEXT NOT NULL,
                request_id BIGINT,
                is_read BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS ix_access_notif_lookup "
            "ON access_notifications (hospital_id, audience, is_read, created_at DESC)"
        )
        conn.commit()
    _table_ready = True


def _add_notification(cur, hospital_id, audience, kind, title, message, request_id,
                      recipient_user_id=None, recipient_username=None):
    """Insert a notification using the caller's cursor so it commits with the request change."""
    cur.execute(
        _to_sql_params(
            "INSERT INTO access_notifications "
            "(hospital_id, audience, recipient_user_id, recipient_username, kind, title, message, request_id) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
        ),
        (hospital_id, audience, recipient_user_id, recipient_username, kind, title, message, request_id),
    )


def _notification_row(row) -> dict:
    d = dict(row)
    return {
        "id": d["id"],
        "audience": d["audience"],
        "kind": d["kind"],
        "title": d["title"],
        "message": d["message"],
        "requestId": d.get("request_id"),
        "isRead": bool(d.get("is_read")),
        "createdAt": d["created_at"].isoformat() if d.get("created_at") else None,
    }


def resolve_grants_for_module(module_key: str) -> list[str]:
    """Map a requested screen/module key to the minimal RBAC module_access entries."""
    key = str(module_key or "").strip().lower()
    if not key or key in FORBIDDEN_SELF_REQUEST_MODULES:
        return []

    grants: list[str] = [key]
    if key == "insurance" or key.startswith("insurance_"):
        grants.append("billing.claims")
    elif key == "billing" or key.startswith("billing_"):
        grants.append("billing.invoices" if key != "billing" else "billing")
    elif key == "pharmacy" or key.startswith("pharmacy_"):
        grants.append("pharmacy")
    elif key in ("patients", "register", "registry", "appointments", "patient_messages"):
        grants.append("patients")
    elif key in ("outpatient", "op", "op_management", "queue", "op_nurse", "opd_procedures", "op_workflow", "journey_scan"):
        grants.append("op")
    elif key in ("inpatient", "beds", "admissions", "readmission", "discharge"):
        grants.append("beds")
    elif key in ("emergency", "er", "emergency_ui", "triage"):
        grants.append("er")
    elif key == "hrms" or key.startswith("hr_") or key == "scheduling":
        grants.append("hrms")
    elif key.startswith("accounts_"):
        grants.append("accounts")
    elif key.startswith("reports_"):
        grants.append("reports")
    elif key in ("intelligence", "symptom_ai", "dpi_ocr", "smart_ocr", "clinical_rag", "clinical_summaries", "bulk_ai", "nl_filtering"):
        grants.append("symptom_ai")

    # Deduplicate preserving order
    seen = set()
    out = []
    for g_key in grants:
        if g_key not in seen:
            seen.add(g_key)
            out.append(g_key)
    return out


def _row_to_request(row) -> dict:
    d = dict(row)
    return {
        "id": d["id"],
        "hospitalId": d["hospital_id"],
        "employeeUserId": d.get("employee_user_id"),
        "employeeId": d["employee_id"],
        "employeeUsername": d["employee_username"],
        "employeeName": d["employee_name"],
        "assignedRole": d["assigned_role"],
        "requestedModule": d["requested_module"],
        "requestedModuleLabel": d.get("requested_module_label") or d["requested_module"],
        "reason": d["reason"],
        "status": d["status"],
        "approvalScope": d.get("approval_scope"),
        "reviewedByUserId": d.get("reviewed_by_user_id"),
        "reviewedBy": d.get("reviewed_by"),
        "reviewedAt": d["reviewed_at"].isoformat() if d.get("reviewed_at") else None,
        "rejectionReason": d.get("rejection_reason"),
        "createdAt": d["created_at"].isoformat() if d.get("created_at") else None,
        "updatedAt": d["updated_at"].isoformat() if d.get("updated_at") else None,
    }


def _merge_modules(existing_raw, additions: list[str]) -> list[str]:
    existing = normalize_module_access(existing_raw, user_type="normal")
    merged = list(existing)
    for item in additions:
        if item not in merged:
            merged.append(item)
    return normalize_module_access(merged, user_type="normal")


def register_permission_request_routes(bp):
    @bp.post("/api/permission-requests")
    @require_session
    def create_permission_request():
        ensure_permission_requests_table()
        user = g.current_user
        hospital_id = current_hospital_id()
        payload = request.get_json(force=True) or {}

        requested_module = str(payload.get("requestedModule") or payload.get("requested_module") or "").strip().lower()
        requested_label = str(payload.get("requestedModuleLabel") or payload.get("requested_module_label") or requested_module).strip()
        reason = str(payload.get("reason") or "").strip()

        if not requested_module:
            return jsonify({"success": False, "error": "Requested module is required."}), 400
        if requested_module in FORBIDDEN_SELF_REQUEST_MODULES:
            return jsonify({"success": False, "error": "Administrator modules cannot be requested via self-service."}), 400
        if len(reason) < 3:
            return jsonify({"success": False, "error": "Please provide a brief reason for your access request."}), 400

        employee_user_id = user.get("id")
        employee_username = str(user.get("username") or "").strip()
        employee_id = str(user.get("employee_id") or (f"STF-{employee_user_id}" if employee_user_id else employee_username)).strip()
        employee_name = str(user.get("full_name") or employee_username).strip()
        assigned_role = str(user.get("role_key") or user.get("role") or "ROLE_STAFF").strip()

        current_modules = set(normalize_module_access(user.get("module_access"), user.get("user_type"), user.get("access_role"), user.get("role")))
        if requested_module in current_modules:
            return jsonify({"success": False, "error": "You already have access to this module."}), 409

        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params(
                    "SELECT id FROM permission_requests "
                    "WHERE hospital_id = ? AND LOWER(employee_username) = LOWER(?) AND LOWER(requested_module) = LOWER(?) AND status = 'PENDING'"
                ),
                (hospital_id, employee_username, requested_module),
            )
            if cur.fetchone():
                return jsonify({"success": False, "error": "A pending request for this module already exists."}), 409

            try:
                cur.execute(
                    _to_sql_params(
                        """
                        INSERT INTO permission_requests (
                            hospital_id, employee_user_id, employee_id, employee_username,
                            employee_name, assigned_role, requested_module, requested_module_label,
                            reason, status
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING')
                        RETURNING *
                        """
                    ),
                    (
                        hospital_id,
                        employee_user_id,
                        employee_id,
                        employee_username,
                        employee_name,
                        assigned_role,
                        requested_module,
                        requested_label,
                        reason,
                    ),
                )
                created_row = cur.fetchone()
                _add_notification(
                    cur, hospital_id, "ADMIN", "REQUESTED",
                    "Access request",
                    f"{employee_name} ({assigned_role}) requested access to "
                    f"{requested_label or requested_module}: {reason[:140]}",
                    dict(created_row)["id"],
                )
                conn.commit()
            except Exception as exc:
                conn.rollback()
                if "unique" in str(exc).lower() or "ux_perm_req_pending" in str(exc).lower():
                    return jsonify({"success": False, "error": "A pending request for this module already exists."}), 409
                raise

        req_obj = _row_to_request(created_row)
        log_audit_event(
            "create",
            "permission_requests",
            str(req_obj["id"]),
            {"requested_module": requested_module, "employee_username": employee_username},
        )
        return jsonify({"success": True, "request": req_obj}), 201

    @bp.get("/api/permission-requests/my")
    @require_session
    def list_my_permission_requests():
        ensure_permission_requests_table()
        user = g.current_user
        hospital_id = current_hospital_id()
        username = str(user.get("username") or "").strip()
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params(
                    "SELECT * FROM permission_requests "
                    "WHERE hospital_id = ? AND LOWER(employee_username) = LOWER(?) "
                    "ORDER BY created_at DESC LIMIT 100"
                ),
                (hospital_id, username),
            )
            rows = cur.fetchall()
        return jsonify({"success": True, "requests": [_row_to_request(r) for r in rows]})

    @bp.get("/api/admin/permission-requests")
    @admin_access_required
    def admin_list_permission_requests():
        ensure_permission_requests_table()
        hospital_id = current_hospital_id()
        status_filter = (request.args.get("status") or "").strip().upper()
        clauses = ["hospital_id = ?"]
        params: list = [hospital_id]
        if status_filter in ("PENDING", "APPROVED", "REJECTED"):
            clauses.append("status = ?")
            params.append(status_filter)

        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params(
                    f"SELECT * FROM permission_requests WHERE {' AND '.join(clauses)} "
                    "ORDER BY CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END, created_at DESC LIMIT 300"
                ),
                tuple(params),
            )
            rows = cur.fetchall()
        return jsonify({"success": True, "requests": [_row_to_request(r) for r in rows]})

    @bp.get("/api/admin/permission-requests/summary")
    @admin_access_required
    def admin_permission_requests_summary():
        ensure_permission_requests_table()
        hospital_id = current_hospital_id()
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params("SELECT COUNT(*) FROM permission_requests WHERE hospital_id = ? AND status = 'PENDING'"),
                (hospital_id,),
            )
            row = cur.fetchone()
            pending_count = int(row[0] if row else 0)
        return jsonify({"success": True, "pendingCount": pending_count})

    @bp.post("/api/admin/permission-requests/<int:req_id>/approve")
    @admin_access_required
    def admin_approve_permission_request(req_id):
        ensure_permission_requests_table()
        hospital_id = current_hospital_id()
        admin_user = g.current_user
        payload = request.get_json(silent=True) or {}
        scope = str(payload.get("scope") or "INDIVIDUAL").strip().upper()
        if scope not in ("INDIVIDUAL", "ROLE_WIDE"):
            return jsonify({"success": False, "error": "Invalid approval scope. Must be INDIVIDUAL or ROLE_WIDE."}), 400

        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params("SELECT * FROM permission_requests WHERE id = ? AND hospital_id = ? FOR UPDATE"),
                (req_id, hospital_id),
            )
            req_row = cur.fetchone()
            if not req_row:
                return jsonify({"success": False, "error": "Permission request not found."}), 404

            req_data = dict(req_row)
            if req_data["status"] != "PENDING":
                return jsonify({"success": False, "error": f"Request has already been {req_data['status'].lower()}."}), 409

            # Prevent self-approval
            if (
                (req_data.get("employee_user_id") and req_data["employee_user_id"] == admin_user.get("id"))
                or str(req_data.get("employee_username") or "").lower() == str(admin_user.get("username") or "").lower()
            ):
                return jsonify({"success": False, "error": "You cannot approve your own permission request."}), 403

            grants_to_add = resolve_grants_for_module(req_data["requested_module"])
            if not grants_to_add:
                return jsonify({"success": False, "error": "Requested module is not assignable."}), 400

            affected_users: list[int] = []
            if scope == "INDIVIDUAL":
                # Update ONLY the requesting employee's user record
                if req_data.get("employee_user_id"):
                    cur.execute(
                        _to_sql_params("SELECT id, module_access FROM users WHERE id = ? AND hospital_id = ?"),
                        (req_data["employee_user_id"], hospital_id),
                    )
                else:
                    cur.execute(
                        _to_sql_params("SELECT id, module_access FROM users WHERE LOWER(username) = LOWER(?) AND hospital_id = ?"),
                        (req_data["employee_username"], hospital_id),
                    )
                u_row = cur.fetchone()
                if not u_row:
                    return jsonify({"success": False, "error": "Target employee user account not found."}), 404
                u_id = u_row["id"] if isinstance(u_row, dict) else u_row[0]
                u_mods = u_row["module_access"] if isinstance(u_row, dict) else u_row[1]
                new_mods = _merge_modules(u_mods, grants_to_add)
                cur.execute(
                    _to_sql_params("UPDATE users SET module_access = ? WHERE id = ? AND hospital_id = ?"),
                    (json.dumps(new_mods), u_id, hospital_id),
                )
                affected_users.append(u_id)
            else:
                # ROLE_WIDE: update the role in hospital_roles and apply to all normal users in that role
                role_key = str(req_data["assigned_role"]).strip()
                if "ADMIN" in role_key.upper():
                    return jsonify({"success": False, "error": "System Administrator role cannot be modified via request approval."}), 400

                existing_role = db_get_admin_role(role_key, hospital_id)
                role_mods = existing_role.get("allowedModules", []) if existing_role else []
                updated_role_mods = _merge_modules(role_mods, grants_to_add)

                # Update users with this role inside the same transaction, preserving existing individual grants
                cur.execute(
                    _to_sql_params("SELECT id, module_access FROM users WHERE hospital_id = ? AND role_key = ? AND user_type = 'normal'"),
                    (hospital_id, role_key),
                )
                for u_row in cur.fetchall():
                    u_id = u_row["id"] if isinstance(u_row, dict) else u_row[0]
                    u_mods = u_row["module_access"] if isinstance(u_row, dict) else u_row[1]
                    merged_u_mods = _merge_modules(u_mods, updated_role_mods)
                    cur.execute(
                        _to_sql_params("UPDATE users SET module_access = ? WHERE id = ? AND hospital_id = ?"),
                        (json.dumps(merged_u_mods), u_id, hospital_id),
                    )
                    affected_users.append(u_id)

                # Persist the role template in the SAME transaction so the Roles page,
                # the Access page and every user in the role can never disagree.
                cur.execute(
                    _to_sql_params(
                        "UPDATE hospital_roles SET allowed_modules = ?, updated_at = CURRENT_TIMESTAMP "
                        "WHERE hospital_id = ? AND role_key = ?"
                    ),
                    (json.dumps(updated_role_mods), hospital_id, role_key),
                )
                if cur.rowcount == 0:
                    # System-catalogue role not yet customised: create its row.
                    cur.execute(
                        _to_sql_params(
                            "INSERT INTO hospital_roles (hospital_id, role_key, role_name, description, allowed_modules, status, is_system) "
                            "VALUES (?, ?, ?, ?, ?, 'active', FALSE)"
                        ),
                        (hospital_id, role_key, (existing_role or {}).get("name") or role_key, "", json.dumps(updated_role_mods)),
                    )

            reviewer_name = str(admin_user.get("full_name") or admin_user.get("username") or "Admin").strip()
            cur.execute(
                _to_sql_params(
                    """
                    UPDATE permission_requests
                    SET status = 'APPROVED',
                        approval_scope = ?,
                        reviewed_by_user_id = ?,
                        reviewed_by = ?,
                        reviewed_at = CURRENT_TIMESTAMP,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND hospital_id = ? AND status = 'PENDING'
                    RETURNING *
                    """
                ),
                (scope, admin_user.get("id"), reviewer_name, req_id, hospital_id),
            )
            updated_row = cur.fetchone()

            label = req_data.get("requested_module_label") or req_data["requested_module"]
            _add_notification(
                cur, hospital_id, "USER", "APPROVED", "Access approved",
                f"Your request for {label} was approved by {reviewer_name}"
                + (" for your whole role." if scope == "ROLE_WIDE" else ".")
                + " Access is active now.",
                req_id, req_data.get("employee_user_id"), req_data["employee_username"],
            )
            # The admin-side "new request" notice is handled once someone has acted on it.
            cur.execute(
                _to_sql_params(
                    "UPDATE access_notifications SET is_read = TRUE "
                    "WHERE hospital_id = ? AND audience = 'ADMIN' AND request_id = ?"
                ),
                (hospital_id, req_id),
            )
            conn.commit()

        updated_obj = _row_to_request(updated_row)
        log_audit_event(
            "approve",
            "permission_requests",
            str(req_id),
            {
                "scope": scope,
                "requested_module": req_data["requested_module"],
                "grants_added": grants_to_add,
                "affected_user_count": len(affected_users),
            },
        )
        return jsonify({
            "success": True,
            "request": updated_obj,
            "scope": scope,
            "grantsAdded": grants_to_add,
            "affectedUsers": len(affected_users),
        })

    def _list_notifications(where_sql: str, params: tuple):
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params(
                    f"SELECT * FROM access_notifications WHERE {where_sql} ORDER BY created_at DESC, id DESC LIMIT 30"
                ),
                params,
            )
            rows = [_notification_row(r) for r in cur.fetchall()]
        return jsonify({
            "success": True,
            "notifications": rows,
            "unreadCount": sum(1 for r in rows if not r["isRead"]),
        })

    def _mark_notifications(where_sql: str, params: tuple):
        payload = request.get_json(silent=True) or {}
        ids = [int(i) for i in (payload.get("ids") or []) if str(i).isdigit()]
        sql = f"UPDATE access_notifications SET is_read = TRUE WHERE {where_sql}"
        if ids:
            sql += " AND id IN (" + ",".join("?" * len(ids)) + ")"
            params = params + tuple(ids)
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(_to_sql_params(sql), params)
            conn.commit()
        return jsonify({"success": True})

    @bp.get("/api/admin/access-notifications")
    @admin_access_required
    def admin_access_notifications():
        ensure_permission_requests_table()
        return _list_notifications("hospital_id = ? AND audience = 'ADMIN'", (current_hospital_id(),))

    @bp.post("/api/admin/access-notifications/read")
    @admin_access_required
    def admin_access_notifications_read():
        ensure_permission_requests_table()
        return _mark_notifications("hospital_id = ? AND audience = 'ADMIN'", (current_hospital_id(),))

    @bp.get("/api/access-notifications/my")
    @require_session
    def my_access_notifications():
        ensure_permission_requests_table()
        user = g.current_user
        return _list_notifications(
            "hospital_id = ? AND audience = 'USER' AND (recipient_user_id = ? OR LOWER(recipient_username) = LOWER(?))",
            (current_hospital_id(), user.get("id"), str(user.get("username") or "")),
        )

    @bp.post("/api/access-notifications/my/read")
    @require_session
    def my_access_notifications_read():
        ensure_permission_requests_table()
        user = g.current_user
        return _mark_notifications(
            "hospital_id = ? AND audience = 'USER' AND (recipient_user_id = ? OR LOWER(recipient_username) = LOWER(?))",
            (current_hospital_id(), user.get("id"), str(user.get("username") or "")),
        )

    @bp.post("/api/admin/permission-requests/<int:req_id>/reject")
    @admin_access_required
    def admin_reject_permission_request(req_id):
        ensure_permission_requests_table()
        hospital_id = current_hospital_id()
        admin_user = g.current_user
        payload = request.get_json(silent=True) or {}
        rejection_reason = str(payload.get("rejectionReason") or payload.get("rejection_reason") or "").strip()

        if len(rejection_reason) < 3:
            return jsonify({"success": False, "error": "A rejection reason is required."}), 400

        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                _to_sql_params("SELECT * FROM permission_requests WHERE id = ? AND hospital_id = ? FOR UPDATE"),
                (req_id, hospital_id),
            )
            req_row = cur.fetchone()
            if not req_row:
                return jsonify({"success": False, "error": "Permission request not found."}), 404

            req_data = dict(req_row)
            if req_data["status"] != "PENDING":
                return jsonify({"success": False, "error": f"Request has already been {req_data['status'].lower()}."}), 409

            # Prevent self-rejection
            if (
                (req_data.get("employee_user_id") and req_data["employee_user_id"] == admin_user.get("id"))
                or str(req_data.get("employee_username") or "").lower() == str(admin_user.get("username") or "").lower()
            ):
                return jsonify({"success": False, "error": "You cannot reject your own permission request."}), 403

            reviewer_name = str(admin_user.get("full_name") or admin_user.get("username") or "Admin").strip()
            cur.execute(
                _to_sql_params(
                    """
                    UPDATE permission_requests
                    SET status = 'REJECTED',
                        rejection_reason = ?,
                        reviewed_by_user_id = ?,
                        reviewed_by = ?,
                        reviewed_at = CURRENT_TIMESTAMP,
                        updated_at = CURRENT_TIMESTAMP
                    WHERE id = ? AND hospital_id = ? AND status = 'PENDING'
                    RETURNING *
                    """
                ),
                (rejection_reason, admin_user.get("id"), reviewer_name, req_id, hospital_id),
            )
            updated_row = cur.fetchone()
            label = req_data.get("requested_module_label") or req_data["requested_module"]
            _add_notification(
                cur, hospital_id, "USER", "REJECTED", "Access request rejected",
                f"Your request for {label} was rejected by {reviewer_name}: {rejection_reason}",
                req_id, req_data.get("employee_user_id"), req_data["employee_username"],
            )
            cur.execute(
                _to_sql_params(
                    "UPDATE access_notifications SET is_read = TRUE "
                    "WHERE hospital_id = ? AND audience = 'ADMIN' AND request_id = ?"
                ),
                (hospital_id, req_id),
            )
            conn.commit()

        updated_obj = _row_to_request(updated_row)
        log_audit_event(
            "reject",
            "permission_requests",
            str(req_id),
            {
                "requested_module": req_data["requested_module"],
                "rejection_reason": rejection_reason,
            },
        )
        return jsonify({"success": True, "request": updated_obj})
