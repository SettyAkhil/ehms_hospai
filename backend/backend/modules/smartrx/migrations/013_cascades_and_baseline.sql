-- UC-2.1 (Prescribing Cascades) and UC-7 (Congenital / Baseline Condition Reconciliation).

CREATE TABLE IF NOT EXISTS smartrx.prescribing_cascade (
    id SERIAL PRIMARY KEY,
    trigger_kind VARCHAR(20) NOT NULL CHECK (trigger_kind IN ('substance','drug_class')),
    trigger_ref VARCHAR(100) NOT NULL,
    cascade_kind VARCHAR(20) NOT NULL CHECK (cascade_kind IN ('substance','drug_class')),
    cascade_ref VARCHAR(100) NOT NULL,
    adverse_effect VARCHAR(200) NOT NULL,
    severity VARCHAR(10) NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical','warning','info')),
    message TEXT NOT NULL,
    recommendation TEXT,
    source TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired'))
);
CREATE INDEX IF NOT EXISTS idx_prescribing_cascade_trigger ON smartrx.prescribing_cascade (trigger_ref);

CREATE TABLE IF NOT EXISTS smartrx.baseline_condition (
    id SERIAL PRIMARY KEY,
    condition_code VARCHAR(60) NOT NULL,
    condition_name VARCHAR(200) NOT NULL,
    target_kind VARCHAR(20) NOT NULL DEFAULT 'substance' CHECK (target_kind IN ('substance','drug_class')),
    target_ref VARCHAR(100) NOT NULL,
    severity VARCHAR(10) NOT NULL DEFAULT 'critical' CHECK (severity IN ('critical','warning','info')),
    message TEXT NOT NULL,
    recommendation TEXT,
    source TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','retired'))
);
CREATE INDEX IF NOT EXISTS idx_baseline_condition_code ON smartrx.baseline_condition (condition_code);

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['prescribing_cascade','baseline_condition']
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

ALTER TABLE smartrx.rule_submission DROP CONSTRAINT IF EXISTS rule_submission_kind_check;
ALTER TABLE smartrx.rule_submission ADD CONSTRAINT rule_submission_kind_check
    CHECK (kind IN ('dose_limit','interaction','reproductive_risk','antibiotic_policy','clinical_rule','treatment_option','hepatic_rule','prescribing_cascade','baseline_condition'));
