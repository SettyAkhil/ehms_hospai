"""'No rule on file' must never read as 'checked and safe', and the guideline search must cope with how doctors really write.

The first half needs no database. The second half reuses the database fixture of test_smartrx_api and skips without one.
"""
import pytest

from modules.smartrx import engine, guidelines, knowledge

from test_smartrx_api import authed, client, db, run  # noqa: F401  (fixtures)


# ---------------------------------------------------------------- query preparation (no database) ---------------

def test_abbreviations_are_spelled_out():
    strict, _ = guidelines.prepare_queries("HTN")
    assert strict == "hypertension"
    strict, _ = guidelines.prepare_queries("T2DM with CKD")
    assert "diabetes" in strict and "kidney" in strict


def test_clinical_note_is_reduced_to_its_key_words_with_a_relaxed_fallback():
    strict, relaxed = guidelines.prepare_queries("k/c/o HTN, DM on tab amlodipine presenting with fever and cough x 3 days")
    assert "hypertension" in strict and "amlodipine" in strict and "cough" in strict
    assert "tab" not in strict.split() and "days" not in strict.split()
    assert relaxed and " or " in relaxed


def test_search_operators_are_passed_through_untouched():
    assert guidelines.prepare_queries('"septic shock" -neonatal') == ('"septic shock" -neonatal', None)
    assert guidelines.prepare_queries("fever or cough")[1] is None


def test_single_word_has_no_relaxed_form():
    assert guidelines.prepare_queries("dengue") == ("dengue", None)


def test_rule_coverage_reports_areas_without_a_rule():
    class KB:
        rules = [{"moieties": {"M1"}, "category": "RENAL_DOSE_REDUCTION"}]
        ix_by_moiety = {"M1": [0]}
        dose_limits = {}
        hepatic_rules = {}
        repro = []

    cov = engine.rule_coverage(KB, {"M1"})
    assert cov["checked"] == ["renal", "interactions"]
    assert set(cov["no_rule_for"]) == {"pregnancy", "dose_limit", "liver"}
    empty = engine.rule_coverage(KB, {"OTHER"})
    assert empty["checked"] == [] and len(empty["no_rule_for"]) == len(engine.COVERAGE_AREAS)
    assert engine.rule_coverage(KB, set())["checked"] == []


# ---------------------------------------------------------------- engine verdicts (database) ------------------

def _item(result, i=0):
    return result["items"][i]


def test_recognised_drug_with_no_rule_is_not_called_safe(db):
    # Ivermectin is in the catalogue but has no rule of any kind in the loaded knowledge.
    result = run(db, ["Ivermectin 12"])
    item = _item(result)
    assert item["matched"] is True
    if item["rule_coverage"]["checked"]:
        pytest.skip("this knowledge set now has a rule for ivermectin")
    assert item["assessment"]["verdict"] == "not_covered"
    assert "verify" in item["assessment"]["label"].lower()
    assert "Ivermectin 12" in result["coverage"]["drugs_without_rules"]


def test_drug_with_some_rules_says_which_areas_were_not_checked(db):
    result = run(db, ["Metformin 500"], labs={"egfr": 80})
    item = _item(result)
    assert "renal" in item["rule_coverage"]["checked"]
    verdict = item["assessment"]
    if verdict["verdict"] == "okay":
        assert "No rule on file for" in verdict["message"] or "Okay" in verdict["label"]
        if item["rule_coverage"]["no_rule_for"]:
            assert verdict["label"].startswith("No alerts")


def test_a_real_alert_still_wins_over_the_coverage_message(db):
    result = run(db, ["Metformin 500"], labs={"egfr": 20})
    assert _item(result)["assessment"]["verdict"] == "critical"
    assert "Metformin 500" not in result["coverage"]["drugs_without_rules"]


def test_unrecognised_drug_stays_unmapped_not_not_covered(db):
    result = run(db, ["Zzzqqq Forte"])
    assert _item(result)["assessment"]["verdict"] == "unmapped"


