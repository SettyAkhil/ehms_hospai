-- EHMS: row-level security. The database itself refuses to show or change another hospital's rows.
--
-- Every table that carries an integer hospital_id gets one policy for the application's runtime role (ehms_app_user):
--
--     hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int
--
-- The application sets that setting at the start of every transaction (utils/database.py, set_config(..., true)). With no setting
-- (a code path that forgot the tenant) the value is NULL, the comparison is never true, and the query returns no rows and cannot
-- write any: fail closed. A query that forgets its own "WHERE hospital_id = ..." therefore still cannot cross hospitals.
--
--   * FORCE ROW LEVEL SECURITY: applies to the table owner as well, not only to other roles.
--   * ehms_owner has an explicit policy that allows everything: it is the schema/maintenance role (init_database, migrations,
--     the admin "Clean Slate" wipe) and carries no tenant. It is not a superuser and not BYPASSRLS, so this is visible and auditable.
--   * Any other role has no policy, so it sees nothing.
--   * The one thing that must work before the hospital is known, finding a session from its token, is the SECURITY DEFINER function
--     public.auth_resolve_session (created by init_database). It returns that one row and nothing else.
--
-- Run as a superuser or ehms_owner AFTER deploy/db/01_runtime_role.sql and after the application has created its tables
-- (init_database). Safe to re-run: re-run it whenever tables are added so they are covered too (tests/test_row_level_security.py
-- fails if a table with hospital_id is left unprotected).
--
--   psql -v ON_ERROR_STOP=1 -d hospai -f deploy/db/02_row_level_security.sql
--
-- Roll back one table:  ALTER TABLE public.<t> DISABLE ROW LEVEL SECURITY;   (and DROP POLICY tenant_isolation / owner_maintenance)
-- Take a backup first (pg_dump -Fc).

\set ON_ERROR_STOP on

\echo '== prerequisites'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehms_app_user') OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehms_owner') THEN
    RAISE EXCEPTION 'run deploy/db/01_runtime_role.sql first (ehms_app_user / ehms_owner are missing)';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ehms_app_user' AND (rolsuper OR rolbypassrls)) THEN
    RAISE EXCEPTION 'ehms_app_user must not be a superuser or have BYPASSRLS, or row-level security cannot apply to it';
  END IF;
  -- The narrow cross-hospital lookups the application needs before it knows a hospital (init_database creates them as the owner).
  -- Without them, login, logout, the public card link, the WhatsApp webhook and delivery receipts all find nothing once RLS is on.
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[
      'public.auth_resolve_session(text)', 'public.auth_end_session(text)', 'public.card_resolve_token(text)',
      'public.system_latest_patient_by_phone(text, text)', 'public.system_canonical_patients_by_phone(text)',
      'public.system_patient_hospital(integer)', 'public.system_apply_message_status(text, text, text)'
    ]) AS f WHERE to_regprocedure(f) IS NULL
  ) THEN
    RAISE EXCEPTION 'a required lookup function is missing: start the application once (init_database creates them) before enabling row-level security';
  END IF;
END $$;

\echo '== hospital-owned tables with no hospital_id'
-- These belong to one hospital but carry no column saying which (finance, payroll, attendance, theatres, lab vendors). The column's
-- DEFAULT is the request's hospital, so every existing INSERT keeps working unchanged and lands in the right hospital. Existing rows are
-- given the hospital only when there is exactly one; with several, guessing would be wrong, so the script stops and says so.
DO $$
DECLARE
  t text;
  hospitals integer;
  unassigned bigint;
