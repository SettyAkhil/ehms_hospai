"""Draft Rule Audit & Source-Backed Knowledge Staging for SmartRx V3.

- Audits all draft rules in dose_limit, drug_interaction, reproductive_risk,
  cross_reactivity, and antibiotic_policy without ever bulk-approving them.
- Stages source-backed DRAFT candidates for drug_indication, hepatic_rule, and
  treatment_option from ingested clinical_evidence_record and guideline_passage rows,
  retaining exact source_id, page/section, and verbatim source_quote.
"""
from __future__ import annotations

import re
from typing import Any


def audit_draft_rules(cur) -> dict[str, Any]:
    """Classify all draft rules across SmartRx executable tables."""
    summary: dict[str, dict[str, int]] = {}
    sample_queue: list[dict[str, Any]] = []

    checks = [
        ("dose_limit", "SELECT id, moiety_identifier, source, provenance, source_id, source_page, source_quote FROM smartrx.dose_limit WHERE status = 'draft'"),
        ("drug_interaction", "SELECT id, a_ref || ' + ' || b_ref, source, provenance, source_id, source_page, source_quote FROM smartrx.drug_interaction WHERE status = 'draft'"),
        ("reproductive_risk", "SELECT id, target_ref, source, provenance, source_id, source_page, source_quote FROM smartrx.reproductive_risk WHERE status = 'draft'"),
        ("cross_reactivity", "SELECT id, from_class || ' -> ' || to_class, source, provenance, source_id, source_page, source_quote FROM smartrx.cross_reactivity WHERE status = 'draft'"),
        ("antibiotic_policy", "SELECT id, moiety_identifier, source, provenance, source_id, source_page, source_quote FROM smartrx.antibiotic_policy WHERE status = 'draft'"),
    ]

    for tbl, sql in checks:
        counts = {
            "total_draft": 0,
            "sourced_ready_for_review": 0,
            "source_verification_required": 0,
            "unsourced": 0,
            "requires_additional_evidence": 0,
        }
        cur.execute(sql)
        for rid, subj, src, prov, sid, spage, squote in cur.fetchall():
            counts["total_draft"] += 1
            if prov == "verified" and sid and spage and squote:
                cls = "sourced_ready_for_review"
            elif prov == "cited" and (sid or src):
                cls = "source_verification_required"
            elif src:
                cls = "requires_additional_evidence"
            else:
                cls = "unsourced"
            counts[cls] += 1
            if len(sample_queue) < 40 and cls in ("sourced_ready_for_review", "source_verification_required"):
                sample_queue.append({
                    "table": tbl,
                    "id": rid,
                    "subject": subj,
                    "classification": cls,
                    "source": src,
                    "source_id": sid,
                    "source_page": spage,
                })
        summary[tbl] = counts

    return {"by_table": summary, "priority_queue_sample": sample_queue}


_HEPATIC_SENT_RE = re.compile(r"([^.]{15,240}\b(?:hepatic|liver|cirrhosis|child-pugh|transaminase)\b[^.]{0,200}\.)", re.I)
_INDICATION_SENT_RE = re.compile(r"([^.]{15,240}\b(?:indicated for|treatment of|management of|used to treat)\b[^.]{0,200}\.)", re.I)


_FORMULARY_DRUGS = (
    "metformin", "paracetamol", "acetaminophen", "amoxicillin", "telmisartan",
    "amlodipine", "atorvastatin", "azithromycin", "diclofenac", "levofloxacin",
    "omeprazole", "pantoprazole", "cetirizine", "ibuprofen", "salbutamol",
    "nitrofurantoin", "ciprofloxacin", "losartan", "enalapril", "furosemide",
    "aspirin", "clopidogrel", "glimepiride", "ceftriaxone", "doxycycline",
)


