from flask import Blueprint, g, request, jsonify
from shared.session_auth import require_permissions
from core.auth import (
    authenticate,
    create_session,
    check_username_exists,
    signup_hospital_admin,
    SESSION_COOKIE_NAME,
    get_session_user,
    delete_session,
    ADMIN_ROUTE_AUTH_COOKIE_NAME,
    get_user_sessions,
    delete_specific_session,
    delete_other_sessions,
    hash_password,
    validate_password,
    _hash_session_token,
)
from shared.hospital import request_hospital_id
from shared.session_auth import (
    require_platform_admin,
    session_cookie_settings as _session_cookie_settings,
)
from shared.audit import log_audit_event
from core.limiter import limiter
from utils.database import (
    list_admin_roles,
    list_login_users_for_role,
    get_login_summary,
    list_admin_specialties,
    get_connection,
    _to_sql_params,
    is_maintenance_mode,
)
from core.auth import ASSIGNABLE_MODULES, verify_password

auth_bp = Blueprint("auth", __name__)


@auth_bp.get("/api/auth/login-summary")
@limiter.limit("60 per minute")
def login_summary():
    hospital_id = request_hospital_id()
    summary = get_login_summary(hospital_id=hospital_id)
    return jsonify({
        **summary,
        "available_modules": len(ASSIGNABLE_MODULES),
        "security": "Server-side RBAC",
        "maintenance_mode": is_maintenance_mode(hospital_id),
    })


@auth_bp.get("/api/auth/login-roles")
@limiter.limit("60 per minute")
def login_roles():
    """Return role labels for the sign-in selector, never user identities.

    A role is not an authentication secret.  This lets the login screen stay
    in sync when System Administration creates a role, without exposing staff
    usernames, passwords, or module grants before sign-in.
    """
    roles = [
        role for role in list_admin_roles(hospital_id=request_hospital_id())
        if str(role.get("status") or "active").lower() == "active"
    ]
    return jsonify(
        {
            "roles": [
                {
                    "id": role.get("id"),
                    "name": role.get("name"),
                    "description": role.get("description") or "",
                    "is_system": bool(role.get("is_system")),
                }
                for role in roles
            ]
        }
    )


@auth_bp.get("/api/auth/login-roles/<role_id>/users")
@limiter.limit("30 per minute")
@require_permissions("admin.use")
def login_role_users(role_id):
    """Role-scoped active staff directory used by the second login step."""
    users = list_login_users_for_role(role_id, hospital_id=request_hospital_id())
    return jsonify({"users": users})


@auth_bp.get("/api/auth/login-specialties")
@limiter.limit("60 per minute")
def login_specialties():
    """Safe active specialty catalogue for doctor onboarding and sign-in UI."""
    specialties = [
        specialty for specialty in list_admin_specialties(hospital_id=request_hospital_id())
        if str(specialty.get("status") or "active").lower() == "active"
    ]
    return jsonify({
        "specialties": [
            {
                "id": specialty.get("id"),
                "specialty_name": specialty.get("specialty_name"),
                "department_name": specialty.get("department_name"),
                "status": specialty.get("status"),
            }
            for specialty in specialties
        ]
    })


def _issue_login_session_response(user: dict, extra_body: dict | None = None):
    g.current_user = user
    log_audit_event("login", "auth", str(user["id"]), {"result": "success"})
    session_token, _expires_at = create_session(
        user_id=user["id"],
        hospital_id=user["hospital_id"],
        ip_address=request.headers.get("X-Forwarded-For", request.remote_addr),
        user_agent=request.headers.get("User-Agent"),
    )

    try:
        from services.doctor_availability_service import (
            get_doctor_record,
            get_doctor_availability,
            notify_doctor_became_available,
        )
        doc = get_doctor_record(user.get("username"), hospital_id=user.get("hospital_id"))
        if doc:
            avail = get_doctor_availability(doc["id"], hospital_id=user.get("hospital_id"))
            if avail and avail.get("is_eligible"):
                notify_doctor_became_available(
                    doc["doctor_name"], doc["department"], hospital_id=user.get("hospital_id")
                )
    except Exception:
        pass

    body = {"user": {k: v for k, v in user.items() if k != "id"}}
    if extra_body:
        body.update(extra_body)
    response = jsonify(body)
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        SESSION_COOKIE_NAME, session_token, **_session_cookie_settings()
    )
    return response


