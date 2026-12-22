"""Multi-source medical knowledge ingestion adapters & staging pipeline for SmartRx V3.

Workflow:
  Retrieve -> Validate -> Parse -> Normalise -> Deduplicate -> Persist ->
  Map medical concepts -> Index -> Stage for clinical review (always DRAFT).

Mandatory safeguards:
- Source licensing registry maintained; never scrapes proprietary databases without authorisation.
- Never sends patient records or PII to public medical knowledge APIs.
- US product labels (DailyMed/openFDA) are tagged jurisdiction='US' and never auto-treated as Indian approvals.
- Extracted clinical rules always remain DRAFT (Layer A reference) until reviewed and approved by an authorised clinician.
- When an external source is unavailable, the last approved valid knowledge version is preserved.
"""
from __future__ import annotations

import hashlib
import json
import logging
import re
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any

import requests

logger = logging.getLogger(__name__)

DEFAULT_SOURCES: tuple[dict[str, Any], ...] = (
    {
        "source_id": "SRC_RXNORM",
        "source_name": "NLM RxNorm / RxNav",
        "adapter_type": "rxnorm",
        "jurisdiction": "International",
        "license_type": "NLM Public API (UMLS/RxNorm)",
        "commercial_use_permitted": True,
        "api_endpoint": "https://rxnav.nlm.nih.gov/REST",
    },
    {
        "source_id": "SRC_DAILYMED",
        "source_name": "NLM DailyMed Structured Product Labels",
        "adapter_type": "dailymed",
        "jurisdiction": "US",
        "license_type": "US Government Public Domain",
        "commercial_use_permitted": True,
        "api_endpoint": "https://dailymed.nlm.nih.gov/dailymed/services/v2",
    },
    {
        "source_id": "SRC_OPENFDA",
        "source_name": "openFDA Drug Labeling API",
        "adapter_type": "openfda",
        "jurisdiction": "US",
        "license_type": "US Government Public Domain (CC0)",
        "commercial_use_permitted": True,
        "api_endpoint": "https://api.fda.gov/drug/label.json",
    },
    {
        "source_id": "SRC_ICMR",
        "source_name": "ICMR Treatment & Antimicrobial Guidelines",
        "adapter_type": "icmr",
        "jurisdiction": "India",
        "license_type": "Government of India / ICMR Authorised",
        "commercial_use_permitted": True,
        "api_endpoint": "https://www.icmr.gov.in/guidelines",
    },
    {
        "source_id": "SRC_WHO_AWARE",
        "source_name": "WHO AWaRe & Essential Medicines Guidance",
        "adapter_type": "who",
        "jurisdiction": "WHO",
        "license_type": "WHO CC BY-NC-SA / Official Guidance",
        "commercial_use_permitted": False,
        "api_endpoint": "https://www.who.int/",
    },
    {
        "source_id": "SRC_NICE",
        "source_name": "NICE Clinical Guidelines",
        "adapter_type": "nice",
        "jurisdiction": "International",
        "license_type": "NICE Open Content / Permitted Local Cache",
        "commercial_use_permitted": False,
        "api_endpoint": "https://www.nice.org.uk/guidance",
    },
    {
        "source_id": "SRC_PUBMED",
        "source_name": "NCBI PubMed E-Utilities",
        "adapter_type": "pubmed",
        "jurisdiction": "International",
        "license_type": "NCBI Public API (Abstracts/Metadata)",
        "commercial_use_permitted": True,
        "api_endpoint": "https://eutils.ncbi.nlm.nih.gov/entrez/eutils",
    },
    {
        "source_id": "SRC_HOSPITAL_PROTOCOL",
        "source_name": "Hospital Protocols & Antibiotic Policy",
        "adapter_type": "hospital_protocol",
        "jurisdiction": "India",
        "license_type": "Hospital Internal Authorised",
        "commercial_use_permitted": True,
        "api_endpoint": None,
    },
    {
        "source_id": "SRC_SMARTRX_DATASET",
        "source_name": "HospAI SmartRx Curated Datasets (NLEM, MEDI, CDCI)",
        "adapter_type": "smartrx_dataset",
        "jurisdiction": "India",
        "license_type": "Curated Local Dataset",
        "commercial_use_permitted": True,
        "api_endpoint": None,
    },
)

_PII_TERMS = re.compile(r"\b(uhid|mrn|aadhaar|patient|phone|mobile|email|dob|address)\b", re.I)


def sanitize_outbound_concept(concept: str) -> str:
    """Ensure only non-identifying medical concepts are ever sent to external public APIs."""
    cleaned = " ".join(re.findall(r"[A-Za-z0-9\-\+\s]+", (concept or "").strip()))
    cleaned = _PII_TERMS.sub("", cleaned).strip()
    return cleaned[:100]


