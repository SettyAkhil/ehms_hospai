import logging
import uuid
from flask import Blueprint, g, request, jsonify
from core.auth import (
    reset_hospital_admin_password,
    verify_password,
)
from utils.database import (
    get_connection,
    list_hospitals,
    create_hospital,
    set_hospital_status,
    get_hospital_by_code,
)
from shared.session_auth import (
    require_platform_admin,
)
from shared.hospital import (
    validate_hospital_code,
)
from shared.responses import (
    row_to_dict,
    rows_to_dicts,
)

admin_bp = Blueprint("admin", __name__)


@admin_bp.get("/api/platform/hospitals")
def platform_hospitals_list():
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate
    hospitals = list_hospitals()
    return jsonify({"hospitals": rows_to_dicts(hospitals)})


@admin_bp.post("/api/platform/hospitals")
def platform_hospitals_create():
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate
    payload = request.get_json(force=True)
    hospital_code = validate_hospital_code(payload.get("hospital_code", ""))
    hospital_name = payload.get("name")
    hospital_id, created = create_hospital(hospital_code, hospital_name)
    hospital = get_hospital_by_code(hospital_code)
    status = 201 if created else 200
    return (
        jsonify(
            {
                "created": created,
                "hospital_id": hospital_id,
                "hospital": row_to_dict(hospital),
            }
        ),
        status,
    )


@admin_bp.post("/api/platform/hospitals/<hospital_code>/disable")
def platform_hospital_disable(hospital_code):
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate
    payload = request.get_json(silent=True) or {}
    code = validate_hospital_code(hospital_code)
    changed = set_hospital_status(code, "inactive", reason=payload.get("reason"))
    if not changed:
        return jsonify({"error": "Hospital not found"}), 404
    return jsonify(
        {"success": True, "hospital": row_to_dict(get_hospital_by_code(code))}
    )


@admin_bp.post("/api/platform/hospitals/<hospital_code>/enable")
def platform_hospital_enable(hospital_code):
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate
    code = validate_hospital_code(hospital_code)
    changed = set_hospital_status(code, "active")
    if not changed:
        return jsonify({"error": "Hospital not found"}), 404
    return jsonify(
        {"success": True, "hospital": row_to_dict(get_hospital_by_code(code))}
    )


@admin_bp.post("/api/platform/hospitals/<hospital_code>/admin/reset-password")
def platform_admin_reset_password(hospital_code):
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate

    code = validate_hospital_code(hospital_code)
    hospital = get_hospital_by_code(code)
    if not hospital:
        return jsonify({"error": "Hospital not found"}), 404

    payload = request.get_json(force=True)
    username = payload.get("username", "")
    new_password = payload.get("new_password", "")
    result = reset_hospital_admin_password(hospital["id"], username, new_password)
    status = 200 if result.get("success") else 400
    return jsonify(result), status


# ==================== Administration Department Core Routes ====================

from shared.session_auth import require_permissions
from shared.hospital import current_hospital_id
from shared.audit import log_audit_event
from core.auth import delete_all_user_sessions, normalize_module_access, validate_password
from utils.database import (
    get_hospital_profile,
    update_hospital_profile,
    list_admin_departments,
    create_admin_department,
    update_admin_department,
    delete_admin_department,
    list_admin_doctors,
    create_admin_doctor,
    update_admin_doctor_profile,
    admin_doctor_exists,
    delete_admin_doctor,
    list_admin_users as db_list_admin_users,
    create_admin_user as db_create_admin_user,
    update_admin_user as db_update_admin_user,
    delete_admin_user as db_delete_admin_user,
    admin_reset_user_password as db_admin_reset_user_password,
    list_admin_roles as db_list_admin_roles,
    get_admin_role as db_get_admin_role,
    create_admin_role as db_create_admin_role,
    update_admin_role as db_update_admin_role,
    apply_role_modules_to_users as db_apply_role_modules_to_users,
    list_admin_role_user_ids as db_list_admin_role_user_ids,
    delete_admin_role as db_delete_admin_role,
    list_admin_rooms as db_list_admin_rooms,
    create_admin_room as db_create_admin_room,
    update_admin_room as db_update_admin_room,
    delete_admin_room as db_delete_admin_room,
    list_admin_specialties as db_list_admin_specialties,
    create_admin_specialty as db_create_admin_specialty,
    delete_admin_specialty as db_delete_admin_specialty,
    list_admin_tariffs as db_list_admin_tariffs,
    create_admin_tariff as db_create_admin_tariff,
    update_admin_tariff as db_update_admin_tariff,
    delete_admin_tariff as db_delete_admin_tariff,
    get_admin_scheduling_rules as db_get_admin_scheduling_rules,
    save_admin_scheduling_rules as db_save_admin_scheduling_rules,
    get_all_hospital_settings as db_get_all_hospital_settings,
    save_hospital_setting as db_save_hospital_setting,
    get_admin_notification_configs as db_get_admin_notification_configs,
    save_admin_notification_config as db_save_admin_notification_config,
    get_system_health_metrics as db_get_system_health_metrics,
    list_admin_employees as db_list_admin_employees,
    get_audit_logs as db_get_audit_logs,
)


# The administration suite is part of the normal authenticated application.
# Apply this check to every central-admin endpoint; no route-password or
# alternate browser flow is registered for these records.
admin_access_required = require_permissions("admin.use")


def _safe_admin_error(error):
    """Return client-safe validation feedback without leaking database details."""
    message = str(error)
    if "UNIQUE constraint failed" in message or "duplicate key" in message.lower():
        low = message.lower()
        if "email" in low:
            return "That email address is already used by another account."
        if "username" in low:
            return "That username is already taken."
        if "employee_id" in low or "staff_id" in low:
            return "That staff ID is already in use."
        return "A record with those unique details already exists."
    return message if isinstance(error, ValueError) else "Unable to process the request."


