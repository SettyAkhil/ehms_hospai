"""Stage 1 tests: migration 017, draft-only ingestion pipeline, and bulk review queue."""
import json
import os
import psycopg2
import pytest

from modules.smartrx import migrate, review_queue
from smartrx_pipeline import ingest_knowledge_drafts as ingest


def _conn():
    dsn = os.environ.get("DATABASE_URL")
    if not dsn:
        pytest.skip("DATABASE_URL not set")
    return psycopg2.connect(dsn)


def test_ingestion_refuses_missing_source_and_ai_author():
    bad_rows = [
        {"drug_key": "ibuprofen", "drug_name": "Ibuprofen", "parameter_name": "eGFR", "frequency": "baseline", "extracted_by": "Dr. A"},
        {"drug_key": "ibuprofen", "drug_name": "Ibuprofen", "parameter_name": "eGFR", "frequency": "baseline",
         "source_id": "SRC_001", "source_page": "12", "source_quote": "Monitor renal function.", "extracted_by": "ChatGPT"},
        {"drug_key": "ibuprofen", "drug_name": "Ibuprofen", "parameter_name": "eGFR", "frequency": "baseline",
         "source_id": "SRC_001", "source_page": "12", "source_quote": "Monitor renal function.",
         "extracted_by": "Dr. A", "status": "approved"},
    ]
    res = ingest.ingest_rows(None, "drug_monitoring", bad_rows, apply=False)
    assert res["accepted"] == 0
    assert res["rejected"] == 3
    assert any("source_id" in p for p in res["errors"][0]["problems"])
    assert any("human author" in p for p in res["errors"][1]["problems"])
    assert any("cannot approve" in p for p in res["errors"][2]["problems"])


def test_migration_017_ingestion_draft_only_and_review_queue_history():
    conn = _conn()
    try:
        migrate.run(conn)
        cur = conn.cursor()

        # 1. Ingestion writes DRAFT / UNREVIEWED only and deduplicates
        row = {
            "drug_key": "stage1_test_drug",
            "drug_name": "Stage1TestDrug",
            "parameter_name": "eGFR",
            "frequency": "baseline",
            "rationale": "Test monitoring entry",
            "source_id": "SRC_TEST",
            "source_page": "1",
            "source_quote": "Monitor baseline eGFR.",
            "extracted_by": "Dr. Test Author",
        }
        r1 = ingest.ingest_rows(conn, "drug_monitoring", [row], apply=True)
        r2 = ingest.ingest_rows(conn, "drug_monitoring", [row], apply=True)
        assert r1["accepted"] == 1 and r1["inserted"] == 1
        assert r2["inserted"] == 0

        cur.execute(
            "SELECT status, provenance FROM smartrx.drug_monitoring WHERE drug_key = %s",
            ("stage1_test_drug",),
        )
        status, prov = cur.fetchone()
        assert status == "draft"
        assert prov == "unreviewed"

        # 2. Review queue: needs_change, self-approval blocked, two-person approve + append-only history
        cur.execute(
            """
            INSERT INTO smartrx.rule_submission
                (kind, payload, rule_key, source_id, source_page, source_quote, status, submitted_by, submitted_by_id)
            VALUES ('clinical_rule', %s, %s, 'SRC_TEST', '1', 'Exact test quote.', 'pending', 'Dr. Submitter', 'usr_sub_1')
            RETURNING id
            """,
            (json.dumps({"drug_name": "Test"}), "stage1_test_key_001"),
        )
        sub_id = cur.fetchone()[0]
        conn.commit()

        queue = review_queue.list_queue(conn, status="pending")
        assert any(q["id"] == sub_id and q["source_quote"] == "Exact test quote." for q in queue)

        review_queue.decide_submission(conn, sub_id, "needs_change", "usr_rev_2", "Dr. Reviewer", "Clarify threshold.")
        with pytest.raises(PermissionError):
            review_queue.decide_submission(conn, sub_id, "approve", "usr_sub_1", "Dr. Submitter", "Self approve")

        review_queue.decide_submission(conn, sub_id, "approve", "usr_rev_2", "Dr. Reviewer", "Verified quote.")
        hist = review_queue.get_history(conn, sub_id)
        assert [h["to_status"] for h in hist] == ["needs_change", "approved"]
    finally:
        conn.rollback()
        cur = conn.cursor()
        cur.execute("DELETE FROM smartrx.drug_monitoring WHERE drug_key = 'stage1_test_drug'")
        cur.execute("DELETE FROM smartrx.rule_submission_history WHERE submission_id IN (SELECT id FROM smartrx.rule_submission WHERE rule_key = 'stage1_test_key_001')")
        cur.execute("DELETE FROM smartrx.rule_submission WHERE rule_key = 'stage1_test_key_001'")
        conn.commit()
        conn.close()
