"""Tests for D2-3: Alembic baseline parity, index revision upgrade/downgrade, and stamping."""

from __future__ import annotations

from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory

from utils import database as db

BACKEND_ROOT = Path(__file__).resolve().parents[1]


def _db_reachable() -> bool:
    try:
        with db.get_connection(admin=True) as conn:
            conn.cursor().execute("SELECT 1")
        return True
    except Exception:
        return False


needs_pg = pytest.mark.skipif(not _db_reachable(), reason="requires reachable PostgreSQL test database")


def _alembic_cfg() -> Config:
    cfg = Config(str(BACKEND_ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_ROOT / "alembic"))
    return cfg


def test_alembic_script_history_has_baseline_and_indexes():
    script = ScriptDirectory.from_config(_alembic_cfg())
    revs = list(script.walk_revisions())
    ids = [r.revision for r in revs]
    assert "0001_baseline" in ids
    assert "0002_list_query_indexes" in ids
    assert script.get_current_head() == "0002_list_query_indexes"


@needs_pg
def test_alembic_baseline_matches_legacy_schema_and_indexes_reversible():
    cfg = _alembic_cfg()

    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT version_num FROM public.alembic_version")
        assert cur.fetchone()[0] == "0002_list_query_indexes"

        cur.execute(
            """
            SELECT table_name, column_name, data_type
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name <> 'alembic_version'
            ORDER BY table_name, ordinal_position
            """
        )
        before_cols = cur.fetchall()

    # Running legacy init idempotently produces the exact same table and column list
    db._run_legacy_schema_init()
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT table_name, column_name, data_type
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name <> 'alembic_version'
            ORDER BY table_name, ordinal_position
            """
        )
        after_cols = cur.fetchall()
    assert before_cols == after_cols

    # Verify index revision downgrade -> upgrade is reversible
    command.downgrade(cfg, "0001_baseline")
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT to_regclass('public.idx_invoices_hosp_del_created')")
        assert cur.fetchone()[0] is None

    command.upgrade(cfg, "head")
    with db.get_connection(admin=True) as conn:
        cur = conn.cursor()
        cur.execute("SELECT to_regclass('public.idx_invoices_hosp_del_created')")
        assert cur.fetchone()[0] is not None

    # Repeated upgrade head is idempotent
    command.upgrade(cfg, "head")

    # Runtime role (ehms_app_user) cannot execute DDL / migrations
    import os
    import psycopg2

    runtime_url = db._normalize_database_url(os.getenv("DATABASE_URL", ""))
    if "ehms_app_user" in runtime_url:
        with psycopg2.connect(runtime_url) as rconn:
            with rconn.cursor() as rcur:
                with pytest.raises(psycopg2.errors.InsufficientPrivilege):
                    rcur.execute("CREATE TABLE public._should_fail_migration (id int)")
            rconn.rollback()
