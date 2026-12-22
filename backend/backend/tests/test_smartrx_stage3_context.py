"""Stage 3 tests: tenant isolation, conflicts, unknowns, quote verification, PII minimization, stale invalidation."""
import json
import os
import uuid
import psycopg2
import pytest

from modules.smartrx import migrate, patient_context_service as pcs


def _conn():
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not set")
    return psycopg2.connect(dsn)


def test_conflict_detection_and_quote_verification_and_pii_stripping():
    state, items = pcs.detect_allergy_conflicts([
        {"value": "Penicillin", "state": "confirmed", "source_table": "smartrx.patient_allergy"},
        {"value": "No known allergies", "state": "denied", "source_table": "public.patients"},
    ])
    assert state == "conflicting"
    assert all(i["state"] == "conflicting" for i in items)

    kept = pcs.verify_extracted_quotes(
        [
            {"fact": "chest pain", "quote": "patient reports chest pain on exertion"},
            {"fact": "seizure", "quote": "fabricated quote not in note"},
        ],
        "Patient reports chest pain on exertion for 2 days.",
    )
    assert len(kept) == 1 and kept[0]["fact"] == "chest pain"

    clean = pcs.minimise_for_model({
        "name": "Alice Secret",
        "uhid": "UMR-999",
        "phone": "9999999999",
        "email": "alice@example.com",
        "allergies": {"state": "confirmed", "items": [{"value": "Penicillin"}]},
    })
    assert "name" not in clean and "uhid" not in clean and "phone" not in clean and "email" not in clean
    assert clean["allergies"]["state"] == "confirmed"


def test_tenant_isolation_unknowns_and_stale_invalidation():
    conn = _conn()
    sid = str(uuid.uuid4())
    pid = f"STAGE3_TEST_{sid[:8]}"
    try:
        migrate.run(conn)
        snap1 = pcs.assemble_patient_context(conn, hospital_id=999001, patient_id=pid, encounter_id="E1")
        assert snap1["allergies"]["state"] == "unknown"
        assert snap1["vitals"]["state"] == "unknown"
        assert snap1["labs"]["state"] == "unknown"

        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO smartrx.ai_review_session
                (id, hospital_id, patient_id, encounter_id, status, context_sha256, ai_status, snapshot, report, context_snapshot)
            VALUES (%s, %s, %s, 'E1', 'current', %s, 'ok', %s, %s, %s)
            """,
            (sid, 999001, pid, snap1["context_sha256"], json.dumps({}), json.dumps({}), json.dumps(snap1)),
        )
        conn.commit()

        # Different tenant must NOT invalidate hospital 999001's session
        other = pcs.invalidate_stale_sessions(conn, hospital_id=999002, patient_id=pid, encounter_id="E1", new_hash="other")
        assert other == 0

        # Same tenant with changed context hash MUST mark it stale
        changed = pcs.invalidate_stale_sessions(conn, hospital_id=999001, patient_id=pid, encounter_id="E1", new_hash="changed")
        assert changed == 1

        cur.execute("SELECT status FROM smartrx.ai_review_session WHERE id = %s", (sid,))
        assert cur.fetchone()[0] == "stale"
    finally:
        conn.rollback()
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.ai_review_session WHERE id = %s", (sid,))
        conn.commit()
        conn.close()
