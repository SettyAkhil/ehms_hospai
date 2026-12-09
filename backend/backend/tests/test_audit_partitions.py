"""Monthly partitioning and tamper protection of the compliance logs (utils/audit_partitions.py).

Needs a database where init_database has run as the table owner (so the logs are partitioned); the two-role / row-level-security checks
also need deploy/db/01_ and 02_*.sql. Each skips otherwise. Test rows are removed through the explicit maintenance switch, because the
tables refuse DELETE for everyone else.
"""
import uuid
from datetime import date

import pytest

from utils import audit_partitions as ap
from utils import database as db
from test_row_level_security import needs_rls   # noqa: F401


def _db_ok():
    try:
        with db.get_connection(admin=True) as conn:
            conn.cursor().execute("SELECT 1")
        return True
    except Exception:
        return False


def _partitioned():
    if not _db_ok():
        return False
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        return ap._is_partitioned(cur, "audit_logs") and ap._is_partitioned(cur, "emr_access_logs")


needs_partitions = pytest.mark.skipif(not _partitioned(), reason="the compliance logs are not partitioned here (run init_database as the owner)")
needs_db = pytest.mark.skipif(not _db_ok(), reason="needs a reachable PostgreSQL")


def _owner_sql(sql, params=(), maintenance=False):
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        if maintenance:
            cur.execute("SELECT set_config('app.audit_maintenance', 'on', true)")
        cur.execute(sql, params)
        try:
            rows = cur.fetchall()
        except Exception:
            rows = None
        conn.commit()
        return rows


def _log(tag, hospital=1):
    with db.tenant_scope(hospital):
        return db.add_audit_log({"actor_username": "audit.test", "action": f"test_{tag}", "module_name": "audit_partitions_test",
                                 "entity_key": tag, "hospital_id": hospital})


def _cleanup(tag):
    _owner_sql("DELETE FROM audit_logs WHERE module_name = 'audit_partitions_test'", maintenance=True)


# ---------------------------------------------------------------- structure ---------------------------------------

@needs_partitions
def test_both_logs_are_range_partitioned_by_month_with_a_default_partition():
    rows = _owner_sql("SELECT c.relname, pg_get_partkeydef(c.oid) FROM pg_partitioned_table p JOIN pg_class c ON c.oid = p.partrelid")
    assert {tuple(r) for r in rows} >= {("audit_logs", "RANGE (created_at)"), ("emr_access_logs", "RANGE (created_at)")}
    for table in ("audit_logs", "emr_access_logs"):
        names = {r[0] for r in _owner_sql("SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = %s", (table,))}
        assert f"{table}_default" in names
        month = ap._month_start(date.today())
        for ahead in range(0, ap.MONTHS_AHEAD + 1):
            assert ap._partition_name(table, ap._add_months(month, ahead)) in names, f"missing partition {ahead} months ahead for {table}"


@needs_partitions
def test_primary_key_and_sequence_survive_partitioning():
    pk = _owner_sql("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = 'audit_logs'::regclass AND contype = 'p'")[0][0]
    assert pk == "PRIMARY KEY (id, created_at)"
    assert _owner_sql("SELECT pg_get_serial_sequence('audit_logs', 'id')")[0][0] == "public.audit_logs_id_seq"


@needs_partitions
def test_an_insert_lands_in_the_partition_of_its_month():
    tag = uuid.uuid4().hex[:8]
    try:
        log_id = _log(tag)
        assert log_id
        row = _owner_sql("SELECT tableoid::regclass::text FROM audit_logs WHERE entity_key = %s", (tag,))[0][0]
        assert row == ap._partition_name("audit_logs", ap._month_start(date.today()))
    finally:
        _cleanup(tag)


@needs_partitions
def test_ensuring_partitions_again_changes_nothing():
    with db.get_connection(admin=True, autocommit=True) as conn:
        assert ap.ensure_partitions(conn, "audit_logs") == []
        assert ap.ensure_partitions(conn, "emr_access_logs") == []


# ---------------------------------------------------------------- rows that arrive before their partition exists ---

