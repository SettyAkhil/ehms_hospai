"""Phase 4: shadow mode, metrics, retention, bounded work per request, and performance budgets."""
import os
import statistics
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "smartrx_pipeline"))

from modules.smartrx import context as context_mod, engine, knowledge, resolver  # noqa: E402
from test_smartrx_api import authed, client, db, owner_cursor, purge_interventions  # noqa: E402,F401  (fixtures)

import audit_retention  # noqa: E402

TAG = "P4-TEST"


@pytest.fixture
def clean(db, owner_cursor):
    cur, _ = db
    knowledge.reset_cache()
    def wipe():
        purge_interventions(owner_cursor, f"{TAG}%")
        for t in ("evaluation_log", "alert_override"):
            cur.execute(f"DELETE FROM smartrx.{t} WHERE patient_id LIKE '{TAG}%'")
        cur.execute("DELETE FROM smartrx.dose_limit WHERE note = 'TEST-FIXTURE'")
    wipe()
    yield cur
    wipe()
    knowledge.reset_cache()


def as_user(monkeypatch, permissions, hospital_id=1, name="reviewer"):
    import shared.session_auth as sa
    user = {"id": 7, "username": name, "hospital_id": hospital_id, "permissions": permissions}
    monkeypatch.setattr(sa, "get_session_user", lambda token: user if token == "ok" else None)


READ = ["patients.read", "patients.clinical.write"]
REVIEW = READ + ["pharmacy.inventory.write"]
IBU = {"patient_id": f"{TAG}-1", "patient_age": 40, "items": [{"medicine": "Ibuprofen", "strength": "400mg", "dosage": "1 tablet", "frequency": "TDS"}]}


# ------------------------------------------------------------------ shadow mode ----------------------------------------

@pytest.fixture
def draft_dose_rule(clean, db):
    cur, kb = db
    cur.execute("""INSERT INTO smartrx.dose_limit (moiety_identifier, population, max_single_mg, status, provenance, note, source,
                       source_id, source_page, source_quote)
                   VALUES (%s, 'adult', 1, 'draft', 'cited', 'TEST-FIXTURE', 'test', 'SRC_001', '1', 'a quote')""", (kb.moiety_for_name("ibuprofen"),))
    knowledge.reset_cache()


def dose_alerts(body):
    return [a for a in body["alerts"] if a["check"] == "dose"]


def test_draft_rules_never_reach_prescribers_even_while_a_reviewer_previews_them(client, monkeypatch, draft_dose_rule):
    as_user(monkeypatch, REVIEW)
    c = authed(client)
    preview = c.post("/api/smartrx/evaluate", json={**IBU, "shadow": True}).get_json()
    assert preview["mode"] == "shadow" and dose_alerts(preview) and dose_alerts(preview)[0]["knowledge_status"] == "draft"
    live = c.post("/api/smartrx/evaluate", json=IBU).get_json()
    assert live["mode"] == "live" and not dose_alerts(live)                  # the preview did not leak into the live snapshot
    assert preview["rule_set_version"].endswith("+shadow") and not live["rule_set_version"].endswith("+shadow")


def test_prescribers_cannot_ask_for_shadow_mode(client, monkeypatch, draft_dose_rule):
    as_user(monkeypatch, READ, name="doctor")
    res = authed(client).post("/api/smartrx/evaluate", json={**IBU, "shadow": True})
    assert res.status_code == 403 and res.get_json()["status"] == "forbidden"
    assert not dose_alerts(authed(client).post("/api/smartrx/evaluate", json=IBU).get_json())


def test_shadow_evaluations_are_logged_as_shadow(client, monkeypatch, clean):
    as_user(monkeypatch, REVIEW)
    authed(client).post("/api/smartrx/evaluate", json={**IBU, "shadow": True})
    clean.execute("SELECT mode, duration_ms FROM smartrx.evaluation_log WHERE patient_id = %s", (IBU["patient_id"],))
    mode, ms = clean.fetchone()
    assert mode == "shadow" and ms is not None and ms >= 0


def test_unsourced_rules_stay_out_of_shadow_mode(db, clean):
    cur, _ = db
    shadow = knowledge.get_knowledge(cur, include_draft=True)
    assert not [i for i in shadow.interactions if i["evidence"] == "curated" and i.get("provenance") == "unsourced"]
    assert not any(r.get("provenance") == "unsourced" for r in shadow.rules)


# ------------------------------------------------------------------ metrics --------------------------------------------

def seed_traffic(client):
    c = authed(client)
    c.post("/api/smartrx/evaluate", json={"patient_id": f"{TAG}-M", "encounter_id": "E1", "patient_allergies": "penicillin",
                                          "items": [{"medicine": "Augmentin 625"}, {"medicine": "Qwertyzol P4Unknown 10mg"}]})
    c.post("/api/smartrx/evaluate", json={"patient_id": f"{TAG}-M", "encounter_id": "E1", "patient_allergies": "penicillin",
                                          "items": [{"medicine": "Augmentin 625"}]})            # same prescription checked again while typing
    return c


