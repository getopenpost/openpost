-- Where a link was created: the link library, API and imports ('standalone') or
-- the post composer ('post'). Set once at creation and never changed.
-- Existing links stay 'standalone': a library or API link can be pasted into a
-- post and attached there, so placements cannot prove composer creation.
ALTER TABLE tracked_links ADD COLUMN origin text NOT NULL DEFAULT 'standalone' CHECK (origin IN ('standalone', 'post'));
CREATE INDEX tracked_links_origin_idx ON tracked_links (workspace_id, origin, created_at DESC, id);
