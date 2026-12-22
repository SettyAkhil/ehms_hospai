"""Clinician bulk review queue with side-by-side source quote and append-only history."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from .review import is_person

VALID_DECISIONS = ("approve", "reject", "needs_change")


def list_queue(conn, status: str | None = "pending", limit: int = 100) -> list[dict[str, Any]]:
    """Return submissions for clinician review with side-by-side citation and quote."""
    cur = conn.cursor()
    params: list[Any] = []
    where = ""
    if status:
        where = "WHERE status = %s"
        params.append(status)
    params.append(max(1, min(int(limit), 500)))
    cur.execute(
        f"""
        SELECT id, kind, payload, rule_key, source_id, source_page, source_quote,
               source_section, jurisdiction, status, submitted_by, submitted_by_id,
               submitted_at, approved_by, approved_by_id, approved_at,
               decided_by, decided_by_id, decided_at, decision_note
        FROM smartrx.rule_submission
        {where}
        ORDER BY submitted_at ASC, id ASC
        LIMIT %s
        """,
        params,
    )
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]


def decide_submission(
    conn,
    submission_id: int,
    decision: str,
    reviewer_id: str,
    reviewer_name: str,
    note: str = "",
) -> dict[str, Any]:
    """Record approve / reject / needs_change with two-person check and append-only history."""
    decision = (decision or "").strip().lower()
    if decision not in VALID_DECISIONS:
        raise ValueError(f"decision must be one of {VALID_DECISIONS}")
    reviewer_id = (reviewer_id or "").strip()
    reviewer_name = (reviewer_name or "").strip()
    note = (note or "").strip()
    if not reviewer_id or not is_person(reviewer_name):
        raise ValueError("A real human reviewer_id and reviewer_name are required.")
    if decision in ("reject", "needs_change") and len(note) < 5:
        raise ValueError(f"{decision} requires a note of at least 5 characters.")

    cur = conn.cursor()
    cur.execute(
        "SELECT id, status, submitted_by_id FROM smartrx.rule_submission WHERE id = %s FOR UPDATE",
        (submission_id,),
    )
    row = cur.fetchone()
    if not row:
        raise LookupError(f"Submission {submission_id} not found.")
    _, from_status, submitted_by_id = row

    if decision == "approve":
        if reviewer_id == submitted_by_id:
            raise PermissionError("Two-person rule: reviewer cannot approve their own submission.")
        to_status = "approved"
    elif decision == "reject":
        to_status = "rejected"
    else:
        to_status = "needs_change"

    now = datetime.now(timezone.utc)
    if to_status == "approved":
        cur.execute(
            """
            UPDATE smartrx.rule_submission
            SET status = %s, approved_by = %s, approved_by_id = %s, approved_at = %s,
                decision_note = %s
            WHERE id = %s
            """,
            (to_status, reviewer_name, reviewer_id, now, note or None, submission_id),
        )
    else:
        cur.execute(
            """
            UPDATE smartrx.rule_submission
            SET status = %s, decided_by = %s, decided_by_id = %s, decided_at = %s,
                decision_note = %s
            WHERE id = %s
            """,
            (to_status, reviewer_name, reviewer_id, now, note, submission_id),
        )

    cur.execute(
        """
        INSERT INTO smartrx.rule_submission_history
            (submission_id, from_status, to_status, reviewer_id, reviewer_name, note, created_at)
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        RETURNING id
        """,
        (submission_id, from_status, to_status, reviewer_id, reviewer_name, note or None, now),
    )
    history_id = cur.fetchone()[0]
    conn.commit()
    return {
        "submission_id": submission_id,
        "from_status": from_status,
        "to_status": to_status,
        "reviewer_id": reviewer_id,
        "reviewer_name": reviewer_name,
        "history_id": history_id,
        "decided_at": now.isoformat(),
    }


def get_history(conn, submission_id: int) -> list[dict[str, Any]]:
    """Return the append-only review history for a submission."""
    cur = conn.cursor()
    cur.execute(
        """
        SELECT id, submission_id, from_status, to_status, reviewer_id, reviewer_name, note, created_at
        FROM smartrx.rule_submission_history
        WHERE submission_id = %s
        ORDER BY created_at ASC, id ASC
        """,
        (submission_id,),
    )
    cols = [d[0] for d in cur.description]
    return [dict(zip(cols, row)) for row in cur.fetchall()]
