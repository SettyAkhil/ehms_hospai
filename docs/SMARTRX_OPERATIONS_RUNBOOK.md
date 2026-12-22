# SmartRx AI Review Operations Runbook

## Architecture in one line
Browser -> `POST /api/smartrx/case-review` -> `case_review_pipeline.run_review`: rules engine -> records on file -> dataset facts + guideline passages -> vLLM (one bounded retry) -> validation -> claim check (second model call) -> stored in `smartrx.ai_review_session`. The AI is advisory. The engine's findings are always returned and nothing here can clear, block or change a prescription.

## Failure scenarios

| Scenario | Symptom | System behaviour | Operator action |
|---|---|---|---|
| **vLLM down / unreachable** | `status: "unavailable"`, `ai_status` `error` or `timeout` | Engine findings still returned first. No AI praise or unverified claims. | Check `VLLM_BASE_URL` (`/v1/models`), the GPU host, the LAN route. Engine checks continue. |
| **Model returns invalid JSON** | one retry, then `unavailable` | Same as above. | Look at `validation_rejects` and logs; if frequent, check the model and `AI_CASE_REVIEW_TIMEOUT_SECONDS`. |
| **Circuit breaker open** (`ai/guard.py`) | `AiUnavailable("circuit_open")` at once | After `AI_BREAKER_FAILURES` (3) failures AI calls fail fast for `AI_BREAKER_COOLDOWN_SECONDS` (30). | Fix the cause; do not bypass the breaker. Redis shares breaker state across workers when `REDIS_URL` is set. |
| **Claim check cannot run** | concerns show "not re-checked"; no praise | Conservative: nothing is praised, concerns stay but are marked. | Same checks as vLLM down (it is the same model). |
| **Dataset unavailable** | `dataset.available = false` | Review says it is not mapped to the dataset; no invented rules. | Check PostgreSQL and `smartrx.schema_migrations`. |
| **Engine fails** | `deterministic.ran = false` | Clearance stays blocked on the client. | **P0.** Check Flask logs, the DB pool and `smartrx.rule_set_state`. |
| **Async review stuck `pending`** | session `ai_status = 'pending'` for minutes | The screen times out after about 60 s and keeps the engine's findings. With Celery a restart re-delivers the task (`acks_late`); on a thread it is lost. Either way the maintenance job marks it `error` after the grace period. | Doctor re-requests the review. Stuck rows can be listed with `SELECT id, created_at FROM smartrx.ai_review_session WHERE ai_status='pending' AND created_at < now() - interval '10 minutes'`. |

## Configuration
- `AI_PROVIDER=vllm`, `VLLM_BASE_URL`, `VLLM_MODEL`, `VLLM_API_KEY` (in `backend/.env`; never commit).
- `AI_CASE_REVIEW_TIMEOUT_SECONDS` (default 40), `AI_BREAKER_FAILURES`, `AI_BREAKER_COOLDOWN_SECONDS`.
- `SMARTRX_ASYNC_REVIEW=true` makes every review asynchronous (or the client sends `async: true`).
- `AI_REVIEW_RETENTION_DAYS` (default 90). `async_review.purge_expired_sessions(conn, dry_run=True)` first, then `dry_run=False`. Not scheduled; schedule it deliberately.

## Background work (Celery)
- `SMARTRX_ASYNC_BACKEND=celery` (with `CELERY_BROKER_URL` or `REDIS_URL`) queues asynchronous reviews as the task `smartrx.run_case_review` on the existing `celery-worker`. Without it, or if the broker cannot be reached when queuing, the review runs on a thread in the web worker, so it is never left pending for lack of a queue.
- `celery -A celery_worker beat` (run **one** instance; it is not in `deploy/docker-compose.prod.yml` yet, add a service with that command) runs `smartrx.maintenance` every 15 minutes: for each hospital it marks reviews still `pending` after `SMARTRX_PENDING_GRACE_MINUTES` (10) as `error`, and purges sessions older than `AI_REVIEW_RETENTION_DAYS`. Without beat, neither runs.

## Deploy
1. Back up the database. 2. `python modules/smartrx/migrate.py` (forward only, checksum locked: never edit an applied migration). 3. Deploy backend, then frontend. 4. Run `python smartrx_pipeline/case_review_eval.py --model live` against staging; it must exit 0. 5. Check `/api/smartrx/case-review/metrics`.

## Rollback
The review is additive. To switch the AI part off, set `AI_PROVIDER` to something other than `vllm`: reviews return `unavailable` with the engine's findings. The engine, the send gate and the clearance token are unaffected. Migrations 016 to 019 only add tables and columns; do not drop them.

## What to monitor
`/api/smartrx/case-review/metrics`: review count, AI availability rate, average latency, validation rejects, doctor decisions. Alert on availability under 95%, p95 over the timeout, and a rise in validation rejects.

## Clinical content
Draft dataset rows are labelled draft everywhere and are never evidence for praise. Rules go live only after a named clinician approves them. No script or model may set `extracted_by` to anything but a person.
