"""Clinical Terminology Mapping Engine for SmartRx V3.

Maps clinician-entered clinical concepts (diagnoses, symptoms, conditions) into standard
terminology where available (ICD-10, ICD-11, SNOMED CT, RxNorm, ATC, Local SmartRx).
Supports exact matching, synonym matching, clinical abbreviation expansion, and
controlled semantic/token candidate retrieval.

Guarantees:
- Never requires manual ICD entry to run a clinical review.
- Never auto-converts provisional/suspected diagnoses into confirmed diagnoses.
- Never infers a diagnosis solely from a prescribed medicine.
- Presents ranked candidates when ambiguous.
"""
from __future__ import annotations

import difflib
import re
from dataclasses import asdict, dataclass, field
from typing import Any

from . import vocabulary

# Curated core clinical concept registry (ICD-10, ICD-11, SNOMED CT, synonyms, abbreviations)
# Supplemented at runtime by smartrx.clinical_terminology_concept & smartrx.clinical_terminology_synonym.
CORE_DISEASE_CONCEPTS: tuple[dict[str, Any], ...] = (
    {
        "concept_id": "DX:T2DM",
        "canonical_name": "Type 2 Diabetes Mellitus",
        "icd10_code": "E11",
        "icd11_code": "5A11",
        "snomed_code": "44054006",
        "synonyms": ["type 2 diabetes", "t2dm", "dm2", "niddm", "diabetes mellitus type 2", "adult onset diabetes", "non insulin dependent diabetes"],
    },
    {
        "concept_id": "DX:T1DM",
        "canonical_name": "Type 1 Diabetes Mellitus",
        "icd10_code": "E10",
        "icd11_code": "5A10",
        "snomed_code": "46635009",
        "synonyms": ["type 1 diabetes", "t1dm", "dm1", "iddm", "insulin dependent diabetes"],
    },
    {
        "concept_id": "DX:HTN",
        "canonical_name": "Essential Hypertension",
        "icd10_code": "I10",
        "icd11_code": "BA00",
        "snomed_code": "59621000",
        "synonyms": ["hypertension", "htn", "high blood pressure", "systemic hypertension", "essential htn", "primary hypertension"],
    },
    {
        "concept_id": "DX:CAP",
        "canonical_name": "Community-Acquired Pneumonia",
        "icd10_code": "J18.9",
        "icd11_code": "CA40",
        "snomed_code": "385093006",
        "synonyms": ["community acquired pneumonia", "cap", "pneumonia", "lower respiratory tract infection", "lrti", "chest infection"],
    },
    {
        "concept_id": "DX:UTI",
        "canonical_name": "Urinary Tract Infection",
        "icd10_code": "N39.0",
        "icd11_code": "GC08",
        "snomed_code": "68566005",
        "synonyms": ["uti", "urinary tract infection", "acute cystitis", "cystitis", "lower uti", "uncomplicated uti"],
    },
    {
        "concept_id": "DX:URTI",
        "canonical_name": "Acute Upper Respiratory Tract Infection",
        "icd10_code": "J06.9",
        "icd11_code": "CA07",
        "snomed_code": "54150009",
        "synonyms": ["urti", "upper respiratory tract infection", "acute pharyngitis", "pharyngitis", "tonsillitis", "acute tonsillitis", "common cold", "viral urti"],
    },
    {
        "concept_id": "DX:FEVER",
        "canonical_name": "Acute Febrile Illness / Fever",
        "icd10_code": "R50.9",
        "icd11_code": "MG26",
        "snomed_code": "386661006",
        "synonyms": ["fever", "pyrexia", "febrile illness", "acute fever", "viral fever", "pyrexia of unknown origin", "puo"],
    },
    {
        "concept_id": "DX:COPD",
        "canonical_name": "Chronic Obstructive Pulmonary Disease",
        "icd10_code": "J44.9",
        "icd11_code": "CA22",
        "snomed_code": "13645005",
        "synonyms": ["copd", "chronic obstructive pulmonary disease", "chronic bronchitis", "emphysema", "acute exacerbation of copd", "aecopd"],
    },
    {
        "concept_id": "DX:ASTHMA",
        "canonical_name": "Bronchial Asthma",
        "icd10_code": "J45.9",
        "icd11_code": "CA23",
        "snomed_code": "195967001",
        "synonyms": ["asthma", "bronchial asthma", "acute asthma", "reactive airway disease"],
    },
    {
        "concept_id": "DX:GERD",
        "canonical_name": "Gastroesophageal Reflux Disease",
        "icd10_code": "K21.9",
        "icd11_code": "DA22",
        "snomed_code": "235595009",
        "synonyms": ["gerd", "gord", "acid reflux", "gastroesophageal reflux", "dyspepsia", "acid peptic disease", "apd", "gastritis"],
    },
    {
        "concept_id": "DX:CKD",
        "canonical_name": "Chronic Kidney Disease",
        "icd10_code": "N18.9",
        "icd11_code": "GB61",
        "snomed_code": "709044004",
        "synonyms": ["ckd", "chronic kidney disease", "chronic renal failure", "crf", "renal insufficiency"],
    },
    {
        "concept_id": "DX:AKI",
        "canonical_name": "Acute Kidney Injury",
        "icd10_code": "N17.9",
        "icd11_code": "GB60",
        "snomed_code": "14669001",
        "synonyms": ["aki", "acute kidney injury", "acute renal failure", "arf"],
    },
    {
        "concept_id": "DX:CAD",
        "canonical_name": "Coronary Artery Disease",
        "icd10_code": "I25.1",
        "icd11_code": "BA80",
        "snomed_code": "53741008",
        "synonyms": ["cad", "ihd", "ischemic heart disease", "ischaemic heart disease", "coronary artery disease", "angina", "acs"],
    },
    {
        "concept_id": "DX:HF",
        "canonical_name": "Heart Failure",
        "icd10_code": "I50.9",
        "icd11_code": "BD10",
        "snomed_code": "84114007",
        "synonyms": ["hf", "chf", "heart failure", "congestive heart failure", "ccf", "hfref", "hfpef"],
    },
    {
        "concept_id": "DX:AGE",
        "canonical_name": "Acute Gastroenteritis",
        "icd10_code": "A09",
        "icd11_code": "1A40",
        "snomed_code": "25374005",
        "synonyms": ["age", "acute gastroenteritis", "gastroenteritis", "acute diarrhoea", "acute diarrhea", "infectious diarrhea"],
    },
    {
        "concept_id": "DX:OA",
        "canonical_name": "Osteoarthritis",
        "icd10_code": "M19.9",
        "icd11_code": "FA00",
        "snomed_code": "396275006",
        "synonyms": ["oa", "osteoarthritis", "degenerative joint disease", "knee pain oa", "joint pain"],
    },
    {
        "concept_id": "DX:MIGRAINE",
        "canonical_name": "Migraine",
        "icd10_code": "G43.9",
        "icd11_code": "8A80",
        "snomed_code": "37796009",
        "synonyms": ["migraine", "migraine headache", "vascular headache"],
    },
    {
        "concept_id": "DX:SEPSIS",
        "canonical_name": "Sepsis",
        "icd10_code": "A41.9",
        "icd11_code": "1G40",
        "snomed_code": "91302008",
        "synonyms": ["sepsis", "suspected sepsis", "septicaemia", "septicemia", "urosepsis"],
    },
    {
        "concept_id": "DX:DYSLIPIDEMIA",
        "canonical_name": "Dyslipidemia",
        "icd10_code": "E78.5",
        "icd11_code": "5C80",
        "snomed_code": "370992007",
        "synonyms": ["dyslipidemia", "dyslipidaemia", "hyperlipidemia", "hypercholesterolemia", "high cholesterol"],
    },
    {
        "concept_id": "DX:HYPOTHYROID",
        "canonical_name": "Hypothyroidism",
        "icd10_code": "E03.9",
        "icd11_code": "5A00",
        "snomed_code": "40930008",
        "synonyms": ["hypothyroidism", "subclinical hypothyroidism", "myxedema", "underactive thyroid"],
    },
    {
        "concept_id": "DX:ENT_OM",
        "canonical_name": "Acute Otitis Media",
        "icd10_code": "H66.9",
        "icd11_code": "AB00",
        "snomed_code": "3110003",
        "synonyms": ["otitis media", "acute otitis media", "aom", "ear infection", "csom"],
    },
    {
        "concept_id": "DX:DERM_TINEA",
        "canonical_name": "Dermatophytosis / Tinea",
        "icd10_code": "B35.9",
        "icd11_code": "1F28",
        "snomed_code": "47382004",
        "synonyms": ["tinea", "tinea corporis", "tinea cruris", "ringworm", "dermatophytosis", "fungal skin infection"],
    },
    {
        "concept_id": "DX:ANEMIA",
        "canonical_name": "Iron Deficiency Anemia",
        "icd10_code": "D50.9",
        "icd11_code": "3A00",
        "snomed_code": "87522002",
        "synonyms": ["anemia", "anaemia", "iron deficiency anemia", "ida", "microcytic anemia"],
    },
)


