"""Signed, short-lived "SmartRx clearance" token.

The server evaluates a prescription and, only if nothing critical is left unacknowledged (or the prescriber has recorded an
audited "engine unavailable" override), signs a token bound to the hospital, the prescriber and the patient. The pharmacy API
requires that token for a doctor's prescription, so a script that skips the screen cannot create a prescription that never
went through the check.

Honest limit: this guards what the server stores. It cannot stop a client from keeping its own local copy of a queue.
"""
import base64
import hashlib
import hmac
import json
import os
import time

TOKEN_TTL_SECONDS = 15 * 60
_EPHEMERAL = os.urandom(32)   # development only: tokens then do not survive a restart, which is the safe direction


def mode() -> str:
    """enforce (default) | warn (log only) | off."""
    value = os.getenv("SMARTRX_CLEARANCE_MODE", "enforce").strip().lower()
    return value if value in ("enforce", "warn", "off") else "enforce"


def _secret() -> bytes:
    secret = os.getenv("SMARTRX_TOKEN_SECRET") or os.getenv("SESSION_PEPPER")
    if secret:
        return secret.encode("utf-8")
    if os.getenv("APP_ENV", "").strip().lower() == "production":
        raise RuntimeError("SMARTRX_TOKEN_SECRET or SESSION_PEPPER must be set in production")
    return _EPHEMERAL


def fingerprint(items) -> str:
    """Order- and case-insensitive digest of the medicine names that were evaluated."""
    names = sorted((str(i.get("drug_name") or i.get("name") or "")).strip().lower() for i in items or [])
    return hashlib.sha256("|".join(names).encode()).hexdigest()[:32]


def issue(hospital_id, user_id, patient_id, evaluation_basis: str, now=None) -> str:
    payload = {"h": hospital_id, "u": str(user_id or ""), "p": str(patient_id), "b": evaluation_basis,
               "exp": int((now if now is not None else time.time()) + TOKEN_TTL_SECONDS)}
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    return f"{raw}.{hmac.new(_secret(), raw.encode(), hashlib.sha256).hexdigest()}"


def verify(token, hospital_id, user_id, patient_id, now=None):
    """Return (ok, reason)."""
    if not token or not isinstance(token, str) or "." not in token:
        return False, "missing"
    raw, _, sig = token.rpartition(".")
    if not hmac.compare_digest(sig, hmac.new(_secret(), raw.encode(), hashlib.sha256).hexdigest()):
        return False, "invalid"
    try:
        payload = json.loads(base64.urlsafe_b64decode(raw.encode()))
    except Exception:  # noqa: BLE001
        return False, "invalid"
    if payload.get("exp", 0) < (now if now is not None else time.time()):
        return False, "expired"
    if payload.get("h") != hospital_id or payload.get("u") != str(user_id or "") or payload.get("p") != str(patient_id):
        return False, "mismatch"
    return True, "ok"
