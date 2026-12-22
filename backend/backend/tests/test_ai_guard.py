"""AI calls must never slow the deterministic safety check (ai/guard.py).

The guard tests need no database. The route tests use the shared SmartRx fixtures (client, db) and skip without a database.
"""
import threading
import time

import pytest
import requests

from ai import guard
from test_smartrx_api import authed, client, db, owner_cursor  # noqa: F401  (fixtures)


@pytest.fixture(autouse=True)
def fresh_guard(monkeypatch):
    for name in ("AI_BREAKER_FAILURES", "AI_BREAKER_COOLDOWN_SECONDS", "AI_MAX_CONCURRENT", "AI_VLLM_MAX_CONCURRENT", "AI_WHISPER_MAX_CONCURRENT",
                 "AI_REVIEW_TIMEOUT_SECONDS", "REDIS_URL"):
        monkeypatch.delenv(name, raising=False)
    guard.reset_for_tests()
    yield
    guard.reset_for_tests()


def _fail(exc=RuntimeError("boom")):
    def call():
        raise exc
    return call


# ---------------------------------------------------------------- the breaker -------------------------------------

def test_a_failing_service_is_cut_off_after_the_threshold_and_fails_fast(monkeypatch):
    monkeypatch.setenv("AI_BREAKER_FAILURES", "3")
    for _ in range(3):
        with pytest.raises(guard.AiUnavailable) as e:
            guard.guarded("vllm", _fail())
        assert e.value.reason == "error"
    called = []
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", lambda: called.append(1))
    assert e.value.reason == "circuit_open" and not called             # refused without even trying
    assert guard.state("vllm")["open"] is True


def test_one_success_resets_the_count(monkeypatch):
    monkeypatch.setenv("AI_BREAKER_FAILURES", "3")
    for _ in range(2):
        with pytest.raises(guard.AiUnavailable):
            guard.guarded("vllm", _fail())
    assert guard.guarded("vllm", lambda: "fine") == "fine"
    for _ in range(2):                                                   # two more failures are still under the threshold
        with pytest.raises(guard.AiUnavailable) as e:
            guard.guarded("vllm", _fail())
        assert e.value.reason == "error"


def test_after_the_cooldown_one_trial_call_decides(monkeypatch):
    monkeypatch.setenv("AI_BREAKER_FAILURES", "1")
    monkeypatch.setenv("AI_BREAKER_COOLDOWN_SECONDS", "0.2")
    with pytest.raises(guard.AiUnavailable):
        guard.guarded("vllm", _fail())
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", lambda: "x")
    assert e.value.reason == "circuit_open"
    time.sleep(0.3)
    assert guard.guarded("vllm", lambda: "recovered") == "recovered"       # the trial succeeded: closed again
    assert guard.guarded("vllm", lambda: "still fine") == "still fine"


def test_a_failed_trial_reopens_at_once(monkeypatch):
    monkeypatch.setenv("AI_BREAKER_FAILURES", "3")
    monkeypatch.setenv("AI_BREAKER_COOLDOWN_SECONDS", "0.2")
    for _ in range(3):
        with pytest.raises(guard.AiUnavailable):
            guard.guarded("vllm", _fail())
    time.sleep(0.3)
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", _fail())                                      # the trial
    assert e.value.reason == "error"
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", lambda: "x")
    assert e.value.reason == "circuit_open"                                 # one failure was enough: not three more


def test_services_are_independent():
    monkeypatch_env = None  # noqa: F841
    import os
    os.environ["AI_BREAKER_FAILURES"] = "1"
    try:
        with pytest.raises(guard.AiUnavailable):
            guard.guarded("vllm", _fail())
        assert guard.guarded("whisper", lambda: "ok") == "ok"               # a down model does not disable transcription
    finally:
        del os.environ["AI_BREAKER_FAILURES"]


def test_timeouts_are_told_apart_from_other_errors():
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", _fail(requests.exceptions.ReadTimeout("slow")))
    assert e.value.reason == "timeout"
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", _fail(ValueError("bad json")))
    assert e.value.reason == "error"


