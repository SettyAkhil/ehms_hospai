"""Tests for D2-4: SQLAlchemy-free cursor query counter and bounded query counts."""

from __future__ import annotations

from contextlib import contextmanager
import uuid

import pytest

from utils import database as db


def _db_reachable() -> bool:
    try:
        with db.get_connection(admin=True) as conn:
            conn.cursor().execute("SELECT 1")
        return True
    except Exception:
        return False


needs_pg = pytest.mark.skipif(not _db_reachable(), reason="requires reachable PostgreSQL test database")


class _CountingCursor:
    def __init__(self, inner, counter):
        self._inner = inner
        self._counter = counter

    def execute(self, sql, params=()):
        self._counter["count"] += 1
        return self._inner.execute(sql, params)

    def __getattr__(self, name):
        return getattr(self._inner, name)


class _CountingConn:
    def __init__(self, inner, counter):
        self._inner = inner
        self._counter = counter

    def cursor(self, *args, **kwargs):
        return _CountingCursor(self._inner.cursor(*args, **kwargs), self._counter)

    def __getattr__(self, name):
        return getattr(self._inner, name)


@contextmanager
def _count_queries(monkeypatch):
    counter = {"count": 0}
    orig_get_conn = db.get_connection

    @contextmanager
    def _wrapped(*args, **kwargs):
        with orig_get_conn(*args, **kwargs) as conn:
            yield _CountingConn(conn, counter)

    monkeypatch.setattr(db, "get_connection", _wrapped)
    yield counter


@needs_pg
@pytest.mark.usefixtures("hospital_one")
def test_five_list_screens_have_bounded_query_count(monkeypatch):
    tag = uuid.uuid4().hex[:8]
    created_patients = []
    created_invoices = []
    created_inv_items = []
    created_beds = []
    created_appts = []

    try:
        with db.get_connection(tenant=1) as conn:
            cur = conn.cursor()
            for i in range(6):
                pid = f"QPAT-{tag}-{i}"
                created_patients.append(pid)
                cur.execute(
                    "INSERT INTO patients (hospital_id, patient_id, name, last_name, phone) VALUES (1, %s, %s, 'Test', '9000000000')",
                    (pid, f"QueryPat{i}"),
                )
                cur.execute(
                    "INSERT INTO appointments (hospital_id, patient_id, patient_name, visit_type, appointment_date, status, token_no) "
                    "VALUES (1, %s, %s, 'OP', CURRENT_DATE, 'scheduled', %s) RETURNING id",
                    (pid, f"QueryPat{i}", i + 1),
                )
                created_appts.append(cur.fetchone()[0])
                cur.execute(
                    "INSERT INTO invoices (hospital_id, invoice_no, patient_id, module, total_amount, paid_amount, due_amount, payment_status) "
                    "VALUES (1, %s, %s, 'OP', 500, 0, 500, 'due') RETURNING id",
                    (f"INV-{tag}-{i}", pid),
                )
                created_invoices.append(cur.fetchone()[0])
                cur.execute(
                    "INSERT INTO pharmacy_inventory (hospital_id, medicine_name, quantity) VALUES (1, %s, 10) RETURNING id",
                    (f"QMed-{tag}-{i}",),
                )
                created_inv_items.append(cur.fetchone()[0])
                cur.execute(
                    "INSERT INTO bed_master (hospital_id, ward, room_no, bed_no, status) VALUES (1, 'General', %s, %s, 'Available') RETURNING id",
                    (f"QR-{tag}", f"QB-{i}"),
                )
                created_beds.append(cur.fetchone()[0])
            conn.commit()

        # Assert bounded O(1) query counts for all 5 list functions regardless of row count
        with _count_queries(monkeypatch) as qc:
            rows = db.get_all_patients(hospital_id=1)
            assert len(rows) >= 6
            assert qc["count"] <= 1

        with _count_queries(monkeypatch) as qc:
            rows = db.list_invoices(hospital_id=1)
            assert len(rows) >= 6
            assert qc["count"] <= 1

        with _count_queries(monkeypatch) as qc:
            rows = db.list_inventory_items(hospital_id=1)
            assert len(rows) >= 6
            assert qc["count"] <= 1

        with _count_queries(monkeypatch) as qc:
            rows = db.list_beds(1)
            assert len(rows) >= 6
            assert qc["count"] <= 1

        with _count_queries(monkeypatch) as qc:
            rows = db.list_appointments(hospital_id=1)
            assert len(rows) >= 6
            assert qc["count"] <= 1

        # Verify EXPLAIN executes cleanly with the indexed columns
        with db.get_connection(tenant=1) as conn:
            cur = conn.cursor()
            cur.execute("EXPLAIN SELECT * FROM invoices WHERE hospital_id = 1 AND deleted_at IS NULL ORDER BY created_at DESC")
            plan = "\n".join(r[0] for r in cur.fetchall())
            assert plan
    finally:
        with db.get_connection(admin=True, autocommit=True) as conn:
            cur = conn.cursor()
            if created_invoices:
                cur.execute("DELETE FROM invoices WHERE id = ANY(%s)", (created_invoices,))
            if created_appts:
                cur.execute("DELETE FROM appointments WHERE id = ANY(%s)", (created_appts,))
            if created_inv_items:
                cur.execute("DELETE FROM pharmacy_inventory WHERE id = ANY(%s)", (created_inv_items,))
            if created_beds:
                cur.execute("DELETE FROM bed_master WHERE id = ANY(%s)", (created_beds,))
            if created_patients:
                cur.execute("DELETE FROM patients WHERE patient_id = ANY(%s)", (created_patients,))
