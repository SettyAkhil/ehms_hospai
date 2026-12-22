"""Resumable batch embedding worker for SmartRx V3 pgvector corpus.

Processes all eligible unvectorised rows in ``smartrx.clinical_evidence_record``
and ``smartrx.guideline_passage`` in small committed batches so interruptions
resume cleanly without duplicating embeddings.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
from pathlib import Path

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
PROJECT_DIR = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

load_dotenv(PROJECT_DIR / ".env", override=False)

from utils.embeddings import generate_embeddings_batch  # noqa: E402


# A shared CPU-only Ollama can take far longer than the request-time default when the machine is busy.
EMBED_TIMEOUT_SECONDS = 180
MAX_FAILED_BATCHES = 5       # consecutive; one slow or failed batch must not end a multi-hour run


def _give_up(consecutive: int) -> bool:
    if consecutive >= MAX_FAILED_BATCHES:
        return True
    time.sleep(min(60, 5 * consecutive))
    return False


def _connect():
    import psycopg2
    db_url = os.getenv("DATABASE_URL", "").strip()
    if db_url:
        try:
            return psycopg2.connect(db_url)
        except Exception:
            pass
    import pgserver
    srv = pgserver.get_server(str(PROJECT_DIR / ".pgdata"))
    uri = srv.get_uri().replace(":@", "@").rsplit("/", 1)[0] + "/hospai"
    return psycopg2.connect(uri)


def _counts(cur) -> dict[str, tuple[int, int]]:
    cur.execute(
        """SELECT count(*), count(embedding)
           FROM smartrx.clinical_evidence_record
           WHERE LENGTH(COALESCE(supporting_text, '')) > 40"""
    )
    ev = cur.fetchone()
    cur.execute(
        """SELECT count(*), count(embedding)
           FROM smartrx.guideline_passage
           WHERE method <> 'ocr' AND LENGTH(text) > 80"""
    )
    gp = cur.fetchone()
    return {"evidence": (ev[0], ev[1]), "guideline": (gp[0], gp[1])}


def _embed_batch_with_retry(texts: list[str], retries: int = 2) -> list[list[float] | None]:
    for attempt in range(retries + 1):
        vecs = generate_embeddings_batch(texts, timeout=EMBED_TIMEOUT_SECONDS)
        if vecs and any(v and len(v) == 768 for v in vecs):
            return vecs
        if attempt < retries:
            time.sleep(1.0 * (attempt + 1))
    return [None] * len(texts)


def _save_progress(path: Path, state: dict) -> None:
    path.write_text(json.dumps(state, indent=2), encoding="utf-8")


def run_worker(batch_size: int = 50, max_rows: int = 0, checkpoint_path: Path | None = None) -> dict:
    model_name = os.getenv("VLLM_EMBEDDING_MODEL", "nomic-embed-text:latest")[:120]
    ckpt = checkpoint_path or (Path(__file__).resolve().parent / ".embed_progress.json")

    conn = _connect()
    cur = conn.cursor()
    initial = _counts(cur)
    print(f"Initial eligible/vectorised: {initial}", flush=True)

    done_ev = 0
    done_gp = 0
    failed = 0
    failed_in_a_row = 0
    t0 = time.monotonic()

    def _budget_left() -> int | None:
        if max_rows <= 0:
            return None
        return max(0, max_rows - (done_ev + done_gp))

    # 1. Clinical evidence records
    while True:
        rem = _budget_left()
        if rem == 0:
            break
        fetch_n = min(batch_size, rem) if rem is not None else batch_size
        cur.execute(
            """SELECT evidence_id, document_identifier, supporting_text
               FROM smartrx.clinical_evidence_record
               WHERE embedding IS NULL
                 AND LENGTH(COALESCE(supporting_text, '')) > 40
               ORDER BY created_at DESC, evidence_id
               LIMIT %s""",
            (fetch_n,),
        )
        rows = cur.fetchall()
        if not rows:
            break
        texts = [f"{r[1]}: {r[2][:1200]}" for r in rows]
        vecs = _embed_batch_with_retry(texts)
        batch_ok = 0
        for (eid, _, txt), vec in zip(rows, vecs):
            if vec and len(vec) == 768:
                vec_lit = "[" + ",".join(f"{float(x):.6f}" for x in vec) + "]"
                _hash = hashlib.sha256(txt.encode("utf-8", errors="ignore")).hexdigest()[:16]
                cur.execute(
                    """UPDATE smartrx.clinical_evidence_record
                       SET embedding = %s::vector, embedding_model = %s, embedding_version = 'v1'
                       WHERE evidence_id = %s""",
                    (vec_lit, model_name, eid),
                )
                done_ev += 1
                batch_ok += 1
            else:
                failed += 1
        conn.commit()
        _save_progress(ckpt, {
            "model": model_name, "done_ev": done_ev, "done_gp": done_gp,
            "failed": failed, "elapsed_s": round(time.monotonic() - t0, 1),
        })
        print(f"  [ev] +{batch_ok} (total ev={done_ev}, failed={failed})", flush=True)
        failed_in_a_row = failed_in_a_row + 1 if batch_ok == 0 else 0
        if failed_in_a_row and _give_up(failed_in_a_row):
            break

    # 2. Guideline passages
    failed_in_a_row = 0
    while True:
        rem = _budget_left()
        if rem == 0:
            break
        fetch_n = min(batch_size, rem) if rem is not None else batch_size
        cur.execute(
            """SELECT p.source_id, p.page, s.source_name, p.text
               FROM smartrx.guideline_passage p
               JOIN smartrx.guideline_source s ON s.source_id = p.source_id
               WHERE p.embedding IS NULL AND p.method <> 'ocr' AND LENGTH(p.text) > 80
               ORDER BY CASE s.jurisdiction WHEN 'India' THEN 0 WHEN 'WHO' THEN 1 ELSE 2 END,
                        p.source_id, p.page
               LIMIT %s""",
            (fetch_n,),
        )
        rows = cur.fetchall()
        if not rows:
            break
        texts = [f"{r[2]} p.{r[1]}: {r[3][:1200]}" for r in rows]
        vecs = _embed_batch_with_retry(texts)
        batch_ok = 0
        for (sid, pg, _, txt), vec in zip(rows, vecs):
            if vec and len(vec) == 768:
                vec_lit = "[" + ",".join(f"{float(x):.6f}" for x in vec) + "]"
                cur.execute(
                    """UPDATE smartrx.guideline_passage
                       SET embedding = %s::vector, embedding_model = %s, embedding_version = 'v1'
                       WHERE source_id = %s AND page = %s""",
                    (vec_lit, model_name, sid, pg),
                )
                done_gp += 1
                batch_ok += 1
            else:
                failed += 1
        conn.commit()
        _save_progress(ckpt, {
            "model": model_name, "done_ev": done_ev, "done_gp": done_gp,
            "failed": failed, "elapsed_s": round(time.monotonic() - t0, 1),
        })
        print(f"  [gp] +{batch_ok} (total gp={done_gp}, failed={failed})", flush=True)
        failed_in_a_row = failed_in_a_row + 1 if batch_ok == 0 else 0
        if failed_in_a_row and _give_up(failed_in_a_row):
            break

    final = _counts(cur)
    conn.close()
    summary = {
        "model": model_name,
        "initial": initial,
        "final": final,
        "embedded_ev": done_ev,
        "embedded_gp": done_gp,
        "failed": failed,
        "pending": sum(total - done for total, done in final.values()),
        "elapsed_s": round(time.monotonic() - t0, 2),
    }
    print(f"Final summary: {summary}", flush=True)
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Resumable SmartRx V3 pgvector embedding worker")
    parser.add_argument("--batch-size", type=int, default=50)
    parser.add_argument("--max-rows", type=int, default=0, help="0 = process all eligible pending rows")
    args = parser.parse_args()
    result = run_worker(batch_size=args.batch_size, max_rows=args.max_rows)
    # A capped run is expected to leave rows; a full run that leaves any has failed.
    sys.exit(1 if result["pending"] and not args.max_rows else 0)
