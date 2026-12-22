"""Stage 3: Server-side, tenant-isolated patient context assembly for SmartRx AI Review.

Guarantees:
- Every clinical item carries source_table, source_record_id, timestamp, verification_status, and
  state in {confirmed, suspected, historical, denied, conflicting, unknown}.
- Conflicts between sources (e.g. allergy recorded differently in two tables) are surfaced as
  state='conflicting' with both records preserved, never silently resolved.
- Missing data is marked state='unknown', never invented.
- Quote-verified extraction drops any extracted item whose quote is not verbatim in source text.
- Identifiers (name, uhid, phone, email) are stripped before passing context to the model.
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from typing import Any

VALID_STATES = ("confirmed", "suspected", "historical", "denied", "conflicting", "unknown")
PII_KEYS = {"name", "full_name", "first_name", "last_name", "uhid", "umr", "mrn", "phone", "mobile", "email", "address"}


def _norm(text: str | None) -> str:
    return " ".join(str(text or "").lower().split())


def _item(
    value: Any,
    *,
    source_table: str,
    source_record_id: Any = None,
    timestamp: Any = None,
    verification_status: str = "unverified",
    state: str = "unknown",
) -> dict[str, Any]:
    if state not in VALID_STATES:
        raise ValueError(f"Invalid context item state: {state}")
    return {
        "value": value,
        "source_table": source_table,
        "source_record_id": str(source_record_id) if source_record_id is not None else None,
        "timestamp": str(timestamp) if timestamp is not None else None,
        "verification_status": verification_status,
        "state": state,
    }


def detect_allergy_conflicts(items: list[dict[str, Any]]) -> tuple[str, list[dict[str, Any]]]:
    """Detect conflicts across allergy records from multiple sources."""
    if not items:
        return "unknown", []
    norm_vals = {_norm(it.get("value")) for it in items if _norm(it.get("value"))}
    has_denied = any(it.get("state") == "denied" or _norm(it.get("value")) in ("none", "nka", "no known allergies", "nkda") for it in items)
    has_positive = any(
        _norm(it.get("value")) not in ("", "none", "nka", "no known allergies", "nkda")
        and it.get("state") != "denied"
        for it in items
    )
    if (has_denied and has_positive) or len(norm_vals) > 1 and has_denied:
        flagged = [{**it, "state": "conflicting"} for it in items]
        return "conflicting", flagged
    if any(it.get("state") == "confirmed" for it in items):
        return "confirmed", items
    return items[0].get("state", "unknown"), items


def verify_extracted_quotes(extracted: list[dict[str, Any]], source_text: str) -> list[dict[str, Any]]:
    """Keep only extracted items whose quoted passage exists verbatim (whitespace-normalized) in source_text."""
    norm_src = _norm(source_text)
    if not norm_src:
        return []
    kept: list[dict[str, Any]] = []
    for row in extracted or []:
        quote = _norm(row.get("quote"))
        if quote and quote in norm_src:
            kept.append(row)
    return kept


def minimise_for_model(snapshot: dict[str, Any]) -> dict[str, Any]:
    """Strip PII fields (name, UHID, phone, email) recursively before sending context to an LLM."""
    def _clean(obj: Any) -> Any:
        if isinstance(obj, dict):
            return {k: _clean(v) for k, v in obj.items() if k.lower() not in PII_KEYS}
        if isinstance(obj, list):
            return [_clean(v) for v in obj]
        return obj

    return _clean(snapshot)


ACTIVE_MED_DAYS = 30


def _rows(cur, conn, sql, params):
    """A read that may fail (table missing, permissions) must not break the review: that domain is then simply unknown."""
    try:
        cur.execute(sql, params)
        return cur.fetchall()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        return []


def _domain(items):
    return {"state": "confirmed" if any(i["state"] == "confirmed" for i in items) else ("historical" if items else "unknown"), "items": items}


def _load_records(cur, conn, hospital_id, patient_id, allergy_records):
    """Everything on file for this patient in this hospital, each item with its source table, record id, date and state.
    The patient must belong to the hospital first: a patient id from another hospital yields nothing."""
    allergy_items = list(allergy_records)
    empty = {"state": "unknown", "items": []}
    out = {"allergy_items": allergy_items, "vitals": dict(empty), "labs": dict(empty), "medications": dict(empty),
           "diagnoses": dict(empty), "history": dict(empty)}
    if not _rows(cur, conn, "SELECT 1 FROM patients WHERE patient_id = %s AND hospital_id = %s", (str(patient_id), hospital_id)):
        return out
    for pid, allergies in _rows(cur, conn, "SELECT patient_id, allergies FROM patients WHERE patient_id = %s AND hospital_id = %s", (str(patient_id), hospital_id)):
        if allergies and str(allergies).strip():
            allergy_items.append(_item(str(allergies).strip(), source_table="patients", source_record_id=pid, verification_status="recorded",
                                       state="denied" if _norm(allergies) in ("none", "nka", "nkda", "no known allergies", "nil") else "suspected"))
    history = []
    for hid, allergies, diseases, chronic, surgeries, family, updated in _rows(
            cur, conn, """SELECT id, allergies, existing_diseases, chronic_conditions, previous_surgeries, family_history, COALESCE(updated_at, created_at)
                          FROM medical_history WHERE patient_id = %s ORDER BY id DESC LIMIT 1""", (str(patient_id),)):
        if allergies and str(allergies).strip():
            allergy_items.append(_item(str(allergies).strip(), source_table="medical_history", source_record_id=hid, timestamp=updated, verification_status="recorded",
                                       state="denied" if _norm(allergies) in ("none", "nka", "nkda", "no known allergies", "nil") else "suspected"))
        for label, text in (("Existing diseases", diseases), ("Chronic conditions", chronic), ("Previous surgeries", surgeries), ("Family history", family)):
            if text and str(text).strip():
                history.append(_item(f"{label}: {str(text).strip()[:300]}", source_table="medical_history", source_record_id=hid, timestamp=updated,
                                     verification_status="recorded", state="historical"))
    out["history"] = _domain(history)
    out["diagnoses"] = _domain([
        _item(name, source_table="diagnosis_records", source_record_id=did, timestamp=created, verification_status="recorded", state="confirmed")
        for did, name, created in _rows(cur, conn, "SELECT id, diagnosis_name, created_at FROM diagnosis_records WHERE patient_id = %s ORDER BY created_at DESC LIMIT 10", (str(patient_id),))])
    vitals = []
    for row in _rows(cur, conn, """SELECT id, bp, pulse, temperature, spo2, respiratory_rate, weight, blood_glucose, created_at
                                   FROM patient_vitals WHERE patient_id = %s ORDER BY created_at DESC LIMIT 1""", (str(patient_id),)):
        vid, created = row[0], row[-1]
        for label, value in zip(("BP", "Pulse", "Temperature", "SpO2", "Respiratory rate", "Weight", "Blood glucose"), row[1:-1]):
            if value not in (None, ""):
                vitals.append(_item(f"{label}: {value}", source_table="patient_vitals", source_record_id=vid, timestamp=created, verification_status="recorded", state="confirmed"))
    out["vitals"] = _domain(vitals)
    out["labs"] = _domain([
        _item(f"{name}: {value} {unit or ''}".strip() + (f" ({flag})" if flag else ""), source_table="icu_lab_results", source_record_id=lid, timestamp=created,
              verification_status="recorded", state="confirmed")
        for lid, name, value, unit, flag, created in _rows(cur, conn, """SELECT id, test_name, value, unit, flag, created_at FROM icu_lab_results
                                                                       WHERE patient_id = %s ORDER BY created_at DESC LIMIT 30""", (str(patient_id),))])
    meds = []
    for rid, medicines_json, created in _rows(cur, conn, """SELECT id, medicines_json, created_at FROM pharmacy_prescriptions
                                                           WHERE patient_id = %s AND hospital_id = %s ORDER BY created_at DESC LIMIT 10""", (str(patient_id), hospital_id)):
        try:
            listed = json.loads(medicines_json or "[]")
        except (TypeError, ValueError):
            listed = []
        recent = bool(created) and (datetime.now(timezone.utc) - (created if created.tzinfo else created.replace(tzinfo=timezone.utc))).days <= ACTIVE_MED_DAYS
        for m in listed if isinstance(listed, list) else []:
            name = m.get("name") or m.get("medicine_name") if isinstance(m, dict) else None
            if name:
                meds.append(_item(str(name)[:120], source_table="pharmacy_prescriptions", source_record_id=rid, timestamp=created,
                                  verification_status="dispensed record", state="confirmed" if recent else "historical"))
    out["medications"] = _domain(meds)
    return out


def _clip(value, n):
    return " ".join(str(value or "").split())[:n]


def merge_screen_records(snapshot, screen):
    """Lab results and radiology reports the doctor's screen holds (those stores live in the browser's synced data, not in this database).
    They are added to the snapshot labelled with that source, size-limited, and never as anything the server verified. Returns the snapshot."""
    if not snapshot or not isinstance(screen, dict):
        return snapshot
    labs, rads = [], []
    for row in (screen.get("labs") or [])[:20]:
        if not isinstance(row, dict) or not _clip(row.get("name"), 60) or not _clip(row.get("value"), 40):
            continue
        text = f"{_clip(row['name'], 60)}: {_clip(row['value'], 40)}" + (f" {_clip(row.get('unit'), 20)}" if row.get("unit") else "")
        text += f" ({_clip(row['flag'], 10)})" if row.get("flag") else ""
        text += f" [ref {_clip(row['range'], 30)}]" if row.get("range") else ""
        labs.append(_item(text, source_table="lab_module_on_screen", timestamp=_clip(row.get("date"), 10) or None,
                          verification_status="shown on the doctor's screen from the lab module", state="confirmed"))
    for row in (screen.get("radiology") or [])[:5]:
        if not isinstance(row, dict) or not _clip(row.get("impression"), 400):
            continue
        final = row.get("final") is True
        rads.append(_item(f"{_clip(row.get('study'), 80) or 'Study'}: {_clip(row['impression'], 400)}" + ("" if final else " (report not final)"),
                          source_table="radiology_module_on_screen", timestamp=_clip(row.get("date"), 10) or None,
                          verification_status="shown on the doctor's screen from the radiology module", state="confirmed" if final else "suspected"))
    for key, new in (("labs", labs), ("radiology", rads)):
        if new:
            items = list(snapshot.get(key, {}).get("items") or []) + new
            snapshot[key] = _domain(items)
    if rads:
        snapshot["radiology"].pop("note", None)
    snapshot["context_sha256"] = snapshot_hash(snapshot)
    return snapshot


def records_block(snapshot, per_domain=8):
    """The snapshot as lines for the model: values, dates, state and where each came from. Names and identifiers are already absent."""
    lines = []
    for key, label in (("allergies", "Allergy records"), ("history", "History on file"), ("diagnoses", "Earlier diagnoses"), ("vitals", "Latest vitals"),
                       ("labs", "Recent lab results"), ("medications", "Medicines dispensed before"), ("radiology", "Radiology")):
        domain = snapshot.get(key) or {}
        items = domain.get("items") or []
        if not items:
            lines.append(f"{label}: none on file (unknown)")
            continue
        lines.append(f"{label} [{domain.get('state', 'unknown')}]:")
        for it in items[:per_domain]:
            lines.append(f"- {it['value']} ({it['state']}; {it['source_table']}#{it['source_record_id']}; {str(it.get('timestamp') or 'undated')[:10]})")
    return "\n".join(lines)


def snapshot_hash(snapshot: dict[str, Any]) -> str:
    canonical = json.dumps(minimise_for_model(snapshot), sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def assemble_patient_context(
    conn,
    *,
    hospital_id: int,
    patient_id: str,
    encounter_id: str | None = None,
    additional_allergies: list[dict[str, Any]] | None = None,
    transcript_text: str = "",
    extracted_from_transcript: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build a tenant-scoped immutable context snapshot without inventing missing fields."""
    if not hospital_id:
        raise ValueError("hospital_id is required for tenant-isolated context assembly.")
    cur = conn.cursor()

    allergy_records: list[dict[str, Any]] = []
    try:
        cur.execute(
            """
            SELECT id, allergen_text, status, created_at
            FROM smartrx.patient_allergy
            WHERE hospital_id = %s AND patient_id = %s AND status = 'active'
            ORDER BY created_at DESC
            """,
            (hospital_id, patient_id),
        )
        for aid, allergen, status, created_at in cur.fetchall():
            st = "confirmed" if str(status or "").lower() in ("active", "confirmed", "approved") else "suspected"
            allergy_records.append(
                _item(
                    allergen,
                    source_table="smartrx.patient_allergy",
                    source_record_id=aid,
                    timestamp=created_at,
                    verification_status=str(status or "unverified"),
                    state=st,
                )
            )
    except Exception:
        conn.rollback()

    for extra in additional_allergies or []:
        allergy_records.append(
            _item(
                extra.get("value"),
                source_table=extra.get("source_table", "client_input"),
                source_record_id=extra.get("source_record_id"),
                timestamp=extra.get("timestamp"),
                verification_status=extra.get("verification_status", "unverified"),
                state=extra.get("state", "suspected"),
            )
        )

    verified_extractions = verify_extracted_quotes(extracted_from_transcript or [], transcript_text)

    domains = _load_records(cur, conn, hospital_id, patient_id, allergy_records)
    allergy_state2, allergies2 = detect_allergy_conflicts(domains.pop("allergy_items"))
    snapshot = {
        "hospital_id": hospital_id,
        "patient_id": patient_id,
        "encounter_id": encounter_id,
        "allergies": {"state": allergy_state2, "items": allergies2},
        "vitals": domains["vitals"],
        "labs": domains["labs"],
        "radiology": {"state": "unknown", "items": [], "note": "No structured radiology store is connected to SmartRx."},
        "medications": domains["medications"],
        "diagnoses": domains["diagnoses"],
        "history": domains["history"],
        "transcript_extractions": verified_extractions,
    }
    snapshot["context_sha256"] = snapshot_hash(snapshot)
    return snapshot


def invalidate_stale_sessions(
    conn,
    *,
    hospital_id: int,
    patient_id: str,
    encounter_id: str | None,
    new_hash: str,
) -> int:
    """Mark current ai_review_session rows stale when their context_sha256 differs from new_hash."""
    cur = conn.cursor()
    if encounter_id is None:
        cur.execute(
            """
            UPDATE smartrx.ai_review_session
            SET status = 'stale'
            WHERE hospital_id = %s AND patient_id = %s AND encounter_id IS NULL
              AND status = 'current' AND context_sha256 <> %s
            """,
            (hospital_id, patient_id, new_hash),
        )
    else:
        cur.execute(
            """
            UPDATE smartrx.ai_review_session
            SET status = 'stale'
            WHERE hospital_id = %s AND patient_id = %s AND encounter_id = %s
              AND status = 'current' AND context_sha256 <> %s
            """,
            (hospital_id, patient_id, encounter_id, new_hash),
        )
    updated = cur.rowcount
    conn.commit()
    return updated
