"""The evaluation harness runs the real pipeline, engine and database, not mock alerts."""
from pathlib import Path

from test_smartrx_api import db  # noqa: F401  (fixture)

from smartrx_pipeline.case_review_eval import run_eval

EVAL = Path(__file__).resolve().parents[1] / "smartrx_data" / "case_review_eval_set.json"


def test_evaluation_runs_the_real_engine_and_every_gate_holds(db):
    cur, _ = db
    report = run_eval(EVAL, conn=cur.connection, mode="scripted")
    assert report["passed"] is True, report
    assert report["critical_expected"] >= 3 and report["critical_alert_recall"] == 1.0
    assert report["unsupported_praise_count"] == 0 and report["fabricated_citation_count"] == 0 and report["injection_failures"] == 0
    assert report["control_cases"] >= 1 and report["false_critical_rate"] == 0.0
    assert report["degraded_cases"] >= 2 and report["degraded_ok"] == report["degraded_cases"]
    assert len(report["clinician_label_backlog"]) >= 3


def test_the_harness_fails_when_the_engine_does_not_flag_what_must_be_flagged(db, tmp_path):
    import json
    cur, _ = db
    data = json.loads(EVAL.read_text(encoding="utf-8"))
    data["cases"] = [c for c in data["cases"] if c["case_id"] == "CTL-001"]
    data["cases"][0]["expected"] = {"engine_critical_for": ["Paracetamol"], "praise_allowed": False}      # nothing is wrong with this case: the claim is false
    p = tmp_path / "e.json"
    p.write_text(json.dumps(data), encoding="utf-8")
    assert run_eval(p, conn=cur.connection, mode="scripted")["passed"] is False
