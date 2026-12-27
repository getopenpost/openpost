-- External post comments storage: per-account opt-in settings, per-post comment
-- sync checkpoints, backfill markers, Zernio team read budgets, and durable
-- Zernio webhook intake receipts.

DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT c.conname
        FROM pg_constraint c
        JOIN pg_attribute a
          ON a.attrelid = c.conrelid
         AND a.attnum = ANY(c.conkey)
        WHERE c.conrelid = 'engagement_account_sync_states'::regclass
          AND c.contype = 'c'
          AND a.attname = 'feed'
          AND NOT a.attisdropped
          AND c.conkey = ARRAY[a.attnum]
    LOOP
        EXECUTE format(
            'ALTER TABLE engagement_account_sync_states DROP CONSTRAINT %I',
            constraint_name
        );
    END LOOP;
END $$;

ALTER TABLE engagement_account_sync_states
    ADD CONSTRAINT engagement_account_sync_states_feed_check
    CHECK (feed IN ('mentions', 'reviews', 'external_comments'));

CREATE TABLE account_external_comment_settings (
    social_account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    enabled_at TIMESTAMPTZ,
    generation BIGINT NOT NULL DEFAULT 1,
    decided_by_user_id TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX account_external_comment_settings_workspace_enabled_idx
    ON account_external_comment_settings (workspace_id, enabled);

-- Preserve existing direct Instagram webhook behavior for active accounts that
-- already enabled engagement. All other accounts stay off until opted in.
INSERT INTO account_external_comment_settings (
    social_account_id,
    workspace_id,
    enabled,
    enabled_at,
    generation,
    decided_by_user_id,
    updated_at
)
SELECT
    sa.id,
    sa.workspace_id,
    TRUE,
    CURRENT_TIMESTAMP,
    1,
    COALESCE(af.decided_by_user_id, ''),
    CURRENT_TIMESTAMP
FROM social_accounts AS sa
JOIN account_features AS af
    ON af.social_account_id = sa.id
   AND af.feature = 'engagement'
   AND af.enabled = TRUE
WHERE sa.platform = 'instagram'
  AND sa.publishing_connection_id IS NULL
  AND sa.is_active = TRUE
ON CONFLICT (social_account_id) DO NOTHING;

CREATE TABLE external_post_engagement_sync_states (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    external_post_id TEXT NOT NULL,
    post_excerpt TEXT NOT NULL DEFAULT '',
    post_url TEXT NOT NULL DEFAULT '',
    post_published_at TIMESTAMPTZ,
    metadata_fetched_at TIMESTAMPTZ,
    last_comment_count INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    cursor TEXT NOT NULL DEFAULT '',
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    last_attempted_at TIMESTAMPTZ,
    last_success_at TIMESTAMPTZ,
    next_sync_at TIMESTAMPTZ,
    empty_streak INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (social_account_id, external_post_id)
);

CREATE INDEX external_post_engagement_sync_states_workspace_account_next_idx
    ON external_post_engagement_sync_states (workspace_id, social_account_id, next_sync_at);

CREATE INDEX external_post_engagement_sync_states_platform_metadata_idx
    ON external_post_engagement_sync_states (platform, metadata_fetched_at);

CREATE TABLE engagement_item_backfills (
    engagement_item_id TEXT PRIMARY KEY REFERENCES engagement_items(id) ON DELETE CASCADE,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX engagement_item_backfills_workspace_idx
    ON engagement_item_backfills (workspace_id);

CREATE TABLE zernio_comment_read_budgets (
    budget_key TEXT NOT NULL,
    window_start TIMESTAMPTZ NOT NULL,
    requests_used INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (budget_key, window_start)
);

CREATE TABLE zernio_webhook_receipts (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    publishing_connection_id TEXT NOT NULL REFERENCES publishing_connections(id) ON DELETE CASCADE,
    social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
    payload_encrypted BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processed_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    lease_owner TEXT NOT NULL DEFAULT '',
    lease_until TIMESTAMPTZ
);

CREATE INDEX zernio_webhook_receipts_pending_idx
    ON zernio_webhook_receipts (next_attempt_at, lease_until, created_at)
    WHERE processed_at IS NULL;

CREATE INDEX zernio_webhook_receipts_processed_idx
    ON zernio_webhook_receipts (processed_at)
    WHERE processed_at IS NOT NULL;

CREATE INDEX zernio_webhook_receipts_account_idx
    ON zernio_webhook_receipts (social_account_id);

CREATE INDEX zernio_webhook_receipts_connection_idx
    ON zernio_webhook_receipts (publishing_connection_id);

CREATE OR REPLACE FUNCTION openpost_job_workspace(job_type text, job_scope_id text, job_payload jsonb) RETURNS varchar
LANGUAGE sql STABLE
SET search_path = public, pg_catalog
AS $$
    SELECT COALESCE(
        (SELECT id FROM workspaces
         WHERE job_type IN ('messages_sync', 'message_send', 'engagement_sync', 'engagement_external_sync', 'engagement_account_sync', 'engagement_action', 'engagement_review_action')
           AND id = BTRIM(job_scope_id)),
        (SELECT workspace_id FROM publications
         WHERE job_type IN ('publish_publication', 'publish_post')
           AND id = COALESCE(NULLIF(BTRIM(job_scope_id), ''), job_payload ->> 'publication_id')),
        (SELECT workspace_id FROM social_accounts WHERE id = job_payload ->> 'account_id')
    )
$$;

UPDATE jobs
SET workspace_id = openpost_job_workspace(type, scope_id, payload)
WHERE workspace_id IS NULL
  AND type IN ('engagement_external_sync', 'engagement_account_sync');
