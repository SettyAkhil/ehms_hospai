"""UC-2.1 (Prescribing Cascades) and UC-7 (Congenital / Baseline Condition Reconciliation) tests."""
from modules.smartrx import checks
from modules.smartrx.context import PatientContext
from modules.smartrx.knowledge import KnowledgeBase


def _kb():
    kb = KnowledgeBase(version="test")
    kb.cascades = [
        {
            "id": 1,
            "triggers": {"M_AMLODIPINE"},
            "cascades": {"M_FUROSEMIDE"},
            "adverse_effect": "pedal edema",
            "severity": "warning",
            "message": "Calcium-channel blocker induced ankle edema does not respond well to loop diuretics.",
            "recommendation": "Consider switching to an ACEi/ARB or reducing amlodipine dose.",
            "source": "Statin/CCB Cascade Guideline",
            "status": "approved",
            "provenance": "cited",
            "source_id": "SRC_001",
            "source_page": "12",
        }
    ]
    kb.baseline_rules = {
        "g6pd_deficiency": [
            {
                "id": 10,
                "condition_code": "g6pd_deficiency",
                "condition_name": "G6PD deficiency",
                "moieties": {"M_PRIMAQUINE"},
                "severity": "critical",
                "message": "Primaquine causes severe hemolytic anemia in G6PD-deficient patients.",
                "recommendation": "Avoid primaquine or check quantitative G6PD activity before dosing.",
                "source": "NVBDCP Malaria Guideline",
                "status": "approved",
                "provenance": "cited",
                "source_id": "SRC_002",
                "source_page": "44",
            }
        ]
    }
    return kb


def test_prescribing_cascade_flags_diuretic_for_ccb_edema():
    kb = _kb()
    lines = [(0, {"name": "Furosemide 40mg"}, None, {"M_FUROSEMIDE"})]
    current = [("Amlodipine 5mg", {"M_AMLODIPINE"}, "prescription from 10 days ago")]
    alerts = checks.prescribing_cascades(kb, lines, current)
    assert len(alerts) == 1
    assert alerts[0]["check"] == "prescribing_cascade"
    assert "pedal edema" in alerts[0]["title"]
    assert "Amlodipine 5mg" in alerts[0]["message"]


def test_baseline_condition_flags_g6pd_risk():
    kb = _kb()
    ctx = PatientContext(baseline_conditions=["g6pd_deficiency"])
    lines = [(0, {"name": "Primaquine 15mg"}, None, {"M_PRIMAQUINE"})]
    alerts = checks.baseline_conditions(kb, ctx, lines)
    assert len(alerts) == 1
    assert alerts[0]["check"] == "baseline_condition"
    assert alerts[0]["severity"] == "critical"
    assert "G6PD deficiency" in alerts[0]["title"]


def test_baseline_condition_silent_when_not_recorded():
    kb = _kb()
    ctx = PatientContext(baseline_conditions=[])
    lines = [(0, {"name": "Primaquine 15mg"}, None, {"M_PRIMAQUINE"})]
    assert checks.baseline_conditions(kb, ctx, lines) == []
