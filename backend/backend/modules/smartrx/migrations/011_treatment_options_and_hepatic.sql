-- Treatment options (which medicines a national guideline lists for a diagnosis) and hepatic rules (what liver impairment changes).
-- Neither has seed data and neither has a CSV: every row exists because a person cited a guideline page and a different person approved it.

CREATE TABLE IF NOT EXISTS smartrx.treatment_option (
    id SERIAL PRIMARY KEY,
    diagnosis VARCHAR(200) NOT NULL,
    keywords TEXT,                                -- alternative names the diagnosis may be written as, separated by ; or ,
    icd10 VARCHAR(20),
    moiety_identifier VARCHAR(100) NOT NULL,
    role VARCHAR(12) NOT NULL CHECK (role IN ('first_line','alternative','adjunct','avoid')),
    applies_to VARCHAR(10) NOT NULL DEFAULT 'any' CHECK (applies_to IN ('any','adult','child')),
    note TEXT,
    source TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired'))
);
CREATE INDEX IF NOT EXISTS idx_treatment_option_moiety ON smartrx.treatment_option (moiety_identifier);

CREATE TABLE IF NOT EXISTS smartrx.hepatic_rule (
    id SERIAL PRIMARY KEY,
    moiety_identifier VARCHAR(100) NOT NULL,
    condition VARCHAR(24) NOT NULL CHECK (condition IN ('any_impairment','moderate_or_severe','severe','raised_enzymes')),
    severity VARCHAR(10) NOT NULL CHECK (severity IN ('critical','warning','info')),
    message TEXT NOT NULL,
    recommendation TEXT,
    source TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired'))
);
CREATE INDEX IF NOT EXISTS idx_hepatic_rule_moiety ON smartrx.hepatic_rule (moiety_identifier);

-- provenance columns and the same guarantees as every other knowledge table (see 005_provenance.sql)
DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['treatment_option','hepatic_rule']
    LOOP
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS provenance VARCHAR(16) NOT NULL DEFAULT ''unsourced''', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS source_id VARCHAR(40)', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS source_page VARCHAR(40)', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS source_section TEXT', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS source_quote TEXT', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS extracted_by VARCHAR(200)', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(200)', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS approved_by VARCHAR(200)', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ', t);
        EXECUTE format('ALTER TABLE smartrx.%I ADD COLUMN IF NOT EXISTS submission_id BIGINT', t);
        EXECUTE format($f$ALTER TABLE smartrx.%I ADD CONSTRAINT %I CHECK (provenance IN ('unsourced','cited','verified','hospital_policy'))$f$, t, 'chk_' || t || '_prov_values');
        EXECUTE format($f$ALTER TABLE smartrx.%I ADD CONSTRAINT %I CHECK (provenance <> 'verified' OR (
                           source_id IS NOT NULL AND source_page IS NOT NULL AND source_quote IS NOT NULL AND
                           reviewed_by IS NOT NULL AND approved_by IS NOT NULL AND reviewed_by <> approved_by))$f$, t, 'chk_' || t || '_prov_verified');
        EXECUTE format($f$ALTER TABLE smartrx.%I ADD CONSTRAINT %I CHECK (status <> 'approved' OR provenance <> 'unsourced')$f$, t, 'chk_' || t || '_approved_needs_source');
    END LOOP;
END $$;

-- the review workflow may now carry both kinds
ALTER TABLE smartrx.rule_submission DROP CONSTRAINT IF EXISTS rule_submission_kind_check;
ALTER TABLE smartrx.rule_submission ADD CONSTRAINT rule_submission_kind_check
    CHECK (kind IN ('dose_limit','interaction','reproductive_risk','antibiotic_policy','clinical_rule','treatment_option','hepatic_rule'));
