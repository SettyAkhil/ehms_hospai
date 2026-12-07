"""Build the vocabulary the auto-correct must know about, from the hospital's own drug data.

    python frontend/scripts/build_medical_terms.py

Writes two files into frontend/public/dictionaries/:
  medical-terms.txt   generic / substance / formulary words and clinical terms. They are added to the spelling dictionary: never "corrected",
                      and a misspelled one can be corrected TO them (paracitamol -> paracetamol).
  brand-words.txt     the first word of every brand name. PROTECTED ONLY: never corrected and never offered as a correction, because turning
                      one brand into another is a prescribing error.
Both are generated from backend/backend/smartrx_data (SubstanceMaster, GenericMaster, BrandMaster, nlem_2022_parsed) plus the clinical
abbreviations and spellings in clinical-terms-extra.txt. Re-run after the catalogue changes; the output is committed because the web
image is built without the backend data.
"""
import csv
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "backend" / "backend" / "smartrx_data"
OUT = ROOT / "frontend" / "public" / "dictionaries"
EXTRA = Path(__file__).resolve().parent / "clinical-terms-extra.txt"
WORD = re.compile(r"[A-Za-z]{3,}")


def words(text):
    return {w.lower() for w in WORD.findall(text or "")}


def tsv(name, column):
    out = set()
    with open(DATA / name, encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            out |= words(row.get(column))
    return out


def main():
    terms = set()
    terms |= tsv("SubstanceMaster.txt", "Substance Name")
    terms |= tsv("GenericMaster.txt", "Generic Name")
    with open(DATA / "nlem_2022_parsed.csv", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            terms |= words(row.get("medicine_name"))
    for line in EXTRA.read_text(encoding="utf-8").splitlines():
        line = line.split("#")[0].strip()
        if line:
            terms |= words(line)

    brands = set()
    with open(DATA / "BrandMaster.txt", encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f, delimiter="\t"):
            first = re.match(r"[A-Za-z]{3,}", (row.get("Brand Name") or "").strip())
            if first:
                brands.add(first.group(0).lower())
    brands -= terms          # a word that is also a generic term is already covered

    OUT.mkdir(parents=True, exist_ok=True)
    for name, items in (("medical-terms.txt", terms), ("brand-words.txt", brands)):
        with open(OUT / name, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(sorted(items)) + "\n")
        print(f"{name}: {len(items):,} words, {(OUT / name).stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    sys.exit(main())
