# 1. High-Level System Architecture

EHMS runs as one database serving many hospitals, behind a small set of stateless application containers. This section describes the
production topology in `deploy/docker-compose.prod.yml`, who may touch what, and what happens when a part fails. Every statement below
is backed by a file in this repository or a test in `backend/backend/tests/`.

## 1.1 Topology

```
                                   INTERNET
                                      |
                              TLS 443 | 80 -> redirect
                                      v
                    +-------------------------------------+
                    |  nginx   (the only published port)  |   TLS, security headers, per-client rate
                    |                                     |   limits (login 6/min, AI 20/min, API 40/s),
                    +----------+---------------+----------+   upload limits (64 MB; 200 MB bulk import)
                       /hms-api/*|               | everything else
                                 v               v
              +------------------------+   +--------------------+
              | backend  x2 (replicas) |   | web  (Node)        |   React app, shared-data sync,
              | Gunicorn: 3 workers x  |   | static + /sync-api |   /vllm-api proxy (signed-in only)
              | 8 threads, Flask       |   +--------------------+
              | runs as ehms_app_user  |
              +---+--------+--------+--+
                  |        |        |
       SQL (pooled)        |        | guarded HTTP (2.5 s timeout, <=2 at a time,
                  |        |        |  circuit breaker)
                  v        |        v
          +--------------+ |   +----------------------+
          |  pgbouncer   | |   | vLLM  qwen3-vl-8b    |   optional: a slow or absent model never
          |  transaction | |   | (GPU)                |   delays the deterministic safety check
          |  pooling     | |   +----------------------+
          |  25 + 5      | |
          +------+-------+ |        +-----------------------+
                 |         +------->| redis                 |  rate limits, shared AI circuit-breaker
                 v                  |                       |  state, Celery broker
   +--------------------------+     +-----------+-----------+
   | db-primary  (PostgreSQL) |                 ^
   |  - row-level security    |                 |
   |  - audit logs partitioned|     +-----------+-----------+
   |  - WAL archive ----------+--+  | celery-worker         |  bulk import, broadcasts, embeddings;
   +-----+--------------------+  |  | runs as ehms_app_user |  each task runs inside its own hospital
         | streaming WAL         |  +-----------------------+
         v                       v
   +-------------+      +----------------+     +--------------------+
   | db-replica  |      | wal_archive    |<----| db-backup          |  base backup every 24 h, kept 14 days;
   | hot standby |      | (volume)       |     | (pg_basebackup)    |  archived WAL pruned behind the oldest
   | read-only   |      +----------------+     +--------------------+  backup  => point-in-time recovery

   One-shot jobs on every deploy (idempotent), AS THE TABLE OWNER, in this order:
     db-roles (create ehms_owner / ehms_app_user)  ->  migrate (schema, seeding, SmartRx migrations)
       ->  db-rls (row-level-security policies)    ->  backend / celery-worker start
   audit-maintenance (daily): creates the next months' audit-log partitions.
```

## 1.2 Who may do what (trust boundaries)

| Component | Database identity | Can change schema | Can bypass tenant isolation |
|---|---|---|---|
| backend, celery-worker (the web tier) | `ehms_app_user` via PgBouncer | no | no (not a superuser, not `BYPASSRLS`) |
| migrate, audit-maintenance | `ehms_owner` (direct) | yes | only by explicit owner policy |
| db-roles, db-rls (one-shot) | database superuser | yes | yes (they run once and exit) |
| web, nginx, redis, vllm | none | n/a | n/a |

The web tier holds **no owner credentials**: a compromise of a web container cannot alter tables, drop data, or disable the policies.

## 1.3 Multi-tenancy: the database enforces it

* One database, many hospitals. Every table that belongs to a hospital is covered by PostgreSQL **row-level security** (133 tables: 128 in the application schema and 5 in SmartRx). The
  runtime role can only see and write rows whose `hospital_id` equals the hospital set for the current transaction; with no hospital
  set it sees nothing (fail closed). A query that forgets its `WHERE hospital_id = ...` therefore cannot leak or damage another hospital.
* The hospital is set once per request from the signed-in user (`set_config('app.current_hospital_id', ..., true)`, transaction-local,
  so it never leaks between clients that share a pooled connection).
* Child tables with no `hospital_id` of their own (invoice lines, ICU charts, ...) are protected through their parent row; seven
  hospital-owned finance/HR/facility tables gained a `hospital_id` that the database fills in from the request.
