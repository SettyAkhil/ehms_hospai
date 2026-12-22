"""Baseline schema revision matching init_database() + module tables.

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-10
"""

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create baseline tables on a fresh DB via the existing idempotent initializer."""
    from utils.database import init_database
    from modules.devices.store import ensure_device_tables
    from core.mfa import ensure_mfa_tables

    init_database()
    ensure_device_tables()
    ensure_mfa_tables()


def downgrade() -> None:
    """Baseline is non-destructive on downgrade."""
    pass
