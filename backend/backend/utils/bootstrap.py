"""One-off start-up work: create/upgrade the schema and seed the fixed role templates and the first administrator.

Runs as the table owner (DATABASE_ADMIN_URL), never as the runtime role. In development app.py runs it at import, exactly as before. In
production the web and worker containers set EHMS_SKIP_BOOTSTRAP=true (they hold no owner credentials, and ten replicas should not all
change the schema), and the `migrate` job runs it once per deploy:

    python -m utils.bootstrap

Everything here is idempotent, so running it on every deploy is safe.
"""
import logging
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

logger = logging.getLogger(__name__)


def skip_requested() -> bool:
    return os.getenv("EHMS_SKIP_BOOTSTRAP", "").strip().lower() in ("1", "true", "yes")


def run_bootstrap(strict: bool = False):
    """strict=True (the deploy job): a SmartRx migration that fails stops the deploy. In development start-up it is logged and the app starts."""
    from core.auth import create_default_users, seed_initial_access_roles
    from utils.database import init_database, owner_scope

    init_database()
    # Seeding is owner work across hospitals, not a request inside one: it runs as the table owner (row-level security exempts that role
    # by policy), never as the runtime role.
    with owner_scope():
        # Fixed role/specialty templates are idempotent. New templates are inserted automatically while existing permission
        # customizations remain intact.
        seed_initial_access_roles()
        # Local bootstrap only: creates the one System Admin. It never creates demo staff, patients or clinical records.
        try:
            create_default_users()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Default admin seeding check: %s", exc)
    try:
        _migrate_smartrx()
    except Exception as exc:  # noqa: BLE001
        if strict:
            raise
        logger.warning("SmartRx migrations were not applied (run `python -m utils.bootstrap` or smartrx_pipeline/step2 to see why): %s", exc)


def _migrate_smartrx():
    """Apply any pending SmartRx schema migrations. Knowledge (rules, catalogue) is loaded separately, on purpose: smartrx_pipeline/step2."""
    import psycopg2

    from modules.smartrx import migrate
    from utils.database import DATABASE_ADMIN_URL, _normalize_database_url

    conn = psycopg2.connect(_normalize_database_url(DATABASE_ADMIN_URL))
    try:
        applied = migrate.run(conn)
        if applied:
            logger.info("SmartRx migrations applied: %s", ", ".join(applied))
    finally:
        conn.close()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    run_bootstrap(strict=True)
    print("bootstrap complete")