BEGIN
  SELECT count(*) INTO hospitals FROM public.hospitals;
  FOREACH t IN ARRAY ARRAY['accounts_ledger', 'doctor_payouts', 'vendor_payments', 'payroll', 'attendance', 'ot_theatres', 'lab_vendors'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS hospital_id integer', t);
    EXECUTE format($d$ALTER TABLE public.%I ALTER COLUMN hospital_id SET DEFAULT NULLIF(current_setting('app.current_hospital_id', true), '')::int$d$, t);
    EXECUTE format('SELECT count(*) FROM public.%I WHERE hospital_id IS NULL', t) INTO unassigned;
    IF unassigned > 0 THEN
      IF hospitals = 1 THEN
        EXECUTE format('UPDATE public.%I SET hospital_id = (SELECT id FROM public.hospitals) WHERE hospital_id IS NULL', t);
      ELSE
        RAISE EXCEPTION '% has % rows with no hospital and there are % hospitals: assign hospital_id to them before enabling row-level security', t, unassigned, hospitals;
      END IF;
    END IF;
  END LOOP;
END $$;

\echo '== policies'
DO $$
DECLARE
  t record;
  protected integer := 0;
BEGIN
  FOR t IN
    SELECT c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'hospital_id' AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition
       AND a.atttypid = 'integer'::regtype
       -- the compliance logs get narrower, insert/select-only policies from utils/audit_partitions.py (applied by init_database)
       AND c.relname NOT IN ('audit_logs', 'emr_access_logs')
     ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t.table_name);

    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', t.table_name);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON public.%I AS PERMISSIVE FOR ALL TO ehms_app_user
                      USING (hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int)
                      WITH CHECK (hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int)$p$, t.table_name);

    EXECUTE format('DROP POLICY IF EXISTS owner_maintenance ON public.%I', t.table_name);
    EXECUTE format('CREATE POLICY owner_maintenance ON public.%I AS PERMISSIVE FOR ALL TO ehms_owner USING (true) WITH CHECK (true)', t.table_name);

    protected := protected + 1;
  END LOOP;
  RAISE NOTICE 'row-level security enabled and forced on % tables', protected;
END $$;

\echo '== child tables protected through their parent'
-- A row is visible to a hospital when the parent row it points at is visible to it. The parents already carry the hospital policy, so
-- "the parent is visible" means "the parent belongs to this hospital". A child that points at several parents is visible through any of
-- them. A child that points at nothing is invisible (fail closed). This list is the declared mapping: the script checks that every
-- table, column and type exists and matches, and that each parent is itself protected, before it applies anything.
CREATE TEMP TABLE _tenant_parent_map (child text, child_col text, parent text, parent_col text);
INSERT INTO _tenant_parent_map VALUES
  ('care_plans', 'patient_id', 'patients', 'patient_id'),
  ('clinical_notes', 'encounter_id', 'encounters', 'id'),            ('clinical_notes', 'patient_id', 'patients', 'patient_id'),
  ('clinical_orders', 'patient_id', 'patients', 'patient_id'),
  ('diagnosis_records', 'encounter_id', 'encounters', 'id'),         ('diagnosis_records', 'patient_id', 'patients', 'patient_id'),
  ('patient_vitals', 'encounter_id', 'encounters', 'id'),            ('patient_vitals', 'patient_id', 'patients', 'patient_id'),
  ('medical_history', 'patient_id', 'patients', 'patient_id'),
  ('icu_consults', 'patient_id', 'patients', 'patient_id'),          ('icu_flowsheets', 'patient_id', 'patients', 'patient_id'),
  ('icu_infusions', 'patient_id', 'patients', 'patient_id'),         ('icu_io_records', 'patient_id', 'patients', 'patient_id'),
  ('icu_lab_results', 'patient_id', 'patients', 'patient_id'),       ('icu_rass_scores', 'patient_id', 'patients', 'patient_id'),
  ('icu_ventilator_settings', 'patient_id', 'patients', 'patient_id'),
  ('ot_cases', 'patient_id', 'patients', 'patient_id'),              ('ot_surgeries', 'patient_id', 'patients', 'patient_id'),
  ('certificates', 'patient_id', 'patients', 'patient_id'),          ('insurance_verifications', 'patient_id', 'patients', 'patient_id'),
  ('medication_schedules', 'patient_id', 'patients', 'patient_id'),  ('observation_notes', 'patient_id', 'patients', 'patient_id'),
  ('patient_movements', 'patient_id', 'patients', 'patient_id'),
  ('invoice_items', 'invoice_id', 'invoices', 'id'),                 ('insurance_claims', 'invoice_id', 'invoices', 'id'),
  ('fa_depreciation', 'asset_id', 'fa_assets', 'id'),                ('fa_depreciation', 'journal_id', 'gl_journals', 'id'),
  ('fa_depreciation', 'period_id', 'gl_periods', 'id'),
  ('gl_allocations', 'journal_id', 'gl_journals', 'id'),             ('gl_allocations', 'open_item_id', 'gl_open_items', 'id');

