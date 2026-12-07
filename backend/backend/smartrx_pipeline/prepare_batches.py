"""Prepare SmartRx Phase 4 clinical review batches B, C, D, and E.

Generates clinician-ready review summaries and reduced/prioritized lists:
  - Batch B: Dose limits (37 drafts) and reproductive risk (22 drafts)
  - Batch C: Reduces ~677 interaction drafts (curated + label candidates) to
             clinically significant, deduplicated pairs
  - Batch D: Treatment-option scope template for the top 30 hospital diagnoses
  - Batch E: Same-class duplicate candidates, prescribing cascades, and
             congenital/baseline condition rules

Usage:
    cd backend/backend
    python -m smartrx_pipeline.prepare_batches
    python -m smartrx_pipeline.prepare_batches --scope path/to/top150_drugs.txt
"""
import argparse
import csv
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from modules.smartrx.config import DATA_DIR, KNOWLEDGE_ROOT  # noqa: E402

HIGH_RISK_IX_KEYWORDS = (
    "contraindicated", "fatal", "life-threatening", "bleeding", "hemorrhage", "haemorrhage",
    "serotonin", "rhabdomyolysis", "qt prolongation", "torsades", "arrhythmia",
    "hyperkalemia", "hyperkalaemia", "respiratory depression", "lactic acidosis",
    "nephrotox", "hepatotox", "hypoglycemia", "hypoglycaemia", "seizure", "anaphylaxis",
)


def _read_csv(path: Path):
    if not path.exists():
        return []
    with open(path, encoding="utf-8-sig", errors="ignore", newline="") as f:
        return list(csv.DictReader(f))


def _load_scope(scope_path: Path = None) -> set:
    if not scope_path or not scope_path.exists():
        return set()
    return {
        line.strip().lower()
        for line in scope_path.read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.strip().startswith("#")
    }


def reduce_interactions(curated_rows: list, label_rows: list, scope: set = None) -> dict:
    """Deduplicate symmetric pairs and filter label candidates to clinically significant ones."""
    seen_pairs = set()
    curated_kept = []
    for r in curated_rows:
        a, b = (r.get("a") or "").strip(), (r.get("b") or "").strip()
        if scope and a.lower() not in scope and b.lower() not in scope:
            continue
        pair = tuple(sorted((a.lower(), b.lower())))
        seen_pairs.add(pair)
        curated_kept.append(r)

    sig_rx = re.compile("|".join(re.escape(k) for k in HIGH_RISK_IX_KEYWORDS), re.I)
    label_kept = []
    for r in label_rows:
        a, b = (r.get("a") or "").strip(), (r.get("b") or "").strip()
        if scope and a.lower() not in scope and b.lower() not in scope:
            continue
        pair = tuple(sorted((a.lower(), b.lower())))
        if pair in seen_pairs:
            continue
        text = " ".join(str(r.get(k) or "") for k in ("message", "excerpt", "mechanism"))
        if sig_rx.search(text):
            seen_pairs.add(pair)
            label_kept.append(r)

    return {
        "total_input": len(curated_rows) + len(label_rows),
        "curated_kept": curated_kept,
        "label_significant_kept": label_kept,
        "reduced_total": len(curated_kept) + len(label_kept),
    }


