from modules.smartrx import treatment


class _FakeKB:
    def __init__(self, options):
        self.treatment_options = options

    def moiety_for_name(self, name):
        return name.strip().lower()


def test_alias_expansion_matches_national_guideline():
    kb = _FakeKB([
        {
            "diagnosis": "Type 2 Diabetes Mellitus",
            "keywords": "diabetes",
            "icd10": "E11",
            "drug": "Metformin",
            "moiety": "metformin",
            "role": "first_line",
            "source_id": "ICMR_DM",
            "source_page": "12",
            "source_name": "ICMR Diabetes Guideline",
            "jurisdiction": "India",
        },
        {
            "diagnosis": "Hypertension",
            "keywords": "high blood pressure",
            "icd10": "I10",
            "drug": "Amlodipine",
            "moiety": "amlodipine",
            "role": "first_line",
            "source_id": "ICMR_HTN",
            "source_page": "8",
            "source_name": "ICMR HTN Guideline",
            "jurisdiction": "India",
        },
        {
            "diagnosis": "Dengue Fever",
            "keywords": "dengue",
            "icd10": "A90",
            "drug": "Ibuprofen",
            "moiety": "ibuprofen",
            "role": "avoid",
            "note": "NSAIDs increase bleeding risk in dengue.",
            "source_id": "NVBDCP_DENGUE",
            "source_page": "19",
            "source_name": "NVBDCP Dengue Guideline",
            "jurisdiction": "India",
        },
    ])

    # Shorthand alias T2DM -> Type 2 Diabetes Mellitus
    st1, al1 = treatment.evaluate_guideline_suitability(kb, "T2DM", "Metformin", {"metformin"})
    assert st1 == "first_line"
    assert al1 is None

    # Shorthand alias HTN -> Hypertension, off-guideline medicine triggers warning with first-line options
    st2, al2 = treatment.evaluate_guideline_suitability(kb, "HTN", "Azithromycin", {"azithromycin"})
    assert st2 == "off_guideline"
    assert al2["severity"] == "warning"
    assert "Amlodipine" in al2["recommendation"]

    # Guideline 'avoid' triggers critical alert
    st3, al3 = treatment.evaluate_guideline_suitability(kb, "Dengue Fever", "Ibuprofen", {"ibuprofen"})
    assert st3 == "avoid"
    assert al3["severity"] == "critical"
    assert "AVOID" in al3["message"]
