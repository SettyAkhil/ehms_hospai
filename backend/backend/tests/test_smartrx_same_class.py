"""UC-1.2 Same-class duplicate therapy tests (clinician-configured drug class alerts)."""
from modules.smartrx import checks
from modules.smartrx.knowledge import KnowledgeBase


def _kb():
    kb = KnowledgeBase(version="test")
    kb.moiety_name = {
        "M_ASPIRIN": "Aspirin",
        "M_CLOPIDOGREL": "Clopidogrel",
        "M_IBUPROFEN": "Ibuprofen",
        "M_DICLOFENAC": "Diclofenac",
    }
    kb.classes = {
        "ANTIPLATELET": {
            "name": "Antiplatelets",
            "status": "approved",
            "members": {"M_ASPIRIN", "M_CLOPIDOGREL"},
            "alert_on_duplicate": False,
            "duplicate_severity": "warning",
            "duplicate_note": None,
        },
        "NSAID": {
            "name": "Non-steroidal anti-inflammatory drugs",
            "status": "approved",
            "members": {"M_IBUPROFEN", "M_DICLOFENAC"},
            "alert_on_duplicate": True,
            "duplicate_severity": "warning",
            "duplicate_note": "Avoid concurrent NSAIDs due to GI bleeding and renal risk.",
        },
    }
    kb.moiety_classes = {
        "M_ASPIRIN": {"ANTIPLATELET"},
        "M_CLOPIDOGREL": {"ANTIPLATELET"},
        "M_IBUPROFEN": {"NSAID"},
        "M_DICLOFENAC": {"NSAID"},
    }
    return kb


def test_legitimate_dual_antiplatelet_does_not_alert_by_default():
    kb = _kb()
    lines = [
        (0, {"name": "Aspirin 75mg"}, None, {"M_ASPIRIN"}),
        (1, {"name": "Clopidogrel 75mg"}, None, {"M_CLOPIDOGREL"}),
    ]
    alerts = checks.same_class_duplicates(kb, lines, current=[])
    assert alerts == []


def test_marked_class_alerts_on_different_drugs_in_same_class():
    kb = _kb()
    lines = [
        (0, {"name": "Ibuprofen 400mg"}, None, {"M_IBUPROFEN"}),
        (1, {"name": "Diclofenac 50mg"}, None, {"M_DICLOFENAC"}),
    ]
    alerts = checks.same_class_duplicates(kb, lines, current=[])
    assert len(alerts) == 1
    assert alerts[0]["check"] == "same_class_duplicate"
    assert alerts[0]["severity"] == "warning"
    assert alerts[0]["drug_class"] == "NSAID"
    assert "GI bleeding" in alerts[0]["message"]


def test_marked_class_alerts_against_current_medications():
    kb = _kb()
    lines = [(0, {"name": "Ibuprofen 400mg"}, None, {"M_IBUPROFEN"})]
    current = [("Diclofenac 50mg", {"M_DICLOFENAC"}, "prescription from 3 days ago")]
    alerts = checks.same_class_duplicates(kb, lines, current=current)
    assert len(alerts) == 1
    assert "prescription from 3 days ago" in alerts[0]["message"]


def test_same_exact_ingredient_does_not_double_fire_same_class_alert():
    kb = _kb()
    lines = [
        (0, {"name": "Ibuprofen 400mg"}, None, {"M_IBUPROFEN"}),
        (1, {"name": "Brufen 600mg"}, None, {"M_IBUPROFEN"}),
    ]
    alerts = checks.same_class_duplicates(kb, lines, current=[])
    assert alerts == []
