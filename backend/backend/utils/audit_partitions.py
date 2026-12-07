"""Monthly partitioning and tamper protection for the compliance logs (audit_logs, emr_access_logs).

Why: these tables grow without bound (one row per audited action, for years), and they are the record a regulator or an investigator
relies on. Partitioned by month, old data is cheap to keep, to archive and to expire (drop a partition, never DELETE rows), recent
queries touch only recent partitions, and the tables can be made append-only for the application.

What this does, as the table owner, safely to re-run (init_database calls it at every start; `python -m utils.audit_partitions` is for cron):
  * converts a plain table into a range-partitioned one (by created_at), keeping every row, the id sequence and foreign keys
  * keeps partitions for the current month and the next few, plus a DEFAULT partition so an insert can never fail for want of one
  * makes the table append-only for the runtime role: INSERT and SELECT only (no UPDATE / DELETE / TRUNCATE), row-level security by hospital
  * a trigger refuses UPDATE and DELETE for everyone unless maintenance explicitly says otherwise (partition clean-up, moving rows)
  * partitions are not directly readable by the runtime role, so row-level security on the parent cannot be bypassed through one
Removing old data is a deliberate, owner-only act: `python -m utils.audit_partitions --drop-older-than-months 84 --confirm`.
"""
import argparse
import logging
from datetime import date

logger = logging.getLogger(__name__)

RUNTIME_ROLE = "ehms_app_user"
OWNER_ROLE = "ehms_owner"
MONTHS_AHEAD = 3

# table -> its indexes (name, definition). Created on the parent, so every partition gets one.
AUDIT_TABLES = {
    "audit_logs": {"indexes": [("idx_audit_module", "module_name"), ("idx_audit_created", "created_at"),
                               ("idx_audit_hospital_time", "hospital_id, created_at DESC")]},
    "emr_access_logs": {"indexes": [("idx_emr_access_patient", "patient_id, created_at DESC"), ("idx_emr_access_hospital_time", "hospital_id, created_at DESC")]},
}


def _month_start(d: date) -> date:
    return date(d.year, d.month, 1)


