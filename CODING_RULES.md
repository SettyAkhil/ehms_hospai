# Mandatory Coding Rules

1. **Preserve Existing Architecture & Code:** Do not delete or break existing modules (`frontend`, `frontend/server`, `backend/backend`, `backend/hr-api`, `ocr-frontend`, `ocr-backend`, `deploy`). All URL paths (`/`, `/keppler-ocr/`, `/hms-api/...`, `/hms-api/api/v1/...`, `/api/v1/...`, `/sync-api/...`) must remain intact.
2. **Multi-Tenancy (App + RLS):** Every query on a `hospital_id` table must explicitly filter by `current_hospital_id()`, and database connections must bind the tenant via `set_current_tenant(hospital_id)`.
3. **No Secrets in Git:** Never commit `.env`, API keys, Fernet keys, passwords, or `docs/audit-tasks/`. Always use `SETTINGS_ENCRYPTION_KEY` from environment variables.
4. **Verify Before Pushing:** Run `python -m pytest`, `npm run typecheck:baseline`, and `npm run build` before committing or pushing.
5. **Versioned Schema Changes:** New DB schema changes must use Alembic revisions (`backend/backend/migrations/versions/`) with `upgrade()` and `downgrade()`.
