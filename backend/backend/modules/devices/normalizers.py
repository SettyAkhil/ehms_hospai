"""Payload normalizers, physiological range validators, and critical-value alerting."""
import hashlib
import json
import re


def _to_float(val) -> float | None:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def _to_int(val) -> int | None:
    f = _to_float(val)
    return int(round(f)) if f is not None else None


def evaluate_vital_alerts(normalized: dict) -> list[dict]:
    """Validate physiological bounds (raises ValueError on impossible values) and return threshold alerts."""
    alerts: list[dict] = []

    pulse = _to_int(normalized.get("pulse"))
    if pulse is not None:
        if pulse < 20 or pulse > 260:
            raise ValueError(f"Out-of-bounds pulse: {pulse}")
        if pulse < 45 or pulse > 130:
            alerts.append({"code": "CRITICAL_PULSE", "severity": "high", "message": f"Abnormal heart rate {pulse} bpm"})

    spo2 = _to_int(normalized.get("spo2"))
    if spo2 is not None:
        if spo2 < 40 or spo2 > 100:
            raise ValueError(f"Out-of-bounds SpO2: {spo2}")
        if spo2 < 90:
            alerts.append({"code": "HYPOXIA_SPO2", "severity": "critical", "message": f"Critical SpO2 {spo2}%"})

    temp = _to_float(normalized.get("temperature"))
    if temp is not None:
        # Normalize Fahrenheit if > 45
        temp_c = (temp - 32.0) * 5.0 / 9.0 if temp > 45.0 else temp
        if temp_c < 28.0 or temp_c > 45.0:
            raise ValueError(f"Out-of-bounds temperature: {temp}")
        if temp_c < 35.0 or temp_c >= 39.5:
            alerts.append({"code": "CRITICAL_TEMP", "severity": "high", "message": f"Critical temperature {temp_c:.1f} °C"})

    rr = _to_int(normalized.get("respiratory_rate"))
    if rr is not None:
        if rr < 4 or rr > 70:
            raise ValueError(f"Out-of-bounds respiratory rate: {rr}")
        if rr < 8 or rr > 30:
            alerts.append({"code": "CRITICAL_RR", "severity": "high", "message": f"Abnormal respiratory rate {rr}/min"})

    bp = str(normalized.get("bp") or "").strip()
    if bp:
        m = re.match(r"^(\d{2,3})\s*/\s*(\d{2,3})$", bp)
        if not m:
            raise ValueError(f"Invalid BP format: {bp}")
        sys_bp, dia_bp = int(m.group(1)), int(m.group(2))
        if sys_bp < 40 or sys_bp > 280 or dia_bp < 20 or dia_bp > 180 or dia_bp >= sys_bp:
            raise ValueError(f"Out-of-bounds BP: {bp}")
        if sys_bp < 85 or sys_bp >= 180:
            alerts.append({"code": "CRITICAL_BP", "severity": "critical", "message": f"Critical blood pressure {sys_bp}/{dia_bp} mmHg"})

    return alerts


def normalize_vitals_payload(payload: dict, default_patient_id: str | None = None) -> tuple[dict, str, list[dict]]:
    """Normalize JSON vitals payload -> (normalized_dict, external_reading_id, alerts)."""
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")

    patient_id = (payload.get("patient_id") or default_patient_id or "").strip() or None
    bp = payload.get("bp")
    if not bp and payload.get("systolic") is not None and payload.get("diastolic") is not None:
        bp = f"{int(payload['systolic'])}/{int(payload['diastolic'])}"

    normalized = {
        "patient_id": patient_id,
        "bp": str(bp).strip() if bp else None,
        "pulse": _to_int(payload.get("pulse") if payload.get("pulse") is not None else payload.get("hr")),
        "temperature": _to_float(payload.get("temperature") if payload.get("temperature") is not None else payload.get("temp")),
        "spo2": _to_int(payload.get("spo2")),
        "respiratory_rate": _to_int(payload.get("respiratory_rate") if payload.get("respiratory_rate") is not None else payload.get("rr")),
        "weight": _to_float(payload.get("weight")),
        "notes": (payload.get("notes") or "").strip() or None,
    }

    has_any = any(normalized[k] is not None for k in ("bp", "pulse", "temperature", "spo2", "respiratory_rate", "weight"))
    if not has_any:
        raise ValueError("At least one vital sign measurement is required")

    alerts = evaluate_vital_alerts(normalized)
    ext_id = str(payload.get("external_reading_id") or payload.get("reading_id") or "").strip()
    if not ext_id:
        ext_id = "vit_" + hashlib.sha256(json.dumps(payload, sort_keys=True).encode("utf-8")).hexdigest()[:24]

    return normalized, ext_id, alerts


