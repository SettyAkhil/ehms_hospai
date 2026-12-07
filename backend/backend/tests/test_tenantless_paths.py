"""Paths that start before any hospital is known (public card link, WhatsApp webhook, delivery receipts, background tasks).

Under row-level security each of these must still work, and must still never cross hospitals. They need the two-role database with
the policies (deploy/db/01_ and 02_*.sql) and skip otherwise; the task decorator and the route audit run anywhere.
"""
import logging
import re
import uuid

import pytest

from utils import database as db
from test_row_level_security import needs_rls   # noqa: F401  (skips without the RLS database)


@pytest.fixture
def second_hospital():
    tag = uuid.uuid4().hex[:8]
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO hospitals (code, name, status) VALUES (%s, 'tenantless test', 'active') RETURNING id", (f"tl-{tag}",))
        other = cur.fetchone()[0]
    yield {"id": other, "tag": tag}
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        for table in ("communication_authorizations", "patient_messages", "patient_card_tokens"):
            cur.execute(f"DELETE FROM {table} WHERE hospital_id = %s", (other,))
        cur.execute("DELETE FROM patients WHERE hospital_id = %s", (other,))
        cur.execute("DELETE FROM hospitals WHERE id = %s", (other,))


def _owner(sql, params=()):
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        try:
            return cur.fetchall()
        except Exception:
            return None


def _patient(hospital_id, phone, tag):
    pid = f"TL-{tag}-{hospital_id}"
    _owner("INSERT INTO patients (patient_id, name, last_name, phone, hospital_id) VALUES (%s, 'Tl', 'Test', %s, %s)", (pid, phone, hospital_id))
    return pid


# ---------------------------------------------------------------- public patient card ----------------------------

@needs_rls
def test_a_card_token_finds_its_hospital_and_the_request_continues_as_it(second_hospital):
    h = second_hospital
    pid = _patient(h["id"], "9000000001", h["tag"])
    token = uuid.uuid4().hex
    _owner("INSERT INTO patient_card_tokens (hospital_id, patient_id, token) VALUES (%s, %s, %s)", (h["id"], pid, token))
    db.clear_current_tenant()
    assert db.resolve_card_token(token) == (h["id"], pid)
    assert db.get_current_tenant() == h["id"]                  # the rest of the request runs as that hospital
    assert _owner("SELECT last_used_at IS NOT NULL FROM patient_card_tokens WHERE token = %s", (token,))[0][0] is True
    db.clear_current_tenant()


@needs_rls
def test_a_revoked_or_unknown_card_token_finds_nothing_and_sets_no_tenant(second_hospital):
    h = second_hospital
    token = uuid.uuid4().hex
    _owner("INSERT INTO patient_card_tokens (hospital_id, patient_id, token, revoked_at) VALUES (%s, 'x', %s, NOW())", (h["id"], token))
    db.clear_current_tenant()
    assert db.resolve_card_token(token) is None
    assert db.resolve_card_token(uuid.uuid4().hex) is None
    assert db.resolve_card_token("short") is None
    assert db.get_current_tenant() is None


@needs_rls
def test_the_card_lookup_does_not_make_the_token_table_readable(second_hospital):
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM patient_card_tokens")
        assert cur.fetchone()[0] == 0


# ---------------------------------------------------------------- delivery receipts ------------------------------

@needs_rls
def test_a_delivery_receipt_updates_the_message_it_names_and_never_goes_backwards(second_hospital):
    h = second_hospital
    sid = f"SM{h['tag']}"
    _owner("INSERT INTO patient_messages (hospital_id, patient_id, channel, kind, body, status, provider_sid) VALUES (%s, 'p', 'whatsapp', 'info', 'b', 'sent', %s)", (h["id"], sid))
    assert db.update_patient_message_delivery(sid, "delivered") is True
    assert _owner("SELECT status FROM patient_messages WHERE provider_sid = %s", (sid,))[0][0] == "delivered"
    assert db.update_patient_message_delivery(sid, "sent") is True                # arrives late: ignored, not an error
    assert _owner("SELECT status FROM patient_messages WHERE provider_sid = %s", (sid,))[0][0] == "delivered"
    assert db.update_patient_message_delivery(sid, "failed", "30008") is True     # "failed" ranks below "delivered": ignored too
    assert _owner("SELECT status, error_code FROM patient_messages WHERE provider_sid = %s", (sid,))[0] in (("delivered", None), ["delivered", None])
    assert db.update_patient_message_delivery(sid, "read") is True                 # a later stage does apply
    assert _owner("SELECT status FROM patient_messages WHERE provider_sid = %s", (sid,))[0][0] == "read"
    assert db.update_patient_message_delivery("SM-no-such-message", "read") is False


