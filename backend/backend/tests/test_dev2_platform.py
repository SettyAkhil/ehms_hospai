"""Tests for Dev 2 Backend Platform tasks (D2-1, D2-2, D2-4, D2-6)."""
import json
import logging
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from shared.logging_config import JsonFormatter  # noqa: E402
from shared.query_counter import count_queries  # noqa: E402
from shared.sentry_setup import scrub_event  # noqa: E402


def test_correlation_id_propagated_and_json_formatted(caplog):
    if not os.getenv("DATABASE_URL"):
        import pytest
        pytest.skip("DATABASE_URL not set")
    from app import app

    client = app.test_client()
    with caplog.at_level(logging.INFO, logger="hospai.access"):
        resp = client.get("/api/health", headers={"X-Correlation-ID": "corr-test-999"})
    assert resp.status_code == 200
    assert resp.headers.get("X-Correlation-ID") == "corr-test-999"

    matching = [r for r in caplog.records if getattr(r, "request_id", None) == "corr-test-999"]
    assert len(matching) >= 1
    formatted = JsonFormatter().format(matching[0])
    parsed = json.loads(formatted)
    assert parsed["request_id"] == "corr-test-999"
    assert parsed["route"] == "/api/health"
    assert parsed["status"] == 200


def test_sentry_scrub_event_removes_pii_and_tokens():
    raw = {
        "user": {"id": 5, "email": "doc@hosp.org", "username": "dr.rao"},
        "request": {
            "headers": {"Authorization": "Bearer secret-jwt-token"},
            "data": {"patient_name": "Jane Doe", "phone": "9876543210", "aadhaar": "1234 5678 9012"},
        },
        "extra": {"note": "Aadhaar 1234-5678-9012 and Bearer abcdef123"},
    }
    scrubbed = scrub_event(raw)
    assert scrubbed["user"] == {"id": 5}
    assert scrubbed["request"]["headers"]["Authorization"] == "[Filtered]"
    assert scrubbed["request"]["data"]["patient_name"] == "[Filtered]"
    assert scrubbed["request"]["data"]["phone"] == "[Filtered]"
    assert scrubbed["request"]["data"]["aadhaar"] == "[Filtered]"
    assert "[REDACTED_ID]" in scrubbed["extra"]["note"]
    assert "abcdef123" not in scrubbed["extra"]["note"]


def test_query_counter_bounds_queries():
    class _FakeCur:
        def execute(self, sql, params=None):
            return None

    class _FakeConn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def cursor(self):
            return _FakeCur()

    class _FakeDb:
        @staticmethod
        def get_connection():
            return _FakeConn()

    with count_queries(_FakeDb) as qc:
        with _FakeDb.get_connection() as conn:
            cur = conn.cursor()
            cur.execute("SELECT 1")
            cur.execute("SELECT 2")
    assert qc.count == 2


def test_openapi_requires_admin_auth():
    if not os.getenv("DATABASE_URL"):
        import pytest
        pytest.skip("DATABASE_URL not set")
    from app import app

    resp = app.test_client().get("/api/openapi.json")
    assert resp.status_code == 401
