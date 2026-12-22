# Database Migrations & Expand/Contract Guide

Schema changes must be versioned under `backend/backend/migrations/versions/` using Alembic (`upgrade()` and `downgrade()`).

## Deploy Order
1. Run Alembic migrations as the table-owner role (`OWNER_DB_PASSWORD`):
   ```bash
   cd backend/backend
   alembic upgrade head
   ```
   *(For existing pre-Alembic databases that already match the baseline schema, run `alembic stamp 0001_baseline` once.)*
2. Re-apply PostgreSQL Row-Level Security policies after migrations:
   ```bash
   psql "$DATABASE_URL" -f deploy/db/02_row_level_security.sql
   ```

## Expand / Contract Rule for Risky Changes
Never drop, rename, or tighten a column in a single release while old application containers are still running:
1. **Expand:** Add the new nullable column or table in revision N and deploy code that writes to both old and new columns.
2. **Backfill:** Run an idempotent backfill script/migration to populate existing rows.
3. **Contract:** Switch reads to the new column, deploy, and drop the old column in a later revision N+1.

## Rollback
- Emergency fallback to runtime table initialization is guarded behind `LEGACY_SCHEMA_INIT=1`.
- Prefer `alembic downgrade -1` for reversible schema changes.
