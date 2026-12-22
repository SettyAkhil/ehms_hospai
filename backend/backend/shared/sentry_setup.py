"""Optional Sentry initialization (only when SENTRY_DSN is set) with PHI/secret scrubbing."""
import os
import re

_SCRUB_KEYS = {
    "password",
    "password_hash",
    "token",
    "access_token",
    "session_token",
    "mfa_token",
    "secret",
    "api_key",
    "authorization",
    "cookie",
    "aadhaar",
    "aadhar",
    "phone",
    "mobile",
    "patient_name",
    "full_name",
    "email",
}


def scrub_event(event: dict, hint: dict | None = None) -> dict:
    """Strip patient PII, Aadhaar numbers, phone numbers, and auth tokens before sending to Sentry."""
    def _scrub_obj(obj):
        if isinstance(obj, dict):
            cleaned = {}
            for k, v in obj.items():
                if str(k).lower() in _SCRUB_KEYS:
                    cleaned[k] = "[Filtered]"
                else:
                    cleaned[k] = _scrub_obj(v)
            return cleaned
        if isinstance(obj, list):
            return [_scrub_obj(x) for x in obj]
        if isinstance(obj, str):
            # Mask 12-digit Aadhaar-like numbers and Bearer tokens
            s = re.sub(r"\b\d{4}[\s-]?\d{4}[\s-]?\d{4}\b", "[REDACTED_ID]", obj)
            s = re.sub(r"Bearer\s+[A-Za-z0-9._-]+", "Bearer [Filtered]", s, flags=re.IGNORECASE)
            return s
        return obj

    if not isinstance(event, dict):
        return event
    if "user" in event and isinstance(event["user"], dict):
        event["user"] = {"id": event["user"].get("id")}
    if "request" in event and isinstance(event["request"], dict):
        event["request"] = _scrub_obj(event["request"])
    if "extra" in event:
        event["extra"] = _scrub_obj(event["extra"])
    return event


def init_sentry() -> bool:
    dsn = (os.getenv("SENTRY_DSN") or "").strip()
    if not dsn:
        return False
    try:
        import sentry_sdk
        from sentry_sdk.integrations.celery import CeleryIntegration
        from sentry_sdk.integrations.flask import FlaskIntegration

        sentry_sdk.init(
            dsn=dsn,
            integrations=[FlaskIntegration(), CeleryIntegration()],
            send_default_pii=False,
            before_send=scrub_event,
            traces_sample_rate=float(os.getenv("SENTRY_TRACES_SAMPLE_RATE", "0.05") or 0.05),
        )
        return True
    except ImportError:
        return False
