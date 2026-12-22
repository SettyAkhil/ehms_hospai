"""Background work for SmartRx AI review: the review itself (Celery when a broker is configured, else a thread), and two maintenance jobs.

Every task runs inside the hospital that queued it (utils.database.for_hospital). None of them can change a prescription."""
import json
import logging
import os
import time

from celery import shared_task

from utils.database import for_hospital, get_connection

logger = logging.getLogger(__name__)

PENDING_GRACE_MINUTES = int(os.getenv("SMARTRX_PENDING_GRACE_MINUTES", "10") or 10)


def use_celery() -> bool:
    """Celery only when asked for (SMARTRX_ASYNC_BACKEND=celery) and a broker exists; otherwise the review runs on a thread in the web worker."""
    return os.getenv("SMARTRX_ASYNC_BACKEND", "").strip().lower() == "celery" and bool(os.getenv("CELERY_BROKER_URL") or os.getenv("REDIS_URL"))


def stage_recorder(session_id: str):
    """Returns note(key, state, detail): keeps the stage list for this review and writes it to the session row, so the screen can show real progress."""
    from .case_review_pipeline import STAGES

    labels = dict(STAGES)
    rows: dict[str, dict] = {}

    def note(key, state, detail=None):
        rows[key] = {"key": key, "label": labels.get(key, key), "state": state, "at": time.time(), "detail": detail}
        ordered = [rows[k] for k, _ in STAGES if k in rows]
        try:
            with get_connection(autocommit=True) as conn:
                conn.cursor().execute("UPDATE smartrx.ai_review_session SET stages = %s::jsonb WHERE id::text = %s", (json.dumps(ordered), session_id))
        except Exception as exc:  # noqa: BLE001   (progress is a courtesy; never stop the review for it)
            logger.debug("review stage not stored: %s", exc)

    return note


def finish_review(session_id: str, body: dict, hospital_id: int) -> str:
    """The whole review, written into the session row that is still 'pending'. Needs an application context. Returns the final ai_status."""
    from . import case_review_pipeline as pipeline
    from .routes import _model_caller

    started = time.perf_counter()
    status = "error"
    try:
        with get_connection(autocommit=True) as conn:
            out, meta = pipeline.run_review(conn.cursor(), body, hospital_id, call_model=_model_caller(4500), call_verifier=_model_caller(1500),
                                           on_stage=stage_recorder(session_id))
            model = None
            if meta["ai_status"] == "ok":
                from ai import vllm_provider
                model = getattr(vllm_provider, "_resolved_model", None)
            out["session_id"] = session_id
            status = meta["ai_status"]
            conn.cursor().execute(
                """UPDATE smartrx.ai_review_session SET ai_status = %s, ai_model = %s, ai_latency_ms = %s, report = %s::jsonb,
                          snapshot = %s::jsonb, context_snapshot = %s::jsonb, validation_rejects = %s, context_sha256 = COALESCE(%s, context_sha256)
                   WHERE id::text = %s AND ai_status = 'pending'""",
                (status, model, int((time.perf_counter() - started) * 1000), json.dumps(out), json.dumps({"prompt": meta["prompt"]}),
                 json.dumps(meta["snapshot"], default=str) if meta["snapshot"] else None, meta["validation_rejects"], meta["prompt_hash"], session_id))
    except Exception as exc:  # noqa: BLE001
        logger.warning("async SmartRx case review %s failed: %s", session_id, exc)
        try:
            with get_connection(autocommit=True) as conn:
                conn.cursor().execute("UPDATE smartrx.ai_review_session SET ai_status = 'error' WHERE id::text = %s AND ai_status = 'pending'", (session_id,))
        except Exception:  # noqa: BLE001
            pass
    return status


@shared_task(name="smartrx.run_case_review", acks_late=True)
@for_hospital
def run_case_review_task(session_id: str, body: dict, hospital_id: int):
    return finish_review(session_id, body, hospital_id)


@shared_task(name="smartrx.reap_pending_reviews")
@for_hospital
def reap_pending_reviews_task(hospital_id: int):
    """A review whose worker died stays 'pending' for ever; mark it 'error' so the screen stops waiting and the doctor can ask again."""
    from . import async_review

    with get_connection(autocommit=True) as conn:
        return async_review.reap_stuck_pending(conn, minutes=PENDING_GRACE_MINUTES, hospital_id=hospital_id)


@shared_task(name="smartrx.purge_expired_reviews")
@for_hospital
def purge_expired_reviews_task(hospital_id: int):
    from . import async_review

    with get_connection(autocommit=True) as conn:
        return async_review.purge_expired_sessions(conn, dry_run=False, hospital_id=hospital_id)


@shared_task(name="smartrx.maintenance")
def maintenance_task():
    """Scheduled (celery beat): for each hospital, reap stuck reviews and purge expired ones."""
    with get_connection(autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT id FROM hospitals")
        ids = [r[0] for r in cur.fetchall()]
    done = []
    for hid in ids:
        done.append({"hospital_id": hid, "reaped": reap_pending_reviews_task(hospital_id=hid), "purged": purge_expired_reviews_task(hospital_id=hid)})
    return done