@dataclass
class DiagnosisMapping:
    input: str
    status: str = "NOT_MAPPED"  # IDENTIFIED | AMBIGUOUS | NOT_MAPPED
    certainty: str = "provisional"  # provisional | confirmed (never auto-promoted)
    concept_id: str | None = None
    canonical_name: str | None = None
    icd10_code: str | None = None
    icd11_code: str | None = None
    snomed_code: str | None = None
    method: str = "none"  # exact | icd10 | synonym | abbreviation | semantic_candidate | none
    confidence: float = 0.0
    expanded_terms: list[str] = field(default_factory=list)
    candidates: list[dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _norm(text: str | None) -> str:
    return " ".join(re.findall(r"[a-z0-9]+", (text or "").lower()))


def expand_clinical_abbreviations(text: str) -> list[str]:
    tokens = re.findall(r"[a-z0-9]+", (text or "").lower())
    abbrevs = vocabulary.abbreviations()
    expanded = []
    for t in tokens:
        expanded.append(t)
        if t in abbrevs:
            expanded.extend(abbrevs[t].split())
    return list(dict.fromkeys(expanded))


def _load_db_concepts(cur) -> list[dict[str, Any]]:
    if cur is None:
        return []
    try:
        cur.execute(
            """SELECT c.concept_id, c.canonical_name, c.icd10_code, c.icd11_code, c.snomed_code,
                      COALESCE(array_agg(s.synonym) FILTER (WHERE s.synonym IS NOT NULL), '{}')
               FROM smartrx.clinical_terminology_concept c
               LEFT JOIN smartrx.clinical_terminology_synonym s ON s.concept_id = c.concept_id
               WHERE c.concept_type = 'disease'
               GROUP BY c.concept_id"""
        )
        return [
            {
                "concept_id": r[0],
                "canonical_name": r[1],
                "icd10_code": r[2],
                "icd11_code": r[3],
                "snomed_code": r[4],
                "synonyms": list(r[5] or []),
            }
            for r in cur.fetchall()
        ]
    except Exception:
        try:
            cur.connection.rollback()
        except Exception:
            pass
        return []


def map_diagnosis(
    diagnosis_text: str | None,
    *,
    cur=None,
    certainty: str = "provisional",
    confirmed_concept_id: str | None = None,
) -> DiagnosisMapping:
    """Resolve clinician-entered diagnosis text into standard terminology without requiring manual ICD entry."""
    raw = (diagnosis_text or "").strip()
    out = DiagnosisMapping(
        input=raw,
        certainty="confirmed" if certainty == "confirmed" else "provisional",
        expanded_terms=expand_clinical_abbreviations(raw),
    )
    if not raw:
        return out

    pool = list(CORE_DISEASE_CONCEPTS) + _load_db_concepts(cur)
    by_id = {c["concept_id"]: c for c in pool}

    if confirmed_concept_id and confirmed_concept_id in by_id:
        c = by_id[confirmed_concept_id]
        out.status = "IDENTIFIED"
        out.concept_id = c["concept_id"]
        out.canonical_name = c["canonical_name"]
        out.icd10_code = c.get("icd10_code")
        out.icd11_code = c.get("icd11_code")
        out.snomed_code = c.get("snomed_code")
        out.method = "clinician_confirmed"
        out.confidence = 1.0
        return out

    norm_in = _norm(raw)
    expanded_str = " ".join(out.expanded_terms)
    in_tokens = set(out.expanded_terms)

    # 1. Exact canonical or ICD-10 / ICD-11 code match
    for c in pool:
        if _norm(c["canonical_name"]) == norm_in:
            return _fill(out, c, "exact", 1.0)
        for code in (c.get("icd10_code"), c.get("icd11_code"), c.get("snomed_code")):
            if code and _norm(code) == norm_in:
                return _fill(out, c, "icd10", 1.0)

    # 2. Synonym / abbreviation match
    for c in pool:
        syns = {_norm(s) for s in c.get("synonyms", []) if s}
        if norm_in in syns or expanded_str in syns:
            method = "abbreviation" if norm_in != expanded_str else "synonym"
            return _fill(out, c, method, 0.95)

    # 3. Token-overlap & controlled fuzzy candidate retrieval
    scored: list[tuple[float, dict[str, Any]]] = []
    for c in pool:
        terms = [c["canonical_name"], *c.get("synonyms", [])]
        best = 0.0
        for term in terms:
            t_norm = _norm(term)
            if not t_norm:
                continue
            t_tokens = set(t_norm.split())
            if t_tokens and t_tokens <= in_tokens:
                best = max(best, 0.88)
            elif t_tokens & in_tokens:
                jaccard = len(t_tokens & in_tokens) / len(t_tokens | in_tokens)
                best = max(best, 0.45 + 0.45 * jaccard)
            ratio = difflib.SequenceMatcher(None, expanded_str, t_norm).ratio()
            if ratio >= 0.72:
                best = max(best, ratio * 0.85)
        if best >= 0.55:
            scored.append((round(best, 3), c))

    scored.sort(key=lambda x: x[0], reverse=True)
    if not scored:
        return out

    out.candidates = [
        {
            "concept_id": c["concept_id"],
            "canonical_name": c["canonical_name"],
            "icd10_code": c.get("icd10_code"),
            "icd11_code": c.get("icd11_code"),
            "snomed_code": c.get("snomed_code"),
            "confidence": score,
        }
        for score, c in scored[:5]
    ]
    top_score, top_c = scored[0]
    if len(scored) > 1 and (scored[0][0] - scored[1][0]) < 0.08 and top_score < 0.88:
        out.status = "AMBIGUOUS"
        out.concept_id = top_c["concept_id"]
        out.canonical_name = top_c["canonical_name"]
        out.icd10_code = top_c.get("icd10_code")
        out.icd11_code = top_c.get("icd11_code")
        out.snomed_code = top_c.get("snomed_code")
        out.method = "semantic_candidate"
        out.confidence = top_score
        return out

    if top_score >= 0.75:
        return _fill(out, top_c, "semantic_candidate", top_score)

    out.status = "AMBIGUOUS"
    out.confidence = top_score
    return out


def _fill(out: DiagnosisMapping, c: dict[str, Any], method: str, confidence: float) -> DiagnosisMapping:
    out.status = "IDENTIFIED"
    out.concept_id = c["concept_id"]
    out.canonical_name = c["canonical_name"]
    out.icd10_code = c.get("icd10_code")
    out.icd11_code = c.get("icd11_code")
    out.snomed_code = c.get("snomed_code")
    out.method = method
    out.confidence = confidence
    out.candidates = [
        {
            "concept_id": c["concept_id"],
            "canonical_name": c["canonical_name"],
            "icd10_code": c.get("icd10_code"),
            "icd11_code": c.get("icd11_code"),
            "snomed_code": c.get("snomed_code"),
            "confidence": confidence,
        }
    ]
    return out
