-- Widen smartrx.rule_submission.status to hold 'needs_change' (12 chars).
ALTER TABLE smartrx.rule_submission ALTER COLUMN status TYPE VARCHAR(16);
