"""Real audit trail read API -- the write side (log_audit_event, called from
~74% of this backend's write routes) has existed for a while; this was the
missing read side, previously living oddly under modules/hr/routes.py."""
from flask import Blueprint, request, jsonify

from shared.audit import log_audit_event
from shared.session_auth import require_session, require_permissions
from shared.responses import rows_to_dicts
from shared.hospital import current_hospital_id
from utils.database import get_audit_logs

audit_bp = Blueprint("audit", __name__)


@audit_bp.get("/api/audit/logs")
@require_permissions("audit.read")
def audit_logs_list():
    module_name = (request.args.get("module") or "").strip() or None
    action = (request.args.get("action") or "").strip() or None
    actor = (request.args.get("actor") or "").strip() or None
    search = (request.args.get("search") or "").strip() or None
    date_from = (request.args.get("from") or "").strip() or None
    date_to = (request.args.get("to") or "").strip() or None
    limit = max(1, min(request.args.get("limit", default=50, type=int) or 50, 200))
    offset = max(0, request.args.get("offset", default=0, type=int) or 0)
    rows, total = get_audit_logs(
        module_name=module_name,
        limit=limit,
        offset=offset,
        hospital_id=current_hospital_id(),
        action=action,
        actor=actor,
        search=search,
        date_from=date_from,
        date_to=date_to,
    )
    items = rows_to_dicts(rows)
    for item in items:
        ca = item.get("created_at")
        if hasattr(ca, "isoformat"):
            item["created_at"] = ca.isoformat() + ("Z" if ca.tzinfo is None else "")
    return jsonify({"items": items, "logs": items, "total": total, "limit": limit, "offset": offset})


@audit_bp.post("/api/audit/logs")
@require_session
def audit_logs_create():
    payload = request.get_json(silent=True) or {}
    action = str(payload.get("action") or "event").strip()[:120]
    module_name = str(payload.get("module") or "system").strip()[:120]
    entity_key = payload.get("entityId") or payload.get("entity_key")
    details = {
        k: v
        for k, v in payload.items()
        if k not in ("action", "module", "entityId", "entity_key")
    }
    log_audit_event(action, module_name, str(entity_key) if entity_key is not None else None, details)
    return jsonify({"success": True}), 201
