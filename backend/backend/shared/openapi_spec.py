"""Generated OpenAPI 3.0 specification for external-facing EHMS endpoints (D2-6)."""

from __future__ import annotations

import re
from typing import Any

from flask import Flask, g, jsonify

from shared.session_auth import require_session

_EXTERNAL_PREFIXES = (
    "/api/appointments",
    "/api/patients",
    "/api/billing",
    "/api/insurance",
)
_DEPRECATED_PATHS = frozenset({"/api/insurance/claims"})
_PARAM_RE = re.compile(r"<(?:[^:>]+:)?([^>]+)>")

_SCHEMAS: dict[str, Any] = {
    "Error": {
        "type": "object",
        "properties": {
            "error": {"type": "string"},
            "code": {"type": "string"},
        },
        "required": ["error"],
    },
    "Patient": {
        "type": "object",
        "properties": {
            "patient_id": {"type": "string"},
            "name": {"type": "string"},
            "last_name": {"type": "string"},
            "phone": {"type": "string"},
            "gender": {"type": "string"},
            "age": {"type": "integer"},
        },
        "required": ["name"],
    },
    "PatientListResponse": {
        "type": "object",
        "properties": {
            "patients": {"type": "array", "items": {"$ref": "#/components/schemas/Patient"}},
            "counts": {"type": "object"},
            "total": {"type": "integer"},
            "limit": {"type": "integer"},
            "offset": {"type": "integer"},
        },
        "required": ["patients"],
    },
    "Appointment": {
        "type": "object",
        "properties": {
            "id": {"type": "integer"},
            "patient_id": {"type": "string"},
            "patient_name": {"type": "string"},
            "visit_type": {"type": "string", "enum": ["OP", "IP"]},
            "appointment_date": {"type": "string", "format": "date"},
            "status": {"type": "string"},
            "doctor_name": {"type": "string"},
            "department": {"type": "string"},
        },
        "required": ["patient_name", "visit_type", "appointment_date"],
    },
    "AppointmentListResponse": {
        "type": "object",
        "properties": {
            "appointments": {"type": "array", "items": {"$ref": "#/components/schemas/Appointment"}},
            "total": {"type": "integer"},
            "page": {"type": "integer"},
        },
        "required": ["appointments"],
    },
    "AppointmentCreateResponse": {
        "type": "object",
        "properties": {
            "appointment_id": {"type": "integer"},
            "token_no": {"type": "integer"},
            "op_number": {"type": "integer"},
            "patient_id": {"type": "string"},
        },
        "required": ["appointment_id", "patient_id"],
    },
    "Invoice": {
        "type": "object",
        "properties": {
            "id": {"type": "integer"},
            "invoice_no": {"type": "string"},
            "patient_id": {"type": "string"},
            "module": {"type": "string", "enum": ["OP", "IP", "LAB", "PHARMACY", "ER", "OT", "RAD", "RADIOLOGY"]},
            "total_amount": {"type": "number"},
            "paid_amount": {"type": "number"},
            "due_amount": {"type": "number"},
            "payment_status": {"type": "string", "enum": ["paid", "partial", "due", "refunded"]},
        },
        "required": ["module", "total_amount"],
    },
    "InvoiceListResponse": {
        "type": "object",
        "properties": {
            "invoices": {"type": "array", "items": {"$ref": "#/components/schemas/Invoice"}},
        },
        "required": ["invoices"],
    },
    "InsuranceRecord": {
        "type": "object",
        "properties": {
            "rec_id": {"type": "string"},
            "collection": {"type": "string"},
            "doc": {"type": "object"},
            "version": {"type": "integer"},
        },
    },
}

_QUERY_PARAMS: dict[str, list[dict[str, Any]]] = {
    "/api/patients": [
        {"name": "q", "in": "query", "schema": {"type": "string"}},
        {"name": "care_type", "in": "query", "schema": {"type": "string"}},
        {"name": "limit", "in": "query", "schema": {"type": "integer", "minimum": 1, "maximum": 500}},
        {"name": "page", "in": "query", "schema": {"type": "integer", "minimum": 1}},
        {"name": "offset", "in": "query", "schema": {"type": "integer", "minimum": 0}},
    ],
    "/api/appointments": [
        {"name": "date", "in": "query", "schema": {"type": "string", "format": "date"}},
        {"name": "status", "in": "query", "schema": {"type": "string"}},
        {"name": "visit_type", "in": "query", "schema": {"type": "string"}},
        {"name": "limit", "in": "query", "schema": {"type": "integer", "minimum": 1, "maximum": 500}},
        {"name": "page", "in": "query", "schema": {"type": "integer", "minimum": 1}},
    ],
    "/api/billing/invoices": [
        {"name": "patient_id", "in": "query", "schema": {"type": "string"}},
        {"name": "module", "in": "query", "schema": {"type": "string"}},
        {"name": "from_date", "in": "query", "schema": {"type": "string", "format": "date"}},
        {"name": "to_date", "in": "query", "schema": {"type": "string", "format": "date"}},
        {"name": "include", "in": "query", "schema": {"type": "string"}},
    ],
}