def _admin_error_response(error):
    """Log the real exception, then answer with the right status: 409 for a duplicate,
    400 for bad input, 500 for a genuine server error (these were all 400 and unlogged)."""
    message = str(error).lower()
    duplicate = "duplicate key" in message or "unique constraint" in message or "already exists" in message
    if duplicate:
        status = 409
    elif isinstance(error, ValueError):
        status = 400
    else:
        status = 500
    request_id = request.headers.get("X-Correlation-ID") or uuid.uuid4().hex[:12]
    log = logging.getLogger(__name__)
    if status == 500:
        log.exception("admin request failed [request_id=%s]: %s", request_id, error)
    else:
        log.warning("admin request rejected %s [request_id=%s]: %s", status, request_id, error)
    return jsonify({"success": False, "error": _safe_admin_error(error), "request_id": request_id}), status


def _validate_account_payload(payload):
    """Validate a central account before it reaches the persistence layer.

    This route creates ordinary, scoped accounts only.  Privileged account
    creation remains a separately governed platform operation, preventing a
    role label in a browser request from minting an unrestricted admin.
    """
    password_error = validate_password(
        str(payload.get("password") or ""),
        payload.get("username"), payload.get("staffId"), payload.get("staff_id"),
        payload.get("employeeId"), payload.get("employee_id"), payload.get("email"),
    )
    if password_error:
        raise ValueError(password_error)

    role_id = str(payload.get("roleId") or payload.get("role_id") or "").upper()
    if not role_id:
        raise ValueError("An assigned role is required for every staff account.")
    if "ADMIN" in role_id:
        raise ValueError("Privileged administrator accounts require the platform approval workflow.")
    role = db_get_admin_role(role_id, current_hospital_id())
    if not role:
        raise ValueError("Select an existing access role before creating this account.")
    if str(role.get("status") or "active").lower() != "active":
        raise ValueError("Inactive roles cannot be assigned to a staff account.")

    # The role is the source of truth. Never accept an arbitrary browser grant
    # while creating a user, or a caller could give that user extra access.
    payload["allowedModules"] = normalize_module_access(role.get("allowedModules", []), user_type="normal")
    payload["module_access"] = payload["allowedModules"]
    payload["roleId"] = role_id
    return payload


def _validate_account_update(payload):
    """Clamp account changes to ordinary, explicitly-scoped access.

    User type is intentionally not editable here.  A System Administrator can
    manage staff access, but cannot create a second unrestricted administrator
    through a browser request.
    """
    payload = dict(payload or {})
    role_id = str(payload.get("roleId") or payload.get("role_id") or "").strip().upper()
    if role_id:
        if "ADMIN" not in role_id:
            role = db_get_admin_role(role_id, current_hospital_id())
            if role and str(role.get("status") or "active").lower() != "active":
                raise ValueError("Inactive roles cannot be assigned to a staff account.")
            payload["role_key"] = role_id
            if role:
                payload["allowedModules"] = normalize_module_access(role.get("allowedModules", []), user_type="normal")
        else:
            raise ValueError("System Administrator role cannot be assigned through staff account update.")

    if "allowedModules" in payload or "module_access" in payload:
        modules = payload.get("allowedModules", payload.get("module_access", []))
        payload["allowedModules"] = normalize_module_access(modules, user_type="normal")

    if "status" in payload:
        payload["status"] = str(payload["status"]).strip().lower()
    if "username" in payload:
        payload["username"] = str(payload["username"]).strip().lower()
    return payload


# --- 1. Hospital & Organization ---

@admin_bp.get("/api/admin/hospital")
@admin_access_required
def admin_hospital_get():
    profile = get_hospital_profile(current_hospital_id())
    if not profile:
        return jsonify({"success": False, "error": "Hospital profile not found"}), 404
    return jsonify({"success": True, "hospital": profile})


@admin_bp.put("/api/admin/hospital")
@admin_access_required
def admin_hospital_update():
    payload = request.get_json(force=True) or {}
    h_id = current_hospital_id()
    ok = update_hospital_profile(h_id, payload)
    if not ok:
        return jsonify({"success": False, "error": "Failed to update hospital profile"}), 400
    log_audit_event("update", "admin", str(h_id), {"hospital_updated": payload})
    return jsonify({"success": True, "hospital": get_hospital_profile(h_id)})


# --- 2. Departments ---

@admin_bp.get("/api/admin/departments")
@admin_access_required
def admin_departments_list():
    depts = list_admin_departments(current_hospital_id())
    return jsonify({"success": True, "departments": depts})


