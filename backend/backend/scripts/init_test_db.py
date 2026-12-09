"""Deterministic PostgreSQL test database initializer for D3-2 E2E tests.

Initialization order (strictly required for RLS + audit partitions + SmartRx):
1. Ensure smartrx schema exists and run deploy/db/01_runtime_role.sql (creates ehms_owner & ehms_app_user)
2. utils.database.init_database() as ehms_owner (creates tables, 7 SECURITY DEFINER functions, audit partitions)
3. smartrx_pipeline/step2_ingest_db.py as ehms_owner (creates and populates smartrx schema)
4. Re-run deploy/db/01_runtime_role.sql (applies runtime DML grants to ehms_app_user on all created tables)
5. deploy/db/02_row_level_security.sql (enables and forces RLS on tenant-scoped tables)

Safety: refuses to run unless the database name ends with "_test" or EHMS_TEST_DB_INIT=1.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

BACKEND_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_ROOT.parent.parent
DEPLOY_DB = REPO_ROOT / "deploy" / "db"

if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))


def _assert_safe_test_target(url: str) -> None:
    parsed = urlparse(url)
    db_name = (parsed.path or "").lstrip("/")
    allow = os.getenv("EHMS_TEST_DB_INIT", "").strip() == "1"
    if not db_name.endswith("_test") and not allow:
        raise RuntimeError(
            f"Refusing to initialize non-test database '{db_name}'. "
            "Use a '*_test' database or set EHMS_TEST_DB_INIT=1."
        )


def _run_psql_cmd(
    *,
    superuser_url: str,
    docker_container: str | None,
    sql_path: Path | None = None,
    sql_text: str | None = None,
    extra_vars: dict[str, str] | None = None,
) -> None:
    var_args: list[str] = []
    for k, v in (extra_vars or {}).items():
        var_args.extend(["-v", f"{k}={v}"])

    if docker_container:
        parsed = urlparse(superuser_url)
        db_name = (parsed.path or "/hospai_test").lstrip("/")
        user = parsed.username or "postgres"
        cmd = [
            "docker",
            "exec",
            "-i",
            docker_container,
            "psql",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            user,
            "-d",
            db_name,
            *var_args,
        ]
        payload = sql_path.read_bytes() if sql_path is not None else (sql_text or "").encode("utf-8")
        subprocess.run(cmd, input=payload, check=True)
    else:
        cmd = [
            "psql",
            superuser_url,
            "-v",
            "ON_ERROR_STOP=1",
            *var_args,
        ]
        if sql_path is not None:
            cmd.extend(["-f", str(sql_path)])
            subprocess.run(cmd, check=True)
        else:
            cmd.extend(["-c", sql_text or ""])
            subprocess.run(cmd, check=True)


def main() -> int:
    superuser_url = os.getenv("TEST_SUPERUSER_URL", "").strip()
    admin_url = os.getenv("DATABASE_ADMIN_URL", "").strip()
    runtime_url = os.getenv("DATABASE_URL", "").strip()
    owner_pw = os.getenv("EHMS_OWNER_PASSWORD", "test_owner_pw")
    app_pw = os.getenv("EHMS_APP_PASSWORD", "test_app_pw")
    docker_container = os.getenv("TEST_DB_CONTAINER", "").strip() or None

    if not superuser_url or not admin_url or not runtime_url:
        raise RuntimeError("TEST_SUPERUSER_URL, DATABASE_ADMIN_URL, and DATABASE_URL must be set.")

    _assert_safe_test_target(superuser_url)
    _assert_safe_test_target(admin_url)
    _assert_safe_test_target(runtime_url)

    print("[1/5] Ensuring smartrx schema and creating runtime/owner roles...")
    _run_psql_cmd(
        superuser_url=superuser_url,
        docker_container=docker_container,
        sql_text="CREATE SCHEMA IF NOT EXISTS smartrx;",
    )
    _run_psql_cmd(
        superuser_url=superuser_url,
        docker_container=docker_container,
        sql_path=DEPLOY_DB / "01_runtime_role.sql",
        extra_vars={"app_password": app_pw, "owner_password": owner_pw},
    )

    print("[2/4] Running init_database() and create_default_users() as ehms_owner...")
    owner_env = os.environ.copy()
    owner_env["DATABASE_URL"] = admin_url
    owner_env.setdefault("INITIAL_ADMIN_PASSWORD", "TestAdmin@12345")
    subprocess.run(
        [
            sys.executable,
            "-c",
            "from utils.database import init_database; from core.auth import create_default_users; init_database(); create_default_users()",
        ],
        cwd=str(BACKEND_ROOT),
        env=owner_env,
        check=True,
    )

    print("[3/5] Running smartrx_pipeline/step2_ingest_db.py as ehms_owner...")
    subprocess.run(
        [sys.executable, "smartrx_pipeline/step2_ingest_db.py"],
        cwd=str(BACKEND_ROOT),
        env=owner_env,
        check=True,
    )

    print("[4/5] Running smartrx_pipeline/step4_index_guidelines.py (--only SRC_223 SRC_025 SRC_040) as ehms_owner...")
    subprocess.run(
        [sys.executable, "smartrx_pipeline/step4_index_guidelines.py", "--only", "SRC_223", "SRC_025", "SRC_040"],
        cwd=str(BACKEND_ROOT),
        env=owner_env,
        check=True,
    )

    print("[5/5] Applying deploy/db/02_row_level_security.sql...")
    _run_psql_cmd(
        superuser_url=superuser_url,
        docker_container=docker_container,
        sql_path=DEPLOY_DB / "02_row_level_security.sql",
    )

    print("Test PostgreSQL database initialized cleanly.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