def ensure_default_sources(cur) -> None:
    for src in DEFAULT_SOURCES:
        cur.execute(
            """INSERT INTO smartrx.knowledge_source_registry
               (source_id, source_name, adapter_type, jurisdiction, license_type, commercial_use_permitted, api_endpoint)
               VALUES (%s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (source_id) DO NOTHING""",
            (
                src["source_id"],
                src["source_name"],
                src["adapter_type"],
                src["jurisdiction"],
                src["license_type"],
                src["commercial_use_permitted"],
                src["api_endpoint"],
            ),
        )


def list_sources_status(cur) -> list[dict[str, Any]]:
    ensure_default_sources(cur)
    cur.execute(
        """SELECT source_id, source_name, adapter_type, jurisdiction, license_type,
                  commercial_use_permitted, current_version, last_synced_at,
                  last_sync_status, last_sync_error, enabled
           FROM smartrx.knowledge_source_registry
           ORDER BY CASE jurisdiction WHEN 'India' THEN 0 WHEN 'WHO' THEN 1 WHEN 'International' THEN 2 ELSE 3 END, source_id"""
    )
    cols = (
        "source_id", "source_name", "adapter_type", "jurisdiction", "license_type",
        "commercial_use_permitted", "current_version", "last_synced_at",
        "last_sync_status", "last_sync_error", "enabled",
    )
    out = []
    for row in cur.fetchall():
        d = dict(zip(cols, row))
        if d.get("last_synced_at"):
            d["last_synced_at"] = d["last_synced_at"].isoformat()
        out.append(d)
    return out


def _http_get_json(url: str, timeout: float = 6.0) -> dict[str, Any] | None:
    resp = requests.get(url, headers={"User-Agent": "HospAI-SmartRx/3.0"}, timeout=timeout)
    if resp.status_code != 200:
        return None
    return resp.json()


def fetch_rxnorm_concept(drug_name: str, *, timeout: float = 5.0) -> dict[str, Any] | None:
    """Query NLM RxNav for canonical RxCUI, properties, and related ingredients (never discontinued interaction API)."""
    concept = sanitize_outbound_concept(drug_name)
    if not concept:
        return None
    q = urllib.parse.quote(concept)
    try:
        data = _http_get_json(f"https://rxnav.nlm.nih.gov/REST/rxcui.json?name={q}&search=1", timeout=timeout)
        ids = (data or {}).get("idGroup", {}).get("rxnormId") or []
        if not ids:
            return None
        rxcui = str(ids[0])
        props = _http_get_json(f"https://rxnav.nlm.nih.gov/REST/rxcui/{rxcui}/properties.json", timeout=timeout) or {}
        rel = _http_get_json(f"https://rxnav.nlm.nih.gov/REST/rxcui/{rxcui}/related.json?tty=IN+PIN+BN", timeout=timeout) or {}
        synonyms: list[str] = []
        for grp in (rel.get("relatedGroup", {}).get("conceptGroup") or []):
            for cp in (grp.get("conceptProperties") or [])[:10]:
                if cp.get("name"):
                    synonyms.append(cp["name"])
        return {
            "source_id": "SRC_RXNORM",
            "rxcui": rxcui,
            "properties": props.get("properties") or {},
            "synonyms": sorted(set(synonyms)),
            "jurisdiction": "International",
        }
    except Exception as exc:
        logger.info("RxNav lookup unavailable for %s: %s", concept, exc)
        return None


def fetch_dailymed_label(drug_name: str, *, timeout: float = 6.0) -> dict[str, Any] | None:
    """Query NLM DailyMed SPL v2 API for product label metadata and XML sections (US jurisdiction, staged draft)."""
    concept = sanitize_outbound_concept(drug_name)
    if not concept:
        return None
    q = urllib.parse.quote(concept)
    try:
        data = _http_get_json(f"https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name={q}&pagesize=1", timeout=timeout)
        spls = (data or {}).get("data") or []
        if not spls:
            return None
        spl = spls[0]
        setid = spl.get("setid")
        sections: dict[str, str] = {}
        if setid:
            xml_resp = requests.get(
                f"https://dailymed.nlm.nih.gov/dailymed/services/v2/spls/{setid}.xml",
                headers={"User-Agent": "HospAI-SmartRx/3.0"},
                timeout=timeout,
            )
            if xml_resp.status_code == 200:
                try:
                    root = ET.fromstring(xml_resp.text)
                    for sec in root.iter():
                        if sec.tag.endswith("section"):
                            title_el = next((c for c in sec if c.tag.endswith("title")), None)
                            txt = " ".join(" ".join(sec.itertext()).split())
                            t_str = " ".join((title_el.text or "").split()).lower() if title_el is not None else ""
                            if t_str and len(txt) > 40:
                                for key in ("indications", "dosage", "contraindications", "warnings", "interactions", "adverse", "pregnancy", "renal", "hepatic"):
                                    if key in t_str and key not in sections:
                                        sections[key] = txt[:1200]
                except ET.ParseError:
                    pass
        return {
            "source_id": "SRC_DAILYMED",
            "jurisdiction": "US",
            "set_id": setid,
            "title": spl.get("title"),
            "version": str(spl.get("spl_version") or spl.get("published_date") or "unversioned"),
            "sections": sections,
            "approval_status": "draft",
        }
    except Exception as exc:
        logger.info("DailyMed lookup unavailable for %s: %s", concept, exc)
        return None


