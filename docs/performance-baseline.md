# EHMS Performance Baseline (D2-4 & D2-5)

## 1. Query Count Baseline (`tests/test_n_plus_one_queries.py`)

All five primary list endpoints execute in **O(1) bounded SQL queries** (`<= 1` query per call regardless of row count) against PostgreSQL 16 with `0002_list_query_indexes` applied:

| Screen / Endpoint | DB Function | Bounded Queries | Supporting Index |
|---|---|---|---|
| Patients | `get_all_patients` | 1 | `idx_patients_hospital_created`, `idx_patients_hosp_del_created` |
| Billing Invoices | `list_invoices` | 1 | `idx_invoices_hospital_created`, `idx_invoices_hosp_del_created` |
| Pharmacy Stock | `list_inventory_items` | 1 | `idx_pharmacy_inv_hosp_del_name` (partial index `WHERE deleted_at IS NULL`) |
| Beds | `list_beds` | 1 | `idx_bed_alloc_bed_status`, `idx_bed_alloc_admission` |
| Appointments | `list_appointments` | 1 | `idx_appointments_hosp_date_token` |

## 2. High-Volume `EXPLAIN (ANALYZE, BUFFERS)` Benchmark (PostgreSQL 16)

Seeded `5,000` patients, `5,000` appointments, `5,000` invoices, and `10,000` pharmacy inventory rows in isolated `hospai_test` (`tenant=1`, `ANALYZE` run before `EXPLAIN`):

- **`patients`** (`LIMIT 50`): `Index Scan Backward using idx_patients_hospital_created` — `Buffers: shared hit=5`, **Execution Time: `0.159 ms`**
- **`invoices`** (`LIMIT 50`): `Index Scan Backward using idx_invoices_hospital_created` — `Buffers: shared hit=5`, **Execution Time: `0.114 ms`**
- **`pharmacy_inventory`** (`LIMIT 50`, 10k rows): `Index Scan using idx_pharmacy_inv_hosp_del_name` — `Buffers: shared hit=3`, **Execution Time: `0.089 ms`**
- **`appointments`** (`LIMIT 50`): `Index Scan using idx_appointments_hosp_date_token` — `Buffers: shared hit=4`, **Execution Time: `0.128 ms`**
- **`bed_allocations`** (`bed_id = 1 AND status = 'active'`): **Execution Time: `0.015 ms`**

## 3. Live Locust Load Benchmark (`backend/backend/tests/load/locustfile.py`)

Command (against Waitress 8-thread WSGI server on `http://127.0.0.1:18010` + `hospai_test` PG16 with 5,000 seeded patients/appointments/invoices):

```bash
LOAD_BASE_URL=http://127.0.0.1:18010 LOAD_USERNAME=admin LOAD_PASSWORD=<test-pw> \
  locust -f backend/backend/tests/load/locustfile.py --headless -u 20 -r 5 -t 30s --host http://127.0.0.1:18010
```

### Measured Results (`20` concurrent users, `30s` sustained, Waitress 8 threads)
- **Aggregated**: `165` requests, **`0` failures (`0.00%`)**, **`5.79 req/s`**, p50 **`1600 ms`**, p95 **`3100 ms`**, p99 **`3600 ms`** (note: `/api/billing/invoices` still returns ~2.6 MB unpaginated JSON over 5,000 rows, which contends on single-process Python GIL/JSON serialization).
- `POST /api/auth/login`: `20` reqs, `0` fails, p50 `870 ms`, p95 `1700 ms`, p99 `1700 ms`
- `GET /api/patients?q=`: `83` reqs, `0` fails, p50 `1500 ms`, p95 `3000 ms`, p99 `3459 ms`
- `GET /api/billing/invoices`: `41` reqs, `0` fails, p50 `2500 ms`, p95 `3400 ms`, p99 `3689 ms` (~2.6 MB unpaginated payload)
- `GET /api/appointments [GET]` (`?limit=50&page=1`): `21` reqs, `0` fails, p50 `1700 ms`, p95 `2800 ms`, p99 `3500 ms` (57 KB paginated payload, down from 5.73 MB)

### Performance Acceptance Thresholds
- **Error rate**: `0.00%` (hard requirement)
- **Database query execution (5k–10k rows)**: `< 5 ms` per indexed list query (verified: `0.015 ms` – `0.159 ms`)
- **Production multi-worker target (Gunicorn 3w × 8t behind Nginx)**: `< 500 ms` p95 on paginated `/api/patients?limit=50` and `/api/appointments?limit=50`; add `?limit=` pagination to `/api/billing/invoices` before high-volume rollout.

## 4. N+1 Regression Guard
Use `shared.query_counter.count_queries` in `pytest` (see `tests/test_dev2_platform.py` and `tests/test_n_plus_one_queries.py`) to ensure list endpoints execute a bounded number of queries regardless of row count.
