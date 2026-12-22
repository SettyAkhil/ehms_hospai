-- SmartRx V3: Multi-source knowledge, clinical terminology, hybrid RAG observability,
-- knowledge gaps, clinical fact versioning, note auditing, identity reconciliation,
-- and full rule governance lifecycle.
-- Forward-only migration; do not edit after applying.

-- 1. Extend rule_submission status lifecycle to include DRAFT -> UNDER_REVIEW -> APPROVED -> ACTIVE -> SUPERSEDED / DISABLED
ALTER TABLE smartrx.rule_submission DROP CONSTRAINT IF EXISTS rule_submission_status_check;
ALTER TABLE smartrx.rule_submission
    ADD CONSTRAINT rule_submission_status_check
    CHECK (status IN (
        'draft', 'pending', 'under_review', 'needs_change',
        'approved', 'active', 'rejected', 'retired', 'superseded', 'disabled'
    ));

ALTER TABLE smartrx.rule_submission
    ADD COLUMN IF NOT EXISTS effective_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS review_due_date TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS published_by TEXT,
    ADD COLUMN IF NOT EXISTS superseded_by_id BIGINT,
    ADD COLUMN IF NOT EXISTS applicability_conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS exclusion_conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS evidence_type VARCHAR(40) NOT NULL DEFAULT 'guideline';

