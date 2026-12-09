"""D3-2 safety-net checks for fresh PostgreSQL initialization, SECURITY DEFINER functions,
idempotent re-initialization (existing DB compatibility), and RLS/audit readiness.
"""

from __future__ import annotations

import pytest

from utils import audit_partitions as ap
from utils import database as db


def _db_reachable() -> bool:
    try:
        with db.get_connection(admin=True) as conn:
            conn.cursor().execute("SELECT 1")
        return True
    except Exception:
        return False


needs_pg = pytest.mark.skipif(not _db_reachable(), reason="requires reachable PostgreSQL test database")

REQUIRED_SECURITY_DEFINER_FUNCTIONS = (
    "public.auth_resolve_session(text)",
    "public.auth_end_session(text)",
    "public.card_resolve_token(text)",
    "public.system_latest_patient_by_phone(text, text)",
    "public.system_canonical_patients_by_phone(text)",
    "public.system_patient_hospital(integer)",
    "public.system_apply_message_status(text, text, text)",
)


@needs_pg
def test_required_security_definer_functions_exist():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        for fn in REQUIRED_SECURITY_DEFINER_FUNCTIONS:
            cur.execute("SELECT to_regprocedure(%s)", (fn,))
            assert cur.fetchone()[0] is not None, f"Missing required lookup function: {fn}"


@needs_pg
def test_init_database_is_idempotent_on_existing_db():
    # Simulates existing database compatibility: running init_database() again as owner succeeds cleanly.
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
        before_count = cur.fetchone()[0]
    assert before_count >= 100

    db.init_database()

    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")
        after_count = cur.fetchone()[0]
    assert after_count >= before_count


@needs_pg
def test_audit_partitions_and_smartrx_schema_present():
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        assert ap._is_partitioned(cur, "audit_logs")
        assert ap._is_partitioned(cur, "emr_access_logs")
        cur.execute("SELECT schema_name FROM information_schema.schemata WHERE schema_name = 'smartrx'")
        assert cur.fetchone() is not None