def test_metrics_report_traffic_latency_unknown_drugs_and_acknowledgements(client, monkeypatch, clean):
    as_user(monkeypatch, REVIEW)
    c = seed_traffic(client)
    alert_id = next(a["id"] for a in c.post("/api/smartrx/evaluate", json={"patient_id": f"{TAG}-M", "encounter_id": "E1", "patient_allergies": "penicillin",
                                                                          "items": [{"medicine": "Augmentin 625"}]}).get_json()["alerts"] if a["severity"] == "critical")
    c.post("/api/smartrx/overrides", json={"patient_id": f"{TAG}-M", "encounter_id": "E1", "alert_id": alert_id, "severity": "critical",
                                           "reason_code": "no_alternative"})
    m = c.get("/api/smartrx/metrics?days=1").get_json()
    assert m["window_days"] == 1 and m["evaluations"]["live"] >= 3 and m["evaluations"]["with_critical"] >= 3
    assert m["evaluations"]["prescriptions_checked"] >= 1 and m["evaluations"]["partially_checked"] >= 1
    assert m["latency_ms"]["p95"] is not None and m["latency_ms"]["p95"] >= m["latency_ms"]["p50"] >= 0
    assert any(u["drug"].startswith("Qwertyzol P4Unknown") and u["count"] >= 1 for u in m["unrecognised_drugs"])
    assert any(a["check"] == "allergy" and a["severity"] == "critical" for a in m["alerts_by_check"])
    assert m["critical_alerts"]["distinct_shown"] >= 1 and m["critical_alerts"]["distinct_acknowledged"] >= 1
    assert 0 < m["critical_alerts"]["acknowledgement_rate"] <= 1
    assert m["override_reasons"].get("no_alternative", 0) >= 1
    assert set(m["knowledge_behind_alerts"]) <= {"verified", "cited", "hospital_policy", "unsourced", "none"}


def test_metrics_contain_no_patient_identifiers_or_clinical_text(client, monkeypatch, clean):
    as_user(monkeypatch, REVIEW)
    seed_traffic(client)
    body = authed(client).get("/api/smartrx/metrics?days=1").get_data(as_text=True)
    assert TAG not in body and "penicillin allergy" not in body.lower()


def test_metrics_are_for_reviewers_and_scoped_to_the_hospital(client, monkeypatch, clean):
    as_user(monkeypatch, READ, name="doctor")
    assert authed(client).get("/api/smartrx/metrics").status_code == 403
    as_user(monkeypatch, REVIEW)
    seed_traffic(client)
    before = authed(client).get("/api/smartrx/metrics?days=1").get_json()["evaluations"]["total"]
    as_user(monkeypatch, REVIEW, hospital_id=424242)
    assert authed(client).get("/api/smartrx/metrics?days=1").get_json()["evaluations"]["total"] == 0 < before
    assert authed(client).get("/api/smartrx/metrics?days=abc").status_code == 400


# ------------------------------------------------------------------ retention ------------------------------------------

@pytest.fixture
def owner_clean(owner_cursor):
    """Retention is the owner's maintenance job, so these tests run it (and set up its rows) as the owner."""
    purge_interventions(owner_cursor, f"{TAG}%")
    for t in ("evaluation_log", "alert_override"):
        owner_cursor.execute(f"DELETE FROM smartrx.{t} WHERE patient_id LIKE '{TAG}%'")
    yield owner_cursor
    purge_interventions(owner_cursor, f"{TAG}%")
    for t in ("evaluation_log", "alert_override"):
        owner_cursor.execute(f"DELETE FROM smartrx.{t} WHERE patient_id LIKE '{TAG}%'")


def old_rows(cur):
    cur.execute("INSERT INTO smartrx.evaluation_log (patient_id, evaluated_at, mode) VALUES (%s, NOW() - interval '800 days', 'live')", (f"{TAG}-OLD",))
    cur.execute("INSERT INTO smartrx.evaluation_log (patient_id, evaluated_at, mode) VALUES (%s, NOW() - interval '10 days', 'live')", (f"{TAG}-NEW",))
    cur.execute("INSERT INTO smartrx.alert_override (patient_id, alert_id, reason_code, created_at) VALUES (%s, 'x', 'other', NOW() - interval '800 days')", (f"{TAG}-OLD",))


def count(cur, table, patient):
    cur.execute(f"SELECT COUNT(*) FROM smartrx.{table} WHERE patient_id = %s", (patient,))
    return cur.fetchone()[0]


def test_retention_dry_run_deletes_nothing(owner_clean):
    old_rows(owner_clean)
    assert audit_retention.purge(owner_clean, 730)["evaluation_log"] >= 1
    assert count(owner_clean, "evaluation_log", f"{TAG}-OLD") == 1


def test_retention_removes_only_old_logs_and_never_touches_overrides_by_default(owner_clean):
    old_rows(owner_clean)
    audit_retention.purge(owner_clean, 730, apply=True)
    assert count(owner_clean, "evaluation_log", f"{TAG}-OLD") == 0 and count(owner_clean, "evaluation_log", f"{TAG}-NEW") == 1
    assert count(owner_clean, "alert_override", f"{TAG}-OLD") == 1                     # a documented decision is kept unless asked


