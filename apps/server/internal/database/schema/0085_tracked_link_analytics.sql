-- Only bounded dimensions survive the HTTP request. The worker consumes these
-- rows atomically. No client address, visitor ID, full URL or agent is stored.
CREATE TABLE tracked_link_events (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    link_id text NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
    occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    dimensions jsonb NOT NULL,
    partial boolean NOT NULL DEFAULT false
);
CREATE INDEX tracked_link_events_link ON tracked_link_events (link_id);

CREATE TABLE tracked_link_placements (
    link_id text NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
    -- Keep evidence of reuse even when an earlier post is deleted.
    publication_id text REFERENCES publications(id) ON DELETE SET NULL,
    rendition_id text NOT NULL,
    account_id text NOT NULL,
    platform text NOT NULL,
    revision integer NOT NULL,
    published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (link_id, rendition_id)
);
CREATE INDEX tracked_link_placements_post ON tracked_link_placements(publication_id);

-- Snapshot first successful delivery, including a retry of one destination.
-- Keep earlier delivery evidence when variants are subsequently removed.
CREATE FUNCTION record_tracked_link_placements() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'published' THEN RETURN NEW; END IF;
    INSERT INTO tracked_link_placements (link_id, publication_id, rendition_id, account_id, platform, revision)
    SELECT l.id, p.id, NEW.id, NEW.social_account_id, NEW.platform, l.revision
      FROM publications p
      JOIN publication_segments s ON s.publication_id = p.id
      CROSS JOIN LATERAL jsonb_array_elements(CASE
          WHEN jsonb_typeof(s.settings_json->'tracked_links') = 'array'
          THEN s.settings_json->'tracked_links' ELSE '[]'::jsonb END) a
      JOIN tracked_links l ON l.id = a->>'link_id' AND l.workspace_id = p.workspace_id
     WHERE p.id = NEW.publication_id AND a->>'account_id' = NEW.social_account_id
       AND a->>'short_url' = 'https://' || l.domain || '/' || l.slug
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END $$;
CREATE TRIGGER tracked_links_delivered AFTER INSERT OR UPDATE OF status ON renditions
FOR EACH ROW WHEN (NEW.status = 'published') EXECUTE FUNCTION record_tracked_link_placements();

CREATE TABLE tracked_link_rollups (
    link_id text NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
    day date NOT NULL,
    published boolean NOT NULL,
    dimension text NOT NULL,
    label text NOT NULL,
    clicks bigint NOT NULL,
    partial boolean NOT NULL,
    updated_at timestamptz NOT NULL,
    PRIMARY KEY (link_id, day, published, dimension, label)
);
CREATE INDEX tracked_link_rollups_retention ON tracked_link_rollups(day);
CREATE INDEX tracked_link_details_retention ON tracked_link_rollups(day) WHERE dimension <> 'total';

CREATE VIEW tracked_link_totals AS
SELECT r.link_id, sum(r.clicks)::bigint AS clicks
FROM tracked_link_rollups r JOIN tracked_links l ON l.id = r.link_id
JOIN workspaces w ON w.id = l.workspace_id
WHERE r.dimension = 'total' AND r.day >= (CURRENT_TIMESTAMP AT TIME ZONE COALESCE(NULLIF(w.timezone,''),'UTC'))::date - 29
GROUP BY r.link_id;

ALTER TABLE tracked_link_domains ADD COLUMN checked_at timestamptz;
CREATE INDEX tracked_link_recheck ON tracked_link_domains (checked_at NULLS FIRST) WHERE status = 'active';

-- A report can explain what a click on an earlier revision actually opened.
CREATE TABLE tracked_link_versions (
    link_id text NOT NULL REFERENCES tracked_links(id) ON DELETE CASCADE,
    revision integer NOT NULL,
    changed_at timestamptz NOT NULL,
    destination text NOT NULL,
    next_destination text NOT NULL,
    switch_at timestamptz,
    targets jsonb NOT NULL,
    status text NOT NULL,
    expires_at timestamptz,
    PRIMARY KEY (link_id, revision)
);
CREATE FUNCTION record_tracked_link_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO tracked_link_versions
    VALUES (NEW.id, NEW.revision, NEW.updated_at, NEW.destination, NEW.next_destination,
            NEW.switch_at, NEW.targets, NEW.status, NEW.expires_at);
    RETURN NEW;
END $$;
CREATE TRIGGER tracked_links_version AFTER INSERT OR UPDATE OF revision ON tracked_links
FOR EACH ROW EXECUTE FUNCTION record_tracked_link_version();
