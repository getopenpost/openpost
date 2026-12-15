-- No row or a null watermark means disabled. Keep reservations across toggles.
CREATE TABLE workspace_triage_settings (
    workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    enabled_at timestamptz,
    budget_day date,
    daily_reserved integer NOT NULL DEFAULT 0,
    monthly_reserved integer NOT NULL DEFAULT 0
);

-- A null intent means no completed assessment for the current text.
-- Provider updates and worker writes never replace the human corrections.
CREATE TABLE engagement_comment_triage (
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    engagement_item_id text NOT NULL REFERENCES engagement_items(id) ON DELETE CASCADE,
    content_fingerprint text NOT NULL,
    intent text CHECK (intent IN ('lead','question','support','feedback','praise','other')),
    intent_probability double precision CHECK (intent_probability BETWEEN 0 AND 1),
    needs_reply boolean NOT NULL DEFAULT false,
    needs_reply_probability double precision CHECK (needs_reply_probability BETWEEN 0 AND 1),
    suspected_spam boolean NOT NULL DEFAULT false,
    suspected_spam_probability double precision CHECK (suspected_spam_probability BETWEEN 0 AND 1),
    model text,
    rubric_version text,
    dismissed_at timestamptz,
    dismissed_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
    spam_dismissed boolean NOT NULL DEFAULT false,
    labels_dismissed boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, engagement_item_id)
);
CREATE INDEX engagement_comment_triage_item_idx ON engagement_comment_triage (engagement_item_id);
