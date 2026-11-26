-- Phase 4: latency and mode on every logged evaluation; indexes for the metrics and retention queries.
ALTER TABLE smartrx.evaluation_log ADD COLUMN IF NOT EXISTS duration_ms INTEGER;
ALTER TABLE smartrx.evaluation_log ADD COLUMN IF NOT EXISTS mode VARCHAR(8) NOT NULL DEFAULT 'live';
ALTER TABLE smartrx.evaluation_log ADD CONSTRAINT chk_evaluation_log_mode CHECK (mode IN ('live', 'shadow'));
CREATE INDEX IF NOT EXISTS idx_eval_log_time ON smartrx.evaluation_log (evaluated_at);
CREATE INDEX IF NOT EXISTS idx_alert_override_time ON smartrx.alert_override (created_at);
