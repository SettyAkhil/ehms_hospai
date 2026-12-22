# Developer Runbook

See [docs/ONBOARDING.md](docs/ONBOARDING.md) for full local setup instructions.

## Quick Local Start
1. **PostgreSQL:** Embedded `pgserver` (data in `backend/.pgdata`) or local PostgreSQL 16.
2. **HMS Backend (`hms-backend`, port `8010`):**
   ```powershell
   cd backend\backend
   $env:DATABASE_URL="postgresql://postgres@127.0.0.1:62273/hospai"
   $env:PORT="8010"
   $env:SESSION_COOKIE_SECURE="false"
   $env:SESSION_PEPPER="change-me-for-real-use"
   python app.py
   ```
3. **HMS Frontend + Sync Proxy (`frontend`, port `8443`):**
   ```powershell
   cd frontend
   npm run build
   $env:PORT="8443"
   node server/prod.mjs
   ```
4. **Verification:**
   - Backend: `cd backend\backend; python -m pytest -v`
   - Frontend: `cd frontend; npm run typecheck:baseline; npm run build; npm run test:acl; npm run test:e2e`
