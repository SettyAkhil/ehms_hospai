-- EHMS: split the database into an OWNER role (schema changes) and a limited RUNTIME role (what the web app runs as).
--
-- Why: the app used to connect as the PostgreSQL superuser. A superuser owns every table and bypasses row-level security,
-- so no database-level protection (tenant isolation, tamper-proof audit logs) can work until the app stops being one.
--
--   ehms_owner     owns every table, sequence and function in public + smartrx; runs init_database / migrations
--                  (the app's DATABASE_ADMIN_URL). LOGIN, but not a superuser and it does not bypass row-level security.
--   ehms_app_user  the web app's runtime role (DATABASE_URL). May read and write rows, nothing else: it owns nothing,
--                  cannot create/alter/drop/truncate, cannot bypass row-level security, is not a superuser.
--
-- Run ONCE per database, as a superuser, from a shell where the passwords are not echoed into a history file:
--
--   psql -v ON_ERROR_STOP=1 -d hospai \
--        -v app_password="$EHMS_APP_PASSWORD" -v owner_password="$EHMS_OWNER_PASSWORD" \
--        -f deploy/db/01_runtime_role.sql
--
-- Safe to re-run: roles are created if missing (and their passwords refreshed), ownership and grants are re-applied.
-- Nothing here deletes data. Take a backup first anyway (pg_dump -Fc).

\set ON_ERROR_STOP on
\if :{?app_password}
\else
  \echo 'app_password is required: -v app_password=...'
  \quit
\endif
\if :{?owner_password}
\else
  \echo 'owner_password is required: -v owner_password=...'
  \quit
\endif

\echo '== roles'
SELECT format('CREATE ROLE ehms_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L', :'owner_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehms_owner') \gexec
SELECT format('ALTER ROLE ehms_owner PASSWORD %L', :'owner_password') \gexec

SELECT format('CREATE ROLE ehms_app_user LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION PASSWORD %L', :'app_password')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehms_app_user') \gexec
SELECT format('ALTER ROLE ehms_app_user PASSWORD %L', :'app_password') \gexec

-- Whatever the connection pooler or the driver sends, every session of these roles is UTC (timestamps are stored and
-- labelled "Z"). A role setting survives PgBouncer, which does not forward the "options" startup parameter.
ALTER ROLE ehms_app_user SET timezone = 'GMT';
ALTER ROLE ehms_owner    SET timezone = 'GMT';
-- A runaway query must not hold a pooled connection forever.
ALTER ROLE ehms_app_user SET statement_timeout = '120s';
ALTER ROLE ehms_app_user SET idle_in_transaction_session_timeout = '60s';

-- Fail loudly if a role somehow has more power than intended (e.g. it already existed with different attributes).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('ehms_app_user', 'ehms_owner') AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb)) THEN
    RAISE EXCEPTION 'ehms_app_user / ehms_owner must not be superuser, bypass row-level security, or create roles/databases';
  END IF;
END $$;

\echo '== schema and extension that need a superuser or must exist before the grants below'
-- SmartRx migration 025 uses pgvector. "vector" is not a trusted extension, so ehms_owner cannot create it: do it here.
-- The server must ship pgvector (image pgvector/pgvector:pg16, or the postgresql-16-pgvector package).
CREATE EXTENSION IF NOT EXISTS vector;
-- A new database has no smartrx schema yet; the ownership and privilege statements below name it.
CREATE SCHEMA IF NOT EXISTS smartrx;

\echo '== ownership (tables, sequences, functions, schemas)'
SELECT format('GRANT CONNECT ON DATABASE %I TO ehms_owner, ehms_app_user', current_database()) \gexec
-- Migrations may add schemas, and PostgreSQL checks this privilege even for "CREATE SCHEMA IF NOT EXISTS". Owner only.
SELECT format('GRANT CREATE ON DATABASE %I TO ehms_owner', current_database()) \gexec
SELECT format('REVOKE CREATE ON DATABASE %I FROM ehms_app_user', current_database()) \gexec
-- the superuser running this must be able to hand objects to ehms_owner
GRANT ehms_owner TO CURRENT_USER;

DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT nspname FROM pg_namespace WHERE nspname IN ('public', 'smartrx') LOOP
    EXECUTE format('ALTER SCHEMA %I OWNER TO ehms_owner', r.nspname);
  END LOOP;
  -- ordinary and partitioned tables
  FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'smartrx') AND c.relkind IN ('r', 'p') AND NOT c.relispartition LOOP
    EXECUTE format('ALTER TABLE %I.%I OWNER TO ehms_owner', r.nspname, r.relname);
  END LOOP;
  -- sequences that no column owns (owned ones followed their table)
  FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'smartrx') AND c.relkind = 'S' LOOP
    EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO ehms_owner', r.nspname, r.relname);
  END LOOP;
  FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'smartrx') AND c.relkind IN ('v', 'm') LOOP
    EXECUTE format('ALTER TABLE %I.%I OWNER TO ehms_owner', r.nspname, r.relname);
  END LOOP;
  -- functions and procedures of ours (not those an extension owns)
  FOR r IN SELECT n.nspname, p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname IN ('public', 'smartrx') AND p.prokind IN ('f', 'p')
              AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e') LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO ehms_owner', r.sig);
  END LOOP;
END $$;

\echo '== runtime privileges (rows only)'
GRANT USAGE ON SCHEMA public, smartrx TO ehms_app_user;
-- nobody but the owner creates objects in these schemas
REVOKE CREATE ON SCHEMA public, smartrx FROM PUBLIC;
REVOKE CREATE ON SCHEMA public, smartrx FROM ehms_app_user;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES    IN SCHEMA public, smartrx TO ehms_app_user;
GRANT USAGE, SELECT, UPDATE          ON ALL SEQUENCES IN SCHEMA public, smartrx TO ehms_app_user;
GRANT EXECUTE                        ON ALL FUNCTIONS IN SCHEMA public, smartrx TO ehms_app_user;
-- no TRUNCATE, REFERENCES, TRIGGER, CREATE: those stay with the owner.

-- Tables, sequences and functions the owner creates later (init_database, migrations) are usable by the runtime role at once.
ALTER DEFAULT PRIVILEGES FOR ROLE ehms_owner IN SCHEMA public, smartrx GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES    TO ehms_app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE ehms_owner IN SCHEMA public, smartrx GRANT USAGE, SELECT, UPDATE          ON SEQUENCES TO ehms_app_user;
ALTER DEFAULT PRIVILEGES FOR ROLE ehms_owner IN SCHEMA public, smartrx GRANT EXECUTE                        ON FUNCTIONS TO ehms_app_user;

-- The owner works in both schemas.
GRANT ALL ON ALL TABLES    IN SCHEMA public, smartrx TO ehms_owner;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public, smartrx TO ehms_owner;

\echo '== check'
SELECT rolname, rolsuper AS superuser, rolbypassrls AS bypass_rls, rolcreaterole AS create_role, rolcreatedb AS create_db
  FROM pg_roles WHERE rolname IN ('ehms_app_user', 'ehms_owner') ORDER BY rolname;
SELECT pg_get_userbyid(c.relowner) AS owner, count(*) AS tables
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname IN ('public', 'smartrx') AND c.relkind IN ('r', 'p') GROUP BY 1;
