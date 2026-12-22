"""Keep AI calls (the vLLM model, speech-to-text) from ever slowing the work that must stay fast.

Prescription safety checks (modules/smartrx: engine.py, checks.py) are deterministic and answer in milliseconds. The AI review and the
transcription are slow, optional and can hang or fail. A web worker has a few threads; if slow AI calls hold them, the safety check
queues behind them. Three layers stop that:

  * a hard timeout on the call itself (set by the caller; the model call passes it to the HTTP request)
  * a bulkhead: at most N AI calls run at once per service in this worker; the next one is refused at once ("busy") instead of
    waiting for a thread that the safety check needs
  * a circuit breaker: after a few consecutive failures the service is treated as down for a cool-down, and calls fail instantly
    ("circuit_open") instead of each waiting for its own timeout. With REDIS_URL set the open state is shared by every worker and
    container, so one worker's discovery protects all of them; without Redis each worker keeps its own.

Callers get `AiUnavailable(reason)` with reason "busy", "circuit_open", "timeout" or "error", and answer with the "AI unavailable"
fallback. Settings (environment, read at call time):
    AI_BREAKER_FAILURES            consecutive failures that open the breaker            (default 3)
    AI_BREAKER_COOLDOWN_SECONDS    how long it stays open before one trial call          (default 30)
    AI_MAX_CONCURRENT              concurrent calls per service per worker               (default 2; AI_<SERVICE>_MAX_CONCURRENT overrides)
    AI_REVIEW_TIMEOUT_SECONDS      timeout for the SmartRx AI review model call          (default 2.5)
    AI_CASE_REVIEW_TIMEOUT_SECONDS timeout for the doctor-requested whole-case review    (default 40)
"""
import logging
import os
import threading
import time

log = logging.getLogger(__name__)


class AiUnavailable(Exception):
    """The AI service cannot be used right now. `reason`: busy | circuit_open | timeout | error."""

    def __init__(self, reason: str, message: str = ""):
        super().__init__(message or reason)
        self.reason = reason


def _env_int(name: str, default: int) -> int:
    try:
        return max(1, int(os.getenv(name, "")))
    except ValueError:
        return default


def _env_float(name: str, default: float) -> float:
    try:
        value = float(os.getenv(name, ""))
        return value if value > 0 else default
    except ValueError:
        return default


def review_timeout() -> float:
    return _env_float("AI_REVIEW_TIMEOUT_SECONDS", 2.5)


def case_review_timeout() -> float:
    """The whole-case review is asked for by the doctor and reads far more than the per-medicine review: it may take longer."""
    return _env_float("AI_CASE_REVIEW_TIMEOUT_SECONDS", 40.0)


_redis_client = False        # False: not tried yet; None: unavailable


def _redis():
    global _redis_client
    if _redis_client is False:
        url = (os.getenv("REDIS_URL") or "").strip()
        _redis_client = None
        if url:
            try:
                import redis

                client = redis.Redis.from_url(url, socket_timeout=0.2, socket_connect_timeout=0.2)
                client.ping()
                _redis_client = client
            except Exception as exc:  # noqa: BLE001
                log.warning("AI breaker: Redis not usable (%s); each worker keeps its own breaker state", exc)
    return _redis_client


class _Breaker:
    def __init__(self, service: str):
        self.service = service
        self._lock = threading.Lock()
        self._failures = 0
        self._open_until = 0.0
        self._key_open = f"ehms:ai:{service}:open"
        self._key_fails = f"ehms:ai:{service}:fails"

    def _threshold(self) -> int:
        return _env_int("AI_BREAKER_FAILURES", 3)

    def _cooldown(self) -> float:
        return _env_float("AI_BREAKER_COOLDOWN_SECONDS", 30.0)

    def allow(self) -> bool:
        with self._lock:
            now = time.monotonic()
            if now < self._open_until:
                return False
            if self._open_until:                 # the cool-down is over: one trial call; a single failure re-opens it
                self._open_until = 0.0
                self._failures = self._threshold() - 1
        client = _redis()
        if client is not None:
            try:
                if client.exists(self._key_open):
                    return False
            except Exception:  # noqa: BLE001
                pass
        return True

    def success(self):
        with self._lock:
            self._failures = 0
        client = _redis()
        if client is not None:
            try:
                client.delete(self._key_fails)
            except Exception:  # noqa: BLE001
                pass

    def failure(self):
        with self._lock:
            self._failures += 1
            opened = self._failures >= self._threshold()
            if opened:
                self._open_until = time.monotonic() + self._cooldown()
        shared_failures = None
        client = _redis()
        if client is not None:
            try:
                shared_failures = client.incr(self._key_fails)
                client.expire(self._key_fails, int(self._cooldown() * 4))
                if shared_failures >= self._threshold():
                    client.set(self._key_open, 1, ex=max(1, int(self._cooldown())))
                    opened = True
            except Exception:  # noqa: BLE001
                pass
        if opened:
            log.warning("AI service %r marked unavailable for %.0fs after repeated failures", self.service, self._cooldown())

    def state(self) -> dict:
        with self._lock:
            open_now = time.monotonic() < self._open_until
            return {"service": self.service, "open": open_now, "consecutive_failures": self._failures,
                    "retry_in_seconds": round(max(0.0, self._open_until - time.monotonic()), 1) if open_now else 0}


