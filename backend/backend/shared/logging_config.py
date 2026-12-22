"""Structured JSON/text logging with X-Correlation-ID propagation and PHI-safe fields."""
import json
import logging
import os
import time
import uuid

from flask import g, has_request_context, request

_CELERY_REQUEST_ID_CTX: dict[str, str] = {}


def set_task_request_id(request_id: str | None) -> None:
    import threading
    tid = str(threading.get_ident())
    if request_id:
        _CELERY_REQUEST_ID_CTX[tid] = request_id
    else:
        _CELERY_REQUEST_ID_CTX.pop(tid, None)


def current_request_id() -> str | None:
    if has_request_context():
        return getattr(g, "request_id", None)
    import threading
    return _CELERY_REQUEST_ID_CTX.get(str(threading.get_ident()))


class CorrelationFilter(logging.Filter):
    """Attach request_id, hospital_id, user_id, route, status, and duration_ms to log records."""

    def filter(self, record: logging.LogRecord) -> bool:
        record.request_id = getattr(record, "request_id", None) or current_request_id() or "-"
        if has_request_context():
            user = getattr(g, "current_user", None) or {}
            record.hospital_id = getattr(record, "hospital_id", None) or user.get("hospital_id")
            record.user_id = getattr(record, "user_id", None) or user.get("id")
            record.route = getattr(record, "route", None) or request.path
        else:
            record.hospital_id = getattr(record, "hospital_id", None)
            record.user_id = getattr(record, "user_id", None)
            record.route = getattr(record, "route", None)
        record.status = getattr(record, "status", None)
        record.duration_ms = getattr(record, "duration_ms", None)
        return True


class JsonFormatter(logging.Formatter):
    """Render log records as single-line JSON without request bodies or PHI."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": self.formatTime(record, "%Y-%m-%dT%H:%M:%S%z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", "-"),
            "hospital_id": getattr(record, "hospital_id", None),
            "user_id": getattr(record, "user_id", None),
            "route": getattr(record, "route", None),
            "status": getattr(record, "status", None),
            "duration_ms": getattr(record, "duration_ms", None),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps({k: v for k, v in payload.items() if v is not None}, default=str)


def configure_logging() -> None:
    fmt_mode = (os.getenv("LOG_FORMAT") or "").strip().lower()
    if not fmt_mode:
        fmt_mode = "json" if os.getenv("APP_ENV", "").strip().lower() == "production" else "text"

    root = logging.getLogger()
    if not root.handlers:
        handler = logging.StreamHandler()
        root.addHandler(handler)

    for handler in root.handlers:
        if not any(isinstance(f, CorrelationFilter) for f in handler.filters):
            handler.addFilter(CorrelationFilter())
        if fmt_mode == "json":
            handler.setFormatter(JsonFormatter())
        else:
            handler.setFormatter(
                logging.Formatter("[%(asctime)s] %(levelname)s [req=%(request_id)s] %(name)s: %(message)s")
            )


def install_request_logging(app) -> None:
    configure_logging()
    access_logger = logging.getLogger("hospai.access")

    @app.before_request
    def _assign_correlation_id():
        incoming = (request.headers.get("X-Correlation-ID") or "").strip()
        g.request_id = incoming[:64] if incoming else uuid.uuid4().hex[:16]
        g._req_start_ts = time.perf_counter()

    @app.after_request
    def _emit_correlation_and_log(response):
        req_id = getattr(g, "request_id", None)
        if req_id:
            response.headers["X-Correlation-ID"] = req_id
        start_ts = getattr(g, "_req_start_ts", None)
        duration_ms = round((time.perf_counter() - start_ts) * 1000.0, 2) if start_ts else None
        user = getattr(g, "current_user", None) or {}
        access_logger.info(
            "%s %s -> %s",
            request.method,
            request.path,
            response.status_code,
            extra={
                "request_id": req_id,
                "hospital_id": user.get("hospital_id"),
                "user_id": user.get("id"),
                "route": request.path,
                "status": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response
