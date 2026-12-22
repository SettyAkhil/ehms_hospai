-- One row per AI case review: what was asked (a minimised snapshot, no names), what came back, which model answered and what the doctor
-- decided. The snapshot and report are written once and never edited; only `status` moves (current -> stale when the prescription or the
-- patient's context changes, so an old review is never shown against a newer prescription).
CREATE TABLE IF NOT EXISTS smartrx.ai_review_session (
    id UUID PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    hospital_id INTEGER NOT NULL,
    user_id TEXT,
    patient_id TEXT NOT NULL,
    encounter_id TEXT,
    status VARCHAR(12) NOT NULL DEFAULT 'current' CHECK (status IN ('current', 'stale')),
    context_sha256 VARCHAR(64) NOT NULL,
    rule_set_version VARCHAR(40),
    engine_version VARCHAR(40),
    ai_model VARCHAR(200),
    ai_status VARCHAR(20) NOT NULL,
    ai_latency_ms INTEGER,
    snapshot JSONB NOT NULL,
    report JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_review_session_patient ON smartrx.ai_review_session (hospital_id, patient_id, encounter_id, created_at DESC);

CREATE TABLE IF NOT EXISTS smartrx.ai_review_decision (
    id BIGSERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    session_id UUID NOT NULL REFERENCES smartrx.ai_review_session (id),
    hospital_id INTEGER NOT NULL,
    user_id TEXT,
    decision VARCHAR(24) NOT NULL CHECK (decision IN ('acknowledged', 'accepted_suggestion', 'modified_prescription', 'dismissed')),
    note VARCHAR(500)
);
CREATE INDEX IF NOT EXISTS idx_ai_review_decision_session ON smartrx.ai_review_decision (session_id, created_at);
