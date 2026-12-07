"""Application code must not rely on database SESSION state.

With PgBouncer in transaction mode (deploy/pgbouncer/pgbouncer.ini) a server connection is lent to a client for one transaction
only, then handed to someone else. Anything set on the session leaks to the next client, or vanishes. Measured against the real
PgBouncer: a session-level set_config() was visible to 30 of 30 other clients.

Allowed instead: SET LOCAL / set_config(..., true) inside a transaction, pg_advisory_xact_lock, ordinary tables.
Schema changes, migrations and the smartrx_pipeline tools connect to PostgreSQL directly (DATABASE_ADMIN_URL), not through the pooler,
and are exempt.
"""
import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
EXEMPT_DIRS = {"tests", "smartrx_pipeline", "__pycache__", "migrations", ".venv", "venv"}
# the SmartRx migrator holds a session advisory lock; it only ever runs on a direct (owner) connection
EXEMPT_FILES = {
    Path("modules/smartrx/migrate.py"),
    # owner-only maintenance on a direct connection; its one temp table is ON COMMIT DROP, inside a single explicit transaction
    Path("utils/audit_partitions.py"),
}

FORBIDDEN = [
    (re.compile(r"""(?:^|["'`\s;(])SET\s+(?:SESSION\s+)?(?:search_path|TIME\s+ZONE|ROLE|SESSION\s+AUTHORIZATION)\b""", re.I), "session-level SET"),
    (re.compile(r"""(?:^|["'`\s;(])SET\s+SESSION\b""", re.I), "SET SESSION"),
    (re.compile(r"""set_config\s*\([^)]*,\s*(?:false|'f'|0)\s*\)""", re.I), "set_config(..., false) is session-level; use true"),
    (re.compile(r"""\bCREATE\s+(?:GLOBAL\s+|LOCAL\s+)?TEMP(?:ORARY)?\s+TABLE\b""", re.I), "temporary table"),
    (re.compile(r"""\b(?:LISTEN|UNLISTEN)\s+\w+""", re.I), "LISTEN/NOTIFY needs a session"),
    (re.compile(r"""\bpg_advisory_(?:unlock|lock)(?:_shared)?\s*\(""", re.I), "session advisory lock; use pg_advisory_xact_lock"),
    (re.compile(r"""(?:^|["'`\s;(])(?:PREPARE|DEALLOCATE)\s+\w+""", re.I), "server-side PREPARE"),
    (re.compile(r"""\bDECLARE\s+\w+\s+(?:NO\s+SCROLL\s+)?CURSOR\s+WITH\s+HOLD\b""", re.I), "WITH HOLD cursor"),
]


def _source_files():
    for path in BACKEND.rglob("*.py"):
        rel = path.relative_to(BACKEND)
        if rel in EXEMPT_FILES or any(part in EXEMPT_DIRS for part in rel.parts):
            continue
        yield rel, path


def test_application_code_uses_no_session_level_database_state():
    problems = []
    for rel, path in _source_files():
        for lineno, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if line.lstrip().startswith("#"):
                continue
            if re.search(r"SECURITY\s+DEFINER\s+SET\s+search_path", line, re.I):
                continue        # a function-level setting on a SECURITY DEFINER function (the recommended hardening), not session state
            for pattern, why in FORBIDDEN:
                if pattern.search(line):
                    problems.append(f"{rel}:{lineno}: {why}: {line.strip()[:110]}")
    assert not problems, "session state breaks under transaction pooling:\n  " + "\n  ".join(problems)


def test_the_guard_itself_recognises_each_hazard():
    samples = {
        "session-level SET": 'cur.execute("SET search_path TO fixture, public")',
        "SET SESSION": 'cur.execute("SET SESSION statement_timeout = 5")',
        "set_config(..., false) is session-level; use true": "SELECT set_config('app.current_hospital_id', %s, false)",
        "temporary table": "CREATE TEMP TABLE x (id int)",
        "LISTEN/NOTIFY needs a session": "LISTEN jobs",
        "session advisory lock; use pg_advisory_xact_lock": "SELECT pg_advisory_lock(1)",
        "server-side PREPARE": 'cur.execute("PREPARE q AS SELECT 1")',
    }
    for why, text in samples.items():
        assert any(p.search(text) and w == why for p, w in FORBIDDEN), f"guard misses: {why}"
    # the safe forms are not flagged
    for ok in ("SELECT set_config('app.current_hospital_id', %s, true)", "SET LOCAL statement_timeout = 5", "SELECT pg_advisory_xact_lock(1)",
               "UPDATE users SET status = 'active'", "ALTER ROLE x SET timezone = 'GMT'"):
        assert not any(p.search(ok) for p, _ in FORBIDDEN), f"false positive: {ok}"


def test_the_exempt_migrator_really_is_the_only_session_lock_user():
    users = [str(rel) for rel, path in _source_files() if re.search(r"pg_advisory_lock\s*\(", path.read_text(encoding="utf-8", errors="replace"))]
    assert users == []
    assert re.search(r"pg_advisory_lock", (BACKEND / "modules/smartrx/migrate.py").read_text(encoding="utf-8"))