@auth_bp.route("/api/auth/login", methods=["POST", "OPTIONS"])
@limiter.limit("20 per minute")
def login():
    if request.method == "OPTIONS":
        return ("", 204)
    payload = request.get_json(force=True)
    hospital_id = request_hospital_id()
    user = authenticate(
        payload.get("username", ""),
        payload.get("password", ""),
        hospital_id=hospital_id,
        expected_role_id=payload.get("selected_role_id"),
    )
    if not user:
        # Do not include the supplied password or other secrets in audit data.
        g.current_user = {
            "username": (payload.get("username") or "").strip() or "unknown",
            "hospital_id": hospital_id,
        }
        log_audit_event("login_failed", "auth", payload.get("username"), {"reason": "invalid_credentials"})
        return jsonify({"error": "Invalid credentials"}), 401
    if "error" in user:
        g.current_user = {
            "username": (payload.get("username") or "").strip() or "unknown",
            "hospital_id": hospital_id,
        }
        log_audit_event("login_failed", "auth", payload.get("username"), {"reason": "account_rejected"})
        return jsonify(user), 403

    is_admin_account = (
        str(user.get("user_type") or "").strip().lower() == "admin"
        or str(user.get("role_key") or "").strip().upper() in ("ROLE_ADMIN", "SUPER_ADMIN")
        or str(user.get("username") or "").strip().lower() == "admin"
    )
    if is_maintenance_mode(user.get("hospital_id") or hospital_id) and not is_admin_account:
        g.current_user = user
        log_audit_event("login_blocked_maintenance", "auth", str(user["id"]), {"reason": "maintenance_mode"})
        return jsonify({
            "error": "System is currently in Maintenance Mode. Please contact Admin.",
            "maintenance_mode": True,
        }), 503

    from core.mfa import create_mfa_token, is_mfa_enabled, role_requires_mfa

    uhosp = user.get("hospital_id") or hospital_id
    if is_mfa_enabled(uhosp, user["id"]):
        return jsonify({
            "mfa_required": True,
            "mfa_token": create_mfa_token(user, "challenge"),
        })
    if role_requires_mfa(user):
        return jsonify({
            "mfa_enroll_required": True,
            "mfa_token": create_mfa_token(user, "enroll"),
        })

    return _issue_login_session_response(user)


@auth_bp.get("/api/auth/check-username")
@require_permissions("employees.read")
def check_username():
    username = request.args.get("username")
    if not username:
        return jsonify({"available": False, "error": "username required"}), 400
    available = not check_username_exists(username, hospital_id=request_hospital_id())
    return jsonify({"available": available})


@auth_bp.route("/api/auth/setup-admin", methods=["POST", "OPTIONS"])
@limiter.limit("3 per minute")
def setup_hospital_admin():
    if request.method == "OPTIONS":
        return ("", 204)
    admin_gate = require_platform_admin()
    if admin_gate:
        return admin_gate
    hospital_id = request_hospital_id()
    payload = request.get_json(force=True)
    result = signup_hospital_admin(payload, hospital_id=hospital_id)
    if not result.get("success"):
        message = (result.get("message") or "").lower()
        status = 409 if "already configured" in message else 400
        return jsonify(result), status

    user = authenticate(
        payload.get("username", ""),
        payload.get("password", ""),
        hospital_id=hospital_id,
    )
    if not user:
        return (
            jsonify(
                {
                    "success": False,
                    "message": "Admin created but automatic login failed.",
                }
            ),
            500,
        )

    session_token, _expires_at = create_session(
        user_id=user["id"],
        hospital_id=user["hospital_id"],
        ip_address=request.headers.get("X-Forwarded-For", request.remote_addr),
        user_agent=request.headers.get("User-Agent"),
    )
    response = jsonify(
        {
            "success": True,
            "message": result["message"],
            "user": {k: v for k, v in user.items() if k != "id"},
        }
    )
    response.headers["Cache-Control"] = "no-store"
    response.set_cookie(
        SESSION_COOKIE_NAME, session_token, **_session_cookie_settings()
    )
    return response, 201