-- 2. Source licensing & sync registry
CREATE TABLE IF NOT EXISTS smartrx.knowledge_source_registry (
    source_id VARCHAR(64) PRIMARY KEY,
    source_name TEXT NOT NULL,
    adapter_type VARCHAR(40) NOT NULL, -- rxnorm | dailymed | openfda | icmr | who | nice | pubmed | hospital_protocol | smartrx_dataset
    jurisdiction VARCHAR(32) NOT NULL DEFAULT 'India',
    license_type VARCHAR(80) NOT NULL DEFAULT 'public_official_api',
    commercial_use_permitted BOOLEAN NOT NULL DEFAULT TRUE,
    attribution_required BOOLEAN NOT NULL DEFAULT TRUE,
    api_endpoint TEXT,
    current_version VARCHAR(80),
    last_synced_at TIMESTAMPTZ,
    last_sync_status VARCHAR(24) NOT NULL DEFAULT 'never', -- never | ok | partial | failed | unavailable
    last_sync_error TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Clinical terminology concepts & synonyms (ICD-10, ICD-11, SNOMED CT, RxNorm, ATC, Local)
CREATE TABLE IF NOT EXISTS smartrx.clinical_terminology_concept (
    concept_id VARCHAR(80) PRIMARY KEY,
    concept_type VARCHAR(24) NOT NULL CHECK (concept_type IN ('disease', 'medicine', 'ingredient', 'drug_class', 'investigation')),
    canonical_name TEXT NOT NULL,
    icd10_code VARCHAR(24),
    icd11_code VARCHAR(24),
    snomed_code VARCHAR(32),
    rxnorm_cui VARCHAR(32),
    atc_code VARCHAR(24),
    local_code VARCHAR(64),
    parent_concept_id VARCHAR(80),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_term_concept_type_name ON smartrx.clinical_terminology_concept (concept_type, LOWER(canonical_name));
CREATE INDEX IF NOT EXISTS idx_term_concept_icd10 ON smartrx.clinical_terminology_concept (LOWER(icd10_code)) WHERE icd10_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS smartrx.clinical_terminology_synonym (
    id BIGSERIAL PRIMARY KEY,
    concept_id VARCHAR(80) NOT NULL REFERENCES smartrx.clinical_terminology_concept (concept_id) ON DELETE CASCADE,
    synonym TEXT NOT NULL,
    synonym_norm TEXT NOT NULL,
    synonym_type VARCHAR(24) NOT NULL DEFAULT 'synonym', -- synonym | abbreviation | brand | salt | spelling_variant
    is_preferred BOOLEAN NOT NULL DEFAULT FALSE,
    source_id VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (concept_id, synonym_norm)
);
CREATE INDEX IF NOT EXISTS idx_term_synonym_norm ON smartrx.clinical_terminology_synonym (synonym_norm);

-- 4. Unified Evidence Passages & Structured Drug Indications
CREATE TABLE IF NOT EXISTS smartrx.clinical_evidence_record (
    evidence_id VARCHAR(96) PRIMARY KEY,
    source_id VARCHAR(64) NOT NULL,
    source_version VARCHAR(64) NOT NULL DEFAULT '1.0',
    document_identifier TEXT NOT NULL,
    section_or_page VARCHAR(80),
    supporting_text TEXT NOT NULL,
    medicine_concepts JSONB NOT NULL DEFAULT '[]'::jsonb,
    disease_concepts JSONB NOT NULL DEFAULT '[]'::jsonb,
    applicable_population VARCHAR(80) NOT NULL DEFAULT 'all',
    applicability_conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
    exclusion_conditions JSONB NOT NULL DEFAULT '{}'::jsonb,
    evidence_type VARCHAR(40) NOT NULL DEFAULT 'guideline', -- guideline | drug_label | systematic_review | rct | observational | hospital_protocol | dataset_rule
    approval_status VARCHAR(24) NOT NULL DEFAULT 'draft' CHECK (approval_status IN ('draft', 'under_review', 'approved', 'active', 'superseded', 'disabled', 'rejected')),
    jurisdiction VARCHAR(32) NOT NULL DEFAULT 'India',
    effective_date TIMESTAMPTZ,
    review_date TIMESTAMPTZ,
    superseded_by VARCHAR(96),
    tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', COALESCE(document_identifier, '') || ' ' || COALESCE(supporting_text, ''))) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_evidence_tsv ON smartrx.clinical_evidence_record USING GIN (tsv);
CREATE INDEX IF NOT EXISTS idx_evidence_status ON smartrx.clinical_evidence_record (approval_status, evidence_type);

-- 5. Deduplicated Knowledge Gaps
CREATE TABLE IF NOT EXISTS smartrx.knowledge_gap (
    id BIGSERIAL PRIMARY KEY,
    gap_key VARCHAR(180) UNIQUE NOT NULL,
    hospital_id VARCHAR(64),
    medicine_identifier TEXT,
    ingredient_identifier TEXT,
    diagnosis_concept TEXT,
    missing_category VARCHAR(48) NOT NULL, -- medicine_mapping | diagnosis_mapping | indication | dose_rule | interaction | renal | hepatic | pregnancy | guideline | investigation
    attempted_strategies JSONB NOT NULL DEFAULT '[]'::jsonb,
    available_sources JSONB NOT NULL DEFAULT '[]'::jsonb,
    failure_reason TEXT NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    clinical_importance VARCHAR(16) NOT NULL DEFAULT 'medium' CHECK (clinical_importance IN ('low', 'medium', 'high', 'critical')),
    affected_encounters INTEGER NOT NULL DEFAULT 1,
    formulary_item BOOLEAN NOT NULL DEFAULT FALSE,
    required_action VARCHAR(64) NOT NULL DEFAULT 'clinical_review',
    status VARCHAR(24) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved', 'dismissed')),
    resolved_by TEXT,
    resolved_at TIMESTAMPTZ,
    first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_knowledge_gap_status_prio ON smartrx.knowledge_gap (status, clinical_importance, occurrence_count DESC);

-- 6. Retrieval Observability Logs (No patient PII!)
CREATE TABLE IF NOT EXISTS smartrx.knowledge_retrieval_log (
    id BIGSERIAL PRIMARY KEY,
    correlation_id VARCHAR(64) NOT NULL,
    retrieval_request_id VARCHAR(64) NOT NULL,
    hospital_id VARCHAR(64),
    medicine_concept TEXT,
    diagnosis_concept TEXT,
    retrieval_category VARCHAR(48) NOT NULL,
    attempted_strategies JSONB NOT NULL DEFAULT '[]'::jsonb,
    retrieved_count INTEGER NOT NULL DEFAULT 0,
    applicable_count INTEGER NOT NULL DEFAULT 0,
    approved_count INTEGER NOT NULL DEFAULT 0,
    excluded_count INTEGER NOT NULL DEFAULT 0,
    exclusion_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    source_version VARCHAR(64),
    error_status VARCHAR(32) NOT NULL DEFAULT 'ok', -- ok | partial | timeout | source_unavailable | error
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_retrieval_log_created ON smartrx.knowledge_retrieval_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_retrieval_log_corr ON smartrx.knowledge_retrieval_log (correlation_id);

-- 7. Encounter-scoped Clinical Fact Versioning
CREATE TABLE IF NOT EXISTS smartrx.clinical_fact_version (
    id BIGSERIAL PRIMARY KEY,
    fact_uid VARCHAR(96) NOT NULL,
    hospital_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL,
    encounter_id VARCHAR(64),
    version INTEGER NOT NULL DEFAULT 1,
    fact_type VARCHAR(40) NOT NULL, -- allergy | diagnosis | vital | lab | medication | condition | pregnancy | lactation | clinical_answer
    fact_key TEXT NOT NULL,
    value_json JSONB NOT NULL,
    source_origin VARCHAR(40) NOT NULL, -- consultation | clinician_typed | nurse_vitals | lab_result | patient_reported | emr_history
    verification_status VARCHAR(24) NOT NULL CHECK (verification_status IN ('VERIFIED', 'PATIENT_REPORTED', 'CLINICIAN_REPORTED', 'MISSING', 'CONFLICTING', 'REJECTED')),
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    reason TEXT,
    is_current BOOLEAN NOT NULL DEFAULT TRUE,
    invalidated_review_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinical_fact_encounter ON smartrx.clinical_fact_version (hospital_id, patient_id, encounter_id, is_current);
CREATE INDEX IF NOT EXISTS idx_clinical_fact_uid ON smartrx.clinical_fact_version (fact_uid, version DESC);

-- 8. Versioned Clinical Note Audit
CREATE TABLE IF NOT EXISTS smartrx.clinical_note_audit (
    id BIGSERIAL PRIMARY KEY,
    hospital_id VARCHAR(64) NOT NULL,
    patient_id VARCHAR(64) NOT NULL,
    encounter_id VARCHAR(64) NOT NULL,
    event_type VARCHAR(48) NOT NULL, -- CLINICAL_NOTE_CREATED | CLINICAL_NOTE_EDITED | CLINICAL_NOTE_VERIFIED | CLINICAL_FACT_RECONCILED | MEDICATION_MAPPING_CONFIRMED | KNOWLEDGE_RETRIEVAL_COMPLETED | KNOWLEDGE_GAP_DETECTED | RULE_VERSION_CHANGED
    original_note JSONB,
    corrected_note JSONB,
    changed_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
    clinical_fact_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinical_note_audit_enc ON smartrx.clinical_note_audit (hospital_id, encounter_id, created_at DESC);

-- 9. Authorised Encounter Patient Identity Reconciliation
CREATE TABLE IF NOT EXISTS smartrx.encounter_identity_reconciliation (
    id BIGSERIAL PRIMARY KEY,
    hospital_id VARCHAR(64) NOT NULL,
    encounter_id VARCHAR(64) NOT NULL,
    original_patient_id VARCHAR(64) NOT NULL,
    corrected_patient_id VARCHAR(64) NOT NULL,
    reason TEXT NOT NULL,
    affected_documents JSONB NOT NULL DEFAULT '[]'::jsonb,
    invalidated_actions JSONB NOT NULL DEFAULT '[]'::jsonb,
    status VARCHAR(24) NOT NULL DEFAULT 'applied' CHECK (status IN ('pending', 'applied', 'rejected')),
    actor_id TEXT NOT NULL,
    actor_name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_identity_recon_enc ON smartrx.encounter_identity_reconciliation (hospital_id, encounter_id, created_at DESC);
