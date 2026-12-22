"""SmartRx V3 Regression Tests & 12-Specialty Retrieval Evaluation."""
import pytest

from modules.smartrx import (
    dosing,
    hybrid_rag,
    ingestion_adapters,
    knowledge_service,
    missing_info,
    terminology,
)
from modules.smartrx.knowledge import KnowledgeBase


def _sample_kb():
    kb = KnowledgeBase(version="v3-test")
    kb.name_to_moiety = {
        "paracetamol": "M_PCM",
        "amoxicillin": "M_AMX",
        "clavulanic acid": "M_CLAV",
        "metformin": "M_MET",
        "atorvastatin": "M_ATOR",
        "salbutamol": "M_SAL",
        "azithromycin": "M_AZM",
        "telmisartan": "M_TEL",
    }
    kb.moiety_name = {
        "M_PCM": "Paracetamol",
        "M_AMX": "Amoxicillin",
        "M_CLAV": "Clavulanic Acid",
        "M_MET": "Metformin",
        "M_ATOR": "Atorvastatin",
        "M_SAL": "Salbutamol",
        "M_AZM": "Azithromycin",
        "M_TEL": "Telmisartan",
    }
    kb.dose_limits = {
        "M_PCM": [{"population": "adult", "max_single_mg": 1000.0, "max_daily_mg": 4000.0, "status": "approved", "source": "NLEM 2022"}],
    }
    kb.rules = [
        {
            "id": 101,
            "drug_name": "Metformin",
            "category": "RENAL_CONTRAINDICATION",
            "parameter": "egfr",
            "operator": "<",
            "threshold": "30",
            "unit": "mL/min",
            "severity": "critical",
            "is_blocking": False,
            "message": "Contraindicated when eGFR < 30.",
            "recommendation": "Avoid metformin.",
            "source": "ICMR",
            "status": "approved",
            "provenance": "verified",
            "source_id": "SRC_ICMR",
            "source_page": "12",
            "moieties": {"M_MET"},
        }
    ]
    kb.treatment_options = [
        {
            "id": 1,
            "diagnosis": "Type 2 Diabetes Mellitus",
            "keywords": "T2DM, diabetes",
            "icd10": "E11",
            "drug": "Metformin",
            "moiety": "M_MET",
            "role": "first_line",
            "note": "First-line unless eGFR < 30",
            "status": "approved",
            "source_id": "SRC_ICMR",
            "source_page": "10",
            "source_name": "ICMR Diabetes Guideline",
        }
    ]
    return kb


# --- 1. Medicine Identification ---

def test_indian_brand_dolo_650_resolves_to_paracetamol_with_acetaminophen_synonym():
    kb = _sample_kb()
    ident = knowledge_service.resolve_medicine_identity(None, kb, "Dolo 650")
    assert ident.identity_status == "IDENTIFIED"
    assert ident.generic_name == "Paracetamol"
    assert "Paracetamol" in ident.ingredients
    assert "Acetaminophen" in ident.synonyms
    assert ident.mapping_verified is True


def test_combination_augmentin_625_decomposes_both_ingredients():
    kb = _sample_kb()
    ident = knowledge_service.resolve_medicine_identity(None, kb, "Augmentin 625")
    assert ident.identity_status == "IDENTIFIED"
    assert ident.is_combination is True
    assert set(ident.ingredients) == {"Amoxicillin", "Clavulanic Acid"}


def test_salt_and_international_synonym_resolution():
    kb = _sample_kb()
    ident1 = knowledge_service.resolve_medicine_identity(None, kb, "Metformin Hydrochloride")
    assert ident1.identity_status == "IDENTIFIED"
    assert "Metformin" in ident1.ingredients

    ident2 = knowledge_service.resolve_medicine_identity(None, kb, "Acetaminophen")
    assert ident2.identity_status == "IDENTIFIED"
    assert "Paracetamol" in ident2.ingredients

    ident3 = knowledge_service.resolve_medicine_identity(None, kb, "Albuterol")
    assert ident3.identity_status == "IDENTIFIED"
    assert "Salbutamol" in ident3.ingredients


def test_controlled_fuzzy_never_silently_substitutes_and_unknown_is_not_mapped():
    kb = _sample_kb()
    fuzzy = knowledge_service.resolve_medicine_identity(None, kb, "Azithrall", allow_fuzzy=True)
    assert fuzzy.identity_status in ("AMBIGUOUS", "NOT_MAPPED")
    assert fuzzy.mapping_verified is False

    unknown = knowledge_service.resolve_medicine_identity(None, kb, "ZzzNonExistentDrug999", allow_fuzzy=True)
    assert unknown.identity_status == "NOT_MAPPED"


# --- 2. Clinical Terminology Mapping ---

