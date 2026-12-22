"""Stage 5: Async orchestration toggle, operational metrics, and session retention for SmartRx AI Review."""
from __future__ import annotations

import logging
import os
import threading
import time
import uuid
from typing import Any, Callable

log = logging.getLogger(__name__)

DEFAULT_RETENTION_DAYS = 90
_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()


def should_use_async() -> bool:
    return os.getenv("SMARTRX_ASYNC_REVIEW", "false").strip().lower() in ("1", "true", "yes")


def retention_days() -> int:
    try:
        return max(1, int(os.getenv("AI_REVIEW_RETENTION_DAYS", str(DEFAULT_RETENTION_DAYS))))
    except ValueError:
        return DEFAULT_RETENTION_DAYS


def submit_async_review(
    engine_result: dict[str, Any],
    worker_fn: Callable[[], dict[str, Any]],
) -> dict[str, Any]:
    """Return engine findings immediately with a job_id; run worker_fn asynchronously."""
    job_id = str(uuid.uuid4())
    with _JOBS_LOCK:
        _JOBS[job_id] = {"job_id": job_id, "status": "pending", "deterministic": engine_result, "report": None, "error": None}

    def _run():
        t0 = time.perf_counter()
        try:
            report = worker_fn()
            latency_ms = int((time.perf_counter() - t0) * 1000)
            with _JOBS_LOCK:
                _JOBS[job_id].update({"status": "completed", "report": report, "latency_ms": latency_ms})
        except Exception as exc:
            latency_ms = int((time.perf_counter() - t0) * 1000)
            log.warning("Async SmartRx AI review failed for job %s: %s", job_id, exc)
            with _JOBS_LOCK:
                _JOBS[job_id].update({"status": "unavailable", "error": str(exc), "latency_ms": latency_ms})

    t = threading.Thread(target=_run, daemon=True, name=f"smartrx-ai-{job_id[:8]}")
    t.start()
    return {"job_id": job_id, "status": "pending", "deterministic": engine_result}


def get_job_status(job_id: str) -> dict[str, Any] | None:
    with _JOBS_LOCK:
        item = _JOBS.get(job_id)
        return dict(item) if item else None


def compute_metrics(conn, *, hospital_id: int | None = None) -> dict[str, Any]:
    """Aggregate operational metrics from ai_review_session and ai_review_decision."""
    cur = conn.cursor()
    where = "WHERE hospital_id = %s" if hospital_id is not None else ""
    params = (hospital_id,) if hospital_id is not None else ()
    cur.execute(
        f"""
        SELECT COUNT(*),
               COUNT(*) FILTER (WHERE ai_status = 'ok'),
               COALESCE(AVG(ai_latency_ms), 0),
               COALESCE(SUM(validation_rejects), 0)
        FROM smartrx.ai_review_session
        {where}
        """,
        params,
    )
    total, ok_count, avg_lat, rejects = cur.fetchone()
    cur.execute(
        f"""
        SELECT decision, COUNT(*)
        FROM smartrx.ai_review_decision
        {where}
        GROUP BY decision
        """,
        params,
    )
    decisions = dict(cur.fetchall())
    return {
        "review_count": int(total or 0),
        "ai_availability_rate": round((ok_count / total), 4) if total else None,
        "avg_latency_ms": round(float(avg_lat or 0), 2),
        "validation_rejects_total": int(rejects or 0),
        "doctor_decisions": decisions,
    }


def purge_expired_sessions(
    conn,
    *,
    days: int | None = None,
    dry_run: bool = True,
    hospital_id: int | None = None,
) -> dict[str, Any]:
    """Delete ai_review_session (and child decisions) older than `days` (default AI_REVIEW_RETENTION_DAYS=90)."""
    keep_days = days if days is not None else retention_days()
    cur = conn.cursor()
    clauses = ["created_at < NOW() - (%s || ' days')::interval"]
    params: list[Any] = [str(keep_days)]
    if hospital_id is not None:
        clauses.append("hospital_id = %s")
        params.append(hospital_id)
    where = "WHERE " + " AND ".join(clauses)

    cur.execute(f"SELECT id FROM smartrx.ai_review_session {where}", params)
    ids = [r[0] for r in cur.fetchall()]
    deleted_decisions = 0
    deleted_sessions = 0
    if not dry_run and ids:
        cur.execute("DELETE FROM smartrx.ai_review_decision WHERE session_id = ANY(%s::uuid[])", (ids,))
        deleted_decisions = cur.rowcount
        cur.execute("DELETE FROM smartrx.ai_review_session WHERE id = ANY(%s::uuid[])", (ids,))
        deleted_sessions = cur.rowcount
        conn.commit()
        log.info("smartrx retention purge: days=%s deleted_sessions=%s deleted_decisions=%s", keep_days, deleted_sessions, deleted_decisions)
    return {
        "retention_days": keep_days,
        "dry_run": dry_run,
        "eligible_sessions": len(ids),
        "deleted_sessions": deleted_sessions,
        "deleted_decisions": deleted_decisions,
    }


def reap_stuck_pending(conn, *, minutes: int = 10, hospital_id: int | None = None) -> dict[str, Any]:
    """Reviews still 'pending' after `minutes` lost their worker. Mark them 'error' (the doctor can ask again); the engine's findings were
    already shown. Returns how many were changed."""
    cur = conn.cursor()
    sql = "UPDATE smartrx.ai_review_session SET ai_status = 'error' WHERE ai_status = 'pending' AND created_at < NOW() - (%s || ' minutes')::interval"
    params: list[Any] = [str(int(minutes))]
    if hospital_id is not None:
        sql += " AND hospital_id = %s"
        params.append(hospital_id)
    cur.execute(sql, params)
    return {"reaped": cur.rowcount, "minutes": int(minutes)}