@admin_bp.post("/api/admin/departments")
@admin_access_required
def admin_departments_create():
    payload = request.get_json(force=True) or {}
    try:
        dept_id = create_admin_department(payload, current_hospital_id())
        log_audit_event("create", "departments", str(dept_id), {"department": payload.get("department_name")})
        return jsonify({"success": True, "department_id": dept_id, "message": "Department created successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/departments/<int:dept_id>")
@admin_access_required
def admin_departments_update(dept_id):
    payload = request.get_json(force=True) or {}
    ok = update_admin_department(dept_id, payload, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Department not found or update failed"}), 400
    log_audit_event("update", "departments", str(dept_id), payload)
    return jsonify({"success": True, "message": "Department updated successfully"})


@admin_bp.delete("/api/admin/departments/<int:dept_id>")
@admin_access_required
def admin_departments_delete(dept_id):
    ok = delete_admin_department(dept_id, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Department not found"}), 404
    log_audit_event("deactivate", "departments", str(dept_id), {})
    return jsonify({"success": True, "message": "Department deactivated successfully"})


# --- 3. Doctor Master ---

@admin_bp.get("/api/admin/doctors")
@admin_access_required
def admin_doctors_list():
    dept = request.args.get("department")
    search = request.args.get("search")
    status = request.args.get("status")
    doctors = list_admin_doctors(current_hospital_id(), department=dept, search=search, status=status)
    return jsonify({"success": True, "doctors": doctors})


@admin_bp.post("/api/admin/doctors")
@admin_access_required
def admin_doctors_create():
    payload = request.get_json(force=True) or {}
    try:
        doc = create_admin_doctor(payload, current_hospital_id())
        log_audit_event("create", "doctors", str(doc.get("id")), {"name": doc.get("name")})
        return jsonify({"success": True, "doctor": doc, "message": "Doctor registered successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/doctors/<doctor_id>")
@admin_access_required
def admin_doctors_update(doctor_id):
    payload = request.get_json(force=True) or {}
    try:
        if not admin_doctor_exists(doctor_id, current_hospital_id()):
            return jsonify({"success": False, "error": "Doctor not found"}), 404
        update_admin_doctor_profile(doctor_id, payload, current_hospital_id())
        log_audit_event("update", "doctors", str(doctor_id), payload)
        return jsonify({"success": True, "message": "Doctor profile updated successfully"})
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.delete("/api/admin/doctors/<doctor_id>")
@admin_access_required
def admin_doctors_delete(doctor_id):
    result = delete_admin_doctor(doctor_id, current_hospital_id())
    if result is None:
        return jsonify({"success": False, "error": "Doctor not found"}), 404
    for uid in result["user_ids"]:
        delete_all_user_sessions(uid)  # a deactivated doctor is signed out everywhere
    log_audit_event("deactivate", "doctors", str(doctor_id), {})
    return jsonify({"success": True, "message": "Doctor deactivated successfully"})


# --- 4. User Accounts & Credentials ---

@admin_bp.get("/api/admin/users/all")
@admin_access_required
def admin_users_all():
    search = request.args.get("search")
    role = request.args.get("role")
    status = request.args.get("status")
    users = db_list_admin_users(current_hospital_id(), search=search, role=role, status=status)
    return jsonify({"success": True, "users": users})


@admin_bp.post("/api/admin/users/create")
@admin_access_required
def admin_user_create_record():
    payload = request.get_json(force=True) or {}
    try:
        payload = _validate_account_payload(payload)
        uid = db_create_admin_user(payload, current_hospital_id())
        log_audit_event("create", "users", str(uid), {"username": payload.get("username")})
        return jsonify({"success": True, "user_id": uid, "message": "User account created successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/users/<user_id>")
@admin_access_required
def admin_user_update_record(user_id):
    payload = request.get_json(force=True) or {}
    try:
        payload = _validate_account_update(payload)
        ok = db_update_admin_user(user_id, payload, current_hospital_id())
        if not ok:
            return jsonify({"success": False, "error": "User not found or update failed"}), 400
        # Role, module and status changes must take effect immediately.
        delete_all_user_sessions(user_id)
        log_audit_event("update", "users", str(user_id), payload)
        return jsonify({"success": True, "message": "User updated successfully; active sessions were revoked."})
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.delete("/api/admin/users/<user_id>")
@admin_access_required
def admin_user_delete_record(user_id):
    try:
        ok = db_delete_admin_user(user_id, current_hospital_id())
    except PermissionError as error:
        return jsonify({"success": False, "error": str(error)}), 403
    if not ok:
        return jsonify({"success": False, "error": "User not found"}), 404
    delete_all_user_sessions(user_id)
    log_audit_event("delete", "users", str(user_id), {})
    return jsonify({"success": True, "message": "User removed"})


@admin_bp.post("/api/admin/users/<user_id>/reset-password")
@admin_access_required
def admin_user_reset_password(user_id):
    payload = request.get_json(force=True) or {}
    new_pw = str(payload.get("password") or "")
    password_error = validate_password(new_pw)
    if password_error:
        return jsonify({"success": False, "error": password_error}), 400
    try:
        ok = db_admin_reset_user_password(user_id, new_pw, current_hospital_id())
    except ValueError as exc:
        return jsonify({"success": False, "error": str(exc)}), 400
    if not ok:
        return jsonify({"success": False, "error": "User not found"}), 404
    delete_all_user_sessions(user_id)
    log_audit_event("reset_password", "users", str(user_id), {})
    return jsonify({"success": True, "message": "Password reset successfully"})


# --- 5. Roles & Permissions ---

@admin_bp.get("/api/admin/roles")
@admin_access_required
def admin_roles_list():
    roles = db_list_admin_roles(current_hospital_id())
    return jsonify({"success": True, "roles": roles})


@admin_bp.post("/api/admin/roles")
@admin_access_required
def admin_roles_create():
    payload = request.get_json(force=True) or {}
    try:
        role_id = str(payload.get("id") or payload.get("role_key") or "").upper()
        if "ADMIN" in role_id:
            raise ValueError("System Administrator is a platform-controlled role.")
        payload["allowedModules"] = normalize_module_access(
            payload.get("allowedModules", payload.get("allowed_modules", [])),
            user_type="normal",
        )
        payload["is_system"] = False
        rid = db_create_admin_role(payload, current_hospital_id())
        log_audit_event("create", "roles", str(rid), {"role": payload.get("name")})
        return jsonify({"success": True, "role_id": rid, "message": "Role created successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/roles/<role_id>")
@admin_access_required
def admin_roles_update(role_id):
    payload = request.get_json(force=True) or {}
    try:
        if "ADMIN" in str(role_id).upper():
            raise ValueError("System Administrator is a platform-controlled role.")
        if "allowedModules" in payload or "allowed_modules" in payload:
            payload["allowedModules"] = normalize_module_access(
                payload.get("allowedModules", payload.get("allowed_modules", [])),
                user_type="normal",
            )
        ok = db_update_admin_role(role_id, payload, current_hospital_id())
        if not ok:
            return jsonify({"success": False, "error": "Role update failed"}), 400
        affected_user_ids = (
            db_apply_role_modules_to_users(
                role_id,
                payload["allowedModules"],
                current_hospital_id(),
            )
            if "allowedModules" in payload
            else []
        )
        if "status" in payload:
            affected_user_ids = list(
                set(affected_user_ids) | set(db_list_admin_role_user_ids(role_id, current_hospital_id()))
            )
        for user_id in affected_user_ids:
            delete_all_user_sessions(user_id)
        log_audit_event("update", "roles", str(role_id), payload)
        # Return the canonical database row.  The client uses this response as
        # confirmation that the grants were committed, then reloads the role
        # catalogue so browser state can never be mistaken for saved access.
        role = db_get_admin_role(role_id, current_hospital_id())
        return jsonify({
            "success": True,
            "message": "Role updated successfully; affected sessions were revoked.",
            "role": role,
        })
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.delete("/api/admin/roles/<role_id>")
@admin_access_required
def admin_roles_delete(role_id):
    if "ADMIN" in str(role_id).upper():
        return jsonify({"success": False, "error": "System Administrator is a platform-controlled role."}), 400
    try:
        ok = db_delete_admin_role(role_id, current_hospital_id())
    except Exception as e:
        return _admin_error_response(e)
    if not ok:
        return jsonify({"success": False, "error": "Cannot delete system role or role not found"}), 400
    log_audit_event("delete", "roles", str(role_id), {})
    return jsonify({"success": True, "message": "Role deleted successfully"})


# --- 6. Diagnostic Tariffs ---

@admin_bp.get("/api/admin/tariffs")
@admin_access_required
def admin_tariffs_list():
    category = request.args.get("category")
    dept = request.args.get("department")
    search = request.args.get("search")
    tariffs = db_list_admin_tariffs(current_hospital_id(), category=category, department=dept, search=search)
    return jsonify({"success": True, "tariffs": tariffs})


@admin_bp.post("/api/admin/tariffs")
@admin_access_required
def admin_tariffs_create():
    payload = request.get_json(force=True) or {}
    try:
        tid = db_create_admin_tariff(payload, current_hospital_id())
        log_audit_event("create", "tariffs", str(tid), {"tariff": payload.get("name")})
        return jsonify({"success": True, "tariff_id": tid, "message": "Tariff added successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/tariffs/<tariff_id>")
@admin_access_required
def admin_tariffs_update(tariff_id):
    payload = request.get_json(force=True) or {}
    ok = db_update_admin_tariff(tariff_id, payload, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Tariff update failed"}), 400
    log_audit_event("update", "tariffs", str(tariff_id), payload)
    return jsonify({"success": True, "message": "Tariff updated successfully"})


@admin_bp.delete("/api/admin/tariffs/<tariff_id>")
@admin_access_required
def admin_tariffs_delete(tariff_id):
    ok = db_delete_admin_tariff(tariff_id, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Tariff not found"}), 404
    log_audit_event("deactivate", "tariffs", str(tariff_id), {})
    return jsonify({"success": True, "message": "Tariff deactivated successfully"})


# --- 7. Rooms & Locations ---

@admin_bp.get("/api/admin/rooms")
@admin_access_required
def admin_rooms_list():
    rooms = db_list_admin_rooms(current_hospital_id())
    return jsonify({"success": True, "rooms": rooms})


@admin_bp.post("/api/admin/rooms")
@admin_access_required
def admin_rooms_create():
    payload = request.get_json(force=True) or {}
    try:
        rid = db_create_admin_room(payload, current_hospital_id())
        log_audit_event("create", "rooms", str(rid), {"room": payload.get("room_number")})
        return jsonify({"success": True, "room_id": rid, "message": "Room created successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.put("/api/admin/rooms/<int:room_id>")
@admin_access_required
def admin_rooms_update(room_id):
    payload = request.get_json(force=True) or {}
    ok = db_update_admin_room(room_id, payload, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Room not found or update failed"}), 400
    log_audit_event("update", "rooms", str(room_id), payload)
    return jsonify({"success": True, "message": "Room updated successfully"})


@admin_bp.delete("/api/admin/rooms/<int:room_id>")
@admin_access_required
def admin_rooms_delete(room_id):
    ok = db_delete_admin_room(room_id, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Room not found"}), 404
    log_audit_event("delete", "rooms", str(room_id), {})
    return jsonify({"success": True, "message": "Room deleted successfully"})


# --- 8. Specialties & Clinical Masters ---

@admin_bp.get("/api/admin/specialties")
@admin_access_required
def admin_specialties_list():
    specs = db_list_admin_specialties(current_hospital_id())
    return jsonify({"success": True, "specialties": specs})


@admin_bp.post("/api/admin/specialties")
@admin_access_required
def admin_specialties_create():
    payload = request.get_json(force=True) or {}
    try:
        sid = db_create_admin_specialty(payload, current_hospital_id())
        log_audit_event("create", "specialties", str(sid), {"specialty": payload.get("specialty_name")})
        return jsonify({"success": True, "specialty_id": sid, "message": "Specialty added successfully"}), 201
    except Exception as e:
        return _admin_error_response(e)


@admin_bp.delete("/api/admin/specialties/<int:specialty_id>")
@admin_access_required
def admin_specialties_delete(specialty_id):
    ok = db_delete_admin_specialty(specialty_id, current_hospital_id())
    if not ok:
        return jsonify({"success": False, "error": "Specialty not found"}), 404
    log_audit_event("delete", "specialties", str(specialty_id), {})
    return jsonify({"success": True, "message": "Specialty deleted successfully"})


# --- 9. Scheduling Rules ---

@admin_bp.get("/api/admin/scheduling-rules")
@admin_access_required
def admin_scheduling_rules_get():
    rules = db_get_admin_scheduling_rules(current_hospital_id())
    return jsonify({"success": True, "rules": rules})


@admin_bp.put("/api/admin/scheduling-rules")
@admin_access_required
def admin_scheduling_rules_save():
    payload = request.get_json(force=True) or {}
    db_save_admin_scheduling_rules(current_hospital_id(), payload)
    log_audit_event("update", "scheduling", "rules", payload)
    return jsonify({"success": True, "message": "Scheduling rules updated successfully"})


# --- 10. Operational Settings ---

@admin_bp.get("/api/admin/settings")
@admin_access_required
def admin_settings_get():
    settings = db_get_all_hospital_settings(current_hospital_id())
    return jsonify({"success": True, "settings": settings})


@admin_bp.put("/api/admin/settings")
@admin_access_required
def admin_settings_save():
    payload = request.get_json(force=True) or {}
    h_id = current_hospital_id()
    for k, v in payload.items():
        db_save_hospital_setting(h_id, k, v)
    log_audit_event("update", "settings", "hospital", payload)
    return jsonify({"success": True, "message": "Hospital settings updated successfully"})


# --- 11. Notifications ---

@admin_bp.get("/api/admin/notifications")
@admin_access_required
def admin_notifications_get():
    configs = db_get_admin_notification_configs(current_hospital_id())
    return jsonify({"success": True, "configs": configs})


@admin_bp.put("/api/admin/notifications/<channel>")
@admin_access_required
def admin_notifications_save(channel):
    payload = request.get_json(force=True) or {}
    db_save_admin_notification_config(current_hospital_id(), channel, payload)
    log_audit_event("update", "notifications", channel, payload)
    return jsonify({"success": True, "message": f"{channel} configuration saved successfully"})


# --- 12. Audit Logs ---

@admin_bp.get("/api/admin/audit-logs")
@admin_access_required
def admin_audit_logs_get():
    mod = request.args.get("module")
    limit = int(request.args.get("limit", 100))
    offset = int(request.args.get("offset", 0))
    rows, total = db_get_audit_logs(module_name=mod, limit=limit, offset=offset, hospital_id=current_hospital_id())
    return jsonify({"success": True, "logs": rows_to_dicts(rows), "total": total, "offset": offset})


@admin_bp.post("/api/admin/audit-logs")
@admin_access_required
def admin_audit_logs_record():
    payload = request.get_json(force=True) or {}
    action = payload.get("action", "General")
    module = payload.get("module", "Administration")
    key = payload.get("userId") or payload.get("entityId")
    desc = payload.get("description", "")
    log_audit_event(action, module, key, {"description": desc, **payload})
    return jsonify({"success": True})


# --- 13. System Health ---

@admin_bp.get("/api/admin/system-health")
@admin_access_required
def admin_system_health():
    metrics = db_get_system_health_metrics(current_hospital_id())
    return jsonify({"success": True, "health": metrics})


# --- 14. Employees Integration ---

@admin_bp.get("/api/admin/employees")
@admin_access_required
def admin_employees_list():
    employees = db_list_admin_employees(current_hospital_id())
    return jsonify({"success": True, "employees": employees})


# --- 15. Full HMS Clean-Slate / Department-Selective Wipe (Keep Only Admin Login) ---

WIPE_DEPARTMENT_TABLES = {
    "patients": {
        "tables": [
            "patients", "patient_vitals", "medical_history", "patient_card_tokens",
            "patient_consents", "patient_movements", "patient_messages", "patient_feedback",
            "patient360_enrollments", "patient360_preferences", "patient_segments",
            "segment_memberships", "documents", "certificates",
        ],
    },
    "opd": {
        "tables": [
            "appointments", "opd_queue", "op_timeline", "encounters", "clinical_notes",
            "clinical_orders", "diagnosis_records", "observation_notes", "care_checkpoints",
            "care_journey_instances", "care_notes", "care_plans", "care_task_events",
            "care_tasks", "medication_schedules", "safety_alerts",
        ],
    },
    "ipd_beds": {
        "tables": [
            "admissions", "bed_allocations", "bed_master", "hospital_rooms",
            "nursing_notes", "nurse_shifts", "transfer_notices",
        ],
    },
    "er": {
        "tables": [
            "emergency_triage", "er_triage", "er_visits", "er_vitals", "er_complaints",
            "er_clinical_notes", "er_investigations", "er_treatments", "er_disposition",
            "er_bed_requests", "er_incident_history", "ambulances", "ambulance_dispatch",
        ],
    },
    "icu_ot": {
        "tables": [
            "icu_consults", "icu_flowsheets", "icu_infusions", "icu_io_records",
            "icu_lab_results", "icu_monitoring", "icu_rass_scores", "icu_ventilator_settings",
            "ot_cases", "ot_surgeries", "ot_theatres",
        ],
    },
    "pharmacy": {
        "tables": [
            "pharmacy_prescriptions", "pharmacy_sales", "pharmacy_purchases",
            "pharmacy_inventory", "pharmacy_suppliers",
        ],
        "wipe_smartrx": True,
    },
    "lab_radiology": {
        "tables": [
            "diagnostics", "diagnostic_tariffs", "lab_vendors",
            "clinical_document_embeddings", "ocr_portal_documents", "ocr_portal_chat_messages",
        ],
    },
    "billing_gl": {
        "tables": [
            "invoices", "invoice_items", "invoice_payments", "accounts_ledger",
            "vendor_payments", "fa_assets", "fa_depreciation", "gl_allocations",
            "gl_audit_log", "gl_bank_reconciliation", "gl_budgets", "gl_cash_sessions",
            "gl_cost_centres", "gl_fiscal_years", "gl_journal_lines", "gl_journals",
            "gl_open_items", "gl_periods", "gl_posting_exceptions", "gl_vouchers",
        ],
    },
    "insurance": {
        "tables": [
            "insurance_claims", "insurance_records", "insurance_verifications",
            "insurance_mails", "insurance_mail_settings", "insurance_audit_logs",
        ],
    },
    "hr_doctors": {
        "tables": [
            "doctors", "doctor_schedules", "doctor_payouts",
            "doctor_availability_notifications", "attendance", "leave_requests", "payroll",
        ],
        "wipe_non_admin_users": True,
    },
    "comms_ai_audit": {
        "tables": [
            "whatsapp_broadcasts", "whatsapp_media", "whatsapp_settings",
            "whatsapp_templates", "communication_authorizations", "survey_responses",
            "survey_templates", "symptom_ai_chat_messages", "symptom_ai_documents",
            "bulk_import_jobs", "audit_logs", "emr_access_logs", "notification_configs",
        ],
    },
}


WIPE_SUBMODULE_TABLES = {
    # Patients & Registration
    "patients.profiles": {"tables": ["patients"]},
    "patients.vitals_history": {"tables": ["patient_vitals", "medical_history"]},
    "patients.cards_consents": {"tables": ["patient_card_tokens", "patient_consents", "patient_movements", "patient_messages", "patient_feedback", "patient360_enrollments", "patient360_preferences", "patient_segments", "segment_memberships"]},
    "patients.documents": {"tables": ["documents", "certificates"]},
    # Outpatient (OPD) & Queue
    "opd.appointments": {"tables": ["appointments"]},
    "opd.queue_timeline": {"tables": ["opd_queue", "op_timeline"]},
    "opd.encounters_notes": {"tables": ["encounters", "clinical_notes", "observation_notes"]},
    "opd.orders_care": {"tables": ["clinical_orders", "diagnosis_records", "care_checkpoints", "care_journey_instances", "care_notes", "care_plans", "care_task_events", "care_tasks", "medication_schedules", "safety_alerts"]},
    # Inpatient (IPD) & Bed Board
    "ipd_beds.admissions": {"tables": ["admissions", "transfer_notices"]},
    "ipd_beds.allocations": {"tables": ["bed_allocations"]},
    "ipd_beds.rooms": {"tables": ["bed_master", "hospital_rooms"]},
    "ipd_beds.nursing": {"tables": ["nursing_notes", "nurse_shifts"]},
    # Emergency (ER) & Ambulance
    "er.triage_visits": {"tables": ["emergency_triage", "er_triage", "er_visits", "er_vitals", "er_complaints"]},
    "er.clinical_orders": {"tables": ["er_clinical_notes", "er_investigations", "er_treatments", "er_disposition", "er_bed_requests", "er_incident_history"]},
    "er.ambulance": {"tables": ["ambulances", "ambulance_dispatch"]},
    # ICU & Surgery / OT
    "icu_ot.icu_monitoring": {"tables": ["icu_consults", "icu_flowsheets", "icu_io_records", "icu_lab_results", "icu_monitoring", "icu_rass_scores"]},
    "icu_ot.icu_support": {"tables": ["icu_infusions", "icu_ventilator_settings"]},
    "icu_ot.surgery_ot": {"tables": ["ot_cases", "ot_surgeries", "ot_theatres"]},
    # Pharmacy & SmartRx
    "pharmacy.dispensing": {"tables": ["pharmacy_prescriptions", "pharmacy_sales"]},
    "pharmacy.inventory": {"tables": ["pharmacy_inventory"]},
    "pharmacy.purchases": {"tables": ["pharmacy_purchases", "pharmacy_suppliers"]},
    "pharmacy.smartrx": {"tables": [], "wipe_smartrx": True},
    # Laboratory & Radiology
    "lab_radiology.orders": {"tables": ["diagnostics"]},
    "lab_radiology.tariffs_vendors": {"tables": ["diagnostic_tariffs", "lab_vendors"]},
    "lab_radiology.ocr_embeddings": {"tables": ["clinical_document_embeddings", "ocr_portal_documents", "ocr_portal_chat_messages"]},
    # Billing, Invoices & GL
    "billing_gl.invoices": {"tables": ["invoices", "invoice_items", "invoice_payments"]},
    "billing_gl.ledger_vendors": {"tables": ["accounts_ledger", "vendor_payments"]},
    "billing_gl.gl_vouchers": {"tables": ["gl_allocations", "gl_audit_log", "gl_bank_reconciliation", "gl_budgets", "gl_cash_sessions", "gl_cost_centres", "gl_fiscal_years", "gl_journal_lines", "gl_journals", "gl_open_items", "gl_periods", "gl_posting_exceptions", "gl_vouchers"]},
    "billing_gl.assets": {"tables": ["fa_assets", "fa_depreciation"]},
    # Insurance & TPA Claims
    "insurance.claims": {"tables": ["insurance_claims", "insurance_records"]},
    "insurance.verifications": {"tables": ["insurance_verifications"]},
    "insurance.mails_audit": {"tables": ["insurance_mails", "insurance_mail_settings", "insurance_audit_logs"]},
    # HR, Doctors & Staff Logins
    "hr_doctors.doctors_schedules": {"tables": ["doctors", "doctor_schedules"]},
    "hr_doctors.payouts_alerts": {"tables": ["doctor_payouts", "doctor_availability_notifications"]},
    "hr_doctors.hr_payroll": {"tables": ["attendance", "leave_requests", "payroll"]},
    "hr_doctors.staff_logins": {"tables": [], "wipe_non_admin_users": True},
    # WhatsApp, Surveys & Audit
    "comms_ai_audit.whatsapp": {"tables": ["whatsapp_broadcasts", "whatsapp_media", "whatsapp_settings", "whatsapp_templates", "communication_authorizations"]},
    "comms_ai_audit.surveys": {"tables": ["survey_responses", "survey_templates"]},
    "comms_ai_audit.symptom_ai": {"tables": ["symptom_ai_chat_messages", "symptom_ai_documents"]},
    "comms_ai_audit.audit_logs": {"tables": ["bulk_import_jobs", "audit_logs", "emr_access_logs", "notification_configs"]},
}


@admin_bp.post("/api/admin/wipe-all-data")
@admin_access_required
def admin_wipe_all_data():
    """
    Wipes all clinical, operational, patient, bed, queue, lab, pharmacy,
    billing, insurance, HR, and non-admin user data across every module
    (or only the selected departments / sub-modules). Requires admin password.
    """
    payload = request.get_json(silent=True) or {}
    password = str(payload.get("password") or "")
    if not password:
        return jsonify({"success": False, "error": "Admin password is required to clear data."}), 400

    current_user = getattr(g, "current_user", None) or {}
    user_id = current_user.get("id")
    username = current_user.get("username")
    with get_connection() as auth_conn:
        auth_cur = auth_conn.cursor()
        if user_id:
            auth_cur.execute("SELECT password_hash FROM users WHERE id = %s", (user_id,))
        elif username:
            auth_cur.execute("SELECT password_hash FROM users WHERE LOWER(username) = LOWER(%s) LIMIT 1", (username,))
        else:
            auth_cur.execute("SELECT NULL WHERE FALSE")
        row = auth_cur.fetchone()
    stored_hash = row["password_hash"] if isinstance(row, dict) else (row[0] if row else None)
    if not stored_hash or not verify_password(password, stored_hash):
        log_audit_event("wipe_denied_bad_password", "admin", str(user_id or username or "unknown"), {})
        return jsonify({"success": False, "error": "Incorrect admin password. Data wipe aborted."}), 403

    requested_submodules = payload.get("submodules")
    requested_depts = payload.get("departments")
    use_submodules = isinstance(requested_submodules, list) and len(requested_submodules) > 0
    if use_submodules:
        valid_subs = [s for s in requested_submodules if s in WIPE_SUBMODULE_TABLES]
        if not valid_subs:
            return jsonify({"success": False, "error": "Select at least one valid sub-module to wipe."}), 400
        wipe_all = set(valid_subs) >= set(WIPE_SUBMODULE_TABLES.keys())
        selected_depts = sorted({s.split(".")[0] for s in valid_subs})
    else:
        valid_subs = []
        wipe_all = (
            not requested_depts
            or not isinstance(requested_depts, list)
            or "all" in requested_depts
            or set(requested_depts) >= set(WIPE_DEPARTMENT_TABLES.keys())
        )
        selected_depts = (
            list(WIPE_DEPARTMENT_TABLES.keys())
            if wipe_all
            else [d for d in requested_depts if d in WIPE_DEPARTMENT_TABLES]
        )
        if not wipe_all and not selected_depts:
            return jsonify({"success": False, "error": "Select at least one valid department to wipe."}), 400

    preserve_tables = {
        "hospitals",
        "users",
        "sessions",
        "schema_migrations",
        "admin_roles",
        "admin_settings",
        "hospital_settings",
        "hospital_roles",
        "specialties",
        "clinical_specialties",
        "department_master",
        "scheduling_rules",
        "gl_accounts",
        "gl_tax_codes",
        "gl_sequences",
        "medicine_knowledge",
        "national_guidelines",
        "smartrx_rules",
        "er_triage_config",
        "safety_gate_configs",
        "ocr_service_accounts",
        "medication_catalog_items",
        "lab_test_catalog",
        "nlem_catalog",
        "generic_master",
        "substance_master",
        "guideline_document",
        "guideline_passage",
        "guideline_source",
        "knowledge_sources",
        "drug_class",
        "drug_class_alias",
        "drug_class_member",
        "drug_interaction",
        "drug_synonym",
        "dose_limit",
        "hepatic_rule",
        "reproductive_risk",
        "rule_moiety",
        "rule_set_state",
        "cross_reactivity",
        "clinical_rules",
        "antibiotic_policy",
    }
    wiped_tables = []
    # TRUNCATE is the table owner's power, deliberately not granted to the runtime role. Without DATABASE_ADMIN_URL this
    # falls back to DATABASE_URL, which is how single-role development setups keep working.
    with get_connection(admin=True) as conn:
        cur = conn.cursor()
        # 1. Discover and truncate operational/patient/module tables in public
        #    (so any foreign keys referencing users are cleared before deleting non-admin users)
        cur.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public'"
        )
        all_tables = [row[0] for row in cur.fetchall()]
        existing_set = set(all_tables)

        if wipe_all:
            to_truncate = [
                t for t in all_tables
                if t not in preserve_tables and not t.startswith("pg_")
            ]
        elif use_submodules:
            sub_tables = []
            for s in valid_subs:
                sub_tables.extend(WIPE_SUBMODULE_TABLES[s].get("tables", []))
            to_truncate = [
                t for t in dict.fromkeys(sub_tables)
                if t in existing_set and t not in preserve_tables and not t.startswith("pg_")
            ]
        else:
            dept_tables = []
            for d in selected_depts:
                dept_tables.extend(WIPE_DEPARTMENT_TABLES[d].get("tables", []))
            to_truncate = [
                t for t in dict.fromkeys(dept_tables)
                if t in existing_set and t not in preserve_tables and not t.startswith("pg_")
            ]

        if to_truncate:
            quoted = ", ".join(f'"{t}"' for t in to_truncate)
            cur.execute(f"TRUNCATE TABLE {quoted} RESTART IDENTITY CASCADE")
            wiped_tables = list(to_truncate)

        # 2. Wipe SmartRx patient/operational tables when wiping all or pharmacy/smartrx
        should_wipe_smartrx = wipe_all or (
            any(WIPE_SUBMODULE_TABLES[s].get("wipe_smartrx") for s in valid_subs)
            if use_submodules
            else any(WIPE_DEPARTMENT_TABLES[d].get("wipe_smartrx") for d in selected_depts)
        )
        if should_wipe_smartrx:
            cur.execute("""
                SELECT table_name FROM information_schema.tables
                WHERE table_schema = 'smartrx' AND table_type = 'BASE TABLE'
            """)
            smartrx_existing = {row[0] for row in cur.fetchall()}
            smartrx_operational = ("patient_allergy", "alert_override", "evaluation_log", "hospital_formulary")
            smartrx_to_truncate = [t for t in smartrx_operational if t in smartrx_existing]
            if smartrx_to_truncate:
                quoted_srx = ", ".join(f'smartrx."{t}"' for t in smartrx_to_truncate)
                cur.execute(f"TRUNCATE TABLE {quoted_srx} RESTART IDENTITY CASCADE")
                wiped_tables.extend(f"smartrx.{t}" for t in smartrx_to_truncate)
            if "antibiotic_policy" in smartrx_existing:
                cur.execute("DELETE FROM smartrx.antibiotic_policy WHERE hospital_id IS NOT NULL")
                wiped_tables.append("smartrx.antibiotic_policy(hospital)")

        # 3. Delete sessions of non-admin users first (FK sessions_user_id_fkey), then non-admin users
        should_wipe_users = wipe_all or (
            any(WIPE_SUBMODULE_TABLES[s].get("wipe_non_admin_users") for s in valid_subs)
            if use_submodules
            else any(WIPE_DEPARTMENT_TABLES[d].get("wipe_non_admin_users") for d in selected_depts)
        )
        if should_wipe_users:
            non_admin_where = """
                COALESCE(user_type, '') != 'admin'
                AND LOWER(COALESCE(username, '')) != 'admin'
                AND COALESCE(role_key, '') != 'ROLE_ADMIN'
                AND COALESCE(access_role, '') != 'owner'
            """
            cur.execute(
                f"DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE {non_admin_where})"
            )
            cur.execute(f"DELETE FROM users WHERE {non_admin_where}")

        conn.commit()

    return jsonify({
        "success": True,
        "admin_only": True,
        "departments": selected_depts,
        "wipe_all": wipe_all,
        "wiped_count": len(wiped_tables),
        "wiped_tables": wiped_tables,
    })


# --- 16. Permission Requests & Approval Workflow ---
from modules.admin.permission_requests import register_permission_request_routes  # noqa: E402
register_permission_request_routes(admin_bp)

@admin_bp.post("/api/admin/export-data")
@admin_access_required
def admin_export_data():
    """
    Exports operational data filtered by selected departments (`departments`)
    and optional date range (`from_date`, `to_date` in YYYY-MM-DD).
    """
    from datetime import date, datetime, timedelta
    from decimal import Decimal

    payload = request.get_json(silent=True) or {}
    requested_depts = payload.get("departments")
    export_all = (
        not requested_depts
        or not isinstance(requested_depts, list)
        or "all" in requested_depts
        or set(requested_depts) >= set(WIPE_DEPARTMENT_TABLES.keys())
    )
    selected_depts = (
        list(WIPE_DEPARTMENT_TABLES.keys())
        if export_all
        else [d for d in requested_depts if d in WIPE_DEPARTMENT_TABLES]
    )
    if not selected_depts:
        return jsonify({"success": False, "error": "Select at least one department to export."}), 400

    from_date_str = str(payload.get("from_date") or "").strip()
    to_date_str = str(payload.get("to_date") or "").strip()
    from_dt = None
    to_dt_excl = None
    try:
        if from_date_str:
            from_dt = datetime.strptime(from_date_str, "%Y-%m-%d")
        if to_date_str:
            to_dt_excl = datetime.strptime(to_date_str, "%Y-%m-%d") + timedelta(days=1)
    except ValueError:
        return jsonify({"success": False, "error": "Invalid date format. Use YYYY-MM-DD."}), 400

    def _serialize(val):
        if val is None or isinstance(val, (str, int, float, bool)):
            return val
        if isinstance(val, (datetime, date)):
            return val.isoformat()
        if isinstance(val, Decimal):
            return float(val)
        return str(val)

    date_col_priority = (
        "created_at", "recorded_at", "timestamp", "visit_date",
        "admission_date", "invoice_date", "updated_at", "date",
    )

    exported_data = {}
    record_counts = {}
    total_records = 0

    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("""
            SELECT table_schema, table_name, column_name
            FROM information_schema.columns
            WHERE table_schema IN ('public', 'smartrx')
        """)
        table_cols = {}
        for schema_name, tbl_name, col_name in cur.fetchall():
            table_cols.setdefault((schema_name, tbl_name), []).append(col_name)

        targets = []
        for d in selected_depts:
            for tbl in WIPE_DEPARTMENT_TABLES[d].get("tables", []):
                if ("public", tbl) in table_cols and ("public", tbl) not in targets:
                    targets.append(("public", tbl))
            if WIPE_DEPARTMENT_TABLES[d].get("wipe_smartrx"):
                for stbl in ("patient_allergy", "alert_override", "evaluation_log", "hospital_formulary", "antibiotic_policy"):
                    if ("smartrx", stbl) in table_cols and ("smartrx", stbl) not in targets:
                        targets.append(("smartrx", stbl))

        for schema_name, tbl_name in targets:
            cols = table_cols.get((schema_name, tbl_name), [])
            safe_cols = [c for c in cols if c != "password_hash"]
            if not safe_cols:
                continue

            date_col = next((dc for dc in date_col_priority if dc in cols), None)
            where_clauses = []
            params = []
            if date_col and from_dt is not None:
                where_clauses.append(f'"{date_col}" >= %s')
                params.append(from_dt)
            if date_col and to_dt_excl is not None:
                where_clauses.append(f'"{date_col}" < %s')
                params.append(to_dt_excl)

            col_sql = ", ".join(f'"{c}"' for c in safe_cols)
            where_sql = f" WHERE {' AND '.join(where_clauses)}" if where_clauses else ""
            order_sql = f' ORDER BY "{date_col}" DESC' if date_col else ""
            sql = f'SELECT {col_sql} FROM "{schema_name}"."{tbl_name}"{where_sql}{order_sql} LIMIT 5000'
            cur.execute(sql, tuple(params))
            rows = cur.fetchall()
            key_name = tbl_name if schema_name == "public" else f"{schema_name}.{tbl_name}"
            serialized_rows = [
                {safe_cols[i]: _serialize(row[i]) for i in range(len(safe_cols))}
                for row in rows
            ]
            exported_data[key_name] = serialized_rows
            record_counts[key_name] = len(serialized_rows)
            total_records += len(serialized_rows)

    log_audit_event("export", "admin_data", "hospital", {
        "departments": selected_depts,
        "from_date": from_date_str or None,
        "to_date": to_date_str or None,
        "total_records": total_records,
    })

    return jsonify({
        "success": True,
        "exported_at": datetime.utcnow().isoformat() + "Z",
        "departments": selected_depts,
        "from_date": from_date_str or None,
        "to_date": to_date_str or None,
        "tables_exported": len(exported_data),
        "total_records": total_records,
        "record_counts": record_counts,
        "data": exported_data,
    })