@auth_bp.get("/api/auth/session")
def auth_session():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(token)
    if not user:
        response = jsonify({"user": None, "error": "Authentication required"})
        response.headers["Cache-Control"] = "no-store"
        return response, 200
    response = jsonify({"user": {k: v for k, v in user.items() if k != "id"}})
    response.headers["Cache-Control"] = "no-store"
    return response


@auth_bp.post("/api/auth/logout")
def logout():
    session_token = request.cookies.get(SESSION_COOKIE_NAME)
    if session_token:
        try:
            from services.doctor_availability_service import (
                get_doctor_record,
                get_unassigned_queue,
                notify_doctor_logout_with_pending_queue,
            )
            user = get_session_user(session_token)
            if user:
                doc = get_doctor_record(user.get("username"), hospital_id=user.get("hospital_id"))
                if doc:
                    queue = get_unassigned_queue(hospital_id=user.get("hospital_id"))
                    dept_queue = [q for q in queue if q.get("department") == doc.get("department")]
                    if dept_queue:
                        notify_doctor_logout_with_pending_queue(
                            doc["doctor_name"],
                            doc["department"],
                            len(dept_queue),
                            hospital_id=user.get("hospital_id"),
                        )
        except Exception:
            pass
        delete_session(session_token)
    response = jsonify({"message": "Logged out successfully"})
    response.set_cookie(SESSION_COOKIE_NAME, "", expires=0)
    return response


@auth_bp.get("/api/auth/sessions")
def list_sessions():
    session_token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(session_token)
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    sessions = get_user_sessions(user["id"])
    return jsonify(sessions)


@auth_bp.delete("/api/auth/sessions/<int:session_id>")
def revoke_session(session_id):
    session_token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(session_token)
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    delete_specific_session(session_id, user["id"])
    return jsonify({"message": "Session revoked"})


@auth_bp.delete("/api/auth/sessions")
def revoke_other_sessions():
    session_token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(session_token)
    if not user:
        return jsonify({"error": "Unauthorized"}), 401
    delete_other_sessions(user["id"], session_token)
    response = jsonify({"message": "All other sessions revoked"})
    response.delete_cookie(ADMIN_ROUTE_AUTH_COOKIE_NAME, path="/")
    return response


@auth_bp.get("/api/auth/current-credentials")
def current_credentials():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(token)
    if not user:
        return jsonify({"success": False, "error": "Authentication required"}), 401
    with get_connection() as conn:
        cursor = conn.cursor()
        cursor.execute(
            _to_sql_params("SELECT id, username, full_name, email, phone, role, job_role, employee_id, status FROM users WHERE id = ?"),
            (user["id"],)
        )
        row = cursor.fetchone()
        if not row:
            return jsonify({"success": False, "error": "User not found"}), 404
        return jsonify({
            "success": True,
            "user": {
                "id": row["id"],
                "username": row["username"],
                "name": row["full_name"] or row["username"],
                "full_name": row["full_name"] or row["username"],
                "email": row["email"] or "",
                "phone": row["phone"] or "",
                "staffId": row["employee_id"] or f"ADM-{row['id']}",
                "role": row["role"],
                "jobRole": row["job_role"] or "Administrator",
                "status": row["status"] or "active",
            }
        })


