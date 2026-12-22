"""Stage 6: Staging-only seed and teardown script for SmartRx E2E testing.

Safety guard:
- Reads STAGING_DATABASE_URL (never DATABASE_URL).
- Refuses to run unless 'staging' appears in the DSN database name, preventing accidental
  seeding of the live database.
"""
from __future__ import annotations

import argparse
import os
import sys
import psycopg2

STAGING_HOSPITAL_ID = 980001
STAGING_PATIENTS = [
    ("STG-P01", "Staging Allergy", 34, "Female", "Penicillin"),
    ("STG-P02", "Staging CKD", 68, "Male", None),
    ("STG-P03", "Staging Pregnancy", 29, "Female", None),
    ("STG-P04", "Staging Infant No Weight", 0.5, "Male", None),
    ("STG-P05", "Staging Unmatched Drug", 45, "Female", None),
    ("STG-P06", "Staging Clean Case", 38, "Male", None),
]


def _staging_dsn() -> str:
    dsn = (os.environ.get("STAGING_DATABASE_URL") or "").strip()
    if not dsn:
        print("ERROR: STAGING_DATABASE_URL must be set (never uses live DATABASE_URL).", file=sys.stderr)
        sys.exit(2)
    live = (os.environ.get("DATABASE_URL") or "").strip()
    if live and dsn == live:
        print("ERROR: STAGING_DATABASE_URL must differ from DATABASE_URL.", file=sys.stderr)
        sys.exit(2)
    if "staging" not in dsn.lower():
        print("ERROR: Refusing to run because 'staging' is not in STAGING_DATABASE_URL.", file=sys.stderr)
        sys.exit(2)
    return dsn


def seed(conn):
    cur = conn.cursor()
    for pid, _label, _age, _sex, allergen in STAGING_PATIENTS:
        if allergen:
            cur.execute(
                """
                INSERT INTO smartrx.patient_allergy (hospital_id, patient_id, allergen, status)
                VALUES (%s, %s, %s, 'confirmed')
                ON CONFLICT DO NOTHING
                """,
                (STAGING_HOSPITAL_ID, pid, allergen),
            )
    conn.commit()
    print(f"Seeded staging SmartRx context for hospital_id={STAGING_HOSPITAL_ID} ({len(STAGING_PATIENTS)} patients).")


def teardown(conn):
    cur = conn.cursor()
    pids = [p[0] for p in STAGING_PATIENTS]
    cur.execute(
        "DELETE FROM smartrx.ai_review_decision WHERE hospital_id = %s",
        (STAGING_HOSPITAL_ID,),
    )
    cur.execute(
        "DELETE FROM smartrx.ai_review_session WHERE hospital_id = %s",
        (STAGING_HOSPITAL_ID,),
    )
    cur.execute(
        "DELETE FROM smartrx.patient_allergy WHERE hospital_id = %s AND patient_id = ANY(%s)",
        (STAGING_HOSPITAL_ID, pids),
    )
    conn.commit()
    print(f"Torn down staging SmartRx rows for hospital_id={STAGING_HOSPITAL_ID}.")


def main():
    ap = argparse.ArgumentParser()
    group = ap.add_mutually_exclusive_group(required=True)
    group.add_argument("--seed", action="store_true")
    group.add_argument("--teardown", action="store_true")
    args = ap.parse_args()
    conn = psycopg2.connect(_staging_dsn())
    try:
        if args.seed:
            seed(conn)
        else:
            teardown(conn)
    finally:
        conn.close()


if __name__ == "__main__":
    main()
