"""Stage 5 tests: async review with fake/down/slow model, metrics, and session retention."""
import json
import os
import time
import uuid
import psycopg2
import pytest

from modules.smartrx import async_review, migrate


def _wait(job_id: str, timeout: float = 3.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        st = async_review.get_job_status(job_id)
        if st and st["status"] != "pending":
            return st
        time.sleep(0.02)
    return async_review.get_job_status(job_id)


def test_async_review_fake_down_and_slow_model():
    engine = {"ran": True, "alerts": [{"severity": "critical", "title": "Allergy"}]}

    # Fake healthy model
    j1 = async_review.submit_async_review(engine, lambda: {"summary": "ok"})
    assert j1["deterministic"] == engine and j1["status"] == "pending"
    st1 = _wait(j1["job_id"])
    assert st1["status"] == "completed" and st1["report"]["summary"] == "ok"

    # Down model
    def boom():
        raise RuntimeError("vLLM unreachable")

    j2 = async_review.submit_async_review(engine, boom)
    st2 = _wait(j2["job_id"])
    assert st2["status"] == "unavailable" and st2["deterministic"] == engine

    # Slow model
    def slow():
        time.sleep(0.15)
        return {"summary": "slow-ok"}

    j3 = async_review.submit_async_review(engine, slow)
    assert j3["status"] == "pending"
    st3 = _wait(j3["job_id"])
    assert st3["status"] == "completed" and st3["latency_ms"] >= 100


def test_metrics_and_retention_dry_run_and_purge():
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not set")
    conn = psycopg2.connect(dsn)
    sid = str(uuid.uuid4())
    hid = 999005
    try:
        migrate.run(conn)
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO smartrx.ai_review_session
                (id, created_at, hospital_id, patient_id, status, context_sha256, ai_status, ai_latency_ms, validation_rejects, snapshot, report)
            VALUES (%s, NOW() - INTERVAL '120 days', %s, 'STAGE5_P1', 'current', 'abc', 'ok', 250, 2, %s, %s)
            """,
            (sid, hid, json.dumps({}), json.dumps({})),
        )
        cur.execute(
            """
            INSERT INTO smartrx.ai_review_decision (session_id, hospital_id, user_id, decision, note)
            VALUES (%s, %s, 'doc1', 'acknowledged', 'Reviewed.')
            """,
            (sid, hid),
        )
        conn.commit()

        m = async_review.compute_metrics(conn, hospital_id=hid)
        assert m["review_count"] == 1
        assert m["ai_availability_rate"] == 1.0
        assert m["validation_rejects_total"] == 2
        assert m["doctor_decisions"] == {"acknowledged": 1}

        dry = async_review.purge_expired_sessions(conn, days=90, dry_run=True, hospital_id=hid)
        assert dry["eligible_sessions"] == 1 and dry["deleted_sessions"] == 0

        real = async_review.purge_expired_sessions(conn, days=90, dry_run=False, hospital_id=hid)
        assert real["deleted_sessions"] == 1 and real["deleted_decisions"] == 1
    finally:
        conn.rollback()
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.ai_review_decision WHERE hospital_id = %s", (hid,))
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.ai_review_session WHERE hospital_id = %s", (hid,))
        conn.commit()
        conn.close()
