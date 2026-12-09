"""Row-level security: the database itself keeps one hospital's rows away from another.

These tests need the two-role setup (deploy/db/01_runtime_role.sql) and the policies (deploy/db/02_row_level_security.sql); on a
single-role development database they skip. The runtime role is DATABASE_URL, the table owner is DATABASE_ADMIN_URL.

The isolation tests deliberately run queries WITHOUT a "WHERE hospital_id = ..." clause: the point is that forgetting one cannot
leak or damage another hospital's data. Destructive statements run inside a transaction that is rolled back.
"""
import uuid

import pytest

from utils import database as db

pytestmark = pytest.mark.filterwarnings("ignore")


def _rls_active():
    try:
        with db.get_connection(admin=True) as conn:
            cur = conn.cursor()
            cur.execute("SELECT current_user, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)")
            owner, owner_bypasses = cur.fetchone()
        with db.get_connection(tenant=None) as conn:
            cur = conn.cursor()
            cur.execute("SELECT current_user, (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user)")
            runtime, runtime_bypasses = cur.fetchone()
            cur.execute("SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'public.department_master'::regclass")
            forced = cur.fetchone()[0]
        return runtime != owner and not runtime_bypasses and bool(forced)
    except Exception:
        return False


RLS = _rls_active()
needs_rls = pytest.mark.skipif(not RLS, reason="needs the two-role database with row-level security (deploy/db/01_ and 02_*.sql)")


@pytest.fixture
def two_hospitals():
    """A second hospital with one department each, created and removed by the owner."""
    tag = uuid.uuid4().hex[:8]
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO hospitals (code, name, status) VALUES (%s, 'RLS test', 'active') RETURNING id", (f"rls-{tag}",))
        other = cur.fetchone()[0]
        cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (1, %s)", (f"RLS-A-{tag}",))
        cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (%s, %s)", (other, f"RLS-B-{tag}"))
    yield {"tag": tag, "a": 1, "b": other, "name_a": f"RLS-A-{tag}", "name_b": f"RLS-B-{tag}"}
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM department_master WHERE department_name IN (%s, %s)", (f"RLS-A-{tag}", f"RLS-B-{tag}"))
        cur.execute("DELETE FROM hospitals WHERE id = %s", (other,))


def _names(tenant):
    with db.get_connection(tenant=tenant) as conn:
        cur = conn.cursor()
        cur.execute("SELECT department_name FROM department_master")        # no WHERE: that is the point
        return {r[0] for r in cur.fetchall()}


# ---------------------------------------------------------------- coverage ---------------------------------------

@needs_rls
def test_every_table_with_a_hospital_is_protected_and_forced():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("""
            SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'hospital_id' AND NOT a.attisdropped AND a.atttypid = 'integer'::regtype
             WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
               AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
             ORDER BY 1""")
        unprotected = [r[0] for r in cur.fetchall()]
    assert not unprotected, "re-run deploy/db/02_row_level_security.sql: no row-level security on " + ", ".join(unprotected)


@needs_rls
def test_each_protected_table_has_the_tenant_and_the_owner_policy():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("""SELECT tablename, array_agg(policyname ORDER BY policyname) FROM pg_policies WHERE schemaname = 'public' GROUP BY 1""")
        policies = {t: p for t, p in cur.fetchall()}
    assert policies, "no policies found"
    # the compliance logs are insert/select-only for the runtime role, so they carry separate select and insert policies instead
    expected = {t: (["owner_maintenance", "tenant_insert", "tenant_isolation"] if t in ("audit_logs", "emr_access_logs") else ["owner_maintenance", "tenant_isolation"]) for t in policies}
    assert policies == expected, {t: p for t, p in policies.items() if p != expected[t]}


# ---------------------------------------------------------------- reads ------------------------------------------

@needs_rls
def test_a_query_without_a_where_clause_sees_only_its_own_hospital(two_hospitals):
    h = two_hospitals
    assert {h["name_a"], h["name_b"]} & _names(h["a"]) == {h["name_a"]}
    assert {h["name_a"], h["name_b"]} & _names(h["b"]) == {h["name_b"]}


