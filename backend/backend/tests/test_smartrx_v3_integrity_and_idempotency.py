import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from ai import guard
from modules.smartrx import hybrid_rag
from modules.smartrx.routes import _patient_in_hospital, _verify_encounter_patient_ownership


def test_patient_in_hospital_and_encounter_ownership():
    class FakeCur:
        def __init__(self, rows_by_query):
            self.rows_by_query = rows_by_query
            self._last = None

        def execute(self, sql, params=()):
            for key, val in self.rows_by_query.items():
                if key in sql:
                    self._last = val(params)
                    return
            self._last = None

        def fetchone(self):
            return self._last

    cur = FakeCur({
        "FROM patients": lambda p: (1,) if p == ("PAT-1", 1) else None,
        "FROM appointments WHERE patient_id": lambda p: (1,) if p == ("PAT-2", 1) else None,
        "SELECT patient_id FROM appointments": lambda p: ("PAT-1",) if p == ("ENC-1", 1) else None,
    })
    assert _patient_in_hospital(cur, "PAT-1", 1) is True
    assert _patient_in_hospital(cur, "PAT-2", 1) is True
    assert _patient_in_hospital(cur, "PAT-1", 2) is False
    assert _patient_in_hospital(cur, "PAT-999", 1) is False

    assert _verify_encounter_patient_ownership(cur, 1, "PAT-1", "ENC-1") is True
    assert _verify_encounter_patient_ownership(cur, 1, "PAT-2", "ENC-1") is False


def test_guarded_queued_serves_excess_concurrent_requests(monkeypatch):
    guard.reset_for_tests()
    monkeypatch.setenv("AI_MAX_CONCURRENT", "2")
    active = 0
    max_active = 0
    lock = threading.Lock()

    def work(i):
        nonlocal active, max_active
        with lock:
            active += 1
            max_active = max(max_active, active)
        time.sleep(0.05)
        with lock:
            active -= 1
        return f"ok-{i}"

    with ThreadPoolExecutor(max_workers=5) as ex:
        results = list(ex.map(lambda i: guard.guarded_queued("vllm", work, i, wait_seconds=5.0, max_queued=10), range(5)))
    assert results == [f"ok-{i}" for i in range(5)]
    assert max_active <= 2


def test_guarded_queued_rejects_when_queue_full(monkeypatch):
    guard.reset_for_tests()
    monkeypatch.setenv("AI_MAX_CONCURRENT", "1")
    started, release = threading.Event(), threading.Event()

    def slow():
        started.set()
        release.wait(2)
        return "done"

    t1 = threading.Thread(target=lambda: guard.guarded_queued("vllm", slow, wait_seconds=2.0, max_queued=1))
    t1.start()
    assert started.wait(2)
    t2 = threading.Thread(target=lambda: guard.guarded_queued("vllm", lambda: "q1", wait_seconds=2.0, max_queued=1))
    t2.start()
    time.sleep(0.05)
    with pytest.raises(guard.AiUnavailable) as exc:
        guard.guarded_queued("vllm", lambda: "q2", wait_seconds=2.0, max_queued=1)
    assert exc.value.reason == "busy"
    release.set()
    t1.join(3)
    t2.join(3)


def test_rerank_filters_wrong_medicine_passages():
    candidates = [
        {"evidence_id": "1", "snippet": "Metformin is contraindicated in severe renal impairment eGFR < 30.", "rrf_score": 0.03, "jurisdiction": "India"},
        {"evidence_id": "2", "snippet": "Amlodipine causes peripheral edema in hypertension.", "rrf_score": 0.02, "cosine_sim": 0.55},
    ]
    out = hybrid_rag._rerank_and_filter_evidence(candidates, medicine_terms=["metformin"], diagnosis_terms=["renal"], min_cosine=0.58, max_items=6)
    assert [x["evidence_id"] for x in out] == ["1"]