def _request_schema_ref(path: str) -> str | None:
    if path.startswith("/api/patients"):
        return "#/components/schemas/Patient"
    if path.startswith("/api/appointments"):
        return "#/components/schemas/Appointment"
    if path.startswith("/api/billing"):
        return "#/components/schemas/Invoice"
    if path.startswith("/api/insurance"):
        return "#/components/schemas/InsuranceRecord"
    return None


def _response_schema_ref(path: str, method: str) -> str | None:
    if method == "GET":
        if path == "/api/patients":
            return "#/components/schemas/PatientListResponse"
        if path == "/api/appointments":
            return "#/components/schemas/AppointmentListResponse"
        if path == "/api/billing/invoices":
            return "#/components/schemas/InvoiceListResponse"
    if method == "POST" and path == "/api/appointments":
        return "#/components/schemas/AppointmentCreateResponse"
    return _request_schema_ref(path)


def _is_admin_user() -> bool:
    user = getattr(g, "current_user", None) or {}
    return (
        str(user.get("user_type") or "").lower() == "admin"
        or str(user.get("access_role") or "").lower() == "owner"
        or "ADMIN" in str(user.get("role_key") or "").upper()
        or "admin.read" in (user.get("permissions") or [])
    )


def _openapi_path(rule_str: str) -> tuple[str, list[dict[str, Any]]]:
    params = []
    for match in _PARAM_RE.finditer(rule_str):
        params.append(
            {
                "name": match.group(1),
                "in": "path",
                "required": True,
                "schema": {"type": "string"},
            }
        )
    return _PARAM_RE.sub(r"{\1}", rule_str), params


def build_openapi_spec(app: Flask) -> dict[str, Any]:
    """Build an OpenAPI 3.0.3 document from Flask's url_map."""
    paths: dict[str, dict[str, Any]] = {}

    for rule in sorted(app.url_map.iter_rules(), key=lambda r: r.rule):
        if rule.endpoint == "static":
            continue
        if not any(rule.rule.startswith(prefix) for prefix in _EXTERNAL_PREFIXES):
            continue

        oa_path, path_params = _openapi_path(rule.rule)
        methods = sorted(m for m in (rule.methods or set()) if m not in ("HEAD", "OPTIONS"))
        if not methods:
            continue

        view = app.view_functions.get(rule.endpoint)
        doc = (getattr(view, "__doc__", None) or "").strip()
        summary = doc.splitlines()[0] if doc else rule.endpoint
        tag = rule.rule.split("/")[2] if len(rule.rule.split("/")) > 2 else "api"
        is_deprecated = rule.rule in _DEPRECATED_PATHS or "deprecated" in doc.lower()

        path_item = paths.setdefault(oa_path, {})
        for method in methods:
            resp_ref = _response_schema_ref(rule.rule, method)
            req_ref = _request_schema_ref(rule.rule)
            err_ref = {"$ref": "#/components/schemas/Error"}
            op_obj: dict[str, Any] = {
                "tags": [tag],
                "summary": summary,
                "operationId": f"{method.lower()}_{rule.endpoint.replace('.', '_')}",
                "security": [{"sessionCookie": []}],
                "responses": {
                    "200": {
                        "description": "Successful response",
                        **(
                            {"content": {"application/json": {"schema": {"$ref": resp_ref}}}}
                            if resp_ref
                            else {}
                        ),
                    },
                    "400": {"description": "Validation error", "content": {"application/json": {"schema": err_ref}}},
                    "401": {"description": "Authentication required", "content": {"application/json": {"schema": err_ref}}},
                    "403": {"description": "Forbidden", "content": {"application/json": {"schema": err_ref}}},
                    "404": {"description": "Not found", "content": {"application/json": {"schema": err_ref}}},
                    "409": {"description": "Conflict", "content": {"application/json": {"schema": err_ref}}},
                },
            }
            all_params = list(path_params)
            if method == "GET" and rule.rule in _QUERY_PARAMS:
                all_params.extend(_QUERY_PARAMS[rule.rule])
            if all_params:
                op_obj["parameters"] = all_params
            if method in ("POST", "PUT", "PATCH") and req_ref:
                op_obj["requestBody"] = {
                    "required": True,
                    "content": {"application/json": {"schema": {"$ref": req_ref}}},
                }
            if is_deprecated:
                op_obj["deprecated"] = True
            path_item[method.lower()] = op_obj

    return {
        "openapi": "3.0.3",
        "info": {
            "title": "EHMS External Integration API",
            "version": "1.0.0",
            "description": "Auto-generated from Flask route table for appointments, patients, billing, and insurance claims.",
        },
        "components": {
            "securitySchemes": {
                "sessionCookie": {"type": "apiKey", "in": "cookie", "name": "hospai_session"},
                "hospitalCodeHeader": {"type": "apiKey", "in": "header", "name": "X-Hospital-Code"},
            },
            "schemas": _SCHEMAS,
        },
        "paths": paths,
    }


def register_openapi_route(app: Flask) -> None:
    """Register GET /api/openapi.json behind admin authentication (idempotent)."""
    if app.extensions.get("ehms_openapi_registered"):
        return
    app.extensions["ehms_openapi_registered"] = True

    @app.get("/api/openapi.json")
    @require_session
    def _openapi_json():
        if not _is_admin_user():
            return jsonify({"error": "Forbidden: administrator privileges required"}), 403
        return jsonify(build_openapi_spec(app))
