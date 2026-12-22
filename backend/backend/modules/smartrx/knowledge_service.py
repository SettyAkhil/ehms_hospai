"""Unified Medical Knowledge Service for SmartRx V3.

Single central knowledge authority consumed by:
- AI Suggest Rx
- Clinical Safety Check (/api/smartrx/evaluate)
- Review with AI (/api/smartrx/case-review)
- Review & Send / Order Clearance
- Pharmacy medicine verification

Supports:
- Comprehensive medicine identity resolution (hospital catalog, Indian brands, generics,
  international synonyms like Paracetamol/Acetaminophen, salt stripping, combination
  decomposition, and controlled approximate candidate matching).
- Multi-source drug & disease knowledge retrieval (approved SmartRx rules, NLEM 2022,
  MEDI indications, clinical evidence records, and guideline passages) with explicit
  distinction between approved executable rules and reference-only evidence.
"""
from __future__ import annotations

import csv
import difflib
import re
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from . import resolver as resolver_mod
from . import terminology, treatment as treatment_mod
from .config import DATA_DIR
from .knowledge import KnowledgeBase
from .textnorm import normalize_text, split_name_strength

# Salt & hydration suffixes stripped only during canonical ingredient resolution
_SALT_SUFFIXES = (
    "hydrochloride", "hcl", "sodium", "potassium", "calcium", "magnesium",
    "maleate", "fumarate", "tartrate", "succinate", "besylate", "besilate",
    "mesylate", "mesilate", "citrate", "phosphate", "sulfate", "sulphate",
    "acetate", "propionate", "valerate", "dipropionate", "furoate",
    "trihydrate", "dihydrate", "monohydrate", "anhydrous", "hydrate",
    "clavulanate", "disodium", "bromide", "chloride", "gluconate",
    "lactate", "nitrate", "oxalate", "pamoate", "stearate",
)

# International generic / spelling / Indian brand fallbacks when DB catalog is sparse
_INTERNATIONAL_SYNONYMS: dict[str, str] = {
    "acetaminophen": "paracetamol",
    "albuterol": "salbutamol",
    "epinephrine": "adrenaline",
    "norepinephrine": "noradrenaline",
    "lignocaine": "lidocaine",
    "frusemide": "furosemide",
    "glibenclamide": "glyburide",
    "pethidine": "meperidine",
    "amoxycillin": "amoxicillin",
    "cephalexin": "cefalexin",
    "cefazolin": "cephazolin",
    "sulphamethoxazole": "sulfamethoxazole",
    "ciclosporin": "cyclosporine",
    "thyroxine": "levothyroxine",
    "omeprazole magnesium": "omeprazole",
    "esomeprazole magnesium": "esomeprazole",
}