# ---------------------------------------------------------------- guideline search (database) ----------------

@pytest.fixture
def cur(db):
    c, _ = db
    c.execute("SELECT count(*) FROM smartrx.guideline_passage")
    if c.fetchone()[0] == 0:
        pytest.skip("guideline library not indexed (smartrx_pipeline/step4_index_guidelines.py)")
    return c


def test_abbreviation_finds_the_guideline(cur):
    hits = guidelines.search(cur, "HTN", ["India"], None, False, 3)
    assert hits and "yperten" in hits[0]["source_name"]


def test_clinical_note_still_finds_something_and_flags_partial_match(cur):
    hits = guidelines.search(cur, "k/c/o HTN, DM on tab amlodipine presenting with fever and cough x 3 days", ["India"], None, False, 3)
    assert hits
    assert all(h.get("match") in (None, "partial") for h in hits)


def test_non_allopathic_guidelines_rank_last(cur):
    hits = guidelines.search(cur, "bronchial asthma", ["India"], None, False, 5)
    names = [h["source_name"].lower() for h in hits]
    first_other = next((i for i, n in enumerate(names) if any(w in n for w in ("siddha", "ayush", "ayurved", "unani", "homoeo"))), None)
    assert first_other is None or all(any(w in n for w in ("siddha", "ayush", "ayurved", "unani", "homoeo")) for n in names[first_other:])


def test_nonsense_query_returns_nothing(cur):
    assert guidelines.search(cur, "qqzzxxv wwkkjjh", ["India"], None, False, 3) == []


# ---------------------------------------------------------------- vocabulary lives in data, not code ----------

def test_search_vocabulary_is_loaded_from_the_data_file():
    from modules.smartrx import vocabulary
    assert (vocabulary.DATA_DIR / vocabulary.VOCABULARY_FILE).is_file()
    assert vocabulary.abbreviations().get("htn") == "hypertension"
    assert "days" in vocabulary.noise()
    assert "siddha" in vocabulary.non_allopathic_pattern()


def test_a_missing_vocabulary_file_degrades_instead_of_failing(tmp_path, monkeypatch):
    from modules.smartrx import vocabulary
    monkeypatch.setattr(vocabulary, "DATA_DIR", tmp_path)
    vocabulary.reload()
    try:
        assert vocabulary.abbreviations() == {} and not vocabulary.noise()
        assert guidelines.prepare_queries("HTN")[0] == "htn"      # not expanded, but search still works
    finally:
        monkeypatch.undo()
        vocabulary.reload()


# ---------------------------------------------------------------- draft rules prepared for clinician approval ---

def _shadow(db):
    cur, _ = db
    knowledge.reset_cache()
    kb = knowledge.get_knowledge(cur, include_draft=True)
    knowledge.reset_cache()
    return kb


def _alert_titles(result):
    return [a["title"] for a in result["alerts"] if a["check"] != "coverage"]


def test_prepared_rules_are_drafts_with_verified_indian_citations(db):
    cur, _ = db
    cur.execute("""SELECT r.drug_name, r.status, r.provenance, r.source_id, r.source_page, r.source_quote, r.approved_by, s.jurisdiction
                   FROM smartrx.clinical_rules r LEFT JOIN smartrx.guideline_source s USING (source_id)
                   WHERE r.source_id IN ('SRC_223', 'SRC_025') ORDER BY r.id""")
    rows = cur.fetchall()
    if not rows:
        pytest.skip("prepared draft rules not loaded")
    from modules.smartrx import quotes
    assert len(rows) >= 2
    for drug, status, prov, sid, page, quote, approved_by, jurisdiction in rows:
        assert status == "draft" and approved_by is None, f"{drug}: only a clinician may approve"
        assert prov == "cited" and jurisdiction == "India", drug
        ok, why = quotes.verify_quote(cur, sid, page, quote)
        if not ok and "has not been indexed" in why:
            pytest.skip("source documents are not indexed here (they are not in the repository)")
        assert ok, f"{drug}: {why}"


