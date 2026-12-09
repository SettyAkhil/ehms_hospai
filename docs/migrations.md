# EHMS Database Migrations (Alembic)

## Overview

Schema changes in `backend/backend/` are managed with **Alembic** (`backend/backend/alembic.ini`, `backend/backend/alembic/versions/`).

- **`0001_baseline`**: Matches the full schema previously created at runtime by `utils.database.init_database()`.
- **`0002_list_query_indexes`**: Adds composite indexes for the 5 slowest list screens (patients, invoices, pharmacy inventory, beds, appointments).

## Deploy Order (Critical for RLS)

Always run migrations as the **table owner** (`DATABASE_ADMIN_URL` / `ehms_owner`), then re-apply row-level security policies:

```bash
cd backend/backend
alembic upgrade head
psql -v ON_ERROR_STOP=1 -d hospai -f ../../deploy/db/02_row_level_security.sql
```

## Stamping an Existing Pre-Alembic Database

If a database already has the current schema from `init_database()`, do **not** re-run `0001_baseline`. Stamp it at `0001_baseline` and then upgrade to `head`:

```bash
cd backend/backend
alembic stamp 0001_baseline
alembic upgrade head
```

## Expand / Contract Rule for Risky Changes

Never make breaking in-place column renames, type changes, or drops while old application workers may still be running:

1. **Expand**: Add the new column/index as nullable (or with a safe default) in one Alembic revision; deploy code that writes to both old and new columns and reads with fallback.
2. **Backfill**: Migrate existing rows in batches (separate script or batched migration).
3. **Contract**: Once all workers only read/write the new column, drop the old column/constraint in a subsequent Alembic revision.

## Rollback

- **Revision rollback**: `alembic downgrade -1` (supported for all revisions after `0001_baseline`).
- **Emergency legacy schema init**: Set `LEGACY_SCHEMA_INIT=1` for one release to fall back to `utils.database._run_legacy_schema_init()`.