def fetch_openfda_label(drug_name: str, *, timeout: float = 6.0) -> dict[str, Any] | None:
    """Query openFDA drug label API for non-identifying drug concept. Tagged jurisdiction='US', staged as draft."""
    concept = sanitize_outbound_concept(drug_name)
    if not concept:
        return None
    q = urllib.parse.quote(f'openfda.generic_name:"{concept}"')
    try:
        data = _http_get_json(f"https://api.fda.gov/drug/label.json?search={q}&limit=1", timeout=timeout)
        results = (data or {}).get("results") or []
        if not results:
            return None
        lbl = results[0]
        return {
            "source_id": "SRC_OPENFDA",
            "jurisdiction": "US",
            "set_id": lbl.get("set_id") or lbl.get("id"),
            "version": str(lbl.get("effective_time") or "unversioned"),
            "indications": (lbl.get("indications_and_usage") or [""])[0][:1200],
            "dosage": (lbl.get("dosage_and_administration") or [""])[0][:1200],
            "contraindications": (lbl.get("contraindications") or [""])[0][:1200],
            "warnings": (lbl.get("warnings_and_cautions") or lbl.get("warnings") or [""])[0][:1200],
            "interactions": (lbl.get("drug_interactions") or [""])[0][:1200],
            "adverse_reactions": (lbl.get("adverse_reactions") or [""])[0][:1200],
            "pregnancy": (lbl.get("pregnancy") or lbl.get("use_in_specific_populations") or [""])[0][:1200],
            "approval_status": "draft",
        }
    except Exception as exc:
        logger.info("openFDA lookup unavailable for %s: %s", concept, exc)
        return None


def fetch_pubmed_evidence(query_concept: str, *, limit: int = 3, timeout: float = 6.0) -> list[dict[str, Any]]:
    """Query NCBI PubMed E-Utilities for research abstracts/metadata (never converted to approved rules)."""
    concept = sanitize_outbound_concept(query_concept)
    if not concept:
        return []
    q = urllib.parse.quote(concept)
    try:
        search = _http_get_json(
            f"https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term={q}&retmax={limit}&retmode=json",
            timeout=timeout,
        )
        pmids = (search or {}).get("esearchresult", {}).get("idlist") or []
        if not pmids:
            return []
        summary = _http_get_json(
            f"https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id={','.join(pmids)}&retmode=json",
            timeout=timeout,
        ) or {}
        res_map = summary.get("result") or {}
        out: list[dict[str, Any]] = []
        for pmid in pmids:
            item = res_map.get(str(pmid))
            if not isinstance(item, dict):
                continue
            pubtypes = [pt.lower() for pt in (item.get("pubtype") or [])]
            if any("practice guideline" in p or "guideline" in p for p in pubtypes):
                ev_type = "guideline"
            elif any("systematic review" in p or "meta-analysis" in p for p in pubtypes):
                ev_type = "systematic_review"
            elif any("randomized" in p or "clinical trial" in p for p in pubtypes):
                ev_type = "rct"
            else:
                ev_type = "observational"
            out.append({
                "source_id": "SRC_PUBMED",
                "pmid": str(pmid),
                "title": item.get("title") or "",
                "pubdate": item.get("pubdate") or "unversioned",
                "journal": item.get("fulljournalname") or item.get("source") or "",
                "evidence_type": ev_type,
                "jurisdiction": "International",
            })
        return out
    except Exception as exc:
        logger.info("PubMed lookup unavailable for %s: %s", concept, exc)
        return []