@needs_partitions
def test_rows_in_the_default_partition_move_into_a_new_months_partition():
    far = date(2031, 5, 1)
    tag = uuid.uuid4().hex[:8]
    name = ap._partition_name("audit_logs", far)
    try:
        _owner_sql("INSERT INTO audit_logs (actor_username, action, module_name, entity_key, hospital_id, created_at) VALUES ('t', 'far', 'audit_partitions_test', %s, 1, %s)", (tag, "2031-05-15 10:00"))
        assert _owner_sql("SELECT tableoid::regclass::text FROM audit_logs WHERE entity_key = %s", (tag,))[0][0] == "audit_logs_default"
        with db.get_connection(admin=True, autocommit=True) as conn:
            ap._create_partition(conn.cursor(), "audit_logs", far)
        assert _owner_sql("SELECT tableoid::regclass::text FROM audit_logs WHERE entity_key = %s", (tag,))[0][0] == name        # moved, not lost
        assert _owner_sql("SELECT count(*) FROM audit_logs WHERE entity_key = %s", (tag,))[0][0] == 1
    finally:
        _owner_sql(f"DROP TABLE IF EXISTS public.{name}")
        _cleanup(tag)


# ---------------------------------------------------------------- converting a plain table -------------------------

@needs_db
def test_a_plain_table_is_converted_without_losing_rows_ids_or_foreign_keys():
    table = "zz_audit_demo"
    _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")
    _owner_sql(f"CREATE TABLE public.{table} (id SERIAL PRIMARY KEY, actor TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, "
               f"hospital_id INTEGER REFERENCES hospitals(id))")
    _owner_sql(f"INSERT INTO public.{table} (actor, created_at, hospital_id) VALUES ('old', '2025-11-20 09:00', 1), ('older', '2025-09-02 09:00', 1), ('undated', NULL, 1), ('now', CURRENT_TIMESTAMP, 1)")
    before_max = _owner_sql(f"SELECT max(id) FROM public.{table}")[0][0]
    try:
        with db.get_connection(admin=True, autocommit=True) as conn:
            ap.convert_to_partitioned(conn, table, [("zz_demo_created", "created_at")])
        assert ap_is_partitioned(table)
        assert _owner_sql(f"SELECT count(*) FROM public.{table}")[0][0] == 4
        assert _owner_sql(f"SELECT count(*) FROM public.{table} WHERE created_at IS NULL")[0][0] == 0          # an undated row got a date
        names = {r[0] for r in _owner_sql("SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = %s", (table,))}
        assert {f"{table}_2025_09", f"{table}_2025_11", f"{table}_default"} <= names                          # months the old data spans
        new_id = _owner_sql(f"INSERT INTO public.{table} (actor, hospital_id) VALUES ('new', 1) RETURNING id")[0][0]
        assert new_id > before_max                                                                           # the sequence carried on
        assert _owner_sql("SELECT count(*) FROM pg_constraint WHERE conrelid = %s::regclass AND contype = 'f'", (f"public.{table}",))[0][0] == 1
        assert _owner_sql(f"SELECT to_regclass('public.{table}_legacy') IS NULL")[0][0] is True
        with pytest.raises(Exception):
            _owner_sql(f"INSERT INTO public.{table} (actor, hospital_id) VALUES ('bad', 987654)")          # the foreign key still holds
    finally:
        _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")


def ap_is_partitioned(table):
    with db.get_connection(admin=True) as conn:
        return ap._is_partitioned(conn.cursor(), table)


@needs_db
def test_a_failed_conversion_leaves_the_original_table_as_it_was():
    table = "zz_audit_broken"
    _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")
    _owner_sql(f"CREATE TABLE public.{table} (id SERIAL PRIMARY KEY, actor TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)")
    _owner_sql(f"INSERT INTO public.{table} (actor) VALUES ('keep me')")
    try:
        with db.get_connection(admin=True, autocommit=True) as conn:
            with pytest.raises(Exception):
                ap.convert_to_partitioned(conn, table, [("zz_bad_index", "no_such_column")])      # fails after the copy: must roll back
        assert _owner_sql(f"SELECT actor FROM public.{table}")[0][0] == "keep me"
        assert not ap_is_partitioned(table)
    finally:
        _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")


# ---------------------------------------------------------------- tamper protection --------------------------------

