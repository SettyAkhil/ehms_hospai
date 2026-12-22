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
import re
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


def evaluated_names(items) -> list:
    """The medicine names that were actually evaluated, in the form kept in the token."""
    names = [str(i.get("medicine") or i.get("drug_name") or i.get("name") or "").strip()[:80] for i in items or []]
    return [n for n in names if n][:60]


def name_mode() -> str:
    """How strictly the dispensed names must match the evaluated ones: enforce | warn (log, default) | off."""
    value = os.getenv("SMARTRX_CLEARANCE_NAME_MATCH", "warn").strip().lower()
    return value if value in ("enforce", "warn", "off") else "warn"


def _words(name: str) -> set:
    # words only: a strength such as "500mg" is shared by unrelated drugs and says nothing about which drug it is
    return {w for w in re.findall(r"[a-z0-9]+", str(name).lower()) if len(w) >= 3 and not any(c.isdigit() for c in w)}


def uncovered(evaluated, dispensed) -> list:
    """Dispensed medicine names that share no drug word with anything that was evaluated."""
    known = [_words(n) for n in evaluated or []]
    return [d for d in dispensed if not any(_words(d) & k for k in known)]


def visit_number(encounter_id):
    """The server's own visit number from "ENC-12" or "12"; None for ids the server did not issue."""
    match = re.fullmatch(r"(?:ENC-)?(\d{1,9})", str(encounter_id or "").strip())
    return int(match.group(1)) if match else None


def issue(hospital_id, user_id, patient_id, evaluated=None, encounter_id=None, now=None) -> str:
    names = [str(n)[:80] for n in (evaluated or [])][:60]
    payload = {"h": hospital_id, "u": str(user_id or ""), "p": str(patient_id), "e": names, "v": visit_number(encounter_id),
               "exp": int((now if now is not None else time.time()) + TOKEN_TTL_SECONDS)}
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    return f"{raw}.{hmac.new(_secret(), raw.encode(), hashlib.sha256).hexdigest()}"


def verify(token, hospital_id, user_id, patient_id, now=None, visit=None):
    """Return (ok, reason, evaluated_names)."""
    if not token or not isinstance(token, str) or "." not in token:
        return False, "missing", []
    raw, _, sig = token.rpartition(".")
    if not hmac.compare_digest(sig, hmac.new(_secret(), raw.encode(), hashlib.sha256).hexdigest()):
        return False, "invalid", []
    try:
        payload = json.loads(base64.urlsafe_b64decode(raw.encode()))
    except Exception:  # noqa: BLE001
        return False, "invalid", []
    if payload.get("exp", 0) < (now if now is not None else time.time()):
        return False, "expired", []
    if payload.get("h") != hospital_id or payload.get("u") != str(user_id or "") or payload.get("p") != str(patient_id):
        return False, "mismatch", []
    if visit is not None and payload.get("v") is not None and payload["v"] != visit:
        return False, "other_visit", []
    return True, "ok", list(payload.get("e") or [])
