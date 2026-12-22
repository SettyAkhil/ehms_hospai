-- Real progress of an AI case review: one entry per stage the server actually ran (name, state, time, short detail).
ALTER TABLE smartrx.ai_review_session ADD COLUMN IF NOT EXISTS stages jsonb NOT NULL DEFAULT '[]'::jsonb;