def test_overrides_are_purged_only_when_a_period_is_given_explicitly(owner_clean):
    old_rows(owner_clean)
    audit_retention.purge(owner_clean, 730, apply=True, overrides_days=730)
    assert count(owner_clean, "alert_override", f"{TAG}-OLD") == 0


def test_retention_refuses_dangerously_short_periods(clean):
    with pytest.raises(ValueError):
        audit_retention.purge(clean, 7, apply=True)
    with pytest.raises(ValueError):
        audit_retention.purge(clean, 730, apply=True, overrides_days=90)


# ------------------------------------------------------------------ bounded work ---------------------------------------

def test_typo_correction_is_budgeted_so_a_page_of_unknown_names_stays_fast(db, monkeypatch):
    cur, kb = db
    calls = []
    real = resolver.difflib.get_close_matches
    monkeypatch.setattr(resolver.difflib, "get_close_matches", lambda *a, **k: calls.append(1) or real(*a, **k))
    ctx = context_mod.build(cur, kb, {}, hospital_id=1)
    started = time.perf_counter()
    result = engine.evaluate(cur, kb, ctx, [{"medicine": f"zzqx{i} nonsense"} for i in range(40)], 1)
    elapsed = time.perf_counter() - started
    assert len(calls) <= 2 * engine.FUZZY_BUDGET                                # two lookups per fuzzy attempt, 8 attempts at most
    assert sum(1 for a in result["alerts"] if a["id"].startswith("unmapped-")) == 40   # every unknown name is still reported
    assert elapsed < 3.0, f"40 unknown names took {elapsed:.1f}s"


# ------------------------------------------------------------------ performance budgets --------------------------------

BUDGET_MS = float(os.getenv("SMARTRX_PERF_BUDGET_MS", "300"))


def p95(samples):
    ordered = sorted(samples)
    return ordered[min(len(ordered) - 1, int(len(ordered) * 0.95))]


def test_evaluation_meets_the_latency_budget(db):
    cur, kb = db
    items = [{"medicine": m} for m in ["Augmentin 625", "Metformin 500", "Telmisartan 40", "Pantocid 40", "Dolo 650", "Warfarin 5mg",
                                       "Ibuprofen 400", "Ciprofloxacin 500", "Insulin glargine", "Colistin"]]
    samples = []
    for _ in range(25):
        started = time.perf_counter()
        ctx = context_mod.build(cur, kb, {"patient_allergies": "penicillin", "labs": {"egfr": 25}, "current_medications": ["Atorvastatin 20"]}, 1)
        engine.evaluate(cur, kb, ctx, items, 1)
        samples.append((time.perf_counter() - started) * 1000)
    assert p95(samples) < BUDGET_MS, f"p95 {p95(samples):.0f} ms (median {statistics.median(samples):.0f} ms) exceeds {BUDGET_MS:.0f} ms"


def test_catalogue_search_meets_the_latency_budget(client, db):
    c = authed(client)
    samples = []
    for q in ["dolo", "augmentin", "telmisartan", "metformin", "pantocid", "azithromycin"] * 5:
        started = time.perf_counter()
        assert c.get(f"/api/smartrx/catalog/search?q={q}&limit=15").status_code == 200
        samples.append((time.perf_counter() - started) * 1000)
    assert p95(samples) < 100, f"search p95 {p95(samples):.0f} ms"   # whole HTTP round trip incl. auth; the query itself is ~1 ms


# ------------------------------------------------------------------ request hygiene ------------------------------------

def test_rate_limits_are_per_session_not_per_address(client):
    from flask import request as flask_request
    from core.auth import SESSION_COOKIE_NAME
    import modules.smartrx.routes as routes
    from app import app
    with app.test_request_context("/", headers={"Cookie": f"{SESSION_COOKIE_NAME}=session-one"}, environ_base={"REMOTE_ADDR": "10.0.0.5"}):
        one = routes._session_key()
    with app.test_request_context("/", headers={"Cookie": f"{SESSION_COOKIE_NAME}=session-two"}, environ_base={"REMOTE_ADDR": "10.0.0.5"}):
        two = routes._session_key()
    with app.test_request_context("/", environ_base={"REMOTE_ADDR": "10.0.0.5"}):
        anonymous = routes._session_key()
    assert one != two and one.startswith("smartrx-session:") and "session-one" not in one      # same address, separate budgets, token never stored
    assert anonymous == "10.0.0.5"                                                              # no session: falls back to the address


def test_oversized_requests_are_refused_before_they_are_parsed(client, db):
    c = authed(client)
    big = {"patient_id": "x", "items": [{"medicine": "Paracetamol", "dosage": "y" * 70}] * 5000}
    res = c.post("/api/smartrx/evaluate", json=big)
    assert res.status_code == 413 and res.get_json()["status"] == "invalid_request"
    assert c.post("/api/smartrx/overrides", json={"reason_text": "z" * 300000}).status_code == 413
    ok = c.post("/api/smartrx/evaluate", json={"patient_id": f"{TAG}-S", "items": [{"medicine": "Paracetamol 500mg"}]})
    assert ok.status_code == 200