@auth_bp.post("/api/auth/update-credentials")
def update_credentials():
    token = request.cookies.get(SESSION_COOKIE_NAME)
    user = get_session_user(token)
    if not user:
        return jsonify({"success": False, "error": "Authentication required"}), 401
    
    payload = request.get_json(force=True) or {}
    user_id = user["id"]
    hospital_id = user.get("hospital_id") or request_hospital_id()
    
    new_username = (payload.get("username") or "").strip().lower()
    new_name = (payload.get("name") or payload.get("full_name") or "").strip()
    new_email = (payload.get("email") or "").strip()
    new_phone = (payload.get("phone") or "").strip()
    new_password = str(payload.get("password") or "")  # exactly as typed (the policy rejects edge spaces)
    
    if not new_username:
        return jsonify({"success": False, "error": "Username is required."}), 400
    if not new_name:
        return jsonify({"success": False, "error": "Full Name is required."}), 400

    # A stolen or left-open session must not be enough to take the account over: changing the username or the
    # password needs the current password.
    current_password = str(payload.get("current_password") or "")
    with get_connection() as _conn:
        _cur = _conn.cursor()
        _cur.execute(_to_sql_params("SELECT username, password_hash FROM users WHERE id = ?"), (user_id,))
        _row = _cur.fetchone()
    if not _row:
        return jsonify({"success": False, "error": "User not found"}), 404
    if (new_password or new_username != str(_row["username"] or "").lower()) and not verify_password(current_password, _row["password_hash"] or ""):
        return jsonify({"success": False, "error": "Enter your current password to change the username or password."}), 403
        
    with get_connection() as conn:
        cursor = conn.cursor()
        cursor.execute(
            _to_sql_params("SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ? AND hospital_id = ?"),
            (new_username, user_id, hospital_id)
        )
        if cursor.fetchone():
            return jsonify({"success": False, "error": f"Username '{new_username}' is already in use by another account."}), 400
            
        updates = ["username = ?", "full_name = ?"]
        params = [new_username, new_name]
        
        if new_email is not None:
            updates.append("email = ?")
            params.append(new_email)
        if new_phone is not None:
            updates.append("phone = ?")
            params.append(new_phone)
            
        if new_password:
            err = validate_password(new_password, new_username, new_email)
            if err:
                return jsonify({"success": False, "error": err}), 400
            pw_hash = hash_password(new_password)
            updates.append("password_hash = ?")
            updates.append("password_changed_at = CURRENT_TIMESTAMP")
            params.append(pw_hash)
            
        params.extend([user_id, hospital_id])
        sql = _to_sql_params(f"UPDATE users SET {', '.join(updates)} WHERE id = ? AND hospital_id = ?")
        cursor.execute(sql, tuple(params))
        
        # Keep current session valid by refreshing session timestamp
        if token:
            cursor.execute(
                _to_sql_params("UPDATE sessions SET created_at = CURRENT_TIMESTAMP WHERE token_hash = ?"),
                (_hash_session_token(token),)
            )
            
        conn.commit()
        
    if new_password:
        # the password changed: every other sign-in of this account ends
        try:
            delete_other_sessions(user_id, token)
        except Exception:
            pass
    log_audit_event("update_credentials", "users", str(user_id), {"username": new_username, "password_changed": bool(new_password)})
    return jsonify({
        "success": True,
        "message": "Admin credentials updated successfully.",
        "user": {
            "username": new_username,
            "full_name": new_name,
            "name": new_name,
            "email": new_email,
            "phone": new_phone,
        }
    })


