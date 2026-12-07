"""Search vocabulary: the words around a diagnosis that must be spelled out, ignored, or ranked last.

Kept in smartrx_data/search_vocabulary.csv, not in code, so a clinician or pharmacist can add an abbreviation without a release.
Columns: kind, term, value
    abbreviation     term -> value   (HTN -> hypertension); the value may be several words
    noise            term            a filler word that says nothing about the diagnosis (days, tab, with)
    non_allopathic   term            marks guideline titles of other medical systems; those rank after allopathic ones
A missing or unreadable file is logged and treated as empty: search still works, just without these helpers.
"""
import csv
import logging
import re
from functools import lru_cache

from .config import DATA_DIR

logger = logging.getLogger(__name__)
VOCABULARY_FILE = "search_vocabulary.csv"
BASELINE_CONDITIONS_FILE = "baseline_conditions.csv"


@lru_cache(maxsize=1)
def _load():
    abbreviations, noise, non_allopathic = {}, set(), []
    path = DATA_DIR / VOCABULARY_FILE
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                kind, term, value = (row.get("kind") or "").strip(), (row.get("term") or "").strip().lower(), (row.get("value") or "").strip().lower()
                if not term:
                    continue
                if kind == "abbreviation" and value:
                    abbreviations[term] = value
                elif kind == "noise":
                    noise.add(term)
                elif kind == "non_allopathic":
                    non_allopathic.append(term)
    except OSError as exc:
        logger.warning("SmartRx search vocabulary not loaded (%s): abbreviations will not be expanded", exc)
    return abbreviations, frozenset(noise), tuple(non_allopathic)


def abbreviations() -> dict:
    return _load()[0]


def noise() -> frozenset:
    return _load()[1]


def non_allopathic_pattern() -> str:
    """A regular expression (case-insensitive use) for guideline titles of non-allopathic systems; never matches when none are listed."""
    terms = _load()[2]
    return "(" + "|".join(re.escape(t) for t in terms) + ")" if terms else "(?!x)x"


def reload():
    _load.cache_clear()
    _load_baseline.cache_clear()


@lru_cache(maxsize=1)
def _load_baseline():
    """Congenital / baseline conditions a prescriber can record (smartrx_data/baseline_conditions.csv: condition_code, condition_name, group).

    The codes only name a condition; what is unsafe for it lives in the reviewed baseline_condition rules, never here.
    """
    out, seen = [], set()
    path = DATA_DIR / BASELINE_CONDITIONS_FILE
    try:
        with open(path, encoding="utf-8-sig", newline="") as f:
            for row in csv.DictReader(f):
                code = (row.get("condition_code") or "").strip().lower()
                if code and re.fullmatch(r"[a-z0-9_]{2,60}", code) and code not in seen:
                    seen.add(code)
                    out.append({"code": code, "label": (row.get("condition_name") or code).strip(), "group": (row.get("group") or "").strip()})
    except OSError as exc:
        logger.warning("SmartRx baseline condition list not loaded (%s): none can be recorded until it is restored", exc)
    return tuple(out)


def baseline_conditions() -> list:
    return [dict(c) for c in _load_baseline()]


def baseline_condition_codes() -> tuple:
    return tuple(c["code"] for c in _load_baseline())