@needs_rls
def test_the_receipt_function_cannot_be_used_to_read_messages(second_hospital):
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM patient_messages")
        assert cur.fetchone()[0] == 0


# ---------------------------------------------------------------- WhatsApp webhook -------------------------------

@needs_rls
def test_a_stop_reply_withdraws_consent_in_every_hospital_the_number_is_in(second_hospital):
    from modules.patient360.service import record_opt_out_by_phone
    h = second_hospital
    phone = f"98{uuid.uuid4().int % 10**8:08d}"
    p1 = _patient(1, phone, h["tag"])
    p2 = _patient(h["id"], phone, h["tag"])
    try:
        db.clear_current_tenant()
        assert record_opt_out_by_phone(phone) == 2
        rows = _owner("SELECT hospital_id, patient_id FROM communication_authorizations WHERE patient_id IN (%s, %s) AND status = 'withdrawn'", (p1, p2))
        assert sorted(tuple(r) for r in rows) == sorted([(1, p1), (h["id"], p2)])
    finally:
        _owner("DELETE FROM communication_authorizations WHERE patient_id IN (%s, %s)", (p1, p2))
        _owner("DELETE FROM patients WHERE patient_id = %s", (p1,))


@needs_rls
def test_a_whatsapp_reply_from_an_unknown_open_request_is_recorded_in_the_patients_own_hospital(second_hospital):
    from modules.whatsapp import routes as wa
    h = second_hospital
    phone = f"97{uuid.uuid4().int % 10**8:08d}"
    pid = _patient(h["id"], phone, h["tag"])
    sent = []
    try:
        db.clear_current_tenant()
        wa.handle_incoming_message(phone, "headache since morning", reply=lambda to, body: sent.append((to, body)))
        assert sent, "the patient is thanked"
        msgs = _owner("SELECT hospital_id, patient_id, kind FROM patient_messages WHERE patient_id = %s", (pid,))
        assert [tuple(r) for r in msgs] == [(h["id"], pid, "symptoms")]                            # written inside the patient's hospital, not hospital 1
        assert _owner("SELECT symptoms FROM patients WHERE patient_id = %s", (pid,))[0][0] == "headache since morning"
    finally:
        _owner("DELETE FROM patient_messages WHERE patient_id = %s", (pid,))
        _owner("DELETE FROM patient_feedback WHERE phone_number = %s", (phone,))


@needs_rls
def test_a_reply_from_a_number_nobody_has_writes_no_patient_data(second_hospital):
    from modules.whatsapp import routes as wa
    phone = f"96{uuid.uuid4().int % 10**8:08d}"
    db.clear_current_tenant()
    wa.handle_incoming_message(phone, "hello", reply=lambda to, body: None)
    assert _owner("SELECT count(*) FROM patient_messages WHERE phone = %s", (phone,))[0][0] == 0
    _owner("DELETE FROM patient_feedback WHERE phone_number = %s", (phone,))


# ---------------------------------------------------------------- background tasks -------------------------------

def test_a_task_runs_inside_the_hospital_it_was_queued_for():
    seen = {}

    @db.for_hospital
    def task(job_id, hospital_id=None):
        seen["tenant"] = db.get_current_tenant()
        return job_id

    db.clear_current_tenant()
    assert task(5, hospital_id=3) == 5 and seen["tenant"] == 3
    assert db.get_current_tenant() is None                      # and leaves nothing behind
    assert task(6, 4) == 6 and seen["tenant"] == 4              # positional works too


def test_a_task_run_inside_a_request_uses_that_requests_hospital():
    seen = {}

    @db.for_hospital
    def task(job_id, hospital_id=None):
        seen["tenant"] = db.get_current_tenant()

    with db.tenant_scope(9):
        task(1)
    assert seen["tenant"] == 9


def test_a_task_with_no_hospital_refuses_instead_of_working_on_nothing():
    @db.for_hospital
    def task(job_id, hospital_id=None):
        raise AssertionError("must not run")

    db.clear_current_tenant()
    with pytest.raises(db.TenantMissing):
        task(1)


