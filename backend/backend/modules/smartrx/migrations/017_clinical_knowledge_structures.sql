-- Stage 1: Missing versioned clinical knowledge structures (draft/approved/retired)
-- and append-only review queue history with `needs_change` status support.
-- Forward-only migration; do not edit after applying.

-- Allow clinicians to return a submission with `needs_change` during bulk review.
ALTER TABLE smartrx.rule_submission DROP CONSTRAINT IF EXISTS rule_submission_status_check;
ALTER TABLE smartrx.rule_submission
    ADD CONSTRAINT rule_submission_status_check
    CHECK (status IN ('pending', 'needs_change', 'approved', 'rejected', 'retired'));

-- Append-only history for every review queue action.
CREATE TABLE IF NOT EXISTS smartrx.rule_submission_history (
    id BIGSERIAL PRIMARY KEY,
    submission_id BIGINT NOT NULL REFERENCES smartrx.rule_submission (id),
    from_status VARCHAR(16),
    to_status VARCHAR(16) NOT NULL,
    reviewer_id TEXT NOT NULL,
    reviewer_name TEXT NOT NULL,
    note VARCHAR(500),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_submission_history_sub ON smartrx.rule_submission_history (submission_id, created_at);

-- Disease progression and complications
CREATE TABLE IF NOT EXISTS smartrx.disease_progression (
    id BIGSERIAL PRIMARY KEY,
    disease_code VARCHAR(40) NOT NULL,
    disease_name TEXT NOT NULL,
    stage_label VARCHAR(80),
    progression_text TEXT NOT NULL,
    complication_text TEXT,
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (disease_code, stage_label, source_id, source_page)
);

-- Disease-disease and disease-symptom relations
CREATE TABLE IF NOT EXISTS smartrx.disease_relation (
    id BIGSERIAL PRIMARY KEY,
    relation_type VARCHAR(24) NOT NULL CHECK (relation_type IN ('disease_disease', 'disease_symptom')),
    source_disease_code VARCHAR(40) NOT NULL,
    source_disease_name TEXT NOT NULL,
    target_key VARCHAR(80) NOT NULL,
    target_label TEXT NOT NULL,
    summary TEXT NOT NULL,
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (relation_type, source_disease_code, target_key, source_id)
);

-- Drug indications
CREATE TABLE IF NOT EXISTS smartrx.drug_indication (
    id BIGSERIAL PRIMARY KEY,
    drug_key VARCHAR(80) NOT NULL,
    drug_name TEXT NOT NULL,
    indication_code VARCHAR(40) NOT NULL,
    indication_name TEXT NOT NULL,
    line_of_therapy VARCHAR(40),
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (drug_key, indication_code, source_id)
);

-- Drug-disease interactions
CREATE TABLE IF NOT EXISTS smartrx.drug_disease_interaction (
    id BIGSERIAL PRIMARY KEY,
    drug_key VARCHAR(80) NOT NULL,
    drug_name TEXT NOT NULL,
    disease_code VARCHAR(40) NOT NULL,
    disease_name TEXT NOT NULL,
    severity VARCHAR(16) NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    effect_summary TEXT NOT NULL,
    recommendation TEXT,
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (drug_key, disease_code, source_id)
);

-- Drug adverse effects with typical onset
CREATE TABLE IF NOT EXISTS smartrx.drug_adverse_effect (
    id BIGSERIAL PRIMARY KEY,
    drug_key VARCHAR(80) NOT NULL,
    drug_name TEXT NOT NULL,
    adverse_effect TEXT NOT NULL,
    typical_onset VARCHAR(80),
    severity VARCHAR(16) NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (drug_key, adverse_effect, source_id)
);

-- Monitoring requirements
CREATE TABLE IF NOT EXISTS smartrx.drug_monitoring (
    id BIGSERIAL PRIMARY KEY,
    drug_key VARCHAR(80) NOT NULL,
    drug_name TEXT NOT NULL,
    parameter_name TEXT NOT NULL,
    frequency TEXT NOT NULL,
    rationale TEXT,
    applicability JSONB NOT NULL DEFAULT '{}'::jsonb,
    version VARCHAR(40) NOT NULL DEFAULT '1.0',
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    provenance VARCHAR(20) NOT NULL DEFAULT 'unreviewed' CHECK (provenance IN ('unreviewed', 'cited', 'verified')),
    status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'retired')),
    extracted_by TEXT NOT NULL,
    reviewed_by TEXT,
    approved_by TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (drug_key, parameter_name, source_id)
);
