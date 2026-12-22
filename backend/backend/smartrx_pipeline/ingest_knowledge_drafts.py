"""Citation-enforced ingestion pipeline for SmartRx clinical knowledge tables.

Rules:
- Accepts rows from a cited JSON or CSV source file.
- Refuses any row missing source_id, source_page, or source_quote.
- Refuses AI / system names in extracted_by (human authorship required).
- ALWAYS writes status='draft' and provenance='unreviewed' — NEVER 'approved',
  even if the input file tries to supply status='approved'.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from modules.smartrx.review import is_person  # noqa: E402

TABLE_SPECS: dict[str, list[str]] = {
    "disease_progression": ["disease_code", "disease_name", "stage_label", "progression_text", "complication_text"],
    "disease_relation": ["relation_type", "source_disease_code", "source_disease_name", "target_key", "target_label", "summary"],
    "drug_indication": ["drug_key", "drug_name", "indication_code", "indication_name", "line_of_therapy"],
    "drug_disease_interaction": ["drug_key", "drug_name", "disease_code", "disease_name", "severity", "effect_summary", "recommendation"],
    "drug_adverse_effect": ["drug_key", "drug_name", "adverse_effect", "typical_onset", "severity"],
    "drug_monitoring": ["drug_key", "drug_name", "parameter_name", "frequency", "rationale"],
}

REQUIRED_CITATION = ("source_id", "source_page", "source_quote", "extracted_by")


def validate_draft_row(kind: str, row: dict[str, Any]) -> list[str]:
    problems: list[str] = []
    if kind not in TABLE_SPECS:
        return [f"Unknown knowledge kind '{kind}'. Allowed: {sorted(TABLE_SPECS)}"]
    for field in REQUIRED_CITATION:
        if not str(row.get(field) or "").strip():
            problems.append(f"Missing required field '{field}'.")
    author = str(row.get("extracted_by") or "").strip()
    if author and not is_person(author):
        problems.append(f"extracted_by '{author}' is not an allowed human author.")
    requested_status = str(row.get("status") or "").strip().lower()
    if requested_status == "approved":
        problems.append("Ingestion pipeline cannot approve rows; status='approved' is rejected.")
    return problems


def ingest_rows(conn, kind: str, rows: list[dict[str, Any]], *, apply: bool = False) -> dict[str, Any]:
    """Validate and optionally insert rows as DRAFT/UNREVIEWED only."""
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for idx, raw in enumerate(rows, start=1):
        problems = validate_draft_row(kind, raw)
        if problems:
            rejected.append({"row": idx, "problems": problems})
            continue
        accepted.append(raw)

    inserted = 0
    if apply and accepted:
        cols = TABLE_SPECS[kind]
        all_cols = cols + [
            "applicability", "version", "source_id", "source_page", "source_quote",
            "provenance", "status", "extracted_by",
        ]
        placeholders = ", ".join(["%s"] * len(all_cols))
        col_sql = ", ".join(all_cols)
        cur = conn.cursor()
        for row in accepted:
            vals = [row.get(c) for c in cols]
            vals += [
                json.dumps(row.get("applicability") or {}),
                str(row.get("version") or "1.0"),
                str(row["source_id"]).strip(),
                str(row["source_page"]).strip(),
                str(row["source_quote"]).strip(),
                "unreviewed",   # ALWAYS unreviewed
                "draft",        # ALWAYS draft
                str(row["extracted_by"]).strip(),
            ]
            cur.execute(
                f"INSERT INTO smartrx.{kind} ({col_sql}) VALUES ({placeholders}) ON CONFLICT DO NOTHING",
                vals,
            )
            inserted += cur.rowcount
        conn.commit()
    return {
        "kind": kind,
        "accepted": len(accepted),
        "rejected": len(rejected),
        "inserted": inserted,
        "errors": rejected,
    }


def load_source_file(path: Path) -> list[dict[str, Any]]:
    if path.suffix.lower() == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else data.get("rows", [])
    import csv
    with open(path, encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))
