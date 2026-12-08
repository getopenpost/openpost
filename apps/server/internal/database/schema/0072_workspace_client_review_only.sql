-- Review-only client access. When a workspace turns this on, members with the
-- client role can read only posts sent to them for review plus scheduled and
-- published posts, and can no longer read the media library or connect
-- accounts. Additive and off by default, so existing workspaces keep the
-- client access they have today.
ALTER TABLE workspaces
    ADD COLUMN client_review_only boolean NOT NULL DEFAULT false;