_breakers: dict = {}
_bulkheads: dict = {}
_queued_counts: dict[str, int] = {}
_registry_lock = threading.Lock()


def _breaker(service: str) -> _Breaker:
    with _registry_lock:
        if service not in _breakers:
            _breakers[service] = _Breaker(service)
        return _breakers[service]


def _bulkhead(service: str) -> threading.BoundedSemaphore:
    with _registry_lock:
        if service not in _bulkheads:
            limit = _env_int(f"AI_{service.upper()}_MAX_CONCURRENT", _env_int("AI_MAX_CONCURRENT", 2))
            _bulkheads[service] = threading.BoundedSemaphore(limit)
        return _bulkheads[service]


def _is_timeout(exc: BaseException) -> bool:
    name = type(exc).__name__.lower()
    return "timeout" in name or isinstance(exc, TimeoutError)


def guarded(service: str, fn, *args, **kwargs):
    """Run fn(*args, **kwargs) for an AI service under the bulkhead and the breaker, or raise AiUnavailable at once.

    ImportError (the engine is not installed) is not a failure of the service and passes through unchanged."""
    breaker = _breaker(service)
    if not breaker.allow():
        raise AiUnavailable("circuit_open", f"{service} was failing; not trying again yet")
    bulkhead = _bulkhead(service)
    if not bulkhead.acquire(blocking=False):
        raise AiUnavailable("busy", f"{service} is already handling its maximum number of requests")
    try:
        result = fn(*args, **kwargs)
    except ImportError:
        raise
    except Exception as exc:  # noqa: BLE001
        breaker.failure()
        raise AiUnavailable("timeout" if _is_timeout(exc) else "error", str(exc)) from exc
    else:
        breaker.success()
        return result
    finally:
        bulkhead.release()


def guarded_queued(service: str, fn, *args, wait_seconds: float = 25.0, max_queued: int = 16, **kwargs):
    """Bounded waiting queue over the service bulkhead so excess advisory reviews wait for an inference slot."""
    breaker = _breaker(service)
    if not breaker.allow():
        raise AiUnavailable("circuit_open", f"{service} was failing; not trying again yet")
    bulkhead = _bulkhead(service)
    acquired = bulkhead.acquire(blocking=False)
    if not acquired:
        with _registry_lock:
            q = _queued_counts.get(service, 0)
            if q >= max_queued:
                raise AiUnavailable("busy", f"{service} review queue is full ({q}/{max_queued})")
            _queued_counts[service] = q + 1
        try:
            acquired = bulkhead.acquire(timeout=max(0.0, float(wait_seconds)))
        finally:
            with _registry_lock:
                _queued_counts[service] = max(0, _queued_counts.get(service, 1) - 1)
    if not acquired:
        raise AiUnavailable("busy", f"{service} queue wait timed out after {wait_seconds}s")
    try:
        result = fn(*args, **kwargs)
    except ImportError:
        raise
    except Exception as exc:  # noqa: BLE001
        breaker.failure()
        raise AiUnavailable("timeout" if _is_timeout(exc) else "error", str(exc)) from exc
    else:
        breaker.success()
        return result
    finally:
        bulkhead.release()


def state(service: str) -> dict:
    return _breaker(service).state()


def reset_for_tests():
    """Forget every breaker and bulkhead (tests change the environment between cases)."""
    global _redis_client
    with _registry_lock:
        _breakers.clear()
        _bulkheads.clear()
    _redis_client = False
