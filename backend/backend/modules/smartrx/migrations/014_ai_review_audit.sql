-- Every AI review attempt is logged with the model that answered, the SHA-256 of the exact prompt, how long it took and how it ended.
-- The deterministic safety check keeps its own rows and its own duration_ms; AI rows leave duration_ms empty so its percentiles stay true.
ALTER TABLE smartrx.evaluation_log ALTER COLUMN mode TYPE VARCHAR(12);
ALTER TABLE smartrx.evaluation_log DROP CONSTRAINT IF EXISTS chk_evaluation_log_mode;
ALTER TABLE smartrx.evaluation_log ADD CONSTRAINT chk_evaluation_log_mode CHECK (mode IN ('live', 'shadow', 'ai_review'));
ALTER TABLE smartrx.evaluation_log
    ADD COLUMN IF NOT EXISTS ai_model VARCHAR(200),
    ADD COLUMN IF NOT EXISTS ai_prompt_sha256 VARCHAR(64),
    ADD COLUMN IF NOT EXISTS ai_latency_ms INTEGER,
    ADD COLUMN IF NOT EXISTS ai_status VARCHAR(20);
CREATE INDEX IF NOT EXISTS idx_eval_log_ai ON smartrx.evaluation_log (evaluated_at DESC) WHERE mode = 'ai_review';
