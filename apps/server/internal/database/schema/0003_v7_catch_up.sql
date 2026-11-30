-- v7 databases from v7.0.0 (v7 migration 144) onward catch up here to what
-- v7.43.2 (migration 184) leaves behind, before the v8 type changes in 0010.
-- Databases without v7 history (no schema_migrations) skip this file.
--
-- PostgreSQL databases that v7 created keep v7's public.schema_migrations.
-- Every v7 migration missing from it runs as v7.43.2 ran it on PostgreSQL:
-- the v7 SQL file with v7's PostgreSQL rewrites (DATETIME as TIMESTAMPTZ,
-- BLOB as BYTEA, ADD COLUMN IF NOT EXISTS), together with its Go preparation
-- step, and is then recorded. 0020 later converges the result like any other
-- long-lived v7 database.
--
-- The SQLite importer copies a v7 file of any of these versions into the
-- v7.43.2 schema (0001), so every table and column already exists. It runs
-- this file in the import transaction with a temporary schema_migrations
-- holding the SQLite file's history, and only the data changes run.
--
-- The SQL below is copied from v7.43.2's migrations; do not edit it except to
-- fix a v7 upgrade path.
CREATE FUNCTION pg_temp.openpost_v7_pending(wanted bigint) RETURNS boolean
LANGUAGE plpgsql AS $$
BEGIN
	RETURN NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = wanted);
END
$$;