def test_prepared_rules_are_silent_for_prescribers_until_approved(db):
    live = run(db, ["Diclofenac 50 mg"], labs={"egfr": 25})
    assert not any("Renal Safety" in t for t in _alert_titles(live))
    live = run(db, ["Doxycycline 100"], pregnant=True)
    assert not any("Pregnancy" in t for t in _alert_titles(live))


def test_reviewers_preview_shows_each_prepared_rule_only_when_it_applies(db):
    cur, kb_live = db
    kb = _shadow(db)
    def preview(items, **p):
        return run(db, items, kb=kb, **p)
    if not any(r["status"] == "draft" and "doxycycline" in r["drug_name"].lower() for r in kb.rules):
        pytest.skip("prepared draft rules not loaded")
    assert any("Renal Safety" in t for t in _alert_titles(preview(["Diclofenac 50 mg"], labs={"egfr": 25})))
    assert any("Renal Safety" in t for t in _alert_titles(preview(["Ibuprofen 400"], labs={"egfr": 45})))
    assert not any("Renal Safety" in t for t in _alert_titles(preview(["Diclofenac 50 mg"], labs={"egfr": 90})))
    assert any("Pregnancy" in t for t in _alert_titles(preview(["Doxycycline 100"], pregnant=True)))
    assert not any("Pregnancy" in t for t in _alert_titles(preview(["Doxycycline 100"], pregnant=False)))
    assert not any("Pregnancy" in t for t in _alert_titles(preview(["Amoxicillin 500"], pregnant=True)))
    assert not any("Renal Safety" in t for t in _alert_titles(preview(["Aspirin 75"], labs={"egfr": 25})))   # low-dose aspirin left to the reviewer


# ---------------------------------------------------------------- audit gaps: cumulative dose, current medicines, labs ---

def _line(name, strength, dosage, frequency):
    return {"medicine": name, "strength": strength, "dosage": dosage, "frequency": frequency}


def _with_paracetamol_limit(db):
    """The shipped paracetamol limit is an unsourced draft and never loads, so these tests supply their own: they check the
    arithmetic and wording of the combined-dose check, not the clinical value of the limit."""
    import dataclasses
    _, kb = db
    moiety = kb.moiety_for_name("paracetamol")
    assert moiety, "paracetamol must exist in the substance catalogue"
    limit = {"population": "adult", "max_single_mg": None, "max_daily_mg": 4000.0, "max_mg_per_kg_day": None, "max_doses_per_week": None,
             "note": "", "source": "test fixture", "status": "approved", "provenance": "cited", "source_id": None, "source_page": None, "jurisdiction": None}
    return dataclasses.replace(kb, dose_limits={moiety: [limit]})


def test_same_ingredient_on_two_lines_is_summed_against_the_daily_maximum(db):
    kb = _with_paracetamol_limit(db)
    each_alone = run(db, [_line("Paracetamol 650", "650 mg", "1 tab", "QID")], kb=kb, patient_age="40")
    assert not any("Daily Dose" in t for t in _alert_titles(each_alone))
    together = run(db, [_line("Paracetamol 650", "650 mg", "1 tab", "QID"), _line("Paracetamol 500", "500 mg", "1 tab", "QID")], kb=kb, patient_age="40")
    assert any("Combined Daily Dose" in t for t in _alert_titles(together))
    alert = next(a for a in together["alerts"] if "Combined Daily Dose" in a["title"])
    assert alert["estimated_mg"] == 4600 and alert["limit_mg"] == 4000 and alert["is_blocking"] is False