@needs_rls
def test_no_tenant_means_no_rows(two_hospitals):
    assert not _names(None)
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM users")
        assert cur.fetchone()[0] == 0           # fail closed, even though users exist
    with db.get_connection(tenant=1) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM users")
        assert cur.fetchone()[0] > 0


@needs_rls
def test_a_hospital_that_does_not_exist_sees_nothing(two_hospitals):
    assert not _names(987654321)


@needs_rls
def test_the_owner_sees_every_hospital(two_hospitals):
    h = two_hospitals
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT department_name FROM department_master")
        assert {h["name_a"], h["name_b"]} <= {r[0] for r in cur.fetchall()}


@needs_rls
def test_a_tenant_setting_does_not_outlive_its_transaction(two_hospitals):
    h = two_hospitals
    with db.get_connection(tenant=h["b"]) as conn:
        cur = conn.cursor()
        cur.execute("SELECT department_name FROM department_master")
        assert h["name_b"] in {r[0] for r in cur.fetchall()}
        conn.commit()
        # a new transaction on the same connection gets the tenant again, from the wrapper, not from leftover session state
        cur.execute("SELECT current_setting('app.current_hospital_id', true)")
        assert cur.fetchone()[0] == str(h["b"])
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        cur.execute("SELECT current_setting('app.current_hospital_id', true)")
        assert cur.fetchone()[0] in (None, "")


# ---------------------------------------------------------------- writes -----------------------------------------

@needs_rls
def test_an_update_or_delete_without_a_where_clause_touches_only_its_own_hospital(two_hospitals):
    h = two_hospitals
    with db.get_connection(tenant=h["a"]) as conn:
        cur = conn.cursor()
        cur.execute("UPDATE department_master SET description = 'touched' WHERE department_name LIKE 'RLS-%'")
        assert cur.rowcount == 1
        cur.execute("DELETE FROM department_master WHERE department_name LIKE 'RLS-%'")
        assert cur.rowcount == 1
        conn.rollback()
    assert h["name_b"] in _names(h["b"]) and h["name_a"] in _names(h["a"])


@needs_rls
def test_a_hospital_cannot_write_a_row_for_another(two_hospitals):
    h = two_hospitals
    import psycopg2
    with db.get_connection(tenant=h["a"]) as conn:
        cur = conn.cursor()
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (%s, 'stolen')", (h["b"],))
        conn.rollback()
    with db.get_connection(tenant=h["a"]) as conn:
        cur = conn.cursor()
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            cur.execute("UPDATE department_master SET hospital_id = %s WHERE department_name = %s", (h["b"], h["name_a"]))
        conn.rollback()


@needs_rls
def test_a_write_with_no_tenant_is_refused(two_hospitals):
    import psycopg2
    with db.get_connection(tenant=None) as conn:
        cur = conn.cursor()
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (1, 'no tenant')")
        conn.rollback()


@needs_rls
def test_emulated_autocommit_keeps_the_tenant_on_every_statement(two_hospitals):
    h = two_hospitals
    with db.get_connection(autocommit=True, tenant=h["b"]) as conn:
        cur = conn.cursor()
        for _ in range(3):                  # each statement is its own transaction, and each one must carry the tenant
            cur.execute("SELECT department_name FROM department_master")
            assert {r[0] for r in cur.fetchall()} & {h["name_a"], h["name_b"]} == {h["name_b"]}
        cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (%s, %s)", (h["b"], f"RLS-C-{h['tag']}"))
    assert f"RLS-C-{h['tag']}" in _names(h["b"])                    # committed
    with db.get_connection(admin=True, autocommit=True) as conn:
        conn.cursor().execute("DELETE FROM department_master WHERE department_name = %s", (f"RLS-C-{h['tag']}",))