def test_every_background_task_declares_its_hospital():
    import inspect
    from core import tasks as core_tasks
    from modules.bulk_import import tasks as bulk_tasks
    for module in (core_tasks, bulk_tasks):
        for name, obj in vars(module).items():
            if name.endswith("_task") and hasattr(obj, "delay"):
                params = inspect.signature(obj.run).parameters
                assert "hospital_id" in params, f"{name} must take hospital_id so it runs inside its hospital"
                assert hasattr(obj.run, "__wrapped__"), f"{name} must be decorated with @for_hospital"


def test_every_place_a_task_is_queued_passes_the_hospital():
    import ast
    import pathlib
    backend = pathlib.Path(__file__).resolve().parents[1]
    offenders, seen = [], 0
    for path in backend.rglob("*.py"):
        if any(part in ("tests", "__pycache__") for part in path.parts):
            continue
        try:
            tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            is_delay = isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "delay"
            if is_delay and ast.unparse(node.func.value).endswith("_task"):
                seen += 1
                if "hospital_id" not in {k.arg for k in node.keywords}:
                    offenders.append(f"{path.relative_to(backend)}:{node.lineno}: {ast.unparse(node.func.value)}.delay(...)")
    assert seen >= 7, "expected to find the queued tasks"
    assert not offenders, "queue tasks with hospital_id=...: " + "; ".join(offenders)


# ---------------------------------------------------------------- the audit that finds the next one ---------------

def test_no_get_route_runs_a_statement_without_a_hospital(monkeypatch, caplog):
    """Calls every GET route, signed in and anonymous, and fails if any database statement ran with no tenant that nobody said was
    deliberate (tenant=None). New routes that forget their hospital are caught here, not in production."""
    import app as app_module
    import core.auth as core_auth
    import shared.session_auth as sa
    from core.auth import SESSION_COOKIE_NAME

    user = {"id": 1, "username": "audit", "hospital_id": 1, "user_type": "admin", "role_key": "ROLE_ADMIN", "role": "admin",
            "permissions": ["*"], "module_access": ["*"]}
    monkeypatch.setattr(core_auth, "get_session_user", lambda token: user if token == "ok" else None)
    monkeypatch.setattr(sa, "get_session_user", core_auth.get_session_user)
    app_module.app.config["TESTING"] = True
    fill = lambda rule: re.sub(r"<(?:int:)?[^>]+>", lambda m: "1" if "int:" in m.group(0) else "x", rule)
    rules = [r for r in app_module.app.url_map.iter_rules() if "GET" in r.methods and r.endpoint != "static"]
    assert len(rules) > 100

    caplog.set_level(logging.WARNING, logger="utils.database")
    for signed_in in (True, False):
        with app_module.app.test_client() as client:
            if signed_in:
                client.set_cookie(SESSION_COOKIE_NAME, "ok")
            for rule in rules:
                try:
                    client.get(fill(rule.rule), headers={"X-Hospital-Code": "hosp-default"})
                except Exception:
                    pass
    sites = sorted({r.getMessage().split(" at ", 1)[1] for r in caplog.records if "no hospital (tenant)" in r.getMessage()})
    assert not sites, "database statements with no hospital:\n  " + "\n  ".join(sites)


# ---------------------------------------------------------------- logout and platform administration --------------

def _user_and_session(hospital_id, tag, token_hash=None, access_role="clinician"):
    username = f"tl_{tag}_{hospital_id}"
    uid = _owner("INSERT INTO users (username, password_hash, full_name, role, access_role, status, hospital_id) "
                 "VALUES (%s, 'old-hash', 'Tl', 'staff', %s, 'active', %s) RETURNING id", (username, access_role, hospital_id))[0][0]
    if token_hash:
        _owner("INSERT INTO sessions (user_id, hospital_id, token_hash, expires_at) VALUES (%s, %s, %s, NOW() + interval '1 hour')", (uid, hospital_id, token_hash))
    return uid, username


def _drop_users(tag):
    _owner("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE %s)", (f"tl_{tag}_%",))
    _owner("DELETE FROM users WHERE username LIKE %s", (f"tl_{tag}_%",))


