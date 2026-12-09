"""Flask routes for device registry management and automated clinical device ingestion."""
import json
from functools import wraps

from flask import Blueprint, g, jsonify, request

from shared.audit import log_audit_event
from shared.hospital import current_hospital_id
from shared.responses import validate_required_fields
from shared.session_auth import require_permissions
from utils.database import set_current_tenant

from modules.devices.normalizers import (
    normalize_fhir_bundle,
    normalize_vitals_payload,
    parse_hl7_oru_r01,
)
from modules.devices.poller import ingest_normalized_reading, poll_device
from modules.devices.store import (
    authenticate_device_token,
    create_device,
    delete_device,
    get_device,
    get_device_raw,
    list_dead_letters,
    list_device_readings,
    list_devices,
    mark_device_health,
    record_dead_letter,
    update_device,
)

devices_bp = Blueprint("devices", __name__)


def require_device_token(view):
    """Authenticate an edge/medical device via X-Device-Token and bind g.device."""
    @wraps(view)
    def wrapper(*args, **kwargs):
        token = request.headers.get("X-Device-Token") or ""
        if not token and (request.headers.get("Authorization") or "").startswith("Bearer "):
            token = request.headers["Authorization"].split(" ", 1)[1].strip()
        device = authenticate_device_token(token)
        if not device:
            return jsonify({"error": "Invalid or disabled device token"}), 401
        g.device = device
        set_current_tenant(device["hospital_id"])
        return view(*args, **kwargs)

    return wrapper


# ── Admin / Staff Device Registry & Monitoring ────────────────────────────────


@devices_bp.get("/api/devices")
@require_permissions("admin.settings.write")
def api_list_devices():
    return jsonify({"devices": list_devices(current_hospital_id())})


@devices_bp.post("/api/devices")
@require_permissions("admin.settings.write")
def api_create_device():
    payload = request.get_json(silent=True) or {}
    err = validate_required_fields(payload, ["device_name", "device_type", "protocol"])
    if err:
        return err
    hospital_id = current_hospital_id()
    device, raw_token = create_device(hospital_id, payload)
    log_audit_event("create", "registered_devices", str(device["id"]), {"device_name": device["device_name"]})
    return jsonify({"device": device, "device_token": raw_token}), 201


@devices_bp.patch("/api/devices/<int:device_id>")
@require_permissions("admin.settings.write")
def api_update_device(device_id: int):
    hospital_id = current_hospital_id()
    if not get_device(device_id, hospital_id):
        return jsonify({"error": "Device not found"}), 404
    payload = request.get_json(silent=True) or {}
    updated = update_device(device_id, hospital_id, payload)
    log_audit_event("update", "registered_devices", str(device_id), {"fields": list(payload.keys())})
    return jsonify({"device": updated})


@devices_bp.delete("/api/devices/<int:device_id>")
@require_permissions("admin.settings.write")
def api_delete_device(device_id: int):
    hospital_id = current_hospital_id()
    if not delete_device(device_id, hospital_id):
        return jsonify({"error": "Device not found"}), 404
    log_audit_event("delete", "registered_devices", str(device_id), {})
    return jsonify({"deleted": True})


@devices_bp.post("/api/devices/<int:device_id>/pull-now")
@require_permissions("admin.settings.write")
def api_pull_device_now(device_id: int):
    hospital_id = current_hospital_id()
    device = get_device_raw(device_id, hospital_id)
    if not device:
        return jsonify({"error": "Device not found"}), 404
    try:
        result = poll_device(device)
        return jsonify({"success": True, **result})
    except Exception as exc:
        return jsonify({"error": str(exc)}), 400


@devices_bp.get("/api/devices/readings")
@require_permissions("admin.settings.write")
def api_list_device_readings():
    limit = request.args.get("limit", default=50, type=int)
    return jsonify({"readings": list_device_readings(current_hospital_id(), limit=limit)})


@devices_bp.get("/api/devices/dead-letter")
@require_permissions("admin.settings.write")
def api_list_dead_letters():
    limit = request.args.get("limit", default=50, type=int)
    return jsonify({"dead_letters": list_dead_letters(current_hospital_id(), limit=limit)})


# ── Device Push Ingestion Endpoints (X-Device-Token) ──────────────────────────


def _handle_ingest(reading_type: str, parser_fn):
    device = g.device
    raw_text = request.get_data(as_text=True) or ""
    try:
        if reading_type == "hl7_oru":
            normalized, ext_id, alerts = parser_fn(raw_text, default_patient_id=device.get("mapped_patient_id"))
        else:
            payload = request.get_json(force=True)
            raw_text = json.dumps(payload)
            normalized, ext_id, alerts = parser_fn(payload, default_patient_id=device.get("mapped_patient_id"))
    except Exception as exc:
        record_dead_letter(
            hospital_id=device["hospital_id"],
            device_id=device["id"],
            protocol=device.get("protocol") or reading_type,
            raw_payload=raw_text,
            error_reason=str(exc),
        )
        mark_device_health(device["id"], "degraded", str(exc)[:500])
        return jsonify({"error": f"Payload quarantined to dead-letter: {exc}"}), 422

    result = ingest_normalized_reading(
        device=device,
        reading_type=reading_type,
        raw_payload=raw_text,
        normalized=normalized,
        ext_id=ext_id,
        alerts=alerts,
    )
    return jsonify({"status": "ok", **result}), (200 if result["duplicate"] else 201)


@devices_bp.post("/api/devices/ingest/vitals")
@require_device_token
def api_ingest_vitals():
    return _handle_ingest("vitals", normalize_vitals_payload)


@devices_bp.post("/api/devices/ingest/hl7")
@require_device_token
def api_ingest_hl7():
    return _handle_ingest("hl7_oru", parse_hl7_oru_r01)


@devices_bp.post("/api/devices/ingest/fhir")
@require_device_token
def api_ingest_fhir():
    return _handle_ingest("fhir_observation", normalize_fhir_bundle)


@devices_bp.post("/api/devices/ingest/dicom-notify")
@require_device_token
def api_ingest_dicom_notify():
    device = g.device
    payload = request.get_json(silent=True) or {}
    study_uid = str(payload.get("study_instance_uid") or payload.get("study_id") or "").strip()
    if not study_uid:
        record_dead_letter(
            hospital_id=device["hospital_id"],
            device_id=device["id"],
            protocol="dicom_notify",
            raw_payload=json.dumps(payload),
            error_reason="Missing study_instance_uid",
        )
        return jsonify({"error": "Missing study_instance_uid"}), 422
    normalized = {
        "patient_id": (payload.get("patient_id") or device.get("mapped_patient_id") or "").strip() or None,
        "study_instance_uid": study_uid,
        "modality": payload.get("modality") or "CT",
        "series_count": payload.get("series_count") or 1,
        "accession_number": payload.get("accession_number"),
    }
    res = ingest_normalized_reading(
        device=device,
        reading_type="dicom_study",
        raw_payload=json.dumps(payload),
        normalized=normalized,
        ext_id=study_uid,
        alerts=[],
    )
    return jsonify({"status": "ok", **res}), (200 if res["duplicate"] else 201)
