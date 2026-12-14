-- Optional: vector search over job descriptions (duplicate detection across
-- sites, "similar jobs" for interview prep). Runs only where pgvector is
-- installed (the docker-compose Postgres image has it); everything else in
-- JobPilot works without it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS jd_embedding vector(768);
    -- Vectors from different models cannot be compared: remember which model made each one.
    ALTER TABLE jobs ADD COLUMN IF NOT EXISTS embedding_model text;
    CREATE INDEX IF NOT EXISTS jobs_embedding_hnsw ON jobs USING hnsw (jd_embedding vector_cosine_ops);
  ELSE
    RAISE NOTICE 'pgvector not installed: skipping vector columns';
  END IF;
END
$$;
