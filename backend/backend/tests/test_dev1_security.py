"""Tests for Dev 1 Backend Security tasks (D1-1 through D1-4)."""
import os
import sys

import bcrypt
import pyotp
import pytest
from cryptography.fernet import Fernet
from flask import Flask

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import core.auth as auth  # noqa: E402
import core.secrets as secrets_mod  # noqa: E402
from core.mfa import (  # noqa: E402
    disable_mfa,
    enroll_totp,
    is_mfa_enabled,
    role_requires_mfa,
    verify_and_enable_totp,
    verify_mfa_challenge,
)
from shared.responses import paginate_collection  # noqa: E402


# ── D1-1: Encryption key removal & rotation ──────────────────────────────────


def test_secrets_no_fallback_when_unset(monkeypatch):
    monkeypatch.delenv("SETTINGS_ENCRYPTION_KEY", raising=False)
    assert secrets_mod.encryption_configured() is False
    with pytest.raises(RuntimeError, match="SETTINGS_ENCRYPTION_KEY"):
        secrets_mod.encrypt_secret("top-secret")
    with pytest.raises(RuntimeError, match="SETTINGS_ENCRYPTION_KEY"):
        secrets_mod.decrypt_secret("gAAAAAB...")


def test_secrets_roundtrip_and_rotation(monkeypatch):
    old_key = Fernet.generate_key().decode()
    new_key = Fernet.generate_key().decode()
    monkeypatch.setenv("SETTINGS_ENCRYPTION_KEY", old_key)
    assert secrets_mod.encryption_configured() is True
    ct = secrets_mod.encrypt_secret("twilio-auth-123")
    assert secrets_mod.decrypt_secret(ct) == "twilio-auth-123"

    # Dry-run & real rotation on a fake DB table
    from scripts.rotate_settings_key import rotate_secrets

    class _FakeCur:
        def __init__(self, store):
            self.store = store
            self._rows = []

        def execute(self, sql, params=()):
            low = sql.lower()
            if "information_schema" in low or "sqlite_master" in low:
                self._rows = [(1,)]
            elif low.startswith("select id, auth_token_encrypted from whatsapp_settings"):
                self._rows = list(self.store["whatsapp_settings"])
            elif low.startswith("select id, totp_secret_encrypted from user_mfa"):
                self._rows = []
            elif low.startswith("update whatsapp_settings"):
                new_ct, rid = params
                for i, (r_id, _) in enumerate(self.store["whatsapp_settings"]):
                    if r_id == rid:
                        self.store["whatsapp_settings"][i] = (r_id, new_ct)

        def fetchall(self):
            return list(self._rows)

        def fetchone(self):
            return self._rows[0] if self._rows else None

    class _FakeConn:
        def __init__(self, store):
            self.store = store
            self.committed = False

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def cursor(self):
            return _FakeCur(self.store)

        def commit(self):
            self.committed = True

    store = {"whatsapp_settings": [(1, ct)]}
    import utils.database as db_mod
    monkeypatch.setattr(db_mod, "get_connection", lambda: _FakeConn(store))
    monkeypatch.setattr(db_mod, "tables_exist", lambda cur, *t: t[0] == "whatsapp_settings")

    dry = rotate_secrets(old_key, new_key, dry_run=True)
    assert dry["rotated"] == 1
    assert store["whatsapp_settings"][0][1] == ct  # dry-run wrote nothing

    real = rotate_secrets(old_key, new_key, dry_run=False)
    assert real["rotated"] == 1
    new_ct = store["whatsapp_settings"][0][1]
    assert new_ct != ct
    assert Fernet(new_key.encode()).decrypt(new_ct.encode()).decode() == "twilio-auth-123"


# ── D1-2: Per-account lockout & Redis-unreachable limiter ────────────────────


