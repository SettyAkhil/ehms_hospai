-- Append-only record of what the prescriber DID about the safety check: swapped, changed the dose, removed a medicine,
-- overrode an alert, or sent while the check could not run. Identifiers and alert metadata only: no names, allergies,
-- lab values or free-text prescription content (same rule as 008_audit.sql).

CREATE TABLE IF NOT EXISTS smartrx.intervention_audit_log (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    hospital_id INTEGER,
    user_id TEXT,
    user_name TEXT,
    patient_id TEXT NOT NULL,
    encounter_id TEXT,
    alert_id VARCHAR(160),
    check_name VARCHAR(30),
    severity VARCHAR(10),
    drug_name VARCHAR(300),
    replacement_drug VARCHAR(300),
    action_taken VARCHAR(30) NOT NULL
        CHECK (action_taken IN ('SWAPPED','DOSE_ADJUSTED','REMOVED','OVERRIDDEN','ENGINE_UNAVAILABLE_OVERRIDE')),
    reason_code VARCHAR(40),
    reason_text VARCHAR(500),
    rule_set_version VARCHAR(40)
);
CREATE INDEX IF NOT EXISTS idx_intervention_patient ON smartrx.intervention_audit_log (hospital_id, patient_id, encounter_id, created_at DESC);

CREATE OR REPLACE FUNCTION smartrx.intervention_audit_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'smartrx.intervention_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_intervention_audit_immutable ON smartrx.intervention_audit_log;
CREATE TRIGGER trg_intervention_audit_immutable
    BEFORE UPDATE OR DELETE ON smartrx.intervention_audit_log
    FOR EACH ROW EXECUTE FUNCTION smartrx.intervention_audit_immutable();
