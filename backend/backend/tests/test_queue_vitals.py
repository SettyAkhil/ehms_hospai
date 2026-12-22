"""The doctor's queue carries the nurse's latest vitals, so a doctor's browser that already holds the visit still learns they were taken."""
from modules.queue import routes


class _Cur:
    def __init__(self, rows):
        self.rows = rows

    def execute(self, *a, **k):
        pass

    def fetchall(self):
        return self.rows


class _Conn:
    def __init__(self, rows):
        self.rows = rows

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def cursor(self):
        return _Cur(self.rows)


def _reading(patient, enc, created, **kw):
    base = {"patient_id": patient, "encounter_id": enc, "bp": None, "pulse": None, "temperature": None, "spo2": None,
            "respiratory_rate": None, "weight": None, "notes": None, "recorded_by": "nurse", "created_at": created}
    base.update(kw)
    return base


def test_a_visit_gets_its_own_vitals_and_a_visit_without_a_reading_gets_none(monkeypatch):
    rows = [_reading("P1", 10, "2026-12-16 10:00", bp="120/80", pulse="72"), _reading("P2", 20, "2026-12-16 10:05")]
    monkeypatch.setattr(routes, "get_connection", lambda *a, **k: _Conn(rows))
    queue = [{"patient_id": "P1", "encounter_id": 10}, {"patient_id": "P2", "encounter_id": 20}, {"patient_id": "P3", "encounter_id": 30}]
    routes._attach_latest_vitals(queue)
    assert queue[0]["vitals"]["bp"] == "120/80" and queue[0]["vitals"]["recorded_by"] == "nurse"
    assert "vitals" not in queue[1]          # a row with no value in it is not a reading
    assert "vitals" not in queue[2]          # nothing recorded: nothing shown, nothing invented


def test_a_visit_without_an_encounter_uses_the_patients_latest_reading(monkeypatch):
    rows = [_reading("P1", 1, "2026-12-15 09:00", bp="110/70"), _reading("P1", 2, "2026-12-16 09:00", bp="130/85")]
    monkeypatch.setattr(routes, "get_connection", lambda *a, **k: _Conn(rows))
    queue = [{"patient_id": "P1", "encounter_id": None}]
    routes._attach_latest_vitals(queue)
    assert queue[0]["vitals"]["bp"] == "130/85"