def test_a_missing_engine_is_not_the_services_fault(monkeypatch):
    monkeypatch.setenv("AI_BREAKER_FAILURES", "1")
    for _ in range(3):
        with pytest.raises(ImportError):
            guard.guarded("whisper", _fail(ImportError("faster-whisper")))
    assert guard.state("whisper")["open"] is False                          # not counted, so it never trips the breaker


# ---------------------------------------------------------------- the bulkhead ------------------------------------

def test_extra_calls_are_refused_at_once_instead_of_waiting_for_a_thread(monkeypatch):
    monkeypatch.setenv("AI_MAX_CONCURRENT", "1")
    started, release = threading.Event(), threading.Event()

    def slow():
        started.set()
        release.wait(5)
        return "done"

    worker = threading.Thread(target=lambda: guard.guarded("vllm", slow))
    worker.start()
    assert started.wait(2)
    began = time.perf_counter()
    with pytest.raises(guard.AiUnavailable) as e:
        guard.guarded("vllm", lambda: "second")
    assert e.value.reason == "busy" and time.perf_counter() - began < 0.1   # immediate
    release.set()
    worker.join(3)
    assert guard.guarded("vllm", lambda: "after") == "after"                 # the slot is free again, and being busy was not a failure
    assert guard.state("vllm")["consecutive_failures"] == 0


def test_the_limit_is_per_service_and_configurable(monkeypatch):
    monkeypatch.setenv("AI_MAX_CONCURRENT", "2")
    monkeypatch.setenv("AI_WHISPER_MAX_CONCURRENT", "1")
    assert guard._bulkhead("vllm")._value == 2
    assert guard._bulkhead("whisper")._value == 1


def test_the_review_timeout_is_short_by_default_and_configurable(monkeypatch):
    assert guard.review_timeout() == 2.5
    monkeypatch.setenv("AI_REVIEW_TIMEOUT_SECONDS", "8")
    assert guard.review_timeout() == 8.0
    monkeypatch.setenv("AI_REVIEW_TIMEOUT_SECONDS", "nonsense")
    assert guard.review_timeout() == 2.5


def test_the_model_call_really_receives_the_timeout(monkeypatch):
    from ai import vllm_provider
    seen = {}

    class Reply:
        status_code = 200

        def raise_for_status(self):
            pass

        def json(self):
            return {"choices": [{"message": {"content": "{}"}}]}

    monkeypatch.setattr(vllm_provider, "_model", lambda refresh=False, timeout=None: seen.setdefault("model_timeout", timeout) or "m")
    monkeypatch.setattr(vllm_provider.requests, "post", lambda *a, **k: seen.setdefault("post_timeout", k.get("timeout")) and Reply())
    vllm_provider._chat_completion([{"role": "user", "content": "x"}], timeout=2.5)
    assert seen["post_timeout"] == (2.5, 2.5) and seen["model_timeout"] == 2.5       # (connect, read)
    seen.clear()
    vllm_provider._chat_completion([{"role": "user", "content": "x"}])
    assert seen["post_timeout"] == (5, vllm_provider.VLLM_TIMEOUT_SECONDS)   # batch callers keep the long read default


# ---------------------------------------------------------------- the routes --------------------------------------

REVIEW = {"patient_id": "AIG-1", "items": [{"medicine": "Paracetamol 500"}], "diagnosis": "fever"}


def _model_returns(monkeypatch, text='{"overall_summary":"ok","items":[{"medicine":"Paracetamol 500","verdict":"okay","treats_condition":"fever","alert":null,"suggestion":""}]}'):
    from ai import vllm_provider
    monkeypatch.setattr(vllm_provider, "_resolved_model", "test-model", raising=False)
    monkeypatch.setattr(vllm_provider, "_chat_completion", lambda *a, **k: text)