def test_combined_dose_within_the_maximum_raises_nothing(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Paracetamol 500", "500 mg", "1 tab", "BD"), _line("Paracetamol 500", "500 mg", "1 tab", "BD")], kb=kb, patient_age="40")
    assert not any("Daily Dose" in t for t in _alert_titles(result))


def test_a_line_that_cannot_be_summed_is_reported_not_ignored(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Paracetamol 650", "650 mg", "1 tab", "QID"), {"medicine": "Paracetamol 500"}], kb=kb, patient_age="40")
    assert any("combined daily dose" in n for n in result["coverage"]["rules_not_evaluated"])
    assert not any("Combined Daily Dose" in t for t in _alert_titles(result))


def test_a_line_that_alone_exceeds_the_limit_is_not_reported_twice(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Paracetamol 500", "500 mg", "4 tab", "QID"), _line("Paracetamol 650", "650 mg", "1 tab", "OD")], kb=kb, patient_age="40")
    titles = _alert_titles(result)
    assert any("Daily Dose Above" in t for t in titles) and not any("Combined" in t for t in titles)


def test_prescribing_an_ingredient_the_patient_already_takes_asks_to_confirm(db):
    result = run(db, ["Paracetamol 500 mg"], current_medications=["Dolo 650"])
    assert "Already On This Ingredient" in _alert_titles(result)
    alert = next(a for a in result["alerts"] if a["title"] == "Already On This Ingredient")
    assert alert["severity"] == "info" and alert["is_blocking"] is False and "Dolo 650" in alert["message"]


def test_the_same_medicine_by_the_same_name_is_not_called_a_duplicate_of_itself(db):
    result = run(db, ["Dolo 650"], current_medications=["Dolo 650"])
    assert "Already On This Ingredient" not in _alert_titles(result)


def test_unrelated_current_medicine_raises_no_duplicate(db):
    result = run(db, ["Paracetamol 500 mg"], current_medications=["Atorvastatin 10"])
    assert "Already On This Ingredient" not in _alert_titles(result)


def test_liver_enzymes_and_qtc_are_accepted_as_plain_numbers_but_bilirubin_is_not(db):
    from modules.smartrx import context as context_mod
    from modules.smartrx.schemas import validate_evaluate
    cur, kb = db
    payload = validate_evaluate({"items": [], "labs": {"alt": "120", "ast": 95, "qtc_ms": "485", "bilirubin": 3.2}})
    assert set(payload["labs"]) == {"alt", "ast", "qtc_ms", "bilirubin"} - {"bilirubin"}
    ctx = context_mod.build(cur, kb, payload, hospital_id=1)
    assert ctx.labs["alt"] == 120 and ctx.labs["ast"] == 95 and ctx.labs["qtc_ms"] == 485
    assert "bilirubin" not in ctx.labs      # mg/dL and umol/L are both common: a wrong guess would be silent


def test_reviewers_may_submit_rules_on_the_new_lab_parameters():
    from modules.smartrx import review
    for p in ("alt", "ast", "qtc"):
        assert p in review.ENGINE_PARAMETERS


# ---------------------------------------------------------------- baseline conditions live in data, not code ------

def test_baseline_condition_list_comes_from_the_data_file():
    from modules.smartrx import vocabulary
    assert (vocabulary.DATA_DIR / vocabulary.BASELINE_CONDITIONS_FILE).is_file()
    codes = vocabulary.baseline_condition_codes()
    assert {"g6pd_deficiency", "congenital_long_qt", "haemophilia", "congenital_adrenal_hyperplasia", "phenylketonuria"} <= set(codes)
    assert len(codes) == len(set(codes))
    assert all(c["label"] for c in vocabulary.baseline_conditions())


def test_reviewers_can_submit_rules_for_any_listed_condition_and_nothing_else():
    from modules.smartrx import review
    allowed = review.describe_schema()["baseline_condition"]["enums"]["condition_code"]
    assert "haemophilia" in allowed and "not_a_condition" not in allowed


def test_adding_a_condition_to_the_file_needs_no_code_change(tmp_path, monkeypatch):
    from modules.smartrx import review, vocabulary
    (tmp_path / vocabulary.BASELINE_CONDITIONS_FILE).write_text("condition_code,condition_name,group\nnew_condition,A new condition,Other\n", encoding="utf-8")
    monkeypatch.setattr(vocabulary, "DATA_DIR", tmp_path)
    vocabulary.reload()
    try:
        assert vocabulary.baseline_condition_codes() == ("new_condition",)
        assert review.describe_schema()["baseline_condition"]["enums"]["condition_code"] == ["new_condition"]
    finally:
        monkeypatch.undo()
        vocabulary.reload()


def test_a_missing_condition_file_offers_nothing_instead_of_a_built_in_list(tmp_path, monkeypatch):
    from modules.smartrx import vocabulary
    monkeypatch.setattr(vocabulary, "DATA_DIR", tmp_path)
    vocabulary.reload()
    try:
        assert vocabulary.baseline_conditions() == []
    finally:
        monkeypatch.undo()
        vocabulary.reload()


def test_a_recorded_condition_with_no_rules_is_reported_not_silently_ignored(db):
    result = run(db, ["Primaquine 15 mg"], baseline_conditions=["g6pd_deficiency"])
    notes = " ".join(result["coverage"]["rules_not_evaluated"])
    assert "g6pd_deficiency" in notes and "no reviewed rules" in notes


def test_an_unrecognised_condition_code_is_reported(db):
    result = run(db, ["Paracetamol 500 mg"], baseline_conditions=["made_up_condition"])
    assert any("made_up_condition" in n and "not a recognised code" in n for n in result["coverage"]["rules_not_evaluated"])


def test_baseline_condition_route_returns_the_list(client, db):
    c = authed(client)
    data = c.get("/api/smartrx/baseline-conditions").get_json()
    codes = [i["code"] for i in data["items"]]
    assert "g6pd_deficiency" in codes and all(i["label"] for i in data["items"])


def test_baseline_condition_route_needs_a_session(client):
    assert client.get("/api/smartrx/baseline-conditions").status_code == 401


# ---------------------------------------------------------------- reported symptoms and prescribing cascades -------

def _cascade_kb():
    from modules.smartrx.knowledge import KnowledgeBase
    kb = KnowledgeBase(version="test")
    kb.cascades = [{"id": 7, "triggers": {"ACEI"}, "cascades": {"ANTITUSSIVE"}, "adverse_effect": "dry cough", "severity": "warning",
                    "message": "ACE inhibitor cough does not respond to cough medicine.", "recommendation": "Review the ACE inhibitor.",
                    "source": "fixture", "status": "approved", "provenance": "cited", "source_id": "SRC_X", "source_page": "1"}]
    return kb


def test_symptom_matching_is_word_overlap_and_says_nothing_more():
    from modules.smartrx import checks
    assert checks.symptom_fits("dry cough at night", "dry cough")
    assert checks.symptom_fits("coughs", "cough")
    assert checks.symptom_fits("leg edema", "pedal edema")
    assert not checks.symptom_fits("headache", "dry cough")
    assert not checks.symptom_fits("swollen ankles", "pedal edema")     # a different word for the same thing is not recognised
    assert not checks.symptom_fits("", "dry cough") and not checks.symptom_fits("cough", "")


def test_a_symptom_that_fits_a_current_medicines_side_effect_asks_for_the_cause_first():
    from modules.smartrx import checks
    alerts = checks.drug_side_effect_review(_cascade_kb(), [], [("Enalapril 5", {"ACEI"}, "recent prescription")], ["dry cough"])
    assert len(alerts) == 1 and alerts[0]["severity"] == "info" and alerts[0]["is_blocking"] is False
    assert "dry cough" in alerts[0]["title"] and "Enalapril 5" in alerts[0]["message"]
    assert alerts[0]["id"] == checks.drug_side_effect_review(_cascade_kb(), [], [("Enalapril 5", {"ACEI"}, "recent prescription")], ["dry cough"])[0]["id"]


def test_no_symptom_or_an_unrelated_one_raises_nothing():
    from modules.smartrx import checks
    current = [("Enalapril 5", {"ACEI"}, "recent prescription")]
    assert checks.drug_side_effect_review(_cascade_kb(), [], current, []) == []
    assert checks.drug_side_effect_review(_cascade_kb(), [], current, ["headache"]) == []
    assert checks.drug_side_effect_review(_cascade_kb(), [], [("Paracetamol", {"PARA"}, "x")], ["dry cough"]) == []


def test_a_cascade_alert_says_when_the_patient_reports_the_matching_symptom():
    from modules.smartrx import checks
    lines = [(0, {"name": "Dextromethorphan syrup"}, None, {"ANTITUSSIVE"})]
    current = [("Enalapril 5", {"ACEI"}, "recent prescription")]
    with_symptom = checks.prescribing_cascades(_cascade_kb(), lines, current, ["dry cough"])
    without = checks.prescribing_cascades(_cascade_kb(), lines, current)
    assert len(with_symptom) == len(without) == 1
    assert "patient reports 'dry cough'" in with_symptom[0]["message"] and with_symptom[0]["symptom_reported"] is True
    assert "patient reports" not in without[0]["message"] and without[0]["symptom_reported"] is False


def test_reported_symptoms_are_validated_and_reach_the_engine(db):
    from modules.smartrx.schemas import ValidationError, validate_evaluate
    assert validate_evaluate({"items": [], "reported_symptoms": ["Dry Cough", " "]})["reported_symptoms"] == ["dry cough"]
    for bad in ("cough", ["x"] * 21, [["nested"]], ["a" * 101]):
        with pytest.raises(ValidationError):
            validate_evaluate({"items": [], "reported_symptoms": bad})
    from modules.smartrx import context as context_mod
    cur, kb = db
    ctx = context_mod.build(cur, kb, {"patient_id": None, "reported_symptoms": ["Dry Cough", "  ", "fever"]}, hospital_id=1)
    assert ctx.reported_symptoms == ["dry cough", "fever"]
    assert "alerts" in run(db, ["Paracetamol 500 mg"], reported_symptoms=["dry cough"])


# ---------------------------------------------------------------- combination products count towards the daily total ---

def test_ingredient_strengths_are_read_only_when_every_one_is_certain():
    from modules.smartrx import dosing
    assert dosing.ingredient_strengths_mg("Paracetamol 325 mg and tramadol hydrochloride 37.5 mg oral tablet", ["paracetamol", "tramadol"]) == {"paracetamol": 325.0, "tramadol": 37.5}
    assert dosing.ingredient_strengths_mg("Piperacillin (as piperacillin sodium) 3 g and tazobactam (as tazobactam sodium) 375 mg powder for solution for injection vial", ["piperacillin", "tazobactam"]) == {"piperacillin": 3000.0, "tazobactam": 375.0}
    assert dosing.ingredient_strengths_mg("Ethinyl estradiol 50 microgram and levonorgestrel 250 microgram oral tablet", ["ethinyl estradiol", "levonorgestrel"]) == {"ethinyl estradiol": 0.05, "levonorgestrel": 0.25}
    # anything uncertain is refused rather than guessed
    assert dosing.ingredient_strengths_mg("Epinephrine 10 microgram/mL and mepivacaine hydrochloride 20 mg/mL solution for injection", ["epinephrine", "mepivacaine"]) is None
    assert dosing.ingredient_strengths_mg("Paracetamol and ibuprofen oral tablet", ["paracetamol", "ibuprofen"]) is None
    assert dosing.ingredient_strengths_mg("Paracetamol 500 mg oral tablet", ["paracetamol"]) is None
    assert dosing.ingredient_strengths_mg("Paracetamol 500 mg and caffeine 65 mg oral tablet", ["paracetamol", "ibuprofen"]) is None
    assert dosing.ingredient_strengths_mg("", ["a", "b"]) is None and dosing.ingredient_strengths_mg(None, ["a", "b"]) is None


def test_a_combination_product_adds_to_a_single_product_of_the_same_ingredient(db):
    kb = _with_paracetamol_limit(db)
    # Dolofab = aceclofenac 100 mg + paracetamol 325 mg per tablet: 2 tablets four times a day is 2600 mg of paracetamol
    result = run(db, [_line("Dolofab 100 mg + 325 mg oral tablet", None, "2 tab", "QID"), _line("Paracetamol 650", "650 mg", "1 tab", "QID")], kb=kb, patient_age="40")
    alert = next((a for a in result["alerts"] if "Combined Daily Dose" in a["title"]), None)
    assert alert is not None, _alert_titles(result)
    assert alert["estimated_mg"] == 2600 + 2600 and alert["limit_mg"] == 4000


def test_a_combination_product_within_the_limit_raises_nothing(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Dolofab 100 mg + 325 mg oral tablet", None, "1 tab", "BD"), _line("Paracetamol 500", "500 mg", "1 tab", "BD")], kb=kb, patient_age="40")
    assert not any("Daily Dose" in t for t in _alert_titles(result))


def test_a_combination_product_on_its_own_is_checked_too(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Dolofab 100 mg + 325 mg oral tablet", None, "4 tab", "QID")], kb=kb, patient_age="40")     # 16 tablets = 5200 mg
    assert any("Combined Daily Dose" in t for t in _alert_titles(result))


def test_a_combination_product_that_cannot_be_read_is_reported_not_guessed(db):
    kb = _with_paracetamol_limit(db)
    # Dolo-MF is a syrup written as concentrations (mg/5 mL): the reader refuses it, and the screen is told
    result = run(db, [_line("Dolo-MF Junior 50 mg/5 ml + 125 mg/5 ml oral syrup", None, "5 ml", "TDS"), _line("Paracetamol 650", "650 mg", "1 tab", "QID")], kb=kb, patient_age="40")
    assert not any("Combined Daily Dose" in t for t in _alert_titles(result))
    assert any("combined daily dose not checked" in n for n in result["coverage"]["rules_not_evaluated"])


def test_a_combination_dose_written_in_mg_cannot_be_split_between_ingredients(db):
    kb = _with_paracetamol_limit(db)
    result = run(db, [_line("Dolofab 100 mg + 325 mg oral tablet", None, "425 mg", "QID")], kb=kb, patient_age="40")
    assert not any("Combined Daily Dose" in t for t in _alert_titles(result))
    assert any("combined daily dose not checked" in n for n in result["coverage"]["rules_not_evaluated"])


def test_a_product_is_trusted_only_when_the_match_is_certain():
    from types import SimpleNamespace as R
    from modules.smartrx import checks
    exact = R(matched=True, ambiguous=False, brand="Dolofab 100 mg + 325 mg oral tablet", method="brand_exact", strengths=[])
    assert checks._product_confirmed(exact)
    typed_strength_in_name = R(matched=True, ambiguous=False, brand="Augmentin DUO 500 mg + 125 mg oral tablet", method="brand_prefix", strengths=["500mg"])
    assert checks._product_confirmed(typed_strength_in_name)
    wrong_strength = R(matched=True, ambiguous=False, brand="Augmentin 250 mg + 125 mg oral tablet", method="brand_prefix", strengths=["625", "625mg"])
    assert not checks._product_confirmed(wrong_strength)           # "625" is not in the 250 + 125 product: it is a different product
    no_strength_typed = R(matched=True, ambiguous=False, brand="Combiflam 400 mg + 325 mg oral tablet", method="brand_prefix", strengths=[])
    assert not checks._product_confirmed(no_strength_typed)        # which strength was meant is unknown
    assert not checks._product_confirmed(R(matched=True, ambiguous=True, brand="X", method="brand_exact", strengths=[]))
    assert not checks._product_confirmed(R(matched=False, ambiguous=False, brand=None, method="none", strengths=[]))
