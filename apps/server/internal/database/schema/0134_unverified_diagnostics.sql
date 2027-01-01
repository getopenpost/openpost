-- Diagnostic reports that carry no proof of their sender wait here until
-- enough separate networks report the same failure on one day. A network is
-- stored only as a keyed hash, under a key that changes every day, and the
-- hourly purge deletes the row once it is a day old.
CREATE TABLE unverified_reports (
    day date NOT NULL,
    dedupe_key text NOT NULL,
    network text NOT NULL,
    seen_at timestamptz NOT NULL,
    PRIMARY KEY (day, dedupe_key, network)
);
CREATE INDEX unverified_reports_seen ON unverified_reports (seen_at);

-- They become issues of their own source, so they never meet a verified one.
-- The previous release keeps writing the sources it knows.
ALTER TABLE owner_issues DROP CONSTRAINT owner_issues_source_check;
ALTER TABLE owner_issues ADD CONSTRAINT owner_issues_source_check
    CHECK (source IN ('github','posthog','diagnostic','unverified','feedback','manual','cloud'));

-- Nobody outside may steer what the decision model reads or raises. Every
-- release leaves an issue with a fixed priority alone, so these always have one,
-- also when a worker of the previous release writes them or the owner goes back
-- to the automatic priority.
CREATE FUNCTION openpost_fix_owner_issue_priority() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_catalog
AS $$
BEGIN
    NEW.priority_override := true;
    RETURN NEW;
END;
$$;

CREATE TRIGGER owner_issues_fix_priority
    BEFORE INSERT OR UPDATE ON owner_issues
    FOR EACH ROW WHEN (NEW.source = 'unverified')
    EXECUTE FUNCTION openpost_fix_owner_issue_priority();
