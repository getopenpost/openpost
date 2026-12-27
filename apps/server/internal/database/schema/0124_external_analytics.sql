-- Provider-owned content has no publication, rendition or delivery lifecycle.
CREATE TABLE analytics_external_posts (
    id text PRIMARY KEY,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    social_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    platform text NOT NULL,
    provider_post_id text NOT NULL,
    title text NOT NULL DEFAULT '',
    excerpt text NOT NULL DEFAULT '',
    external_url text NOT NULL DEFAULT '',
    published_at timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    status text NOT NULL DEFAULT 'pending',
    error_code text NOT NULL DEFAULT '',
    last_attempted_at timestamptz,
    last_success_at timestamptz,
    next_sync_at timestamptz NOT NULL DEFAULT now(),
    metrics_json jsonb NOT NULL DEFAULT '{}',
    metric_metadata_json jsonb NOT NULL DEFAULT '{}',
    UNIQUE (social_account_id, provider_post_id)
);
CREATE INDEX analytics_external_period ON analytics_external_posts (workspace_id, published_at);
CREATE INDEX analytics_external_due ON analytics_external_posts (social_account_id, next_sync_at);
CREATE INDEX analytics_external_expiry ON analytics_external_posts (platform, last_seen_at);

CREATE TABLE analytics_external_snapshots (
    id text PRIMARY KEY,
    external_post_id text NOT NULL REFERENCES analytics_external_posts(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    social_account_id text NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    platform text NOT NULL,
    metrics_json jsonb NOT NULL DEFAULT '{}',
    metric_metadata_json jsonb NOT NULL DEFAULT '{}',
    captured_at timestamptz NOT NULL
);
CREATE INDEX analytics_external_history ON analytics_external_snapshots (external_post_id, captured_at);
CREATE INDEX analytics_external_reports ON analytics_external_snapshots (workspace_id, captured_at);
CREATE INDEX analytics_external_snapshot_expiry ON analytics_external_snapshots (platform, captured_at);

-- Opt-in is independent of the forward-only Imported posts library. Each
-- settings change fences older provider responses without refunding reads.
CREATE TABLE analytics_external_settings (
    social_account_id text PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    generation text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    automatic boolean NOT NULL DEFAULT false,
    history_days integer NOT NULL DEFAULT 0,
    since_at timestamptz NOT NULL,
    cycle_at timestamptz NOT NULL,
    page_cursor text NOT NULL DEFAULT '',
    full_scan boolean NOT NULL DEFAULT false,
    next_scan_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    last_scan_at timestamptz,
    retry_at timestamptz,
    budget_day date NOT NULL DEFAULT CURRENT_DATE,
    pages_used integer NOT NULL DEFAULT 0,
    reads_used integer NOT NULL DEFAULT 0
);
CREATE INDEX analytics_external_enabled ON analytics_external_settings (workspace_id, next_scan_at) WHERE enabled;

-- URLs are matched against the connected account's verified listing, never
-- used as HTTP request targets. The queue contains no provider credentials.
CREATE TABLE analytics_external_links (
    id text PRIMARY KEY,
    social_account_id text NOT NULL REFERENCES analytics_external_settings(social_account_id) ON DELETE CASCADE,
    url text NOT NULL,
    status text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (social_account_id, url)
);
