# Performance & Load-Test Baseline

## Running the Load Test (Staging / Throwaway DB Only)
```bash
cd backend/backend
pip install locust
LOAD_BASE_URL=http://127.0.0.1:8010 \
LOAD_USERNAME=admin \
LOAD_PASSWORD=<test-password> \
locust -f tests/load/locustfile.py --headless -u 20 -r 5 -t 60s
```

## Target SLOs (Single-Node Reference)
| Endpoint | Target p95 Latency | Max Query Count |
|---|---:|---:|
| `POST /api/auth/login` | < 250 ms | <= 5 |
| `GET /api/patients?limit=50` | < 150 ms | <= 4 |
| `GET /api/billing/invoices?limit=50` | < 200 ms | <= 4 |
| `GET /api/appointments` | < 150 ms | <= 3 |

## N+1 Regression Guard
Use `shared.query_counter.count_queries` in `pytest` (see `tests/test_dev2_platform.py`) to ensure list endpoints execute a bounded number of queries regardless of row count.
