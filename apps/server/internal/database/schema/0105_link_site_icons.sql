-- The host a link sends people to, read from the stored destination so it can
-- never disagree with it.
ALTER TABLE tracked_links ADD COLUMN destination_host text NOT NULL
	GENERATED ALWAYS AS (coalesce(lower(substring(destination FROM '(?i)^https?://(?:[^/?#@]*@)?([^/?#:]+)')), '')) STORED;
CREATE INDEX tracked_links_destination_host_idx ON tracked_links (destination_host, workspace_id);

-- One site icon per host, shared by every link that points there. A row without
-- an image is either waiting for its first look (checked_at is null) or a site
-- that had no usable icon. The image is always a PNG this server encoded.
CREATE TABLE link_site_icons (
	host text PRIMARY KEY CHECK (host <> ''),
	image bytea,
	digest text NOT NULL DEFAULT '',
	checked_at timestamptz,
	check_after timestamptz NOT NULL DEFAULT now(),
	CHECK ((image IS NULL) = (digest = ''))
);
CREATE INDEX link_site_icons_due_idx ON link_site_icons (check_after);

INSERT INTO link_site_icons (host)
SELECT DISTINCT destination_host FROM tracked_links WHERE destination_host <> '';
