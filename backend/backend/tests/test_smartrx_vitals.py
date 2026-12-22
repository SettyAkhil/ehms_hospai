"""Vital signs in the SmartRx evaluation request: parsing, plausibility, and how a rule uses them. Pure tests: no database."""
import pytest

from modules.smartrx import engine
from modules.smartrx.context import PatientContext
from modules.smartrx.schemas import ValidationError, validate_evaluate


def vitals_of(raw):
    out = validate_evaluate({"items": [], "vitals": raw})
    return out["vitals"], out["vitals_rejected"]


def test_blood_pressure_text_is_split_into_systolic_and_diastolic():
    v, bad = vitals_of({"bp": "154/94"})
    assert v == {"systolic_bp": 154.0, "diastolic_bp": 94.0} and bad == []
    assert vitals_of({"bp": " 120 / 80 mmHg "})[0] == {"systolic_bp": 120.0, "diastolic_bp": 80.0}


def test_numbers_may_arrive_as_text_or_numbers():
    v, _ = vitals_of({"pulse": "88", "spo2": 97, "temp_c": "37.2", "resp_rate": 18})
    assert v == {"pulse": 88.0, "spo2": 97.0, "temp_c": 37.2, "resp_rate": 18.0}


@pytest.mark.parametrize("raw,name", [
    ({"spo2": 101}, "spo2"), ({"pulse": 5}, "pulse"), ({"temp_c": 98.6}, "temp_c"),      # a Fahrenheit value is NOT read as Celsius
    ({"pulse": "fast"}, "pulse"), ({"bp": "high"}, "systolic_bp"), ({"resp_rate": 400}, "resp_rate"),
])
def test_implausible_or_unreadable_readings_are_dropped_and_reported(raw, name):
    v, bad = vitals_of(raw)
    assert name not in v and name in bad


def test_systolic_not_above_diastolic_is_rejected_together():
    v, bad = vitals_of({"bp": "80/120"})
    assert v == {} and bad == ["diastolic_bp", "systolic_bp"]


def test_one_bad_reading_does_not_discard_the_good_ones():
    v, bad = vitals_of({"bp": "130/85", "spo2": 250})
    assert v == {"systolic_bp": 130.0, "diastolic_bp": 85.0} and bad == ["spo2"]


def test_no_vitals_is_not_an_error_and_changes_nothing():
    assert vitals_of(None) == ({}, []) and vitals_of({}) == ({}, [])


def test_vitals_must_be_an_object():
    with pytest.raises(ValidationError):
        validate_evaluate({"items": [], "vitals": "154/94"})


# --- how a rule uses a vital -------------------------------------------------------------------------------------------------

def rule(parameter, operator, threshold):
    return {"id": 1, "drug_name": "Diclofenac", "category": "VITAL_CAUTION", "parameter": parameter, "operator": operator,
            "threshold": threshold, "severity": "warning", "message": "m", "recommendation": "r", "source": "s", "status": "approved"}


def apply(r, **vitals):
    ctx, state = PatientContext(), {"not_evaluated": set(), "renal_unknown": {}}
    ctx.vitals = vitals
    alert = engine._rule_applies(r, {"name": "Diclofenac"}, None, ctx, 0, state)
    return alert, state


def test_a_vital_rule_fires_when_the_reading_crosses_the_threshold():
    alert, _ = apply(rule("systolic bp", ">=", "140"), systolic_bp=154.0)
    assert alert and alert["check"] == "vital" and "154" in alert["title"]


def test_a_vital_rule_stays_quiet_when_the_reading_is_fine():
    alert, state = apply(rule("systolic bp", ">=", "140"), systolic_bp=118.0)
    assert alert is None and not state["not_evaluated"]


def test_a_missing_vital_is_reported_not_assumed_normal():
    alert, state = apply(rule("spo2", "<", "92"))
    assert alert is None and any("spo2 not on record" in n for n in state["not_evaluated"])


def test_every_vital_name_the_engine_reads_can_be_used_by_a_rule_author():
    from modules.smartrx.review import ENGINE_PARAMETERS
    assert set(engine._VITAL_PARAM) - {"systolic blood pressure", "diastolic blood pressure", "heart rate", "oxygen saturation"} <= set(ENGINE_PARAMETERS)


# --- through the real HTTP route (needs the SmartRx database; skips otherwise) -------------------------------------------------

def test_vitals_sent_over_http_reach_the_engine_and_a_bad_reading_does_not_break_the_call(monkeypatch):
    from test_smartrx_api import authed, client as _client, db as _db  # noqa: F401
    pytest.importorskip("psycopg2")
    import psycopg2
    from utils.database import DATABASE_URL, _normalize_database_url
    try:
        psycopg2.connect(_normalize_database_url(DATABASE_URL), connect_timeout=3).close()
    except Exception as exc:
        pytest.skip(f"database not reachable: {exc}")
    from app import app
    import shared.session_auth as sa
    from core.auth import SESSION_COOKIE_NAME
    user = {"id": 1, "username": "tester", "hospital_id": 1, "permissions": ["patients.read", "patients.clinical.write"]}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)
    app.config["TESTING"] = True
    with app.test_client() as c:
        c.set_cookie(SESSION_COOKIE_NAME, "ok")
        body = {"items": [{"medicine": "Diclofenac", "strength": "75mg", "frequency": "BD"}], "patient_age": "62", "patient_sex": "male",
                "vitals": {"bp": "154/94", "pulse": "88", "spo2": 250}}
        r = c.post("/api/smartrx/evaluate", json=body)
        assert r.status_code == 200, r.get_data(as_text=True)
        data = r.get_json()
        assert data["context"]["vitals"] == {"systolic_bp": 154.0, "diastolic_bp": 94.0, "pulse": 88.0}
        assert "vital_unusable:spo2" in data["context"]["missing"]
        assert c.post("/api/smartrx/evaluate", json={"items": [], "vitals": "154/94"}).status_code == 400
