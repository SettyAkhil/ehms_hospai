"""Alembic migration environment (raw SQL / psycopg2 compatible, no ORM models required)."""
import os
from alembic import context


def _get_url() -> str:
    return os.getenv("DATABASE_URL", "").strip()


def run_migrations_offline() -> None:
    context.configure(url=_get_url(), literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    import psycopg2

    conn = psycopg2.connect(_get_url())
    try:
        context.configure(connection=conn, target_metadata=None)
        with context.begin_transaction():
            context.run_migrations()
        conn.commit()
    finally:
        conn.close()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
