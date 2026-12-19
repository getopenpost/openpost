CREATE TABLE account_connection_links (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    issuer_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    issuer_session text NOT NULL,
    membership_at timestamptz NOT NULL,
    token_hash text NOT NULL UNIQUE,
    platforms jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT current_timestamp,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    completed_at timestamptz,
    account_ids jsonb,
    attempt_hash text UNIQUE,
    attempts integer NOT NULL DEFAULT 0,
    pending jsonb,
    pending_until timestamptz
);

CREATE INDEX account_connection_links_workspace ON account_connection_links(workspace_id, created_at DESC);
