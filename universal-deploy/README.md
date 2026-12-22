# Universal HMS (UHMS) Multi-Service Deployment

This directory implements the multi-service production topology on `uhms-net` with `uhms-proxy` (`:8095`) as the sole published port:

- **Proxy:** `uhms-proxy` (`nginx.conf`)
- **Apps:** `uhms-hms-backend`, `uhms-hms-worker`, `uhms-hr-api`, `uhms-hr-worker`, `uhms-ocr-backend`, `uhms-ocr-worker`, `uhms-sync-server`
- **Data & Infra:** `hms-postgres`, `hr-postgres`, `ocr-postgres`, `qdrant`, `redis`

## Commands
```bash
cd universal-deploy && docker compose up -d --wait
docker compose ps
docker compose logs -f uhms-hms-backend
```