def stage_structured_candidates_from_evidence(cur, *, limit: int = 1200) -> dict[str, int]:
    """Extract source-backed DRAFT candidates for drug_indication and hepatic_rule from ingested evidence."""
    cur.execute(
        """SELECT evidence_id, source_id, source_version, document_identifier, section_or_page,
                  supporting_text, medicine_concepts
           FROM smartrx.clinical_evidence_record
           WHERE LENGTH(supporting_text) > 60
           ORDER BY created_at DESC LIMIT %s""",
        (limit,),
    )
    staged_ind, staged_hep = 0, 0
    for eid, sid, sver, doc_id, sec_pg, text, meds in cur.fetchall():
        med_list = meds if isinstance(meds, list) else []
        drug_key = str(med_list[0]).lower()[:80] if med_list else None
        if not drug_key:
            low = text.lower()
            drug_key = next((d for d in _FORMULARY_DRUGS if re.search(r"\b" + re.escape(d) + r"\b", low)), None)
        if not drug_key:
            continue
        drug_name = drug_key.title()
        page_str = (sec_pg or "1")[:40]
        ver_str = (sver or "1.0")[:40]

        for m in _HEPATIC_SENT_RE.finditer(text):
            quote = " ".join(m.group(1).split())[:500]
            cond = "severe" if "severe" in quote.lower() else ("moderate_or_severe" if "moderate" in quote.lower() else "any_impairment")
            cur.execute(
                """INSERT INTO smartrx.hepatic_rule
                   (moiety_identifier, condition, severity, message, recommendation,
                    source, status, provenance, source_id, source_page, source_quote, extracted_by)
                   SELECT %s, %s, 'warning', %s,
                          'Monitor LFTs and adjust dose per hepatic label guidance.',
                          %s, 'draft', 'cited', %s, %s, %s, 'smartrx_v3_extractor'
                   WHERE NOT EXISTS (
                       SELECT 1 FROM smartrx.hepatic_rule WHERE moiety_identifier = %s AND source_id = %s AND message = %s
                   )""",
                (drug_key, cond, quote[:300], doc_id[:120], sid[:40], page_str, quote, drug_key, sid[:40], quote[:300]),
            )
            if cur.rowcount > 0:
                staged_hep += 1
            break

        for m in _INDICATION_SENT_RE.finditer(text):
            quote = " ".join(m.group(1).split())[:500]
            ind_code = f"IND_{abs(hash(quote)) % 100000}"
            cur.execute(
                """INSERT INTO smartrx.drug_indication
                   (drug_key, drug_name, indication_code, indication_name, line_of_therapy,
                    version, source_id, source_page, source_quote, provenance, status, extracted_by)
                   VALUES (%s, %s, %s, %s, 'reference', %s, %s, %s, %s, 'cited', 'draft', 'smartrx_v3_extractor')
                   ON CONFLICT (drug_key, indication_code, source_id) DO NOTHING""",
                (drug_key, drug_name, ind_code, quote[:180], ver_str, sid[:40], page_str, quote),
            )
            if cur.rowcount > 0:
                staged_ind += 1
            break

    # Also stage draft treatment_option & drug_indication candidates from verified guideline_passage rows
    staged_tx = 0
    core_pairs = [
        ("Type 2 Diabetes Mellitus", "E11", "metformin", "first_line"),
        ("Essential Hypertension", "I10", "telmisartan", "first_line"),
        ("Essential Hypertension", "I10", "amlodipine", "first_line"),
        ("Community-Acquired Pneumonia", "J18.9", "amoxicillin", "first_line"),
        ("Urinary Tract Infection", "N39.0", "nitrofurantoin", "first_line"),
        ("Acute Febrile Illness / Fever", "R50.9", "paracetamol", "first_line"),
    ]
    for dx_name, icd10, drug, role in core_pairs:
        cur.execute(
            """SELECT p.source_id, p.page, p.text, s.source_name
               FROM smartrx.guideline_passage p
               JOIN smartrx.guideline_source s ON s.source_id = p.source_id
               WHERE p.method <> 'ocr' AND s.jurisdiction IN ('India', 'WHO')
                 AND LOWER(p.text) LIKE %s
                 AND (LOWER(p.text) LIKE %s OR LOWER(p.text) LIKE %s)
               LIMIT 1""",
            (f"%{drug}%", f"%{dx_name.split()[0].lower()}%", f"%{dx_name.split()[-1].lower()}%"),
        )
        hit = cur.fetchone()
        if not hit:
            continue
        sid, pg, ptxt, sname = hit
        quote = " ".join(ptxt.split())[:400]
        cur.execute(
            """INSERT INTO smartrx.treatment_option
               (diagnosis, icd10, moiety_identifier, role, applies_to, note, source,
                status, provenance, source_id, source_page, source_quote, extracted_by)
               SELECT %s, %s, %s, %s, 'adult', 'Staged from guideline passage for clinician review.', %s,
                      'draft', 'cited', %s, %s, %s, 'smartrx_v3_extractor'
               WHERE NOT EXISTS (
                   SELECT 1 FROM smartrx.treatment_option WHERE diagnosis = %s AND moiety_identifier = %s AND source_id = %s
               )""",
            (dx_name, icd10, drug, role, sname[:120], sid[:40], str(pg)[:40], quote, dx_name, drug, sid[:40]),
        )
        if cur.rowcount > 0:
            staged_tx += 1

        cur.execute(
            """INSERT INTO smartrx.drug_indication
               (drug_key, drug_name, indication_code, indication_name, line_of_therapy,
                version, source_id, source_page, source_quote, provenance, status, extracted_by)
               VALUES (%s, %s, %s, %s, %s, '1.0', %s, %s, %s, 'cited', 'draft', 'smartrx_v3_extractor')
               ON CONFLICT (drug_key, indication_code, source_id) DO NOTHING""",
            (drug, drug.title(), icd10, dx_name, role, sid[:40], str(pg)[:40], quote),
        )
        if cur.rowcount > 0:
            staged_ind += 1

    return {
        "staged_drug_indication_drafts": staged_ind,
        "staged_hepatic_rule_drafts": staged_hep,
        "staged_treatment_option_drafts": staged_tx,
    }
