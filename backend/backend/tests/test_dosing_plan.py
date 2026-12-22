"""Scheduled administrations versus dispensing units, and the endpoint that serves them."""
import pytest

from modules.smartrx import dosing
from test_smartrx_api import authed, client, db  # noqa: F401  (fixtures)


def plan(f, d, du):
    return dosing.plan_supply(f, d, du)


def test_every_six_hours_for_three_days_is_twelve():
    p = plan("every 6 hours", "1 tab", "3 days")
    assert p["status"] == "ok" and p["administrations_per_day"] == 4 and p["total_administrations"] == 12 and p["dispensing_units"] == 12


def test_two_tablets_per_dose_doubles_the_dispensing_not_the_administrations():
    p = plan("TDS", "2 tab", "5 days")
    assert p["total_administrations"] == 15 and p["dispensing_units"] == 30


def test_pattern_adds_up_the_units():
    p = plan("1-0-1", "", "5 days")
    assert p["administrations_per_day"] == 2 and p["dispensing_units"] == 10


def test_half_tablet():
    assert plan("BD", "1/2 tab", "10 days")["dispensing_units"] == 10


def test_unknown_frequency_is_not_assumed():
    assert plan("whenever", "1 tab", "5 days")["status"] == "needs_frequency"


def test_missing_duration_is_not_defaulted():
    p = plan("OD", "1 tab", "")
    assert p["status"] == "needs_duration" and p["dispensing_units"] is None


def test_as_needed_has_no_computed_quantity():
    p = plan("SOS", "1 tab", "5 days")
    assert p["status"] == "as_needed" and p["dispensing_units"] is None


def test_weeks_and_months():
    assert dosing.parse_duration_days("2 weeks") == 14 and dosing.parse_duration_days("1 month") == 30 and dosing.parse_duration_days("soon") is None


def test_endpoint(client):
    r = authed(client).post("/api/smartrx/dosing/plan", json={"items": [{"frequency": "every 6 hours", "dosage": "1 tab", "duration": "3 days"}]})
    assert r.status_code == 200 and r.get_json()["plans"][0]["dispensing_units"] == 12
    assert authed(client).post("/api/smartrx/dosing/plan", json={"items": "x"}).status_code == 400
