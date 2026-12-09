"""Tests for D2-2: optional Sentry initialization and PII/PHI scrubbing."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from shared import sentry_config
from shared.aadhaar import make_valid_number


def test_init_sentry_skips_when_dsn_missing(monkeypatch):
    monkeypatch.delenv("SENTRY_DSN", raising=False)
    monkeypatch.setattr(sentry_config, "_sentry_initialized", False)
    assert sentry_config.init_sentry() is False

    monkeypatch.setenv("SENTRY_DSN", "   ")
    assert sentry_config.init_sentry() is False


def test_init_sentry_uses_flask_celery_and_disables_pii(monkeypatch):
    captured = {}

    def _fake_init(**kwargs):
        captured.update(kwargs)

    import sentry_sdk

    monkeypatch.setattr(sentry_sdk, "init", _fake_init)
    monkeypatch.setattr(sentry_config, "_sentry_initialized", False)
    monkeypatch.setenv("SENTRY_DSN", "https://public@example.invalid/1")

    assert sentry_config.init_sentry() is True
    assert captured["dsn"] == "https://public@example.invalid/1"
    if "send_default_pii" in captured:
        assert captured["send_default_pii"] is False
    if "include_local_variables" in captured:
        assert captured["include_local_variables"] is False
    assert captured["before_send"] is sentry_config.scrub_sentry_event
    integration_names = {type(i).__name__ for i in captured["integrations"]}
    assert "FlaskIntegration" in integration_names
    assert "CeleryIntegration" in integration_names


def test_scrub_sentry_event_removes_phi_and_secrets():
    synthetic_aadhaar = make_valid_number("23456789012")
    synthetic_phone = "9876543210"
    synthetic_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123"

    event = {
        "message": f"Error for {synthetic_aadhaar} phone {synthetic_phone} Bearer tok12345 {synthetic_jwt}",
        "request": {
            "method": "POST",
            "url": "https://ehms.example.org/api/patients",
            "data": {"patient_name": "Test Patient", "password": "pw123"},
            "cookies": {"hospai_session": "secret-session-cookie"},
            "env": {"SECRET_KEY": "env-secret"},
            "headers": {
                "Authorization": f"Bearer {synthetic_jwt}",
                "Cookie": "hospai_session=abc",
                "X-CSRF-Token": "csrf-secret",
                "X-Correlation-ID": "corr-123",
            },
        },
        "user": {
            "id": "42",
            "email": "patient@example.invalid",
            "ip_address": "10.0.0.5",
            "username": "jdoe",
            "name": "Test Patient",
            "phone": synthetic_phone,
        },
        "extra": {
            "patient_name": "Test Patient",
            "aadhaar_number": synthetic_aadhaar,
            "mobile": synthetic_phone,
            "access_token": "acc-123",
            "refresh_token": "ref-456",
            "nested": {
                "password": "my-password",
                "diagnosis": "Synthetic Fever",
                "uhid": "UMR-9999",
                "safe_count": 3,
            },
        },
        "exception": {
            "values": [
                {
                    "type": "ValueError",
                    "value": f"Invalid aadhaar {synthetic_aadhaar} for phone +91 {synthetic_phone}",
                }
            ]
        },
    }

    cleaned = sentry_config.scrub_sentry_event(event)

    # Request bodies, cookies, env, and auth headers stripped
    assert "data" not in cleaned["request"]
    assert "cookies" not in cleaned["request"]
    assert "env" not in cleaned["request"]
    assert cleaned["request"]["headers"]["Authorization"] == "[Filtered]"
    assert cleaned["request"]["headers"]["Cookie"] == "[Filtered]"
    assert cleaned["request"]["headers"]["X-CSRF-Token"] == "[Filtered]"
    assert cleaned["request"]["headers"]["X-Correlation-ID"] == "corr-123"

    # User PII stripped while preserving non-PII id
    assert cleaned["user"] == {"id": "42"}

    # Extra nested PHI/secrets scrubbed
    assert cleaned["extra"]["patient_name"] == "[Filtered]"
    assert cleaned["extra"]["aadhaar_number"] == "[Filtered]"
    assert cleaned["extra"]["mobile"] == "[Filtered]"
    assert cleaned["extra"]["access_token"] == "[Filtered]"
    assert cleaned["extra"]["refresh_token"] == "[Filtered]"
    assert cleaned["extra"]["nested"]["password"] == "[Filtered]"
    assert cleaned["extra"]["nested"]["diagnosis"] == "[Filtered]"
    assert cleaned["extra"]["nested"]["uhid"] == "[Filtered]"
    assert cleaned["extra"]["nested"]["safe_count"] == 3

    # Inline string scrubbing
    serialized = str(cleaned)
    assert synthetic_aadhaar not in serialized
    assert synthetic_phone not in serialized
    assert synthetic_jwt not in serialized
    assert "secret-session-cookie" not in serialized
    assert "Test Patient" not in serialized


def test_real_sentry_sdk_pipeline_scrubs_captured_exception(monkeypatch):
    """Exercise real sentry_sdk.init + capture_exception with an in-memory transport."""
    import sentry_sdk

    transmitted = []

    class _CaptureTransport(sentry_sdk.transport.Transport):
        def capture_envelope(self, envelope):
            for item in envelope.items:
                transmitted.append(item.payload.get_bytes().decode("utf-8", errors="replace"))

    synthetic_aadhaar = make_valid_number("23456789012")
    monkeypatch.setattr(sentry_config, "_sentry_initialized", False)
    monkeypatch.setenv("SENTRY_DSN", "https://public@example.invalid/1")

    orig_init = sentry_sdk.init
    monkeypatch.setattr(
        sentry_sdk,
        "init",
        lambda **kw: orig_init(**{**kw, "transport": _CaptureTransport()}),
    )

    assert sentry_config.init_sentry() is True
    try:
        with sentry_sdk.new_scope() as scope:
            scope.set_user({"id": "42", "email": "real@example.invalid", "ip_address": "10.1.2.3"})
            scope.set_extra("patient_name", "Synthetic Secret")
            scope.set_extra("aadhaar", synthetic_aadhaar)
            sentry_sdk.capture_exception(RuntimeError(f"Failed for {synthetic_aadhaar} phone 9876543210"))
        sentry_sdk.flush(timeout=2.0)
    finally:
        sentry_sdk.get_global_scope().set_client(None)
        sentry_config._sentry_initialized = False

    assert transmitted, "Expected Sentry transport to receive scrubbed event"
    payload = "\n".join(transmitted)
    assert synthetic_aadhaar not in payload
    assert "9876543210" not in payload
    assert "Synthetic Secret" not in payload
    assert "real@example.invalid" not in payload
    assert "[Filtered" in payload


def test_sentry_http_stub_receives_only_scrubbed_envelope(monkeypatch):
    """Spin up a real local HTTP server as a Sentry stub and verify scrubbed HTTP delivery."""
    import gzip
    from http.server import BaseHTTPRequestHandler, HTTPServer
    import threading
    import sentry_sdk

    received_bodies = []

    class _SentryStubHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            enc = (self.headers.get("Content-Encoding") or "").lower()
            if enc == "gzip":
                raw = gzip.decompress(raw)
            elif enc == "br":
                import brotli
                raw = brotli.decompress(raw)
            received_bodies.append(raw.decode("utf-8", errors="replace"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{"id":"stub"}')

        def log_message(self, *_args):
            return

    server = HTTPServer(("127.0.0.1", 0), _SentryStubHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    synthetic_aadhaar = make_valid_number("23456789012")
    monkeypatch.setattr(sentry_config, "_sentry_initialized", False)
    monkeypatch.setenv("SENTRY_DSN", f"http://pub@127.0.0.1:{port}/1")

    try:
        assert sentry_config.init_sentry() is True
        with sentry_sdk.new_scope() as scope:
            scope.set_extra("password", "super-secret-pw")
            scope.set_extra("patient_name", "Stub Patient")
            sentry_sdk.capture_exception(ValueError(f"HTTP stub aadhaar {synthetic_aadhaar} phone 9876543210"))
        sentry_sdk.flush(timeout=3.0)
    finally:
        sentry_sdk.get_global_scope().set_client(None)
        sentry_config._sentry_initialized = False
        server.shutdown()
        server.server_close()

    assert received_bodies, "Local HTTP Sentry stub did not receive any envelope"
    body = "\n".join(received_bodies)
    assert synthetic_aadhaar not in body
    assert "9876543210" not in body
    assert "super-secret-pw" not in body
    assert "Stub Patient" not in body
    assert "[Filtered" in body
