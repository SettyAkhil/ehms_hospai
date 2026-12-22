-- Stage 3 & Stage 5 additive columns on smartrx.ai_review_session.
-- Never edit 016_ai_review_sessions.sql (checksum-locked).
ALTER TABLE smartrx.ai_review_session
    ADD COLUMN IF NOT EXISTS context_snapshot JSONB,
    ADD COLUMN IF NOT EXISTS async_job_id TEXT,
    ADD COLUMN IF NOT EXISTS validation_rejects INTEGER NOT NULL DEFAULT 0;
