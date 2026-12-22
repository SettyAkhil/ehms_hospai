"""Stage 4: Full-context PostgreSQL full-text retrieval over guideline passages.

pgvector is not installed on this PostgreSQL instance; exact structured rule matching stays
the authority for safety alerts, and PostgreSQL full-text search retrieves supporting passages
with source_id, source_version, status, and applicability metadata.
"""
from __future__ import annotations

import re
from typing import Any


def build_context_query(
    *,
    diagnosis: str = "",
    conditions: list[str] | None = None,
    symptoms: list[str] | None = None,
    medicines: list[str] | None = None,
    patient: dict[str, Any] | None = None,
) -> str:
    patient = patient or {}
    parts: list[str] = []
    if diagnosis.strip():
        parts.append(diagnosis.strip())
    parts.extend(c.strip() for c in (conditions or []) if c and c.strip())
    parts.extend(s.strip() for s in (symptoms or []) if s and s.strip())
    parts.extend(m.strip() for m in (medicines or []) if m and m.strip())
    if patient.get("pregnant"):
        parts.append("pregnancy")
    if patient.get("lactating"):
        parts.append("breastfeeding lactation")
    if patient.get("creatinine_mg_dl") is not None or patient.get("egfr") is not None:
        parts.append("renal kidney")
    if patient.get("liver_disease") and patient.get("liver_disease") != "none":
        parts.append("hepatic liver")
    if patient.get("age") is not None:
        try:
            age = float(patient["age"])
            if age < 18:
                parts.append("paediatric child")
            elif age >= 65:
                parts.append("elderly older")
        except (TypeError, ValueError):
            pass
    return " ".join(parts).strip()


_CITATION = re.compile(r"\b\d{4};\s?\d+[:(]|\bet al\b|\bdoi\b|\bJ Am\b|\bLancet\b|\bBMJ\b", re.I)


def _looks_like_references(text: str) -> bool:
    """A bibliography page matches every clinical word and says nothing: not usable as support for a statement."""
    return len(_CITATION.findall(text)) >= 2


def retrieve_passages(
    cur,
    *,
    diagnosis: str = "",
    medicines: list[str] | None = None,
    conditions: list[str] | None = None,
    patient: dict[str, Any] | None = None,
    limit: int = 10,
) -> dict[str, Any]:
    """Guideline passages for this case, from the indexed guideline library (smartrx.guideline_passage, searched by `guidelines.search`).

    One search for the diagnosis with the patient's circumstances, and one per medicine together with the diagnosis. Only passages whose
    text is reliable enough to quote (`verifiable`) are used. Each carries the source name and version so a citation can say what it
    rests on. pgvector is not installed here: this is full-text search, and exact structured rules stay the authority for safety."""
    from . import guidelines

    queries: list[tuple[str, str | None]] = []
    context_query = build_context_query(diagnosis=diagnosis, conditions=conditions, patient=patient)
    if context_query:
        queries.append((context_query, None))
    for medicine in (medicines or [])[:8]:
        base = " ".join(w for w in str(medicine).split() if w)[:60]
        if base:
            queries.append((f"{base} {diagnosis}".strip(), base))
    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    versions: dict[str, str] = {}
    for query, medicine in queries:
        try:
            rows = guidelines.search(cur, query, limit=4)
        except Exception:
            try:
                cur.connection.rollback()
            except Exception:
                pass
            continue
        for row in rows:
            key = (row["source_id"], str(row["page"]))
            if key in seen or not row.get("verifiable") or not row.get("snippet") or _looks_like_references(row["snippet"]):
                continue
            seen.add(key)
            if row["source_id"] not in versions:
                try:
                    cur.execute("SELECT COALESCE(NULLIF(version_or_date, ''), 'unversioned') FROM smartrx.guideline_source WHERE source_id = %s", (row["source_id"],))
                    got = cur.fetchone()
                    versions[row["source_id"]] = got[0] if got else "unversioned"
                except Exception:
                    versions[row["source_id"]] = "unversioned"
            items.append({
                "evidence_id": f"passage:{row['source_id']}:{row['page']}",
                "source_id": row["source_id"],
                "source_name": row["source_name"],
                "source_version": versions[row["source_id"]],
                "source_page": row["page"],
                "passage_text": row["snippet"].replace("[[", "").replace("]]", "")[:600],
                "medicine": medicine,
                "match": row.get("match", "all_terms"),
                "status": "reference_passage",
            })
            if len(items) >= limit:
                return {"vector_search_available": False, "method": "postgres_fts", "items": items}
    return {"vector_search_available": False, "method": "postgres_fts", "items": items}
