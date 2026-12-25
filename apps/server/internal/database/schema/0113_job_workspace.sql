-- The workspace each job belongs to, so its activity list reads one index
-- instead of joining every job on the instance to posts, accounts and
-- workspaces. The database resolves it whenever a job is written; a job of no
-- workspace keeps NULL.

ALTER TABLE jobs ADD COLUMN workspace_id VARCHAR;

CREATE FUNCTION openpost_job_workspace(job_type text, job_scope_id text, job_payload jsonb) RETURNS varchar
LANGUAGE sql STABLE
SET search_path = public, pg_catalog
AS $$
    SELECT COALESCE(
        (SELECT id FROM workspaces
         WHERE job_type IN ('messages_sync', 'message_send', 'engagement_sync', 'engagement_action', 'engagement_review_action')
           AND id = BTRIM(job_scope_id)),
        (SELECT workspace_id FROM publications
         WHERE job_type IN ('publish_publication', 'publish_post')
           AND id = COALESCE(NULLIF(BTRIM(job_scope_id), ''), job_payload ->> 'publication_id')),
        (SELECT workspace_id FROM social_accounts WHERE id = job_payload ->> 'account_id')
    )
$$;

UPDATE jobs SET workspace_id = openpost_job_workspace(type, scope_id, payload);

CREATE FUNCTION openpost_set_job_workspace() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
    NEW.workspace_id := openpost_job_workspace(NEW.type, NEW.scope_id, NEW.payload);
    RETURN NEW;
END;
$$;

CREATE TRIGGER jobs_set_workspace
    BEFORE INSERT OR UPDATE OF type, scope_id, payload ON jobs
    FOR EACH ROW
    EXECUTE FUNCTION openpost_set_job_workspace();

-- A deleted post takes its jobs out of the workspace's list.
CREATE FUNCTION openpost_release_publication_jobs() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
    UPDATE jobs SET workspace_id = openpost_job_workspace(type, scope_id, payload)
    WHERE type IN ('publish_publication', 'publish_post') AND scope_id = OLD.id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER publications_release_jobs
    AFTER DELETE ON publications
    FOR EACH ROW
    EXECUTE FUNCTION openpost_release_publication_jobs();

CREATE INDEX jobs_workspace_run_idx ON jobs (workspace_id, run_at DESC, id DESC) INCLUDE (status, type)
    WHERE workspace_id IS NOT NULL;