def stage_evidence_record(
    cur,
    *,
    source_id: str,
    source_version: str,
    document_identifier: str,
    supporting_text: str,
    medicine_concepts: list[str] | None = None,
    disease_concepts: list[str] | None = None,
    section_or_page: str | None = None,
    applicable_population: str = "all",
    applicability_conditions: dict[str, Any] | None = None,
    exclusion_conditions: dict[str, Any] | None = None,
    evidence_type: str = "guideline",
    jurisdiction: str = "India",
) -> str:
    """Stage a new Layer A reference evidence passage as DRAFT. Never auto-activates clinical rules."""
    raw_key = f"{source_id}:{source_version}:{document_identifier}:{section_or_page or ''}:{supporting_text[:120]}"
    evidence_id = "ev_" + hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:20]
    cur.execute(
        """INSERT INTO smartrx.clinical_evidence_record
           (evidence_id, source_id, source_version, document_identifier, section_or_page,
            supporting_text, medicine_concepts, disease_concepts, applicable_population,
            applicability_conditions, exclusion_conditions, evidence_type, approval_status,
            jurisdiction, knowledge_layer)
           VALUES (%s, %s, %s, %s, %s, %s, %s::jsonb, %s::jsonb, %s, %s::jsonb, %s::jsonb, %s, 'draft', %s, 'reference')
           ON CONFLICT (evidence_id) DO NOTHING""",
        (
            evidence_id,
            source_id[:64],
            (source_version or "1.0")[:64],
            document_identifier,
            section_or_page[:80] if section_or_page else None,
            supporting_text,
            json.dumps(medicine_concepts or []),
            json.dumps(disease_concepts or []),
            applicable_population,
            json.dumps(applicability_conditions or {}),
            json.dumps(exclusion_conditions or {}),
            evidence_type,
            jurisdiction,
        ),
    )
    return evidence_id


def stage_hospital_protocol(
    cur,
    *,
    title: str,
    version: str,
    supporting_text: str,
    medicine_concepts: list[str] | None = None,
    disease_concepts: list[str] | None = None,
    population: str = "all",
) -> str:
    """Stage an authorised hospital protocol / formulary / antibiotic policy passage as DRAFT."""
    return stage_evidence_record(
        cur,
        source_id="SRC_HOSPITAL_PROTOCOL",
        source_version=version,
        document_identifier=title[:180],
        supporting_text=supporting_text,
        medicine_concepts=medicine_concepts,
        disease_concepts=disease_concepts,
        applicable_population=population,
        evidence_type="hospital_protocol",
        jurisdiction="India",
    )


def _sync_local_guideline_jurisdiction(cur, source_id: str, jurisdiction_filter: str, *, limit: int = 2000, offset: int = 0) -> int:
    """Index existing verified guideline passages from smartrx.guideline_passage into clinical_evidence_record (draft)."""
    cur.execute(
        """SELECT p.source_id, s.source_name, s.version_or_date, p.page, p.text, s.jurisdiction
           FROM smartrx.guideline_passage p
           JOIN smartrx.guideline_source s ON s.source_id = p.source_id
           WHERE s.jurisdiction = %s AND p.method <> 'ocr' AND LENGTH(p.text) > 80
           ORDER BY p.source_id, p.page
           LIMIT %s OFFSET %s""",
        (jurisdiction_filter, limit, offset),
    )
    staged = 0
    for sid, sname, ver, pg, txt, jur in cur.fetchall():
        stage_evidence_record(
            cur,
            source_id=source_id,
            source_version=ver or "unversioned",
            document_identifier=f"{sid}:{sname[:80]}",
            section_or_page=f"p.{pg}",
            supporting_text=" ".join(txt.split())[:1200],
            evidence_type="guideline",
            jurisdiction=jur or jurisdiction_filter,
        )
        staged += 1
    return staged


