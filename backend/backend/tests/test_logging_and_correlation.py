"""Tests for D2-1: structured JSON/text logging, X-Correlation-ID, and Celery propagation."""

from __future__ import annotations

import io
import json
import logging
import sys
from pathlib import Path

from celery import Celery, shared_task
from flask import g, jsonify

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from shared.app_factory import create_service_app
from shared.logging_config import (
    CORRELATION_ID_HEADER,
    JSONFormatter,
    RequestContextFilter,
    TextFormatter,
    configure_logging,
    get_correlation_id,
    init_celery_logging,
    init_request_logging,
)


def _attach_capture_handler(log_format: str):
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.addFilter(RequestContextFilter())
    handler.setFormatter(JSONFormatter() if log_format == "json" else TextFormatter())
    root = logging.getLogger()
    root.addHandler(handler)
    prev_level = root.level
    root.setLevel(logging.INFO)
    return stream, handler, prev_level


def _detach_capture_handler(handler, prev_level):
    root = logging.getLogger()
    root.removeHandler(handler)
    root.setLevel(prev_level)


def test_valid_correlation_id_echoed_and_missing_generated(monkeypatch):
    monkeypatch.setenv("LOG_FORMAT", "json")
    app = create_service_app("test_corr_service")
    app.config["TESTING"] = True

    @app.get("/api/ping")
    def _ping():
        return jsonify({"ok": True, "rid": g.request_id})

    client = app.test_client()

    # Valid incoming header is preserved
    r1 = client.get("/api/ping", headers={CORRELATION_ID_HEADER: "req-abc_123.xyz"})
    assert r1.status_code == 200
    assert r1.headers[CORRELATION_ID_HEADER] == "req-abc_123.xyz"
    assert r1.get_json()["rid"] == "req-abc_123.xyz"

    # Missing header generates a safe ID
    r2 = client.get("/api/ping")
    assert r2.status_code == 200
    gen_id = r2.headers.get(CORRELATION_ID_HEADER)
    assert gen_id and len(gen_id) == 32
    assert r2.get_json()["rid"] == gen_id


def test_invalid_or_oversized_correlation_id_replaced():
    app = create_service_app("test_invalid_corr")
    app.config["TESTING"] = True

    @app.get("/api/ping")
    def _ping():
        return jsonify({"rid": g.request_id})

    client = app.test_client()

    from shared.logging_config import validate_correlation_id

    assert validate_correlation_id("bad\ninjection") is None

    for bad in ("bad id with spaces", "<script>alert(1)</script>", "a" * 200):
        resp = client.get("/api/ping", headers={CORRELATION_ID_HEADER: bad})
        assert resp.status_code == 200
        returned = resp.headers[CORRELATION_ID_HEADER]
        assert returned != bad
        assert len(returned) <= 128

    # Error responses also retain correlation ID
    err_resp = client.get("/does-not-exist", headers={CORRELATION_ID_HEADER: "err-trace-1"})
    assert err_resp.status_code == 404
    assert err_resp.headers[CORRELATION_ID_HEADER] == "err-trace-1"


def test_cors_allows_correlation_id_header(monkeypatch):
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "https://ehms.example.org")
    app = create_service_app("test_cors_corr")
    app.config["TESTING"] = True
    client = app.test_client()

    resp = client.options(
        "/api/health",
        headers={
            "Origin": "https://ehms.example.org",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": CORRELATION_ID_HEADER,
        },
    )
    assert CORRELATION_ID_HEADER.lower() in resp.headers.get("Access-Control-Allow-Headers", "").lower()


