-- Jobs record when they were created. Existing rows use their scheduled time,
-- the closest stored value.
ALTER TABLE jobs ADD COLUMN created_at TIMESTAMP;
UPDATE jobs SET created_at = run_at WHERE created_at IS NULL;

-- Newest-first job feeds page by (run_at, id), optionally within one kind and
-- status. Retention deletes finished rows through jobs_status_run_at_idx.
CREATE INDEX IF NOT EXISTS jobs_run_at_id_idx ON jobs (run_at, id);
CREATE INDEX IF NOT EXISTS jobs_type_status_run_at_idx ON jobs (type, status, run_at, id);
