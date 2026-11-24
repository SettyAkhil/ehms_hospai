"""Which medicines a national guideline lists for a diagnosis: matching what the doctor typed against approved, cited treatment options.

This is reference, not advice: every option here exists because a person cited a guideline page and a different person approved it,
and nothing is ever added to a prescription from here.
"""
import re

ROLE_ORDER = {"first_line": 0, "alternative": 1, "adjunct": 2, "avoid": 3}


def _words(text):
    words = set(re.findall(r"[a-z0-9]+", (text or "").lower()))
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
