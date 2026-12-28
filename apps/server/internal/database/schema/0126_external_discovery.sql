-- A fast check of the newest posts must not move the history cursor.
ALTER TABLE analytics_external_settings
    ADD COLUMN recent_scan_at timestamptz,
    ADD COLUMN story_scan_at timestamptz,
    ADD COLUMN story_cursor text NOT NULL DEFAULT '',
    ADD COLUMN recent_reads integer NOT NULL DEFAULT 0;

-- A link submitted mid-scan might be on an earlier page.
ALTER TABLE analytics_external_links ADD COLUMN needs_rescan boolean NOT NULL DEFAULT false;
ALTER TABLE analytics_external_posts ADD COLUMN is_story boolean NOT NULL DEFAULT false;
