"""The Suggest Rx engine holds no clinical rules of its own: it lists approved options, screens them, and never invents a dose, vital, brand or 'CLEARED'."""
from ai.medicine_consultation_engine import ClinicalMedicineConsultationEngine, NO_PROTOCOL_MESSAGE


class _Cursor:
    def execute(self, *a, **k):
        return self

    def fetchone(self):
        return None


class _Conn:
    def cursor(self):
        return _Cursor()

    def close(self):
        pass


class _Db:
    def get_connection(self):
        return _Conn()

    def find_brands_for_generic(self, *a, **k):
        return []

    def find_hospital_stock(self, *a, **k):
        return []


def _run(options, **kw):
    engine = ClinicalMedicineConsultationEngine(_Db())
    args = dict(past_vitals=[], past_reports=[], past_diagnoses=[], allergies=[], current_vitals={}, current_symptoms="cough")
    args.update(kw)
    return engine.evaluate_consultation(treatment_options=options, **args)


def test_with_no_approved_option_nothing_is_suggested():
    out = _run([])
    assert out["medication_suggestions"] == []
    assert NO_PROTOCOL_MESSAGE in out["safety_guards"]


def test_a_listed_option_carries_no_invented_dose_and_no_clearance():
    out = _run([{"drug": "Amoxicillin", "role": "first_line", "diagnosis": "Pneumonia", "note": "n", "source_name": "ICMR", "source_page": 12}])
    med = out["medication_suggestions"][0]
    assert med["strength_and_form"] == med["dosage_frequency"] == med["duration"] == ""
    assert "CLEARED" not in str(out)
    assert med["evidence"]["source_name"] == "ICMR"
    assert out["provisional_diagnosis"] == ["Pneumonia"]


def test_a_recorded_allergy_withholds_the_medicine_and_missing_vitals_are_not_invented():
    out = _run([{"drug": "Amoxicillin", "role": "first_line", "diagnosis": "x"}], allergies=["amoxicillin"])
    assert out["medication_suggestions"] == [] and out["withheld_for_allergy"] == ["Amoxicillin"]
    ctx = out["patient_context_evaluated"]
    assert ctx["fever_detected"] is False and ctx["hypertension_detected"] is False       # no vitals sent: nothing is assumed


def test_avoid_options_are_warnings_not_suggestions():
    out = _run([{"drug": "Codeine", "role": "avoid", "diagnosis": "x", "note": "children"}])
    assert out["medication_suggestions"] == []
    assert any("AVOID" in g for g in out["safety_guards"])


def test_the_built_in_checklist_claims_no_publisher_version_or_date():
    from modules.smartrx import explanation
    for e in explanation.CURATED_EVIDENCE_REGISTRY:
        assert e["version"] is None and e["published"] is None and e["review_date"] is None
        assert "not a cited guideline" in e["source"]


def test_no_rule_fired_is_not_appropriate():
    from modules.smartrx import explanation
    out = explanation.build_explanation_input(
        {"allergy": {"status": "confirmed_none"}}, [{"item_id": "rx1", "name": "Paracetamol"}])
    f = out["engine_findings"][0]
    assert f["outcome"] != "Appropriate" and f["rule_version_ids"] == []