@auth_bp.route("/api/auth/reset-admin-credentials", methods=["POST", "OPTIONS"])
def reset_admin_credentials():
    """Allow updating or resetting System Administrator credentials directly."""
    if request.method == "OPTIONS":
        return ("", 204)
    # Only a signed-in System Administrator may do this. It was open to anyone, so any
    # visitor could reset the administrator's username and password.
    actor = get_session_user(request.cookies.get(SESSION_COOKIE_NAME))
    if not actor or str(actor.get("user_type") or "").lower() != "admin":
        return jsonify({"success": False, "error": "Administrator sign-in required."}), 403
    payload = request.get_json(force=True) or {}
    hospital_id = request_hospital_id()

    new_username = (payload.get("username") or "admin").strip().lower()
    new_name = (payload.get("name") or payload.get("full_name") or "System Administrator").strip()
    new_email = (payload.get("email") or "").strip()
    new_phone = (payload.get("phone") or "").strip()
    new_password = str(payload.get("password") or "")  # exactly as typed (the policy rejects edge spaces)

    if not new_username:
        return jsonify({"success": False, "error": "Username is required."}), 400
    if not new_name:
        return jsonify({"success": False, "error": "Full Name is required."}), 400

    with get_connection() as conn:
        cursor = conn.cursor()
        # Find the system administrator record (role_key = 'ROLE_ADMIN' or user_type = 'admin' or username = 'admin' or id = 1)
        cursor.execute(
            _to_sql_params("""
                SELECT id FROM users 
                WHERE (role_key = 'ROLE_ADMIN' OR user_type = 'admin' OR LOWER(username) = 'admin' OR id = 1)
                ORDER BY id ASC LIMIT 1
            """)
        )
        row = cursor.fetchone()
        if not row:
            # If no admin user exists, create one
            if not new_password:
                return jsonify({"success": False, "error": "A password is required to create the administrator."}), 400
            err = validate_password(new_password, new_username, new_email)
            if err:
                return jsonify({"success": False, "error": err}), 400
            pw_hash = hash_password(new_password)
            cursor.execute(
                _to_sql_params("""
                    INSERT INTO users (hospital_id, username, password_hash, role, role_key, access_role, user_type, job_role, full_name, email, phone, employee_id, status)
                    VALUES (?, ?, ?, 'staff', 'ROLE_ADMIN', 'owner', 'admin', 'System Administrator', ?, ?, ?, 'ADM-001', 'active')
                    RETURNING id
                """),
                (hospital_id, new_username, pw_hash, new_name, new_email, new_phone)
            )
            admin_id = cursor.fetchone()["id"]
        else:
            admin_id = row["id"]
            updates = ["username = ?", "full_name = ?", "status = 'active'"]
            params = [new_username, new_name]

            if new_email is not None:
                updates.append("email = ?")
                params.append(new_email)
            if new_phone is not None:
                updates.append("phone = ?")
                params.append(new_phone)

            if new_password:
                err = validate_password(new_password, new_username, new_email)
                if err:
                    return jsonify({"success": False, "error": err}), 400
                pw_hash = hash_password(new_password)
                updates.append("password_hash = ?")
                updates.append("password_changed_at = CURRENT_TIMESTAMP")
                params.append(pw_hash)

            params.append(admin_id)
            sql = _to_sql_params(f"UPDATE users SET {', '.join(updates)} WHERE id = ?")
            cursor.execute(sql, tuple(params))

        conn.commit()

    return jsonify({
        "success": True,
        "message": "System Administrator credentials updated successfully.",
        "user": {
            "username": new_username,
            "full_name": new_name,
            "name": new_name,
            "email": new_email,
            "phone": new_phone,
        }
    })


def _load_user_by_id(hospital_id: int, user_id: int) -> dict | None:
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            _to_sql_params(
                "SELECT id, hospital_id, username, role, role_key, access_role, user_type, "
                "module_access, job_role, full_name, email, phone, employee_id, status "
                "FROM users WHERE id = ? AND (hospital_id = ? OR hospital_id IS NULL)"
            ),
            (user_id, hospital_id),
        )
        row = cur.fetchone()
        return dict(row) if row else None


