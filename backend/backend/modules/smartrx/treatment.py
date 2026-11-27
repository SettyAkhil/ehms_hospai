"""Which medicines a national guideline lists for a diagnosis: matching what the doctor typed against approved, cited treatment options.

This is reference, not advice: every option here exists because a person cited a guideline page and a different person approved it,
and nothing is ever added to a prescription from here.
"""
import re

ROLE_ORDER = {"first_line": 0, "alternative": 1, "adjunct": 2, "avoid": 3}

_DIAGNOSIS_ALIASES = {
    "htn": "hypertension",
    "t2dm": "type 2 diabetes mellitus",
    "dm2": "type 2 diabetes mellitus",
    "niddm": "type 2 diabetes mellitus",
    "t1dm": "type 1 diabetes mellitus",
    "uti": "urinary tract infection",
    "cap": "community acquired pneumonia",
    "copd": "chronic obstructive pulmonary disease",
    "ckd": "chronic kidney disease",
    "aki": "acute kidney injury",
    "cad": "coronary artery disease",
    "ihd": "ischemic heart disease",
    "acs": "acute coronary syndrome",
    "gerd": "gastroesophageal reflux disease",
    "urti": "upper respiratory tract infection",
    "lrti": "lower respiratory tract infection",
    "chf": "heart failure",
    "hf": "heart failure",
    "af": "atrial fibrillation",
    "dvt": "deep vein thrombosis",
    "tb": "tuberculosis",
}


def _expand_aliases(text):
    tokens = re.findall(r"[a-z0-9]+", (text or "").lower())
    expanded = []
    for t in tokens:
        expanded.append(t)
        if t in _DIAGNOSIS_ALIASES:
            expanded.extend(_DIAGNOSIS_ALIASES[t].split())
    return expanded


def _words(text):
    words = set(_expand_aliases(text))
    return words | {w[:-1] for w in words if len(w) > 3 and w.endswith("s")}      # 'infections' also matches 'infection'


def option_terms(option):
    """The ways a diagnosis may be written: its label plus the alternative names the approver listed."""
    terms = [option["diagnosis"]] + [k.strip() for k in re.split(r"[;,]", option.get("keywords") or "") if k.strip()]
    return [t for t in terms if t]


def matches(option, diagnosis_text):
    """True when all the words of one of the option's terms (or its ICD-10 code) appear in what the doctor wrote."""
    have = _words(diagnosis_text)
    if not have:
        return False
    icd = (option.get("icd10") or "").lower().replace(".", "")
    if icd and any(w == icd or (len(w) >= 3 and w.startswith(icd) and w[len(icd):].isdigit()) for w in have):
        return True
    for term in option_terms(option):
        wanted = _words(term)
        if wanted and re.findall(r"[a-z0-9]+", term.lower()) and all(w in have or w[:-1] in have for w in re.findall(r"[a-z0-9]+", term.lower())):
            return True
    return False


def match_options(kb, diagnosis_text, limit=40):
    """Approved, cited options whose diagnosis matches, ordered first-line, alternative, adjunct, avoid."""
    out = [o for o in kb.treatment_options if matches(o, diagnosis_text)]
    out.sort(key=lambda o: (ROLE_ORDER.get(o["role"], 9), o["drug"].lower()))
    return out[:limit]


def _drug_matches_option(kb, option, item_name, moieties):
    opt_moiety = option.get("moiety")
    if opt_moiety and moieties and opt_moiety in moieties:
        return True
    opt_drug = (option.get("drug") or "").strip().lower()
    if not opt_drug:
        return False
    item_l = (item_name or "").strip().lower()
    if opt_drug in item_l or item_l in opt_drug:
        return True
    opt_m = kb.moiety_for_name(opt_drug)
    return bool(opt_m and moieties and opt_m in moieties)


def evaluate_guideline_suitability(kb, diagnosis_text, item_name, moieties):
    """Check whether a prescribed medicine is suitable for the diagnosis per approved national guidelines.

    Returns (status_label, alert_dict_or_None) where status_label is one of:
    'no_guideline' | 'avoid' | 'first_line' | 'alternative' | 'adjunct' | 'off_guideline'.
    """
    if not (diagnosis_text or "").strip():
        return "no_guideline", None
    options = match_options(kb, diagnosis_text, limit=60)
    if not options:
        return "no_guideline", None

    matched = [o for o in options if _drug_matches_option(kb, o, item_name, moieties)]
    avoid_hits = [o for o in matched if o.get("role") == "avoid"]
    if avoid_hits:
        o = avoid_hits[0]
        ref = f"{o['source_id']}, p.{o['source_page']}" if o.get("source_id") and o.get("source_page") else o.get("source_id")
        return "avoid", {
            "severity": "critical",
            "title": f"Not Suitable per National Guideline: {item_name}",
            "message": f"National guidelines mark '{o['drug']}' as AVOID for {o['diagnosis']}. {o.get('note') or ''}".strip(),
            "recommendation": "Replace with a guideline-recommended first-line medicine, or document clinical justification.",
            "source": o.get("source_name") or "National Clinical Guideline",
            "source_ref": ref,
            "source_jurisdiction": o.get("jurisdiction"),
            "provenance": "cited",
            "knowledge_status": "approved",
        }

    if matched:
        best = min(matched, key=lambda o: ROLE_ORDER.get(o.get("role"), 9))
        return best.get("role") or "first_line", None

    first_line = [o for o in options if o.get("role") == "first_line"]
    if not first_line:
        return "off_guideline", None

    rec_names = ", ".join(dict.fromkeys(o["drug"] for o in first_line[:4]))
    sample = first_line[0]
    ref = f"{sample['source_id']}, p.{sample['source_page']}" if sample.get("source_id") and sample.get("source_page") else sample.get("source_id")
    return "off_guideline", {
        "severity": "warning",
        "title": f"Off-Guideline Medicine for {sample['diagnosis']}: {item_name}",
        "message": f"'{item_name}' is not listed among approved national guideline options for {sample['diagnosis']}.",
        "recommendation": f"National guideline first-line options: {rec_names}. Confirm clinical suitability.",
        "source": sample.get("source_name") or "National Clinical Guideline",
        "source_ref": ref,
        "source_jurisdiction": sample.get("jurisdiction"),
        "provenance": "cited",
        "knowledge_status": "approved",
    }
