"""Add composite indexes for slow list screens (D2-4).

Revision ID: 0002_list_query_indexes
Revises: 0001_baseline
Create Date: 2026-12-08
"""

from __future__ import annotations

from alembic import op

revision = "0002_list_query_indexes"
down_revision = "0001_baseline"
branch_labels = None
depends_on = None

_INDEXES = (
    ("idx_patients_hosp_del_created", "patients", "(hospital_id, deleted_at, created_at DESC)"),
    ("idx_appointments_patient_created", "appointments", "(patient_id, created_at DESC)"),
    ("idx_appointments_hosp_date_token", "appointments", "(hospital_id, appointment_date ASC, token_no ASC)"),
    ("idx_invoices_hosp_del_created", "invoices", "(hospital_id, deleted_at, created_at DESC)"),
    ("idx_pharmacy_inv_hosp_del_name", "pharmacy_inventory", "(hospital_id, medicine_name ASC) WHERE deleted_at IS NULL"),
    ("idx_bed_alloc_bed_status", "bed_allocations", "(bed_id, status)"),
    ("idx_bed_alloc_admission", "bed_allocations", "(admission_id)"),
    ("idx_er_visits_patient_hosp_del", "er_visits", "(patient_id, hospital_id, deleted_at, arrival_at DESC)"),
)


def upgrade() -> None:
    for name, table, cols in _INDEXES:
        op.execute(f"CREATE INDEX IF NOT EXISTS {name} ON public.{table} {cols}")


def downgrade() -> None:
    for name, _table, _cols in reversed(_INDEXES):
        op.execute(f"DROP INDEX IF EXISTS public.{name}")