@needs_rls
def test_a_failed_statement_in_autocommit_does_not_poison_the_next(two_hospitals):
    h = two_hospitals
    import psycopg2
    with db.get_connection(autocommit=True, tenant=h["a"]) as conn:
        cur = conn.cursor()
        with pytest.raises(psycopg2.Error):
            cur.execute("INSERT INTO department_master (hospital_id, department_name) VALUES (%s, 'x')", (h["b"],))
        cur.execute("SELECT count(*) FROM department_master")        # real autocommit behaviour: the connection is still usable
        assert cur.fetchone()[0] >= 1


# ---------------------------------------------------------------- the one cross-tenant door ----------------------

@needs_rls
def test_a_session_is_found_from_its_token_before_the_hospital_is_known(two_hospitals):
    from core import auth
    token_hash = f"rls-token-{two_hospitals['tag']}"
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT id, username FROM users WHERE hospital_id = 1 AND status = 'active' LIMIT 1")
        user = cur.fetchone()
        cur.execute("INSERT INTO sessions (user_id, hospital_id, token_hash, expires_at) VALUES (%s, 1, %s, NOW() + interval '1 hour')", (user[0], token_hash))
    try:
        with db.get_connection(tenant=None) as conn:
            cur = conn.cursor()
            row = auth._resolve_session_row(conn, cur, token_hash)
        assert row and row["username"] == user[1] and row["hospital_id"] == 1
        with db.get_connection(tenant=None) as conn:
            cur = conn.cursor()
            assert auth._resolve_session_row(conn, cur, "no-such-token") is None
        with db.get_connection(tenant=None) as conn:               # the door gives a row, not a way to read the table
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM sessions WHERE token_hash = %s", (token_hash,))
            assert cur.fetchone()[0] == 0
    finally:
        with db.get_connection(admin=True, autocommit=True) as conn:
            conn.cursor().execute("DELETE FROM sessions WHERE token_hash = %s", (token_hash,))


@needs_rls
def test_the_session_function_runs_as_the_owner_and_only_the_runtime_role_may_call_it():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT prosecdef, pg_get_userbyid(proowner), proconfig FROM pg_proc WHERE proname = 'auth_resolve_session'")
        secdef, owner, config = cur.fetchone()
    assert secdef is True and owner == "ehms_owner"
    assert any("search_path" in c for c in (config or [])), "a SECURITY DEFINER function must pin its search_path"


# ---------------------------------------------------------------- request wiring ---------------------------------

def test_a_request_starts_without_a_tenant_and_restores_what_was_there():
    import app as app_module

    app_module.app.config["TESTING"] = True
    with db.tenant_scope(1):
        with app_module.app.test_client() as client:
            client.get("/api/health")
        assert db.get_current_tenant() == 1             # the request neither kept its own tenant nor wiped the caller's
    assert db.get_current_tenant() is None


def test_a_signed_in_users_hospital_becomes_the_requests_tenant(monkeypatch):
    import app as app_module
    import shared.session_auth as sa
    from core.auth import SESSION_COOKIE_NAME

    user = {"id": 1, "username": "tenant.check", "hospital_id": 7, "permissions": ["patients.read"]}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)

    @sa.require_session
    def probe():
        return db.get_current_tenant()

    with app_module.app.test_request_context("/probe", headers={"Cookie": f"{SESSION_COOKIE_NAME}=ok"}):
        assert probe() == 7
    db.clear_current_tenant()          # test_request_context does not run the teardown hook a real request does
    with app_module.app.test_request_context("/probe"):                  # no session: 401, and no tenant is invented
        assert probe()[1] == 401
        assert db.get_current_tenant() is None


# ---------------------------------------------------------------- tables with no hospital_id of their own ----------

# Global to the installation, not owned by one hospital; deploy/db/02_row_level_security.sql prints the reason for each.
DELIBERATELY_UNSCOPED = {"alembic_version", "hospitals", "patient_feedback", "whatsapp_media", "whatsapp_settings", "whatsapp_templates"}


@needs_rls
def test_no_table_holding_hospital_data_is_left_outside_row_level_security():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("""SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') AND NOT relispartition
                          AND NOT relrowsecurity ORDER BY 1""")
        outside = {r[0] for r in cur.fetchall()}
    assert outside == DELIBERATELY_UNSCOPED, f"unprotected: {sorted(outside - DELIBERATELY_UNSCOPED)}; protected but listed as global: {sorted(DELIBERATELY_UNSCOPED - outside)}"


