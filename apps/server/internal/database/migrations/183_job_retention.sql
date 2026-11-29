-- Jobs record when they were created. Existing rows stay empty: rewriting a
-- large jobs table inside this migration held its lock past the deploy window,
-- the API omits an empty creation time, and retention prunes by run_at.
ALTER TABLE jobs ADD COLUMN created_at TIMESTAMP;

-- Newest-first job feeds page by (run_at, id), optionally within one kind and
-- status. Retention deletes finished rows through jobs_status_run_at_idx.
CREATE INDEX IF NOT EXISTS jobs_run_at_id_idx ON jobs (run_at, id);
CREATE INDEX IF NOT EXISTS jobs_type_status_run_at_idx ON jobs (type, status, run_at, id);
