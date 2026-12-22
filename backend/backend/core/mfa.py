"""TOTP Multi-Factor Authentication (MFA) helpers, encrypted secret storage, and recovery codes."""
import hashlib
import hmac
import json
import os
import secrets
import time
import base64

import pyotp

from core.secrets import decrypt_secret, encrypt_secret
from utils.database import get_connection, tables_exist

MFA_TOKEN_TTL_SECONDS = 300


def ensure_mfa_tables() -> None:
    with get_connection() as conn:
        cur = conn.cursor()
        if tables_exist(cur, "user_mfa", "user_mfa_recovery_codes"):
            return
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS user_mfa (
                id SERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                totp_secret_encrypted TEXT NOT NULL,
                enabled BOOLEAN NOT NULL DEFAULT FALSE,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                enabled_at TIMESTAMP,
                UNIQUE (hospital_id, user_id)
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS user_mfa_recovery_codes (
                id SERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                code_hash TEXT NOT NULL,
                used_at TIMESTAMP
            )
            """
        )
        cur.execute(
            "CREATE INDEX IF NOT EXISTS idx_mfa_recovery_user ON user_mfa_recovery_codes (hospital_id, user_id)"
        )
        conn.commit()


_EPHEMERAL_MFA_PEPPER = os.urandom(32)


def _token_secret() -> bytes:
    pepper = os.getenv("SESSION_PEPPER")
    if pepper:
        return pepper.encode("utf-8")
    if os.getenv("APP_ENV", "").strip().lower() == "production":
        raise RuntimeError("SESSION_PEPPER must be set in production for MFA tokens")
    return _EPHEMERAL_MFA_PEPPER


def create_mfa_token(user: dict, purpose: str = "challenge") -> str:
    payload = {
        "uid": user["id"],
        "hid": user["hospital_id"],
        "purpose": purpose,
        "exp": int(time.time()) + MFA_TOKEN_TTL_SECONDS,
    }
    raw = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode()
    sig = hmac.new(_token_secret(), raw.encode(), hashlib.sha256).hexdigest()
    return f"{raw}.{sig}"


def verify_mfa_token(token: str, expected_purpose: str | None = None) -> dict | None:
    if not token or "." not in token:
        return None
    try:
        raw, sig = token.rsplit(".", 1)
        expected_sig = hmac.new(_token_secret(), raw.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected_sig):
            return None
        payload = json.loads(base64.urlsafe_b64decode(raw.encode()).decode())
        if int(payload.get("exp") or 0) < int(time.time()):
            return None
        if expected_purpose and payload.get("purpose") != expected_purpose:
            return None
        return payload
    except Exception:
        return None


def role_requires_mfa(user: dict) -> bool:
    raw = os.getenv("MFA_REQUIRED_ROLES", "").strip()
    if not raw:
        return False
    required = {r.strip().upper() for r in raw.split(",") if r.strip()}
    candidates = {
        str(user.get("role_key") or "").strip().upper(),
        str(user.get("role") or "").strip().upper(),
        str(user.get("user_type") or "").strip().upper(),
        str(user.get("access_role") or "").strip().upper(),
    }
    return bool(required & candidates)


def _hash_recovery_code(code: str) -> str:
    clean = code.strip().upper().replace("-", "")
    return hashlib.sha256(clean.encode("utf-8")).hexdigest()


def is_mfa_enabled(hospital_id: int, user_id: int) -> bool:
    ensure_mfa_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT enabled FROM user_mfa WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        row = cur.fetchone()
        if not row:
            return False
        return bool(row["enabled"] if isinstance(row, dict) else row[0])


def enroll_totp(hospital_id: int, user_id: int, username: str) -> dict:
    ensure_mfa_tables()
    secret = pyotp.random_base32()
    enc = encrypt_secret(secret)
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO user_mfa (hospital_id, user_id, totp_secret_encrypted, enabled)
            VALUES (?, ?, ?, FALSE)
            ON CONFLICT (hospital_id, user_id)
            DO UPDATE SET totp_secret_encrypted = EXCLUDED.totp_secret_encrypted, enabled = FALSE
            """,
            (hospital_id, user_id, enc),
        )
        conn.commit()
    uri = pyotp.TOTP(secret).provisioning_uri(name=username or str(user_id), issuer_name="HospAI")
    return {"secret": secret, "otpauth_uri": uri}


def verify_and_enable_totp(hospital_id: int, user_id: int, code: str) -> list[str] | None:
    """Verify TOTP code, enable MFA, and generate 10 one-time recovery codes."""
    ensure_mfa_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT totp_secret_encrypted FROM user_mfa WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        row = cur.fetchone()
        if not row:
            return None
        enc = row["totp_secret_encrypted"] if isinstance(row, dict) else row[0]
        secret = decrypt_secret(enc)
        if not pyotp.TOTP(secret).verify(str(code or "").strip(), valid_window=1):
            return None

        codes = [f"{secrets.token_hex(2).upper()}-{secrets.token_hex(2).upper()}" for _ in range(10)]
        cur.execute(
            "UPDATE user_mfa SET enabled = TRUE, enabled_at = CURRENT_TIMESTAMP WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        cur.execute(
            "DELETE FROM user_mfa_recovery_codes WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        for c in codes:
            cur.execute(
                "INSERT INTO user_mfa_recovery_codes (hospital_id, user_id, code_hash) VALUES (?, ?, ?)",
                (hospital_id, user_id, _hash_recovery_code(c)),
            )
        conn.commit()
        return codes


def verify_mfa_challenge(hospital_id: int, user_id: int, code: str) -> tuple[bool, str]:
    """Verify either a 6-digit TOTP code or a one-time recovery code. Returns (ok, method)."""
    ensure_mfa_tables()
    clean = str(code or "").strip()
    if not clean:
        return False, "empty"

    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "SELECT totp_secret_encrypted, enabled FROM user_mfa WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        row = cur.fetchone()
        if not row:
            return False, "not_enrolled"
        enc = row["totp_secret_encrypted"] if isinstance(row, dict) else row[0]
        enabled = row["enabled"] if isinstance(row, dict) else row[1]
        if not enabled:
            return False, "not_enabled"

        secret = decrypt_secret(enc)
        if pyotp.TOTP(secret).verify(clean, valid_window=1):
            return True, "totp"

        # Try one-time recovery code
        code_hash = _hash_recovery_code(clean)
        cur.execute(
            """
            SELECT id FROM user_mfa_recovery_codes
            WHERE hospital_id = ? AND user_id = ? AND code_hash = ? AND used_at IS NULL
            LIMIT 1
            """,
            (hospital_id, user_id, code_hash),
        )
        rec = cur.fetchone()
        if rec:
            rec_id = rec["id"] if isinstance(rec, dict) else rec[0]
            cur.execute(
                "UPDATE user_mfa_recovery_codes SET used_at = CURRENT_TIMESTAMP WHERE id = ?",
                (rec_id,),
            )
            conn.commit()
            return True, "recovery_code"

    return False, "invalid"


def disable_mfa(hospital_id: int, user_id: int) -> bool:
    ensure_mfa_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute(
            "DELETE FROM user_mfa_recovery_codes WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        cur.execute(
            "DELETE FROM user_mfa WHERE hospital_id = ? AND user_id = ?",
            (hospital_id, user_id),
        )
        deleted = cur.rowcount > 0
        conn.commit()
        return deleted
