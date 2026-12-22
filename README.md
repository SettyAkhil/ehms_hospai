# EHMS — Universal Hospital Management System (UHMS)

Hospital management system: patient registration, OP, ER, IP, ICU, OT, beds, lab, radiology, pharmacy,
billing, insurance, HR & workforce, reports, AI assistance (OCR, summaries, speech-to-text, prescription
reading) and SmartRx prescription-safety checks.

| Document | For |
|---|---|
| **This README** | What the system is, how it is architected, built, and deployed |
| [DEVELOPER_RUNBOOK.md](DEVELOPER_RUNBOOK.md) | Running the code on a developer's own machine |
| [CODING_RULES.md](CODING_RULES.md) | **Mandatory** rules for every change and every push |
| [CHANGES.md](CHANGES.md) | What the latest change set did and why |
| [docs/ONBOARDING.md](docs/ONBOARDING.md) | Local dev setup, test suites, and adding modules |
| [docs/mfa-api.md](docs/mfa-api.md) | TOTP MFA API contract |
| [docs/migrations.md](docs/migrations.md) | Alembic migrations and expand/contract rules |

---

## Architecture

```
users ─HTTPS─▶ edge proxy ─HTTP, LAN─▶ uhms-proxy (nginx, :8095)
                                              │   the only published port
            ┌─────────────────┬──────────────────┬───────┼────────────────┬──────────────────┐
            ▼                 ▼                  ▼       ▼                ▼                  ▼
      HMS web app       OCR web app        hms-backend  hr-api        ocr-api           sync-server
       (static /)    (static /keppler-ocr/)  (Flask)   (FastAPI)     (FastAPI)          (Node)
                                             │  hms-worker │ hr-worker  │ ocr-worker
                                             ▼             ▼            ▼   + qdrant
                                        hms-postgres   hr-postgres  ocr-postgres       redis (shared)

  AI model servers on the LAN (called by name):  gpu-server:8700 vLLM qwen3-vl-8b
                                                 gpu-server:8701 embeddings qwen3-embedding-0.6b
                                                 whisper-server:8001 Whisper large-v3
```

### URL Paths (All on One Site)

| Path | Goes to |
|---|---|
| `/` | HMS web app |
| `/keppler-ocr/` | OCR web app |
| `/hms-api/api/v1/...` | `hr-api` (HR & workforce) |
| `/hms-api/...` | `hms-backend` (Flask API) |
| `/api/v1/...` | `ocr-backend` (FastAPI) |
| `/sync-api/...`, `/vllm-api/...`, `/app-config.json` | `sync-server` (Node) |

Sign-in is the HMS login everywhere: `hr-api`, `ocr-backend`, and `sync-server` verify the HMS session with
`hms-backend`. OCR access requires the **Hosp AI** module on the user's account.

---

## Repository Layout

All existing codebases are preserved without deletion:

```
ehms/
├── frontend/               HMS web app (React 19, TypeScript, Vite) → built to dist/
│   └── server/             Node production/sync server (shared live data, /hms-api proxy, AI proxy)
├── backend/
│   ├── backend/            HMS API (Flask) + Celery worker; SmartRx data and loader (hms-backend)
│   └── hr-api/             HR API (FastAPI) + Celery worker/scheduler
├── ocr-frontend/           OCR web app (React, Vite)
├── ocr-backend/            OCR API (FastAPI) + Celery worker (CPU models)
├── deploy/                 Docker Compose, Dockerfiles, nginx, PostgreSQL RLS, .env.prod.example
└── docs/                   Developer guides, API contracts, archived notes (docs/notes/)
```

| Codebase | Language | Production Service | Database |
|---|---|---|---|
| `frontend` (UI) | TypeScript, React 19, Vite | Static files in proxy | None |
| `frontend/server` (`sync-server`) | Node 22 | `uhms-sync-server` | File store + session check |
| `backend/backend` (`hms-backend`) | Python 3.12, Flask | `uhms-hms-backend`, `uhms-hms-worker` | `hms-postgres` |
| `backend/hr-api` | Python 3.12, FastAPI | `uhms-hr-api`, `uhms-hr-worker` | `hr-postgres` |
| `ocr-frontend` | TypeScript, React 19, Vite | Static files in proxy | None |
| `ocr-backend` | Python 3.11, FastAPI | `uhms-ocr-api`, `uhms-ocr-worker` | `ocr-postgres` + `qdrant` |

---

## Production Safety & Deployment

- `APP_ENV=production` refuses to start unless `SESSION_PEPPER` (16+ chars), `SESSION_COOKIE_SECURE=true`, `DATABASE_URL`, and `SETTINGS_ENCRYPTION_KEY` (valid Fernet key) are set.
- Database schema changes are versioned via Alembic (`backend/backend/migrations/`) followed by PostgreSQL Row-Level Security (`deploy/db/02_row_level_security.sql`).
- Timestamps are stored and served in UTC and displayed in IST by the UI.
- See [DEVELOPER_RUNBOOK.md](DEVELOPER_RUNBOOK.md) for local startup and [docs/ONBOARDING.md](docs/ONBOARDING.md) for test commands.
