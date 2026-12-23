-- A client can approve posts from a link, without an account. Only the hash of
-- the link's secret is stored, and every link expires within 30 days.
CREATE TABLE review_links (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    issuer_id text REFERENCES users(id) ON DELETE SET NULL,
    membership_at timestamptz NOT NULL,
    token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL,
    opened_at timestamptz,
    completed_at timestamptz,
    revoked_at timestamptz,
    CONSTRAINT review_links_lifetime CHECK (expires_at > created_at AND expires_at <= created_at + interval '30 days')
);

CREATE INDEX review_links_workspace ON review_links(workspace_id, created_at DESC);

ALTER TABLE publication_reviews
    ADD COLUMN link_id text REFERENCES review_links(id) ON DELETE CASCADE,
    ADD COLUMN decided_by_name text NOT NULL DEFAULT '';

CREATE INDEX publication_reviews_link ON publication_reviews(link_id) WHERE link_id IS NOT NULL;

-- What happened through each link. Rows outlive the post they name.
CREATE TABLE review_link_events (
    id text PRIMARY KEY,
    link_id text NOT NULL REFERENCES review_links(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    action text NOT NULL CHECK (action IN ('sent', 'approved', 'changes_requested', 'stopped')),
    publication_id text NOT NULL DEFAULT '',
    review_id text NOT NULL DEFAULT '',
    epoch integer NOT NULL DEFAULT 0,
    actor_id text NOT NULL DEFAULT '',
    typed_name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL
);

CREATE INDEX review_link_events_link ON review_link_events(link_id, created_at DESC);

-- Off by default, so a workspace that requires review keeps requiring a named approver.
ALTER TABLE workspaces ADD COLUMN allow_review_links boolean NOT NULL DEFAULT false;
