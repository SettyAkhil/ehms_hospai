"""Retention for the SmartRx audit tables.

    cd backend/backend
    python smartrx_pipeline/audit_retention.py --days 730                 # dry run: what would be deleted
    python smartrx_pipeline/audit_retention.py --days 730 --apply         # delete evaluation_log rows older than 730 days
    python smartrx_pipeline/audit_retention.py --days 730 --overrides-days 2555 --apply

Two tables, two policies:
  * smartrx.evaluation_log   a technical record of what the engine showed (alert ids, timings). Useful for monitoring and for
                             investigating a complaint; not part of the patient's clinical record. Default suggestion: 2 years.
  * smartrx.alert_override   a prescriber's documented decision to proceed despite a critical alert. This is closer to a clinical
                             record, so it is NEVER purged unless you pass --overrides-days explicitly, and the number should come from
                             your hospital's medical-records retention policy, not from this tool.
Run it on a schedule (cron / Task Scheduler) once you have decided the periods. Without --apply nothing is deleted.
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))


def purge(cur, days, apply=False, overrides_days=None):
    """Returns {'evaluation_log': n, 'alert_override': n} (rows matched, and deleted when apply=True)."""
    if days < 30:
        raise ValueError("refusing to keep less than 30 days of the evaluation log")
    if overrides_days is not None and overrides_days < 365:
        raise ValueError("refusing to keep documented overrides for less than a year")
    out = {}
    plan = [("evaluation_log", "evaluated_at", days)]
    if overrides_days is not None:
        plan.append(("alert_override", "created_at", overrides_days))
    for table, column, keep in plan:
        cur.execute(f"SELECT COUNT(*) FROM smartrx.{table} WHERE {column} < NOW() - make_interval(days => %s)", (keep,))
        out[table] = cur.fetchone()[0]
        if apply and out[table]:
            cur.execute(f"DELETE FROM smartrx.{table} WHERE {column} < NOW() - make_interval(days => %s)", (keep,))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--days", type=int, required=True, help="keep this many days of evaluation_log")
    ap.add_argument("--overrides-days", type=int, help="also purge alert_override older than this (see the note on clinical records)")
    ap.add_argument("--apply", action="store_true", help="actually delete (default is a dry run)")
    args = ap.parse_args()
    import psycopg2
    from utils.database import DATABASE_ADMIN_URL, _normalize_database_url

    conn = psycopg2.connect(_normalize_database_url(DATABASE_ADMIN_URL))      # retention is owner maintenance, across hospitals
    try:
        counts = purge(conn.cursor(), args.days, args.apply, args.overrides_days)
        conn.commit()
    except ValueError as exc:
        conn.rollback()
        sys.exit(str(exc))
    finally:
        conn.close()
    verb = "deleted" if args.apply else "would delete"
    for table, n in counts.items():
        print(f"{verb} {n} row(s) from smartrx.{table}")
    if not args.apply:
        print("(dry run: add --apply to delete)")


if __name__ == "__main__":
    main()
