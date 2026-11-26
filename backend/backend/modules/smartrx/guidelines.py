"""Read access to the indexed guideline library: find passages, list sources, read a page.

Snippets mark matches with [[ ]] (never HTML), so a screen can highlight them without ever receiving markup from a document.
"""
import re

from . import quotes

_JURISDICTION_ORDER = "CASE s.jurisdiction WHEN 'India' THEN 0 WHEN 'WHO' THEN 1 WHEN 'International' THEN 2 WHEN 'US' THEN 3 ELSE 4 END"
MAX_QUERY = 200
MAX_PAGE_CHARS = 30000


def _clean_query(query):
    q = (query or "").strip()[:MAX_QUERY]
    return q if re.search(r"[A-Za-z0-9]", q) else ""


def search(cur, query, jurisdictions=None, sources=None, exclude_ocr=False, limit=10):
    """Passages matching `query`, Indian sources first. websearch syntax: "quoted phrase", or, -excluded."""
    q = _clean_query(query)
    if not q:
        return []
    limit = max(1, min(int(limit), 50))
    cur.execute(f"""
        SELECT p.source_id, s.source_name, s.jurisdiction, p.page, p.method, d.hash_matches_log,
               ts_headline('english', p.text, websearch_to_tsquery('english', %(q)s),
                           'StartSel=[[, StopSel=]], MaxFragments=2, MaxWords=40, MinWords=12, FragmentDelimiter= ... '),
               ts_rank_cd(p.tsv, websearch_to_tsquery('english', %(q)s)) AS rank
        FROM smartrx.guideline_passage p
        JOIN smartrx.guideline_source s ON s.source_id = p.source_id
        JOIN smartrx.guideline_document d ON d.source_id = p.source_id
        WHERE p.tsv @@ websearch_to_tsquery('english', %(q)s)
          AND (%(j)s::text[] IS NULL OR s.jurisdiction = ANY(%(j)s))
          AND (%(s)s::text[] IS NULL OR p.source_id = ANY(%(s)s))
          AND (NOT %(x)s OR p.method <> 'ocr')
        ORDER BY {_JURISDICTION_ORDER}, rank DESC, p.source_id, p.page
        LIMIT %(n)s""", {"q": q, "j": jurisdictions, "s": sources, "x": exclude_ocr, "n": limit})
    return [{"source_id": sid, "source_name": name, "jurisdiction": jur, "page": page, "method": method,
             "verifiable": method in quotes.VERIFIABLE_METHODS and hash_ok is not False,
             "snippet": " ".join((snippet or "").split()), "rank": round(float(rank), 4)}
            for sid, name, jur, page, method, hash_ok, snippet, rank in cur.fetchall()]


def list_sources(cur, q=None, jurisdiction=None, limit=300):
    """Indexed guideline documents with how trustworthy their text is for citation."""
    like = f"%{(q or '').strip()[:80]}%" if (q or "").strip() else None
    cur.execute(f"""
        SELECT s.source_id, s.source_name, s.publisher, s.jurisdiction, s.version_or_date, d.pages, d.text_pages, d.ocr_pages, d.empty_pages,
               d.hash_matches_log, d.status
        FROM smartrx.guideline_source s JOIN smartrx.guideline_document d ON d.source_id = s.source_id
        WHERE (%(like)s::text IS NULL OR s.source_name ILIKE %(like)s OR s.publisher ILIKE %(like)s OR s.source_id ILIKE %(like)s)
          AND (%(j)s::text IS NULL OR s.jurisdiction = %(j)s)
          AND d.status <> 'error'
        ORDER BY {_JURISDICTION_ORDER}, s.source_id LIMIT %(n)s""", {"like": like, "j": jurisdiction, "n": max(1, min(int(limit), 500))})
    cols = ("source_id", "source_name", "publisher", "jurisdiction", "version", "pages", "text_pages", "ocr_pages", "empty_pages", "hash_matches_log", "status")
    out = []
    for row in cur.fetchall():
        item = dict(zip(cols, row))
        item["citable"] = item["hash_matches_log"] is not False and item["text_pages"] > 0
        out.append(item)
    return out


def get_passage(cur, source_id, page):
    """The full indexed text of one page, so a reviewer reads the source rather than a snippet."""
    cur.execute("""SELECT p.source_id, s.source_name, s.jurisdiction, p.page, p.method, p.text, d.hash_matches_log
                   FROM smartrx.guideline_passage p JOIN smartrx.guideline_source s ON s.source_id = p.source_id
                   JOIN smartrx.guideline_document d ON d.source_id = p.source_id
                   WHERE p.source_id = %s AND p.page = %s""", (str(source_id)[:40], str(page)[:60]))
    r = cur.fetchone()
    if not r:
        return None
    sid, name, jur, pg, method, text, hash_ok = r
    return {"source_id": sid, "source_name": name, "jurisdiction": jur, "page": pg, "method": method,
            "verifiable": method in quotes.VERIFIABLE_METHODS and hash_ok is not False,
            "text": text[:MAX_PAGE_CHARS], "truncated": len(text) > MAX_PAGE_CHARS}


def drug_mentions(cur, kb, diagnosis, sources=None, limit_pages=12, limit=30):
    """Reviewer aid: medicines named in the same sentence as the diagnosis in Indian guideline pages.

    These are candidates to read and cite, never a recommendation: only a cited, two-person-approved treatment option reaches a prescriber.
    """
    words = [w for w in re.findall(r"[a-z0-9]+", (diagnosis or "").lower()) if len(w) >= 3]
    if not words:
        return []
    pages = search(cur, " ".join(words), ["India"], sources, True, limit_pages)
    names = {n: m for n, m in kb.name_to_moiety.items() if len(n) >= 5 and n.isascii()}
    if not names:
        return []
    pattern = re.compile(r"\b(" + "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True)) + r")\b", re.I)
    out, seen = [], set()
    for hit in pages:
        page = get_passage(cur, hit["source_id"], hit["page"])
        if not page or not page["verifiable"]:
            continue
        for sentence in re.split(r"(?<=[.;:])\s+|\n{2,}", page["text"]):
            flat = " ".join(sentence.split())
            if not (20 <= len(flat) <= 500) or not all(w in flat.lower() for w in words):
                continue
            for m in pattern.finditer(flat):
                moiety = names[m.group(1).lower()]
                key = (moiety, hit["source_id"], hit["page"])
                if key in seen:
                    continue
                seen.add(key)
                out.append({"drug": kb.moiety_label(moiety), "source_id": hit["source_id"], "source_name": hit["source_name"],
                            "page": hit["page"], "sentence": flat})
                if len(out) >= limit:
                    return out
    return out