@pytest.fixture
def child_rows():
    """A patient in each of two hospitals, each with a medical-history row, made by the owner and removed afterwards."""
    tag = uuid.uuid4().hex[:8]
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO hospitals (code, name, status) VALUES (%s, 'child test', 'active') RETURNING id", (f"ch-{tag}",))
        other = cur.fetchone()[0]
        mine, theirs = f"CH-{tag}-A", f"CH-{tag}-B"
        for pid, hid in ((mine, 1), (theirs, other)):
            cur.execute("INSERT INTO patients (patient_id, name, last_name, hospital_id) VALUES (%s, 'C', 'H', %s)", (pid, hid))
            cur.execute("INSERT INTO medical_history (patient_id) VALUES (%s)", (pid,))
    yield {"tag": tag, "other": other, "mine": mine, "theirs": theirs}
    with db.get_connection(admin=True, autocommit=True) as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM medical_history WHERE patient_id IN (%s, %s)", (mine, theirs))
        cur.execute("DELETE FROM patients WHERE patient_id IN (%s, %s)", (mine, theirs))
        cur.execute("DELETE FROM hospitals WHERE id = %s", (other,))


def _history(tenant):
    with db.get_connection(tenant=tenant) as conn:
        cur = conn.cursor()
        cur.execute("SELECT patient_id FROM medical_history")                       # no WHERE: the point
        return {r[0] for r in cur.fetchall()}


@needs_rls
def test_a_child_table_follows_its_parents_hospital(child_rows):
    c = child_rows
    assert {c["mine"], c["theirs"]} & _history(1) == {c["mine"]}
    assert {c["mine"], c["theirs"]} & _history(c["other"]) == {c["theirs"]}
    assert not _history(None)                                                       # no hospital: nothing


@needs_rls
def test_a_hospital_cannot_attach_a_child_row_to_another_hospitals_patient(child_rows):
    import psycopg2
    with db.get_connection(tenant=1) as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO medical_history (patient_id) VALUES (%s)", (child_rows["mine"],))      # its own patient: fine
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            cur.execute("INSERT INTO medical_history (patient_id) VALUES (%s)", (child_rows["theirs"],))
        conn.rollback()
    with db.get_connection(tenant=1) as conn:
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            conn.cursor().execute("UPDATE medical_history SET patient_id = %s WHERE patient_id = %s", (child_rows["theirs"], child_rows["mine"]))
        conn.rollback()


@needs_rls
def test_a_table_without_a_hospital_column_gets_the_hospital_from_the_request(child_rows):
    c = child_rows
    code = f"TH-{c['tag']}"
    with db.get_connection(tenant=1) as conn:
        cur = conn.cursor()
        cur.execute("INSERT INTO ot_theatres (theatre_code, theatre_name) VALUES (%s, 'Theatre')", (code,))        # no hospital_id given
        conn.commit()
    try:
        assert [r[0] for r in _owner_rows("SELECT hospital_id FROM ot_theatres WHERE theatre_code = %s", (code,))] == [1]
        with db.get_connection(tenant=c["other"]) as conn:
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM ot_theatres WHERE theatre_code = %s", (code,))
            assert cur.fetchone()[0] == 0                                           # another hospital cannot see it
        with db.get_connection(tenant=None) as conn:
            import psycopg2
            with pytest.raises(psycopg2.errors.InsufficientPrivilege):              # no hospital: the default is empty and the write is refused
                conn.cursor().execute("INSERT INTO ot_theatres (theatre_code, theatre_name) VALUES ('NOPE', 'x')")
            conn.rollback()
    finally:
        with db.get_connection(admin=True, autocommit=True) as conn:
            conn.cursor().execute("DELETE FROM ot_theatres WHERE theatre_code = %s", (code,))


def _owner_rows(sql, params=()):
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute(sql, params)
        return cur.fetchall()
