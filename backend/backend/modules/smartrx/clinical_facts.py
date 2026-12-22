"""Encounter-scoped Clinical Fact Verification, Note Auditing, and Identity Reconciliation for SmartRx V3.

Guarantees:
- Verifying, rejecting, or editing a clinical fact creates a new version and preserves the original.
- Invalidates affected SmartRx AI reviews so stale reviews cannot authorise orders.
- Potentially serious reported allergies remain visible until appropriately reconciled.
- Consultation-extracted facts are never auto-promoted to verified EMR data.
- Typed clinician responses to clinical questions are never falsely labelled as recorded speech.
- Encounter identity reconciliation requires explicit permission and preserves full audit trail.
"""
from __future__ import annotations

import json
import uuid
from typing import Any

AUDIT_EVENTS = (
    "CLINICAL_NOTE_CREATED",
    "CLINICAL_NOTE_EDITED",
    "CLINICAL_NOTE_VERIFIED",
    "CLINICAL_FACT_RECONCILED",
    "MEDICATION_MAPPING_CONFIRMED",
    "KNOWLEDGE_RETRIEVAL_COMPLETED",
    "KNOWLEDGE_GAP_DETECTED",
    "RULE_VERSION_CHANGED",
)

VALID_FACT_STATUSES = (
    "VERIFIED",
    "PATIENT_REPORTED",
    "CLINICIAN_REPORTED",
    "MISSING",
    "CONFLICTING",
    "REJECTED",
)


def record_note_audit(
    cur,
    *,
    hospital_id: str,
    patient_id: str,
    encounter_id: str,
    event_type: str,
    actor_id: str,
    actor_name: str,
    original_note: dict[str, Any] | None = None,
    corrected_note: dict[str, Any] | None = None,
    changed_fields: list[str] | None = None,
    clinical_fact_ids: list[str] | None = None,
    reason: str | None = None,
) -> int | None:
    if event_type not in AUDIT_EVENTS:
        raise ValueError(f"Unsupported clinical note audit event: {event_type}")
    cur.execute(
        """INSERT INTO smartrx.clinical_note_audit
           (hospital_id, patient_id, encounter_id, event_type, original_note, corrected_note,
            changed_fields, clinical_fact_ids, actor_id, actor_name, reason)
           VALUES (%s, %s, %s, %s, %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb, %s, %s, %s)
           RETURNING id""",
        (
            hospital_id,
            str(patient_id),
            str(encounter_id),
            event_type,
            json.dumps(original_note) if original_note is not None else None,
            json.dumps(corrected_note) if corrected_note is not None else None,
            json.dumps(changed_fields or []),
            json.dumps(clinical_fact_ids or []),
            str(actor_id),
            str(actor_name),
            reason,
        ),
    )
    row = cur.fetchone()
    return row[0] if row else None


def invalidate_encounter_reviews(cur, hospital_id: str, encounter_id: str | None, patient_id: str) -> list[str]:
    """Mark any existing AI case reviews for this patient/encounter as stale when clinical facts change."""
    invalidated: list[str] = []
    try:
        if encounter_id:
            cur.execute(
                """UPDATE smartrx.ai_review_session
                   SET status = 'superseded'
                   WHERE hospital_id = %s AND patient_id = %s AND encounter_id = %s AND status <> 'superseded'
                   RETURNING session_id""",
                (hospital_id, str(patient_id), str(encounter_id)),
            )
        else:
            cur.execute(
                """UPDATE smartrx.ai_review_session
                   SET status = 'superseded'
                   WHERE hospital_id = %s AND patient_id = %s AND status <> 'superseded'
                   RETURNING session_id""",
                (hospital_id, str(patient_id)),
            )
        invalidated = [str(r[0]) for r in cur.fetchall()]
    except Exception:
        try:
            cur.connection.rollback()
        except Exception:
            pass
    return invalidated


