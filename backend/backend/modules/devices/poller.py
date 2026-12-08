"""Shared ingestion pipeline and background REST-pull poller for registered devices."""
import json
import threading
import time
import urllib.request

from shared.audit import log_audit_event
from utils.database import add_manual_patient_vital, get_patient

from modules.devices.normalizers import normalize_vitals_payload
from modules.devices.store import (
    list_pull_devices_due,
    mark_device_health,
    record_dead_letter,
    record_device_reading,
)


def ingest_normalized_reading(
    *,
    device: dict,
    reading_type: str,
    raw_payload: str,
    normalized: dict,
    ext_id: str,
    alerts: list[dict],
) -> dict:
    """Persist reading idempotently, attach vitals to patient chart if mapped, and update device health."""
    hospital_id = device["hospital_id"]
    patient_id = (normalized.get("patient_id") or device.get("mapped_patient_id") or "").strip() or None

    inserted, log_id = record_device_reading(
        hospital_id=hospital_id,
        device_id=device["id"],
        external_reading_id=ext_id,
        reading_type=reading_type,
        patient_id=patient_id,
        raw_payload=raw_payload,
        normalized=normalized,
        alerts=alerts,
    )

    vital_id = None
    if inserted and patient_id:
        has_vitals = any(
            normalized.get(k) is not None
            for k in ("bp", "pulse", "temperature", "spo2", "respiratory_rate", "weight")
        )
        if has_vitals and get_patient(patient_id, hospital_id=hospital_id):
            vital_id = add_manual_patient_vital(
                {
                    "patient_id": patient_id,
                    "bp": normalized.get("bp"),
                    "pulse": normalized.get("pulse"),
                    "temperature": normalized.get("temperature"),
                    "spo2": normalized.get("spo2"),
                    "respiratory_rate": normalized.get("respiratory_rate"),
                    "weight": normalized.get("weight"),
                    "notes": normalized.get("notes") or f"Auto-fetched from {device['device_name']} ({reading_type})",
                    "recorded_by": f"Device: {device['device_name']}",
                }
            )

    mark_device_health(device["id"], "online", None)

    if inserted:
        try:
            log_audit_event(
                "device_ingest",
                "device_readings_log",
                str(log_id or ext_id),
                {
                    "device_id": device["id"],
                    "device_name": device["device_name"],
                    "patient_id": patient_id,
                    "vital_id": vital_id,
                    "alerts_count": len(alerts),
                },
                hospital_id=hospital_id,
            )
        except Exception:
            pass

    return {
        "inserted": inserted,
        "duplicate": not inserted,
        "reading_log_id": log_id,
        "vital_id": vital_id,
        "patient_id": patient_id,
        "alerts": alerts,
    }


def poll_device(device: dict) -> dict:
    """Fetch JSON readings from a pull-configured device endpoint and ingest them."""
    url = (device.get("endpoint_url") or "").strip()
    if not url:
        raise ValueError("Device has no endpoint_url configured")

    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "HospAI-DevicePoller/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw_text = resp.read().decode("utf-8", errors="replace")
        data = json.loads(raw_text)
    except Exception as exc:
        err_msg = f"Poll failed: {exc}"
        mark_device_health(device["id"], "degraded", err_msg[:500])
        record_dead_letter(
            hospital_id=device["hospital_id"],
            device_id=device["id"],
            protocol=device.get("protocol") or "rest_pull",
            raw_payload="",
            error_reason=err_msg,
        )
        raise

    items = data.get("readings") if isinstance(data, dict) and isinstance(data.get("readings"), list) else [data]
    results = []
    for item in items:
        raw_item = json.dumps(item) if isinstance(item, dict) else str(item)
        try:
            normalized, ext_id, alerts = normalize_vitals_payload(
                item, default_patient_id=device.get("mapped_patient_id")
            )
            res = ingest_normalized_reading(
                device=device,
                reading_type="rest_pull_vitals",
                raw_payload=raw_item,
                normalized=normalized,
                ext_id=ext_id,
                alerts=alerts,
            )
            results.append(res)
        except Exception as exc:
            record_dead_letter(
                hospital_id=device["hospital_id"],
                device_id=device["id"],
                protocol=device.get("protocol") or "rest_pull",
                raw_payload=raw_item,
                error_reason=str(exc),
            )
            mark_device_health(device["id"], "degraded", str(exc)[:500])
    return {"polled": len(items), "ingested": sum(1 for r in results if r["inserted"]), "results": results}


_poller_started = False
_poller_lock = threading.Lock()


def start_device_poller() -> None:
    """Start the background REST-pull device poller thread once."""
    global _poller_started
    with _poller_lock:
        if _poller_started:
            return
        _poller_started = True

    last_polled: dict[int, float] = {}

    def _loop() -> None:
        while True:
            try:
                now = time.time()
                for dev in list_pull_devices_due():
                    interval = max(5, int(dev.get("poll_interval_sec") or 30))
                    if now - last_polled.get(dev["id"], 0.0) < interval:
                        continue
                    last_polled[dev["id"]] = now
                    try:
                        poll_device(dev)
                    except Exception:
                        pass
            except Exception:
                pass
            time.sleep(5)

    t = threading.Thread(target=_loop, name="hospai-device-poller", daemon=True)
    t.start()
