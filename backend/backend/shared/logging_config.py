"""Structured logging, X-Correlation-ID lifecycle, and Celery context propagation."""

from __future__ import annotations

import contextvars
import json
import logging
import os
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from flask import Flask, g, has_request_context, request

CORRELATION_ID_HEADER = "X-Correlation-ID"
_CORRELATION_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")

_request_id_ctx: contextvars.ContextVar[str | None] = contextvars.ContextVar(
    "ehms_request_id", default=None
)
_task_token_local = threading.local()
_celery_signals_connected = False
_logging_lock = threading.Lock()

_FORBIDDEN_LOG_KEYS = frozenset(
    {
        "password",
        "passwd",
        "token",
        "access_token",
        "refresh_token",
        "authorization",
        "cookie",
        "cookies",
        "aadhaar",
        "aadhar",
        "secret",
        "body",
        "request_body",
        "response_body",
        "patient_name",
    }
)


def validate_correlation_id(raw_value: Any) -> str | None:
    """Return raw_value if it is a safe correlation ID, else None."""
    if not isinstance(raw_value, str):
        return None
    candidate = raw_value.strip()
    if not candidate or not _CORRELATION_ID_RE.fullmatch(candidate):
        return None
    return candidate


def generate_correlation_id() -> str:
    return uuid.uuid4().hex


def get_correlation_id() -> str | None:
    """Return the active correlation ID from Flask g or ContextVar."""
    if has_request_context():
        req_id = getattr(g, "request_id", None)
        if req_id:
            return req_id
    return _request_id_ctx.get()


def _safe_user_and_hospital() -> tuple[Any, Any]:
    if not has_request_context():
        return None, None
    user = getattr(g, "current_user", None)
    if not isinstance(user, dict):
        return None, None
    user_id = user.get("id") or user.get("user_id")
    hospital_id = user.get("hospital_id")
    return user_id, hospital_id


def resolve_log_format() -> str:
    explicit = os.getenv("LOG_FORMAT", "").strip().lower()
    if explicit in ("json", "text"):
        return explicit
    if os.getenv("APP_ENV", "").strip().lower() == "production":
        return "json"
    return "text"


class RequestContextFilter(logging.Filter):
    """Attach request/task correlation and safe metadata to LogRecords."""

    def filter(self, record: logging.LogRecord) -> bool:
        if not getattr(record, "request_id", None):
            record.request_id = get_correlation_id()

        user_id, hospital_id = _safe_user_and_hospital()
        if getattr(record, "user_id", None) is None and user_id is not None:
            record.user_id = user_id
        if getattr(record, "hospital_id", None) is None and hospital_id is not None:
            record.hospital_id = hospital_id

        if getattr(record, "route", None) is None and has_request_context():
            rule = getattr(request, "url_rule", None)
            record.route = rule.rule if rule is not None else request.path

        if not hasattr(record, "status"):
            record.status = None
        if not hasattr(record, "duration_ms"):
            record.duration_ms = None
        return True