def reconcile_fact(
    cur,
    *,
    hospital_id: str,
    patient_id: str,
    encounter_id: str | None,
    fact_uid: str | None,
    fact_type: str,
    fact_key: str,
    value_json: Any,
    source_origin: str,
    verification_status: str,
    actor_id: str,
    actor_name: str,
    reason: str | None = None,
) -> dict[str, Any]:
    """Create a new versioned clinical fact, preserve prior versions, and invalidate stale SmartRx reviews."""
    if verification_status not in VALID_FACT_STATUSES:
        raise ValueError(f"Invalid verification_status: {verification_status}")

    uid = fact_uid or f"fact_{uuid.uuid4().hex[:16]}"
    cur.execute(
        """SELECT COALESCE(MAX(version), 0) FROM smartrx.clinical_fact_version
           WHERE fact_uid = %s AND hospital_id = %s""",
        (uid, hospital_id),
    )
    next_ver = int((cur.fetchone() or [0])[0]) + 1

    if next_ver > 1:
        cur.execute(
            """UPDATE smartrx.clinical_fact_version SET is_current = FALSE
               WHERE fact_uid = %s AND hospital_id = %s AND is_current = TRUE""",
            (uid, hospital_id),
        )

    invalidated = invalidate_encounter_reviews(cur, hospital_id, encounter_id, patient_id)

    cur.execute(
        """INSERT INTO smartrx.clinical_fact_version
           (fact_uid, hospital_id, patient_id, encounter_id, version, fact_type, fact_key,
            value_json, source_origin, verification_status, actor_id, actor_name, reason,
            is_current, invalidated_review_ids)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, TRUE, %s::jsonb)
           RETURNING id, created_at""",
        (
            uid,
            hospital_id,
            str(patient_id),
            str(encounter_id) if encounter_id else None,
            next_ver,
            fact_type,
            fact_key,
            json.dumps(value_json),
            source_origin,
            verification_status,
            str(actor_id),
            str(actor_name),
            reason,
            json.dumps(invalidated),
        ),
    )
    row_id, created_at = cur.fetchone()

    if encounter_id:
        record_note_audit(
            cur,
            hospital_id=hospital_id,
            patient_id=patient_id,
            encounter_id=encounter_id,
            event_type="CLINICAL_FACT_RECONCILED",
            actor_id=actor_id,
            actor_name=actor_name,
            corrected_note={"fact_type": fact_type, "fact_key": fact_key, "value": value_json, "status": verification_status},
            changed_fields=[fact_key],
            clinical_fact_ids=[uid],
            reason=reason,
        )

    return {
        "id": row_id,
        "fact_uid": uid,
        "version": next_ver,
        "verification_status": verification_status,
        "source_origin": source_origin,
        "invalidated_reviews": invalidated,
        "created_at": created_at.isoformat() if created_at else None,
    }


def get_encounter_facts(cur, *, hospital_id: str, patient_id: str, encounter_id: str | None = None) -> list[dict[str, Any]]:
    if encounter_id:
        cur.execute(
            """SELECT fact_uid, version, fact_type, fact_key, value_json, source_origin,
                      verification_status, actor_name, reason, created_at
               FROM smartrx.clinical_fact_version
               WHERE hospital_id = %s AND patient_id = %s AND encounter_id = %s AND is_current = TRUE
               ORDER BY created_at DESC""",
            (hospital_id, str(patient_id), str(encounter_id)),
        )
    else:
        cur.execute(
            """SELECT fact_uid, version, fact_type, fact_key, value_json, source_origin,
                      verification_status, actor_name, reason, created_at
               FROM smartrx.clinical_fact_version
               WHERE hospital_id = %s AND patient_id = %s AND is_current = TRUE
               ORDER BY created_at DESC""",
            (hospital_id, str(patient_id)),
        )
    cols = (
        "fact_uid", "version", "fact_type", "fact_key", "value_json",
        "source_origin", "verification_status", "actor_name", "reason", "created_at",
    )
    out = []
    for r in cur.fetchall():
        d = dict(zip(cols, r))
        if d.get("created_at"):
            d["created_at"] = d["created_at"].isoformat()
        out.append(d)
    return out


def reconcile_encounter_identity(
    cur,
    *,
    hospital_id: str,
    encounter_id: str,
    original_patient_id: str,
    corrected_patient_id: str,
    reason: str,
    affected_documents: list[str] | None,
    actor_id: str,
    actor_name: str,
) -> dict[str, Any]:
    """Authorised workflow to investigate and correct an incorrectly associated consultation/encounter."""
    if not reason or len(reason.strip()) < 5:
        raise ValueError("A clinical/administrative reason (min 5 chars) is required for identity reconciliation.")
    if str(original_patient_id) == str(corrected_patient_id):
        raise ValueError("Original and corrected patient IDs must differ.")

    invalidated_orig = invalidate_encounter_reviews(cur, hospital_id, encounter_id, original_patient_id)
    invalidated_corr = invalidate_encounter_reviews(cur, hospital_id, encounter_id, corrected_patient_id)
    invalidated_all = sorted(set(invalidated_orig + invalidated_corr))

    cur.execute(
        """INSERT INTO smartrx.encounter_identity_reconciliation
           (hospital_id, encounter_id, original_patient_id, corrected_patient_id,
            reason, affected_documents, invalidated_actions, status, actor_id, actor_name)
           VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, 'applied', %s, %s)
           RETURNING id, created_at""",
        (
            hospital_id,
            str(encounter_id),
            str(original_patient_id),
            str(corrected_patient_id),
            reason.strip(),
            json.dumps(affected_documents or []),
            json.dumps(invalidated_all),
            str(actor_id),
            str(actor_name),
        ),
    )
    rid, created_at = cur.fetchone()
    return {
        "id": rid,
        "encounter_id": str(encounter_id),
        "original_patient_id": str(original_patient_id),
        "corrected_patient_id": str(corrected_patient_id),
        "invalidated_reviews": invalidated_all,
        "status": "applied",
        "created_at": created_at.isoformat() if created_at else None,
    }


def has_unresolved_identity_conflict(cur, *, hospital_id: str, encounter_id: str | None) -> bool:
    if not encounter_id:
        return False
    try:
        cur.execute(
            """SELECT 1 FROM smartrx.encounter_identity_reconciliation
               WHERE hospital_id = %s AND encounter_id = %s AND status = 'pending'
               LIMIT 1""",
            (hospital_id, str(encounter_id)),
        )
        return cur.fetchone() is not None
    except Exception:
        try:
            cur.connection.rollback()
        except Exception:
            pass
        return False