def test_a_review_that_works_is_logged_with_model_prompt_hash_and_latency(client, db, owner_cursor, monkeypatch):
    cur, _ = db
    cur.execute("SELECT 1 FROM information_schema.columns WHERE table_schema = 'smartrx' AND table_name = 'evaluation_log' AND column_name = 'ai_model'")
    if not cur.fetchone():
        pytest.skip("migration 014 not applied")
    _model_returns(monkeypatch)
    owner_cursor.execute("DELETE FROM smartrx.evaluation_log WHERE patient_id = 'AIG-1'")
    res = authed(client).post("/api/smartrx/ai-review", json=REVIEW)
    assert res.status_code == 200 and res.get_json()["status"] == "ok"
    owner_cursor.execute("SELECT mode, ai_model, length(ai_prompt_sha256), ai_latency_ms, ai_status, duration_ms FROM smartrx.evaluation_log WHERE patient_id = 'AIG-1'")
    mode, model, hash_len, latency, status, duration = owner_cursor.fetchone()
    assert (mode, model, hash_len, status) == ("ai_review", "test-model", 64, "ok")
    assert latency is not None and latency >= 0
    assert duration is None                                              # the safety check's own latency numbers are not polluted
    owner_cursor.execute("DELETE FROM smartrx.evaluation_log WHERE patient_id = 'AIG-1'")


def test_the_prompt_itself_is_never_stored(client, db, owner_cursor, monkeypatch):
    cur, _ = db
    cur.execute("SELECT 1 FROM information_schema.columns WHERE table_schema = 'smartrx' AND table_name = 'evaluation_log' AND column_name = 'ai_model'")
    if not cur.fetchone():
        pytest.skip("migration 014 not applied")
    _model_returns(monkeypatch)
    owner_cursor.execute("DELETE FROM smartrx.evaluation_log WHERE patient_id = 'AIG-1'")
    authed(client).post("/api/smartrx/ai-review", json={**REVIEW, "diagnosis": "UNIQUE-DIAGNOSIS-TEXT"})
    owner_cursor.execute("SELECT row_to_json(l)::text FROM smartrx.evaluation_log l WHERE patient_id = 'AIG-1'")
    assert "UNIQUE-DIAGNOSIS-TEXT" not in owner_cursor.fetchone()[0]
    owner_cursor.execute("DELETE FROM smartrx.evaluation_log WHERE patient_id = 'AIG-1'")


def test_a_dead_model_gives_a_fast_unavailable_answer_after_the_first_failures(client, db, monkeypatch):
    from ai import vllm_provider
    monkeypatch.setenv("AI_BREAKER_FAILURES", "2")
    calls = []

    def hangs(*a, **k):
        calls.append(1)
        raise requests.exceptions.ConnectTimeout("model host not answering")

    monkeypatch.setattr(vllm_provider, "_chat_completion", hangs)
    reasons = []
    for _ in range(4):
        body = authed(client).post("/api/smartrx/ai-review", json=REVIEW).get_json()
        assert body["status"] == "unavailable" and body["items"] == []
        reasons.append(body["reason"])
    assert reasons == ["timeout", "timeout", "circuit_open", "circuit_open"]
    assert len(calls) == 2                                                # the model host was not asked again once it was known to be down


def test_while_the_ai_is_saturated_the_safety_check_still_answers_at_once(client, db, monkeypatch):
    from ai import vllm_provider
    monkeypatch.setattr(vllm_provider, "_chat_completion", lambda *a, **k: "{}")
    monkeypatch.setenv("AI_VLLM_MAX_CONCURRENT", "1")
    slot = guard._bulkhead("vllm")
    assert slot.acquire(blocking=False)                                    # an AI call is in flight and holds the only slot
    try:
        began = time.perf_counter()
        review = authed(client).post("/api/smartrx/ai-review", json=REVIEW).get_json()
        assert review == {"status": "unavailable", "reason": "busy", "overall_summary": "", "items": []}
        assert time.perf_counter() - began < 1.0                           # refused, not queued
        began = time.perf_counter()
        safety = authed(client).post("/api/smartrx/evaluate", json={"items": [{"medicine": "Paracetamol 500"}], "patient_age": "40"})
        assert safety.status_code == 200 and "alerts" in safety.get_json()
        assert time.perf_counter() - began < 1.0
    finally:
        slot.release()