* The few steps that must happen before a hospital is known (finding a session from its token, a public card link, a WhatsApp reply
  matched by phone number, a delivery receipt) are narrow database functions that return identifiers only; everything after them runs
  inside the hospital they name. Five tables are deliberately global (hospital registry, WhatsApp configuration/templates/media,
  patient-feedback matched by phone); `deploy/db/02_row_level_security.sql` prints each with its reason, and a test fails if any other
  table is left outside.
* Tests: `test_row_level_security.py`, `test_tenantless_paths.py`; `EHMS_STRICT_TENANT=1` makes any statement without a hospital an error.

## 1.4 Compliance logs

`audit_logs` and `emr_access_logs` are partitioned by month (a default partition means an insert never fails for lack of one) and are
**append-only for the application**: INSERT and SELECT only, a trigger refuses UPDATE/DELETE for everyone unless maintenance says so,
and the runtime role cannot read a partition directly to get around the parent's rules. Old data leaves only by dropping a whole
partition, a deliberate owner action (`python -m utils.audit_partitions --drop-older-than-months N --confirm`).

## 1.5 Connection pooling

PgBouncer in transaction mode lets 1,000 client connections share 25 (+5 reserve) PostgreSQL connections. Each backend worker keeps
a pool of 1 to 10 (`PG_POOL_MIN/MAX`); the maximum must be at least the number of Gunicorn threads per worker, because the pool raises
when empty instead of waiting (measured: a maximum of 5 with 8 threads failed 37% of requests; 10 failed none). Application code
holds no session state (`test_no_session_state.py` enforces it). Migrations connect directly, not through the pooler.

## 1.6 AI and voice, kept off the critical path

The deterministic safety check (`modules/smartrx/engine.py`, `checks.py`) answers in milliseconds and never calls a model. The AI review
and the speech-to-text are optional and run under `ai/guard.py`: a hard timeout (2.5 s for the review), at most 2 concurrent calls per
service per worker (extra calls are refused at once, never queued), and a circuit breaker that treats a failing service as down for
30 s after 3 consecutive failures (state shared across all workers through Redis). Each AI review is logged in `smartrx.evaluation_log`
with the model name, the SHA-256 of the exact prompt (never the prompt, which holds patient context), the latency and the outcome.
Background work (bulk import, broadcasts, embeddings) runs in `celery-worker`, not in request threads.

## 1.7 Failure behaviour

| Failure | What happens |
|---|---|
| A backend replica dies | nginx re-resolves the service name every 10 s and retries the other replica on connection errors (configured and syntax-checked, not load-tested) |
| vLLM slow, down, or saturated | the AI review answers "unavailable" within the timeout or at once; the safety check is unaffected |
| Redis down | the AI breaker falls back to per-worker state (tested); queued background tasks wait for the broker; how the rate limiter behaves without Redis depends on Flask-Limiter's configuration and has not been tested |
| PgBouncer down | database requests fail until it is back (it restarts automatically); the stateless web tier needs no action |
| db-primary lost | promote the standby: `docker compose exec db-replica pg_ctl promote -D "$PGDATA"`, then point `db` at it (below) |
| Bad deploy or data error | point-in-time recovery from the last base backup plus the archived WAL (below) |

**Promoting the standby:** the replica already holds everything the primary had acknowledged (streaming, with a replication slot).
After `pg_ctl promote`, give the promoted container the network alias `db` (and `db-primary`) and restart `pgbouncer`. Replication is
asynchronous, so a failure can lose the last moments of writes; use synchronous replication (`synchronous_standby_names`) if that is
unacceptable, at the cost of write latency.

**Point-in-time recovery:** stop the stack; empty a scratch data directory; extract the newest `base_*` backup from `pgbackups` into it
(`base.tar.gz`, and `pg_wal.tar.gz` into `pg_wal`); create `recovery.signal`; set
`restore_command = 'cp /wal_archive/%f %p'` and `recovery_target_time = '<UTC timestamp>'` in `postgresql.auto.conf`; start PostgreSQL on it
and wait for "recovery stopping before commit"; promote. Rehearse this before you need it.

## 1.8 What is not covered here

* The database primary is a single node; the standby gives fast recovery, not automatic failover (that needs Patroni or a managed service).
* vLLM needs a GPU host; remove the service and point `VLLM_BASE_URL` / `VLLM_URL` at one if the model runs elsewhere.
* The replica is read-only and unused by the application today; reporting queries could be pointed at it.
* Secrets live in `deploy/.env.prod`; use your platform's secret store if you have one.
