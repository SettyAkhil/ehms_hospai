import json

from flask import g, request

from utils.database import add_audit_log
from shared.hospital import current_hospital_id


_SECRET_KEYS = ("password", "passwd", "secret", "token", "pepper", "authorization", "aadhar", "aadhaar")


def redact_secrets(value):
    """Copy of `value` with every password / secret / token field replaced by "[redacted]": the audit trail records
    that a password was changed, never what it was."""
    if isinstance(value, dict):
        return {
            k: ("[redacted]" if any(w in str(k).lower() for w in _SECRET_KEYS) else redact_secrets(v))
            for k, v in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [redact_secrets(v) for v in value]
    return value


def log_audit_event(action, module_name, entity_key=None, payload=None):
    cleaned = redact_secrets(payload)
    user = getattr(g, "current_user", None) or {}
    actor = user.get("username")

    # Enrich every audit record with structured actor & HTTP context so the trail is complete and verifiable.
    enriched = {}
    if isinstance(cleaned, dict):
        enriched.update(cleaned)
    elif cleaned is not None:
        enriched["detail"] = cleaned

    actor_role = user.get("job_role") or user.get("role_key") or user.get("role")
    if actor_role and "actor_role" not in enriched:
        enriched["actor_role"] = actor_role
    if user.get("full_name") and "actor_name" not in enriched:
        enriched["actor_name"] = user.get("full_name")

    try:
        if request:
            enriched.setdefault("http_method", request.method)
            enriched.setdefault("endpoint", request.path)
            ua = (request.headers.get("User-Agent") or "").strip()
            if ua:
                enriched.setdefault("user_agent", ua[:240])
            req_id = getattr(g, "request_id", None)
            if req_id:
                enriched.setdefault("request_id", req_id)
    except RuntimeError:
        pass

    action_l = str(action or "").lower()
    if "status" not in enriched:
        enriched["status"] = (
            "Failed"
            if any(k in action_l for k in ("fail", "error", "denied", "reject"))
            or enriched.get("result") == "failed"
            else "Success"
        )

    try:
        serialized_payload = json.dumps(enriched, separators=(",", ":"), default=str)
    except Exception:
        serialized_payload = str(enriched)

    try:
        hospital_id = current_hospital_id()
    except Exception:
        # Routes that call this before a request context has a current_user
        # (rare -- most callers are already behind @require_permissions)
        # must never fail the underlying action just because audit logging
        # couldn't resolve a tenant.
        hospital_id = user.get("hospital_id")

    ip_addr = None
    try:
        ip_addr = request.headers.get("X-Forwarded-For", request.remote_addr)
    except RuntimeError:
        pass

    add_audit_log(
        {
            "actor_username": actor,
            "action": action,
            "module_name": module_name,
            "entity_key": entity_key,
            "payload": serialized_payload,
            "ip_address": ip_addr,
            "hospital_id": hospital_id,
        }
    )
