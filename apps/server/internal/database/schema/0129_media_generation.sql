-- Video, image and audio generation. A Workspace can bring its own key.
CREATE TABLE media_generation_connections (
    workspace_id text PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    provider text NOT NULL,
    credential_encrypted bytea NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE media_generation_runs (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider text NOT NULL,
    server_key boolean NOT NULL DEFAULT false,
    idempotency_key text NOT NULL,
    fingerprint text NOT NULL,
    request_json jsonb NOT NULL,
    authority_json jsonb NOT NULL,
    model_name text NOT NULL DEFAULT '',
    media_type text NOT NULL DEFAULT '',
    provider_job_id text NOT NULL DEFAULT '',
    state text NOT NULL,
    error_message text NOT NULL DEFAULT '',
    cost_microusd bigint,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (user_id, workspace_id, idempotency_key)
);

CREATE INDEX media_generation_runs_recent_idx
    ON media_generation_runs (workspace_id, user_id, created_at DESC);

CREATE TABLE media_generation_results (
    run_id text NOT NULL REFERENCES media_generation_runs(id) ON DELETE CASCADE,
    position integer NOT NULL,
    media_id text NOT NULL REFERENCES media_attachments(id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, position)
);

CREATE INDEX media_generation_results_media_idx ON media_generation_results (media_id);

-- Links to input files already sent to the provider, so a price check and the
-- request that follows send each file once.
CREATE TABLE media_generation_uploads (
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    media_id text NOT NULL REFERENCES media_attachments(id) ON DELETE CASCADE,
    provider text NOT NULL,
    url text NOT NULL,
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (workspace_id, media_id, provider)
);

CREATE INDEX media_generation_uploads_media_idx ON media_generation_uploads (media_id);