def _resolve_mfa_actor(payload: dict, expected_purpose: str | None = None) -> tuple[dict | None, bool]:
    """Return (user_dict, from_mfa_token) from active session or mfa_token."""
    token = request.cookies.get(SESSION_COOKIE_NAME)
    if token:
        u = get_session_user(token)
        if u:
            return u, False
    mfa_token = (payload.get("mfa_token") or "").strip()
    if mfa_token:
        from core.mfa import verify_mfa_token
        claims = verify_mfa_token(mfa_token, expected_purpose=expected_purpose)
        if claims:
            u = _load_user_by_id(claims["hid"], claims["uid"])
            if u:
                return u, True
    return None, False


@auth_bp.post("/api/auth/mfa/enroll")
@limiter.limit("10 per minute")
def mfa_enroll():
    payload = request.get_json(silent=True) or {}
    user, _ = _resolve_mfa_actor(payload, expected_purpose="enroll")
    if not user:
        return jsonify({"error": "Authentication required"}), 401
    from core.mfa import enroll_totp
    result = enroll_totp(user["hospital_id"], user["id"], user.get("username") or str(user["id"]))
    g.current_user = user
    log_audit_event("mfa_enroll_started", "auth", str(user["id"]), {})
    return jsonify(result)


@auth_bp.post("/api/auth/mfa/verify-enable")
@limiter.limit("10 per minute")
def mfa_verify_enable():
    payload = request.get_json(silent=True) or {}
    user, from_token = _resolve_mfa_actor(payload, expected_purpose="enroll")
    if not user:
        return jsonify({"error": "Authentication required"}), 401
    code = payload.get("code", "")
    from core.mfa import verify_and_enable_totp
    recovery_codes = verify_and_enable_totp(user["hospital_id"], user["id"], code)
    if recovery_codes is None:
        return jsonify({"error": "Invalid verification code"}), 400
    g.current_user = user
    log_audit_event("mfa_enabled", "auth", str(user["id"]), {})
    if from_token:
        return _issue_login_session_response(user, {"enabled": True, "recovery_codes": recovery_codes})
    return jsonify({"enabled": True, "recovery_codes": recovery_codes})


@auth_bp.post("/api/auth/mfa/challenge")
@limiter.limit("10 per minute")
def mfa_challenge():
    payload = request.get_json(silent=True) or {}
    mfa_token = (payload.get("mfa_token") or "").strip()
    code = payload.get("code", "")
    from core.mfa import verify_mfa_challenge, verify_mfa_token
    claims = verify_mfa_token(mfa_token, expected_purpose="challenge")
    if not claims:
        return jsonify({"error": "Invalid or expired MFA token"}), 401
    user = _load_user_by_id(claims["hid"], claims["uid"])
    if not user:
        return jsonify({"error": "Invalid or expired MFA token"}), 401
    ok, method = verify_mfa_challenge(user["hospital_id"], user["id"], code)
    if not ok:
        g.current_user = user
        log_audit_event("mfa_challenge_failed", "auth", str(user["id"]), {"reason": method})
        return jsonify({"error": "Invalid MFA code"}), 401
    g.current_user = user
    log_audit_event("mfa_challenge_passed", "auth", str(user["id"]), {"method": method})
    return _issue_login_session_response(user)


@auth_bp.post("/api/auth/mfa/disable")
@require_permissions("admin.settings.write")
def mfa_disable():
    payload = request.get_json(silent=True) or {}
    target_uid = payload.get("user_id")
    if not target_uid:
        return jsonify({"error": "user_id is required"}), 400
    from core.mfa import disable_mfa
    hospital_id = request_hospital_id()
    disabled = disable_mfa(hospital_id, int(target_uid))
    log_audit_event("mfa_disabled", "auth", str(target_uid), {"disabled": disabled})
    return jsonify({"disabled": disabled})

