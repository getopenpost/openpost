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