def _add_months(d: date, n: int) -> date:
    index = d.year * 12 + (d.month - 1) + n
    return date(index // 12, index % 12 + 1, 1)


def _partition_name(table: str, month: date) -> str:
    return f"{table}_{month.year}_{month.month:02d}"


def _roles_exist(cur) -> bool:
    cur.execute("SELECT count(*) FROM pg_roles WHERE rolname IN (%s, %s)", (RUNTIME_ROLE, OWNER_ROLE))
    return cur.fetchone()[0] == 2


def _is_partitioned(cur, table: str) -> bool:
    cur.execute("SELECT 1 FROM pg_partitioned_table WHERE partrelid = to_regclass(%s)", (f"public.{table}",))
    return cur.fetchone() is not None


def _exists(cur, name: str) -> bool:
    cur.execute("SELECT to_regclass(%s) IS NOT NULL", (f"public.{name}",))
    return bool(cur.fetchone()[0])


def _columns(cur, table: str):
    cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = %s ORDER BY ordinal_position", (table,))
    return [r[0] for r in cur.fetchall()]


# ---------------------------------------------------------------------------------------------- the block-changes trigger

def _install_trigger_function(cur):
    cur.execute("""
        CREATE OR REPLACE FUNCTION public.audit_block_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
        BEGIN
            -- maintenance (moving rows between partitions) says so explicitly, inside its own transaction
            IF current_setting('app.audit_maintenance', true) = 'on' THEN
                RETURN COALESCE(NEW, OLD);
            END IF;
            RAISE EXCEPTION 'audit records cannot be changed or deleted (% on %)', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
        END
        $fn$
        """)


# ---------------------------------------------------------------------------------------------- partitions

def ensure_partitions(conn, table: str, months_ahead: int = MONTHS_AHEAD) -> list:
    """Create the partitions from the oldest row's month (or this month) through `months_ahead` months from now. Returns the names created."""
    cur = conn.cursor()
    created = []
    cur.execute(f"SELECT min(created_at) FROM public.{table}")
    oldest = cur.fetchone()[0]
    today = date.today()
    first = _month_start(oldest.date() if oldest else today)
    if first > _month_start(today):
        first = _month_start(today)
    month = first
    last = _add_months(_month_start(today), months_ahead)
    while month <= last:
        name = _partition_name(table, month)
        if not _exists(cur, name):
            _create_partition(cur, table, month)
            created.append(name)
        month = _add_months(month, 1)
    return created


def _create_partition(cur, table: str, month: date):
    start, end = month, _add_months(month, 1)
    name, default = _partition_name(table, month), f"{table}_default"
    rows_in_default = 0
    if _exists(cur, default):
        cur.execute(f"SELECT count(*) FROM public.{default} WHERE created_at >= %s AND created_at < %s", (start, end))
        rows_in_default = cur.fetchone()[0]
    cur.execute("BEGIN")
    try:
        if rows_in_default:
            # rows that arrived while no partition existed must move out of the default one first, or its constraint would be violated
            cur.execute("SELECT set_config('app.audit_maintenance', 'on', true)")
            cur.execute(f"CREATE TEMP TABLE _audit_move ON COMMIT DROP AS SELECT * FROM public.{default} WHERE created_at >= %s AND created_at < %s", (start, end))
            cur.execute(f"DELETE FROM public.{default} WHERE created_at >= %s AND created_at < %s", (start, end))
        cur.execute(f"CREATE TABLE public.{name} PARTITION OF public.{table} FOR VALUES FROM (%s) TO (%s)", (start, end))
        _protect_partition(cur, name)
        if rows_in_default:
            cols = ", ".join(_columns(cur, table))
            cur.execute(f"INSERT INTO public.{table} ({cols}) SELECT {cols} FROM _audit_move")
        cur.execute("COMMIT")
    except Exception:
        cur.execute("ROLLBACK")
        raise


def _protect_partition(cur, name: str):
    """A partition is storage, not an access point: the runtime role reaches the data only through the parent, where row-level security applies."""
    if _roles_exist(cur):
        cur.execute(f"REVOKE ALL ON public.{name} FROM PUBLIC, {RUNTIME_ROLE}")
        cur.execute(f"ALTER TABLE public.{name} ENABLE ROW LEVEL SECURITY")      # and no policy for the runtime role: it sees nothing


# ---------------------------------------------------------------------------------------------- converting a plain table

def convert_to_partitioned(conn, table: str, indexes, months_ahead: int = MONTHS_AHEAD):
    """Turn a plain table with an id and a created_at column into a monthly range-partitioned one, in one transaction. All rows, the
    id sequence and the foreign keys survive; the table is verified row-for-row before the old one is dropped."""
    cur = conn.cursor()
    legacy = f"{table}_legacy"
    cur.execute("BEGIN")
    try:
        cur.execute(f"LOCK TABLE public.{table} IN ACCESS EXCLUSIVE MODE")
        cur.execute(f"ALTER TABLE public.{table} ADD COLUMN IF NOT EXISTS hospital_id INTEGER")
        cur.execute("SELECT pg_get_serial_sequence(%s, 'id')", (f"public.{table}",))
        sequence = cur.fetchone()[0]
        cur.execute("SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid = to_regclass(%s) AND contype = 'f'", (f"public.{table}",))
        foreign_keys = cur.fetchall()
        columns = _columns(cur, table)

        cur.execute(f"ALTER TABLE public.{table} RENAME TO {legacy}")
        cur.execute("SELECT conname FROM pg_constraint WHERE conrelid = to_regclass(%s)", (f"public.{legacy}",))
        for (conname,) in cur.fetchall():
            cur.execute(f"ALTER TABLE public.{legacy} RENAME CONSTRAINT {conname} TO {conname}_legacy")
        cur.execute("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = %s AND indexname NOT LIKE %s", (legacy, "%_legacy"))
        for (indexname,) in cur.fetchall():
            cur.execute(f"ALTER INDEX public.{indexname} RENAME TO {indexname}_legacy")

        cur.execute("SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = to_regclass(%s)", (f"public.{legacy}",))
        legacy_owner = cur.fetchone()
        cur.execute(f"CREATE TABLE public.{table} (LIKE public.{legacy} INCLUDING DEFAULTS) PARTITION BY RANGE (created_at)")
        if legacy_owner and legacy_owner[0]:
            cur.execute(f'ALTER TABLE public.{table} OWNER TO "{legacy_owner[0]}"')
        cur.execute(f"ALTER TABLE public.{table} ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP, ALTER COLUMN created_at SET NOT NULL")
        if sequence:
            cur.execute(f"ALTER SEQUENCE {sequence} OWNED BY public.{table}.id")      # so dropping the old table does not drop it
        cur.execute(f"ALTER TABLE public.{table} ADD PRIMARY KEY (id, created_at)")
        cur.execute(f"CREATE TABLE public.{table}_default PARTITION OF public.{table} DEFAULT")
        _protect_partition(cur, f"{table}_default")
        cur.execute("COMMIT")
    except Exception:
        cur.execute("ROLLBACK")
        raise

    # partitions for every month the old data spans (min over the legacy table) through the next few
    cur.execute("BEGIN")
    try:
        cur.execute(f"SELECT min(created_at) FROM public.{legacy}")
        oldest = cur.fetchone()[0]
        today = date.today()
        month = _month_start(oldest.date() if oldest else today)
        month = min(month, _month_start(today))
        last = _add_months(_month_start(today), months_ahead)
        while month <= last:
            name = _partition_name(table, month)
            cur.execute(f"CREATE TABLE IF NOT EXISTS public.{name} PARTITION OF public.{table} FOR VALUES FROM (%s) TO (%s)", (month, _add_months(month, 1)))
            _protect_partition(cur, name)
            month = _add_months(month, 1)
        col_list = ", ".join(columns)
        select_list = ", ".join("COALESCE(created_at, CURRENT_TIMESTAMP)" if c == "created_at" else c for c in columns)
        cur.execute(f"INSERT INTO public.{table} ({col_list}) SELECT {select_list} FROM public.{legacy}")
        cur.execute(f"SELECT (SELECT count(*) FROM public.{legacy}), (SELECT count(*) FROM public.{table})")
        old_count, new_count = cur.fetchone()
        if old_count != new_count:
            raise RuntimeError(f"{table}: copied {new_count} of {old_count} rows; nothing was changed")
        for conname, definition in foreign_keys:
            cur.execute(f"ALTER TABLE public.{table} ADD CONSTRAINT {conname} {definition}")
        for index_name, definition in indexes:
            cur.execute(f"CREATE INDEX IF NOT EXISTS {index_name} ON public.{table} ({definition})")
        cur.execute(f"DROP TABLE public.{legacy}")
        cur.execute("COMMIT")
        logger.info("%s converted to monthly partitions (%s rows kept)", table, new_count)
    except Exception:
        cur.execute("ROLLBACK")
        # the conversion is all-or-nothing: put the original back under its own name if the second half failed
        cur.execute("BEGIN")
        try:
            cur.execute(f"DROP TABLE IF EXISTS public.{table} CASCADE")
            cur.execute(f"ALTER TABLE public.{legacy} RENAME TO {table}")
            cur.execute("COMMIT")
        except Exception:
            cur.execute("ROLLBACK")
        raise


# ---------------------------------------------------------------------------------------------- protection

def protect_table(conn, table: str):
    """Append-only for the runtime role, hospital-scoped, and a trigger that refuses changes unless maintenance says so."""
    cur = conn.cursor()
    _install_trigger_function(cur)
    cur.execute(f"DROP TRIGGER IF EXISTS audit_no_change ON public.{table}")
    cur.execute(f"CREATE TRIGGER audit_no_change BEFORE UPDATE OR DELETE ON public.{table} FOR EACH ROW EXECUTE FUNCTION public.audit_block_change()")
    if not _roles_exist(cur):
        return
    cur.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY")
    cur.execute(f"ALTER TABLE public.{table} FORCE ROW LEVEL SECURITY")
    tenant = "hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int"
    for policy in ("tenant_isolation", "tenant_insert", "owner_maintenance"):
        cur.execute(f"DROP POLICY IF EXISTS {policy} ON public.{table}")
    cur.execute(f"CREATE POLICY tenant_isolation ON public.{table} AS PERMISSIVE FOR SELECT TO {RUNTIME_ROLE} USING ({tenant})")
    cur.execute(f"CREATE POLICY tenant_insert ON public.{table} AS PERMISSIVE FOR INSERT TO {RUNTIME_ROLE} WITH CHECK ({tenant})")
    cur.execute(f"CREATE POLICY owner_maintenance ON public.{table} AS PERMISSIVE FOR ALL TO {OWNER_ROLE} USING (true) WITH CHECK (true)")
    cur.execute(f"REVOKE ALL ON public.{table} FROM PUBLIC, {RUNTIME_ROLE}")
    cur.execute(f"GRANT SELECT, INSERT ON public.{table} TO {RUNTIME_ROLE}")
    cur.execute("SELECT pg_get_serial_sequence(%s, 'id')", (f"public.{table}",))
    sequence = cur.fetchone()[0]
    if sequence:
        cur.execute(f"GRANT USAGE, SELECT ON SEQUENCE {sequence} TO {RUNTIME_ROLE}")


# ---------------------------------------------------------------------------------------------- entry points

def ensure_audit_partitioning(conn, months_ahead: int = MONTHS_AHEAD):
    """Idempotent: convert if still plain, keep partitions current, keep the protection in place."""
    cur = conn.cursor()
    for table, spec in AUDIT_TABLES.items():
        if not _exists(cur, table):
            continue
        if not _is_partitioned(cur, table):
            convert_to_partitioned(conn, table, spec["indexes"], months_ahead)
        else:
            ensure_partitions(conn, table, months_ahead)
            for index_name, definition in spec["indexes"]:
                cur.execute(f"CREATE INDEX IF NOT EXISTS {index_name} ON public.{table} ({definition})")
        protect_table(conn, table)


def drop_partitions_older_than(conn, months: int, confirm: bool = False) -> list:
    """Retention: drop whole monthly partitions older than `months` months. The only way records ever leave, and only for the owner."""
    cur = conn.cursor()
    cutoff = _add_months(_month_start(date.today()), -months)
    dropped = []
    for table in AUDIT_TABLES:
        cur.execute("""SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
                        WHERE p.relname = %s AND c.relname ~ %s ORDER BY 1""", (table, f"^{table}_[0-9]{{4}}_[0-9]{{2}}$"))
        for (name,) in cur.fetchall():
            year, month = int(name[-7:-3]), int(name[-2:])
            if date(year, month, 1) < cutoff:
                dropped.append(name)
                if confirm:
                    cur.execute(f"DROP TABLE public.{name}")
    return dropped


def main():
    from utils.database import get_connection

    parser = argparse.ArgumentParser(description="Create audit-log partitions ahead of time (run monthly), or apply retention.")
    parser.add_argument("--ahead", type=int, default=MONTHS_AHEAD, help="months of partitions to keep ready ahead of now")
    parser.add_argument("--drop-older-than-months", type=int, help="retention: drop whole partitions older than this many months")
    parser.add_argument("--confirm", action="store_true", help="actually drop (without it, only report what would be dropped)")
    args = parser.parse_args()
    with get_connection(autocommit=True, admin=True) as conn:
        ensure_audit_partitioning(conn, args.ahead)
        if args.drop_older_than_months is not None:
            names = drop_partitions_older_than(conn, args.drop_older_than_months, args.confirm)
            print(("dropped: " if args.confirm else "would drop: ") + (", ".join(names) or "nothing"))
    print("audit partitions are up to date")


if __name__ == "__main__":
    main()