def test_json_and_text_logging_and_no_sensitive_fields():
    app = create_service_app("test_json_logs")
    app.config["TESTING"] = True

    @app.get("/api/patients/demo")
    def _patient_demo():
        g.current_user = {"id": 42, "hospital_id": 7}
        logging.getLogger("test.patient").info(
            "handled patient lookup",
            extra={
                "password": "secret-password",
                "token": "secret-token",
                "aadhaar": "234567890123",
                "patient_name": "Synthetic Name",
                "body": "raw-body",
            },
        )
        return jsonify({"ok": True})

    client = app.test_client()

    # JSON format
    stream, handler, prev = _attach_capture_handler("json")
    try:
        resp = client.get("/api/patients/demo", headers={CORRELATION_ID_HEADER: "json-req-99"})
        assert resp.status_code == 200
    finally:
        _detach_capture_handler(handler, prev)

    lines = [json.loads(line) for line in stream.getvalue().strip().splitlines() if line.strip()]
    app_logs = [entry for entry in lines if entry["logger"] == "test.patient"]
    access_logs = [entry for entry in lines if entry["logger"] == "ehms.request"]

    assert len(app_logs) == 1
    assert app_logs[0]["request_id"] == "json-req-99"
    assert app_logs[0]["hospital_id"] == 7
    assert app_logs[0]["user_id"] == 42
    assert app_logs[0]["route"] == "/api/patients/demo"
    for forbidden in ("password", "token", "aadhaar", "patient_name", "body"):
        assert forbidden not in app_logs[0]

    assert len(access_logs) == 1
    assert access_logs[0]["request_id"] == "json-req-99"
    assert access_logs[0]["status"] == 200
    assert isinstance(access_logs[0]["duration_ms"], (int, float))

    # Context cleared after request
    assert get_correlation_id() is None

    # Text format
    t_stream, t_handler, t_prev = _attach_capture_handler("text")
    try:
        client.get("/api/patients/demo", headers={CORRELATION_ID_HEADER: "text-req-1"})
    finally:
        _detach_capture_handler(t_handler, t_prev)
    assert "[text-req-1]" in t_stream.getvalue()


def test_no_duplicate_handlers_on_repeated_init():
    h1 = configure_logging("text")
    count_before = sum(1 for h in logging.getLogger().handlers if getattr(h, "_ehms_handler", False))
    h2 = configure_logging("json")
    count_after = sum(1 for h in logging.getLogger().handlers if getattr(h, "_ehms_handler", False))
    assert h1 is h2
    assert count_before == 1
    assert count_after == 1

    app = create_service_app("test_idempotent")
    before_hooks = len(app.before_request_funcs.get(None, []))
    init_request_logging(app)
    after_hooks = len(app.before_request_funcs.get(None, []))
    assert before_hooks == after_hooks


def test_monolith_app_uses_shared_correlation_logging(monkeypatch):
    # Ensure monolith app.py imports cleanly and echoes X-Correlation-ID on /api/health
    monkeypatch.setenv("APP_ENV", "development")
    import app as monolith

    client = monolith.app.test_client()
    resp = client.get("/api/health", headers={CORRELATION_ID_HEADER: "monolith-id-7"})
    assert resp.headers.get(CORRELATION_ID_HEADER) == "monolith-id-7"


def test_celery_correlation_propagation_and_cleanup():
    init_celery_logging()
    celery_app = Celery("test_corr_celery")
    celery_app.conf.update(task_always_eager=True, task_eager_propagates=True)
    celery_app.set_default()

    observed = {}

    @shared_task
    def _sample_task(x: int) -> int:
        observed["task_corr"] = get_correlation_id()
        logging.getLogger("test.celery").info("celery task running")
        return x + 1

    flask_app = create_service_app("test_celery_flask")
    flask_app.config["TESTING"] = True

    @flask_app.get("/api/run-task")
    def _run_task():
        res = _sample_task.delay(5)
        return jsonify({"result": res.get()})

    stream, handler, prev = _attach_capture_handler("json")
    try:
        resp = flask_app.test_client().get("/api/run-task", headers={CORRELATION_ID_HEADER: "celery-req-55"})
        assert resp.status_code == 200
        assert resp.get_json()["result"] == 6
    finally:
        _detach_capture_handler(handler, prev)

    assert observed["task_corr"] == "celery-req-55"
    assert get_correlation_id() is None

    lines = [json.loads(line) for line in stream.getvalue().strip().splitlines() if line.strip()]
    celery_logs = [entry for entry in lines if entry["logger"] == "test.celery"]
    assert len(celery_logs) == 1
    assert celery_logs[0]["request_id"] == "celery-req-55"