def test_account_lockout_and_unlock(monkeypatch):
    auth._clear_all_lockouts()
    pw_hash = bcrypt.hashpw(b"Right!Pass9", bcrypt.gensalt(4)).decode()
    user_row = {
        "id": 42, "hospital_id": 1, "username": "nurse.amy", "password_hash": pw_hash,
        "role": "staff", "role_key": "ROLE_NURSE", "access_role": "nurse", "user_type": "normal",
        "module_access": "[]", "job_role": "Nurse", "full_name": "Nurse Amy", "email": "amy@h.test",
        "phone": "", "employee_id": "N-42", "status": "active", "hospital_code": "H1",
        "hospital_status": "active", "assigned_role_status": "active",
    }

    class _Cur:
        def execute(self, sql, params=()):
            self._rows = [user_row] if "from users" in sql.lower() else []

        def fetchall(self):
            return list(self._rows)

        def fetchone(self):
            return self._rows[0] if self._rows else None

    class _Conn:
        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def cursor(self):
            return _Cur()

    monkeypatch.setattr(auth, "get_connection", lambda: _Conn())
    monkeypatch.setattr(auth, "resolve_hospital_id", lambda *a, **k: 1)

    now = [1000.0]
    monkeypatch.setattr(auth._time, "time", lambda: now[0])

    # 5 wrong attempts lock the account
    for _ in range(5):
        assert auth.authenticate("nurse.amy", "Wrong!Pass", hospital_id=1) is None

    assert auth._is_account_locked(1, 42, now=now[0]) is True
    # Correct password during lock is refused with the same None response
    assert auth.authenticate("nurse.amy", "Right!Pass9", hospital_id=1) is None

    # After 15+ minutes, account unlocks and succeeds
    now[0] += 905.0
    assert auth._is_account_locked(1, 42, now=now[0]) is False
    ok = auth.authenticate("nurse.amy", "Right!Pass9", hospital_id=1)
    assert ok is not None and ok["username"] == "nurse.amy"


def test_limiter_fails_open_when_redis_unreachable():
    from flask_limiter import Limiter
    from flask_limiter.util import get_remote_address

    test_app = Flask(__name__)
    lim = Limiter(
        key_func=get_remote_address,
        app=test_app,
        storage_uri="redis://127.0.0.1:59999",
        swallow_errors=True,
    )

    @test_app.post("/ping")
    @lim.limit("5 per minute")
    def _ping():
        return {"ok": True}

    resp = test_app.test_client().post("/ping")
    assert resp.status_code == 200


# ── D1-3: Pagination caps ────────────────────────────────────────────────────


def test_paginate_collection_caps_at_200():
    test_app = Flask(__name__)
    rows = [{"id": i} for i in range(250)]

    @test_app.get("/items")
    def _items():
        return paginate_collection(rows, "items")

    client = test_app.test_client()
    # Over-limit is clamped to 200
    r_capped = client.get("/items?limit=999&offset=10").get_json()
    assert r_capped["limit"] == 200
    assert r_capped["offset"] == 10
    assert r_capped["total"] == 250
    assert len(r_capped["items"]) == 200
    assert r_capped["items"][0]["id"] == 10

    # No params keeps legacy shape + deprecation header
    r_legacy = client.get("/items")
    assert "X-Pagination-Deprecated" in r_legacy.headers
    assert len(r_legacy.get_json()["items"]) == 250


# ── D1-4: TOTP MFA & recovery codes ──────────────────────────────────────────


def test_mfa_role_enforcement_env(monkeypatch):
    monkeypatch.setenv("MFA_REQUIRED_ROLES", "")
    assert role_requires_mfa({"role_key": "ROLE_ADMIN"}) is False
    monkeypatch.setenv("MFA_REQUIRED_ROLES", "ROLE_ADMIN,ROLE_DOCTOR")
    assert role_requires_mfa({"role_key": "ROLE_ADMIN"}) is True
    assert role_requires_mfa({"role_key": "ROLE_RECEPTION"}) is False


def test_mfa_enroll_challenge_and_one_time_recovery(hospital_one, monkeypatch):
    if not os.getenv("DATABASE_URL"):
        pytest.skip("DATABASE_URL not set")
    monkeypatch.setenv("SETTINGS_ENCRYPTION_KEY", Fernet.generate_key().decode())

    uid = 999901
    disable_mfa(1, uid)
    try:
        enrolled = enroll_totp(1, uid, "mfa.test")
        assert "otpauth://totp/" in enrolled["otpauth_uri"]
        assert is_mfa_enabled(1, uid) is False

        # Wrong code fails
        assert verify_and_enable_totp(1, uid, "000000") is None

        # Valid TOTP enables MFA and returns 10 recovery codes
        code = pyotp.TOTP(enrolled["secret"]).now()
        recovery_codes = verify_and_enable_totp(1, uid, code)
        assert recovery_codes is not None and len(recovery_codes) == 10
        assert is_mfa_enabled(1, uid) is True

        # TOTP challenge passes
        ok, method = verify_mfa_challenge(1, uid, pyotp.TOTP(enrolled["secret"]).now())
        assert ok is True and method == "totp"

        # Recovery code works once, fails second time
        rc = recovery_codes[0]
        ok1, m1 = verify_mfa_challenge(1, uid, rc)
        assert ok1 is True and m1 == "recovery_code"
        ok2, _ = verify_mfa_challenge(1, uid, rc)
        assert ok2 is False
    finally:
        disable_mfa(1, uid)