DO $$
DECLARE
  child_tbl text;
  m record;
  using_expr text;
  orphan_expr text;
  orphans bigint;
  protected integer := 0;
BEGIN
  -- the mapping must match the schema exactly, or nothing is applied
  FOR m IN SELECT * FROM _tenant_parent_map LOOP
    IF to_regclass('public.' || m.child) IS NULL THEN CONTINUE; END IF;      -- a table this installation does not have
    IF to_regclass('public.' || m.parent) IS NULL THEN RAISE EXCEPTION 'parent table % of % does not exist', m.parent, m.child; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid = ('public.' || m.parent)::regclass AND relrowsecurity AND relforcerowsecurity) THEN
      RAISE EXCEPTION 'parent % is not protected by row-level security, so % cannot be protected through it', m.parent, m.child;
    END IF;
    IF (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = m.child AND column_name = m.child_col)
       IS DISTINCT FROM
       (SELECT data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = m.parent AND column_name = m.parent_col) THEN
      RAISE EXCEPTION '%.% and %.% are missing or have different types', m.child, m.child_col, m.parent, m.parent_col;
    END IF;
  END LOOP;

  FOR child_tbl IN SELECT DISTINCT c.child FROM _tenant_parent_map c WHERE to_regclass('public.' || c.child) IS NOT NULL ORDER BY 1 LOOP
    SELECT string_agg(format('EXISTS (SELECT 1 FROM public.%I p WHERE p.%I = %I.%I)', mp.parent, mp.parent_col, mp.child, mp.child_col), ' OR '),
           string_agg(format('EXISTS (SELECT 1 FROM public.%I p WHERE p.%I = c.%I)', mp.parent, mp.parent_col, mp.child_col), ' OR ')
      INTO using_expr, orphan_expr
      FROM _tenant_parent_map mp WHERE mp.child = child_tbl;

    EXECUTE format('SELECT count(*) FROM public.%I c WHERE NOT (%s)', child_tbl, orphan_expr) INTO orphans;
    IF orphans > 0 THEN
      RAISE WARNING '% has % rows that point at no parent: they will be invisible to every hospital until repaired', child_tbl, orphans;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', child_tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', child_tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON public.%I', child_tbl);
    EXECUTE format('CREATE POLICY tenant_isolation ON public.%I AS PERMISSIVE FOR ALL TO ehms_app_user USING (%s) WITH CHECK (%s)', child_tbl, using_expr, using_expr);
    EXECUTE format('DROP POLICY IF EXISTS owner_maintenance ON public.%I', child_tbl);
    EXECUTE format('CREATE POLICY owner_maintenance ON public.%I AS PERMISSIVE FOR ALL TO ehms_owner USING (true) WITH CHECK (true)', child_tbl);
    protected := protected + 1;
  END LOOP;
  RAISE NOTICE 'row-level security enabled through the parent on % child tables', protected;
END $$;

DROP TABLE _tenant_parent_map;

\echo '== SmartRx patient and hospital data'
-- SmartRx keeps its reviewed knowledge in installation-wide tables (rules, interactions, catalogue: not owned by a hospital) and a few
-- tables of its own that DO hold a hospital's data. Those get the same policy as everything else.
DO $$
DECLARE
  t text;
  tenant text := $e$hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int$e$;