@needs_partitions
def test_even_the_owner_cannot_change_or_delete_an_audit_row_without_the_maintenance_switch():
    import psycopg2
    tag = uuid.uuid4().hex[:8]
    try:
        _log(tag)
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            _owner_sql("UPDATE audit_logs SET action = 'tampered' WHERE entity_key = %s", (tag,))
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            _owner_sql("DELETE FROM audit_logs WHERE entity_key = %s", (tag,))
        assert _owner_sql("SELECT action FROM audit_logs WHERE entity_key = %s", (tag,))[0][0] == f"test_{tag}"
    finally:
        _cleanup(tag)


@needs_rls
def test_the_runtime_role_can_only_insert_and_read_the_logs():
    import psycopg2
    tag = uuid.uuid4().hex[:8]
    try:
        _log(tag)
        with db.get_connection(tenant=1) as conn:
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM audit_logs WHERE entity_key = %s", (tag,))
            assert cur.fetchone()[0] == 1
        for sql in ("UPDATE audit_logs SET action = 'x' WHERE false", "DELETE FROM audit_logs WHERE false", "TRUNCATE audit_logs",
                    "UPDATE emr_access_logs SET action = 'x' WHERE false", "DELETE FROM emr_access_logs WHERE false", "TRUNCATE emr_access_logs"):
            with db.get_connection(tenant=1) as conn:
                with pytest.raises(psycopg2.errors.InsufficientPrivilege):
                    conn.cursor().execute(sql)
                conn.rollback()
    finally:
        _cleanup(tag)


@needs_rls
def test_a_hospital_reads_only_its_own_audit_rows(second_hospital_for_audit):
    tag = uuid.uuid4().hex[:8]
    other = second_hospital_for_audit
    try:
        _log(tag, hospital=1)
        _log(tag + "b", hospital=other)
        with db.get_connection(tenant=1) as conn:
            cur = conn.cursor()
            cur.execute("SELECT entity_key FROM audit_logs WHERE module_name = 'audit_partitions_test'")
            assert {r[0] for r in cur.fetchall()} == {tag}
        with db.get_connection(tenant=other) as conn:
            cur = conn.cursor()
            cur.execute("SELECT entity_key FROM audit_logs WHERE module_name = 'audit_partitions_test'")
            assert {r[0] for r in cur.fetchall()} == {tag + "b"}
        with db.get_connection(tenant=None) as conn:
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM audit_logs")
            assert cur.fetchone()[0] == 0
    finally:
        _cleanup(tag)


@needs_rls
def test_a_hospital_cannot_write_an_audit_row_for_another_hospital(second_hospital_for_audit):
    import psycopg2
    with db.get_connection(tenant=1) as conn:
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            conn.cursor().execute("INSERT INTO audit_logs (action, module_name, hospital_id) VALUES ('forged', 'audit_partitions_test', %s)", (second_hospital_for_audit,))
        conn.rollback()


@needs_rls
def test_a_partition_cannot_be_read_directly_to_get_around_the_parents_rules():
    name = ap._partition_name("audit_logs", ap._month_start(date.today()))
    with db.get_connection(tenant=1) as conn:
        import psycopg2
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            conn.cursor().execute(f"SELECT count(*) FROM public.{name}")
        conn.rollback()


@pytest.fixture
def second_hospital_for_audit():
    tag = uuid.uuid4().hex[:8]
    if not _db_ok():
        pytest.skip("needs a database")
    hid = _owner_sql("INSERT INTO hospitals (code, name, status) VALUES (%s, 'audit test', 'active') RETURNING id", (f"au-{tag}",))[0][0]
    yield hid
    _owner_sql("DELETE FROM audit_logs WHERE hospital_id = %s", (hid,), maintenance=True)
    _owner_sql("DELETE FROM hospitals WHERE id = %s", (hid,))


# ---------------------------------------------------------------- emr access log --------------------------------------

