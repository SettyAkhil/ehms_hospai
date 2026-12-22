# Developer Onboarding Guide — HospAI eHMS

## 1. Repository Map
- `backend/backend/` — Flask API + PostgreSQL data layer (`app.py`, `core/`, `modules/`, `shared/`, `utils/database.py`, `tests/`). See [backend/backend/ARCHITECTURE.md](../backend/backend/ARCHITECTURE.md) for module structure and security rules.
- `frontend/` — React + TypeScript + Vite SPA (`src/`) and production/sync server (`server/prod.mjs`, `server/sync/kvSync.mjs`).
- `deploy/` — Production Docker/Nginx/PostgreSQL/RLS configs and [deploy/ARCHITECTURE_SECTION_1.md](../deploy/ARCHITECTURE_SECTION_1.md).
- `docs/` — Developer docs, [mfa-api.md](mfa-api.md), and archived notes (`docs/notes/`).

---

## 2. Running Locally

### Backend (Flask + PostgreSQL)
```powershell
cd backend\backend
$env:DATABASE_URL="postgresql://postgres@127.0.0.1:62481/hospai"
$env:PORT="8010"
$env:SESSION_COOKIE_SECURE="false"
$env:SESSION_PEPPER="change-me-for-real-use"
$env:SEED_INITIAL_ADMIN="true"
$env:INITIAL_ADMIN_PASSWORD="Admin@2026!7"
python app.py
```
Verify: `http://127.0.0.1:8010/api/health`

### Frontend (Vite Dev or Production Server)
```powershell
cd frontend
npm install
npm run dev          # Vite dev server
# OR production bundle + sync proxy:
npm run build
$env:PORT="8443"
node server/prod.mjs
```
Verify: `http://127.0.0.1:8443/healthz`

---

## 3. Running Tests

### Backend (`pytest`)
```powershell
cd backend\backend
$env:DATABASE_URL="postgresql://postgres@127.0.0.1:62481/hospai"
python -m pytest -v
```

### Frontend
```powershell
cd frontend
npm run typecheck:baseline   # Enforceable typecheck (fails only on new errors)
npm run build                # Production Vite bundle check
npm run test:acl             # ACL tests
npm run test:billing-filter  # Billing filter tests
```

---

## 4. Branch & PR Rules
1. Branch from `main`: `git checkout -b <area>/<short-description>` (never commit secrets or `.env` files).
2. Run backend `pytest` and frontend `npm run typecheck:baseline` + `npm run build` before opening a PR.
3. Keep `utils/database.py`, `ErPage.tsx`, and `Administration.tsx` changes focused and small.

---

## 5. Adding a New Backend Module
Follow the checklist in [backend/backend/ARCHITECTURE.md](../backend/backend/ARCHITECTURE.md#adding-a-new-module):
- Create `backend/backend/modules/<name>/routes.py` with a Blueprint.
- Decorate every route with `@require_permissions(...)` and scope queries with `current_hospital_id()`.
- Log state changes with `log_audit_event(...)` and register the blueprint in `app.py`.
