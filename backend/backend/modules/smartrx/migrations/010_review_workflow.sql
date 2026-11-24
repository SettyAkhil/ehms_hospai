-- Web review workflow: rules are submitted with a citation, verified mechanically, approved by a DIFFERENT logged-in user,
-- and only then become live. Approved submissions are re-applied on every knowledge reload, so they survive the CSV ingest.

CREATE TABLE IF NOT EXISTS smartrx.rule_submission (
    id BIGSERIAL PRIMARY KEY,
    kind VARCHAR(20) NOT NULL CHECK (kind IN ('dose_limit','interaction','reproductive_risk','antibiotic_policy','clinical_rule')),
    payload JSONB NOT NULL,                       -- the rule fields exactly as validated
    rule_key TEXT NOT NULL,                       -- resolved identity of the rule (ids, not names): blocks duplicates
    source_id VARCHAR(40) NOT NULL,
    source_page VARCHAR(40) NOT NULL,
    source_quote TEXT NOT NULL,
    source_section TEXT,
    jurisdiction VARCHAR(14),
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','retired')),
    hospital_id INTEGER,
    submitted_by TEXT NOT NULL,                   -- display name
    submitted_by_id TEXT NOT NULL,                -- account id: the two-person rule is enforced on this
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_by TEXT,
    approved_by_id TEXT,
    approved_at TIMESTAMPTZ,
    decided_by TEXT,                              -- who rejected / retired
    decided_by_id TEXT,
    decided_at TIMESTAMPTZ,
    decision_note VARCHAR(500),
    CONSTRAINT chk_submission_two_people CHECK (approved_by_id IS NULL OR approved_by_id <> submitted_by_id),
    CONSTRAINT chk_submission_approved_fields CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_by_id IS NOT NULL AND approved_at IS NOT NULL)),
    CONSTRAINT chk_submission_decision_note CHECK (status NOT IN ('rejected','retired') OR (decision_note IS NOT NULL AND length(decision_note) >= 5))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_submission_active_rule ON smartrx.rule_submission (kind, rule_key) WHERE status IN ('pending','approved');
CREATE INDEX IF NOT EXISTS idx_submission_status ON smartrx.rule_submission (status, submitted_at DESC);

-- Clinical approvers named inside the app (administrators can always approve). Keyed by username.
CREATE TABLE IF NOT EXISTS smartrx.rule_approver (
    username TEXT PRIMARY KEY,
    display_name TEXT,
    added_by TEXT NOT NULL,
    added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    note VARCHAR(300)
);

-- A live rule that came from a submission points back to it (retiring a submission retires its live row).
ALTER TABLE smartrx.clinical_rules ADD COLUMN IF NOT EXISTS submission_id BIGINT;
ALTER TABLE smartrx.drug_interaction ADD COLUMN IF NOT EXISTS submission_id BIGINT;
ALTER TABLE smartrx.dose_limit ADD COLUMN IF NOT EXISTS submission_id BIGINT;
ALTER TABLE smartrx.reproductive_risk ADD COLUMN IF NOT EXISTS submission_id BIGINT;
ALTER TABLE smartrx.antibiotic_policy ADD COLUMN IF NOT EXISTS submission_id BIGINT;