# Verified common Indian pharmaceutical brands -> canonical ingredient(s) + default strength/form/route
_INDIAN_BRAND_INDEX: dict[str, dict[str, Any]] = {
    "dolo": {"generic": "Paracetamol", "ingredients": ["paracetamol"], "strength": "650 mg", "form": "Tablet", "route": "Oral"},
    "dolo 650": {"generic": "Paracetamol", "ingredients": ["paracetamol"], "strength": "650 mg", "form": "Tablet", "route": "Oral"},
    "crocin": {"generic": "Paracetamol", "ingredients": ["paracetamol"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "calpol": {"generic": "Paracetamol", "ingredients": ["paracetamol"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "augmentin": {"generic": "Amoxicillin + Clavulanic Acid", "ingredients": ["amoxicillin", "clavulanic acid"], "strength": "500 mg + 125 mg", "form": "Tablet", "route": "Oral"},
    "augmentin 625": {"generic": "Amoxicillin + Clavulanic Acid", "ingredients": ["amoxicillin", "clavulanic acid"], "strength": "500 mg + 125 mg", "form": "Tablet", "route": "Oral"},
    "moxikind cv": {"generic": "Amoxicillin + Clavulanic Acid", "ingredients": ["amoxicillin", "clavulanic acid"], "strength": "500 mg + 125 mg", "form": "Tablet", "route": "Oral"},
    "clavam": {"generic": "Amoxicillin + Clavulanic Acid", "ingredients": ["amoxicillin", "clavulanic acid"], "strength": "500 mg + 125 mg", "form": "Tablet", "route": "Oral"},
    "azithral": {"generic": "Azithromycin", "ingredients": ["azithromycin"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "azee": {"generic": "Azithromycin", "ingredients": ["azithromycin"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "pan": {"generic": "Pantoprazole", "ingredients": ["pantoprazole"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "pan 40": {"generic": "Pantoprazole", "ingredients": ["pantoprazole"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "pan d": {"generic": "Pantoprazole + Domperidone", "ingredients": ["pantoprazole", "domperidone"], "strength": "40 mg + 30 mg", "form": "Capsule", "route": "Oral"},
    "pantocid": {"generic": "Pantoprazole", "ingredients": ["pantoprazole"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "telma": {"generic": "Telmisartan", "ingredients": ["telmisartan"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "telma 40": {"generic": "Telmisartan", "ingredients": ["telmisartan"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "telmikind": {"generic": "Telmisartan", "ingredients": ["telmisartan"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "glycomet": {"generic": "Metformin", "ingredients": ["metformin"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "glycomet gp": {"generic": "Glimepiride + Metformin", "ingredients": ["glimepiride", "metformin"], "strength": "1 mg + 500 mg", "form": "Tablet", "route": "Oral"},
    "amaryl": {"generic": "Glimepiride", "ingredients": ["glimepiride"], "strength": "1 mg", "form": "Tablet", "route": "Oral"},
    "ecosprin": {"generic": "Aspirin", "ingredients": ["aspirin"], "strength": "75 mg", "form": "Tablet", "route": "Oral"},
    "atorva": {"generic": "Atorvastatin", "ingredients": ["atorvastatin"], "strength": "10 mg", "form": "Tablet", "route": "Oral"},
    "rosuvas": {"generic": "Rosuvastatin", "ingredients": ["rosuvastatin"], "strength": "10 mg", "form": "Tablet", "route": "Oral"},
    "amlokind": {"generic": "Amlodipine", "ingredients": ["amlodipine"], "strength": "5 mg", "form": "Tablet", "route": "Oral"},
    "stamlo": {"generic": "Amlodipine", "ingredients": ["amlodipine"], "strength": "5 mg", "form": "Tablet", "route": "Oral"},
    "monocef": {"generic": "Ceftriaxone", "ingredients": ["ceftriaxone"], "strength": "1 g", "form": "Injection", "route": "IV"},
    "taxim o": {"generic": "Cefixime", "ingredients": ["cefixime"], "strength": "200 mg", "form": "Tablet", "route": "Oral"},
    "zifi": {"generic": "Cefixime", "ingredients": ["cefixime"], "strength": "200 mg", "form": "Tablet", "route": "Oral"},
    "ciplox": {"generic": "Ciprofloxacin", "ingredients": ["ciprofloxacin"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "levoflox": {"generic": "Levofloxacin", "ingredients": ["levofloxacin"], "strength": "500 mg", "form": "Tablet", "route": "Oral"},
    "combiflam": {"generic": "Ibuprofen + Paracetamol", "ingredients": ["ibuprofen", "paracetamol"], "strength": "400 mg + 325 mg", "form": "Tablet", "route": "Oral"},
    "zerodol sp": {"generic": "Aceclofenac + Paracetamol + Serratiopeptidase", "ingredients": ["aceclofenac", "paracetamol", "serratiopeptidase"], "strength": "100 mg + 325 mg + 15 mg", "form": "Tablet", "route": "Oral"},
    "voveran": {"generic": "Diclofenac", "ingredients": ["diclofenac"], "strength": "50 mg", "form": "Tablet", "route": "Oral"},
    "allegra": {"generic": "Fexofenadine", "ingredients": ["fexofenadine"], "strength": "120 mg", "form": "Tablet", "route": "Oral"},
    "montair lc": {"generic": "Montelukast + Levocetirizine", "ingredients": ["montelukast", "levocetirizine"], "strength": "10 mg + 5 mg", "form": "Tablet", "route": "Oral"},
    "asthalin": {"generic": "Salbutamol", "ingredients": ["salbutamol"], "strength": "100 mcg", "form": "Inhaler", "route": "Inhalation"},
    "thyronorm": {"generic": "Levothyroxine", "ingredients": ["levothyroxine"], "strength": "50 mcg", "form": "Tablet", "route": "Oral"},
    "eltroxin": {"generic": "Levothyroxine", "ingredients": ["levothyroxine"], "strength": "50 mcg", "form": "Tablet", "route": "Oral"},
    "lasix": {"generic": "Furosemide", "ingredients": ["furosemide"], "strength": "40 mg", "form": "Tablet", "route": "Oral"},
    "shelcal": {"generic": "Calcium + Vitamin D3", "ingredients": ["calcium", "cholecalciferol"], "strength": "500 mg + 250 IU", "form": "Tablet", "route": "Oral"},
    "metrogyl": {"generic": "Metronidazole", "ingredients": ["metronidazole"], "strength": "400 mg", "form": "Tablet", "route": "Oral"},
    "rantac": {"generic": "Ranitidine", "ingredients": ["ranitidine"], "strength": "150 mg", "form": "Tablet", "route": "Oral"},
    "emeset": {"generic": "Ondansetron", "ingredients": ["ondansetron"], "strength": "4 mg", "form": "Tablet", "route": "Oral"},
    "vomikind": {"generic": "Ondansetron", "ingredients": ["ondansetron"], "strength": "4 mg", "form": "Tablet", "route": "Oral"},
    "omez": {"generic": "Omeprazole", "ingredients": ["omeprazole"], "strength": "20 mg", "form": "Capsule", "route": "Oral"},
    "ecosprin av": {"generic": "Aspirin + Atorvastatin", "ingredients": ["aspirin", "atorvastatin"], "strength": "75 mg + 10 mg", "form": "Capsule", "route": "Oral"},
    "clopilet": {"generic": "Clopidogrel", "ingredients": ["clopidogrel"], "strength": "75 mg", "form": "Tablet", "route": "Oral"},
}


_ref_lock = threading.Lock()
_ref_cache: dict[str, Any] = {"loaded": False, "medi": {}, "nlem": {}, "labs": {}}


def _ensure_reference_indexes() -> dict[str, Any]:
    """Lazy-load MEDI indications, NLEM 2022, and Indian lab codes once per process."""
    with _ref_lock:
        if _ref_cache["loaded"]:
            return _ref_cache
        medi: dict[str, dict[str, Any]] = {}
        medi_path = Path(DATA_DIR) / "medi_indications.csv"
        if medi_path.exists():
            try:
                with medi_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
                    reader = csv.DictReader(fh)
                    for row in reader:
                        ing = (row.get("STR") or "").strip().lower()
                        if not ing:
                            continue
                        entry = medi.setdefault(
                            ing,
                            {"rxcui": row.get("RXCUI_IN"), "atc": set(), "codes": set(), "hsp_count": 0, "total_count": 0},
                        )
                        if row.get("ATC"):
                            entry["atc"].add(row["ATC"].strip())
                        if row.get("CODE") and len(entry["codes"]) < 25:
                            entry["codes"].add(row["CODE"].strip())
                        entry["total_count"] += 1
                        if str(row.get("HSP") or "").strip() == "1":
                            entry["hsp_count"] += 1
            except Exception:
                pass

        nlem: dict[str, list[dict[str, str]]] = {}
        nlem_path = Path(DATA_DIR) / "nlem_2022_parsed.csv"
        if nlem_path.exists():
            try:
                with nlem_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
                    reader = csv.DictReader(fh)
                    for row in reader:
                        med = (row.get("medicine_name") or "").strip().lower()
                        if not med:
                            continue
                        nlem.setdefault(med, []).append(
                            {
                                "category": (row.get("category") or "").strip(),
                                "level": (row.get("level") or "").strip(),
                                "form_strength": (row.get("form_strength") or "").strip(),
                            }
                        )
            except Exception:
                pass

        labs: dict[str, dict[str, str]] = {}
        lab_path = Path(DATA_DIR) / "common_lab_codes_india.csv"
        if lab_path.exists():
            try:
                with lab_path.open("r", encoding="utf-8", errors="ignore", newline="") as fh:
                    reader = csv.DictReader(fh)
                    for row in reader:
                        name = (row.get("test_name") or row.get("component") or "").strip().lower()
                        if name and len(labs) < 2000:
                            labs[name] = dict(row)
            except Exception:
                pass

        _ref_cache["medi"] = medi
        _ref_cache["nlem"] = nlem
        _ref_cache["labs"] = labs
        _ref_cache["loaded"] = True
        return _ref_cache


def strip_salt(name: str) -> str:
    tokens = re.findall(r"[a-z0-9]+", (name or "").lower())
    kept = [t for t in tokens if t not in _SALT_SUFFIXES]
    return " ".join(kept).strip()


def normalize_ingredient_name(name: str) -> str:
    cleaned = strip_salt(name)
    return _INTERNATIONAL_SYNONYMS.get(cleaned, cleaned)


@dataclass
class MedicineIdentity:
    input_name: str
    identity_status: str = "NOT_MAPPED"  # IDENTIFIED | AMBIGUOUS | NOT_MAPPED
    resolution_method: str = "none"
    confidence: float = 0.0
    brand_name: str | None = None
    generic_name: str | None = None
    ingredients: list[str] = field(default_factory=list)
    moieties: list[str] = field(default_factory=list)
    is_combination: bool = False
    strength: str | None = None
    formulation: str | None = None
    route: str | None = None
    atc_codes: list[str] = field(default_factory=list)
    rxcui: str | None = None
    nlem_entries: list[dict[str, str]] = field(default_factory=list)
    drug_classes: list[str] = field(default_factory=list)
    synonyms: list[str] = field(default_factory=list)
    candidates: list[dict[str, Any]] = field(default_factory=list)
    mapping_verified: bool = False

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def resolve_medicine_identity(
    cur,
    kb: KnowledgeBase | None,
    name: str,
    *,
    strength_hint: str | None = None,
    formulation_hint: str | None = None,
    route_hint: str | None = None,
    allow_fuzzy: bool = True,
    check_db_catalog: bool = True,
) -> MedicineIdentity:
    """Resolve a medicine through the 8-tier resolution order without silent substitution."""
    raw = (name or "").strip()
    ident = MedicineIdentity(input_name=raw, strength=strength_hint, formulation=formulation_hint, route=route_hint)
    if not raw:
        return ident

    refs = _ensure_reference_indexes()
    core, parsed_strengths = split_name_strength(raw)
    if not ident.strength and parsed_strengths:
        ident.strength = " ".join(parsed_strengths)

    # Tier 1 & 2: Existing hospital / HospAI catalog via resolver.py
    if check_db_catalog and cur is not None and kb is not None:
        try:
            res = resolver_mod.resolve(cur, kb, raw, strength_hint, allow_fuzzy=allow_fuzzy)
            if res.matched:
                ident.resolution_method = res.method
                ident.confidence = res.confidence
                ident.brand_name = res.brand or raw
                ident.generic_name = res.generic
                ident.moieties = list(res.moieties or [])
                ident.ingredients = [kb.moiety_label(m) for m in ident.moieties]
                ident.is_combination = len(ident.moieties) > 1
                ident.route = ident.route or res.route_hint
                ident.candidates = list(res.candidates or [])
                if res.ambiguous or res.method == "fuzzy":
                    ident.identity_status = "AMBIGUOUS"
                    ident.mapping_verified = False
                elif ident.moieties:
                    ident.identity_status = "IDENTIFIED"
                    ident.mapping_verified = True
                else:
                    ident.identity_status = "AMBIGUOUS"
                    ident.mapping_verified = False
                _enrich_reference_metadata(ident, kb, refs)
                if ident.identity_status == "IDENTIFIED":
                    return ident
        except Exception:
            pass

    # Tier 3: Verified Indian brand-to-generic index
    norm_full = normalize_text(raw)
    norm_core = normalize_text(core)
    brand_hit = _INDIAN_BRAND_INDEX.get(norm_full) or _INDIAN_BRAND_INDEX.get(norm_core)
    if brand_hit:
        ident.identity_status = "IDENTIFIED"
        ident.resolution_method = "indian_brand_index"
        ident.confidence = 0.95
        ident.brand_name = raw
        ident.generic_name = brand_hit["generic"]
        ident.ingredients = [i.title() for i in brand_hit["ingredients"]]
        ident.is_combination = len(ident.ingredients) > 1
        ident.strength = ident.strength or brand_hit.get("strength")
        ident.formulation = ident.formulation or brand_hit.get("form")
        ident.route = ident.route or brand_hit.get("route")
        ident.mapping_verified = True
        if kb is not None:
            ident.moieties = [m for i in brand_hit["ingredients"] for m in ([kb.moiety_for_name(i)] if kb.moiety_for_name(i) else [])]
        _enrich_reference_metadata(ident, kb, refs)
        return ident

    # Tier 4, 5, 6: Generic ingredient, salt stripping, international synonyms, combination split
    parts = [p.strip() for p in re.split(r"\s*(?:\+|\band\b|/)\s*", core) if p.strip()]
    resolved_ings: list[str] = []
    resolved_moieties: list[str] = []
    for p in parts:
        canon = normalize_ingredient_name(p)
        if not canon:
            continue
        m = kb.moiety_for_name(canon) if kb is not None else None
        if m:
            resolved_moieties.append(m)
            resolved_ings.append(kb.moiety_label(m))
        elif canon in refs["medi"] or canon in refs["nlem"]:
            resolved_ings.append(canon.title())
    if resolved_ings and len(resolved_ings) == len(parts):
        ident.identity_status = "IDENTIFIED"
        ident.resolution_method = "generic_synonym_or_salt"
        ident.confidence = 0.92
        ident.brand_name = raw
        ident.generic_name = " + ".join(resolved_ings)
        ident.ingredients = resolved_ings
        ident.moieties = sorted(set(resolved_moieties))
        ident.is_combination = len(resolved_ings) > 1
        ident.mapping_verified = True
        _enrich_reference_metadata(ident, kb, refs)
        return ident

    # Tier 7: Controlled approximate matching (candidates only, NEVER silent substitution)
    if allow_fuzzy and norm_core:
        pool_names = list(_INDIAN_BRAND_INDEX.keys()) + list(refs["nlem"].keys())[:500]
        close = difflib.get_close_matches(norm_core, pool_names, n=3, cutoff=0.80)
        if close:
            ident.identity_status = "AMBIGUOUS"
            ident.resolution_method = "approximate_candidate"
            ident.confidence = 0.65
            ident.candidates = [{"name": c, "source": "reference_index"} for c in close]
            ident.mapping_verified = False
            return ident

    return ident


def _enrich_reference_metadata(ident: MedicineIdentity, kb: KnowledgeBase | None, refs: dict[str, Any]) -> None:
    ings = [i.lower() for i in ident.ingredients] or ([ident.generic_name.lower()] if ident.generic_name else [])
    syn_set = set(ident.synonyms)
    for ing in ings:
        canon = normalize_ingredient_name(ing)
        for k, v in _INTERNATIONAL_SYNONYMS.items():
            if v == canon:
                syn_set.add(k.title())
            elif k == canon:
                syn_set.add(v.title())
        medi_hit = refs["medi"].get(canon) or refs["medi"].get(ing)
        if medi_hit:
            if not ident.rxcui and medi_hit.get("rxcui"):
                ident.rxcui = str(medi_hit["rxcui"])
            for atc in sorted(medi_hit.get("atc") or ()):
                if atc not in ident.atc_codes:
                    ident.atc_codes.append(atc)
        nlem_hit = refs["nlem"].get(canon) or refs["nlem"].get(ing)
        if nlem_hit:
            ident.nlem_entries.extend(nlem_hit[:3])
    ident.synonyms = sorted(syn_set)
    if kb is not None and ident.moieties:
        classes = set()
        for m in ident.moieties:
            for c in kb.moiety_classes.get(m, set()):
                cls = kb.classes.get(c)
                if cls:
                    classes.add(cls["name"])
        ident.drug_classes = sorted(classes)


def get_medicine_knowledge(cur, kb: KnowledgeBase | None, concept_or_name: str, diagnosis: str = "") -> dict[str, Any]:
    """Return unified structured knowledge for a single medicine concept across all SmartRx domains."""
    ident = resolve_medicine_identity(cur, kb, concept_or_name)
    moieties = set(ident.moieties)
    rules, dose_limits, hepatic, repro, interactions, cascades, baseline = [], [], [], [], [], [], []
    policy = None
    if kb is not None and moieties:
        rules = [
            {k: v for k, v in r.items() if k != "moieties"}
            for r in kb.rules
            if r["moieties"] & moieties
        ]
        for m in moieties:
            dose_limits.extend(kb.dose_limits.get(m, []))
            hepatic.extend(kb.hepatic_rules.get(m, []))
            if m in kb.policy:
                policy = kb.policy[m]
        repro = [{k: v for k, v in r.items() if k != "moieties"} for r in kb.repro if r["moieties"] & moieties]
        cascades = [{k: v for k, v in c.items() if k != "triggers"} for c in kb.cascades if c["triggers"] & moieties]
        for code, blist in kb.baseline_rules.items():
            for br in blist:
                if br["moieties"] & moieties:
                    baseline.append({**{k: v for k, v in br.items() if k != "moieties"}, "condition_code": code})
        for idx in {i for m in moieties for i in kb.ix_by_moiety.get(m, [])}:
            ix = kb.interactions[idx]
            interactions.append(
                {
                    "id": ix["id"],
                    "severity": ix["severity"],
                    "message": ix["message"],
                    "mechanism": ix.get("mechanism"),
                    "recommendation": ix.get("recommendation"),
                    "source": ix.get("source"),
                    "status": ix.get("status"),
                }
            )

    indications = []
    if kb is not None and diagnosis:
        for opt in treatment_mod.match_options(kb, diagnosis, limit=25):
            if opt.get("moiety") in moieties or any(i.lower() in opt["drug"].lower() for i in ident.ingredients):
                indications.append(opt)

    return {
        "identity": ident.as_dict(),
        "indications": indications,
        "clinical_rules": rules,
        "dose_limits": dose_limits,
        "hepatic_rules": hepatic,
        "reproductive_risks": repro,
        "interactions": interactions,
        "prescribing_cascades": cascades,
        "baseline_condition_rules": baseline,
        "antibiotic_policy": policy,
    }


def get_disease_knowledge(cur, kb: KnowledgeBase | None, concept_or_name: str) -> dict[str, Any]:
    """Return unified clinical terminology mapping + approved treatment options + guideline passages."""
    dx = terminology.map_diagnosis(concept_or_name, cur=cur)
    options = treatment_mod.match_options(kb, dx.canonical_name or concept_or_name, limit=30) if kb is not None else []
    return {
        "terminology": dx.as_dict(),
        "treatment_options": options,
    }
