-- Wake idle queue workers when a job becomes pending. Jobs are created and
-- rescheduled from a dozen places in several packages (enqueue helpers, retry
-- and recurrence, stale recovery, publication builds, legacy authorization,
-- video processing), so one trigger is simpler and harder to miss than a
-- notify call at each site. NOTIFY is transactional: workers hear about a job
-- only once its transaction commits, and PostgreSQL folds repeated identical
-- payloads in one transaction into one notification.
CREATE FUNCTION openpost_notify_pending_job() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	PERFORM pg_notify('op_jobs', NEW.type);
	RETURN NULL;
END;
$$;

CREATE TRIGGER jobs_notify_pending
AFTER INSERT OR UPDATE OF status, run_at ON jobs
FOR EACH ROW WHEN (NEW.status = 'pending')
EXECUTE FUNCTION openpost_notify_pending_job();
