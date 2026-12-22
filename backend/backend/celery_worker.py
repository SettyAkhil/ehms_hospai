"""Celery worker entry point.

    celery -A celery_worker worker --loglevel=INFO --concurrency=4

The worker runs the background tasks (bulk import, WhatsApp/SMS broadcasts, document embeddings) outside the web workers, so they never
take a request thread. It never changes the schema (the `migrate` job does), and every task runs inside the hospital that queued it
(utils.database.for_hospital).
"""
import os

# the worker holds no owner credentials and must not run the schema/bootstrap work that importing app.py does in development
os.environ.setdefault("EHMS_SKIP_BOOTSTRAP", "true")

from app import app  # noqa: E402  (building the Flask app also builds and configures the Celery app)

celery_app = app.extensions["celery"]
celery_app.conf.imports = ("core.tasks", "modules.bulk_import.tasks", "modules.smartrx.tasks")
# run with `celery -A celery_worker beat` (one instance): stuck AI reviews are reaped and expired ones purged (AI_REVIEW_RETENTION_DAYS)
celery_app.conf.beat_schedule = {
    "smartrx-maintenance": {"task": "smartrx.maintenance", "schedule": 15 * 60},
}