@needs_rls
def test_logout_removes_exactly_that_session(second_hospital):
    from core import auth
    h = second_hospital
    token, other = f"tok-{h['tag']}", f"tok-other-{h['tag']}"
    uid, _ = _user_and_session(1, h["tag"], auth._hash_session_token(token))
    _owner("INSERT INTO sessions (user_id, hospital_id, token_hash, expires_at) VALUES (%s, 1, %s, NOW() + interval '1 hour')", (uid, auth._hash_session_token(other)))
    try:
        db.clear_current_tenant()
        auth.delete_session(token)
        left = {r[0] for r in _owner("SELECT token_hash FROM sessions WHERE user_id = %s", (uid,))}
        assert left == {auth._hash_session_token(other)}        # that session is gone, the user's other one is not touched
        auth.delete_session("no-such-token")                    # unknown token: no error
        auth.delete_session(None)
    finally:
        _drop_users(h["tag"])


@needs_rls
def test_the_logout_function_cannot_be_used_to_read_or_list_sessions(second_hospital):
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM sessions")
        assert cur.fetchone()[0] == 0
        cur.execute("SELECT public.auth_end_session('nothing-matches-this')")
        assert cur.fetchone()[0] is False


@needs_rls
def test_disabling_a_hospital_ends_its_sessions_and_only_its_own(second_hospital):
    h = second_hospital
    code = _owner("SELECT code FROM hospitals WHERE id = %s", (h["id"],))[0][0]
    _, _ = _user_and_session(h["id"], h["tag"], f"tok-b-{h['tag']}")
    _, _ = _user_and_session(1, h["tag"], f"tok-a-{h['tag']}")
    try:
        db.clear_current_tenant()
        assert db.set_hospital_status(code, "inactive", "test") is True
        assert _owner("SELECT status FROM hospitals WHERE id = %s", (h["id"],))[0][0] == "inactive"
        assert _owner("SELECT count(*) FROM sessions WHERE hospital_id = %s", (h["id"],))[0][0] == 0
        assert _owner("SELECT count(*) FROM sessions WHERE token_hash = %s", (f"tok-a-{h['tag']}",))[0][0] == 1
        assert db.set_hospital_status(code, "active") is True
        assert _owner("SELECT status FROM hospitals WHERE id = %s", (h["id"],))[0][0] == "active"
    finally:
        _drop_users(h["tag"])


@needs_rls
def test_a_platform_administrator_can_reset_a_hospital_admins_password(second_hospital):
    from core import auth
    h = second_hospital
    _, name_b = _user_and_session(h["id"], h["tag"], f"tok-r-{h['tag']}", access_role="owner")
    try:
        db.clear_current_tenant()
        result = auth.reset_hospital_admin_password(h["id"], name_b, "Zx9!kLm#2Qrt7vW")
        assert result.get("success") is True, result
        assert _owner("SELECT password_hash <> 'old-hash' FROM users WHERE username = %s", (name_b,))[0][0] is True
        assert _owner("SELECT count(*) FROM sessions WHERE token_hash = %s", (f"tok-r-{h['tag']}",))[0][0] == 0      # old sessions end
        wrong = auth.reset_hospital_admin_password(h["id"], "no_such_user", "Zx9!kLm#2Qrt7vW")
        assert wrong.get("success") is False
    finally:
        _drop_users(h["tag"])


@needs_rls
def test_the_whatsapp_provider_settings_are_readable_without_a_hospital():
    db.clear_current_tenant()
    row = db.get_whatsapp_settings()           # one installation-wide row (or none): must not raise, with or without a hospital
    assert row is None or isinstance(row, dict)


# ---------------------------------------------------------------- clinical endpoints need a signed-in user -----------

def test_the_medicine_suggestion_endpoint_requires_a_signed_in_user_with_patient_access(monkeypatch):
    import app as app_module
    import shared.session_auth as sa
    from core.auth import SESSION_COOKIE_NAME

    app_module.app.config["TESTING"] = True
    body = {"current_symptoms": "fever", "allergies": []}
    with app_module.app.test_client() as client:
        assert client.post("/api/ai/suggest-medications", json=body).status_code == 401           # anonymous: refused
    monkeypatch.setattr(sa, "get_session_user", lambda token: {"id": 1, "username": "x", "hospital_id": 1, "permissions": ["billing.read"]} if token == "ok" else None)
    with app_module.app.test_client() as client:
        client.set_cookie(SESSION_COOKIE_NAME, "ok")
        assert client.post("/api/ai/suggest-medications", json=body).status_code == 403           # signed in, but no patient access