def sync_source(cur, source_id: str, *, concepts: list[str] | None = None) -> dict[str, Any]:
    """Synchronize a registered source. Stages updates as DRAFT; preserves approved knowledge on failure."""
    ensure_default_sources(cur)
    cur.execute("SELECT adapter_type, jurisdiction, enabled FROM smartrx.knowledge_source_registry WHERE source_id = %s", (source_id,))
    row = cur.fetchone()
    if not row:
        return {"source_id": source_id, "status": "not_found", "staged": 0}
    adapter_type, jurisdiction, enabled = row
    if not enabled:
        return {"source_id": source_id, "status": "disabled", "staged": 0}

    now = datetime.now(timezone.utc)
    staged = 0
    errors: list[str] = []
    concepts = concepts or ["metformin", "paracetamol", "amoxicillin"]

    if adapter_type == "rxnorm":
        for c in concepts[:10]:
            rx = fetch_rxnorm_concept(c)
            if rx:
                cid = f"RXNORM:{rx['rxcui']}"
                cur.execute(
                    """INSERT INTO smartrx.clinical_terminology_concept
                       (concept_id, concept_type, canonical_name, rxnorm_cui)
                       VALUES (%s, 'medicine', %s, %s)
                       ON CONFLICT (concept_id) DO NOTHING""",
                    (cid, (rx["properties"].get("name") or c)[:120], rx["rxcui"]),
                )
                for syn in rx.get("synonyms", [])[:10]:
                    cur.execute(
                        """INSERT INTO smartrx.clinical_terminology_synonym
                           (concept_id, synonym, synonym_norm, synonym_type, source_id)
                           VALUES (%s, %s, %s, 'synonym', %s)
                           ON CONFLICT (concept_id, synonym_norm) DO NOTHING""",
                        (cid, syn[:120], syn.lower().strip(), source_id),
                    )
                staged += 1
            else:
                errors.append(f"RxNorm unavailable for {sanitize_outbound_concept(c)}")

    elif adapter_type == "dailymed":
        for c in concepts[:5]:
            dm = fetch_dailymed_label(c)
            if dm and dm.get("sections"):
                for sec_name, sec_txt in dm["sections"].items():
                    stage_evidence_record(
                        cur,
                        source_id=source_id,
                        source_version=dm["version"],
                        document_identifier=f"DailyMed:{c}:{dm.get('set_id') or ''}",
                        section_or_page=sec_name,
                        supporting_text=sec_txt,
                        medicine_concepts=[c.lower()],
                        evidence_type="drug_label",
                        jurisdiction="US",
                    )
                    staged += 1
            else:
                errors.append(f"DailyMed unavailable for {sanitize_outbound_concept(c)}")

    elif adapter_type == "openfda":
        for c in concepts[:10]:
            lbl = fetch_openfda_label(c)
            if lbl:
                for sec_name in ("indications", "dosage", "contraindications", "warnings", "interactions", "adverse_reactions", "pregnancy"):
                    if lbl.get(sec_name):
                        stage_evidence_record(
                            cur,
                            source_id=source_id,
                            source_version=lbl["version"],
                            document_identifier=f"openFDA:{c}:{lbl.get('set_id') or ''}",
                            section_or_page=sec_name,
                            supporting_text=lbl[sec_name],
                            medicine_concepts=[c.lower()],
                            evidence_type="drug_label",
                            jurisdiction="US",
                        )
                        staged += 1
            else:
                errors.append(f"No openFDA label retrieved for {sanitize_outbound_concept(c)}")

    elif adapter_type == "pubmed":
        for c in concepts[:5]:
            articles = fetch_pubmed_evidence(c, limit=2)
            if articles:
                for art in articles:
                    stage_evidence_record(
                        cur,
                        source_id=source_id,
                        source_version=art["pubdate"],
                        document_identifier=f"PMID:{art['pmid']} {art['journal']}"[:180],
                        supporting_text=art["title"],
                        medicine_concepts=[c.lower()],
                        evidence_type=art["evidence_type"],
                        jurisdiction="International",
                    )
                    staged += 1
            else:
                errors.append(f"PubMed unavailable for {sanitize_outbound_concept(c)}")

    elif adapter_type in ("icmr", "who", "nice"):
        jur_map = {"icmr": "India", "who": "WHO", "nice": "International"}
        staged = _sync_local_guideline_jurisdiction(cur, source_id, jur_map[adapter_type])

    elif adapter_type == "smartrx_dataset":
        from .knowledge_service import _ensure_reference_indexes

        refs = _ensure_reference_indexes()
        cur.execute(
            """UPDATE smartrx.knowledge_source_registry
               SET current_version = %s, last_synced_at = %s, last_sync_status = 'ok', last_sync_error = NULL, updated_at = NOW()
               WHERE source_id = %s""",
            (f"medi:{len(refs['medi'])}_nlem:{len(refs['nlem'])}", now, source_id),
        )
        return {"source_id": source_id, "status": "ok", "staged": 0, "indexed_medi": len(refs["medi"]), "indexed_nlem": len(refs["nlem"])}

    status = "ok" if not errors else ("partial" if staged > 0 else "unavailable")
    cur.execute(
        """UPDATE smartrx.knowledge_source_registry
           SET last_synced_at = %s, last_sync_status = %s, last_sync_error = %s, updated_at = NOW()
           WHERE source_id = %s""",
        (now, status, "; ".join(errors)[:500] if errors else None, source_id),
    )
    return {"source_id": source_id, "status": status, "staged": staged, "errors": errors}