CREATE FUNCTION pg_temp.openpost_v7_record(done bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
	INSERT INTO schema_migrations (version, applied_at) VALUES (done, extract(epoch FROM now())::bigint);
END
$$;

DO $catch_up$
DECLARE
	-- Unqualified, schema_migrations is the importer's temporary table when
	-- it exists and v7's own table otherwise.
	v7_adopted constant boolean := to_regclass('public.schema_migrations') IS NOT NULL;
	v7_check text;
BEGIN
	IF to_regclass('schema_migrations') IS NULL THEN
		RETURN;
	END IF;
	IF (SELECT max(version) FROM schema_migrations) < 144 THEN
		RAISE EXCEPTION 'v7 catch-up starts at v7 migration 144 (v7.0.0)';
	END IF;

	-- 145_workflows.sql
	IF pg_temp.openpost_v7_pending(145) THEN
		IF v7_adopted THEN
			CREATE TABLE workflows (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    name TEXT NOT NULL,
			    description TEXT NOT NULL DEFAULT '',
			    revision INTEGER NOT NULL DEFAULT 1,
			    published_revision INTEGER NOT NULL DEFAULT 0,
			    enabled BOOLEAN NOT NULL DEFAULT FALSE,
			    draft_json TEXT NOT NULL,
			    published_json TEXT NOT NULL DEFAULT '{}',
			    authority_json TEXT NOT NULL DEFAULT '{}',
			    source_fingerprint TEXT NOT NULL DEFAULT '',
			    source_initialized BOOLEAN NOT NULL DEFAULT FALSE,
			    source_error TEXT NOT NULL DEFAULT '',
			    last_checked_at TIMESTAMP,
			    source_started_at TIMESTAMP,
			    source_page INTEGER NOT NULL DEFAULT 1,
			    poll_lease_until TIMESTAMP,
			    created_at TIMESTAMP NOT NULL,
			    updated_at TIMESTAMP NOT NULL
			);
			CREATE INDEX workflows_workspace ON workflows(workspace_id, updated_at);
			CREATE TABLE workflow_runs (
			    id TEXT PRIMARY KEY,
			    workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    workflow_name TEXT NOT NULL,
			    workflow_revision INTEGER NOT NULL,
			    mode TEXT NOT NULL,
			    state TEXT NOT NULL,
			    revision INTEGER NOT NULL DEFAULT 1,
			    definition_json TEXT NOT NULL,
			    authority_json TEXT NOT NULL,
			    source_json TEXT NOT NULL,
			    remaining_json TEXT NOT NULL,
			    results_json TEXT NOT NULL DEFAULT '[]',
			    current_step_id TEXT NOT NULL DEFAULT '',
			    error TEXT NOT NULL DEFAULT '',
			    wake_at TIMESTAMP,
			    lease_token TEXT NOT NULL DEFAULT '',
			    lease_until TIMESTAMP,
			    created_at TIMESTAMP NOT NULL,
			    updated_at TIMESTAMP NOT NULL
			);
			CREATE INDEX workflow_runs_workspace ON workflow_runs(workspace_id, created_at);
			CREATE INDEX workflow_runs_workflow ON workflow_runs(workflow_id, created_at);
			CREATE INDEX workflow_runs_wake ON workflow_runs(state, wake_at);
			CREATE TABLE workflow_events (
			    workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
			    source_fingerprint TEXT NOT NULL,
			    event_key TEXT NOT NULL,
			    created_at TIMESTAMP NOT NULL,
			    PRIMARY KEY (workflow_id, source_fingerprint, event_key)
			);
			CREATE TABLE workflow_connections (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    name TEXT NOT NULL,
			    kind TEXT NOT NULL,
			    ciphertext BYTEA NOT NULL,
			    created_at TIMESTAMP NOT NULL
			);
			CREATE INDEX workflow_connections_workspace ON workflow_connections(workspace_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(145);
	END IF;

	-- 146_workflow_tools.sql
	IF pg_temp.openpost_v7_pending(146) THEN
		IF v7_adopted THEN
			ALTER TABLE workflow_connections ADD COLUMN IF NOT EXISTS host TEXT NOT NULL DEFAULT '';
			ALTER TABLE workflow_connections ADD COLUMN IF NOT EXISTS header_name TEXT NOT NULL DEFAULT '';
			CREATE TABLE workflow_effects (
			 run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
			 step_id TEXT NOT NULL,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 kind TEXT NOT NULL,
			 state TEXT NOT NULL,
			 output_json TEXT NOT NULL DEFAULT '{}',
			 created_at TIMESTAMP NOT NULL,
			 updated_at TIMESTAMP NOT NULL,
			 PRIMARY KEY (run_id, step_id)
			);
			CREATE TABLE workflow_ai_usage (
			 id TEXT PRIMARY KEY,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 user_id TEXT NOT NULL,
			 workflow_id TEXT NOT NULL,
			 run_id TEXT NOT NULL,
			 step_id TEXT NOT NULL,
			 kind TEXT NOT NULL,
			 model TEXT NOT NULL,
			 provider_request_id TEXT NOT NULL DEFAULT '',
			 input_tokens BIGINT NOT NULL DEFAULT 0,
			 output_tokens BIGINT NOT NULL DEFAULT 0,
			 total_tokens BIGINT NOT NULL DEFAULT 0,
			 cost_usd DOUBLE PRECISION,
			 state TEXT NOT NULL,
			 created_at TIMESTAMP NOT NULL
			);
			CREATE INDEX workflow_ai_usage_workspace ON workflow_ai_usage(workspace_id, created_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(146);
	END IF;

	-- 147_hosted_waitlist.sql
	IF pg_temp.openpost_v7_pending(147) THEN
		IF v7_adopted THEN
			CREATE TABLE hosted_waitlist_entries (
			    id TEXT PRIMARY KEY,
			    email TEXT NOT NULL UNIQUE,
			    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			    notified_at TIMESTAMP
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(147);
	END IF;

	-- 148_joined_rendition_source_overrides.sql
	IF pg_temp.openpost_v7_pending(148) THEN
		IF v7_adopted THEN
			ALTER TABLE rendition_segments ADD COLUMN IF NOT EXISTS source_overrides_json TEXT NOT NULL DEFAULT '[]';
		END IF;
		PERFORM pg_temp.openpost_v7_record(148);
	END IF;

	-- 149_rendition_authoring_order.sql
	IF pg_temp.openpost_v7_pending(149) THEN
		IF v7_adopted THEN
			ALTER TABLE renditions ADD COLUMN IF NOT EXISTS position INTEGER NOT NULL DEFAULT 0;
			CREATE INDEX IF NOT EXISTS idx_renditions_publication_position ON renditions(publication_id, position, id);
		END IF;
		UPDATE renditions SET position = ordered.position
		FROM (
			SELECT id, ROW_NUMBER() OVER (PARTITION BY publication_id ORDER BY created_at, id) - 1 AS position
			FROM renditions
		) AS ordered
		WHERE ordered.id = renditions.id;
		PERFORM pg_temp.openpost_v7_record(149);
	END IF;

	-- 150_editor_agent_relay.sql
	IF pg_temp.openpost_v7_pending(150) THEN
		IF v7_adopted THEN
			CREATE TABLE editor_agent_sessions (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    project_id TEXT NOT NULL,
			    editor_kind TEXT NOT NULL,
			    epoch TEXT NOT NULL,
			    created_at TIMESTAMP NOT NULL,
			    last_seen_at TIMESTAMP NOT NULL,
			    expires_at TIMESTAMP NOT NULL
			);
			CREATE INDEX editor_agent_sessions_workspace_live
			    ON editor_agent_sessions(workspace_id, expires_at);
			CREATE TABLE editor_agent_requests (
			    id TEXT PRIMARY KEY,
			    session_id TEXT NOT NULL REFERENCES editor_agent_sessions(id) ON DELETE CASCADE,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    caller_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    request_key TEXT NOT NULL,
			    operation TEXT NOT NULL,
			    arguments_json TEXT NOT NULL,
			    status TEXT NOT NULL,
			    result_json TEXT NOT NULL DEFAULT '{}',
			    error_json TEXT NOT NULL DEFAULT '{}',
			    created_at TIMESTAMP NOT NULL,
			    updated_at TIMESTAMP NOT NULL,
			    expires_at TIMESTAMP NOT NULL,
			    lease_until TIMESTAMP,
			    UNIQUE(workspace_id, caller_user_id, request_key)
			);
			CREATE INDEX editor_agent_requests_delivery
			    ON editor_agent_requests(session_id, status, created_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(150);
	END IF;

	-- 151_editor_preferences_and_usage.sql
	IF pg_temp.openpost_v7_pending(151) THEN
		IF v7_adopted THEN
			CREATE TABLE editor_ai_calls (
			    id TEXT PRIMARY KEY,
			    organization_id TEXT NOT NULL,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    project_id TEXT NOT NULL,
			    run_id TEXT NOT NULL,
			    step INTEGER NOT NULL,
			    requested_model TEXT NOT NULL,
			    model TEXT NOT NULL DEFAULT '',
			    provider_request_id TEXT NOT NULL DEFAULT '',
			    state TEXT NOT NULL,
			    input_tokens BIGINT,
			    output_tokens BIGINT,
			    total_tokens BIGINT,
			    cost_microusd BIGINT,
			    created_at TIMESTAMP NOT NULL,
			    finished_at TIMESTAMP,
			    UNIQUE(run_id, step)
			);
			CREATE INDEX editor_ai_calls_workspace ON editor_ai_calls(workspace_id, created_at);
			CREATE TABLE editor_preferences (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    owner_id TEXT NOT NULL,
			    project_id TEXT NOT NULL DEFAULT '',
			    editor_kind TEXT NOT NULL,
			    context TEXT NOT NULL DEFAULT '',
			    rule TEXT NOT NULL,
			    source_instruction TEXT NOT NULL,
			    enabled BOOLEAN NOT NULL DEFAULT TRUE,
			    revision INTEGER NOT NULL,
			    updated_at TIMESTAMP NOT NULL
			);
			CREATE INDEX editor_preferences_owner ON editor_preferences(workspace_id, owner_id, project_id);
			CREATE TABLE editor_styles (
			    id TEXT NOT NULL,
			    version INTEGER NOT NULL,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    owner_id TEXT NOT NULL,
			    name TEXT NOT NULL,
			    editor_kind TEXT NOT NULL,
			    context TEXT NOT NULL DEFAULT '',
			    definition_json TEXT NOT NULL,
			    archived BOOLEAN NOT NULL DEFAULT FALSE,
			    source_instruction TEXT NOT NULL,
			    created_at TIMESTAMP NOT NULL,
			    PRIMARY KEY(id, version)
			);
			CREATE INDEX editor_styles_owner ON editor_styles(workspace_id, owner_id, name);
			CREATE TABLE editor_learning_settings (
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    enabled BOOLEAN NOT NULL DEFAULT TRUE,
			    PRIMARY KEY(workspace_id, user_id)
			);
			CREATE TABLE editor_library_choices (
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    project_id TEXT NOT NULL,
			    context TEXT NOT NULL DEFAULT '',
			    entry_id TEXT NOT NULL,
			    entry_name TEXT NOT NULL,
			    editor_kind TEXT NOT NULL,
			    last_used_at TIMESTAMP NOT NULL,
			    PRIMARY KEY(workspace_id, user_id, project_id, context, entry_id)
			);
			CREATE TABLE editor_library_favorites (
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    entry_id TEXT NOT NULL,
			    entry_name TEXT NOT NULL,
			    editor_kind TEXT NOT NULL,
			    device_local BOOLEAN NOT NULL,
			    favorite BOOLEAN NOT NULL,
			    updated_at TIMESTAMP NOT NULL,
			    PRIMARY KEY(workspace_id, user_id, entry_id)
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(151);
	END IF;

	-- 152_repurpose_suggestions.sql
	IF pg_temp.openpost_v7_pending(152) THEN
		IF v7_adopted THEN
			CREATE TABLE repurpose_suggestions (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    source_id TEXT NOT NULL,
			    source_revision TEXT NOT NULL,
			    revision INTEGER NOT NULL,
			    generation INTEGER NOT NULL,
			    state TEXT NOT NULL,
			    idempotency_key TEXT NOT NULL,
			    fingerprint TEXT NOT NULL,
			    authority_json TEXT NOT NULL,
			    request_json TEXT NOT NULL,
			    candidates_json TEXT NOT NULL DEFAULT '[]',
			    error_message TEXT NOT NULL DEFAULT '',
			    model TEXT NOT NULL DEFAULT '',
			    provider_request_id TEXT NOT NULL DEFAULT '',
			    usage_json TEXT NOT NULL DEFAULT '{}',
			    lease_token TEXT NOT NULL DEFAULT '',
			    lease_expires_at TIMESTAMP,
			    created_at TIMESTAMP NOT NULL,
			    updated_at TIMESTAMP NOT NULL,
			    UNIQUE(workspace_id, user_id, idempotency_key)
			);
			CREATE INDEX repurpose_suggestions_actor_active ON repurpose_suggestions(user_id, state);
		END IF;
		PERFORM pg_temp.openpost_v7_record(152);
	END IF;

	-- 153_tiktok_inbox_delivery.sql
	IF pg_temp.openpost_v7_pending(153) THEN
		IF v7_adopted THEN
			-- Preserve provider receipts while adding user-completed inbox delivery.
			CREATE TABLE provider_deliveries_with_inbox (
			  id TEXT PRIMARY KEY,
			  workspace_id TEXT NOT NULL,
			  publication_id TEXT NOT NULL,
			  rendition_id TEXT NOT NULL,
			  social_account_id TEXT NOT NULL,
			  target_key TEXT NOT NULL,
			  provider TEXT NOT NULL,
			  state TEXT NOT NULL,
			  retry_safety TEXT NOT NULL DEFAULT 'never',
			  safe_error_class TEXT NOT NULL DEFAULT '',
			  safe_error_code TEXT NOT NULL DEFAULT '',
			  error_http_status INTEGER NOT NULL DEFAULT 0,
			  terminal_reason TEXT NOT NULL DEFAULT '',
			  current_attempt_id TEXT NOT NULL,
			  current_attempt_number INTEGER NOT NULL,
			  current_attempt_created_at TIMESTAMPTZ NOT NULL,
			  external_id TEXT NOT NULL DEFAULT '',
			  external_url TEXT NOT NULL DEFAULT '',
			  last_reconciled_at TIMESTAMPTZ,
			  next_reconciliation_at TIMESTAMPTZ,
			  created_at TIMESTAMPTZ NOT NULL DEFAULT current_timestamp,
			  updated_at TIMESTAMPTZ NOT NULL DEFAULT current_timestamp,
			  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
			  FOREIGN KEY (publication_id, workspace_id)
			    REFERENCES publications(id, workspace_id) ON DELETE CASCADE,
			  FOREIGN KEY (rendition_id, publication_id, social_account_id, target_key)
			    REFERENCES renditions(id, publication_id, social_account_id, target_key) ON DELETE CASCADE,
			  FOREIGN KEY (current_attempt_id) REFERENCES provider_write_attempts(id) ON DELETE CASCADE,
			  UNIQUE (rendition_id, target_key),
			  CHECK (target_key <> ''),
			  CHECK (provider <> ''),
			  CHECK (current_attempt_number > 0),
			  CHECK (state IN (
			    'queued', 'submitted', 'processing', 'provider_scheduled',
			    'live', 'rejected', 'ambiguous', 'manual_resolution', 'awaiting_user'
			  ))
			);
			INSERT INTO provider_deliveries_with_inbox (id,workspace_id,publication_id,rendition_id,social_account_id,target_key,provider,state,terminal_reason,current_attempt_id,current_attempt_number,current_attempt_created_at,external_id,external_url,last_reconciled_at,next_reconciliation_at,created_at,updated_at,retry_safety,safe_error_class,safe_error_code,error_http_status) SELECT id,workspace_id,publication_id,rendition_id,social_account_id,target_key,provider,state,terminal_reason,current_attempt_id,current_attempt_number,current_attempt_created_at,external_id,external_url,last_reconciled_at,next_reconciliation_at,created_at,updated_at,retry_safety,safe_error_class,safe_error_code,error_http_status FROM provider_deliveries;
			DROP TABLE provider_deliveries;
			ALTER TABLE provider_deliveries_with_inbox RENAME TO provider_deliveries;
			CREATE INDEX IF NOT EXISTS provider_deliveries_publication_state_idx
			  ON provider_deliveries (publication_id, state, updated_at);
			CREATE INDEX IF NOT EXISTS provider_deliveries_reconcile_idx
			  ON provider_deliveries (state, next_reconciliation_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(153);
	END IF;

	-- 154_account_aliases.sql
	IF pg_temp.openpost_v7_pending(154) THEN
		IF v7_adopted THEN
			-- Internal labels never replace provider usernames or publishing identities.
			ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS alias TEXT NOT NULL DEFAULT '';
		END IF;
		PERFORM pg_temp.openpost_v7_record(154);
	END IF;

	-- 155_image_generation.sql
	IF pg_temp.openpost_v7_pending(155) THEN
		IF v7_adopted THEN
			ALTER TABLE editor_ai_calls ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'openrouter';
			ALTER TABLE editor_ai_calls ADD COLUMN IF NOT EXISTS operation TEXT NOT NULL DEFAULT 'assistant';
			CREATE TABLE image_generation_runs (
			    id TEXT PRIMARY KEY,
			    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			    project_id TEXT NOT NULL,
			    idempotency_key TEXT NOT NULL,
			    fingerprint TEXT NOT NULL,
			    request_json TEXT NOT NULL,
			    authority_json TEXT NOT NULL,
			    source_media_id TEXT REFERENCES media_attachments(id) ON DELETE SET NULL,
			    result_media_id TEXT REFERENCES media_attachments(id) ON DELETE SET NULL,
			    endpoint TEXT NOT NULL,
			    provider_request_id TEXT NOT NULL DEFAULT '',
			    state TEXT NOT NULL,
			    error_message TEXT NOT NULL DEFAULT '',
			    billing_state TEXT NOT NULL DEFAULT 'pending',
			    cost_microusd BIGINT,
			    lease_token TEXT NOT NULL DEFAULT '',
			    lease_expires_at TIMESTAMP,
			    created_at TIMESTAMP NOT NULL,
			    updated_at TIMESTAMP NOT NULL,
			    UNIQUE(user_id, workspace_id, idempotency_key)
			);
			CREATE INDEX image_generation_project ON image_generation_runs(workspace_id, user_id, project_id, created_at);
			CREATE INDEX image_generation_source ON image_generation_runs(source_media_id);
			CREATE INDEX image_generation_result ON image_generation_runs(result_media_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(155);
	END IF;

	-- 156_monthly_usage_reservations.sql
	IF pg_temp.openpost_v7_pending(156) THEN
		IF v7_adopted THEN
			CREATE TABLE monthly_usage_reservations (
			 operation_key TEXT PRIMARY KEY,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 metric TEXT NOT NULL,
			 period_start TIMESTAMP NOT NULL,
			 state TEXT NOT NULL CHECK (state IN ('held', 'committed', 'released')),
			 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			 updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
			CREATE INDEX idx_monthly_usage_reservations_workspace ON monthly_usage_reservations (workspace_id, metric, period_start);
		END IF;
		PERFORM pg_temp.openpost_v7_record(156);
	END IF;

	-- 157_auth_rate_limits.sql
	IF pg_temp.openpost_v7_pending(157) THEN
		IF v7_adopted THEN
			CREATE TABLE IF NOT EXISTS auth_rate_limits (
			    key_hash TEXT PRIMARY KEY,
			    expires_at BIGINT NOT NULL,
			    attempts BIGINT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS auth_rate_limits_expiry_idx ON auth_rate_limits (expires_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(157);
	END IF;

	-- 158_publication_reviews.sql
	IF pg_temp.openpost_v7_pending(158) THEN
		IF v7_adopted THEN
			ALTER TABLE publications ADD COLUMN IF NOT EXISTS review_id TEXT NOT NULL DEFAULT '';
			ALTER TABLE publications ADD COLUMN IF NOT EXISTS review_epoch INTEGER NOT NULL DEFAULT 0;
			ALTER TABLE publications ADD COLUMN IF NOT EXISTS review_state TEXT NOT NULL DEFAULT '';
			CREATE TABLE publication_reviews (
			 id TEXT PRIMARY KEY,
			 publication_id TEXT NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 requested_by TEXT NOT NULL,
			 reviewer_id TEXT NOT NULL,
			 epoch INTEGER NOT NULL,
			 includes_schedule BOOLEAN NOT NULL,
			 snapshot_json TEXT NOT NULL,
			 fingerprints_json TEXT NOT NULL,
			 note TEXT NOT NULL,
			 decision TEXT NOT NULL DEFAULT '',
			 feedback TEXT NOT NULL DEFAULT '',
			 created_at TIMESTAMP NOT NULL,
			 decided_at TIMESTAMP,
			 UNIQUE(publication_id, epoch)
			);
			CREATE INDEX publication_reviews_reviewer ON publication_reviews(workspace_id, reviewer_id, created_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(158);
	END IF;

	-- 159_analytics_snapshot_lookup.sql
	IF pg_temp.openpost_v7_pending(159) THEN
		IF v7_adopted THEN
			CREATE INDEX IF NOT EXISTS analytics_rendition_snapshots_rendition_workspace_captured_idx
			  ON analytics_rendition_snapshots (rendition_id, workspace_id, captured_at);
		END IF;
		PERFORM pg_temp.openpost_v7_record(159);
	END IF;

	-- 160_publication_calendar_lookup.sql
	IF pg_temp.openpost_v7_pending(160) THEN
		IF v7_adopted THEN
			-- Keep this expression aligned with publicationCalendarOccurrenceSQL.
			-- Planned posts use authored schedule times; published posts use recorded outcomes.
			CREATE INDEX IF NOT EXISTS publications_workspace_calendar_idx
			  ON publications (
			    workspace_id,
			    (CASE
			      WHEN status = 'published' THEN COALESCE(actual_run_at, scheduled_at, updated_at, created_at)
			      ELSE scheduled_at
			    END),
			    id
			  )
			  WHERE status IN ('scheduled', 'publishing', 'published');
		END IF;
		PERFORM pg_temp.openpost_v7_record(160);
	END IF;

	-- 162_instagram_login_apps.sql
	IF pg_temp.openpost_v7_pending(162) THEN
		IF v7_adopted THEN
			-- Keep the existing identity for every other provider and legacy Instagram
			-- app, while allowing a separate Instagram Login application alongside it.
			DROP INDEX IF EXISTS provider_apps_provider_instance_idx;
			CREATE UNIQUE INDEX provider_apps_provider_instance_idx
			    ON provider_apps (provider, instance_url,
			        (CASE WHEN provider = 'instagram' AND connection_mode = 'instagram_login'
			            THEN 'instagram_login' ELSE '' END));
		END IF;
		PERFORM pg_temp.openpost_v7_record(162);
	END IF;

	-- 165_inbox_freshness.sql
	IF pg_temp.openpost_v7_pending(165) THEN
		IF v7_adopted THEN
			CREATE TABLE IF NOT EXISTS inbox_heads (
			  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
			  revision BIGINT NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS inbox_changes (
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  revision BIGINT NOT NULL,
			  kind TEXT NOT NULL CHECK (kind IN ('conversation','message','engagement')),
			  conversation_id TEXT NOT NULL DEFAULT '',
			  message_id TEXT NOT NULL DEFAULT '',
			  engagement_id TEXT NOT NULL DEFAULT '',
			  deleted BOOLEAN NOT NULL DEFAULT FALSE,
			  PRIMARY KEY (workspace_id, revision)
			);
			CREATE TABLE IF NOT EXISTS inbox_activity (
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			  client_id TEXT NOT NULL,
			  view TEXT NOT NULL,
			  conversation_id TEXT NOT NULL DEFAULT '',
			  social_account_id TEXT NOT NULL DEFAULT '',
			  expires_at TIMESTAMP NOT NULL,
			  PRIMARY KEY (workspace_id, user_id, client_id)
			);
			CREATE INDEX IF NOT EXISTS inbox_activity_expiry_idx ON inbox_activity (expires_at, social_account_id);
			CREATE TABLE IF NOT EXISTS message_operations (
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
			  operation_id TEXT NOT NULL,
			  body_hash TEXT NOT NULL,
			  message_id TEXT NOT NULL REFERENCES direct_messages(id),
			  PRIMARY KEY (workspace_id, user_id, conversation_id, operation_id)
			);
			CREATE TABLE IF NOT EXISTS message_event_checkpoints (
			  social_account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
			  cursor TEXT NOT NULL DEFAULT '',
			  bootstrap_cursor TEXT NOT NULL DEFAULT '',
			  initialized BOOLEAN NOT NULL DEFAULT FALSE,
			  history_cursor TEXT NOT NULL DEFAULT '',
			  history_complete BOOLEAN NOT NULL DEFAULT FALSE,
			  lease_owner TEXT NOT NULL DEFAULT '',
			  lease_until TIMESTAMP,
			  next_poll_at TIMESTAMP,
			  failure_count INTEGER NOT NULL DEFAULT 0
			);
			CREATE TABLE IF NOT EXISTS message_reactions (
			  message_id TEXT NOT NULL REFERENCES direct_messages(id) ON DELETE CASCADE,
			  actor_remote_id TEXT NOT NULL,
			  value TEXT NOT NULL,
			  PRIMARY KEY (message_id, actor_remote_id, value)
			);
			ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS client_operation_id TEXT NOT NULL DEFAULT '';
			ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP;
			ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS provider_read_at TIMESTAMP;
			CREATE TABLE IF NOT EXISTS message_history_checkpoints (
			  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
			  cursor TEXT NOT NULL DEFAULT '',
			  complete BOOLEAN NOT NULL DEFAULT FALSE
			);
			CREATE TABLE IF NOT EXISTS engagement_operations (
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			  item_id TEXT NOT NULL REFERENCES engagement_items(id) ON DELETE CASCADE,
			  operation_id TEXT NOT NULL,
			  body_hash TEXT NOT NULL,
			  job_id TEXT NOT NULL, -- Keep the replay receipt if job history is pruned.
			  PRIMARY KEY(workspace_id,user_id,item_id,operation_id)
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(165);
	END IF;

	-- 166_provider_inbox_ingress.sql
	IF pg_temp.openpost_v7_pending(166) THEN
		IF v7_adopted THEN
			-- Provider callbacks are acknowledged only after encrypted receipts commit.
			-- Scope receipt identity to the exact account grant, so reconnects cannot
			-- replay private events into a replacement authorization.
			CREATE TABLE provider_inbox_receipts (
			    id TEXT PRIMARY KEY,
			    provider_app_id TEXT NOT NULL,
			    account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			    oauth_grant_id TEXT NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
			    event_key TEXT NOT NULL,
			    kind TEXT NOT NULL,
			    payload_encrypted BYTEA NOT NULL,
			    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			    processed_at TIMESTAMP,
			    attempts INTEGER NOT NULL DEFAULT 0,
			    next_attempt_at BIGINT NOT NULL DEFAULT 0,
			    lease_owner TEXT NOT NULL DEFAULT '',
			    lease_until BIGINT NOT NULL DEFAULT 0,
			    UNIQUE (provider_app_id, account_id, oauth_grant_id, event_key)
			);
			CREATE INDEX provider_inbox_receipts_pending_idx
			    ON provider_inbox_receipts (next_attempt_at, lease_until, created_at)
			    WHERE processed_at IS NULL;
			CREATE INDEX provider_inbox_receipts_processed_idx
			    ON provider_inbox_receipts (processed_at) WHERE processed_at IS NOT NULL;
			CREATE TABLE provider_inbox_transport_leases (
			    account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
			    owner TEXT NOT NULL,
			    expires_at BIGINT NOT NULL
			);
			CREATE INDEX provider_inbox_receipts_account_idx ON provider_inbox_receipts (account_id);
			CREATE INDEX provider_inbox_receipts_grant_idx ON provider_inbox_receipts (oauth_grant_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(166);
	END IF;

	-- 167_x_messaging_oauth2.sql
	IF pg_temp.openpost_v7_pending(167) THEN
		IF v7_adopted THEN
			-- Supplemental X messaging credentials never replace OAuth1 publishing grants.
			CREATE TABLE x_messaging_grants (
			  social_account_id TEXT PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  remote_user_id TEXT NOT NULL,
			  client_id TEXT NOT NULL,
			  access_token_encrypted BYTEA NOT NULL,
			  refresh_token_encrypted BYTEA,
			  scopes TEXT NOT NULL,
			  expires_at TIMESTAMP NOT NULL,
			  refresh_lease_until TIMESTAMP,
			  invalid BOOLEAN NOT NULL DEFAULT FALSE,
			  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
			CREATE INDEX x_messaging_grants_workspace_idx ON x_messaging_grants(workspace_id);
			CREATE TABLE x_messaging_auth_requests (
			  state TEXT PRIMARY KEY,
			  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  client_id TEXT NOT NULL,
			  verifier_encrypted BYTEA NOT NULL,
			  expires_at TIMESTAMP NOT NULL
			);
			CREATE INDEX x_messaging_auth_requests_expiry_idx ON x_messaging_auth_requests(expires_at);
			CREATE INDEX x_messaging_auth_requests_user_idx ON x_messaging_auth_requests(user_id);
			CREATE INDEX x_messaging_auth_requests_workspace_idx ON x_messaging_auth_requests(workspace_id);
			CREATE INDEX x_messaging_auth_requests_account_idx ON x_messaging_auth_requests(social_account_id);
			-- One bounded rolling request log per remote user and endpoint. Atomic reservations
			-- include failed/ambiguous requests; application restarts cannot reset quotas.
			CREATE TABLE x_messaging_quota_windows (
			  remote_user_id TEXT NOT NULL,
			  operation TEXT NOT NULL,
			  requests_json TEXT NOT NULL DEFAULT '[]',
			  blocked_until TIMESTAMP,
			  PRIMARY KEY (remote_user_id, operation)
			);
			CREATE TABLE x_messaging_subscriptions (
			  id TEXT PRIMARY KEY,
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  remote_user_id TEXT NOT NULL,
			  remote_subscription_id TEXT NOT NULL DEFAULT '',
			  event_type TEXT NOT NULL CHECK (event_type IN ('dm.received', 'dm.sent')),
			  event_limit INTEGER NOT NULL CHECK (event_limit BETWEEN 1 AND 100),
			  received INTEGER NOT NULL DEFAULT 0,
			  last_stop_attempt_at TIMESTAMP,
			  state TEXT NOT NULL CHECK (state IN ('pending', 'active', 'unknown', 'stopped')),
			  expires_at TIMESTAMP NOT NULL,
			  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
			CREATE INDEX x_messaging_subscriptions_account_idx ON x_messaging_subscriptions(social_account_id, state);
			CREATE INDEX x_messaging_subscriptions_workspace_idx ON x_messaging_subscriptions(workspace_id);
			CREATE UNIQUE INDEX x_messaging_subscriptions_live_idx ON x_messaging_subscriptions(remote_user_id, event_type) WHERE state != 'stopped';
			CREATE TABLE x_messaging_receipts (
			  event_uuid TEXT PRIMARY KEY,
			  subscription_id TEXT NOT NULL REFERENCES x_messaging_subscriptions(id) ON DELETE CASCADE,
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  payload_encrypted BYTEA NOT NULL,
			  cost_operation_key TEXT NOT NULL DEFAULT '',
			  processed BOOLEAN NOT NULL DEFAULT FALSE,
			  attempts INTEGER NOT NULL DEFAULT 0,
			  next_attempt_at TIMESTAMP,
			  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
			CREATE INDEX x_messaging_receipts_pending_idx ON x_messaging_receipts(processed, attempts, next_attempt_at, created_at);
			CREATE INDEX x_messaging_receipts_subscription_idx ON x_messaging_receipts(subscription_id);
			CREATE INDEX x_messaging_receipts_account_idx ON x_messaging_receipts(social_account_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(167);
	END IF;

	-- 168_message_provider_tombstones.sql
	IF pg_temp.openpost_v7_pending(168) THEN
		IF v7_adopted THEN
			-- A delete can arrive before discovery or history. Keep provider identity even
			-- when no local message exists. Empty conversation scope means the provider's
			-- message identity is account-wide, as with Mastodon stream deletes.
			CREATE TABLE provider_message_tombstones (
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  remote_conversation_id TEXT NOT NULL DEFAULT '',
			  remote_message_id TEXT NOT NULL CHECK (remote_message_id <> ''),
			  deleted_at TIMESTAMP NOT NULL,
			  PRIMARY KEY (social_account_id, remote_conversation_id, remote_message_id)
			);
			-- Conversation deletion has no local-row prerequisite either. Retain its
			-- observed cutoff after new activity so older history stays inaccessible.
			CREATE TABLE provider_conversation_tombstones (
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  remote_conversation_id TEXT NOT NULL CHECK (remote_conversation_id <> ''),
			  deleted_at TIMESTAMP NOT NULL,
			  PRIMARY KEY (social_account_id, remote_conversation_id)
			);
		END IF;
		INSERT INTO provider_message_tombstones(social_account_id,remote_conversation_id,remote_message_id,deleted_at)
		SELECT c.social_account_id,c.remote_conversation_id,m.remote_message_id,m.deleted_at
		FROM direct_messages AS m JOIN conversations AS c ON c.id=m.conversation_id
		WHERE m.deleted_at IS NOT NULL AND m.remote_message_id<>''
		ON CONFLICT DO NOTHING;
		PERFORM pg_temp.openpost_v7_record(168);
	END IF;

	-- 169_message_reply_target.sql
	IF pg_temp.openpost_v7_pending(169) THEN
		IF v7_adopted THEN
			-- A Mastodon direct message must retain its admitted thread anchor across new
			-- inbound activity and every retry of the same fenced provider operation.
			ALTER TABLE direct_messages ADD COLUMN IF NOT EXISTS reply_to_remote_id TEXT NOT NULL DEFAULT '';
		END IF;
		-- Legacy rows with a provider attempt keep their original empty request field.
		-- Changing it would change the durable payload fingerprint, even after failure.
		UPDATE direct_messages
		SET reply_to_remote_id=COALESCE((
		  SELECT c.last_remote_message_id
		  FROM conversations AS c JOIN social_accounts AS a ON a.id=c.social_account_id
		  WHERE c.id=direct_messages.conversation_id AND a.platform='mastodon'
		),'')
		WHERE direction='outbound' AND remote_message_id='' AND send_status IN ('queued','failed')
		AND NOT EXISTS (
		  SELECT 1 FROM provider_write_attempts AS attempt
		  WHERE attempt.operation_id='messaging:' || direct_messages.id
		);
		PERFORM pg_temp.openpost_v7_record(169);
	END IF;

	-- 170_app_branding.sql
	IF pg_temp.openpost_v7_pending(170) THEN
		IF v7_adopted THEN
			CREATE TABLE IF NOT EXISTS app_branding_profiles (
			  scope_id TEXT PRIMARY KEY,
			  organization_id TEXT NOT NULL,
			  workspace_id TEXT UNIQUE,
			  revision INTEGER NOT NULL DEFAULT 1,
			  profile_json TEXT NOT NULL,
			  allow_workspace_override BOOLEAN NOT NULL DEFAULT FALSE,
			  updated_by TEXT NOT NULL,
			  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
			  FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
			  FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
			  CHECK (revision > 0),
			  CHECK (scope_id <> '' AND profile_json <> '')
			);
			CREATE INDEX IF NOT EXISTS app_branding_profiles_org_idx ON app_branding_profiles (organization_id);
			CREATE UNIQUE INDEX IF NOT EXISTS app_branding_profiles_default_idx ON app_branding_profiles (organization_id) WHERE workspace_id IS NULL;
		END IF;
		PERFORM pg_temp.openpost_v7_record(170);
	END IF;

	-- 171_engagement_account_activity.sql
	IF pg_temp.openpost_v7_pending(171) THEN
		IF v7_adopted THEN
			-- v7's Go preparation step: account-level mentions and reviews have no Rendition.
			ALTER TABLE engagement_items ALTER COLUMN rendition_id DROP NOT NULL;
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'comment';
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS subject_json TEXT NOT NULL DEFAULT '{}';
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS review_reply_check_at TIMESTAMP;
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS review_reply_written_at TIMESTAMP;
			CREATE INDEX IF NOT EXISTS engagement_items_account_thread_idx
			  ON engagement_items (social_account_id, conversation_remote_id, remote_id);
			CREATE INDEX IF NOT EXISTS engagement_items_workspace_kind_idx
			  ON engagement_items (workspace_id, kind, archived_at, remote_created_at);
			CREATE INDEX IF NOT EXISTS engagement_items_review_recheck_idx
			  ON engagement_items (social_account_id, review_reply_check_at) WHERE review_reply_check_at IS NOT NULL;
			CREATE TABLE IF NOT EXISTS engagement_account_sync_states (
			  social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			  feed TEXT NOT NULL CHECK (feed IN ('mentions', 'reviews')),
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  platform TEXT NOT NULL,
			  generation TEXT NOT NULL,
			  grant_id TEXT NOT NULL DEFAULT '',
			  grant_consented_at TIMESTAMP,
			  feature_decided_at TIMESTAMP,
			  cursor TEXT NOT NULL DEFAULT '',
			  cycle_started_at TIMESTAMP,
			  watermark TIMESTAMP,
			  pending_watermark TIMESTAMP,
			  status TEXT NOT NULL DEFAULT 'pending',
			  error_code TEXT NOT NULL DEFAULT '',
			  error_message TEXT NOT NULL DEFAULT '',
			  last_attempted_at TIMESTAMP,
			  last_success_at TIMESTAMP,
			  next_sync_at TIMESTAMP,
			  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
			  PRIMARY KEY(social_account_id, feed)
			);
			CREATE INDEX IF NOT EXISTS engagement_account_sync_workspace_idx
			  ON engagement_account_sync_states (workspace_id, next_sync_at);
			CREATE TABLE IF NOT EXISTS engagement_review_operations (
			  item_id TEXT PRIMARY KEY REFERENCES engagement_items(id) ON DELETE CASCADE,
			  job_id TEXT NOT NULL,
			  state TEXT NOT NULL CHECK (state IN ('active', 'complete', 'rejected')),
			  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(171);
	END IF;

	-- 172_engagement_native_identity.sql
	IF pg_temp.openpost_v7_pending(172) THEN
		IF v7_adopted THEN
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS native_remote_id TEXT NOT NULL DEFAULT '';
			CREATE INDEX IF NOT EXISTS engagement_items_native_identity_idx
			  ON engagement_items (social_account_id, platform, native_remote_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(172);
	END IF;

	-- 173_job_lease_generation.sql
	IF pg_temp.openpost_v7_pending(173) THEN
		IF v7_adopted THEN
			ALTER TABLE jobs ADD COLUMN IF NOT EXISTS lease_generation BIGINT NOT NULL DEFAULT 0;
		END IF;
		PERFORM pg_temp.openpost_v7_record(173);
	END IF;

	-- 174_saved_mentions.sql
	IF pg_temp.openpost_v7_pending(174) THEN
		IF v7_adopted THEN
			CREATE TABLE saved_mentions (
			  id TEXT PRIMARY KEY,
			  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			  name TEXT NOT NULL,
			  name_key TEXT NOT NULL,
			  profile_json TEXT NOT NULL,
			  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
			  UNIQUE (workspace_id, name_key)
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(174);
	END IF;

	-- 175_comment_automation.sql
	IF pg_temp.openpost_v7_pending(175) THEN
		IF v7_adopted THEN
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS automation_stopped_at TIMESTAMPTZ;
			ALTER TABLE engagement_items ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ;
			CREATE TABLE engagement_automation_replies (
			 id TEXT PRIMARY KEY,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 item_id TEXT NOT NULL REFERENCES engagement_items(id) ON DELETE CASCADE,
			 workflow_id TEXT NOT NULL,
			 run_id TEXT NOT NULL,
			 step_id TEXT NOT NULL,
			 user_id TEXT NOT NULL REFERENCES users(id),
			 channel TEXT NOT NULL,
			 recipient_key TEXT NOT NULL DEFAULT '',
			 body TEXT NOT NULL,
			 item_body TEXT NOT NULL,
			 state TEXT NOT NULL,
			 job_id TEXT NOT NULL DEFAULT '',
			 created_at TIMESTAMPTZ NOT NULL,
			 updated_at TIMESTAMPTZ NOT NULL,
			 UNIQUE(item_id, channel),
			 UNIQUE(run_id, step_id)
			);
			CREATE INDEX engagement_automation_workspace_state_idx ON engagement_automation_replies(workspace_id, state, created_at);
			CREATE INDEX engagement_automation_workflow_idx ON engagement_automation_replies(workflow_id, state);
			CREATE INDEX engagement_comment_source_idx ON engagement_items(workspace_id, kind, created_at, id);
			CREATE UNIQUE INDEX engagement_private_recipient_idx ON engagement_automation_replies(workspace_id, recipient_key) WHERE recipient_key <> '' AND channel = 'private';
			CREATE TABLE engagement_automation_optouts (
			 social_account_id TEXT NOT NULL REFERENCES social_accounts(id) ON DELETE CASCADE,
			 author_remote_id TEXT NOT NULL,
			 created_at TIMESTAMPTZ NOT NULL,
			 PRIMARY KEY(social_account_id,author_remote_id)
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(175);
	END IF;

	-- 176_provider_user_resolutions.sql
	IF pg_temp.openpost_v7_pending(176) THEN
		IF v7_adopted THEN
			CREATE TABLE provider_user_resolutions (
			 id TEXT PRIMARY KEY,
			 workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
			 provider TEXT NOT NULL,
			 handle TEXT NOT NULL,
			 provider_user_id TEXT NOT NULL,
			 resolved_at TIMESTAMPTZ NOT NULL,
			 created_at TIMESTAMPTZ NOT NULL,
			 updated_at TIMESTAMPTZ NOT NULL,
			 UNIQUE (provider, workspace_id, handle)
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(176);
	END IF;

	-- 177_credential_failure_generation.sql
	IF pg_temp.openpost_v7_pending(177) THEN
		IF v7_adopted THEN
			ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS credential_failure_generation BIGINT NOT NULL DEFAULT 0;
		END IF;
		PERFORM pg_temp.openpost_v7_record(177);
	END IF;

	-- 178_account_profile_fetched_at.sql
	IF pg_temp.openpost_v7_pending(178) THEN
		IF v7_adopted THEN
			-- Unknown historical fetch dates stay NULL so retention cannot extend them.
			ALTER TABLE social_accounts ADD COLUMN IF NOT EXISTS profile_fetched_at TIMESTAMP;
			CREATE INDEX idx_youtube_profile_refresh ON social_accounts(profile_fetched_at) WHERE platform = 'youtube' AND is_active = TRUE;
		END IF;
		PERFORM pg_temp.openpost_v7_record(178);
	END IF;

	-- 179_workspace_require_client_review.sql
	IF pg_temp.openpost_v7_pending(179) THEN
		IF v7_adopted THEN
			-- Workspaces opt in to client approval for every post; existing workspaces keep per-post review.
			ALTER TABLE workspaces ADD COLUMN IF NOT EXISTS require_client_review BOOLEAN NOT NULL DEFAULT FALSE;
		END IF;
		PERFORM pg_temp.openpost_v7_record(179);
	END IF;

	-- 180_remove_legacy_all_channels_social_sets.sql: v7's Go preparation step.
	-- Remove the synthetic "All channels" Social Set that older v7 releases
	-- created at every start. It duplicated Select all and froze its
	-- membership; a set someone edited (updated_at moved) stays.
	IF pg_temp.openpost_v7_pending(180) THEN
		DELETE FROM social_sets
		WHERE id = 'default:' || workspace_id
			AND name = 'All channels'
			AND is_default = true
			AND updated_at = created_at;
		DELETE FROM social_set_accounts
		WHERE NOT EXISTS (SELECT 1 FROM social_sets WHERE social_sets.id = social_set_accounts.social_set_id);
		PERFORM pg_temp.openpost_v7_record(180);
	END IF;

	-- 181_editor_agent_session_metadata.sql
	IF pg_temp.openpost_v7_pending(181) THEN
		IF v7_adopted THEN
			-- Editor tabs report what they have open so agents can pick the right session,
			-- and tab_id lets one tab keep its session while it moves between projects.
			ALTER TABLE editor_agent_sessions ADD COLUMN IF NOT EXISTS project_name TEXT NOT NULL DEFAULT '';
			ALTER TABLE editor_agent_sessions ADD COLUMN IF NOT EXISTS storage TEXT NOT NULL DEFAULT '';
			ALTER TABLE editor_agent_sessions ADD COLUMN IF NOT EXISTS revision TEXT NOT NULL DEFAULT '';
			ALTER TABLE editor_agent_sessions ADD COLUMN IF NOT EXISTS tab_id TEXT NOT NULL DEFAULT '';
			ALTER TABLE editor_agent_sessions ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMP;
			CREATE INDEX editor_agent_sessions_tab
			    ON editor_agent_sessions(workspace_id, user_id, tab_id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(181);
	END IF;

	-- 182_brand_kit_logos.sql
	IF pg_temp.openpost_v7_pending(182) THEN
		IF v7_adopted THEN
			-- Brand kits keep logos as workspace Media references so designs can place them.
			ALTER TABLE brand_kits ADD COLUMN IF NOT EXISTS logos_json TEXT NOT NULL DEFAULT '[]';
		END IF;
		PERFORM pg_temp.openpost_v7_record(182);
	END IF;

	-- 183_job_retention.sql
	IF pg_temp.openpost_v7_pending(183) THEN
		IF v7_adopted THEN
			-- Jobs record when they were created. Existing rows stay empty: rewriting a
			-- large jobs table inside this migration held its lock past the deploy window,
			-- the API omits an empty creation time, and retention prunes by run_at.
			ALTER TABLE jobs ADD COLUMN IF NOT EXISTS created_at TIMESTAMP;
			-- Newest-first job feeds page by (run_at, id), optionally within one kind and
			-- status. Retention deletes finished rows through jobs_status_run_at_idx.
			CREATE INDEX IF NOT EXISTS jobs_run_at_id_idx ON jobs (run_at, id);
			CREATE INDEX IF NOT EXISTS jobs_type_status_run_at_idx ON jobs (type, status, run_at, id);
		END IF;
		PERFORM pg_temp.openpost_v7_record(183);
	END IF;

	-- 184_publication_authorization_sdk_origin.sql: v7's Go preparation step
	-- widens the actor checks to the SDK origin.
	IF pg_temp.openpost_v7_pending(184) THEN
		IF v7_adopted THEN
			FOR v7_check IN
				SELECT conname FROM pg_constraint
				WHERE conrelid = 'publication_authorizations'::regclass AND contype = 'c'
					AND pg_get_constraintdef(oid) LIKE '%actor_origin%'
			LOOP
				EXECUTE format('ALTER TABLE publication_authorizations DROP CONSTRAINT %I', v7_check);
			END LOOP;
			ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_actor_origin_check
				CHECK (actor_origin IN ('browser', 'api', 'sdk', 'mcp', 'cli', 'worker', 'legacy'));
			ALTER TABLE publication_authorizations ADD CONSTRAINT publication_authorizations_actor_identity_check CHECK (
				(actor_origin = 'browser' AND actor_user_id <> '' AND actor_session_id <> '' AND actor_token_id = '') OR
				(actor_origin IN ('api', 'sdk', 'cli') AND actor_user_id <> '' AND actor_token_id <> '') OR
				(actor_origin = 'mcp' AND actor_user_id <> '' AND (actor_token_id <> '' OR actor_session_id <> '')) OR
				(actor_origin IN ('worker', 'legacy') AND actor_user_id <> '')
			);
		END IF;
		PERFORM pg_temp.openpost_v7_record(184);
	END IF;

	-- v7.43.2 fills native_remote_id at every start once 172 has run, with
	-- inboxactivity.NativeIdentity: a Bluesky reference keeps its at:// URI.
	UPDATE engagement_items
	SET native_remote_id = CASE WHEN platform = 'bluesky' AND remote_id IS JSON OBJECT THEN (
		CASE WHEN json_typeof(remote_id::json -> 'uri') = 'string'
			AND starts_with(remote_id::json ->> 'uri', 'at://')
			AND octet_length(remote_id::json ->> 'uri') <= 512
		THEN remote_id::json ->> 'uri' ELSE remote_id END
	) ELSE remote_id END
	WHERE native_remote_id = '';
END
$catch_up$;