@needs_rls
def test_the_emr_access_log_records_and_isolates_by_hospital(second_hospital_for_audit):
    import psycopg2
    patient = _owner_sql("SELECT patient_id FROM patients WHERE hospital_id = 1 LIMIT 1")
    user = _owner_sql("SELECT id FROM users WHERE hospital_id = 1 LIMIT 1")
    created_patient = None
    if not patient:
        created_patient = f"EMR-AUD-{uuid.uuid4().hex[:8]}"
        _owner_sql(
            "INSERT INTO patients (hospital_id, patient_id, name, last_name, phone) VALUES (1, %s, 'Audit', 'Test', '9000000002')",
            (created_patient,),
        )
        patient = [(created_patient,)]
    if not user:
        pytest.skip("needs a user in hospital 1")
    patient, user = patient[0][0], user[0][0]
    marker = f"viewed-{uuid.uuid4().hex[:6]}"
    try:
        with db.get_connection(tenant=1) as conn:
            cur = conn.cursor()
            cur.execute("INSERT INTO emr_access_logs (patient_id, doctor_id, action, hospital_id) VALUES (%s, %s, %s, 1)", (patient, user, marker))
            conn.commit()
        with db.get_connection(tenant=second_hospital_for_audit) as conn:
            cur = conn.cursor()
            cur.execute("SELECT count(*) FROM emr_access_logs WHERE action = %s", (marker,))
            assert cur.fetchone()[0] == 0                                              # another hospital cannot see it
        with db.get_connection(tenant=None) as conn:
            with pytest.raises(psycopg2.errors.InsufficientPrivilege):
                conn.cursor().execute("INSERT INTO emr_access_logs (patient_id, doctor_id, action, hospital_id) VALUES (%s, %s, 'x', 1)", (patient, user))
            conn.rollback()
    finally:
        _owner_sql("DELETE FROM emr_access_logs WHERE action = %s", (marker,), maintenance=True)
        if created_patient:
            _owner_sql("DELETE FROM patients WHERE patient_id = %s", (created_patient,))


# ---------------------------------------------------------------- retention ------------------------------------------

@needs_partitions
def test_retention_reports_old_partitions_and_drops_nothing_without_confirm():
    with db.get_connection(admin=True, autocommit=True) as conn:
        would = ap.drop_partitions_older_than(conn, months=0, confirm=False)
    assert all(n.startswith(("audit_logs_", "emr_access_logs_")) for n in would)
    assert "audit_logs_default" not in would                                           # the safety-net partition is never a candidate
    still = {r[0] for r in _owner_sql("SELECT relname FROM pg_class WHERE relname LIKE 'audit_logs_2%%' AND relkind = 'r'")}
    assert set(would) <= still                                                          # a dry run removed nothing


def test_month_arithmetic():
    assert ap._add_months(date(2026, 11, 1), 3) == date(2027, 2, 1)
    assert ap._add_months(date(2026, 1, 1), -1) == date(2025, 12, 1)
    assert ap._partition_name("audit_logs", date(2027, 1, 1)) == "audit_logs_2027_01"


@needs_db
def test_conversion_also_works_on_a_single_role_development_database(monkeypatch):
    """No ehms_* roles there: no row-level security or grants to apply, but the same partitions, rows and sequence."""
    monkeypatch.setattr(ap, "_roles_exist", lambda cur: False)
    table = "zz_audit_dev"
    _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")
    _owner_sql(f"CREATE TABLE public.{table} (id SERIAL PRIMARY KEY, actor TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, hospital_id INTEGER)")
    _owner_sql(f"INSERT INTO public.{table} (actor, created_at) VALUES ('a', '2026-01-05 10:00'), ('b', CURRENT_TIMESTAMP)")
    try:
        with db.get_connection(admin=True, autocommit=True) as conn:
            ap.convert_to_partitioned(conn, table, [("zz_dev_created", "created_at")])
            ap.protect_table(conn, table)                       # only the trigger applies without the roles
        assert ap_is_partitioned(table)
        assert _owner_sql(f"SELECT count(*) FROM public.{table}")[0][0] == 2
        import psycopg2
        with pytest.raises(psycopg2.errors.InsufficientPrivilege):
            _owner_sql(f"UPDATE public.{table} SET actor = 'x' WHERE actor = 'a'")
    finally:
        _owner_sql(f"DROP TABLE IF EXISTS public.{table}, public.{table}_legacy CASCADE")