BEGIN
  FOREACH t IN ARRAY ARRAY['evaluation_log', 'alert_override', 'patient_allergy', 'hospital_formulary'] LOOP
    IF to_regclass('smartrx.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE smartrx.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE smartrx.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON smartrx.%I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON smartrx.%I AS PERMISSIVE FOR ALL TO ehms_app_user USING (%s) WITH CHECK (%s)', t, tenant, tenant);
    EXECUTE format('DROP POLICY IF EXISTS owner_maintenance ON smartrx.%I', t);
    EXECUTE format('CREATE POLICY owner_maintenance ON smartrx.%I AS PERMISSIVE FOR ALL TO ehms_owner USING (true) WITH CHECK (true)', t);
    IF NOT EXISTS (SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
                    WHERE i.indrelid = ('smartrx.' || t)::regclass AND a.attname = 'hospital_id') THEN
      EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON smartrx.%I (hospital_id)', left('idx_' || t || '_hospital', 63), t);
    END IF;
  END LOOP;

  -- Antibiotic policy: a row with no hospital is the installation-wide default, a row with a hospital is that hospital's override.
  -- Every hospital reads the defaults and its own overrides; it can only write its own. Only the owner (knowledge load) writes defaults.
  IF to_regclass('smartrx.antibiotic_policy') IS NOT NULL THEN
    ALTER TABLE smartrx.antibiotic_policy ENABLE ROW LEVEL SECURITY;
    ALTER TABLE smartrx.antibiotic_policy FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS tenant_isolation ON smartrx.antibiotic_policy;
    DROP POLICY IF EXISTS tenant_write ON smartrx.antibiotic_policy;
    DROP POLICY IF EXISTS owner_maintenance ON smartrx.antibiotic_policy;
    CREATE POLICY tenant_isolation ON smartrx.antibiotic_policy AS PERMISSIVE FOR SELECT TO ehms_app_user
      USING (hospital_id IS NULL OR hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int);
    CREATE POLICY tenant_write ON smartrx.antibiotic_policy AS PERMISSIVE FOR ALL TO ehms_app_user
      USING (hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int)
      WITH CHECK (hospital_id = NULLIF(current_setting('app.current_hospital_id', true), '')::int);
    CREATE POLICY owner_maintenance ON smartrx.antibiotic_policy AS PERMISSIVE FOR ALL TO ehms_owner USING (true) WITH CHECK (true);
  END IF;
  RAISE NOTICE 'row-level security enabled on the SmartRx hospital tables';
END $$;

\echo '== indexes for the policy'
-- Every policy filters on hospital_id, so a table without an index that starts with it scans everything to answer even a one-hospital
-- query. Add one wherever it is missing (the compliance logs index it with their time column in utils/audit_partitions.py).
DO $$
DECLARE
  t record;
  made integer := 0;
BEGIN
  FOR t IN
    SELECT c.oid, c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'hospital_id' AND NOT a.attisdropped AND a.atttypid = 'integer'::regtype
     WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relispartition
       AND c.relname NOT IN ('audit_logs', 'emr_access_logs')
       AND NOT EXISTS (
         SELECT 1 FROM pg_index i JOIN pg_attribute ia ON ia.attrelid = i.indrelid AND ia.attnum = i.indkey[0]
          WHERE i.indrelid = c.oid AND ia.attname = 'hospital_id')
  LOOP
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (hospital_id)', left('idx_' || t.relname || '_hospital', 63), t.relname);
    made := made + 1;
  END LOOP;
  RAISE NOTICE 'hospital_id indexes added on % tables', made;
END $$;

\echo '== check'
SELECT count(*) FILTER (WHERE c.relrowsecurity AND c.relforcerowsecurity) AS protected_tables,
       count(*) FILTER (WHERE NOT (c.relrowsecurity AND c.relforcerowsecurity)) AS unprotected_tables_with_hospital_id
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'hospital_id' AND NOT a.attisdropped AND a.atttypid = 'integer'::regtype
 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relispartition;

SELECT polname AS policy, count(*) AS tables FROM pg_policy GROUP BY 1 ORDER BY 1;

-- What is still outside row-level security, and why. Each is global to the installation, not owned by one hospital.
-- (public schema; the SmartRx knowledge tables are installation-wide by design, and rule_submission is the review workflow for that knowledge.)
SELECT t.tablename AS not_protected,
       CASE t.tablename
         WHEN 'hospitals' THEN 'the registry of hospitals itself (login looks a hospital up by code)'
         WHEN 'whatsapp_settings' THEN 'one installation-wide provider configuration'
         WHEN 'whatsapp_templates' THEN 'installation-wide message templates'
         WHEN 'whatsapp_media' THEN 'files fetched by providers through an unguessable token'
         WHEN 'patient_feedback' THEN 'matched to replies by phone number across hospitals (the webhook has no hospital until it finds the patient)'
         ELSE 'NOT EXPECTED: add hospital_id or a parent mapping'
       END AS reason
  FROM pg_tables t
  JOIN pg_class c ON c.relname = t.tablename AND c.relnamespace = 'public'::regnamespace
 WHERE t.schemaname = 'public' AND NOT c.relrowsecurity AND NOT c.relispartition
 ORDER BY 1;
