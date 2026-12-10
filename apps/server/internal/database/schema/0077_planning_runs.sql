-- AI planning requests (post directions and content discovery) run as
-- background jobs the client polls, so a request never waits on the provider
-- past a proxy's response timeout.
CREATE TABLE planning_runs (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('angles', 'discovery')),
    state text NOT NULL CHECK (state IN ('queued', 'running', 'ready', 'failed', 'cancelled')),
    revision integer NOT NULL,
    generation integer NOT NULL,
    idempotency_key text NOT NULL,
    fingerprint text NOT NULL,
    authority_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    result_json jsonb NOT NULL DEFAULT 'null'::jsonb,
    error_message text NOT NULL DEFAULT '',
    model text NOT NULL DEFAULT '',
    provider_request_id text NOT NULL DEFAULT '',
    usage_json jsonb NOT NULL DEFAULT '{}'::jsonb,
    lease_token text NOT NULL DEFAULT '',
    lease_expires_at timestamp without time zone,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL,
    UNIQUE (workspace_id, user_id, kind, idempotency_key)
);

CREATE INDEX planning_runs_user_state_idx ON planning_runs (user_id, state);