class JSONFormatter(logging.Formatter):
    """Single-line JSON log formatter emitting safe structured fields."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": datetime.fromtimestamp(record.created, tz=timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
            "request_id": getattr(record, "request_id", None),
        }
        for key in ("hospital_id", "user_id", "route", "status", "duration_ms"):
            val = getattr(record, key, None)
            if val is not None and key not in _FORBIDDEN_LOG_KEYS:
                payload[key] = val
        if record.exc_info:
            payload["exc_info"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


class TextFormatter(logging.Formatter):
    """Human-readable log formatter including correlation ID when present."""

    def format(self, record: logging.LogRecord) -> str:
        req_id = getattr(record, "request_id", None)
        prefix = f"[{req_id}] " if req_id else ""
        base = f"{self.formatTime(record, '%Y-%m-%d %H:%M:%S')} {record.levelname} {record.name}: {prefix}{record.getMessage()}"
        if record.exc_info:
            base = f"{base}\n{self.formatException(record.exc_info)}"
        return base


def _build_formatter(log_format: str) -> logging.Formatter:
    return JSONFormatter() if log_format == "json" else TextFormatter()


def configure_logging(log_format: str | None = None) -> logging.Handler:
    """Configure the root logger idempotently without creating duplicate handlers."""
    fmt_name = (log_format or resolve_log_format()).strip().lower()
    if fmt_name not in ("json", "text"):
        fmt_name = "text"

    with _logging_lock:
        root = logging.getLogger()
        for handler in root.handlers:
            if getattr(handler, "_ehms_handler", False):
                handler.setFormatter(_build_formatter(fmt_name))
                return handler

        handler = logging.StreamHandler()
        handler._ehms_handler = True  # type: ignore[attr-defined]
        handler.addFilter(RequestContextFilter())
        handler.setFormatter(_build_formatter(fmt_name))
        root.addHandler(handler)
        if root.level == logging.NOTSET:
            root.setLevel(logging.INFO)
        return handler


def init_request_logging(app: Flask) -> None:
    """Register correlation ID and structured access logging hooks on a Flask app."""
    configure_logging()

    if app.extensions.get("ehms_request_logging"):
        return
    app.extensions["ehms_request_logging"] = True

    access_logger = logging.getLogger("ehms.request")

    @app.before_request
    def _ehms_attach_correlation_id():
        incoming = request.headers.get(CORRELATION_ID_HEADER)
        req_id = validate_correlation_id(incoming) or generate_correlation_id()
        g.request_id = req_id
        g._request_start_time = time.monotonic()
        g._ehms_req_id_token = _request_id_ctx.set(req_id)

    @app.after_request
    def _ehms_log_and_return_correlation_id(response):
        req_id = getattr(g, "request_id", None) or get_correlation_id()
        if req_id:
            response.headers[CORRELATION_ID_HEADER] = req_id

        start = getattr(g, "_request_start_time", None)
        duration_ms = round((time.monotonic() - start) * 1000.0, 2) if start is not None else None
        user_id, hospital_id = _safe_user_and_hospital()
        rule = getattr(request, "url_rule", None)
        route = rule.rule if rule is not None else request.path

        access_logger.info(
            "%s %s -> %s",
            request.method,
            route,
            response.status_code,
            extra={
                "request_id": req_id,
                "hospital_id": hospital_id,
                "user_id": user_id,
                "route": route,
                "status": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response

    @app.teardown_request
    def _ehms_clear_correlation_context(_exc=None):
        token = g.pop("_ehms_req_id_token", None)
        if token is not None:
            _request_id_ctx.reset(token)


def init_celery_logging() -> None:
    """Connect Celery signals to propagate X-Correlation-ID across tasks."""
    global _celery_signals_connected
    if _celery_signals_connected:
        return

    from celery import signals

    def _on_before_task_publish(headers=None, **_kwargs):
        if headers is None:
            return
        req_id = get_correlation_id()
        if req_id and CORRELATION_ID_HEADER not in headers:
            headers[CORRELATION_ID_HEADER] = req_id

    def _on_task_prerun(task=None, **_kwargs):
        req_id = None
        if task is not None:
            req = getattr(task, "request", None)
            if req is not None:
                req_headers = getattr(req, "headers", None)
                if isinstance(req_headers, dict):
                    req_id = validate_correlation_id(req_headers.get(CORRELATION_ID_HEADER))
                if not req_id:
                    req_id = validate_correlation_id(getattr(req, CORRELATION_ID_HEADER, None))

        token = _request_id_ctx.set(req_id or generate_correlation_id())
        stack = getattr(_task_token_local, "stack", None)
        if stack is None:
            stack = []
            _task_token_local.stack = stack
        stack.append(token)

    def _on_task_postrun(**_kwargs):
        stack = getattr(_task_token_local, "stack", None)
        if stack:
            token = stack.pop()
            _request_id_ctx.reset(token)

    signals.before_task_publish.connect(_on_before_task_publish, weak=False)
    signals.task_prerun.connect(_on_task_prerun, weak=False)
    signals.task_postrun.connect(_on_task_postrun, weak=False)
    _celery_signals_connected = True


def install_request_logging(app: Flask) -> None:
    """Register hospai.access request logging hook for callers expecting origin/main's logger."""
    configure_logging()
    if app.extensions.get("hospai_access_logging"):
        return
    app.extensions["hospai_access_logging"] = True
    access_logger = logging.getLogger("hospai.access")

    @app.before_request
    def _hospai_assign_correlation_id():
        if not getattr(g, "request_id", None):
            incoming = request.headers.get(CORRELATION_ID_HEADER)
            g.request_id = validate_correlation_id(incoming) or generate_correlation_id()
        if getattr(g, "_req_start_ts", None) is None:
            g._req_start_ts = time.monotonic()

    @app.after_request
    def _hospai_log_access(response):
        req_id = getattr(g, "request_id", None) or get_correlation_id()
        if req_id:
            response.headers[CORRELATION_ID_HEADER] = req_id
        start_ts = getattr(g, "_req_start_ts", None)
        duration_ms = round((time.monotonic() - start_ts) * 1000.0, 2) if start_ts is not None else None
        user_id, hospital_id = _safe_user_and_hospital()
        rule = getattr(request, "url_rule", None)
        route = rule.rule if rule is not None else request.path
        access_logger.info(
            "%s %s -> %s",
            request.method,
            route,
            response.status_code,
            extra={
                "request_id": req_id,
                "hospital_id": hospital_id,
                "user_id": user_id,
                "route": route,
                "status": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response


# Compatibility aliases for callers expecting the origin/main symbol names.
JsonFormatter = JSONFormatter
CorrelationFilter = RequestContextFilter
current_request_id = get_correlation_id
