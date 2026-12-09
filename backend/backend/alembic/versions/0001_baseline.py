"""Baseline schema matching utils.database._run_legacy_schema_init().

Revision ID: 0001_baseline
Revises:
Create Date: 2026-12-08
"""

from __future__ import annotations

revision = "0001_baseline"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    from utils.database import _run_legacy_schema_init

    _run_legacy_schema_init()


def downgrade() -> None:
    raise NotImplementedError("Baseline revision cannot be downgraded.")
