"""Audit the 7 SmartRx Phase 3 source gaps against HospAI_Clinical_Knowledge PDFs.

Searches all registered PDFs in Source_Log.csv (Indian / WHO sources prioritized)
using PyMuPDF text-layer extraction (no database required) and reports exact
source_id, jurisdiction, page number, and matching excerpt for each gap topic.

Usage:
    cd backend/backend
    python -m smartrx_pipeline.audit_source_gaps
"""
import csv
import json
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import pymupdf  # noqa: E402
from modules.smartrx.config import DATA_DIR, KNOWLEDGE_ROOT, SOURCE_LOG  # noqa: E402

GAPS = [
    {
        "id": "GAP-1",
        "topic": "Tramadol with SSRIs",
        "patterns": [
            r"tramadol.{0,120}(?:ssri|sertraline|fluoxetine|escitalopram|citalopram|paroxetine|serotonin)",
            r"(?:ssri|serotonin\s+syndrome).{0,120}tramadol",
        ],
    },
    {
        "id": "GAP-2",
        "topic": "Clarithromycin with statins",
        "patterns": [
            r"clarithromycin.{0,120}(?:statin|simvastatin|atorvastatin|lovastatin|rosuvastatin|rhabdomyolysis|myopathy)",
            r"(?:simvastatin|atorvastatin|statin).{0,120}clarithromycin",
        ],
    },
    {
        "id": "GAP-3",
        "topic": "NSAIDs in pregnancy",
        "patterns": [
            r"(?:nsaid|ibuprofen|diclofenac|naproxen|indomethacin).{0,120}(?:pregnan|ductus\s+arteriosus|oligohydramnios|third\s+trimester|20\s+weeks)",
            r"(?:pregnan|ductus\s+arteriosus|oligohydramnios).{0,120}(?:nsaid|ibuprofen|diclofenac|naproxen|indomethacin)",
        ],
    },
    {
        "id": "GAP-4",
        "topic": "Benzodiazepines in the elderly",
        "patterns": [
            r"(?:benzodiazepine|diazepam|lorazepam|alprazolam|clonazepam).{0,120}(?:elderly|older\s+adult|geriatric|fall|delirium|beers)",
            r"(?:elderly|older\s+adult|geriatric).{0,120}(?:benzodiazepine|diazepam|lorazepam)",
        ],
    },
    {
        "id": "GAP-5",
        "topic": "Paracetamol in liver disease",
        "patterns": [
            r"(?:paracetamol|acetaminophen).{0,120}(?:liver\s+disease|hepatic\s+impairment|cirrhosis|child-pugh|hepatotox)",
            r"(?:liver\s+disease|hepatic\s+impairment|cirrhosis|child-pugh).{0,120}(?:paracetamol|acetaminophen)",
        ],
    },
    {
        "id": "GAP-6",
        "topic": "Aspirin in children",
        "patterns": [
            r"aspirin.{0,120}(?:reye|child|paediatric|pediatric|under\s+16|adolescent)",
            r"(?:reye|child|paediatric|pediatric).{0,120}aspirin",
        ],
    },
    {
        "id": "GAP-7",
        "topic": "Two NSAIDs together",
        "patterns": [
            r"(?:two|concurrent|concomitant|dual|combin\w*|avoid\w*).{0,80}(?:nsaid|non-?steroidal)",
            r"(?:nsaid|ibuprofen|diclofenac).{0,100}(?:another\s+nsaid|second\s+nsaid|other\s+nsaid|concurrent\s+nsaid)",
        ],
    },
]

JUR_RANK = {"India": 0, "WHO": 1, "International": 2, "US": 3, "UK": 4}


def _load_sources():
    jur = {}
    jpath = DATA_DIR / "source_jurisdiction.csv"
    if jpath.exists():
        with open(jpath, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                if r.get("source_id"):
                    jur[r["source_id"].strip()] = (r.get("jurisdiction") or "").strip()

    pdf_by_name = {p.name: p for p in KNOWLEDGE_ROOT.rglob("*.pdf")}
    sources = []
    with open(SOURCE_LOG, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            sid = (r.get("source_id") or "").strip()
            rel = (r.get("filename") or "").strip()
            if not sid or not rel or not rel.lower().endswith(".pdf"):
                continue
            full = KNOWLEDGE_ROOT / rel
            if not full.exists():
                full = pdf_by_name.get(Path(rel).name)
            if not full or not full.exists():
                continue
            j = jur.get(sid, "Unknown")
            sources.append({
                "source_id": sid,
                "source_name": (r.get("source_name") or "").strip(),
                "jurisdiction": j,
                "path": full,
            })
    sources.sort(key=lambda s: (JUR_RANK.get(s["jurisdiction"], 9), s["source_id"]))
    return sources


def audit(max_hits_per_gap: int = 5, indian_only: bool = False, max_mb: float = 20.0):
    sources = _load_sources()
    if indian_only:
        sources = [s for s in sources if s["jurisdiction"] in ("India", "WHO")]
    max_bytes = int(max_mb * 1024 * 1024)
    sources = [s for s in sources if s["path"].stat().st_size <= max_bytes]
    compiled = [
        {**g, "regexes": [re.compile(p, re.I | re.S) for p in g["patterns"]]}
        for g in GAPS
    ]
    hits = {g["id"]: [] for g in GAPS}

    for src in sources:
        if all(len(hits[g["id"]]) >= max_hits_per_gap for g in GAPS):
            break
        try:
            doc = pymupdf.open(src["path"])
        except Exception:
            continue
        try:
            for pno in range(len(doc)):
                text = doc[pno].get_text("text") or ""
                if len(text.strip()) < 40:
                    continue
                flat = " ".join(text.split())
                for g in compiled:
                    if len(hits[g["id"]]) >= max_hits_per_gap:
                        continue
                    for rx in g["regexes"]:
                        m = rx.search(flat)
                        if m:
                            start = max(0, m.start() - 60)
                            end = min(len(flat), m.end() + 80)
                            hits[g["id"]].append({
                                "source_id": src["source_id"],
                                "source_name": src["source_name"],
                                "jurisdiction": src["jurisdiction"],
                                "page": pno + 1,
                                "excerpt": flat[start:end],
                            })
                            break
        finally:
            doc.close()

    return {"sources_scanned": len(sources), "gaps": [{**g, "hits": hits[g["id"]]} for g in GAPS]}


def main():
    import argparse
    ap = argparse.ArgumentParser(description="Audit the 7 SmartRx Phase 3 source gaps against HospAI_Clinical_Knowledge PDFs.")
    ap.add_argument("--indian-only", action="store_true", help="Scan only India and WHO sources")
    ap.add_argument("--max-mb", type=float, default=20.0, help="Skip PDFs larger than this size in MB")
    ap.add_argument("--max-hits", type=int, default=5, help="Max hits per gap topic")
    args = ap.parse_args()

    res = audit(max_hits_per_gap=args.max_hits, indian_only=args.indian_only, max_mb=args.max_mb)
    print(f"Scanned {res['sources_scanned']} PDFs in HospAI_Clinical_Knowledge\n")
    for g in res["gaps"]:
        status = f"FOUND ({len(g['hits'])} hits)" if g["hits"] else "MISSING (0 hits)"
        print(f"### {g['id']}: {g['topic']} -> {status}")
        for h in g["hits"]:
            print(f"  - [{h['jurisdiction']}] {h['source_id']} p.{h['page']} ({h['source_name'][:60]}): ...{h['excerpt']}...")
        print()


if __name__ == "__main__":
    main()