def prepare_all(scope_path: Path = None, out_dir: Path = None) -> dict:
    scope = _load_scope(scope_path)
    out_dir = Path(out_dir or (KNOWLEDGE_ROOT / "08_Reviewer_Worklists"))
    out_dir.mkdir(parents=True, exist_ok=True)

    # Batch B
    dose_rows = _read_csv(DATA_DIR / "dose_limits.csv")
    repro_rows = _read_csv(DATA_DIR / "reproductive_risk.csv")
    batch_b = [
        "# SmartRx Batch B — Dose Limits & Reproductive Risk",
        "",
        f"- **Dose limits**: {len(dose_rows)} draft rows (`dose_limits.csv`)",
        f"- **Pregnancy & lactation**: {len(repro_rows)} draft rows (`reproductive_risk.csv`)",
        "",
        "## Dose Limits (Drafts)",
        "",
        "| Drug | Population | Max Single (mg) | Max Daily (mg) | Max mg/kg/day | Note |",
        "|---|---|---:|---:|---:|---|",
    ]
    for r in dose_rows:
        batch_b.append(
            f"| {r.get('drug')} | {r.get('population')} | {r.get('max_single_mg') or '-'} | "
            f"{r.get('max_daily_mg') or '-'} | {r.get('max_mg_per_kg_day') or '-'} | {r.get('note') or ''} |"
        )
    batch_b.extend([
        "",
        "## Reproductive Risk (Drafts)",
        "",
        "| Target | Context | Severity | Message |",
        "|---|---|---|---|",
    ])
    for r in repro_rows:
        batch_b.append(f"| {r.get('target')} ({r.get('target_kind')}) | {r.get('context')} | {r.get('severity')} | {r.get('message')} |")
    (out_dir / "batch_b_review.md").write_text("\n".join(batch_b) + "\n", encoding="utf-8")

    # Batch C
    ix_curated = _read_csv(DATA_DIR / "drug_interactions.csv")
    ix_labels = _read_csv(DATA_DIR / "interaction_label_candidates.csv")
    reduced = reduce_interactions(ix_curated, ix_labels, scope=scope)
    batch_c = [
        "# SmartRx Batch C — Prioritized Drug Interactions",
        "",
        f"Reduced **{reduced['total_input']}** draft interaction rows down to **{reduced['reduced_total']}** clinically significant, deduplicated pairs "
        f"({len(reduced['curated_kept'])} curated + {len(reduced['label_significant_kept'])} high-risk label candidates).",
        "",
        "## Curated High-Severity Pairs",
        "",
        "| Pair | Severity | Mechanism | Recommendation |",
        "|---|---|---|---|",
    ]
    for r in reduced["curated_kept"]:
        batch_c.append(f"| {r.get('a')} + {r.get('b')} | {r.get('severity')} | {r.get('mechanism')} | {r.get('recommendation')} |")
    batch_c.extend([
        "",
        "## High-Risk Label Candidates (Filtered by Clinical Harm Keywords)",
        "",
        "| Pair | Excerpt |",
        "|---|---|",
    ])
    for r in reduced["label_significant_kept"][:100]:
        ex = (r.get("excerpt") or r.get("message") or "").replace("|", "/").replace("\n", " ")[:180]
        batch_c.append(f"| {r.get('a')} + {r.get('b')} | {ex} |")
    (out_dir / "batch_c_review.md").write_text("\n".join(batch_c) + "\n", encoding="utf-8")

    # Batch D
    batch_d = [
        "# SmartRx Batch D — Top 30 Diagnoses Treatment Options (ICMR / MoHFW)",
        "",
        "Clinicians select the top 30 hospital diagnoses and map first-line, alternative, and avoid medicines strictly from Indian sources (ICMR / MoHFW STGs).",
        "",
        "Use `knowledge_review.py` or **Pharmacy > Medication Safety > Submit a rule** to record `treatment_option` entries with `source_id`, `source_page`, and verbatim `source_quote`.",
    ]
    (out_dir / "batch_d_review.md").write_text("\n".join(batch_d) + "\n", encoding="utf-8")

    # Batch E
    classes = _read_csv(DATA_DIR / "drug_classes.csv")
    baseline = _read_csv(DATA_DIR / "baseline_conditions.csv")
    batch_e = [
        "# SmartRx Batch E — Same-Class Duplicates, Prescribing Cascades & Baseline Conditions",
        "",
        "## 1. Drug Classes (`drug_classes.csv`) — Decide Where Doubling Is Never Right",
        "",
        "| Class Code | Name | Kind | Status | Recommended Duplicate Alert? |",
        "|---|---|---|---|---|",
    ]
    never_double = {"NSAID", "ACE_INHIBITOR", "ARB", "STATIN", "BENZODIAZEPINE", "OPIOID", "SSRI", "DOAC", "VKA", "K_SPARING"}
    for c in classes:
        rec = "Enable (`warning`)" if c.get("class_code") in never_double else "Keep OFF (intentional dual therapy exists)"
        batch_e.append(f"| {c.get('class_code')} | {c.get('class_name')} | {c.get('kind')} | {c.get('status')} | {rec} |")
    batch_e.extend([
        "",
        f"## 2. Congenital / Baseline Conditions ({len(baseline)} codes in `baseline_conditions.csv`)",
        "",
        "| Code | Condition | Group |",
        "|---|---|---|",
    ])
    for b in baseline:
        batch_e.append(f"| {b.get('condition_code')} | {b.get('condition_name')} | {b.get('group')} |")
    (out_dir / "batch_e_review.md").write_text("\n".join(batch_e) + "\n", encoding="utf-8")

    return {
        "out_dir": str(out_dir),
        "batch_b_dose_limits": len(dose_rows),
        "batch_b_repro": len(repro_rows),
        "batch_c_total_input": reduced["total_input"],
        "batch_c_reduced": reduced["reduced_total"],
        "batch_e_classes": len(classes),
        "batch_e_baseline_conditions": len(baseline),
    }


def main():
    ap = argparse.ArgumentParser(description="Prepare SmartRx Phase 4 clinical review batches B, C, D, and E.")
    ap.add_argument("--scope", type=Path, help="Optional newline-separated list of in-scope generic drug names")
    args = ap.parse_args()
    summary = prepare_all(scope_path=args.scope)
    print(f"Prepared Batches B-E in {summary['out_dir']}:")
    print(f"  Batch B: {summary['batch_b_dose_limits']} dose limits, {summary['batch_b_repro']} reproductive risk")
    print(f"  Batch C: reduced {summary['batch_c_total_input']} interactions -> {summary['batch_c_reduced']} significant pairs")
    print(f"  Batch E: {summary['batch_e_classes']} drug classes, {summary['batch_e_baseline_conditions']} baseline conditions")


if __name__ == "__main__":
    main()
