"""Automated tests for the SmartRx Phase 2 clinical safety scorecard."""
from modules.smartrx import schemas
from smartrx_pipeline import scorecard


EXPECTED_CATEGORIES = {
    "kidney",
    "liver",
    "pregnancy",
    "children",
    "elderly",
    "interactions",
    "duplicates",
    "antibiotics",
    "allergies",
    "rare_or_unknown",
}


def test_scorecard_scenarios_schema_and_coverage():
    scenarios = scorecard.load_scenarios()
    assert 50 <= len(scenarios) <= 100
    baseline = scorecard.load_scenarios(baseline_only=True)
    assert len(baseline) == 20

    ids = [s["id"] for s in scenarios]
    assert len(ids) == len(set(ids)), "Duplicate scenario IDs"

    cats = {s["category"] for s in scenarios}
    assert cats == EXPECTED_CATEGORIES

    for s in scenarios:
        assert s["expected"] in ("must_alert", "must_not_alert", "must_flag_unknown")
        schemas.validate_evaluate(s["payload"])


def test_scorecard_live_and_preview_invariants():
    report = scorecard.run_scorecard()

    live = report["live"]["summary"]
    preview = report["preview"]["summary"]

    # Gate: latency p95 under 300 ms
    assert live["latency_p95_ms"] < 300.0
    assert preview["latency_p95_ms"] < 300.0

    # Gate: zero false alarms on must_not_alert controls
    assert live["false_alarms"] == 0
    assert preview["false_alarms"] == 0

    # Gate: unknown / uncovered drugs never look safe
    assert live["unknown_caught"] == live["unknown_total"]
    assert preview["unknown_caught"] == preview["unknown_total"]

    # Preview mode (with drafted rules) catches more than live mode
    assert preview["caught"] > live["caught"]
    assert live["caught"] >= 12
    assert preview["caught"] >= 22

    # Markdown formatter renders both modes cleanly
    md = scorecard.format_markdown(report)
    assert "## Mode: `live`" in md
    assert "## Mode: `preview`" in md


def test_age_based_rule_evaluation():
    from modules.smartrx import context, engine
    from modules.smartrx.knowledge import KnowledgeBase

    kb = KnowledgeBase(version="test-age")
    kb.name_to_moiety["aspirin"] = "M_ASPIRIN"
    kb.moiety_name["M_ASPIRIN"] = "Aspirin"
    kb.rules.append({
        "id": 901,
        "drug_name": "Aspirin",
        "category": "AGE_CONTRAINDICATION",
        "parameter": "age_years",
        "operator": "<",
        "threshold": "16",
        "unit": "years",
        "severity": "critical",
        "is_blocking": False,
        "message": "Avoid aspirin in children/adolescents under 16 due to Reye syndrome risk.",
        "recommendation": "Use paracetamol instead.",
        "source": "Test guideline",
        "status": "approved",
        "provenance": "cited",
        "source_id": None,
        "source_page": None,
        "moieties": {"M_ASPIRIN"},
    })
    cur = scorecard._NullCursor()

    child_payload = schemas.validate_evaluate({
        "patient_age": "8",
        "patient_allergies": "NKDA",
        "labs": {"egfr": 100},
        "items": [{"medicine": "Aspirin", "strength": "300mg"}],
    })
    child_res = engine.evaluate(cur, kb, context.build(cur, kb, child_payload, None), child_payload["items"])
    assert any(a["check"] == "age" and a["severity"] == "critical" for a in child_res["alerts"])

    adult_payload = schemas.validate_evaluate({
        "patient_age": "45",
        "patient_allergies": "NKDA",
        "labs": {"egfr": 100},
        "items": [{"medicine": "Aspirin", "strength": "75mg"}],
    })
    adult_res = engine.evaluate(cur, kb, context.build(cur, kb, adult_payload, None), adult_payload["items"])
    assert not any(a["check"] == "age" for a in adult_res["alerts"])


def test_phase5_sick_day_do_not_omit_and_excipients():
    from modules.smartrx import context, engine
    from modules.smartrx.knowledge import KnowledgeBase

    kb = KnowledgeBase(version="test-phase5")
    kb.name_to_moiety.update({"metformin": "M_MET", "insulin regular": "M_INS", "paracetamol": "M_PCM"})
    kb.moiety_name.update({"M_MET": "Metformin", "M_INS": "Insulin regular", "M_PCM": "Paracetamol"})
    kb.sick_day_rules.append({
        "id": 1,
        "moieties": {"M_MET"},
        "action": "hold",
        "triggers": ["dehydration", "vomiting"],
        "severity": "warning",
        "message": "Temporarily hold metformin during acute dehydrating illness.",
        "recommendation": "Resume once oral intake normalizes.",
        "source": "KDIGO Sick-Day Guidance",
        "status": "approved",
        "provenance": "cited",
    })
    kb.maintenance_do_not_omit.append({
        "id": 1,
        "moieties": {"M_INS"},
        "label": "Insulin",
        "severity": "warning",
        "message": "Never omit basal/regular insulin even during illness.",
        "recommendation": "Verify insulin regimen continues.",
        "source": "ISMP / ADA",
        "status": "approved",
        "provenance": "cited",
    })
    kb.excipient_rules.append({
        "id": 1,
        "excipient": "aspartame",
        "condition_code": "phenylketonuria",
        "condition_name": "Phenylketonuria",
        "severity": "critical",
        "message": "Aspartame contains phenylalanine and is contraindicated in PKU.",
        "recommendation": "Select an aspartame-free formulation.",
        "source": "Clinical Excipient Reference",
        "status": "approved",
        "provenance": "cited",
    })

    cur = scorecard._NullCursor()
    payload = schemas.validate_evaluate({
        "patient_age": "35",
        "patient_allergies": "NKDA",
        "sick_day": True,
        "illness_flags": ["vomiting"],
        "current_medications": ["Insulin regular"],
        "baseline_conditions": ["phenylketonuria"],
        "labs": {"egfr": 80},
        "items": [
            {"medicine": "Metformin", "strength": "500mg"},
            {"medicine": "Paracetamol", "strength": "500mg", "excipients": ["aspartame"]},
        ],
    })
    res = engine.evaluate(cur, kb, context.build(cur, kb, payload, None), payload["items"])
    checks_fired = {a["check"] for a in res["alerts"]}
    assert "sick_day" in checks_fired
    assert "do_not_omit" in checks_fired
    assert "excipient" in checks_fired


def test_phase4_and_phase6_pipeline_tools(tmp_path):
    from smartrx_pipeline import prepare_batches, preview_compare

    batch_summary = prepare_batches.prepare_all(out_dir=tmp_path)
    assert batch_summary["batch_b_dose_limits"] >= 30
    assert batch_summary["batch_c_reduced"] < batch_summary["batch_c_total_input"]
    assert (tmp_path / "batch_b_review.md").exists()
    assert (tmp_path / "batch_c_review.md").exists()
    assert (tmp_path / "batch_e_review.md").exists()

    cmp_rep = preview_compare.compare_batch([s["payload"] for s in scorecard.load_scenarios(baseline_only=True)])
    assert cmp_rep["prescriptions"] == 20
    assert cmp_rep["preview_clinical_alerts"] > cmp_rep["live_clinical_alerts"]
    assert any(u["name"] == "Zyxelimab" for u in cmp_rep["unknown_drugs"])