def test_transcription_is_refused_politely_when_busy_or_failing(client, monkeypatch):
    import io
    import modules.ai_exports.routes as routes
    monkeypatch.setenv("AI_BREAKER_FAILURES", "1")
    monkeypatch.setattr(routes, "transcribe_audio", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("gpu out of memory")))

    def post():
        return authed(client).post("/api/ai/transcribe", data={"file": (io.BytesIO(b"RIFFxxxx"), "note.wav")}, content_type="multipart/form-data")

    first = post()
    assert first.status_code == 503 and first.get_json()["reason"] == "error" and first.headers.get("Retry-After") == "5"
    second = post()                                                        # now cut off: no second attempt at the failing engine
    assert second.status_code == 503 and second.get_json()["reason"] == "circuit_open"


def test_transcription_still_works_when_the_engine_does(client, monkeypatch):
    import io
    import modules.ai_exports.routes as routes
    monkeypatch.setattr(routes, "transcribe_audio", lambda *a, **k: "patient has fever")
    res = authed(client).post("/api/ai/transcribe", data={"file": (io.BytesIO(b"RIFFxxxx"), "note.wav")}, content_type="multipart/form-data")
    assert res.status_code == 200 and res.get_json() == {"text": "patient has fever"}


# ---------------------------------------------------------------- features that used to fail every time --------------

def test_the_helpers_the_routes_import_really_exist():
    """modules/ai_exports imported is_configured/generate_text from vllm_provider and smartrx called vllm_provider.is_configured();
    neither existed at module level, so both features silently answered "unavailable" / passed text through, always."""
    from ai import vllm_provider
    assert callable(vllm_provider.is_configured) and callable(vllm_provider.generate_text)


def test_is_configured_is_cached_so_it_is_not_a_network_call_per_request(monkeypatch):
    from ai import vllm_provider
    calls = []
    monkeypatch.setattr(vllm_provider, "_served_models", lambda timeout=5: calls.append(timeout) or ["model"])
    vllm_provider._configured_cache.update(value=None, at=0.0)
    assert vllm_provider.is_configured() is True and vllm_provider.is_configured() is True and vllm_provider.is_configured() is True
    assert len(calls) == 1 and calls[0] == 2                              # one short lookup, then the cached answer
    monkeypatch.setattr(vllm_provider, "_served_models", lambda timeout=5: (_ for _ in ()).throw(RuntimeError("down")))
    vllm_provider._configured_cache.update(value=None, at=0.0)
    assert vllm_provider.is_configured() is False


def test_dictation_clean_up_uses_the_model_when_there_is_one_and_passes_text_through_when_not(client, monkeypatch):
    from ai import vllm_provider
    monkeypatch.setattr(vllm_provider, "_served_models", lambda timeout=5: ["model"])
    vllm_provider._configured_cache.update(value=None, at=0.0)
    monkeypatch.setattr(vllm_provider, "_chat_completion", lambda *a, **k: "Patient has fever.")
    ok = authed(client).post("/api/ai/clean-transcript", json={"text": "pashent has fevar"}).get_json()
    assert ok == {"text": "Patient has fever.", "provider": "vllm"}
    monkeypatch.setattr(vllm_provider, "_chat_completion", lambda *a, **k: (_ for _ in ()).throw(requests.exceptions.ReadTimeout("slow")))
    down = authed(client).post("/api/ai/clean-transcript", json={"text": "pashent has fevar"}).get_json()
    assert down == {"text": "pashent has fevar", "provider": "passthrough"}     # the doctor's own words, untouched


def test_the_review_reaches_the_model_when_one_is_available(client, db, monkeypatch):
    """The end-to-end check that was missing: a working model gives a real review, not "unavailable"."""
    from ai import vllm_provider
    seen = []
    monkeypatch.setattr(vllm_provider, "_chat_completion", lambda *a, **k: seen.append(k.get("timeout")) or
                        '{"overall_summary":"fine","items":[{"medicine":"Paracetamol 500","verdict":"okay","treats_condition":"fever","alert":null,"suggestion":""}]}')
    body = authed(client).post("/api/smartrx/ai-review", json=REVIEW).get_json()
    assert body["status"] == "ok" and body["overall_summary"] == "fine" and body["items"][0]["verdict"] == "okay"
    assert seen == [guard.review_timeout()]                                    # and it was asked with the short timeout
