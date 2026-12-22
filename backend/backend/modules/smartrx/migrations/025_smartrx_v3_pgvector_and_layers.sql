-- SmartRx V3: Enable pgvector extension, add vector embedding columns & HNSW indexes,
-- and enforce strict separation between Layer A (medical reference knowledge) and
-- Layer B (approved executable clinical rules).
-- Forward-only migration; do not edit after applying.

CREATE EXTENSION IF NOT EXISTS vector;

ALTER TABLE smartrx.clinical_evidence_record
    ADD COLUMN IF NOT EXISTS knowledge_layer VARCHAR(16) NOT NULL DEFAULT 'reference'
        CHECK (knowledge_layer IN ('reference', 'executable')),
    ADD COLUMN IF NOT EXISTS embedding vector(768),
    ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(120),
    ADD COLUMN IF NOT EXISTS embedding_version VARCHAR(64),
    ADD COLUMN IF NOT EXISTS chunk_index INTEGER NOT NULL DEFAULT 0;

ALTER TABLE smartrx.guideline_passage
    ADD COLUMN IF NOT EXISTS embedding vector(768),
    ADD COLUMN IF NOT EXISTS embedding_model VARCHAR(120),
    ADD COLUMN IF NOT EXISTS embedding_version VARCHAR(64);

CREATE INDEX IF NOT EXISTS idx_evidence_embedding_hnsw
    ON smartrx.clinical_evidence_record USING hnsw (embedding vector_cosine_ops)
    WHERE embedding IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_passage_embedding_hnsw
    ON smartrx.guideline_passage USING hnsw (embedding vector_cosine_ops)
    WHERE embedding IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_evidence_layer_status
    ON smartrx.clinical_evidence_record (knowledge_layer, approval_status);
