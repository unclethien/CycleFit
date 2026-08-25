-- Custom migration: Postgres extensions.
--
-- pgvector must exist before the first `vector(N)` column, which Phase 2 adds
-- for `exercise_embeddings` (DATA_MODEL.md). Creating it here in M0 means the
-- Phase 2 migration is a plain table create with no ordering hazard, and a
-- fresh database is correct from the very first `pnpm db:migrate`.
--
-- The image is pgvector/pgvector, so the extension files are already present;
-- this only registers it in this database.
CREATE EXTENSION IF NOT EXISTS vector;
