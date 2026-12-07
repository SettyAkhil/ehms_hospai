"""Generate the Batch A clinical review package (highest-harm rules first).

Batch A covers:
  1. The 21 drafted rules in clinical_rules.csv (CKD NSAIDs + Doxycycline pregnancy)
  2. Approved/legacy clinical_rules.csv rows that still need verified page/quote provenance
  3. High-risk reproductive_risk.csv (critical pregnancy/lactation)
  4. Reserve antibiotics in antibiotic_policy.csv
  5. Critical/anticoagulant/opioid interactions in drug_interactions.csv

Usage:
    cd backend/backend
    python -m smartrx_pipeline.prepare_batch_a
"""
import csv
import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from modules.smartrx import provenance  # noqa: E402
from modules.smartrx.config import DATA_DIR, KNOWLEDGE_ROOT, SOURCE_LOG  # noqa: E402


def _read_csv(path: Path):
    if not path.exists():
        return []
    with open(path, encoding="utf-8-sig", errors="ignore", newline="") as f:
        return list(csv.DictReader(f))


def _load_jurisdictions():
    out = {}
    for r in _read_csv(DATA_DIR / "source_jurisdiction.csv"):
        if r.get("source_id"):
            out[r["source_id"].strip()] = (r.get("jurisdiction") or "").strip()
    return out


def build_batch_a_markdown() -> str:
    source_ids = provenance.load_source_ids(SOURCE_LOG)
    jur = _load_jurisdictions()

    clinical_rows = _read_csv(DATA_DIR / "clinical_rules.csv")
    draft_21 = [r for r in clinical_rows if (r.get("status") or "").strip().lower() == "draft"]
    legacy_16 = [r for r in clinical_rows if (r.get("status") or "approved").strip().lower() == "approved"]

    repro_crit = [
        r for r in _read_csv(DATA_DIR / "reproductive_risk.csv")
        if (r.get("severity") or "").strip().lower() == "critical"
    ]
    abx_reserve = _read_csv(DATA_DIR / "antibiotic_policy.csv")
    ix_high = [
        r for r in _read_csv(DATA_DIR / "drug_interactions.csv")
        if (r.get("severity") or "").strip().lower() == "critical"
        or any(k in ((r.get("a") or "") + " " + (r.get("b") or "")).lower() for k in ("warfarin", "doac", "opioid", "tramadol", "pethidine", "rivaroxaban", "apixaban"))
    ]

    ready = 0
    needs_citation = 0
    lines = [
        "# SmartRx Batch A — Highest-Risk Clinical Review Package",
        "",
        "Prepared for two-person clinical sign-off (reviewer + approver).",
        "",
        "## 1. The 21 Prepared Draft Rules (`clinical_rules.csv`)",
        "",
        "| # | Drug | Category | Condition | Severity | Source ID | Page | Jurisdiction | Quote Ready? |",
        "|---:|---|---|---|---|---|---:|---|---|",
    ]
    for i, r in enumerate(draft_21, start=1):
        sid = (r.get("source_id") or "").strip()
        pg = (r.get("source_page") or "").strip()
        qt = (r.get("source_quote") or "").strip()
        j = jur.get(sid, "-") if sid else "-"
        ok = bool(sid and sid in source_ids and pg and qt)
        if ok:
            ready += 1
        else:
            needs_citation += 1
        cond = f"{r.get('parameter')} {r.get('operator')} {r.get('threshold')}"
        lines.append(f"| {i} | {r.get('drug_name')} | {r.get('category')} | `{cond}` | {r.get('severity')} | {sid or '-'} | {pg or '-'} | {j} | {'Yes' if ok else 'Needs quote/page'} |")

    lines.extend([
        "",
        f"- **21-rule summary**: {ready} with `source_id` + `page` + `quote` ready for verification; {needs_citation} needing citation completion.",
        "",
        "## 2. Active Legacy Rules Needing Page/Quote Verification (`clinical_rules.csv`)",
        "",
        "| Drug | Category | Condition | Severity | Current Source Text |",
        "|---|---|---|---|---|",
    ])
    for r in legacy_16:
        cond = f"{r.get('parameter')} {r.get('operator')} {r.get('threshold')}"
        lines.append(f"| {r.get('drug_name')} | {r.get('category')} | `{cond}` | {r.get('severity')} | {r.get('source')} |")

    lines.extend([
        "",
        f"## 3. High-Risk Reproductive Rules (Critical: {len(repro_crit)} rows in `reproductive_risk.csv`)",
        "",
        "| Target | Context | Severity | Current Status |",
        "|---|---|---|---|",
    ])
    for r in repro_crit:
        lines.append(f"| {r.get('target')} ({r.get('target_kind')}) | {r.get('context')} | {r.get('severity')} | {r.get('status')} |")

    lines.extend([
        "",
        f"## 4. Reserve Antibiotics ({len(abx_reserve)} rows in `antibiotic_policy.csv`)",
        "",
        "| Drug | Tier | Restricted To | Status |",
        "|---|---|---|---|",
    ])
    for r in abx_reserve:
        lines.append(f"| {r.get('drug')} | {r.get('tier')} | {r.get('restricted_to')} | {r.get('status')} |")

    lines.extend([
        "",
        f"## 5. High-Risk Anticoagulant / Opioid / Critical Interactions ({len(ix_high)} rows in `drug_interactions.csv`)",
        "",
        "| Pair | Severity | Mechanism | Status |",
        "|---|---|---|---|",
    ])
    for r in ix_high:
        lines.append(f"| {r.get('a')} + {r.get('b')} | {r.get('severity')} | {r.get('mechanism')} | {r.get('status')} |")

    lines.append("")
    return "\n".join(lines)


def main():
    out_dir = KNOWLEDGE_ROOT / "08_Reviewer_Worklists"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / "batch_a_review.md"
    md = build_batch_a_markdown()
    out_path.write_text(md, encoding="utf-8")
    print(f"Wrote Batch A review package to {out_path}")


if __name__ == "__main__":
    main()