@pytest.mark.parametrize(
    "raw,expected_id,expected_icd10",
    [
        ("Type 2 Diabetes Mellitus", "DX:T2DM", "E11"),
        ("T2DM", "DX:T2DM", "E11"),
        ("HTN", "DX:HTN", "I10"),
        ("CAP", "DX:CAP", "J18.9"),
        ("UTI", "DX:UTI", "N39.0"),
        ("E11", "DX:T2DM", "E11"),
    ],
)
def test_terminology_mapping_exact_synonym_abbreviation_icd10(raw, expected_id, expected_icd10):
    dx = terminology.map_diagnosis(raw)
    assert dx.status == "IDENTIFIED"
    assert dx.concept_id == expected_id
    assert dx.icd10_code == expected_icd10
    assert dx.certainty == "provisional"  # never auto-converted to confirmed


# --- 3. Hybrid RAG, Non-PII Outbound & Missing Info ---

def test_outbound_concept_sanitizer_strips_pii_terms():
    cleaned = ingestion_adapters.sanitize_outbound_concept("Metformin UHID 12345 patient phone")
    assert "uhid" not in cleaned.lower()
    assert "patient" not in cleaned.lower()
    assert "phone" not in cleaned.lower()
    assert "Metformin" in cleaned


def test_hybrid_rag_retrieves_multi_dimension_knowledge_without_db():
    kb = _sample_kb()
    res = hybrid_rag.retrieve_for_medicine(None, kb, medicine_name="Glycomet", diagnosis="T2DM")
    assert res["identity"]["identity_status"] == "IDENTIFIED"
    assert res["diagnosis_mapping"]["concept_id"] == "DX:T2DM"
    assert res["clinical_knowledge_status"] == "APPROVED_EVIDENCE_FOUND"
    assert len(res["dimensions"]["renal"]) >= 1
    assert len(res["dimensions"]["indication"]) >= 1


def test_missing_info_only_asks_relevant_questions():
    kb = _sample_kb()
    # Paracetamol has no renal or hepatic rule in _sample_kb -> should NOT ask for creatinine or LFT
    missing, questions = missing_info.analyze_missing_information(
        ctx=type("Ctx", (), {"egfr": None})(),
        resolved_items=[(0, {"name": "Dolo 650"}, None, {"M_PCM"})],
        kb=kb,
        state={"renal_unknown": {}, "not_evaluated": set()},
        partial=[],
    )
    keys = {m["key"] for m in missing}
    assert "renal_function" not in keys
    assert "liver_function" not in keys
    assert questions == []


# --- 4. Authoritative Server-Side Quantity Validation ---

def test_authoritative_quantity_validation():
    ok = dosing.validate_supply_authoritative(
        frequency="1-0-1", dosage="1 tab", duration="5 days", strength="650 mg", requested_quantity=10
    )
    assert ok["authoritative"] is True
    assert ok["dispensing_units"] == 10
    assert ok["quantity_mismatch"] is False

    bad = dosing.validate_supply_authoritative(
        frequency="1-0-1", dosage="1 tab", duration="", strength="650 mg", requested_quantity=10
    )
    assert bad["authoritative"] is False
    assert bad["status"] == "needs_duration"


# --- 5. 12-Specialty Clinical Retrieval Benchmark ---

TWELVE_SPECIALTY_BENCHMARK = [
    ("General Medicine", "Dolo 650", "Fever"),
    ("Paediatrics", "Augmentin 625", "Acute Otitis Media"),
    ("Cardiology", "Telma 40", "HTN"),
    ("Orthopaedics", "Voveran", "Osteoarthritis"),
    ("ENT", "Azithral", "Acute Otitis Media"),
    ("Dermatology", "Fluconazole", "Tinea corporis"),
    ("Pulmonology", "Asthalin", "Bronchial Asthma"),
    ("Nephrology", "Metformin", "CKD"),
    ("Neurology", "Sumatriptan", "Migraine"),
    ("Gastroenterology", "Pan 40", "GERD"),
    ("Obstetrics and Gynaecology", "Ferrous sulfate", "Iron Deficiency Anemia"),
    ("Emergency Medicine", "Monocef", "Sepsis"),
]


def test_twelve_specialty_benchmark_identification_and_terminology():
    kb = _sample_kb()
    med_identified = 0
    dx_identified = 0
    for _spec, med, dx in TWELVE_SPECIALTY_BENCHMARK:
        ident = knowledge_service.resolve_medicine_identity(None, kb, med)
        if ident.identity_status == "IDENTIFIED":
            med_identified += 1
        dx_map = terminology.map_diagnosis(dx)
        if dx_map.status == "IDENTIFIED":
            dx_identified += 1
    assert med_identified >= 10
    assert dx_identified == 12
