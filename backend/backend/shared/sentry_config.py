"""Optional Sentry error tracking with strict PII and PHI scrubbing."""

from __future__ import annotations

import logging
import os
import re
from typing import Any

from shared.aadhaar import normalize_aadhaar

logger = logging.getLogger(__name__)

_FILTERED = "[Filtered]"
_SENSITIVE_KEY_TOKENS = (
    "password",
    "passwd",
    "secret",
    "token",
    "access_token",
    "refresh_token",
    "authorization",
    "cookie",
    "session",
    "aadhaar",
    "aadhar",
    "phone",
    "mobile",
    "patient_name",
    "patientname",
    "full_name",
    "fullname",
    "first_name",
    "last_name",
    "dob",
    "clinical",
    "diagnosis",
    "notes",
    "prescription",
    "mrn",
    "uhid",
    "ssn",
    "csrf",
)
_SENSITIVE_HEADER_KEYS = frozenset(
    {
        "authorization",
        "cookie",
        "set-cookie",
        "x-csrf-token",
        "x-platform-admin-password",
        "x-api-key",
    }
)
_USER_PII_KEYS = frozenset({"email", "ip_address", "username", "name", "phone"})

_BEARER_RE = re.compile(r"\bBearer\s+[A-Za-z0-9._\-+/=]+\b", re.IGNORECASE)
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b")
_AADHAAR_CANDIDATE_RE = re.compile(r"(?<!\d)(?:[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})(?!\d)")
_PHONE_RE = re.compile(r"(?<!\d)(?:\+91[\s-]?)?[6-9]\d{9}(?!\d)")

_sentry_initialized = False


def _is_sensitive_key(key: str) -> bool:
    lowered = key.strip().lower()
    return any(tok in lowered for tok in _SENSITIVE_KEY_TOKENS)


def _scrub_string(value: str) -> str:
    scrubbed = _BEARER_RE.sub("Bearer [Filtered]", value)
    scrubbed = _JWT_RE.sub("[Filtered-JWT]", scrubbed)

    def _replace_aadhaar(match: re.Match[str]) -> str:
        candidate = match.group(0)
        try:
            normalize_aadhaar(candidate)
            return "[Filtered-Aadhaar]"
        except ValueError:
            # Scrub 12-digit Aadhaar-shaped identifiers in error strings even if synthetic
            return "[Filtered-Aadhaar]"

    scrubbed = _AADHAAR_CANDIDATE_RE.sub(_replace_aadhaar, scrubbed)
    scrubbed = _PHONE_RE.sub("[Filtered-Phone]", scrubbed)
    return scrubbed


def _scrub_value(value: Any, *, key_hint: str = "", depth: int = 0) -> Any:
    if depth > 12:
        return _FILTERED
    if key_hint and _is_sensitive_key(key_hint):
        return _FILTERED
    if isinstance(value, dict):
        cleaned: dict[Any, Any] = {}
        for k, v in value.items():
            k_str = str(k)
            if _is_sensitive_key(k_str):
                cleaned[k] = _FILTERED
            else:
                cleaned[k] = _scrub_value(v, key_hint=k_str, depth=depth + 1)
        return cleaned
    if isinstance(value, list):
        return [_scrub_value(item, key_hint=key_hint, depth=depth + 1) for item in value]
    if isinstance(value, tuple):
        return tuple(_scrub_value(item, key_hint=key_hint, depth=depth + 1) for item in value)
    if isinstance(value, str):
        return _scrub_string(value)
    return value


def scrub_sentry_event(event: dict[str, Any], _hint: Any = None) -> dict[str, Any]:
    """before_send hook: strip request bodies, auth headers, cookies, tokens, and PHI."""
    if not isinstance(event, dict):
        return event

    req = event.get("request")
    if isinstance(req, dict):
        req.pop("data", None)
        req.pop("cookies", None)
        req.pop("env", None)
        headers = req.get("headers")
        if isinstance(headers, dict):
            req["headers"] = {
                k: (_FILTERED if str(k).lower() in _SENSITIVE_HEADER_KEYS or _is_sensitive_key(str(k)) else _scrub_value(v, key_hint=str(k)))
                for k, v in headers.items()
            }
        if "query_string" in req:
            req["query_string"] = _scrub_value(req["query_string"])

    user = event.get("user")
    if isinstance(user, dict):
        for pii_key in _USER_PII_KEYS:
            user.pop(pii_key, None)

    for section in ("extra", "contexts", "tags", "breadcrumbs", "exception", "logentry"):
        if section in event:
            event[section] = _scrub_value(event[section])

    if "message" in event and isinstance(event["message"], str):
        event["message"] = _scrub_string(event["message"])

    return event


def init_sentry() -> bool:
    """Initialize Sentry with Flask + Celery integrations when SENTRY_DSN is set."""
    global _sentry_initialized
    if _sentry_initialized:
        return True

    dsn = os.getenv("SENTRY_DSN", "").strip()
    if not dsn:
        return False

    import sentry_sdk
    from sentry_sdk.consts import DEFAULT_OPTIONS
    from sentry_sdk.integrations.celery import CeleryIntegration
    from sentry_sdk.integrations.flask import FlaskIntegration

    init_kwargs: dict[str, Any] = {
        "dsn": dsn,
        "integrations": [FlaskIntegration(), CeleryIntegration()],
        "before_send": scrub_sentry_event,
        "environment": os.getenv("APP_ENV", "development").strip() or "development",
    }
    if "send_default_pii" in DEFAULT_OPTIONS:
        init_kwargs["send_default_pii"] = False
    if "include_local_variables" in DEFAULT_OPTIONS:
        init_kwargs["include_local_variables"] = False

    sentry_sdk.init(**init_kwargs)
    _sentry_initialized = True
    logger.info("Sentry error tracking initialized (PII disabled)")
    return True