def parse_hl7_oru_r01(hl7_text: str, default_patient_id: str | None = None) -> tuple[dict, str, list[dict]]:
    """Parse an HL7 v2 ORU^R01 message into vitals/observations."""
    if not hl7_text or "MSH|" not in hl7_text:
        raise ValueError("Invalid HL7 message: missing MSH segment")

    lines = [ln.strip() for ln in re.split(r"\r\n|\r|\n", hl7_text) if ln.strip()]
    msg_ctrl_id = ""
    patient_id = default_patient_id
    observations: list[dict] = []
    vitals: dict = {"patient_id": patient_id}
    alerts: list[dict] = []

    for line in lines:
        fields = line.split("|")
        seg = fields[0].upper()
        if seg == "MSH" and len(fields) > 9:
            msg_ctrl_id = (fields[9] or "").strip()
        elif seg == "PID" and len(fields) > 3:
            pid_raw = (fields[3] or "").split("^")[0].strip()
            if pid_raw:
                patient_id = pid_raw
                vitals["patient_id"] = patient_id
        elif seg == "OBX" and len(fields) > 5:
            obs_id = (fields[3] or "").lower()
            val = (fields[5] or "").strip()
            unit = fields[6].strip() if len(fields) > 6 else ""
            abnormal = fields[8].strip() if len(fields) > 8 else ""
            observations.append({"id": fields[3], "value": val, "unit": unit, "flag": abnormal})
            if "8867-4" in obs_id or "pulse" in obs_id or "hr" in obs_id:
                vitals["pulse"] = _to_int(val)
            elif "59408-5" in obs_id or "2708-6" in obs_id or "spo2" in obs_id:
                vitals["spo2"] = _to_int(val)
            elif "8310-5" in obs_id or "temp" in obs_id:
                vitals["temperature"] = _to_float(val)
            elif "9279-1" in obs_id or "resp" in obs_id:
                vitals["respiratory_rate"] = _to_int(val)
            elif "bp" in obs_id or "85354-9" in obs_id:
                vitals["bp"] = val
            if abnormal in ("HH", "LL", "AA", "CRITICAL"):
                alerts.append({"code": "HL7_CRITICAL", "severity": "critical", "message": f"HL7 abnormal flag {abnormal} on {fields[3]}={val}"})

    if not observations:
        raise ValueError("HL7 message contains no OBX observation segments")

    alerts.extend(evaluate_vital_alerts(vitals))
    normalized = {**vitals, "observations": observations}
    ext_id = msg_ctrl_id or ("hl7_" + hashlib.sha256(hl7_text.encode("utf-8")).hexdigest()[:24])
    return normalized, ext_id, alerts


def normalize_fhir_bundle(bundle: dict, default_patient_id: str | None = None) -> tuple[dict, str, list[dict]]:
    """Normalize a FHIR R4 Observation or Bundle of Observations."""
    if not isinstance(bundle, dict):
        raise ValueError("FHIR payload must be a JSON object")

    rtype = bundle.get("resourceType")
    if rtype == "Observation":
        obs_list = [bundle]
    elif rtype == "Bundle":
        obs_list = [
            e["resource"]
            for e in (bundle.get("entry") or [])
            if isinstance(e, dict) and isinstance(e.get("resource"), dict) and e["resource"].get("resourceType") == "Observation"
        ]
    else:
        raise ValueError("Expected FHIR resourceType 'Observation' or 'Bundle'")

    if not obs_list:
        raise ValueError("FHIR payload contains no Observation resources")

    vitals: dict = {"patient_id": default_patient_id, "observations": []}
    for obs in obs_list:
        subj = ((obs.get("subject") or {}).get("reference") or "").split("/")[-1].strip()
        if subj and not vitals["patient_id"]:
            vitals["patient_id"] = subj
        codings = ((obs.get("code") or {}).get("coding") or [])
        codes = " ".join(str(c.get("code") or "") + " " + str(c.get("display") or "") for c in codings).lower()
        vq = obs.get("valueQuantity") or {}
        val = vq.get("value")
        vitals["observations"].append({"codes": codes.strip(), "value": val, "unit": vq.get("unit")})
        if "8867-4" in codes or "heart rate" in codes:
            vitals["pulse"] = _to_int(val)
        elif "59408-5" in codes or "2708-6" in codes or "oxygen" in codes:
            vitals["spo2"] = _to_int(val)
        elif "8310-5" in codes or "temperature" in codes:
            vitals["temperature"] = _to_float(val)
        elif "9279-1" in codes or "respiratory" in codes:
            vitals["respiratory_rate"] = _to_int(val)

    alerts = evaluate_vital_alerts(vitals)
    ext_id = str(bundle.get("id") or "").strip()
    if not ext_id:
        ext_id = "fhir_" + hashlib.sha256(json.dumps(bundle, sort_keys=True).encode("utf-8")).hexdigest()[:24]
    return vitals, ext_id, alerts
