"""Tests for D2-6: /api/openapi.json admin auth, route generation, and deprecation."""

from __future__ import annotations

import pytest


def test_openapi_requires_admin_and_lists_external_routes(monkeypatch):
    monkeypatch.setenv("APP_ENV", "development")
    import app as monolith
    import shared.session_auth as sa

    client = monolith.app.test_client()

    # Unauthenticated -> 401
    unauth = client.get("/api/openapi.json")
    assert unauth.status_code == 401

    # Non-admin -> 403
    monkeypatch.setattr(
        sa,
        "get_session_user",
        lambda token: {"id": 2, "username": "nurse", "hospital_id": 1, "user_type": "normal", "access_role": "staff", "permissions": ["patients.read"]}
        if token == "staff-tok"
        else {"id": 1, "username": "admin", "hospital_id": 1, "user_type": "admin", "access_role": "owner", "permissions": []},
    )
    client.set_cookie("hospai_session", "staff-tok")
    non_admin = client.get("/api/openapi.json")
    assert non_admin.status_code == 403

    # Admin -> 200 with OpenAPI 3.0.3 paths and deprecated marker
    client.set_cookie("hospai_session", "admin-tok")
    ok = client.get("/api/openapi.json")
    assert ok.status_code == 200
    spec = ok.get_json()
    assert spec["openapi"] == "3.0.3"
    assert "sessionCookie" in spec["components"]["securitySchemes"]
    assert {
        "Patient",
        "PatientListResponse",
        "Appointment",
        "AppointmentListResponse",
        "AppointmentCreateResponse",
        "Invoice",
        "InvoiceListResponse",
        "InsuranceRecord",
        "Error",
    }.issubset(spec["components"]["schemas"])
    paths = spec["paths"]
    assert "/api/patients" in paths
    assert paths["/api/patients"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"] == "#/components/schemas/PatientListResponse"
    assert paths["/api/appointments"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"] == "#/components/schemas/AppointmentListResponse"
    assert paths["/api/billing/invoices"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"] == "#/components/schemas/InvoiceListResponse"
    assert "400" in paths["/api/appointments"]["post"]["responses"]
    assert "409" in paths["/api/appointments"]["post"]["responses"]
    assert "parameters" in paths["/api/patients"]["get"]
    assert "requestBody" in paths["/api/patients"]["post"]
    assert "/api/appointments" in paths
    assert "/api/billing/invoices" in paths
    if "/api/insurance/claims" in paths:
        for op in paths["/api/insurance/claims"].values():
            assert op.get("deprecated") is True
