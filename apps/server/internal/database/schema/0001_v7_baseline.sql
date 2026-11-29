-- OpenPost v7.43.2 PostgreSQL schema (v7 migration 184), the v8 baseline.
-- Generated from pg_dump --schema-only --no-owner --no-privileges of a fully
-- migrated v7.43.2 database. Databases already at v7 migration 184 adopt it
-- without running it.

CREATE FUNCTION openpost_bind_active_publication_job_scope() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.type IN ('publish_post', 'publish_publication')
    AND NEW.status IN ('pending', 'processing')
    AND COALESCE(BTRIM(NEW.scope_id), '') = '' THEN
    IF NEW.type = 'publish_post' THEN
      NEW.scope_id := COALESCE(BTRIM(NEW.payload::jsonb ->> 'post_id'), '');
    ELSE
      NEW.scope_id := COALESCE(BTRIM(NEW.payload::jsonb ->> 'publication_id'), '');
    END IF;
    IF NEW.scope_id = '' THEN
      RAISE EXCEPTION 'active publication jobs require scope_id';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION openpost_prevent_provider_readiness_mutation() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
		BEGIN
			RAISE EXCEPTION 'provider readiness ledger is append-only';
		END;
		$$;

CREATE FUNCTION openpost_prevent_publication_authorization_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
			BEGIN
				RAISE EXCEPTION 'publication authorization receipts are immutable';
			END;
			$$;

CREATE FUNCTION openpost_safe_json_text(payload_text text, key_text text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE STRICT
    AS $$
BEGIN
  RETURN payload_text::jsonb ->> key_text;
EXCEPTION WHEN invalid_text_representation THEN
  RETURN NULL;
END
$$;

CREATE TABLE account_features (
    social_account_id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    feature character varying NOT NULL,
    enabled boolean NOT NULL,
    decided_by_user_id character varying DEFAULT ''::character varying NOT NULL,
    source character varying DEFAULT ''::character varying NOT NULL,
    decided_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE ai_prompt_overrides (
    key character varying NOT NULL,
    value_encrypted bytea NOT NULL,
    updated_by_id character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE analytics_account_snapshots (
    id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    metrics_json text DEFAULT '{}'::text NOT NULL,
    captured_at timestamp without time zone NOT NULL,
    capture_key text DEFAULT ''::text NOT NULL,
    metric_metadata_json text DEFAULT '{}'::text NOT NULL
);

CREATE TABLE analytics_rendition_snapshots (
    id text NOT NULL,
    workspace_id text NOT NULL,
    publication_id text NOT NULL,
    rendition_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    metrics_json text DEFAULT '{}'::text NOT NULL,
    captured_at timestamp without time zone NOT NULL,
    capture_key text DEFAULT ''::text NOT NULL,
    metric_metadata_json text DEFAULT '{}'::text NOT NULL
);

CREATE TABLE analytics_sync_states (
    id text NOT NULL,
    workspace_id text NOT NULL,
    subject_type text NOT NULL,
    subject_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    metrics_json text DEFAULT '{}'::text NOT NULL,
    last_attempted_at timestamp without time zone,
    last_success_at timestamp without time zone,
    next_sync_at timestamp without time zone,
    unchanged_streak integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    metric_metadata_json text DEFAULT '{}'::text NOT NULL
);

CREATE TABLE api_tokens (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    name character varying NOT NULL,
    client_id character varying DEFAULT ''::character varying NOT NULL,
    installation_id character varying DEFAULT ''::character varying NOT NULL,
    token_hash character varying NOT NULL,
    token_prefix character varying NOT NULL,
    scope character varying DEFAULT 'cli:full'::character varying NOT NULL,
    workspace_id character varying,
    organization_id character varying,
    identity_provider_id character varying,
    assured_at timestamp with time zone,
    audience character varying,
    expires_at timestamp with time zone,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE app_branding_profiles (
    scope_id text NOT NULL,
    organization_id text NOT NULL,
    workspace_id text,
    revision integer DEFAULT 1 NOT NULL,
    profile_json text NOT NULL,
    allow_workspace_override boolean DEFAULT false NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT app_branding_profiles_check CHECK (((scope_id <> ''::text) AND (profile_json <> ''::text))),
    CONSTRAINT app_branding_profiles_revision_check CHECK ((revision > 0))
);

CREATE TABLE auth_challenges (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    type character varying NOT NULL,
    payload character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE auth_rate_limits (
    key_hash text NOT NULL,
    expires_at bigint NOT NULL,
    attempts bigint NOT NULL
);

CREATE TABLE billing_checkout_attempts (
    checkout_attempt_id text NOT NULL,
    organization_id text NOT NULL,
    workspace_id text,
    user_id text,
    provider text DEFAULT 'whop'::text NOT NULL,
    provider_price_id text NOT NULL,
    provider_subscription_id text,
    plan_id text NOT NULL,
    billing_period text NOT NULL,
    status text DEFAULT 'created'::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    return_path text DEFAULT ''::text NOT NULL,
    return_consumed_at timestamp without time zone,
    confirmation_key text DEFAULT ''::text NOT NULL
);

CREATE TABLE billing_checkout_cancellations (
    checkout_attempt_id text NOT NULL,
    organization_id text NOT NULL,
    provider text DEFAULT 'paddle'::text NOT NULL,
    provider_subscription_id text DEFAULT ''::text NOT NULL,
    canceled_at timestamp without time zone NOT NULL,
    resolved_at timestamp without time zone
);

CREATE TABLE billing_customers (
    provider text NOT NULL,
    provider_customer_id text NOT NULL,
    email text DEFAULT ''::text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    raw_payload text DEFAULT '{}'::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE billing_subscriptions (
    organization_id text NOT NULL,
    workspace_id text,
    provider text DEFAULT 'whop'::text NOT NULL,
    provider_customer_id text NOT NULL,
    provider_subscription_id text NOT NULL,
    provider_product_id text,
    provider_price_id text,
    status text NOT NULL,
    plan_id text DEFAULT ''::text NOT NULL,
    entitlement_snapshot text DEFAULT '{}'::text NOT NULL,
    current_period_end timestamp without time zone,
    cancel_at_period_end boolean DEFAULT false NOT NULL,
    raw_payload text DEFAULT '{}'::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    provider_updated_at timestamp without time zone,
    past_due_since timestamp without time zone
);

CREATE TABLE billing_webhook_events (
    event_id text NOT NULL,
    provider text DEFAULT 'whop'::text NOT NULL,
    event_type text NOT NULL,
    processed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    occurred_at timestamp without time zone,
    discord_notification_sent_at timestamp without time zone
);

CREATE TABLE bot_connection_nonces (
    id text NOT NULL,
    provider text NOT NULL,
    workspace_id text NOT NULL,
    created_by_user_id text NOT NULL,
    nonce_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expected_subject_reference text DEFAULT ''::text NOT NULL,
    CONSTRAINT bot_connection_nonces_nonce_hash_check CHECK (((nonce_hash <> ''::text) AND (length(nonce_hash) = 64))),
    CONSTRAINT bot_connection_nonces_provider_check CHECK (((provider <> ''::text) AND (length(provider) <= 32)))
);

CREATE TABLE bot_ingress_events (
    id text NOT NULL,
    provider text NOT NULL,
    provider_event_id text NOT NULL,
    kind text NOT NULL,
    workspace_id text,
    social_account_id text DEFAULT ''::text NOT NULL,
    connection_nonce_id text DEFAULT ''::text NOT NULL,
    subject_reference text DEFAULT ''::text NOT NULL,
    parent_reference text DEFAULT ''::text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    processed_at timestamp with time zone,
    safe_error_code text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    content_profile text DEFAULT ''::text NOT NULL,
    content_text text DEFAULT ''::text NOT NULL,
    metrics_json text DEFAULT '{}'::text NOT NULL,
    processing_attempts integer DEFAULT 0 NOT NULL,
    CONSTRAINT bot_ingress_events_connection_nonce_id_check CHECK ((length(connection_nonce_id) <= 200)),
    CONSTRAINT bot_ingress_events_kind_check CHECK (((kind <> ''::text) AND (length(kind) <= 64))),
    CONSTRAINT bot_ingress_events_parent_reference_check CHECK ((length(parent_reference) <= 500)),
    CONSTRAINT bot_ingress_events_provider_check CHECK (((provider <> ''::text) AND (length(provider) <= 32))),
    CONSTRAINT bot_ingress_events_provider_event_id_check CHECK (((provider_event_id <> ''::text) AND (length(provider_event_id) <= 200))),
    CONSTRAINT bot_ingress_events_safe_error_code_check CHECK ((length(safe_error_code) <= 64)),
    CONSTRAINT bot_ingress_events_social_account_id_check CHECK ((length(social_account_id) <= 200)),
    CONSTRAINT bot_ingress_events_subject_reference_check CHECK ((length(subject_reference) <= 500)),
    CONSTRAINT bot_ingress_events_workspace_id_check CHECK ((length(workspace_id) <= 200))
);

CREATE TABLE brand_fonts (
    id character varying NOT NULL,
    brand_kit_id character varying NOT NULL,
    media_id character varying NOT NULL,
    family character varying NOT NULL,
    weight bigint DEFAULT 400 NOT NULL,
    style character varying DEFAULT 'normal'::character varying NOT NULL,
    license_acknowledged_by character varying NOT NULL,
    license_acknowledged_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE brand_kits (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying DEFAULT 'Workspace brand'::character varying NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    colors_json character varying DEFAULT '[]'::character varying NOT NULL,
    text_styles_json character varying DEFAULT '{}'::character varying NOT NULL,
    backgrounds_json character varying DEFAULT '[]'::character varying NOT NULL,
    logos_json character varying DEFAULT '[]'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE cli_auth_sessions (
    id character varying NOT NULL,
    user_id character varying,
    device_code_hash character varying NOT NULL,
    user_code_hash character varying NOT NULL,
    client_name character varying NOT NULL,
    client_version character varying,
    client_os character varying,
    requested_scopes character varying DEFAULT 'cli:full'::character varying NOT NULL,
    workspace_id character varying,
    organization_id character varying,
    identity_provider_id character varying,
    assured_at timestamp with time zone,
    token_expires_at timestamp with time zone,
    status character varying DEFAULT 'pending'::character varying NOT NULL,
    interval_seconds bigint DEFAULT 5 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    last_polled_at timestamp with time zone,
    approved_at timestamp with time zone,
    denied_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE connector_connection_sessions (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    installation_id character varying NOT NULL,
    state character varying NOT NULL,
    connection_ref character varying DEFAULT ''::character varying NOT NULL,
    accounts_json character varying DEFAULT '[]'::character varying NOT NULL,
    error_kind character varying DEFAULT ''::character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE conversations (
    id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    remote_conversation_id text NOT NULL,
    counterpart_remote_id text DEFAULT ''::text NOT NULL,
    counterpart_name text DEFAULT ''::text NOT NULL,
    counterpart_handle text DEFAULT ''::text NOT NULL,
    counterpart_avatar_url text DEFAULT ''::text NOT NULL,
    last_message_at timestamp without time zone,
    last_message_preview text DEFAULT ''::text NOT NULL,
    last_remote_message_id text DEFAULT ''::text NOT NULL,
    unread_count integer DEFAULT 0 NOT NULL,
    read_at timestamp without time zone,
    archived_at timestamp without time zone,
    messaging_window_expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_documents (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    created_by_id character varying NOT NULL,
    title character varying NOT NULL,
    schema_version bigint DEFAULT 1 NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    preset_key character varying DEFAULT ''::character varying NOT NULL,
    width_px bigint NOT NULL,
    height_px bigint NOT NULL,
    brand_kit_id character varying,
    brand_kit_revision bigint DEFAULT 0 NOT NULL,
    export_format character varying DEFAULT 'png'::character varying NOT NULL,
    export_quality double precision DEFAULT 0.92 NOT NULL,
    export_matte_color character varying DEFAULT '#ffffff'::character varying NOT NULL,
    source_media_id character varying,
    cover_preview_media_id character varying,
    is_favorite boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at timestamp with time zone
);

CREATE TABLE design_media_references (
    design_document_id character varying NOT NULL,
    design_page_id character varying NOT NULL,
    media_id character varying NOT NULL,
    usage character varying DEFAULT 'layer'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_pages (
    id character varying NOT NULL,
    design_document_id character varying NOT NULL,
    name character varying NOT NULL,
    display_order bigint NOT NULL,
    background_color character varying DEFAULT '#ffffff'::character varying NOT NULL,
    background_json character varying DEFAULT '{}'::character varying NOT NULL,
    scene_json character varying DEFAULT '[]'::character varying NOT NULL,
    preview_media_id character varying,
    latest_export_media_id character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_return_tokens (
    id character varying NOT NULL,
    token_hash character varying NOT NULL,
    workspace_id character varying NOT NULL,
    user_id character varying NOT NULL,
    return_url character varying NOT NULL,
    purpose character varying NOT NULL,
    max_selection bigint NOT NULL,
    constraints_json character varying NOT NULL,
    result_media_ids character varying NOT NULL,
    design_id character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    completed_at timestamp with time zone,
    consumed_at timestamp with time zone
);

CREATE TABLE design_revision_media_index_state (
    revision_id text NOT NULL,
    media_count integer DEFAULT 0 NOT NULL,
    missing_media_count integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'complete'::text NOT NULL,
    failure_code text DEFAULT ''::text NOT NULL,
    processed_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_revision_media_references (
    revision_id text NOT NULL,
    media_id text NOT NULL,
    usage text DEFAULT 'snapshot'::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_revisions (
    id character varying NOT NULL,
    design_document_id character varying NOT NULL,
    revision bigint NOT NULL,
    kind character varying NOT NULL,
    name character varying DEFAULT ''::character varying NOT NULL,
    snapshot bytea NOT NULL,
    created_by_id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at timestamp with time zone
);

CREATE TABLE design_template_media_references (
    design_template_id character varying NOT NULL,
    media_id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE design_templates (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    created_by_id character varying NOT NULL,
    name character varying NOT NULL,
    category character varying DEFAULT ''::character varying NOT NULL,
    preset_key character varying DEFAULT ''::character varying NOT NULL,
    schema_version bigint DEFAULT 1 NOT NULL,
    snapshot_json character varying NOT NULL,
    preview_media_id character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE direct_messages (
    id text NOT NULL,
    workspace_id text NOT NULL,
    conversation_id text NOT NULL,
    remote_message_id text DEFAULT ''::text NOT NULL,
    direction text NOT NULL,
    author_remote_id text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    attachments_json text DEFAULT '[]'::text NOT NULL,
    send_status text DEFAULT 'received'::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    remote_created_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    client_operation_id text DEFAULT ''::text NOT NULL,
    deleted_at timestamp without time zone,
    provider_read_at timestamp without time zone,
    reply_to_remote_id text DEFAULT ''::text NOT NULL,
    CONSTRAINT direct_messages_direction_check CHECK ((direction = ANY (ARRAY['inbound'::text, 'outbound'::text])))
);

CREATE TABLE draft_revision_changes (
    aggregate_type text NOT NULL,
    aggregate_id text NOT NULL,
    revision integer NOT NULL,
    changed_domains text DEFAULT '[]'::text NOT NULL,
    changed_by text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE editor_agent_requests (
    id text NOT NULL,
    session_id text NOT NULL,
    workspace_id text NOT NULL,
    caller_user_id text NOT NULL,
    request_key text NOT NULL,
    operation text NOT NULL,
    arguments_json text NOT NULL,
    status text NOT NULL,
    result_json text DEFAULT '{}'::text NOT NULL,
    error_json text DEFAULT '{}'::text NOT NULL,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    lease_until timestamp without time zone
);

CREATE TABLE editor_agent_sessions (
    id text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    project_id text NOT NULL,
    editor_kind text NOT NULL,
    epoch text NOT NULL,
    created_at timestamp without time zone NOT NULL,
    last_seen_at timestamp without time zone NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    project_name text DEFAULT ''::text NOT NULL,
    storage text DEFAULT ''::text NOT NULL,
    revision text DEFAULT ''::text NOT NULL,
    tab_id text DEFAULT ''::text NOT NULL,
    last_activity_at timestamp without time zone
);

CREATE TABLE editor_ai_calls (
    id text NOT NULL,
    organization_id text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    project_id text NOT NULL,
    run_id text NOT NULL,
    step integer NOT NULL,
    requested_model text NOT NULL,
    model text DEFAULT ''::text NOT NULL,
    provider_request_id text DEFAULT ''::text NOT NULL,
    state text NOT NULL,
    input_tokens bigint,
    output_tokens bigint,
    total_tokens bigint,
    cost_microusd bigint,
    created_at timestamp without time zone NOT NULL,
    finished_at timestamp without time zone,
    provider text DEFAULT 'openrouter'::text NOT NULL,
    operation text DEFAULT 'assistant'::text NOT NULL
);

CREATE TABLE editor_learning_settings (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    enabled boolean DEFAULT true NOT NULL
);

CREATE TABLE editor_library_choices (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    project_id text NOT NULL,
    context text DEFAULT ''::text NOT NULL,
    entry_id text NOT NULL,
    entry_name text NOT NULL,
    editor_kind text NOT NULL,
    last_used_at timestamp without time zone NOT NULL
);

CREATE TABLE editor_library_favorites (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    entry_id text NOT NULL,
    entry_name text NOT NULL,
    editor_kind text NOT NULL,
    device_local boolean NOT NULL,
    favorite boolean NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE editor_preferences (
    id text NOT NULL,
    workspace_id text NOT NULL,
    owner_id text NOT NULL,
    project_id text DEFAULT ''::text NOT NULL,
    editor_kind text NOT NULL,
    context text DEFAULT ''::text NOT NULL,
    rule text NOT NULL,
    source_instruction text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    revision integer NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE editor_styles (
    id text NOT NULL,
    version integer NOT NULL,
    workspace_id text NOT NULL,
    owner_id text NOT NULL,
    name text NOT NULL,
    editor_kind text NOT NULL,
    context text DEFAULT ''::text NOT NULL,
    definition_json text NOT NULL,
    archived boolean DEFAULT false NOT NULL,
    source_instruction text NOT NULL,
    created_at timestamp without time zone NOT NULL
);

CREATE TABLE email_change_challenges (
    id text NOT NULL,
    user_id text NOT NULL,
    old_email text NOT NULL,
    new_email text NOT NULL,
    code_hash text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    sent_at timestamp without time zone,
    consumed_at timestamp without time zone,
    canceled_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE email_verification_challenges (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    code_hash character varying NOT NULL,
    attempts bigint DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    sent_at timestamp with time zone,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE engagement_account_sync_states (
    social_account_id text NOT NULL,
    feed text NOT NULL,
    workspace_id text NOT NULL,
    platform text NOT NULL,
    generation text NOT NULL,
    grant_id text DEFAULT ''::text NOT NULL,
    grant_consented_at timestamp without time zone,
    feature_decided_at timestamp without time zone,
    cursor text DEFAULT ''::text NOT NULL,
    cycle_started_at timestamp without time zone,
    watermark timestamp without time zone,
    pending_watermark timestamp without time zone,
    status text DEFAULT 'pending'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    last_attempted_at timestamp without time zone,
    last_success_at timestamp without time zone,
    next_sync_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT engagement_account_sync_states_feed_check CHECK ((feed = ANY (ARRAY['mentions'::text, 'reviews'::text])))
);

CREATE TABLE engagement_automation_optouts (
    social_account_id text NOT NULL,
    author_remote_id text NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE engagement_automation_replies (
    id text NOT NULL,
    workspace_id text NOT NULL,
    item_id text NOT NULL,
    workflow_id text NOT NULL,
    run_id text NOT NULL,
    step_id text NOT NULL,
    user_id text NOT NULL,
    channel text NOT NULL,
    recipient_key text DEFAULT ''::text NOT NULL,
    body text NOT NULL,
    item_body text NOT NULL,
    state text NOT NULL,
    job_id text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE engagement_items (
    id text NOT NULL,
    workspace_id text NOT NULL,
    rendition_id text,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    remote_id text NOT NULL,
    parent_remote_id text DEFAULT ''::text NOT NULL,
    conversation_remote_id text DEFAULT ''::text NOT NULL,
    author_remote_id text DEFAULT ''::text NOT NULL,
    author_name text DEFAULT ''::text NOT NULL,
    author_handle text DEFAULT ''::text NOT NULL,
    author_avatar_url text DEFAULT ''::text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    is_ours boolean DEFAULT false NOT NULL,
    can_reply boolean DEFAULT false NOT NULL,
    can_hide boolean DEFAULT false NOT NULL,
    can_delete boolean DEFAULT false NOT NULL,
    hidden boolean DEFAULT false NOT NULL,
    read_at timestamp without time zone,
    archived_at timestamp without time zone,
    remote_created_at timestamp without time zone,
    last_seen_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    attachments_json text DEFAULT '[]'::text NOT NULL,
    edited_at timestamp without time zone,
    deleted_at timestamp without time zone,
    can_like boolean DEFAULT false NOT NULL,
    can_unlike boolean DEFAULT false NOT NULL,
    liked boolean DEFAULT false NOT NULL,
    kind text DEFAULT 'comment'::text NOT NULL,
    subject_json text DEFAULT '{}'::text NOT NULL,
    review_reply_check_at timestamp without time zone,
    review_reply_written_at timestamp without time zone,
    native_remote_id text DEFAULT ''::text NOT NULL,
    automation_stopped_at timestamp with time zone,
    replied_at timestamp with time zone
);

CREATE TABLE engagement_operations (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    item_id text NOT NULL,
    operation_id text NOT NULL,
    body_hash text NOT NULL,
    job_id text NOT NULL
);

CREATE TABLE engagement_review_operations (
    item_id text NOT NULL,
    job_id text NOT NULL,
    state text NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT engagement_review_operations_state_check CHECK ((state = ANY (ARRAY['active'::text, 'complete'::text, 'rejected'::text])))
);

CREATE TABLE engagement_sync_states (
    id text NOT NULL,
    workspace_id text NOT NULL,
    rendition_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    cursor text DEFAULT ''::text NOT NULL,
    backfill_complete boolean DEFAULT false NOT NULL,
    last_attempted_at timestamp without time zone,
    last_success_at timestamp without time zone,
    next_sync_at timestamp without time zone,
    empty_streak integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_app_account_grants (
    installation_id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_app_installations (
    id text NOT NULL,
    application_id text NOT NULL,
    sponsor_user_id text NOT NULL,
    scopes text NOT NULL,
    token_family_id text NOT NULL,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_app_workspace_grants (
    installation_id text NOT NULL,
    workspace_id text NOT NULL,
    all_current_accounts boolean DEFAULT false NOT NULL,
    organization_id text DEFAULT ''::text NOT NULL,
    identity_provider_id text DEFAULT ''::text NOT NULL,
    assured_at timestamp without time zone,
    credential_expires_at timestamp without time zone,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_applications (
    id text NOT NULL,
    client_id text NOT NULL,
    name text NOT NULL,
    client_type text NOT NULL,
    client_secret_hash text DEFAULT ''::text NOT NULL,
    redirect_uris_json text NOT NULL,
    allowed_scopes text NOT NULL,
    created_by_user_id text,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_oauth_codes (
    id text NOT NULL,
    code_hash text NOT NULL,
    installation_id text NOT NULL,
    client_id text NOT NULL,
    redirect_uri text NOT NULL,
    resource text NOT NULL,
    code_challenge text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    consumed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_refresh_tokens (
    id text NOT NULL,
    token_hash text NOT NULL,
    token_prefix text NOT NULL,
    installation_id text NOT NULL,
    family_id text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    used_at timestamp without time zone,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_webhook_deliveries (
    id text NOT NULL,
    subscription_id text NOT NULL,
    event_id text NOT NULL,
    event_type text NOT NULL,
    payload_json text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    response_status integer DEFAULT 0 NOT NULL,
    last_error text DEFAULT ''::text NOT NULL,
    delivered_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE external_webhook_subscriptions (
    id text NOT NULL,
    installation_id text NOT NULL,
    workspace_id text NOT NULL,
    url text NOT NULL,
    secret_hash text NOT NULL,
    secret_encrypted bytea NOT NULL,
    event_types text NOT NULL,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE feedback_rate_limit_windows (
    user_id text NOT NULL,
    window_start timestamp without time zone NOT NULL,
    request_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT feedback_rate_limit_windows_request_count_check CHECK ((request_count >= 0))
);

CREATE TABLE growth_recommendations (
    id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    remote_account_id text NOT NULL,
    handle text DEFAULT ''::text NOT NULL,
    display_name text DEFAULT ''::text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    avatar_url text DEFAULT ''::text NOT NULL,
    profile_url text DEFAULT ''::text NOT NULL,
    followers_count integer DEFAULT 0 NOT NULL,
    following_count integer DEFAULT 0 NOT NULL,
    mutual_count integer DEFAULT 0 NOT NULL,
    mutuals_json text DEFAULT '[]'::text NOT NULL,
    mutual_exact boolean DEFAULT false NOT NULL,
    follows_viewer boolean DEFAULT false NOT NULL,
    signals_json text DEFAULT '[]'::text NOT NULL,
    score real DEFAULT 0 NOT NULL,
    generation_id text NOT NULL,
    dismissed_at timestamp without time zone,
    follow_state text DEFAULT 'idle'::text NOT NULL,
    follow_error_code text DEFAULT ''::text NOT NULL,
    follow_error_message text DEFAULT ''::text NOT NULL,
    last_seen_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE growth_sync_states (
    id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    status text DEFAULT 'idle'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    current_generation_id text DEFAULT ''::text NOT NULL,
    last_attempted_at timestamp without time zone,
    last_success_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE hosted_waitlist_entries (
    id text NOT NULL,
    email text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    notified_at timestamp without time zone
);

CREATE TABLE idempotency_records (
    id text NOT NULL,
    principal_id text NOT NULL,
    workspace_id text NOT NULL,
    operation_id text NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    state text NOT NULL,
    http_status integer DEFAULT 0 NOT NULL,
    response_json text DEFAULT ''::text NOT NULL,
    resource_id text DEFAULT ''::text NOT NULL,
    job_id text DEFAULT ''::text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    completed_at timestamp without time zone,
    CONSTRAINT idempotency_records_state_check CHECK ((state = ANY (ARRAY['processing'::text, 'completed'::text])))
);

CREATE TABLE identity_audit_events (
    id text NOT NULL,
    organization_id text,
    provider_id text,
    actor_user_id text,
    subject_user_id text,
    action text NOT NULL,
    detail text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE identity_provider_domains (
    id text NOT NULL,
    provider_id text NOT NULL,
    organization_id text NOT NULL,
    domain text NOT NULL,
    verification_hash text NOT NULL,
    verified_at timestamp with time zone,
    created_by_user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE identity_providers (
    id text NOT NULL,
    organization_id text,
    source text DEFAULT 'database'::text NOT NULL,
    issuer text NOT NULL,
    name text NOT NULL,
    client_id text NOT NULL,
    client_secret_encrypted bytea,
    scopes text DEFAULT 'openid profile email'::text NOT NULL,
    email_claim text DEFAULT 'email'::text NOT NULL,
    name_claim text DEFAULT 'name'::text NOT NULL,
    picture_claim text DEFAULT 'picture'::text NOT NULL,
    use_userinfo boolean DEFAULT false NOT NULL,
    require_verified_email boolean DEFAULT true NOT NULL,
    jit_enabled boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    health_status text DEFAULT 'unchecked'::text NOT NULL,
    health_message text DEFAULT ''::text NOT NULL,
    last_checked_at timestamp with time zone,
    created_by_user_id text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE image_editor_effect_presets (
    workspace_id text NOT NULL,
    id text NOT NULL,
    name text NOT NULL,
    effects_json text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE image_generation_runs (
    id text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    project_id text NOT NULL,
    idempotency_key text NOT NULL,
    fingerprint text NOT NULL,
    request_json text NOT NULL,
    authority_json text NOT NULL,
    source_media_id text,
    result_media_id text,
    endpoint text NOT NULL,
    provider_request_id text DEFAULT ''::text NOT NULL,
    state text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    billing_state text DEFAULT 'pending'::text NOT NULL,
    cost_microusd bigint,
    lease_token text DEFAULT ''::text NOT NULL,
    lease_expires_at timestamp without time zone,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE imported_posts (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    social_account_id character varying NOT NULL,
    platform character varying NOT NULL,
    provider_post_id character varying NOT NULL,
    provider_parent_id character varying DEFAULT ''::character varying NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    text character varying DEFAULT ''::character varying NOT NULL,
    external_url character varying DEFAULT ''::character varying NOT NULL,
    published_at timestamp with time zone NOT NULL,
    origin character varying DEFAULT 'external'::character varying NOT NULL,
    first_seen_at timestamp with time zone NOT NULL,
    last_seen_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE inbox_activity (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    client_id text NOT NULL,
    view text NOT NULL,
    conversation_id text DEFAULT ''::text NOT NULL,
    social_account_id text DEFAULT ''::text NOT NULL,
    expires_at timestamp without time zone NOT NULL
);

CREATE TABLE inbox_changes (
    workspace_id text NOT NULL,
    revision bigint NOT NULL,
    kind text NOT NULL,
    conversation_id text DEFAULT ''::text NOT NULL,
    message_id text DEFAULT ''::text NOT NULL,
    engagement_id text DEFAULT ''::text NOT NULL,
    deleted boolean DEFAULT false NOT NULL,
    CONSTRAINT inbox_changes_kind_check CHECK ((kind = ANY (ARRAY['conversation'::text, 'message'::text, 'engagement'::text])))
);

CREATE TABLE inbox_heads (
    workspace_id text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL
);

CREATE TABLE instance_settings (
    key character varying NOT NULL,
    value_encrypted bytea NOT NULL,
    updated_by_id character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE jobs (
    id character varying NOT NULL,
    type character varying NOT NULL,
    scope_id character varying DEFAULT ''::character varying NOT NULL,
    dedupe_key character varying DEFAULT ''::character varying NOT NULL,
    payload character varying NOT NULL,
    status character varying DEFAULT 'pending'::character varying,
    run_at timestamp with time zone NOT NULL,
    attempts bigint DEFAULT 0,
    max_attempts bigint DEFAULT 3,
    last_error character varying,
    locked_at timestamp with time zone,
    locked_by character varying,
    lease_generation bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone
);

CREATE TABLE legacy_publication_authoring_backfill_state (
    key text NOT NULL,
    phase text NOT NULL,
    cursor_id text DEFAULT ''::text NOT NULL,
    processed_count bigint DEFAULT 0 NOT NULL,
    completed_at timestamp without time zone,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE mastodon_instances (
    id character varying NOT NULL,
    provider character varying DEFAULT 'mastodon'::character varying NOT NULL,
    instance_url character varying NOT NULL,
    host character varying NOT NULL,
    client_id character varying NOT NULL,
    client_secret_encrypted bytea NOT NULL,
    redirect_uri character varying NOT NULL,
    scopes character varying DEFAULT 'read write'::character varying NOT NULL,
    registration_status character varying DEFAULT 'registered'::character varying NOT NULL,
    last_verified_at timestamp with time zone,
    blocked_at timestamp with time zone,
    block_reason character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE mcp_media_upload_tickets (
    id text NOT NULL,
    ticket_hash text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    session_id text,
    token_id text,
    client_id text,
    filename text NOT NULL,
    mime_type text,
    size bigint NOT NULL,
    alt_text text,
    expires_at timestamp without time zone NOT NULL,
    consumed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE mcp_oauth_codes (
    id character varying NOT NULL,
    code_hash character varying NOT NULL,
    user_id character varying NOT NULL,
    client_id character varying NOT NULL,
    client_name character varying,
    redirect_uri character varying NOT NULL,
    scope character varying DEFAULT 'mcp:full'::character varying NOT NULL,
    workspace_id character varying,
    organization_id character varying,
    identity_provider_id character varying,
    assured_at timestamp with time zone,
    token_expires_at timestamp with time zone,
    resource character varying,
    code_challenge character varying NOT NULL,
    code_challenge_method character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE mcp_tool_calls (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    workspace_id character varying,
    client_id character varying,
    client_name character varying,
    client_scope character varying,
    client_token_prefix character varying,
    tool_name character varying NOT NULL,
    status character varying NOT NULL,
    error_message character varying,
    duration_ms bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_attachments (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    file_path character varying NOT NULL,
    storage_type character varying DEFAULT 'local'::character varying,
    mime_type character varying,
    processing_status character varying DEFAULT 'ready'::character varying,
    size bigint,
    original_filename character varying,
    width bigint,
    height bigint,
    duration_ms bigint DEFAULT 0 NOT NULL,
    frame_rate double precision DEFAULT 0 NOT NULL,
    aspect_ratio character varying DEFAULT ''::character varying NOT NULL,
    container_format character varying DEFAULT ''::character varying NOT NULL,
    video_codec character varying DEFAULT ''::character varying NOT NULL,
    video_profile character varying DEFAULT ''::character varying NOT NULL,
    audio_codec character varying DEFAULT ''::character varying NOT NULL,
    pixel_format character varying DEFAULT ''::character varying NOT NULL,
    color_space character varying DEFAULT ''::character varying NOT NULL,
    bit_rate bigint DEFAULT 0 NOT NULL,
    rotation bigint DEFAULT 0 NOT NULL,
    audio_channels bigint DEFAULT 0 NOT NULL,
    processing_progress bigint DEFAULT 0 NOT NULL,
    dominant_type character varying DEFAULT ''::character varying NOT NULL,
    analysis_status character varying DEFAULT 'ready'::character varying NOT NULL,
    analysis_error character varying DEFAULT ''::character varying NOT NULL,
    thumbnail_object_key character varying DEFAULT ''::character varying NOT NULL,
    public_url_ready boolean DEFAULT false NOT NULL,
    public_url_checked_at timestamp with time zone,
    public_url_status bigint DEFAULT 0 NOT NULL,
    public_url_error character varying DEFAULT ''::character varying NOT NULL,
    thumbnails character varying,
    file_hash character varying,
    source character varying DEFAULT 'upload'::character varying NOT NULL,
    asset_kind character varying DEFAULT 'library'::character varying NOT NULL,
    parent_media_id character varying,
    design_document_id character varying,
    design_page_id character varying,
    alt_text character varying,
    is_favorite boolean DEFAULT false,
    retention_class character varying DEFAULT 'library'::character varying NOT NULL,
    last_used_at timestamp with time zone,
    trashed_at timestamp with time zone,
    purge_after timestamp with time zone,
    trash_reason character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_collection_items (
    collection_id character varying NOT NULL,
    media_id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_collections (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying NOT NULL,
    color character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_generation_recipes (
    media_id text NOT NULL,
    workspace_id text NOT NULL,
    created_by_id text,
    kind text NOT NULL,
    renderer_key text NOT NULL,
    template_id text NOT NULL,
    template_name text DEFAULT ''::text NOT NULL,
    template_source_url text DEFAULT ''::text NOT NULL,
    catalog_revision text DEFAULT ''::text NOT NULL,
    recipe_json text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_provenance (
    media_id text NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    source_url text NOT NULL,
    creator_name text DEFAULT ''::text NOT NULL,
    creator_url text DEFAULT ''::text NOT NULL,
    license_name text DEFAULT ''::text NOT NULL,
    license_url text DEFAULT ''::text NOT NULL,
    attribution_text text DEFAULT ''::text NOT NULL,
    imported_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_tag_assignments (
    tag_id character varying NOT NULL,
    media_id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE media_tags (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying NOT NULL,
    normalized_name character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE message_event_checkpoints (
    social_account_id text NOT NULL,
    cursor text DEFAULT ''::text NOT NULL,
    bootstrap_cursor text DEFAULT ''::text NOT NULL,
    initialized boolean DEFAULT false NOT NULL,
    history_cursor text DEFAULT ''::text NOT NULL,
    history_complete boolean DEFAULT false NOT NULL,
    lease_owner text DEFAULT ''::text NOT NULL,
    lease_until timestamp without time zone,
    next_poll_at timestamp without time zone,
    failure_count integer DEFAULT 0 NOT NULL
);

CREATE TABLE message_history_checkpoints (
    conversation_id text NOT NULL,
    cursor text DEFAULT ''::text NOT NULL,
    complete boolean DEFAULT false NOT NULL
);

CREATE TABLE message_operations (
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    conversation_id text NOT NULL,
    operation_id text NOT NULL,
    body_hash text NOT NULL,
    message_id text NOT NULL
);

CREATE TABLE message_reactions (
    message_id text NOT NULL,
    actor_remote_id text NOT NULL,
    value text NOT NULL
);

CREATE TABLE messaging_sync_states (
    id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    platform text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    cursor text DEFAULT ''::text NOT NULL,
    backfill_complete boolean DEFAULT false NOT NULL,
    last_attempted_at timestamp without time zone,
    last_success_at timestamp without time zone,
    next_sync_at timestamp without time zone,
    empty_streak integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE monthly_usage_reservations (
    operation_key text NOT NULL,
    workspace_id text NOT NULL,
    metric text NOT NULL,
    period_start timestamp without time zone NOT NULL,
    state text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT monthly_usage_reservations_state_check CHECK ((state = ANY (ARRAY['held'::text, 'committed'::text, 'released'::text])))
);

CREATE TABLE oauth_account_selection_reservations (
    selection_id character varying NOT NULL,
    reserved_at timestamp with time zone NOT NULL
);

CREATE TABLE oauth_account_selections (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    platform character varying NOT NULL,
    instance_url character varying,
    execution_intent character varying DEFAULT ''::character varying NOT NULL,
    access_token_encrypted bytea NOT NULL,
    refresh_token_encrypted bytea,
    token_type character varying,
    token_expires_at timestamp with time zone,
    token_extra_json character varying DEFAULT '{}'::character varying NOT NULL,
    options_json character varying DEFAULT '[]'::character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE oauth_grants (
    id text NOT NULL,
    workspace_id text NOT NULL,
    provider text NOT NULL,
    provider_project_id text DEFAULT ''::text NOT NULL,
    provider_subject text DEFAULT ''::text NOT NULL,
    instance_url text DEFAULT ''::text NOT NULL,
    access_token_encrypted bytea NOT NULL,
    refresh_token_encrypted bytea,
    access_token_expires_at timestamp with time zone,
    refresh_token_expires_at timestamp with time zone,
    granted_scopes text DEFAULT ''::text NOT NULL,
    token_type text DEFAULT ''::text NOT NULL,
    token_version integer DEFAULT 1 NOT NULL,
    execution_mode text DEFAULT 'user_oauth'::text NOT NULL,
    authorization_evidence_json text DEFAULT '{}'::text NOT NULL,
    consented_by_id text DEFAULT ''::text NOT NULL,
    consented_at timestamp with time zone,
    validated_at timestamp with time zone,
    validation_status text DEFAULT 'valid'::text NOT NULL,
    refresh_lease_owner text DEFAULT ''::text NOT NULL,
    refresh_lease_expires_at timestamp with time zone,
    last_refresh_started_at timestamp with time zone,
    last_refresh_finished_at timestamp with time zone,
    last_refresh_error text DEFAULT ''::text NOT NULL,
    revoked_by_id text DEFAULT ''::text NOT NULL,
    revocation_reason text DEFAULT ''::text NOT NULL,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE oidc_auth_requests (
    id text NOT NULL,
    provider_id text NOT NULL,
    user_id text,
    session_id text,
    organization_id text,
    state_hash text NOT NULL,
    nonce_hash text NOT NULL,
    browser_binding_hash text NOT NULL,
    pkce_verifier_encrypted bytea NOT NULL,
    intent text NOT NULL,
    reauth_action text DEFAULT ''::text NOT NULL,
    return_path text DEFAULT '/'::text NOT NULL,
    native boolean DEFAULT false NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE oidc_logout_events (
    provider_id text NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE oidc_native_handoffs (
    id text NOT NULL,
    code_hash text NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    purpose text DEFAULT 'login'::text NOT NULL,
    action text DEFAULT ''::text NOT NULL,
    token_encrypted bytea NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE organization_invitations (
    id character varying NOT NULL,
    organization_id character varying NOT NULL,
    email character varying NOT NULL,
    role character varying DEFAULT 'member'::character varying NOT NULL,
    invited_by_user_id character varying NOT NULL,
    accepted_by_user_id character varying,
    default_workspace_id character varying,
    token_hash character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE organization_lifecycle_audit_events (
    id text NOT NULL,
    organization_id text NOT NULL,
    organization_name text NOT NULL,
    workspace_count integer NOT NULL,
    billing_state text DEFAULT 'none'::text NOT NULL,
    actor_user_id text,
    action text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE organization_members (
    organization_id character varying NOT NULL,
    user_id character varying NOT NULL,
    role character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE organization_ownership_audit_events (
    id text NOT NULL,
    organization_id text NOT NULL,
    transfer_id text NOT NULL,
    actor_user_id text,
    nominee_user_id text,
    action text NOT NULL,
    result text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_ownership_audit_events_result_check CHECK ((result = ANY (ARRAY['succeeded'::text, 'failed'::text])))
);

CREATE TABLE organization_ownership_transfers (
    id text NOT NULL,
    organization_id text NOT NULL,
    prior_owner_user_id text NOT NULL,
    nominee_user_id text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    declined_at timestamp with time zone,
    revoked_at timestamp with time zone,
    expired_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_ownership_transfers_check CHECK ((prior_owner_user_id <> nominee_user_id)),
    CONSTRAINT organization_ownership_transfers_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'declined'::text, 'revoked'::text, 'expired'::text])))
);

CREATE TABLE organization_sso_policies (
    organization_id text NOT NULL,
    mode text DEFAULT 'disabled'::text NOT NULL,
    provider_ids text DEFAULT '[]'::text NOT NULL,
    assurance_max_age_seconds integer DEFAULT 43200 NOT NULL,
    password_login_allowed boolean DEFAULT true NOT NULL,
    api_token_mode text DEFAULT 'scoped'::text NOT NULL,
    max_token_lifetime_seconds integer DEFAULT 2592000 NOT NULL,
    require_token_reauth boolean DEFAULT true NOT NULL,
    updated_by_user_id text,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE organization_theme_assets (
    id text NOT NULL,
    organization_id text NOT NULL,
    kind text NOT NULL,
    name text NOT NULL,
    media_type text NOT NULL,
    object_key text NOT NULL,
    size_bytes integer NOT NULL,
    width integer DEFAULT 0 NOT NULL,
    height integer DEFAULT 0 NOT NULL,
    checksum_sha256 text NOT NULL,
    native_object_key text DEFAULT ''::text NOT NULL,
    native_media_type text DEFAULT ''::text NOT NULL,
    native_size_bytes integer DEFAULT 0 NOT NULL,
    native_checksum_sha256 text DEFAULT ''::text NOT NULL,
    font_family text DEFAULT ''::text NOT NULL,
    font_style text DEFAULT ''::text NOT NULL,
    font_weight integer DEFAULT 0 NOT NULL,
    license_acknowledged boolean DEFAULT false NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_theme_assets_check CHECK (((name <> ''::text) AND (media_type <> ''::text) AND (object_key <> ''::text))),
    CONSTRAINT organization_theme_assets_check1 CHECK ((((width >= 0) AND (width <= 8192)) AND ((height >= 0) AND (height <= 8192)))),
    CONSTRAINT organization_theme_assets_check2 CHECK ((((kind = 'font'::text) AND (width = 0) AND (height = 0)) OR ((kind <> 'font'::text) AND (width > 0) AND (height > 0)))),
    CONSTRAINT organization_theme_assets_check3 CHECK ((((kind = 'font'::text) AND (media_type = 'font/woff2'::text) AND (license_acknowledged = true) AND (font_family <> ''::text) AND ((font_weight >= 100) AND (font_weight <= 900)) AND (native_object_key <> ''::text) AND (native_media_type = ANY (ARRAY['font/ttf'::text, 'font/otf'::text])) AND (native_size_bytes > 0) AND (native_checksum_sha256 <> ''::text)) OR (kind <> 'font'::text))),
    CONSTRAINT organization_theme_assets_check4 CHECK ((((kind <> 'font'::text) AND (native_object_key = ''::text) AND (native_media_type = ''::text) AND (native_size_bytes = 0) AND (native_checksum_sha256 = ''::text)) OR (kind = 'font'::text))),
    CONSTRAINT organization_theme_assets_kind_check CHECK ((kind = ANY (ARRAY['font'::text, 'background'::text, 'texture'::text, 'illustration'::text]))),
    CONSTRAINT organization_theme_assets_size_bytes_check CHECK ((size_bytes > 0))
);

CREATE TABLE organization_theme_draft_assets (
    theme_id text NOT NULL,
    asset_id text NOT NULL
);

CREATE TABLE organization_theme_drafts (
    theme_id text NOT NULL,
    organization_id text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    name text NOT NULL,
    manifest_json text NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_theme_drafts_check CHECK (((revision >= 1) AND (name <> ''::text) AND (manifest_json <> ''::text)))
);

CREATE TABLE organization_theme_revision_assets (
    theme_id text NOT NULL,
    revision integer NOT NULL,
    asset_id text NOT NULL
);

CREATE TABLE organization_theme_revisions (
    theme_id text NOT NULL,
    organization_id text NOT NULL,
    revision integer NOT NULL,
    name text NOT NULL,
    manifest_json text NOT NULL,
    published_by text NOT NULL,
    published_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    source_revision integer,
    CONSTRAINT organization_theme_revisions_check CHECK (((revision >= 1) AND (name <> ''::text) AND (manifest_json <> ''::text))),
    CONSTRAINT organization_theme_revisions_source_revision_check CHECK (((source_revision IS NULL) OR (source_revision >= 1)))
);

CREATE TABLE organization_theme_settings (
    organization_id text NOT NULL,
    default_reference_kind text DEFAULT 'built_in'::text NOT NULL,
    default_reference_id text DEFAULT 'workshop'::text NOT NULL,
    default_reference_version integer DEFAULT 1 NOT NULL,
    assignments_locked boolean DEFAULT false NOT NULL,
    updated_by text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_theme_settings_check CHECK (((default_reference_id <> ''::text) AND (default_reference_version >= 1))),
    CONSTRAINT organization_theme_settings_default_reference_kind_check CHECK ((default_reference_kind = ANY (ARRAY['built_in'::text, 'custom'::text])))
);

CREATE TABLE organization_themes (
    id text NOT NULL,
    organization_id text NOT NULL,
    name text NOT NULL,
    normalized_name text NOT NULL,
    latest_published_revision integer DEFAULT 0 NOT NULL,
    created_by text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT organization_themes_check CHECK (((id <> ''::text) AND (organization_id <> ''::text) AND (name <> ''::text))),
    CONSTRAINT organization_themes_latest_published_revision_check CHECK ((latest_published_revision >= 0))
);

CREATE TABLE organizations (
    id character varying NOT NULL,
    name character varying NOT NULL,
    created_by character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE password_reset_tokens (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    token_hash character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE post_import_states (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    social_account_id character varying NOT NULL,
    platform character varying NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    status character varying DEFAULT 'partial'::character varying NOT NULL,
    cursor character varying DEFAULT ''::character varying NOT NULL,
    import_watermark timestamp with time zone,
    cycle_started_at timestamp with time zone,
    initial_finished_at timestamp with time zone,
    initial_items_seen bigint DEFAULT 0 NOT NULL,
    read_budget_start timestamp with time zone,
    read_budget_used bigint DEFAULT 0 NOT NULL,
    last_attempted_at timestamp with time zone,
    last_success_at timestamp with time zone,
    failure_code character varying DEFAULT ''::character varying NOT NULL,
    failure_message character varying DEFAULT ''::character varying NOT NULL,
    next_eligible_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE posting_schedules (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    set_id character varying,
    utc_hour bigint NOT NULL,
    utc_minute bigint NOT NULL,
    day_of_week bigint NOT NULL,
    label character varying,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE product_analytics_events (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE project_assets (
    id text NOT NULL,
    project_id text NOT NULL,
    workspace_id text NOT NULL,
    media_id text,
    stable_media_id text NOT NULL,
    original_filename text NOT NULL,
    mime_type text NOT NULL,
    size bigint DEFAULT 0 NOT NULL,
    sha256 text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attention_reason text DEFAULT ''::text NOT NULL,
    preparation_json text DEFAULT '{}'::text NOT NULL,
    required boolean DEFAULT true NOT NULL,
    uploaded_by_user_id text NOT NULL,
    device_id text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE prompts (
    id character varying NOT NULL,
    workspace_id character varying,
    user_id character varying,
    text character varying NOT NULL,
    example character varying DEFAULT ''::character varying NOT NULL,
    category character varying NOT NULL,
    is_built_in boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE provider_account_bindings (
    social_account_id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    installation_id character varying NOT NULL,
    connection_ref character varying DEFAULT ''::character varying NOT NULL,
    external_account_id character varying NOT NULL,
    capability_revision character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE provider_approval_reviews (
    id text NOT NULL,
    provider text NOT NULL,
    app_fingerprint text NOT NULL,
    provider_environment text NOT NULL,
    instance_fingerprint text DEFAULT ''::text NOT NULL,
    approval_state text NOT NULL,
    approval_tier text NOT NULL,
    source_url text NOT NULL,
    reviewed_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    operator_ref text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_approval_reviews_app_fingerprint_check CHECK ((app_fingerprint ~~ 'sha256:%'::text)),
    CONSTRAINT provider_approval_reviews_approval_state_check CHECK ((approval_state = ANY (ARRAY['unknown'::text, 'not_required'::text, 'pending'::text, 'trial'::text, 'approved'::text, 'restricted'::text, 'revoked'::text]))),
    CONSTRAINT provider_approval_reviews_approval_tier_check CHECK ((approval_tier <> ''::text)),
    CONSTRAINT provider_approval_reviews_check CHECK ((expires_at > reviewed_at)),
    CONSTRAINT provider_approval_reviews_instance_fingerprint_check CHECK (((instance_fingerprint = ''::text) OR (instance_fingerprint ~~ 'sha256:%'::text))),
    CONSTRAINT provider_approval_reviews_operator_ref_check CHECK ((operator_ref <> ''::text)),
    CONSTRAINT provider_approval_reviews_provider_check CHECK ((provider <> ''::text)),
    CONSTRAINT provider_approval_reviews_provider_environment_check CHECK ((provider_environment = ANY (ARRAY['development'::text, 'sandbox'::text, 'production'::text]))),
    CONSTRAINT provider_approval_reviews_source_url_check CHECK ((source_url ~~ 'https://%'::text))
);

CREATE TABLE provider_apps (
    id character varying NOT NULL,
    provider character varying NOT NULL,
    connection_mode character varying DEFAULT ''::character varying NOT NULL,
    name character varying DEFAULT ''::character varying NOT NULL,
    client_id character varying DEFAULT ''::character varying NOT NULL,
    client_secret_encrypted bytea,
    redirect_uri character varying DEFAULT ''::character varying NOT NULL,
    instance_url character varying DEFAULT ''::character varying NOT NULL,
    bot_token_encrypted bytea,
    bot_username character varying DEFAULT ''::character varying NOT NULL,
    webhook_secret_encrypted bytea,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE provider_certification_checks (
    id text NOT NULL,
    certification_run_id text NOT NULL,
    kind text NOT NULL,
    outcome text NOT NULL,
    error_class text DEFAULT ''::text NOT NULL,
    not_applicable_reason text DEFAULT ''::text NOT NULL,
    external_reference_hash text DEFAULT ''::text NOT NULL,
    completed_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_certification_checks_check CHECK (((outcome <> 'passed'::text) OR (kind <> ALL (ARRAY['publish_immediate'::text, 'publish_scheduled'::text, 'final_result'::text])) OR (external_reference_hash ~~ 'sha256:%'::text))),
    CONSTRAINT provider_certification_checks_check1 CHECK ((((outcome = 'passed'::text) AND (error_class = ''::text) AND (not_applicable_reason = ''::text)) OR ((outcome = 'failed'::text) AND (error_class <> ''::text) AND (not_applicable_reason = ''::text)) OR ((outcome = 'not_applicable'::text) AND (error_class = ''::text) AND (not_applicable_reason <> ''::text)))),
    CONSTRAINT provider_certification_checks_external_reference_hash_check CHECK (((external_reference_hash = ''::text) OR (external_reference_hash ~~ 'sha256:%'::text))),
    CONSTRAINT provider_certification_checks_kind_check CHECK ((kind = ANY (ARRAY['connect'::text, 'authorization'::text, 'discovery'::text, 'observation'::text, 'analytics'::text, 'publish_immediate'::text, 'publish_scheduled'::text, 'final_result'::text, 'refresh'::text, 'revoke'::text]))),
    CONSTRAINT provider_certification_checks_outcome_check CHECK ((outcome = ANY (ARRAY['passed'::text, 'failed'::text, 'not_applicable'::text])))
);

CREATE TABLE provider_certification_runs (
    id text NOT NULL,
    approval_review_id text NOT NULL,
    evidence_kind text NOT NULL,
    subject_digest text NOT NULL,
    provider text NOT NULL,
    app_fingerprint text NOT NULL,
    deployment_environment text NOT NULL,
    provider_environment text NOT NULL,
    instance_fingerprint text DEFAULT ''::text NOT NULL,
    account_kind text DEFAULT ''::text NOT NULL,
    account_reference_hash text DEFAULT ''::text NOT NULL,
    output_profile text DEFAULT ''::text NOT NULL,
    operation text NOT NULL,
    policy_mode text NOT NULL,
    tested_revision text NOT NULL,
    contract_digest text NOT NULL,
    approval_state_at_test text NOT NULL,
    approval_tier_at_test text NOT NULL,
    required_scopes_json text NOT NULL,
    granted_scopes_json text NOT NULL,
    operator_ref text NOT NULL,
    tested_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_certification_runs_account_reference_hash_check CHECK (((account_reference_hash = ''::text) OR (account_reference_hash ~~ 'sha256:%'::text))),
    CONSTRAINT provider_certification_runs_app_fingerprint_check CHECK ((app_fingerprint ~~ 'sha256:%'::text)),
    CONSTRAINT provider_certification_runs_approval_state_at_test_check CHECK ((approval_state_at_test = ANY (ARRAY['unknown'::text, 'not_required'::text, 'pending'::text, 'trial'::text, 'approved'::text, 'restricted'::text, 'revoked'::text]))),
    CONSTRAINT provider_certification_runs_approval_tier_at_test_check CHECK ((approval_tier_at_test <> ''::text)),
    CONSTRAINT provider_certification_runs_check CHECK (((evidence_kind <> 'live'::text) OR (account_reference_hash ~~ 'sha256:%'::text))),
    CONSTRAINT provider_certification_runs_check1 CHECK ((expires_at > tested_at)),
    CONSTRAINT provider_certification_runs_contract_digest_check CHECK ((contract_digest ~~ 'sha256:%'::text)),
    CONSTRAINT provider_certification_runs_deployment_environment_check CHECK ((deployment_environment = ANY (ARRAY['local'::text, 'staging'::text, 'production'::text]))),
    CONSTRAINT provider_certification_runs_evidence_kind_check CHECK ((evidence_kind = ANY (ARRAY['local'::text, 'live'::text]))),
    CONSTRAINT provider_certification_runs_granted_scopes_json_check CHECK ((granted_scopes_json ~~ '[%'::text)),
    CONSTRAINT provider_certification_runs_instance_fingerprint_check CHECK (((instance_fingerprint = ''::text) OR (instance_fingerprint ~~ 'sha256:%'::text))),
    CONSTRAINT provider_certification_runs_operation_check CHECK ((operation = ANY (ARRAY['connect'::text, 'discover'::text, 'observation'::text, 'analytics'::text, 'publish_immediate'::text, 'publish_scheduled'::text, 'refresh'::text, 'revoke'::text]))),
    CONSTRAINT provider_certification_runs_operator_ref_check CHECK ((operator_ref <> ''::text)),
    CONSTRAINT provider_certification_runs_policy_mode_check CHECK ((policy_mode <> ''::text)),
    CONSTRAINT provider_certification_runs_provider_check CHECK ((provider <> ''::text)),
    CONSTRAINT provider_certification_runs_provider_environment_check CHECK ((provider_environment = ANY (ARRAY['development'::text, 'sandbox'::text, 'production'::text]))),
    CONSTRAINT provider_certification_runs_required_scopes_json_check CHECK ((required_scopes_json ~~ '[%'::text)),
    CONSTRAINT provider_certification_runs_subject_digest_check CHECK ((subject_digest ~~ 'sha256:%'::text)),
    CONSTRAINT provider_certification_runs_tested_revision_check CHECK ((length(tested_revision) = 40))
);

CREATE TABLE provider_conversation_tombstones (
    social_account_id text NOT NULL,
    remote_conversation_id text NOT NULL,
    deleted_at timestamp without time zone NOT NULL,
    CONSTRAINT provider_conversation_tombstones_remote_conversation_id_check CHECK ((remote_conversation_id <> ''::text))
);

CREATE TABLE provider_deliveries (
    id text NOT NULL,
    workspace_id text NOT NULL,
    publication_id text NOT NULL,
    rendition_id text NOT NULL,
    social_account_id text NOT NULL,
    target_key text NOT NULL,
    provider text NOT NULL,
    state text NOT NULL,
    retry_safety text DEFAULT 'never'::text NOT NULL,
    safe_error_class text DEFAULT ''::text NOT NULL,
    safe_error_code text DEFAULT ''::text NOT NULL,
    error_http_status integer DEFAULT 0 NOT NULL,
    terminal_reason text DEFAULT ''::text NOT NULL,
    current_attempt_id text NOT NULL,
    current_attempt_number integer NOT NULL,
    current_attempt_created_at timestamp with time zone NOT NULL,
    external_id text DEFAULT ''::text NOT NULL,
    external_url text DEFAULT ''::text NOT NULL,
    last_reconciled_at timestamp with time zone,
    next_reconciliation_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_deliveries_with_inbox_current_attempt_number_check CHECK ((current_attempt_number > 0)),
    CONSTRAINT provider_deliveries_with_inbox_provider_check CHECK ((provider <> ''::text)),
    CONSTRAINT provider_deliveries_with_inbox_state_check CHECK ((state = ANY (ARRAY['queued'::text, 'submitted'::text, 'processing'::text, 'provider_scheduled'::text, 'live'::text, 'rejected'::text, 'ambiguous'::text, 'manual_resolution'::text, 'awaiting_user'::text]))),
    CONSTRAINT provider_deliveries_with_inbox_target_key_check CHECK ((target_key <> ''::text))
);

CREATE TABLE provider_inbox_receipts (
    id text NOT NULL,
    provider_app_id text NOT NULL,
    account_id text NOT NULL,
    oauth_grant_id text NOT NULL,
    event_key text NOT NULL,
    kind text NOT NULL,
    payload_encrypted bytea NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    processed_at timestamp without time zone,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at bigint DEFAULT 0 NOT NULL,
    lease_owner text DEFAULT ''::text NOT NULL,
    lease_until bigint DEFAULT 0 NOT NULL
);

CREATE TABLE provider_inbox_transport_leases (
    account_id text NOT NULL,
    owner text NOT NULL,
    expires_at bigint NOT NULL
);

CREATE TABLE provider_installations (
    id character varying NOT NULL,
    kind character varying NOT NULL,
    provider_id character varying NOT NULL,
    display_name character varying NOT NULL,
    description character varying DEFAULT ''::character varying NOT NULL,
    protocol_version character varying DEFAULT ''::character varying NOT NULL,
    implementation_version character varying DEFAULT ''::character varying NOT NULL,
    capability_revision character varying DEFAULT ''::character varying NOT NULL,
    manifest_json character varying DEFAULT '{}'::character varying NOT NULL,
    config_fingerprint character varying DEFAULT ''::character varying NOT NULL,
    status character varying NOT NULL,
    status_detail character varying DEFAULT ''::character varying NOT NULL,
    required boolean DEFAULT false NOT NULL,
    last_seen_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE provider_message_tombstones (
    social_account_id text NOT NULL,
    remote_conversation_id text DEFAULT ''::text NOT NULL,
    remote_message_id text NOT NULL,
    deleted_at timestamp without time zone NOT NULL,
    CONSTRAINT provider_message_tombstones_remote_message_id_check CHECK ((remote_message_id <> ''::text))
);

CREATE TABLE provider_runtime_control_events (
    id text NOT NULL,
    provider text NOT NULL,
    app_fingerprint text DEFAULT ''::text NOT NULL,
    deployment_environment text DEFAULT ''::text NOT NULL,
    provider_environment text DEFAULT ''::text NOT NULL,
    instance_fingerprint text DEFAULT ''::text NOT NULL,
    account_kind text DEFAULT ''::text NOT NULL,
    output_profile text DEFAULT ''::text NOT NULL,
    operation text DEFAULT ''::text NOT NULL,
    policy_mode text DEFAULT ''::text NOT NULL,
    state text NOT NULL,
    reason_code text NOT NULL,
    starts_at timestamp with time zone NOT NULL,
    expires_at timestamp with time zone,
    operator_ref text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_runtime_control_events_app_fingerprint_check CHECK (((app_fingerprint = ''::text) OR (app_fingerprint ~~ 'sha256:%'::text))),
    CONSTRAINT provider_runtime_control_events_check CHECK (((expires_at IS NULL) OR (expires_at > starts_at))),
    CONSTRAINT provider_runtime_control_events_deployment_environment_check CHECK ((deployment_environment = ANY (ARRAY[''::text, 'local'::text, 'staging'::text, 'production'::text]))),
    CONSTRAINT provider_runtime_control_events_instance_fingerprint_check CHECK (((instance_fingerprint = ''::text) OR (instance_fingerprint ~~ 'sha256:%'::text))),
    CONSTRAINT provider_runtime_control_events_operation_check CHECK ((operation = ANY (ARRAY[''::text, 'connect'::text, 'discover'::text, 'observation'::text, 'analytics'::text, 'publish_immediate'::text, 'publish_scheduled'::text, 'refresh'::text, 'revoke'::text]))),
    CONSTRAINT provider_runtime_control_events_operator_ref_check CHECK ((operator_ref <> ''::text)),
    CONSTRAINT provider_runtime_control_events_provider_check CHECK ((provider <> ''::text)),
    CONSTRAINT provider_runtime_control_events_provider_environment_check CHECK ((provider_environment = ANY (ARRAY[''::text, 'development'::text, 'sandbox'::text, 'production'::text]))),
    CONSTRAINT provider_runtime_control_events_reason_code_check CHECK ((reason_code <> ''::text)),
    CONSTRAINT provider_runtime_control_events_state_check CHECK ((state = ANY (ARRAY['enabled'::text, 'degraded'::text, 'disabled'::text])))
);

CREATE TABLE provider_usage_events (
    id text NOT NULL,
    workspace_id text NOT NULL,
    provider text NOT NULL,
    operation text NOT NULL,
    operation_key text NOT NULL,
    units integer NOT NULL,
    unit_cost_microusd integer NOT NULL,
    cost_microusd integer NOT NULL,
    occurred_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_usage_events_cost_microusd_check CHECK ((cost_microusd >= 0)),
    CONSTRAINT provider_usage_events_unit_cost_microusd_check CHECK ((unit_cost_microusd >= 0)),
    CONSTRAINT provider_usage_events_units_check CHECK ((units > 0))
);

CREATE TABLE provider_usage_period_counters (
    workspace_id text NOT NULL,
    period_start timestamp without time zone NOT NULL,
    provider text NOT NULL,
    operation text NOT NULL,
    event_count integer DEFAULT 0 NOT NULL,
    units integer DEFAULT 0 NOT NULL,
    cost_microusd integer DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    reserved_event_count integer DEFAULT 0 NOT NULL,
    reserved_units integer DEFAULT 0 NOT NULL,
    reserved_cost_microusd integer DEFAULT 0 NOT NULL,
    CONSTRAINT provider_usage_period_counters_cost_microusd_check CHECK ((cost_microusd >= 0)),
    CONSTRAINT provider_usage_period_counters_event_count_check CHECK ((event_count >= 0)),
    CONSTRAINT provider_usage_period_counters_reserved_cost_microusd_check CHECK ((reserved_cost_microusd >= 0)),
    CONSTRAINT provider_usage_period_counters_reserved_event_count_check CHECK ((reserved_event_count >= 0)),
    CONSTRAINT provider_usage_period_counters_reserved_units_check CHECK ((reserved_units >= 0)),
    CONSTRAINT provider_usage_period_counters_units_check CHECK ((units >= 0))
);

CREATE TABLE provider_usage_reservations (
    operation_key text NOT NULL,
    workspace_id text NOT NULL,
    provider text NOT NULL,
    operation text NOT NULL,
    state text NOT NULL,
    units integer NOT NULL,
    unit_cost_microusd integer NOT NULL,
    cost_microusd integer NOT NULL,
    occurred_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_usage_reservations_cost_microusd_check CHECK ((cost_microusd >= 0)),
    CONSTRAINT provider_usage_reservations_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'unknown'::text]))),
    CONSTRAINT provider_usage_reservations_unit_cost_microusd_check CHECK ((unit_cost_microusd >= 0)),
    CONSTRAINT provider_usage_reservations_units_check CHECK ((units > 0))
);

CREATE TABLE provider_user_resolutions (
    id text NOT NULL,
    workspace_id text NOT NULL,
    provider text NOT NULL,
    handle text NOT NULL,
    provider_user_id text NOT NULL,
    resolved_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE provider_write_attempts (
    id text NOT NULL,
    operation_id text NOT NULL,
    attempt_number integer NOT NULL,
    job_id text DEFAULT ''::text NOT NULL,
    authorization_id text,
    workspace_id text NOT NULL,
    publication_id text,
    rendition_id text,
    social_account_id text NOT NULL,
    target_key text NOT NULL,
    provider text NOT NULL,
    operation text NOT NULL,
    payload_fingerprint text NOT NULL,
    status text NOT NULL,
    submission_state text NOT NULL,
    provider_state text DEFAULT ''::text NOT NULL,
    provider_reference text DEFAULT ''::text NOT NULL,
    retry_safety text NOT NULL,
    idempotency_key text DEFAULT ''::text NOT NULL,
    idempotency_expires_at timestamp with time zone,
    external_id text DEFAULT ''::text NOT NULL,
    external_url text DEFAULT ''::text NOT NULL,
    safe_error_class text DEFAULT ''::text NOT NULL,
    safe_error_code text DEFAULT ''::text NOT NULL,
    error_http_status integer DEFAULT 0 NOT NULL,
    reconcile_after timestamp with time zone,
    sending_started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT provider_write_attempts_attempt_number_check CHECK ((attempt_number > 0)),
    CONSTRAINT provider_write_attempts_check CHECK ((((authorization_id IS NULL) AND (publication_id IS NULL) AND (rendition_id IS NULL)) OR ((authorization_id IS NOT NULL) AND (publication_id IS NOT NULL) AND (rendition_id IS NOT NULL)))),
    CONSTRAINT provider_write_attempts_error_http_status_check CHECK (((error_http_status >= 0) AND (error_http_status <= 599))),
    CONSTRAINT provider_write_attempts_operation_check CHECK ((operation <> ''::text)),
    CONSTRAINT provider_write_attempts_operation_id_check CHECK ((operation_id <> ''::text)),
    CONSTRAINT provider_write_attempts_payload_fingerprint_check CHECK ((payload_fingerprint ~~ 'sha256:%'::text)),
    CONSTRAINT provider_write_attempts_provider_check CHECK ((provider <> ''::text)),
    CONSTRAINT provider_write_attempts_retry_safety_check CHECK ((retry_safety = ANY (ARRAY['safe'::text, 'idempotent'::text, 'reconcile_only'::text, 'never'::text]))),
    CONSTRAINT provider_write_attempts_status_check CHECK ((status = ANY (ARRAY['prepared'::text, 'sending'::text, 'accepted'::text, 'definite_failure'::text, 'ambiguous'::text]))),
    CONSTRAINT provider_write_attempts_submission_state_check CHECK ((submission_state = ANY (ARRAY['not_sent'::text, 'accepted'::text, 'pending'::text, 'rejected'::text, 'unknown'::text]))),
    CONSTRAINT provider_write_attempts_target_key_check CHECK ((target_key <> ''::text))
);

CREATE TABLE publication_aliases (
    alias_type character varying NOT NULL,
    alias_id character varying NOT NULL,
    publication_id character varying NOT NULL,
    segment_id character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE publication_assets (
    publication_id character varying NOT NULL,
    media_id character varying NOT NULL,
    display_order bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE publication_authorizations (
    id text NOT NULL,
    batch_id text NOT NULL,
    job_id text DEFAULT ''::text NOT NULL,
    workspace_id text NOT NULL,
    publication_id text NOT NULL,
    rendition_id text NOT NULL,
    action text NOT NULL,
    actor_origin text NOT NULL,
    actor_user_id text DEFAULT ''::text NOT NULL,
    actor_session_id text DEFAULT ''::text NOT NULL,
    actor_token_id text DEFAULT ''::text NOT NULL,
    actor_client_id text DEFAULT ''::text NOT NULL,
    actor_client_name text DEFAULT ''::text NOT NULL,
    publication_revision integer NOT NULL,
    social_account_id text NOT NULL,
    target_key text NOT NULL,
    scheduled_at timestamp with time zone NOT NULL,
    content_hash text NOT NULL,
    media_hash text NOT NULL,
    settings_hash text NOT NULL,
    policy_mode text NOT NULL,
    confirmed_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    provider_policy_mode text DEFAULT 'provider.unspecified'::text NOT NULL,
    execution_intent text DEFAULT 'production'::text NOT NULL,
    CONSTRAINT publication_authorizations_action_check CHECK ((action = ANY (ARRAY['publish'::text, 'reply'::text]))),
    CONSTRAINT publication_authorizations_actor_identity_check CHECK ((((actor_origin = 'browser'::text) AND (actor_user_id <> ''::text) AND (actor_session_id <> ''::text) AND (actor_token_id = ''::text)) OR ((actor_origin = ANY (ARRAY['api'::text, 'sdk'::text, 'cli'::text])) AND (actor_user_id <> ''::text) AND (actor_token_id <> ''::text)) OR ((actor_origin = 'mcp'::text) AND (actor_user_id <> ''::text) AND ((actor_token_id <> ''::text) OR (actor_session_id <> ''::text))) OR ((actor_origin = ANY (ARRAY['worker'::text, 'legacy'::text])) AND (actor_user_id <> ''::text)))),
    CONSTRAINT publication_authorizations_actor_origin_check CHECK ((actor_origin = ANY (ARRAY['browser'::text, 'api'::text, 'sdk'::text, 'mcp'::text, 'cli'::text, 'worker'::text, 'legacy'::text]))),
    CONSTRAINT publication_authorizations_content_hash_check CHECK ((content_hash ~~ 'sha256:%'::text)),
    CONSTRAINT publication_authorizations_execution_intent_check CHECK ((execution_intent = ANY (ARRAY['production'::text, 'certification_test'::text]))),
    CONSTRAINT publication_authorizations_media_hash_check CHECK ((media_hash ~~ 'sha256:%'::text)),
    CONSTRAINT publication_authorizations_policy_mode_check CHECK ((policy_mode = ANY (ARRAY['immediate'::text, 'scheduled'::text, 'retry'::text, 'reply_immediate'::text, 'reply_scheduled'::text, 'legacy_scheduled'::text]))),
    CONSTRAINT publication_authorizations_provider_policy_mode_check CHECK ((provider_policy_mode <> ''::text)),
    CONSTRAINT publication_authorizations_publication_revision_check CHECK ((publication_revision > 0)),
    CONSTRAINT publication_authorizations_settings_hash_check CHECK ((settings_hash ~~ 'sha256:%'::text)),
    CONSTRAINT publication_authorizations_target_key_check CHECK ((target_key <> ''::text))
);

CREATE TABLE publication_build_assets (
    build_id text NOT NULL,
    media_id text NOT NULL,
    display_order integer DEFAULT 0 NOT NULL,
    role text DEFAULT 'context'::text NOT NULL,
    may_publish boolean DEFAULT false NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT publication_build_assets_display_order_check CHECK ((display_order >= 0)),
    CONSTRAINT publication_build_assets_role_check CHECK ((role = ANY (ARRAY['context'::text, 'evidence'::text, 'artifact'::text])))
);

CREATE TABLE publication_builds (
    id text NOT NULL,
    workspace_id text NOT NULL,
    created_by_id text NOT NULL,
    publication_id text,
    state text NOT NULL,
    phase text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    idempotency_key text NOT NULL,
    request_fingerprint text NOT NULL,
    authority_json text DEFAULT '{}'::text NOT NULL,
    request_json text NOT NULL,
    voice_snapshot_json text DEFAULT '{}'::text NOT NULL,
    result_json text DEFAULT '{}'::text NOT NULL,
    model text DEFAULT ''::text NOT NULL,
    provider_request_id text DEFAULT ''::text NOT NULL,
    usage_json text DEFAULT '{}'::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    completed_at timestamp without time zone,
    cancelled_at timestamp without time zone,
    lease_token text DEFAULT ''::text NOT NULL,
    lease_expires_at timestamp without time zone,
    CONSTRAINT publication_builds_idempotency_key_check CHECK ((idempotency_key <> ''::text)),
    CONSTRAINT publication_builds_phase_check CHECK ((phase = ANY (ARRAY['queued'::text, 'sources'::text, 'directing'::text, 'drafting'::text, 'reviewing'::text, 'ready'::text, 'committing'::text, 'committed'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT publication_builds_request_fingerprint_check CHECK ((request_fingerprint <> ''::text)),
    CONSTRAINT publication_builds_revision_check CHECK ((revision >= 1)),
    CONSTRAINT publication_builds_state_check CHECK ((state = ANY (ARRAY['queued'::text, 'building'::text, 'ready'::text, 'committed'::text, 'failed'::text, 'cancelled'::text])))
);

CREATE TABLE publication_lifecycle_events (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    publication_id character varying NOT NULL,
    rendition_id character varying DEFAULT ''::character varying NOT NULL,
    type character varying NOT NULL,
    status character varying DEFAULT 'info'::character varying NOT NULL,
    message character varying DEFAULT ''::character varying NOT NULL,
    metadata_json character varying DEFAULT '{}'::character varying NOT NULL,
    idempotency_key character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE publication_reviews (
    id text NOT NULL,
    publication_id text NOT NULL,
    workspace_id text NOT NULL,
    requested_by text NOT NULL,
    reviewer_id text NOT NULL,
    epoch integer NOT NULL,
    includes_schedule boolean NOT NULL,
    snapshot_json text NOT NULL,
    fingerprints_json text NOT NULL,
    note text NOT NULL,
    decision text DEFAULT ''::text NOT NULL,
    feedback text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone NOT NULL,
    decided_at timestamp without time zone
);

CREATE TABLE publication_segment_media (
    segment_id character varying NOT NULL,
    media_id character varying NOT NULL,
    role character varying DEFAULT 'attachment'::character varying NOT NULL,
    display_order bigint DEFAULT 0 NOT NULL,
    alt_text character varying DEFAULT ''::character varying NOT NULL,
    thumbnail_timestamp_ms bigint DEFAULT 0 NOT NULL,
    settings_json character varying DEFAULT '{}'::character varying NOT NULL
);

CREATE TABLE publication_segments (
    id character varying NOT NULL,
    publication_id character varying NOT NULL,
    "position" bigint DEFAULT 0 NOT NULL,
    body character varying DEFAULT ''::character varying NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    description character varying DEFAULT ''::character varying NOT NULL,
    url character varying DEFAULT ''::character varying NOT NULL,
    settings_json character varying DEFAULT '{}'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE publications (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    created_by character varying NOT NULL,
    title character varying NOT NULL,
    intent character varying DEFAULT 'post'::character varying NOT NULL,
    creation_preset character varying DEFAULT 'post'::character varying NOT NULL,
    creation_source character varying DEFAULT 'unknown'::character varying NOT NULL,
    social_set_id character varying DEFAULT ''::character varying NOT NULL,
    content_profile character varying DEFAULT 'short_text'::character varying NOT NULL,
    source_text character varying DEFAULT ''::character varying NOT NULL,
    source_content character varying NOT NULL,
    source_url character varying,
    goal character varying,
    audience character varying,
    status character varying DEFAULT 'draft'::character varying NOT NULL,
    revision bigint DEFAULT 1 NOT NULL,
    review_id character varying DEFAULT ''::character varying NOT NULL,
    review_epoch bigint DEFAULT 0 NOT NULL,
    review_state character varying DEFAULT ''::character varying NOT NULL,
    scheduled_at timestamp with time zone,
    actual_run_at timestamp with time zone,
    failure_dismissed_at timestamp with time zone,
    random_delay_minutes bigint DEFAULT 0 NOT NULL,
    random_delay_explicit boolean DEFAULT false NOT NULL,
    metadata_json character varying DEFAULT '{}'::character varying NOT NULL,
    release_plan_json character varying DEFAULT '{}'::character varying NOT NULL,
    repost_override_json character varying DEFAULT '{}'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE reauth_grants (
    id text NOT NULL,
    token_hash text NOT NULL,
    user_id text NOT NULL,
    session_id text NOT NULL,
    action text NOT NULL,
    method text NOT NULL,
    provider_id text,
    expires_at timestamp with time zone NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE rendition_media (
    rendition_id character varying NOT NULL,
    media_id character varying NOT NULL,
    role character varying DEFAULT 'attachment'::character varying NOT NULL,
    display_order bigint DEFAULT 0 NOT NULL,
    alt_text character varying,
    thumbnail_timestamp_ms bigint DEFAULT 0 NOT NULL
);

CREATE TABLE rendition_media_deliveries (
    workspace_id text NOT NULL,
    publication_id text NOT NULL,
    rendition_id text NOT NULL,
    social_account_id text NOT NULL,
    media_id text NOT NULL,
    platform text NOT NULL,
    provider_media_id text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    session_state_encrypted bytea,
    uploaded_bytes bigint DEFAULT 0 NOT NULL,
    total_bytes bigint DEFAULT 0 NOT NULL,
    session_expires_at timestamp without time zone,
    last_checked_at timestamp without time zone,
    retry_classification text DEFAULT 'safe_resume'::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT rendition_media_deliveries_check CHECK (((total_bytes = 0) OR (uploaded_bytes <= total_bytes))),
    CONSTRAINT rendition_media_deliveries_retry_classification_check CHECK ((retry_classification = ANY (ARRAY['none'::text, 'safe_resume'::text, 'reconcile'::text, 'terminal'::text]))),
    CONSTRAINT rendition_media_deliveries_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'uploading'::text, 'uploaded'::text, 'ready'::text, 'failed'::text]))),
    CONSTRAINT rendition_media_deliveries_total_bytes_check CHECK ((total_bytes >= 0)),
    CONSTRAINT rendition_media_deliveries_uploaded_bytes_check CHECK ((uploaded_bytes >= 0))
);

CREATE TABLE rendition_media_delivery_relations (
    workspace_id text NOT NULL,
    rendition_id text NOT NULL,
    delivery_media_id text NOT NULL,
    role text NOT NULL,
    related_media_id text NOT NULL,
    CONSTRAINT rendition_media_delivery_relations_role_check CHECK ((role = ANY (ARRAY['cover'::text, 'thumbnail'::text, 'caption'::text])))
);

CREATE TABLE rendition_segment_media (
    rendition_segment_id character varying NOT NULL,
    media_id character varying NOT NULL,
    role character varying DEFAULT 'attachment'::character varying NOT NULL,
    display_order bigint DEFAULT 0 NOT NULL,
    alt_text character varying DEFAULT ''::character varying NOT NULL,
    thumbnail_timestamp_ms bigint DEFAULT 0 NOT NULL,
    settings_json character varying DEFAULT '{}'::character varying NOT NULL
);

CREATE TABLE rendition_segments (
    id character varying NOT NULL,
    rendition_id character varying NOT NULL,
    publication_segment_id character varying NOT NULL,
    "position" bigint DEFAULT 0 NOT NULL,
    body character varying DEFAULT ''::character varying NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    description character varying DEFAULT ''::character varying NOT NULL,
    url character varying DEFAULT ''::character varying NOT NULL,
    body_override character varying,
    title_override character varying,
    description_override character varying,
    url_override character varying,
    media_inherited boolean DEFAULT true NOT NULL,
    source_overrides_json character varying DEFAULT '[]'::character varying NOT NULL,
    settings_json character varying DEFAULT '{}'::character varying NOT NULL,
    status character varying DEFAULT 'draft'::character varying NOT NULL,
    external_id character varying DEFAULT ''::character varying NOT NULL,
    external_url character varying DEFAULT ''::character varying NOT NULL,
    error_message character varying DEFAULT ''::character varying NOT NULL,
    error_kind character varying DEFAULT ''::character varying NOT NULL,
    error_code character varying DEFAULT ''::character varying NOT NULL,
    error_http_status bigint DEFAULT 0 NOT NULL,
    error_retryable boolean DEFAULT false NOT NULL,
    error_retry_at timestamp with time zone,
    error_action character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE renditions (
    "position" bigint DEFAULT 0 NOT NULL,
    id character varying NOT NULL,
    publication_id character varying NOT NULL,
    social_account_id character varying NOT NULL,
    target_key character varying NOT NULL,
    platform character varying NOT NULL,
    profile character varying NOT NULL,
    output_profile character varying DEFAULT ''::character varying NOT NULL,
    format_locked boolean DEFAULT false NOT NULL,
    schedule_override timestamp with time zone,
    body character varying DEFAULT ''::character varying NOT NULL,
    title character varying DEFAULT ''::character varying NOT NULL,
    description character varying DEFAULT ''::character varying NOT NULL,
    settings_json character varying DEFAULT '{}'::character varying NOT NULL,
    status character varying DEFAULT 'draft'::character varying NOT NULL,
    external_id character varying,
    external_url character varying,
    error_message character varying,
    error_kind character varying DEFAULT ''::character varying NOT NULL,
    error_code character varying DEFAULT ''::character varying NOT NULL,
    error_http_status bigint DEFAULT 0 NOT NULL,
    error_retryable boolean DEFAULT false NOT NULL,
    error_retry_at timestamp with time zone,
    error_action character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE repost_account_grants (
    id text NOT NULL,
    source_workspace_id text NOT NULL,
    target_workspace_id text NOT NULL,
    target_account_id text NOT NULL,
    created_by text NOT NULL,
    revoked_by text,
    revoked_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE repost_executions (
    id text NOT NULL,
    workspace_id text NOT NULL,
    publication_id text NOT NULL,
    rendition_id text NOT NULL,
    source_account_id text NOT NULL,
    target_account_id text NOT NULL,
    policy_id text,
    rule_snapshot_json text DEFAULT '{}'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    eligible_after timestamp without time zone NOT NULL,
    deadline_at timestamp without time zone NOT NULL,
    next_check_at timestamp without time zone,
    check_count integer DEFAULT 0 NOT NULL,
    last_metrics_json text DEFAULT '{}'::text NOT NULL,
    external_id text DEFAULT ''::text NOT NULL,
    external_url text DEFAULT ''::text NOT NULL,
    error_code text DEFAULT ''::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    completed_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    current_stage integer DEFAULT 1 NOT NULL,
    total_stages integer DEFAULT 1 NOT NULL,
    unrepost_attempts integer DEFAULT 0 NOT NULL,
    stage_history_json text DEFAULT '[]'::text NOT NULL
);

CREATE TABLE repost_policies (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    delay_seconds integer DEFAULT 86400 NOT NULL,
    evaluation_window_seconds integer DEFAULT 604800 NOT NULL,
    threshold_mode text DEFAULT 'all'::text NOT NULL,
    min_likes bigint DEFAULT 0 NOT NULL,
    min_comments bigint DEFAULT 0 NOT NULL,
    min_reposts bigint DEFAULT 0 NOT NULL,
    min_views bigint DEFAULT 0 NOT NULL,
    require_plateau boolean DEFAULT false NOT NULL,
    plateau_checks integer DEFAULT 2 NOT NULL,
    created_by text NOT NULL,
    updated_by text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    stages_json text DEFAULT '[]'::text NOT NULL
);

CREATE TABLE repost_policy_accounts (
    policy_id text NOT NULL,
    social_account_id text NOT NULL,
    role text NOT NULL
);

CREATE TABLE repurpose_suggestions (
    id text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    source_id text NOT NULL,
    source_revision text NOT NULL,
    revision integer NOT NULL,
    generation integer NOT NULL,
    state text NOT NULL,
    idempotency_key text NOT NULL,
    fingerprint text NOT NULL,
    authority_json text NOT NULL,
    request_json text NOT NULL,
    candidates_json text DEFAULT '[]'::text NOT NULL,
    error_message text DEFAULT ''::text NOT NULL,
    model text DEFAULT ''::text NOT NULL,
    provider_request_id text DEFAULT ''::text NOT NULL,
    usage_json text DEFAULT '{}'::text NOT NULL,
    lease_token text DEFAULT ''::text NOT NULL,
    lease_expires_at timestamp without time zone,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE saved_mentions (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    name_key text NOT NULL,
    profile_json text NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE screenshot_template_designs (
    id text NOT NULL,
    workspace_id text NOT NULL,
    created_by_id text,
    title text NOT NULL,
    template_id text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    document_json text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE screenshot_template_media_references (
    design_id text NOT NULL,
    media_id text NOT NULL
);

CREATE TABLE screenshot_template_recipe_media_references (
    export_media_id text NOT NULL,
    media_id text NOT NULL,
    CONSTRAINT screenshot_template_recipe_media_references_check CHECK ((export_media_id <> media_id))
);

CREATE TABLE session_identity_assurances (
    session_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL,
    auth_time timestamp with time zone NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    acr text DEFAULT ''::text NOT NULL,
    amr text DEFAULT '[]'::text NOT NULL,
    upstream_sid text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE social_accounts (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    slug character varying NOT NULL,
    alias character varying DEFAULT ''::character varying NOT NULL,
    platform character varying NOT NULL,
    account_id character varying NOT NULL,
    account_username character varying,
    account_avatar_url character varying,
    profile_fetched_at timestamp with time zone,
    instance_url character varying,
    oauth_grant_id character varying DEFAULT ''::character varying NOT NULL,
    access_token_encrypted bytea NOT NULL,
    refresh_token_encrypted bytea,
    token_expires_at timestamp with time zone,
    granted_scopes character varying DEFAULT ''::character varying NOT NULL,
    capability_state_json character varying DEFAULT '{}'::character varying NOT NULL,
    capability_checked_at timestamp with time zone,
    preflight_checked_at timestamp with time zone,
    preflight_success_at timestamp with time zone,
    preflight_warned_at timestamp with time zone,
    preflight_failure character varying DEFAULT ''::character varying NOT NULL,
    credential_failure_generation bigint DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true,
    error_message character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE social_set_accounts (
    social_set_id character varying NOT NULL,
    social_account_id character varying NOT NULL,
    display_order bigint DEFAULT 0 NOT NULL,
    default_output_profile character varying DEFAULT ''::character varying NOT NULL,
    default_settings_json character varying DEFAULT '{}'::character varying NOT NULL,
    default_segment_settings_json character varying DEFAULT '{}'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE social_sets (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    name character varying NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE stock_search_cache (
    provider text NOT NULL,
    media_kind text NOT NULL,
    query_hash text NOT NULL,
    normalized_response_json text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE telegram_chat_installations (
    chat_id text NOT NULL,
    chat_type text NOT NULL,
    membership_status text NOT NULL,
    installed_at timestamp with time zone,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT telegram_chat_installations_chat_id_check CHECK (((chat_id <> ''::text) AND (length(chat_id) <= 64))),
    CONSTRAINT telegram_chat_installations_chat_type_check CHECK ((chat_type = ANY (ARRAY['channel'::text, 'group'::text, 'supergroup'::text]))),
    CONSTRAINT telegram_chat_installations_membership_status_check CHECK ((membership_status = ANY (ARRAY['creator'::text, 'administrator'::text, 'member'::text, 'restricted'::text, 'left'::text, 'kicked'::text])))
);

CREATE TABLE telegram_connections (
    social_account_id text NOT NULL,
    workspace_id text NOT NULL,
    chat_id text NOT NULL,
    chat_type text NOT NULL,
    installed_at timestamp with time zone NOT NULL,
    coverage_started_at timestamp with time zone NOT NULL,
    coverage_kind text NOT NULL,
    permissions_verified_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT telegram_connections_chat_id_check CHECK (((chat_id <> ''::text) AND (length(chat_id) <= 64))),
    CONSTRAINT telegram_connections_chat_type_check CHECK ((chat_type = ANY (ARRAY['channel'::text, 'group'::text, 'supergroup'::text]))),
    CONSTRAINT telegram_connections_check CHECK ((coverage_started_at >= installed_at)),
    CONSTRAINT telegram_connections_coverage_kind_check CHECK ((coverage_kind = 'since_installation'::text))
);

CREATE TABLE telegram_publish_receipts (
    id text NOT NULL,
    operation_id text NOT NULL,
    rendition_id text NOT NULL,
    request_index integer NOT NULL,
    message_index integer NOT NULL,
    request_kind text NOT NULL,
    status text NOT NULL,
    message_id text DEFAULT ''::text NOT NULL,
    safe_error_code text DEFAULT ''::text NOT NULL,
    sending_started_at timestamp with time zone,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT telegram_publish_receipts_check CHECK (((request_index >= 0) AND (message_index >= 0))),
    CONSTRAINT telegram_publish_receipts_check1 CHECK ((((status = 'accepted'::text) AND (message_id <> ''::text) AND (accepted_at IS NOT NULL)) OR (status <> 'accepted'::text))),
    CONSTRAINT telegram_publish_receipts_message_id_check CHECK ((length(message_id) <= 64)),
    CONSTRAINT telegram_publish_receipts_operation_id_check CHECK (((operation_id <> ''::text) AND (length(operation_id) <= 512))),
    CONSTRAINT telegram_publish_receipts_request_kind_check CHECK ((request_kind = ANY (ARRAY['message'::text, 'photo'::text, 'video'::text, 'document'::text, 'media_group'::text]))),
    CONSTRAINT telegram_publish_receipts_safe_error_code_check CHECK ((length(safe_error_code) <= 96)),
    CONSTRAINT telegram_publish_receipts_status_check CHECK ((status = ANY (ARRAY['prepared'::text, 'sending'::text, 'accepted'::text, 'failed'::text])))
);

CREATE TABLE usage_counters (
    workspace_id character varying NOT NULL,
    metric character varying NOT NULL,
    period_start timestamp with time zone NOT NULL,
    value bigint DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE user_identities (
    id text NOT NULL,
    provider_id text NOT NULL,
    subject text NOT NULL,
    user_id text NOT NULL,
    linked_email text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    last_login_at timestamp with time zone,
    linked_name text DEFAULT ''::text NOT NULL
);

CREATE TABLE user_impersonation_grant_organizations (
    grant_id text NOT NULL,
    organization_id text NOT NULL
);

CREATE TABLE user_impersonation_grants (
    id character varying NOT NULL,
    token_hash character varying NOT NULL,
    admin_user_id character varying NOT NULL,
    target_user_id character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_ip_address character varying,
    created_user_agent character varying,
    consumed_ip_address character varying,
    consumed_user_agent character varying,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE user_mfa_recovery_codes (
    id text NOT NULL,
    user_id text NOT NULL,
    batch_id text NOT NULL,
    code_hash text NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE user_notification_digest_items (
    id text NOT NULL,
    user_id text NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    href text DEFAULT ''::text NOT NULL,
    dedup_key text DEFAULT ''::text NOT NULL,
    delivery_window_at timestamp without time zone NOT NULL,
    delivery_id text DEFAULT ''::text NOT NULL,
    delivered_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    workspace_id text DEFAULT ''::text NOT NULL,
    workspace_scope_known boolean DEFAULT false NOT NULL
);

CREATE TABLE user_notification_mutes (
    id text NOT NULL,
    user_id text NOT NULL,
    scope text NOT NULL,
    workspace_id text,
    starts_at timestamp without time zone NOT NULL,
    ends_at timestamp without time zone NOT NULL,
    ended_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT user_notification_mutes_check CHECK ((((scope = 'account'::text) AND (workspace_id IS NULL)) OR ((scope = 'workspace'::text) AND (workspace_id IS NOT NULL)))),
    CONSTRAINT user_notification_mutes_check1 CHECK ((ends_at > starts_at)),
    CONSTRAINT user_notification_mutes_scope_check CHECK ((scope = ANY (ARRAY['account'::text, 'workspace'::text])))
);

CREATE TABLE user_notification_preferences (
    user_id text NOT NULL,
    preferences_json text DEFAULT '{}'::text NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    digest_time text DEFAULT '09:00'::text NOT NULL,
    digest_timezone text DEFAULT ''::text NOT NULL,
    digest_configured boolean DEFAULT false NOT NULL
);

CREATE TABLE user_notifications (
    id text NOT NULL,
    user_id text NOT NULL,
    workspace_id text DEFAULT ''::text NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    href text DEFAULT ''::text NOT NULL,
    payload_json text DEFAULT '{}'::text NOT NULL,
    dedup_key text DEFAULT ''::text NOT NULL,
    read_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE user_passkeys (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    name character varying NOT NULL,
    credential_id bytea NOT NULL,
    credential_json character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    last_used_at timestamp with time zone
);

CREATE TABLE user_sessions (
    id character varying NOT NULL,
    user_id character varying NOT NULL,
    user_agent character varying,
    ip_address character varying,
    expires_at timestamp with time zone NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE user_workspace_queue_reminders (
    user_id text NOT NULL,
    workspace_id text NOT NULL,
    low_runway_enabled boolean DEFAULT false NOT NULL,
    queue_emptied_enabled boolean DEFAULT false NOT NULL,
    runway_days integer DEFAULT 7 NOT NULL,
    low_runway_active boolean DEFAULT false NOT NULL,
    queue_emptied_active boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT user_workspace_queue_reminders_runway_days_check CHECK (((runway_days >= 1) AND (runway_days <= 30)))
);

CREATE TABLE users (
    id character varying NOT NULL,
    email character varying NOT NULL,
    username character varying DEFAULT ''::character varying NOT NULL,
    display_name character varying,
    avatar_url character varying,
    avatar_object_key character varying,
    public_profile_enabled boolean DEFAULT false NOT NULL,
    public_profile_visibility_json character varying DEFAULT 'null'::character varying NOT NULL,
    composer_experience character varying DEFAULT 'specialized'::character varying NOT NULL,
    password_hash character varying,
    is_admin boolean DEFAULT false NOT NULL,
    is_break_glass boolean DEFAULT false NOT NULL,
    totp_secret_encrypted bytea,
    totp_enabled_at timestamp with time zone,
    passkey_enabled_at timestamp with time zone,
    terms_version character varying DEFAULT ''::character varying NOT NULL,
    privacy_version character varying DEFAULT ''::character varying NOT NULL,
    legal_accepted_at timestamp with time zone,
    email_verified_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE video_project_checkpoints (
    id text NOT NULL,
    project_id text NOT NULL,
    name text NOT NULL,
    revision bigint NOT NULL,
    created_by_user_id text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deleted_at timestamp without time zone
);

CREATE TABLE video_project_conflicts (
    id text NOT NULL,
    project_id text NOT NULL,
    name text NOT NULL,
    base_revision bigint NOT NULL,
    head_revision bigint NOT NULL,
    mutation_id text NOT NULL,
    document_json text NOT NULL,
    overlap_targets_json text DEFAULT '[]'::text NOT NULL,
    author_user_id text NOT NULL,
    device_id text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    resolved_at timestamp without time zone
);

CREATE TABLE video_project_mutations (
    project_id text NOT NULL,
    mutation_id text NOT NULL,
    outcome text NOT NULL,
    revision bigint DEFAULT 0 NOT NULL,
    conflict_id text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE video_project_revisions (
    id text NOT NULL,
    project_id text NOT NULL,
    revision bigint NOT NULL,
    parent_revision bigint DEFAULT 0 NOT NULL,
    kind text NOT NULL,
    document_json text NOT NULL,
    touched_targets_json text DEFAULT '[]'::text NOT NULL,
    author_user_id text NOT NULL,
    device_id text DEFAULT ''::text NOT NULL,
    mutation_id text DEFAULT ''::text NOT NULL,
    restored_from_revision bigint DEFAULT 0 NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at timestamp without time zone
);

CREATE TABLE video_projects (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    head_revision bigint DEFAULT 1 NOT NULL,
    document_json text NOT NULL,
    sync_status text DEFAULT 'pending'::text NOT NULL,
    attention_reason text DEFAULT ''::text NOT NULL,
    preview_object_key text DEFAULT ''::text NOT NULL,
    created_by_user_id text NOT NULL,
    updated_by_user_id text NOT NULL,
    trashed_at timestamp without time zone,
    retention_expires_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE voice_profile_account_assignments (
    social_account_id text NOT NULL,
    workspace_id text NOT NULL,
    voice_profile_id text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE voice_profiles (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    normalized_name text NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    schema_version integer DEFAULT 1 NOT NULL,
    definition_json text DEFAULT '{}'::text NOT NULL,
    created_by_id text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT voice_profiles_name_check CHECK ((name <> ''::text)),
    CONSTRAINT voice_profiles_revision_check CHECK ((revision >= 1)),
    CONSTRAINT voice_profiles_schema_version_check CHECK ((schema_version >= 1))
);

CREATE TABLE workflow_ai_usage (
    id text NOT NULL,
    workspace_id text NOT NULL,
    user_id text NOT NULL,
    workflow_id text NOT NULL,
    run_id text NOT NULL,
    step_id text NOT NULL,
    kind text NOT NULL,
    model text NOT NULL,
    provider_request_id text DEFAULT ''::text NOT NULL,
    input_tokens bigint DEFAULT 0 NOT NULL,
    output_tokens bigint DEFAULT 0 NOT NULL,
    total_tokens bigint DEFAULT 0 NOT NULL,
    cost_usd double precision,
    state text NOT NULL,
    created_at timestamp without time zone NOT NULL
);

CREATE TABLE workflow_connections (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    ciphertext bytea NOT NULL,
    created_at timestamp without time zone NOT NULL,
    host text DEFAULT ''::text NOT NULL,
    header_name text DEFAULT ''::text NOT NULL
);

CREATE TABLE workflow_effects (
    run_id text NOT NULL,
    step_id text NOT NULL,
    workspace_id text NOT NULL,
    kind text NOT NULL,
    state text NOT NULL,
    output_json text DEFAULT '{}'::text NOT NULL,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE workflow_events (
    workflow_id text NOT NULL,
    source_fingerprint text NOT NULL,
    event_key text NOT NULL,
    created_at timestamp without time zone NOT NULL
);

CREATE TABLE workflow_runs (
    id text NOT NULL,
    workflow_id text NOT NULL,
    workspace_id text NOT NULL,
    workflow_name text NOT NULL,
    workflow_revision integer NOT NULL,
    mode text NOT NULL,
    state text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    definition_json text NOT NULL,
    authority_json text NOT NULL,
    source_json text NOT NULL,
    remaining_json text NOT NULL,
    results_json text DEFAULT '[]'::text NOT NULL,
    current_step_id text DEFAULT ''::text NOT NULL,
    error text DEFAULT ''::text NOT NULL,
    wake_at timestamp without time zone,
    lease_token text DEFAULT ''::text NOT NULL,
    lease_until timestamp without time zone,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE workflows (
    id text NOT NULL,
    workspace_id text NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    published_revision integer DEFAULT 0 NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    draft_json text NOT NULL,
    published_json text DEFAULT '{}'::text NOT NULL,
    authority_json text DEFAULT '{}'::text NOT NULL,
    source_fingerprint text DEFAULT ''::text NOT NULL,
    source_initialized boolean DEFAULT false NOT NULL,
    source_error text DEFAULT ''::text NOT NULL,
    last_checked_at timestamp without time zone,
    source_started_at timestamp without time zone,
    source_page integer DEFAULT 1 NOT NULL,
    poll_lease_until timestamp without time zone,
    created_at timestamp without time zone NOT NULL,
    updated_at timestamp without time zone NOT NULL
);

CREATE TABLE workspace_access_audit_events (
    id text NOT NULL,
    workspace_id text NOT NULL,
    actor_user_id text,
    subject_user_id text,
    invitation_id text,
    subject_email text DEFAULT ''::text NOT NULL,
    action text NOT NULL,
    previous_role text DEFAULT ''::text NOT NULL,
    role text DEFAULT ''::text NOT NULL,
    previous_status text DEFAULT ''::text NOT NULL,
    status text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_activations (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    publication_id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_first_compositions (
    workspace_id character varying NOT NULL,
    signal character varying NOT NULL,
    origin_key character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_first_connections (
    workspace_id character varying NOT NULL,
    account_id character varying NOT NULL,
    origin_key character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_invitation_delivery_events (
    event_id text NOT NULL,
    invitation_id text NOT NULL,
    delivery_id text NOT NULL,
    outcome text NOT NULL,
    occurred_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_invitation_resends (
    id text NOT NULL,
    invitation_id text NOT NULL,
    actor_user_id text NOT NULL,
    resent_at timestamp without time zone NOT NULL
);

CREATE TABLE workspace_invitations (
    id character varying NOT NULL,
    workspace_id character varying NOT NULL,
    email character varying NOT NULL,
    role character varying DEFAULT 'editor'::character varying NOT NULL,
    invited_by_user_id character varying NOT NULL,
    accepted_by_user_id character varying,
    token_hash character varying NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    accepted_at timestamp with time zone,
    revoked_at timestamp with time zone,
    last_sent_at timestamp with time zone,
    email_delivery_status character varying DEFAULT 'unavailable'::character varying NOT NULL,
    email_delivery_job_id character varying DEFAULT ''::character varying NOT NULL,
    email_delivery_updated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_lifecycle_audit_events (
    id text NOT NULL,
    organization_id text NOT NULL,
    workspace_id text NOT NULL,
    workspace_name text NOT NULL,
    actor_user_id text,
    action text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE workspace_members (
    workspace_id character varying NOT NULL,
    user_id character varying NOT NULL,
    role character varying NOT NULL,
    status character varying DEFAULT 'active'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    deactivated_at timestamp with time zone
);

CREATE TABLE workspace_theme_assignments (
    workspace_id text NOT NULL,
    organization_id text NOT NULL,
    reference_kind text NOT NULL,
    reference_id text NOT NULL,
    reference_version integer NOT NULL,
    updated_by text NOT NULL,
    updated_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT workspace_theme_assignments_check CHECK (((reference_id <> ''::text) AND (reference_version >= 1))),
    CONSTRAINT workspace_theme_assignments_reference_kind_check CHECK ((reference_kind = ANY (ARRAY['built_in'::text, 'custom'::text])))
);

CREATE TABLE workspaces (
    id character varying NOT NULL,
    organization_id character varying,
    name character varying NOT NULL,
    avatar_url character varying,
    color character varying DEFAULT '#f97316'::character varying NOT NULL,
    timezone character varying DEFAULT 'UTC'::character varying,
    week_start bigint DEFAULT 1,
    media_cleanup_days bigint DEFAULT 14,
    draft_gap_minutes bigint DEFAULT 60,
    random_delay_minutes bigint DEFAULT 0,
    slot_start_hour bigint DEFAULT 5,
    slot_end_hour bigint DEFAULT 23,
    slot_interval_minutes bigint DEFAULT 15,
    require_client_review boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE x_engagement_read_budgets (
    social_account_id text NOT NULL,
    workspace_id text NOT NULL,
    window_start timestamp without time zone NOT NULL,
    attempts_used integer DEFAULT 0 NOT NULL,
    blocked_until timestamp without time zone,
    block_code text DEFAULT ''::text NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE x_messaging_auth_requests (
    state text NOT NULL,
    user_id text NOT NULL,
    workspace_id text NOT NULL,
    social_account_id text NOT NULL,
    client_id text NOT NULL,
    verifier_encrypted bytea NOT NULL,
    expires_at timestamp without time zone NOT NULL
);

CREATE TABLE x_messaging_grants (
    social_account_id text NOT NULL,
    workspace_id text NOT NULL,
    remote_user_id text NOT NULL,
    client_id text NOT NULL,
    access_token_encrypted bytea NOT NULL,
    refresh_token_encrypted bytea,
    scopes text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    refresh_lease_until timestamp without time zone,
    invalid boolean DEFAULT false NOT NULL,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE x_messaging_quota_windows (
    remote_user_id text NOT NULL,
    operation text NOT NULL,
    requests_json text DEFAULT '[]'::text NOT NULL,
    blocked_until timestamp without time zone
);

CREATE TABLE x_messaging_receipts (
    event_uuid text NOT NULL,
    subscription_id text NOT NULL,
    social_account_id text NOT NULL,
    payload_encrypted bytea NOT NULL,
    cost_operation_key text DEFAULT ''::text NOT NULL,
    processed boolean DEFAULT false NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp without time zone,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE x_messaging_subscriptions (
    id text NOT NULL,
    social_account_id text NOT NULL,
    workspace_id text NOT NULL,
    remote_user_id text NOT NULL,
    remote_subscription_id text DEFAULT ''::text NOT NULL,
    event_type text NOT NULL,
    event_limit integer NOT NULL,
    received integer DEFAULT 0 NOT NULL,
    last_stop_attempt_at timestamp without time zone,
    state text NOT NULL,
    expires_at timestamp without time zone NOT NULL,
    created_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT x_messaging_subscriptions_event_limit_check CHECK (((event_limit >= 1) AND (event_limit <= 100))),
    CONSTRAINT x_messaging_subscriptions_event_type_check CHECK ((event_type = ANY (ARRAY['dm.received'::text, 'dm.sent'::text]))),
    CONSTRAINT x_messaging_subscriptions_state_check CHECK ((state = ANY (ARRAY['pending'::text, 'active'::text, 'unknown'::text, 'stopped'::text])))
);

CREATE TABLE x_oauth_request_tokens (
    request_token character varying NOT NULL,
    request_secret character varying NOT NULL,
    workspace_id character varying NOT NULL,
    user_id character varying NOT NULL,
    execution_intent character varying DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

ALTER TABLE ONLY account_features
    ADD CONSTRAINT account_features_pkey PRIMARY KEY (social_account_id, feature);

ALTER TABLE ONLY ai_prompt_overrides
    ADD CONSTRAINT ai_prompt_overrides_pkey PRIMARY KEY (key);

ALTER TABLE ONLY analytics_account_snapshots
    ADD CONSTRAINT analytics_account_snapshots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY analytics_rendition_snapshots
    ADD CONSTRAINT analytics_rendition_snapshots_pkey PRIMARY KEY (id);

ALTER TABLE ONLY analytics_sync_states
    ADD CONSTRAINT analytics_sync_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY analytics_sync_states
    ADD CONSTRAINT analytics_sync_states_subject_type_subject_id_key UNIQUE (subject_type, subject_id);

ALTER TABLE ONLY api_tokens
    ADD CONSTRAINT api_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY api_tokens
    ADD CONSTRAINT api_tokens_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY app_branding_profiles
    ADD CONSTRAINT app_branding_profiles_pkey PRIMARY KEY (scope_id);

ALTER TABLE ONLY app_branding_profiles
    ADD CONSTRAINT app_branding_profiles_workspace_id_key UNIQUE (workspace_id);

ALTER TABLE ONLY auth_challenges
    ADD CONSTRAINT auth_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY auth_rate_limits
    ADD CONSTRAINT auth_rate_limits_pkey PRIMARY KEY (key_hash);

ALTER TABLE ONLY billing_checkout_attempts
    ADD CONSTRAINT billing_checkout_attempts_pkey PRIMARY KEY (checkout_attempt_id);

ALTER TABLE ONLY billing_checkout_cancellations
    ADD CONSTRAINT billing_checkout_cancellations_pkey PRIMARY KEY (checkout_attempt_id);

ALTER TABLE ONLY billing_customers
    ADD CONSTRAINT billing_customers_pkey PRIMARY KEY (provider, provider_customer_id);

ALTER TABLE ONLY billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_pkey PRIMARY KEY (organization_id);

ALTER TABLE ONLY billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_provider_subscription_id_key UNIQUE (provider_subscription_id);

ALTER TABLE ONLY billing_webhook_events
    ADD CONSTRAINT billing_webhook_events_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY bot_connection_nonces
    ADD CONSTRAINT bot_connection_nonces_nonce_hash_key UNIQUE (nonce_hash);

ALTER TABLE ONLY bot_connection_nonces
    ADD CONSTRAINT bot_connection_nonces_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bot_ingress_events
    ADD CONSTRAINT bot_ingress_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY bot_ingress_events
    ADD CONSTRAINT bot_ingress_events_provider_provider_event_id_key UNIQUE (provider, provider_event_id);

ALTER TABLE ONLY brand_fonts
    ADD CONSTRAINT brand_fonts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY brand_kits
    ADD CONSTRAINT brand_kits_pkey PRIMARY KEY (id);

ALTER TABLE ONLY brand_kits
    ADD CONSTRAINT brand_kits_workspace_id_key UNIQUE (workspace_id);

ALTER TABLE ONLY cli_auth_sessions
    ADD CONSTRAINT cli_auth_sessions_device_code_hash_key UNIQUE (device_code_hash);

ALTER TABLE ONLY cli_auth_sessions
    ADD CONSTRAINT cli_auth_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY cli_auth_sessions
    ADD CONSTRAINT cli_auth_sessions_user_code_hash_key UNIQUE (user_code_hash);

ALTER TABLE ONLY connector_connection_sessions
    ADD CONSTRAINT connector_connection_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY conversations
    ADD CONSTRAINT conversations_social_account_id_remote_conversation_id_key UNIQUE (social_account_id, remote_conversation_id);

ALTER TABLE ONLY design_documents
    ADD CONSTRAINT design_documents_pkey PRIMARY KEY (id);

ALTER TABLE ONLY design_media_references
    ADD CONSTRAINT design_media_references_pkey PRIMARY KEY (design_document_id, design_page_id, media_id);

ALTER TABLE ONLY design_pages
    ADD CONSTRAINT design_pages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY design_return_tokens
    ADD CONSTRAINT design_return_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY design_return_tokens
    ADD CONSTRAINT design_return_tokens_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY design_revision_media_index_state
    ADD CONSTRAINT design_revision_media_index_state_pkey PRIMARY KEY (revision_id);

ALTER TABLE ONLY design_revision_media_references
    ADD CONSTRAINT design_revision_media_references_pkey PRIMARY KEY (revision_id, media_id);

ALTER TABLE ONLY design_revisions
    ADD CONSTRAINT design_revisions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY design_template_media_references
    ADD CONSTRAINT design_template_media_references_pkey PRIMARY KEY (design_template_id, media_id);

ALTER TABLE ONLY design_templates
    ADD CONSTRAINT design_templates_pkey PRIMARY KEY (id);

ALTER TABLE ONLY direct_messages
    ADD CONSTRAINT direct_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY draft_revision_changes
    ADD CONSTRAINT draft_revision_changes_pkey PRIMARY KEY (aggregate_type, aggregate_id, revision);

ALTER TABLE ONLY editor_agent_requests
    ADD CONSTRAINT editor_agent_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY editor_agent_requests
    ADD CONSTRAINT editor_agent_requests_workspace_id_caller_user_id_request_k_key UNIQUE (workspace_id, caller_user_id, request_key);

ALTER TABLE ONLY editor_agent_sessions
    ADD CONSTRAINT editor_agent_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY editor_ai_calls
    ADD CONSTRAINT editor_ai_calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY editor_ai_calls
    ADD CONSTRAINT editor_ai_calls_run_id_step_key UNIQUE (run_id, step);

ALTER TABLE ONLY editor_learning_settings
    ADD CONSTRAINT editor_learning_settings_pkey PRIMARY KEY (workspace_id, user_id);

ALTER TABLE ONLY editor_library_choices
    ADD CONSTRAINT editor_library_choices_pkey PRIMARY KEY (workspace_id, user_id, project_id, context, entry_id);

ALTER TABLE ONLY editor_library_favorites
    ADD CONSTRAINT editor_library_favorites_pkey PRIMARY KEY (workspace_id, user_id, entry_id);

ALTER TABLE ONLY editor_preferences
    ADD CONSTRAINT editor_preferences_pkey PRIMARY KEY (id);

ALTER TABLE ONLY editor_styles
    ADD CONSTRAINT editor_styles_pkey PRIMARY KEY (id, version);

ALTER TABLE ONLY email_change_challenges
    ADD CONSTRAINT email_change_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY email_verification_challenges
    ADD CONSTRAINT email_verification_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY engagement_account_sync_states
    ADD CONSTRAINT engagement_account_sync_states_pkey PRIMARY KEY (social_account_id, feed);

ALTER TABLE ONLY engagement_automation_optouts
    ADD CONSTRAINT engagement_automation_optouts_pkey PRIMARY KEY (social_account_id, author_remote_id);

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_item_id_channel_key UNIQUE (item_id, channel);

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_pkey PRIMARY KEY (id);

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_run_id_step_id_key UNIQUE (run_id, step_id);

ALTER TABLE ONLY engagement_items
    ADD CONSTRAINT engagement_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY engagement_items
    ADD CONSTRAINT engagement_items_social_account_id_remote_id_key UNIQUE (social_account_id, remote_id);

ALTER TABLE ONLY engagement_operations
    ADD CONSTRAINT engagement_operations_pkey PRIMARY KEY (workspace_id, user_id, item_id, operation_id);

ALTER TABLE ONLY engagement_review_operations
    ADD CONSTRAINT engagement_review_operations_pkey PRIMARY KEY (item_id);

ALTER TABLE ONLY engagement_sync_states
    ADD CONSTRAINT engagement_sync_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY engagement_sync_states
    ADD CONSTRAINT engagement_sync_states_rendition_id_key UNIQUE (rendition_id);

ALTER TABLE ONLY external_app_account_grants
    ADD CONSTRAINT external_app_account_grants_pkey PRIMARY KEY (installation_id, workspace_id, social_account_id);

ALTER TABLE ONLY external_app_installations
    ADD CONSTRAINT external_app_installations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY external_app_workspace_grants
    ADD CONSTRAINT external_app_workspace_grants_pkey PRIMARY KEY (installation_id, workspace_id);

ALTER TABLE ONLY external_applications
    ADD CONSTRAINT external_applications_client_id_key UNIQUE (client_id);

ALTER TABLE ONLY external_applications
    ADD CONSTRAINT external_applications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY external_oauth_codes
    ADD CONSTRAINT external_oauth_codes_code_hash_key UNIQUE (code_hash);

ALTER TABLE ONLY external_oauth_codes
    ADD CONSTRAINT external_oauth_codes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY external_refresh_tokens
    ADD CONSTRAINT external_refresh_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY external_refresh_tokens
    ADD CONSTRAINT external_refresh_tokens_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY external_webhook_deliveries
    ADD CONSTRAINT external_webhook_deliveries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY external_webhook_deliveries
    ADD CONSTRAINT external_webhook_deliveries_subscription_id_event_id_key UNIQUE (subscription_id, event_id);

ALTER TABLE ONLY external_webhook_subscriptions
    ADD CONSTRAINT external_webhook_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY feedback_rate_limit_windows
    ADD CONSTRAINT feedback_rate_limit_windows_pkey PRIMARY KEY (user_id, window_start);

ALTER TABLE ONLY growth_recommendations
    ADD CONSTRAINT growth_recommendations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY growth_recommendations
    ADD CONSTRAINT growth_recommendations_social_account_id_remote_account_id_key UNIQUE (social_account_id, remote_account_id);

ALTER TABLE ONLY growth_sync_states
    ADD CONSTRAINT growth_sync_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY growth_sync_states
    ADD CONSTRAINT growth_sync_states_social_account_id_key UNIQUE (social_account_id);

ALTER TABLE ONLY hosted_waitlist_entries
    ADD CONSTRAINT hosted_waitlist_entries_email_key UNIQUE (email);

ALTER TABLE ONLY hosted_waitlist_entries
    ADD CONSTRAINT hosted_waitlist_entries_pkey PRIMARY KEY (id);

ALTER TABLE ONLY idempotency_records
    ADD CONSTRAINT idempotency_records_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity_audit_events
    ADD CONSTRAINT identity_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity_provider_domains
    ADD CONSTRAINT identity_provider_domains_domain_key UNIQUE (domain);

ALTER TABLE ONLY identity_provider_domains
    ADD CONSTRAINT identity_provider_domains_pkey PRIMARY KEY (id);

ALTER TABLE ONLY identity_providers
    ADD CONSTRAINT identity_providers_organization_id_issuer_key UNIQUE (organization_id, issuer);

ALTER TABLE ONLY identity_providers
    ADD CONSTRAINT identity_providers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY image_editor_effect_presets
    ADD CONSTRAINT image_editor_effect_presets_pkey PRIMARY KEY (workspace_id, id);

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_user_id_workspace_id_idempotency_key_key UNIQUE (user_id, workspace_id, idempotency_key);

ALTER TABLE ONLY imported_posts
    ADD CONSTRAINT imported_post_identity UNIQUE (social_account_id, provider_post_id);

ALTER TABLE ONLY imported_posts
    ADD CONSTRAINT imported_posts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY inbox_activity
    ADD CONSTRAINT inbox_activity_pkey PRIMARY KEY (workspace_id, user_id, client_id);

ALTER TABLE ONLY inbox_changes
    ADD CONSTRAINT inbox_changes_pkey PRIMARY KEY (workspace_id, revision);

ALTER TABLE ONLY inbox_heads
    ADD CONSTRAINT inbox_heads_pkey PRIMARY KEY (workspace_id);

ALTER TABLE ONLY instance_settings
    ADD CONSTRAINT instance_settings_pkey PRIMARY KEY (key);

ALTER TABLE ONLY jobs
    ADD CONSTRAINT jobs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY legacy_publication_authoring_backfill_state
    ADD CONSTRAINT legacy_publication_authoring_backfill_state_pkey PRIMARY KEY (key);

ALTER TABLE ONLY mastodon_instances
    ADD CONSTRAINT mastodon_instances_instance_url_key UNIQUE (instance_url);

ALTER TABLE ONLY mastodon_instances
    ADD CONSTRAINT mastodon_instances_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mcp_media_upload_tickets
    ADD CONSTRAINT mcp_media_upload_tickets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mcp_media_upload_tickets
    ADD CONSTRAINT mcp_media_upload_tickets_ticket_hash_key UNIQUE (ticket_hash);

ALTER TABLE ONLY mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_code_hash_key UNIQUE (code_hash);

ALTER TABLE ONLY mcp_oauth_codes
    ADD CONSTRAINT mcp_oauth_codes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY mcp_tool_calls
    ADD CONSTRAINT mcp_tool_calls_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media_attachments
    ADD CONSTRAINT media_attachments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media_collection_items
    ADD CONSTRAINT media_collection_items_pkey PRIMARY KEY (collection_id, media_id);

ALTER TABLE ONLY media_collections
    ADD CONSTRAINT media_collections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY media_generation_recipes
    ADD CONSTRAINT media_generation_recipes_pkey PRIMARY KEY (media_id);

ALTER TABLE ONLY media_provenance
    ADD CONSTRAINT media_provenance_pkey PRIMARY KEY (media_id);

ALTER TABLE ONLY media_tag_assignments
    ADD CONSTRAINT media_tag_assignments_pkey PRIMARY KEY (tag_id, media_id);

ALTER TABLE ONLY media_tags
    ADD CONSTRAINT media_tags_pkey PRIMARY KEY (id);

ALTER TABLE ONLY message_event_checkpoints
    ADD CONSTRAINT message_event_checkpoints_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY message_history_checkpoints
    ADD CONSTRAINT message_history_checkpoints_pkey PRIMARY KEY (conversation_id);

ALTER TABLE ONLY message_operations
    ADD CONSTRAINT message_operations_pkey PRIMARY KEY (workspace_id, user_id, conversation_id, operation_id);

ALTER TABLE ONLY message_reactions
    ADD CONSTRAINT message_reactions_pkey PRIMARY KEY (message_id, actor_remote_id, value);

ALTER TABLE ONLY messaging_sync_states
    ADD CONSTRAINT messaging_sync_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY messaging_sync_states
    ADD CONSTRAINT messaging_sync_states_social_account_id_key UNIQUE (social_account_id);

ALTER TABLE ONLY monthly_usage_reservations
    ADD CONSTRAINT monthly_usage_reservations_pkey PRIMARY KEY (operation_key);

ALTER TABLE ONLY oauth_account_selection_reservations
    ADD CONSTRAINT oauth_account_selection_reservations_pkey PRIMARY KEY (selection_id);

ALTER TABLE ONLY oauth_account_selections
    ADD CONSTRAINT oauth_account_selections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY oauth_grants
    ADD CONSTRAINT oauth_grants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_pkey PRIMARY KEY (id);

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_state_hash_key UNIQUE (state_hash);

ALTER TABLE ONLY oidc_logout_events
    ADD CONSTRAINT oidc_logout_events_pkey PRIMARY KEY (provider_id, token_hash);

ALTER TABLE ONLY oidc_native_handoffs
    ADD CONSTRAINT oidc_native_handoffs_code_hash_key UNIQUE (code_hash);

ALTER TABLE ONLY oidc_native_handoffs
    ADD CONSTRAINT oidc_native_handoffs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_invitations
    ADD CONSTRAINT organization_invitations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_invitations
    ADD CONSTRAINT organization_invitations_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY organization_lifecycle_audit_events
    ADD CONSTRAINT organization_lifecycle_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_members
    ADD CONSTRAINT organization_members_pkey PRIMARY KEY (organization_id, user_id);

ALTER TABLE ONLY organization_ownership_audit_events
    ADD CONSTRAINT organization_ownership_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_ownership_transfers
    ADD CONSTRAINT organization_ownership_transfers_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_sso_policies
    ADD CONSTRAINT organization_sso_policies_pkey PRIMARY KEY (organization_id);

ALTER TABLE ONLY organization_theme_assets
    ADD CONSTRAINT organization_theme_assets_object_key_key UNIQUE (object_key);

ALTER TABLE ONLY organization_theme_assets
    ADD CONSTRAINT organization_theme_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organization_theme_draft_assets
    ADD CONSTRAINT organization_theme_draft_assets_pkey PRIMARY KEY (theme_id, asset_id);

ALTER TABLE ONLY organization_theme_drafts
    ADD CONSTRAINT organization_theme_drafts_pkey PRIMARY KEY (theme_id);

ALTER TABLE ONLY organization_theme_revision_assets
    ADD CONSTRAINT organization_theme_revision_assets_pkey PRIMARY KEY (theme_id, revision, asset_id);

ALTER TABLE ONLY organization_theme_revisions
    ADD CONSTRAINT organization_theme_revisions_pkey PRIMARY KEY (theme_id, revision);

ALTER TABLE ONLY organization_theme_settings
    ADD CONSTRAINT organization_theme_settings_pkey PRIMARY KEY (organization_id);

ALTER TABLE ONLY organization_themes
    ADD CONSTRAINT organization_themes_id_organization_id_key UNIQUE (id, organization_id);

ALTER TABLE ONLY organization_themes
    ADD CONSTRAINT organization_themes_organization_id_normalized_name_key UNIQUE (organization_id, normalized_name);

ALTER TABLE ONLY organization_themes
    ADD CONSTRAINT organization_themes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY organizations
    ADD CONSTRAINT organizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_pkey PRIMARY KEY (id);

ALTER TABLE ONLY password_reset_tokens
    ADD CONSTRAINT password_reset_tokens_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY post_import_states
    ADD CONSTRAINT post_import_states_pkey PRIMARY KEY (id);

ALTER TABLE ONLY post_import_states
    ADD CONSTRAINT post_import_states_social_account_id_key UNIQUE (social_account_id);

ALTER TABLE ONLY posting_schedules
    ADD CONSTRAINT posting_schedules_pkey PRIMARY KEY (id);

ALTER TABLE ONLY product_analytics_events
    ADD CONSTRAINT product_analytics_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_project_id_stable_media_id_key UNIQUE (project_id, stable_media_id);

ALTER TABLE ONLY prompts
    ADD CONSTRAINT prompts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_account_bindings
    ADD CONSTRAINT provider_account_bindings_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY provider_approval_reviews
    ADD CONSTRAINT provider_approval_reviews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_apps
    ADD CONSTRAINT provider_apps_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_certification_checks
    ADD CONSTRAINT provider_certification_checks_certification_run_id_kind_key UNIQUE (certification_run_id, kind);

ALTER TABLE ONLY provider_certification_checks
    ADD CONSTRAINT provider_certification_checks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_certification_runs
    ADD CONSTRAINT provider_certification_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_conversation_tombstones
    ADD CONSTRAINT provider_conversation_tombstones_pkey PRIMARY KEY (social_account_id, remote_conversation_id);

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbox_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbox_rendition_id_target_key_key UNIQUE (rendition_id, target_key);

ALTER TABLE ONLY provider_inbox_receipts
    ADD CONSTRAINT provider_inbox_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_inbox_receipts
    ADD CONSTRAINT provider_inbox_receipts_provider_app_id_account_id_oauth_gr_key UNIQUE (provider_app_id, account_id, oauth_grant_id, event_key);

ALTER TABLE ONLY provider_inbox_transport_leases
    ADD CONSTRAINT provider_inbox_transport_leases_pkey PRIMARY KEY (account_id);

ALTER TABLE ONLY provider_installations
    ADD CONSTRAINT provider_installations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_message_tombstones
    ADD CONSTRAINT provider_message_tombstones_pkey PRIMARY KEY (social_account_id, remote_conversation_id, remote_message_id);

ALTER TABLE ONLY provider_runtime_control_events
    ADD CONSTRAINT provider_runtime_control_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_usage_events
    ADD CONSTRAINT provider_usage_events_operation_key_key UNIQUE (operation_key);

ALTER TABLE ONLY provider_usage_events
    ADD CONSTRAINT provider_usage_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_usage_period_counters
    ADD CONSTRAINT provider_usage_period_counters_pkey PRIMARY KEY (workspace_id, period_start, provider, operation);

ALTER TABLE ONLY provider_usage_reservations
    ADD CONSTRAINT provider_usage_reservations_pkey PRIMARY KEY (operation_key);

ALTER TABLE ONLY provider_user_resolutions
    ADD CONSTRAINT provider_user_resolutions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY provider_user_resolutions
    ADD CONSTRAINT provider_user_resolutions_provider_workspace_id_handle_key UNIQUE (provider, workspace_id, handle);

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_operation_id_attempt_number_key UNIQUE (operation_id, attempt_number);

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publication_aliases
    ADD CONSTRAINT publication_aliases_pkey PRIMARY KEY (alias_type, alias_id);

ALTER TABLE ONLY publication_assets
    ADD CONSTRAINT publication_assets_pkey PRIMARY KEY (publication_id, media_id);

ALTER TABLE ONLY publication_authorizations
    ADD CONSTRAINT publication_authorizations_batch_id_rendition_id_action_key UNIQUE (batch_id, rendition_id, action);

ALTER TABLE ONLY publication_authorizations
    ADD CONSTRAINT publication_authorizations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publication_build_assets
    ADD CONSTRAINT publication_build_assets_pkey PRIMARY KEY (build_id, media_id);

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_publication_id_key UNIQUE (publication_id);

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_workspace_id_created_by_id_idempotency_k_key UNIQUE (workspace_id, created_by_id, idempotency_key);

ALTER TABLE ONLY publication_lifecycle_events
    ADD CONSTRAINT publication_lifecycle_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publication_reviews
    ADD CONSTRAINT publication_reviews_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publication_reviews
    ADD CONSTRAINT publication_reviews_publication_id_epoch_key UNIQUE (publication_id, epoch);

ALTER TABLE ONLY publication_segment_media
    ADD CONSTRAINT publication_segment_media_pkey PRIMARY KEY (segment_id, media_id);

ALTER TABLE ONLY publication_segments
    ADD CONSTRAINT publication_segments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY publications
    ADD CONSTRAINT publications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY reauth_grants
    ADD CONSTRAINT reauth_grants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY reauth_grants
    ADD CONSTRAINT reauth_grants_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_pkey PRIMARY KEY (rendition_id, media_id);

ALTER TABLE ONLY rendition_media_delivery_relations
    ADD CONSTRAINT rendition_media_delivery_relations_pkey PRIMARY KEY (rendition_id, delivery_media_id, role);

ALTER TABLE ONLY rendition_media
    ADD CONSTRAINT rendition_media_pkey PRIMARY KEY (rendition_id, media_id);

ALTER TABLE ONLY rendition_segment_media
    ADD CONSTRAINT rendition_segment_media_pkey PRIMARY KEY (rendition_segment_id, media_id);

ALTER TABLE ONLY rendition_segments
    ADD CONSTRAINT rendition_segments_pkey PRIMARY KEY (id);

ALTER TABLE ONLY renditions
    ADD CONSTRAINT renditions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_rendition_id_target_account_id_key UNIQUE (rendition_id, target_account_id);

ALTER TABLE ONLY repost_policies
    ADD CONSTRAINT repost_policies_pkey PRIMARY KEY (id);

ALTER TABLE ONLY repost_policy_accounts
    ADD CONSTRAINT repost_policy_accounts_pkey PRIMARY KEY (policy_id, social_account_id, role);

ALTER TABLE ONLY repurpose_suggestions
    ADD CONSTRAINT repurpose_suggestions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY repurpose_suggestions
    ADD CONSTRAINT repurpose_suggestions_workspace_id_user_id_idempotency_key_key UNIQUE (workspace_id, user_id, idempotency_key);

ALTER TABLE ONLY saved_mentions
    ADD CONSTRAINT saved_mentions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY saved_mentions
    ADD CONSTRAINT saved_mentions_workspace_id_name_key_key UNIQUE (workspace_id, name_key);

ALTER TABLE ONLY screenshot_template_designs
    ADD CONSTRAINT screenshot_template_designs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY screenshot_template_media_references
    ADD CONSTRAINT screenshot_template_media_references_pkey PRIMARY KEY (design_id, media_id);

ALTER TABLE ONLY screenshot_template_recipe_media_references
    ADD CONSTRAINT screenshot_template_recipe_media_references_pkey PRIMARY KEY (export_media_id, media_id);

ALTER TABLE ONLY session_identity_assurances
    ADD CONSTRAINT session_identity_assurances_pkey PRIMARY KEY (session_id, provider_id);

ALTER TABLE ONLY social_accounts
    ADD CONSTRAINT social_accounts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY social_set_accounts
    ADD CONSTRAINT social_set_accounts_pkey PRIMARY KEY (social_set_id, social_account_id);

ALTER TABLE ONLY social_sets
    ADD CONSTRAINT social_sets_pkey PRIMARY KEY (id);

ALTER TABLE ONLY stock_search_cache
    ADD CONSTRAINT stock_search_cache_pkey PRIMARY KEY (provider, media_kind, query_hash);

ALTER TABLE ONLY telegram_chat_installations
    ADD CONSTRAINT telegram_chat_installations_pkey PRIMARY KEY (chat_id);

ALTER TABLE ONLY telegram_connections
    ADD CONSTRAINT telegram_connections_chat_id_key UNIQUE (chat_id);

ALTER TABLE ONLY telegram_connections
    ADD CONSTRAINT telegram_connections_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY telegram_publish_receipts
    ADD CONSTRAINT telegram_publish_receipts_operation_id_message_index_key UNIQUE (operation_id, message_index);

ALTER TABLE ONLY telegram_publish_receipts
    ADD CONSTRAINT telegram_publish_receipts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY usage_counters
    ADD CONSTRAINT usage_counters_pkey PRIMARY KEY (workspace_id, metric, period_start);

ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_provider_id_subject_key UNIQUE (provider_id, subject);

ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_provider_id_user_id_key UNIQUE (provider_id, user_id);

ALTER TABLE ONLY user_impersonation_grant_organizations
    ADD CONSTRAINT user_impersonation_grant_organizations_pkey PRIMARY KEY (grant_id, organization_id);

ALTER TABLE ONLY user_impersonation_grants
    ADD CONSTRAINT user_impersonation_grants_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_impersonation_grants
    ADD CONSTRAINT user_impersonation_grants_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY user_mfa_recovery_codes
    ADD CONSTRAINT user_mfa_recovery_codes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_notification_digest_items
    ADD CONSTRAINT user_notification_digest_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_notification_mutes
    ADD CONSTRAINT user_notification_mutes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_notification_preferences
    ADD CONSTRAINT user_notification_preferences_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY user_notifications
    ADD CONSTRAINT user_notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_passkeys
    ADD CONSTRAINT user_passkeys_credential_id_key UNIQUE (credential_id);

ALTER TABLE ONLY user_passkeys
    ADD CONSTRAINT user_passkeys_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_sessions
    ADD CONSTRAINT user_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY user_workspace_queue_reminders
    ADD CONSTRAINT user_workspace_queue_reminders_pkey PRIMARY KEY (user_id, workspace_id);

ALTER TABLE ONLY users
    ADD CONSTRAINT users_email_key UNIQUE (email);

ALTER TABLE ONLY users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY video_project_checkpoints
    ADD CONSTRAINT video_project_checkpoints_pkey PRIMARY KEY (id);

ALTER TABLE ONLY video_project_conflicts
    ADD CONSTRAINT video_project_conflicts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY video_project_conflicts
    ADD CONSTRAINT video_project_conflicts_project_id_mutation_id_key UNIQUE (project_id, mutation_id);

ALTER TABLE ONLY video_project_mutations
    ADD CONSTRAINT video_project_mutations_pkey PRIMARY KEY (project_id, mutation_id);

ALTER TABLE ONLY video_project_revisions
    ADD CONSTRAINT video_project_revisions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY video_project_revisions
    ADD CONSTRAINT video_project_revisions_project_id_revision_key UNIQUE (project_id, revision);

ALTER TABLE ONLY video_projects
    ADD CONSTRAINT video_projects_pkey PRIMARY KEY (id);

ALTER TABLE ONLY voice_profile_account_assignments
    ADD CONSTRAINT voice_profile_account_assignments_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY voice_profiles
    ADD CONSTRAINT voice_profiles_id_workspace_id_key UNIQUE (id, workspace_id);

ALTER TABLE ONLY voice_profiles
    ADD CONSTRAINT voice_profiles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY voice_profiles
    ADD CONSTRAINT voice_profiles_workspace_id_normalized_name_key UNIQUE (workspace_id, normalized_name);

ALTER TABLE ONLY workflow_ai_usage
    ADD CONSTRAINT workflow_ai_usage_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workflow_connections
    ADD CONSTRAINT workflow_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workflow_effects
    ADD CONSTRAINT workflow_effects_pkey PRIMARY KEY (run_id, step_id);

ALTER TABLE ONLY workflow_events
    ADD CONSTRAINT workflow_events_pkey PRIMARY KEY (workflow_id, source_fingerprint, event_key);

ALTER TABLE ONLY workflow_runs
    ADD CONSTRAINT workflow_runs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workflows
    ADD CONSTRAINT workflows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_access_audit_events
    ADD CONSTRAINT workspace_access_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_activations
    ADD CONSTRAINT workspace_activations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_activations
    ADD CONSTRAINT workspace_activations_workspace_id_key UNIQUE (workspace_id);

ALTER TABLE ONLY workspace_first_compositions
    ADD CONSTRAINT workspace_first_compositions_pkey PRIMARY KEY (workspace_id);

ALTER TABLE ONLY workspace_first_connections
    ADD CONSTRAINT workspace_first_connections_pkey PRIMARY KEY (workspace_id);

ALTER TABLE ONLY workspace_invitation_delivery_events
    ADD CONSTRAINT workspace_invitation_delivery_events_pkey PRIMARY KEY (event_id);

ALTER TABLE ONLY workspace_invitation_resends
    ADD CONSTRAINT workspace_invitation_resends_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_invitations
    ADD CONSTRAINT workspace_invitations_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_invitations
    ADD CONSTRAINT workspace_invitations_token_hash_key UNIQUE (token_hash);

ALTER TABLE ONLY workspace_lifecycle_audit_events
    ADD CONSTRAINT workspace_lifecycle_audit_events_pkey PRIMARY KEY (id);

ALTER TABLE ONLY workspace_members
    ADD CONSTRAINT workspace_members_pkey PRIMARY KEY (workspace_id, user_id);

ALTER TABLE ONLY workspace_theme_assignments
    ADD CONSTRAINT workspace_theme_assignments_pkey PRIMARY KEY (workspace_id);

ALTER TABLE ONLY workspaces
    ADD CONSTRAINT workspaces_pkey PRIMARY KEY (id);

ALTER TABLE ONLY x_engagement_read_budgets
    ADD CONSTRAINT x_engagement_read_budgets_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY x_messaging_auth_requests
    ADD CONSTRAINT x_messaging_auth_requests_pkey PRIMARY KEY (state);

ALTER TABLE ONLY x_messaging_grants
    ADD CONSTRAINT x_messaging_grants_pkey PRIMARY KEY (social_account_id);

ALTER TABLE ONLY x_messaging_quota_windows
    ADD CONSTRAINT x_messaging_quota_windows_pkey PRIMARY KEY (remote_user_id, operation);

ALTER TABLE ONLY x_messaging_receipts
    ADD CONSTRAINT x_messaging_receipts_pkey PRIMARY KEY (event_uuid);

ALTER TABLE ONLY x_messaging_subscriptions
    ADD CONSTRAINT x_messaging_subscriptions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY x_oauth_request_tokens
    ADD CONSTRAINT x_oauth_request_tokens_pkey PRIMARY KEY (request_token);

CREATE INDEX account_features_feature_idx ON account_features USING btree (feature);

CREATE INDEX account_features_workspace_feature_idx ON account_features USING btree (workspace_id, feature);

CREATE INDEX account_features_workspace_idx ON account_features USING btree (workspace_id);

CREATE INDEX analytics_account_snapshots_account_captured_idx ON analytics_account_snapshots USING btree (social_account_id, captured_at);

CREATE UNIQUE INDEX analytics_account_snapshots_capture_key_idx ON analytics_account_snapshots USING btree (social_account_id, capture_key) WHERE (capture_key <> ''::text);

CREATE INDEX analytics_account_snapshots_workspace_captured_idx ON analytics_account_snapshots USING btree (workspace_id, captured_at);

CREATE UNIQUE INDEX analytics_rendition_snapshots_capture_key_idx ON analytics_rendition_snapshots USING btree (rendition_id, capture_key) WHERE (capture_key <> ''::text);

CREATE INDEX analytics_rendition_snapshots_rendition_captured_idx ON analytics_rendition_snapshots USING btree (rendition_id, captured_at);

CREATE INDEX analytics_rendition_snapshots_rendition_workspace_captured_idx ON analytics_rendition_snapshots USING btree (rendition_id, workspace_id, captured_at);

CREATE INDEX analytics_rendition_snapshots_workspace_captured_idx ON analytics_rendition_snapshots USING btree (workspace_id, captured_at);

CREATE UNIQUE INDEX analytics_subject_active_unique_idx ON jobs USING btree (type, payload) WHERE (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying])::text[])) AND ((type)::text = ANY ((ARRAY['analytics_account_sync'::character varying, 'analytics_rendition_sync'::character varying])::text[])));

CREATE UNIQUE INDEX analytics_sweep_pending_unique_idx ON jobs USING btree (type) WHERE (((status)::text = 'pending'::text) AND ((type)::text = 'analytics_sweep'::text));

CREATE INDEX analytics_sync_states_due_idx ON analytics_sync_states USING btree (status, next_sync_at);

CREATE INDEX analytics_sync_states_workspace_idx ON analytics_sync_states USING btree (workspace_id, subject_type);

CREATE INDEX api_tokens_active_idx ON api_tokens USING btree (user_id, revoked_at, expires_at);

CREATE INDEX api_tokens_installation_id_idx ON api_tokens USING btree (installation_id);

CREATE INDEX api_tokens_token_prefix_idx ON api_tokens USING btree (token_prefix);

CREATE INDEX api_tokens_user_id_idx ON api_tokens USING btree (user_id);

CREATE INDEX api_tokens_workspace_id_idx ON api_tokens USING btree (workspace_id);

CREATE UNIQUE INDEX app_branding_profiles_default_idx ON app_branding_profiles USING btree (organization_id) WHERE (workspace_id IS NULL);

CREATE INDEX app_branding_profiles_org_idx ON app_branding_profiles USING btree (organization_id);

CREATE INDEX auth_rate_limits_expiry_idx ON auth_rate_limits USING btree (expires_at);

CREATE UNIQUE INDEX billing_checkout_attempts_confirmation_idx ON billing_checkout_attempts USING btree (user_id, confirmation_key) WHERE ((user_id IS NOT NULL) AND (user_id <> ''::text) AND (confirmation_key <> ''::text));

CREATE INDEX billing_checkout_attempts_organization_idx ON billing_checkout_attempts USING btree (organization_id, created_at);

CREATE INDEX billing_checkout_attempts_return_idx ON billing_checkout_attempts USING btree (user_id, checkout_attempt_id, status);

CREATE UNIQUE INDEX billing_checkout_attempts_subscription_idx ON billing_checkout_attempts USING btree (provider_subscription_id) WHERE ((provider_subscription_id IS NOT NULL) AND (provider_subscription_id <> ''::text));

CREATE INDEX billing_checkout_cancellations_org_idx ON billing_checkout_cancellations USING btree (organization_id, canceled_at DESC);

CREATE INDEX billing_customers_email_idx ON billing_customers USING btree (email);

CREATE INDEX billing_subscriptions_provider_customer_idx ON billing_subscriptions USING btree (provider, provider_customer_id);

CREATE INDEX billing_subscriptions_status_idx ON billing_subscriptions USING btree (status);

CREATE INDEX billing_subscriptions_workspace_idx ON billing_subscriptions USING btree (workspace_id);

CREATE INDEX billing_webhook_events_provider_type_idx ON billing_webhook_events USING btree (provider, event_type);

CREATE INDEX bot_connection_nonces_active_idx ON bot_connection_nonces USING btree (provider, expires_at) WHERE (consumed_at IS NULL);

CREATE INDEX bot_ingress_events_pending_idx ON bot_ingress_events USING btree (provider, created_at) WHERE (processed_at IS NULL);

CREATE UNIQUE INDEX brand_fonts_kit_family_weight_style_idx ON brand_fonts USING btree (brand_kit_id, family, weight, style);

CREATE INDEX brand_fonts_media_idx ON brand_fonts USING btree (media_id);

CREATE INDEX cli_auth_sessions_status_expires_at_idx ON cli_auth_sessions USING btree (status, expires_at);

CREATE INDEX cli_auth_sessions_user_id_idx ON cli_auth_sessions USING btree (user_id);

CREATE INDEX connector_connection_sessions_workspace_idx ON connector_connection_sessions USING btree (workspace_id, state, expires_at);

CREATE INDEX conversations_workspace_inbox_idx ON conversations USING btree (workspace_id, archived_at, last_message_at);

CREATE UNIQUE INDEX design_documents_active_source_idx ON design_documents USING btree (workspace_id, source_media_id) WHERE ((deleted_at IS NULL) AND (source_media_id IS NOT NULL));

CREATE INDEX design_documents_workspace_updated_idx ON design_documents USING btree (workspace_id, deleted_at, updated_at);

CREATE INDEX design_media_references_media_idx ON design_media_references USING btree (media_id);

CREATE UNIQUE INDEX design_pages_document_order_idx ON design_pages USING btree (design_document_id, display_order);

CREATE INDEX design_return_tokens_expiry_idx ON design_return_tokens USING btree (expires_at, consumed_at);

CREATE INDEX design_revision_media_references_media_idx ON design_revision_media_references USING btree (media_id);

CREATE INDEX design_revisions_document_revision_idx ON design_revisions USING btree (design_document_id, revision);

CREATE INDEX design_revisions_retention_idx ON design_revisions USING btree (kind, expires_at);

CREATE INDEX design_template_media_references_media_idx ON design_template_media_references USING btree (media_id);

CREATE INDEX design_templates_workspace_updated_idx ON design_templates USING btree (workspace_id, updated_at);

CREATE INDEX direct_messages_conversation_idx ON direct_messages USING btree (conversation_id, remote_created_at, created_at);

CREATE UNIQUE INDEX direct_messages_remote_idx ON direct_messages USING btree (conversation_id, remote_message_id) WHERE (remote_message_id <> ''::text);

CREATE INDEX draft_revision_changes_aggregate_idx ON draft_revision_changes USING btree (aggregate_type, aggregate_id, revision);

CREATE INDEX editor_agent_requests_delivery ON editor_agent_requests USING btree (session_id, status, created_at);

CREATE INDEX editor_agent_sessions_tab ON editor_agent_sessions USING btree (workspace_id, user_id, tab_id);

CREATE INDEX editor_agent_sessions_workspace_live ON editor_agent_sessions USING btree (workspace_id, expires_at);

CREATE INDEX editor_ai_calls_workspace ON editor_ai_calls USING btree (workspace_id, created_at);

CREATE INDEX editor_preferences_owner ON editor_preferences USING btree (workspace_id, owner_id, project_id);

CREATE INDEX editor_styles_owner ON editor_styles USING btree (workspace_id, owner_id, name);

CREATE UNIQUE INDEX email_change_challenges_active_user_idx ON email_change_challenges USING btree (user_id) WHERE ((consumed_at IS NULL) AND (canceled_at IS NULL));

CREATE INDEX email_change_challenges_expiry_idx ON email_change_challenges USING btree (expires_at, consumed_at, canceled_at);

CREATE INDEX email_change_challenges_user_created_idx ON email_change_challenges USING btree (user_id, created_at);

CREATE INDEX email_verification_challenges_expiry_idx ON email_verification_challenges USING btree (expires_at, consumed_at);

CREATE INDEX email_verification_challenges_user_idx ON email_verification_challenges USING btree (user_id, created_at);

CREATE INDEX engagement_account_sync_workspace_idx ON engagement_account_sync_states USING btree (workspace_id, next_sync_at);

CREATE INDEX engagement_automation_workflow_idx ON engagement_automation_replies USING btree (workflow_id, state);

CREATE INDEX engagement_automation_workspace_state_idx ON engagement_automation_replies USING btree (workspace_id, state, created_at);

CREATE INDEX engagement_comment_source_idx ON engagement_items USING btree (workspace_id, kind, created_at, id);

CREATE INDEX engagement_items_account_thread_idx ON engagement_items USING btree (social_account_id, conversation_remote_id, remote_id);

CREATE INDEX engagement_items_native_identity_idx ON engagement_items USING btree (social_account_id, platform, native_remote_id);

CREATE INDEX engagement_items_rendition_idx ON engagement_items USING btree (rendition_id, remote_created_at);

CREATE INDEX engagement_items_review_recheck_idx ON engagement_items USING btree (social_account_id, review_reply_check_at) WHERE (review_reply_check_at IS NOT NULL);

CREATE INDEX engagement_items_workspace_attention_idx ON engagement_items USING btree (workspace_id, deleted_at, read_at, remote_created_at);

CREATE INDEX engagement_items_workspace_inbox_idx ON engagement_items USING btree (workspace_id, archived_at, remote_created_at);

CREATE INDEX engagement_items_workspace_kind_idx ON engagement_items USING btree (workspace_id, kind, archived_at, remote_created_at);

CREATE UNIQUE INDEX engagement_private_recipient_idx ON engagement_automation_replies USING btree (workspace_id, recipient_key) WHERE ((recipient_key <> ''::text) AND (channel = 'private'::text));

CREATE UNIQUE INDEX engagement_subject_active_unique_idx ON jobs USING btree (type, payload) WHERE (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying])::text[])) AND ((type)::text = ANY ((ARRAY['engagement_sync'::character varying, 'engagement_action'::character varying])::text[])));

CREATE UNIQUE INDEX engagement_sweep_pending_unique_idx ON jobs USING btree (type) WHERE (((status)::text = 'pending'::text) AND ((type)::text = 'engagement_sweep'::text));

CREATE INDEX engagement_sync_states_due_idx ON engagement_sync_states USING btree (status, next_sync_at);

CREATE UNIQUE INDEX external_app_installations_active_app_user_idx ON external_app_installations USING btree (application_id, sponsor_user_id) WHERE (revoked_at IS NULL);

CREATE INDEX external_oauth_codes_expiry_idx ON external_oauth_codes USING btree (expires_at, consumed_at);

CREATE INDEX external_refresh_tokens_family_idx ON external_refresh_tokens USING btree (family_id);

CREATE INDEX feedback_rate_limit_windows_start_idx ON feedback_rate_limit_windows USING btree (window_start);

CREATE INDEX growth_recommendations_generation_idx ON growth_recommendations USING btree (social_account_id, generation_id);

CREATE INDEX growth_recommendations_score_idx ON growth_recommendations USING btree (social_account_id, generation_id, score DESC);

CREATE INDEX growth_recommendations_social_account_idx ON growth_recommendations USING btree (social_account_id);

CREATE INDEX growth_recommendations_workspace_idx ON growth_recommendations USING btree (workspace_id);

CREATE INDEX growth_sync_states_social_account_idx ON growth_sync_states USING btree (social_account_id);

CREATE INDEX growth_sync_states_workspace_idx ON growth_sync_states USING btree (workspace_id);

CREATE INDEX idempotency_records_expiry_idx ON idempotency_records USING btree (expires_at);

CREATE UNIQUE INDEX idempotency_records_scope_key_idx ON idempotency_records USING btree (principal_id, workspace_id, operation_id, idempotency_key);

CREATE INDEX identity_audit_events_org_created_idx ON identity_audit_events USING btree (organization_id, created_at);

CREATE INDEX identity_provider_domains_lookup_idx ON identity_provider_domains USING btree (domain, verified_at);

CREATE INDEX identity_providers_org_active_idx ON identity_providers USING btree (organization_id, is_active);

CREATE INDEX idx_ai_prompt_overrides_updated_by ON ai_prompt_overrides USING btree (updated_by_id);

CREATE INDEX idx_auth_challenges_expires_at ON auth_challenges USING btree (expires_at);

CREATE INDEX idx_auth_challenges_user_id ON auth_challenges USING btree (user_id);

CREATE INDEX idx_instance_settings_updated_by ON instance_settings USING btree (updated_by_id);

CREATE INDEX idx_mcp_media_upload_tickets_expiry ON mcp_media_upload_tickets USING btree (expires_at);

CREATE INDEX idx_monthly_usage_reservations_workspace ON monthly_usage_reservations USING btree (workspace_id, metric, period_start);

CREATE INDEX idx_publications_workspace_creation_source_created ON publications USING btree (workspace_id, creation_source, created_at);

CREATE INDEX idx_queue_reminders_workspace ON user_workspace_queue_reminders USING btree (workspace_id);

CREATE INDEX idx_renditions_publication_position ON renditions USING btree (publication_id, "position", id);

CREATE INDEX idx_user_passkeys_user_id ON user_passkeys USING btree (user_id);

CREATE UNIQUE INDEX idx_users_username_unique ON users USING btree (lower((username)::text)) WHERE ((username)::text <> ''::text);

CREATE INDEX idx_youtube_profile_refresh ON social_accounts USING btree (profile_fetched_at) WHERE (((platform)::text = 'youtube'::text) AND (is_active = true));

CREATE INDEX image_generation_project ON image_generation_runs USING btree (workspace_id, user_id, project_id, created_at);

CREATE INDEX image_generation_result ON image_generation_runs USING btree (result_media_id);

CREATE INDEX image_generation_source ON image_generation_runs USING btree (source_media_id);

CREATE INDEX impersonation_grant_organizations_org_grant_idx ON user_impersonation_grant_organizations USING btree (organization_id, grant_id);

CREATE INDEX imported_posts_workspace_account_published_idx ON imported_posts USING btree (workspace_id, social_account_id, published_at DESC);

CREATE INDEX inbox_activity_expiry_idx ON inbox_activity USING btree (expires_at, social_account_id);

CREATE UNIQUE INDEX jobs_active_dedupe_unique_idx ON jobs USING btree (type, scope_id, dedupe_key) WHERE (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying])::text[])) AND ((scope_id)::text <> ''::text) AND ((dedupe_key)::text <> ''::text));

CREATE INDEX jobs_publication_pending_idx ON jobs USING btree (type, status, id);

CREATE INDEX jobs_publication_scope_idx ON jobs USING btree (type, scope_id, status, run_at, id);

CREATE INDEX jobs_run_at_id_idx ON jobs USING btree (run_at, id);

CREATE INDEX jobs_status_run_at_idx ON jobs USING btree (status, run_at);

CREATE INDEX jobs_type_status_run_at_idx ON jobs USING btree (type, status, run_at, id);

CREATE INDEX mastodon_instances_host_idx ON mastodon_instances USING btree (host);

CREATE INDEX mastodon_instances_status_idx ON mastodon_instances USING btree (registration_status);

CREATE INDEX mcp_oauth_codes_expiry_idx ON mcp_oauth_codes USING btree (expires_at, consumed_at);

CREATE INDEX mcp_oauth_codes_user_created_idx ON mcp_oauth_codes USING btree (user_id, created_at);

CREATE INDEX mcp_oauth_codes_workspace_id_idx ON mcp_oauth_codes USING btree (workspace_id);

CREATE INDEX mcp_tool_calls_client_created_idx ON mcp_tool_calls USING btree (client_id, created_at);

CREATE INDEX mcp_tool_calls_tool_status_idx ON mcp_tool_calls USING btree (tool_name, status);

CREATE INDEX mcp_tool_calls_user_created_idx ON mcp_tool_calls USING btree (user_id, created_at);

CREATE INDEX mcp_tool_calls_workspace_created_idx ON mcp_tool_calls USING btree (workspace_id, created_at);

CREATE UNIQUE INDEX media_attachments_media_delivery_owner_idx ON media_attachments USING btree (id, workspace_id);

CREATE INDEX media_attachments_purge_after_idx ON media_attachments USING btree (purge_after) WHERE (purge_after IS NOT NULL);

CREATE INDEX media_attachments_workspace_lifecycle_idx ON media_attachments USING btree (workspace_id, retention_class, trashed_at, last_used_at);

CREATE INDEX media_collection_items_media_idx ON media_collection_items USING btree (media_id);

CREATE UNIQUE INDEX media_collections_workspace_name_idx ON media_collections USING btree (workspace_id, name);

CREATE INDEX media_design_idx ON media_attachments USING btree (design_document_id, design_page_id);

CREATE INDEX media_generation_recipes_template_idx ON media_generation_recipes USING btree (renderer_key, template_id);

CREATE INDEX media_generation_recipes_workspace_created_idx ON media_generation_recipes USING btree (workspace_id, created_at);

CREATE INDEX media_parent_idx ON media_attachments USING btree (parent_media_id);

CREATE INDEX media_provenance_provider_external_idx ON media_provenance USING btree (provider, external_id);

CREATE INDEX media_tag_assignments_media_idx ON media_tag_assignments USING btree (media_id);

CREATE UNIQUE INDEX media_tags_workspace_name_idx ON media_tags USING btree (workspace_id, normalized_name);

CREATE UNIQUE INDEX media_workspace_hash_idx ON media_attachments USING btree (workspace_id, file_hash) WHERE (((source)::text = 'upload'::text) AND ((asset_kind)::text = 'library'::text));

CREATE INDEX media_workspace_source_created_idx ON media_attachments USING btree (workspace_id, source, created_at);

CREATE UNIQUE INDEX messaging_subject_active_unique_idx ON jobs USING btree (type, payload) WHERE (((status)::text = ANY ((ARRAY['pending'::character varying, 'processing'::character varying])::text[])) AND ((type)::text = ANY ((ARRAY['messages_sync'::character varying, 'message_send'::character varying])::text[])));

CREATE UNIQUE INDEX messaging_sweep_pending_unique_idx ON jobs USING btree (type) WHERE (((status)::text = 'pending'::text) AND ((type)::text = 'messaging_sweep'::text));

CREATE INDEX messaging_sync_states_due_idx ON messaging_sync_states USING btree (status, next_sync_at);

CREATE INDEX oauth_account_selections_user_idx ON oauth_account_selections USING btree (user_id, expires_at);

CREATE INDEX oauth_account_selections_workspace_idx ON oauth_account_selections USING btree (workspace_id, platform);

CREATE INDEX oauth_grants_refresh_due_idx ON oauth_grants USING btree (access_token_expires_at, revoked_at);

CREATE INDEX oauth_grants_workspace_provider_idx ON oauth_grants USING btree (workspace_id, provider, revoked_at);

CREATE INDEX oidc_auth_requests_expiry_idx ON oidc_auth_requests USING btree (expires_at, consumed_at);

CREATE INDEX oidc_native_handoffs_expiry_idx ON oidc_native_handoffs USING btree (expires_at, consumed_at);

CREATE INDEX organization_invitations_email_idx ON organization_invitations USING btree (organization_id, email);

CREATE INDEX organization_invitations_org_status_idx ON organization_invitations USING btree (organization_id, accepted_at, revoked_at, expires_at);

CREATE INDEX organization_lifecycle_audit_events_org_idx ON organization_lifecycle_audit_events USING btree (organization_id, created_at DESC, id DESC);

CREATE INDEX organization_members_user_idx ON organization_members USING btree (user_id);

CREATE INDEX organization_ownership_audit_org_created_idx ON organization_ownership_audit_events USING btree (organization_id, created_at DESC, id DESC);

CREATE INDEX organization_ownership_audit_transfer_idx ON organization_ownership_audit_events USING btree (transfer_id, created_at DESC, id DESC);

CREATE INDEX organization_ownership_transfers_nominee_idx ON organization_ownership_transfers USING btree (nominee_user_id, status, expires_at);

CREATE UNIQUE INDEX organization_ownership_transfers_pending_idx ON organization_ownership_transfers USING btree (organization_id) WHERE (status = 'pending'::text);

CREATE UNIQUE INDEX organization_theme_assets_native_key_idx ON organization_theme_assets USING btree (native_object_key) WHERE (native_object_key <> ''::text);

CREATE INDEX organization_theme_assets_page_idx ON organization_theme_assets USING btree (organization_id, created_at DESC, id);

CREATE INDEX organization_theme_draft_assets_asset_idx ON organization_theme_draft_assets USING btree (asset_id);

CREATE INDEX organization_theme_revisions_catalog_idx ON organization_theme_revisions USING btree (organization_id, lower(name), published_at, theme_id);

CREATE INDEX organization_theme_revisions_org_idx ON organization_theme_revisions USING btree (organization_id, theme_id, revision DESC);

CREATE INDEX organization_themes_org_updated_idx ON organization_themes USING btree (organization_id, updated_at DESC);

CREATE INDEX password_reset_tokens_expires_idx ON password_reset_tokens USING btree (expires_at);

CREATE INDEX password_reset_tokens_user_created_idx ON password_reset_tokens USING btree (user_id, created_at DESC);

CREATE INDEX post_import_states_platform_budget_idx ON post_import_states USING btree (platform, read_budget_start);

CREATE INDEX project_assets_project_status_idx ON project_assets USING btree (project_id, required, status);

CREATE INDEX project_assets_workspace_sha_idx ON project_assets USING btree (workspace_id, sha256);

CREATE INDEX provider_account_bindings_installation_idx ON provider_account_bindings USING btree (installation_id, workspace_id);

CREATE UNIQUE INDEX provider_approval_reviews_certification_owner_idx ON provider_approval_reviews USING btree (id, provider, app_fingerprint, provider_environment, instance_fingerprint, approval_state, approval_tier);

CREATE INDEX provider_approval_reviews_subject_idx ON provider_approval_reviews USING btree (provider, app_fingerprint, provider_environment, instance_fingerprint, reviewed_at, created_at);

CREATE INDEX provider_apps_active_provider_idx ON provider_apps USING btree (is_active, provider);

CREATE UNIQUE INDEX provider_apps_provider_instance_idx ON provider_apps USING btree (provider, instance_url, (
CASE
    WHEN (((provider)::text = 'instagram'::text) AND ((connection_mode)::text = 'instagram_login'::text)) THEN 'instagram_login'::text
    ELSE ''::text
END));

CREATE INDEX provider_certification_checks_run_idx ON provider_certification_checks USING btree (certification_run_id, kind);

CREATE INDEX provider_certification_runs_approval_idx ON provider_certification_runs USING btree (approval_review_id);

CREATE INDEX provider_certification_runs_contract_idx ON provider_certification_runs USING btree (contract_digest, expires_at);

CREATE INDEX provider_certification_runs_live_account_idx ON provider_certification_runs USING btree (provider, app_fingerprint, deployment_environment, provider_environment, instance_fingerprint, account_kind, output_profile, operation, policy_mode, evidence_kind, account_reference_hash, tested_at, created_at);

CREATE INDEX provider_certification_runs_subject_idx ON provider_certification_runs USING btree (provider, app_fingerprint, deployment_environment, provider_environment, instance_fingerprint, account_kind, output_profile, operation, policy_mode, evidence_kind, tested_at, created_at);

CREATE INDEX provider_deliveries_publication_state_idx ON provider_deliveries USING btree (publication_id, state, updated_at);

CREATE INDEX provider_deliveries_reconcile_idx ON provider_deliveries USING btree (state, next_reconciliation_at);

CREATE INDEX provider_inbox_receipts_account_idx ON provider_inbox_receipts USING btree (account_id);

CREATE INDEX provider_inbox_receipts_grant_idx ON provider_inbox_receipts USING btree (oauth_grant_id);

CREATE INDEX provider_inbox_receipts_pending_idx ON provider_inbox_receipts USING btree (next_attempt_at, lease_until, created_at) WHERE (processed_at IS NULL);

CREATE INDEX provider_inbox_receipts_processed_idx ON provider_inbox_receipts USING btree (processed_at) WHERE (processed_at IS NOT NULL);

CREATE INDEX provider_installations_provider_idx ON provider_installations USING btree (provider_id, status);

CREATE INDEX provider_runtime_control_events_match_idx ON provider_runtime_control_events USING btree (provider, starts_at, created_at, app_fingerprint, deployment_environment, provider_environment, operation);

CREATE INDEX provider_usage_events_occurred_idx ON provider_usage_events USING btree (occurred_at, id);

CREATE INDEX provider_usage_events_workspace_period_idx ON provider_usage_events USING btree (workspace_id, provider, occurred_at);

CREATE INDEX provider_usage_period_counters_period_idx ON provider_usage_period_counters USING btree (period_start, provider);

CREATE INDEX provider_usage_period_counters_workspace_period_idx ON provider_usage_period_counters USING btree (workspace_id, period_start, provider);

CREATE INDEX provider_usage_reservations_workspace_period_idx ON provider_usage_reservations USING btree (workspace_id, provider, occurred_at);

CREATE UNIQUE INDEX provider_write_attempts_active_operation_idx ON provider_write_attempts USING btree (operation_id) WHERE (status = ANY (ARRAY['prepared'::text, 'sending'::text]));

CREATE INDEX provider_write_attempts_authorization_idx ON provider_write_attempts USING btree (authorization_id, created_at);

CREATE INDEX provider_write_attempts_job_idx ON provider_write_attempts USING btree (job_id, status);

CREATE INDEX provider_write_attempts_legacy_scope_scan_idx ON provider_write_attempts USING btree (status, id);

CREATE INDEX provider_write_attempts_publication_target_idx ON provider_write_attempts USING btree (publication_id, rendition_id, status, operation, id);

CREATE INDEX provider_write_attempts_reconcile_idx ON provider_write_attempts USING btree (status, retry_safety, reconcile_after);

CREATE INDEX provider_write_attempts_subject_idx ON provider_write_attempts USING btree (workspace_id, social_account_id, operation, created_at);

CREATE INDEX publication_aliases_publication_idx ON publication_aliases USING btree (publication_id, segment_id);

CREATE INDEX publication_assets_media_idx ON publication_assets USING btree (media_id);

CREATE INDEX publication_authorizations_batch_idx ON publication_authorizations USING btree (batch_id, rendition_id);

CREATE INDEX publication_authorizations_job_idx ON publication_authorizations USING btree (job_id);

CREATE UNIQUE INDEX publication_authorizations_provider_write_owner_idx ON publication_authorizations USING btree (id, workspace_id, publication_id, rendition_id, social_account_id, target_key);

CREATE INDEX publication_authorizations_publication_idx ON publication_authorizations USING btree (publication_id, confirmed_at);

CREATE INDEX publication_build_assets_media_idx ON publication_build_assets USING btree (media_id, build_id);

CREATE INDEX publication_builds_state_idx ON publication_builds USING btree (state, updated_at);

CREATE INDEX publication_builds_workspace_idx ON publication_builds USING btree (workspace_id, created_at DESC);

CREATE UNIQUE INDEX publication_lifecycle_events_idempotency_idx ON publication_lifecycle_events USING btree (idempotency_key) WHERE ((idempotency_key)::text <> ''::text);

CREATE INDEX publication_lifecycle_events_publication_idx ON publication_lifecycle_events USING btree (publication_id, created_at DESC);

CREATE INDEX publication_lifecycle_events_workspace_idx ON publication_lifecycle_events USING btree (workspace_id, created_at DESC);

CREATE INDEX publication_reviews_reviewer ON publication_reviews USING btree (workspace_id, reviewer_id, created_at);

CREATE INDEX publication_segment_media_media_idx ON publication_segment_media USING btree (media_id);

CREATE UNIQUE INDEX publication_segments_position_idx ON publication_segments USING btree (publication_id, "position");

CREATE INDEX publications_created_by_idx ON publications USING btree (created_by);

CREATE UNIQUE INDEX publications_id_workspace_unique ON publications USING btree (id, workspace_id);

CREATE UNIQUE INDEX publications_media_delivery_owner_idx ON publications USING btree (id, workspace_id);

CREATE INDEX publications_profile_status_idx ON publications USING btree (workspace_id, content_profile, status);

CREATE UNIQUE INDEX publications_provider_write_owner_idx ON publications USING btree (id, workspace_id);

CREATE INDEX publications_workspace_calendar_idx ON publications USING btree (workspace_id, (
CASE
    WHEN ((status)::text = 'published'::text) THEN COALESCE(actual_run_at, scheduled_at, updated_at, created_at)
    ELSE scheduled_at
END), id) WHERE ((status)::text = ANY ((ARRAY['scheduled'::character varying, 'publishing'::character varying, 'published'::character varying])::text[]));

CREATE INDEX publications_workspace_status_idx ON publications USING btree (workspace_id, status);

CREATE INDEX reauth_grants_active_idx ON reauth_grants USING btree (user_id, session_id, action, expires_at);

CREATE INDEX rendition_media_deliveries_account_status_idx ON rendition_media_deliveries USING btree (social_account_id, status);

CREATE INDEX rendition_media_deliveries_media_idx ON rendition_media_deliveries USING btree (media_id);

CREATE INDEX rendition_media_deliveries_publication_idx ON rendition_media_deliveries USING btree (publication_id);

CREATE UNIQUE INDEX rendition_media_deliveries_relation_owner_idx ON rendition_media_deliveries USING btree (rendition_id, media_id, workspace_id);

CREATE INDEX rendition_media_deliveries_retry_idx ON rendition_media_deliveries USING btree (status, retry_classification, updated_at);

CREATE INDEX rendition_media_delivery_relations_media_idx ON rendition_media_delivery_relations USING btree (related_media_id, workspace_id);

CREATE INDEX rendition_media_media_idx ON rendition_media USING btree (media_id);

CREATE INDEX rendition_segment_media_media_idx ON rendition_segment_media USING btree (media_id);

CREATE UNIQUE INDEX rendition_segments_position_idx ON rendition_segments USING btree (rendition_id, "position");

CREATE INDEX renditions_account_status_idx ON renditions USING btree (social_account_id, status);

CREATE INDEX renditions_account_target_status_idx ON renditions USING btree (social_account_id, target_key, status);

CREATE UNIQUE INDEX renditions_delivery_owner_idx ON renditions USING btree (id, publication_id, social_account_id, target_key);

CREATE UNIQUE INDEX renditions_media_delivery_owner_idx ON renditions USING btree (id, publication_id, social_account_id, platform);

CREATE UNIQUE INDEX renditions_provider_write_owner_idx ON renditions USING btree (id, publication_id, social_account_id, platform);

CREATE UNIQUE INDEX renditions_publication_account_target_idx ON renditions USING btree (publication_id, social_account_id, target_key);

CREATE INDEX renditions_publication_status_idx ON renditions USING btree (publication_id, status);

CREATE UNIQUE INDEX repost_account_grants_active_unique_idx ON repost_account_grants USING btree (source_workspace_id, target_account_id) WHERE (revoked_at IS NULL);

CREATE INDEX repost_account_grants_target_workspace_idx ON repost_account_grants USING btree (target_workspace_id, revoked_at);

CREATE INDEX repost_executions_due_idx ON repost_executions USING btree (status, next_check_at);

CREATE INDEX repost_executions_workspace_idx ON repost_executions USING btree (workspace_id, created_at);

CREATE INDEX repost_policies_workspace_idx ON repost_policies USING btree (workspace_id, enabled);

CREATE INDEX repost_policy_accounts_account_idx ON repost_policy_accounts USING btree (social_account_id, role);

CREATE UNIQUE INDEX repost_sweep_pending_unique_idx ON jobs USING btree (type) WHERE (((status)::text = 'pending'::text) AND ((type)::text = 'repost_sweep'::text));

CREATE INDEX repurpose_suggestions_actor_active ON repurpose_suggestions USING btree (user_id, state);

CREATE INDEX screenshot_template_designs_workspace_updated_idx ON screenshot_template_designs USING btree (workspace_id, updated_at);

CREATE INDEX screenshot_template_media_references_media_idx ON screenshot_template_media_references USING btree (media_id);

CREATE INDEX screenshot_template_recipe_media_references_media_idx ON screenshot_template_recipe_media_references USING btree (media_id);

CREATE INDEX session_identity_assurances_upstream_sid_idx ON session_identity_assurances USING btree (provider_id, upstream_sid);

CREATE INDEX session_identity_assurances_user_provider_idx ON session_identity_assurances USING btree (user_id, provider_id, expires_at);

CREATE UNIQUE INDEX social_accounts_connector_binding_owner_idx ON social_accounts USING btree (id, workspace_id);

CREATE UNIQUE INDEX social_accounts_media_delivery_owner_idx ON social_accounts USING btree (id, workspace_id, platform);

CREATE INDEX social_accounts_oauth_grant_idx ON social_accounts USING btree (oauth_grant_id);

CREATE UNIQUE INDEX social_accounts_provider_write_owner_idx ON social_accounts USING btree (id, workspace_id, platform);

CREATE UNIQUE INDEX social_accounts_workspace_slug_active_idx ON social_accounts USING btree (workspace_id, slug) WHERE ((is_active = true) AND ((slug)::text <> ''::text));

CREATE INDEX social_set_accounts_account_idx ON social_set_accounts USING btree (social_account_id);

CREATE UNIQUE INDEX social_sets_workspace_default_idx ON social_sets USING btree (workspace_id) WHERE (is_default = true);

CREATE UNIQUE INDEX social_sets_workspace_name_idx ON social_sets USING btree (workspace_id, name);

CREATE INDEX stock_search_cache_expiry_idx ON stock_search_cache USING btree (expires_at);

CREATE INDEX telegram_connections_workspace_idx ON telegram_connections USING btree (workspace_id, created_at);

CREATE INDEX telegram_publish_receipts_rendition_idx ON telegram_publish_receipts USING btree (rendition_id, message_index);

CREATE INDEX usage_counters_metric_period_idx ON usage_counters USING btree (metric, period_start);

CREATE INDEX usage_counters_workspace_period_idx ON usage_counters USING btree (workspace_id, period_start);

CREATE INDEX user_identities_user_idx ON user_identities USING btree (user_id);

CREATE INDEX user_impersonation_grants_admin_created_idx ON user_impersonation_grants USING btree (admin_user_id, created_at);

CREATE INDEX user_impersonation_grants_expiry_idx ON user_impersonation_grants USING btree (expires_at) WHERE (used_at IS NULL);

CREATE INDEX user_impersonation_grants_target_created_idx ON user_impersonation_grants USING btree (target_user_id, created_at);

CREATE UNIQUE INDEX user_mfa_recovery_codes_active_hash_idx ON user_mfa_recovery_codes USING btree (user_id, code_hash) WHERE (used_at IS NULL);

CREATE INDEX user_mfa_recovery_codes_user_idx ON user_mfa_recovery_codes USING btree (user_id, created_at);

CREATE UNIQUE INDEX user_notification_digest_items_dedup_idx ON user_notification_digest_items USING btree (user_id, dedup_key) WHERE (dedup_key <> ''::text);

CREATE INDEX user_notification_digest_items_window_idx ON user_notification_digest_items USING btree (user_id, delivery_window_at, delivery_id, delivered_at);

CREATE UNIQUE INDEX user_notification_mutes_account_idx ON user_notification_mutes USING btree (user_id) WHERE (scope = 'account'::text);

CREATE INDEX user_notification_mutes_active_idx ON user_notification_mutes USING btree (user_id, workspace_id, ends_at) WHERE (ended_at IS NULL);

CREATE UNIQUE INDEX user_notification_mutes_scope_idx ON user_notification_mutes USING btree (user_id, scope, workspace_id);

CREATE UNIQUE INDEX user_notifications_dedup_idx ON user_notifications USING btree (user_id, dedup_key) WHERE (dedup_key <> ''::text);

CREATE INDEX user_notifications_unread_idx ON user_notifications USING btree (user_id, read_at, created_at);

CREATE INDEX user_notifications_user_created_idx ON user_notifications USING btree (user_id, created_at);

CREATE INDEX user_sessions_active_idx ON user_sessions USING btree (user_id, expires_at) WHERE (revoked_at IS NULL);

CREATE INDEX user_sessions_user_id_idx ON user_sessions USING btree (user_id);

CREATE INDEX video_project_checkpoints_project_idx ON video_project_checkpoints USING btree (project_id, deleted_at, created_at);

CREATE INDEX video_project_revisions_retention_idx ON video_project_revisions USING btree (project_id, expires_at);

CREATE INDEX video_projects_workspace_updated_idx ON video_projects USING btree (workspace_id, trashed_at, updated_at);

CREATE INDEX voice_profile_assignments_workspace_idx ON voice_profile_account_assignments USING btree (workspace_id, voice_profile_id);

CREATE UNIQUE INDEX voice_profiles_one_default_idx ON voice_profiles USING btree (workspace_id) WHERE (is_default = true);

CREATE INDEX voice_profiles_workspace_idx ON voice_profiles USING btree (workspace_id, updated_at DESC);

CREATE INDEX workflow_ai_usage_workspace ON workflow_ai_usage USING btree (workspace_id, created_at);

CREATE INDEX workflow_connections_workspace ON workflow_connections USING btree (workspace_id);

CREATE INDEX workflow_runs_wake ON workflow_runs USING btree (state, wake_at);

CREATE INDEX workflow_runs_workflow ON workflow_runs USING btree (workflow_id, created_at);

CREATE INDEX workflow_runs_workspace ON workflow_runs USING btree (workspace_id, created_at);

CREATE INDEX workflows_workspace ON workflows USING btree (workspace_id, updated_at);

CREATE INDEX workspace_access_audit_subject_idx ON workspace_access_audit_events USING btree (workspace_id, subject_user_id, created_at DESC);

CREATE INDEX workspace_access_audit_workspace_created_idx ON workspace_access_audit_events USING btree (workspace_id, created_at DESC, id DESC);

CREATE INDEX workspace_invitation_delivery_events_invitation_idx ON workspace_invitation_delivery_events USING btree (invitation_id, occurred_at DESC);

CREATE INDEX workspace_invitation_resends_limit_idx ON workspace_invitation_resends USING btree (invitation_id, actor_user_id, resent_at);

CREATE INDEX workspace_invitations_email_idx ON workspace_invitations USING btree (workspace_id, email);

CREATE INDEX workspace_invitations_workspace_status_idx ON workspace_invitations USING btree (workspace_id, accepted_at, revoked_at, expires_at);

CREATE INDEX workspace_lifecycle_audit_org_created_idx ON workspace_lifecycle_audit_events USING btree (organization_id, created_at DESC, id DESC);

CREATE INDEX workspace_lifecycle_audit_workspace_created_idx ON workspace_lifecycle_audit_events USING btree (workspace_id, created_at DESC, id DESC);

CREATE INDEX workspace_members_user_status_idx ON workspace_members USING btree (user_id, status, workspace_id);

CREATE INDEX workspace_members_workspace_status_idx ON workspace_members USING btree (workspace_id, status, role);

CREATE INDEX workspace_theme_assignments_org_ref_idx ON workspace_theme_assignments USING btree (organization_id, reference_kind, reference_id, reference_version);

CREATE INDEX x_engagement_read_budgets_window_idx ON x_engagement_read_budgets USING btree (window_start, attempts_used);

CREATE INDEX x_messaging_auth_requests_account_idx ON x_messaging_auth_requests USING btree (social_account_id);

CREATE INDEX x_messaging_auth_requests_expiry_idx ON x_messaging_auth_requests USING btree (expires_at);

CREATE INDEX x_messaging_auth_requests_user_idx ON x_messaging_auth_requests USING btree (user_id);

CREATE INDEX x_messaging_auth_requests_workspace_idx ON x_messaging_auth_requests USING btree (workspace_id);

CREATE INDEX x_messaging_grants_workspace_idx ON x_messaging_grants USING btree (workspace_id);

CREATE INDEX x_messaging_receipts_account_idx ON x_messaging_receipts USING btree (social_account_id);

CREATE INDEX x_messaging_receipts_pending_idx ON x_messaging_receipts USING btree (processed, attempts, next_attempt_at, created_at);

CREATE INDEX x_messaging_receipts_subscription_idx ON x_messaging_receipts USING btree (subscription_id);

CREATE INDEX x_messaging_subscriptions_account_idx ON x_messaging_subscriptions USING btree (social_account_id, state);

CREATE UNIQUE INDEX x_messaging_subscriptions_live_idx ON x_messaging_subscriptions USING btree (remote_user_id, event_type) WHERE (state <> 'stopped'::text);

CREATE INDEX x_messaging_subscriptions_workspace_idx ON x_messaging_subscriptions USING btree (workspace_id);

CREATE TRIGGER jobs_active_publication_scope_bind BEFORE INSERT OR UPDATE OF type, status, scope_id, payload ON jobs FOR EACH ROW EXECUTE FUNCTION openpost_bind_active_publication_job_scope();

CREATE TRIGGER provider_approval_reviews_append_only_delete BEFORE DELETE ON provider_approval_reviews FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_approval_reviews_append_only_update BEFORE UPDATE ON provider_approval_reviews FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_certification_checks_append_only_delete BEFORE DELETE ON provider_certification_checks FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_certification_checks_append_only_update BEFORE UPDATE ON provider_certification_checks FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_certification_runs_append_only_delete BEFORE DELETE ON provider_certification_runs FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_certification_runs_append_only_update BEFORE UPDATE ON provider_certification_runs FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_runtime_control_events_append_only_delete BEFORE DELETE ON provider_runtime_control_events FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER provider_runtime_control_events_append_only_update BEFORE UPDATE ON provider_runtime_control_events FOR EACH ROW EXECUTE FUNCTION openpost_prevent_provider_readiness_mutation();

CREATE TRIGGER publication_authorizations_immutable BEFORE UPDATE ON publication_authorizations FOR EACH ROW EXECUTE FUNCTION openpost_prevent_publication_authorization_update();

ALTER TABLE ONLY analytics_account_snapshots
    ADD CONSTRAINT analytics_account_snapshots_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY analytics_rendition_snapshots
    ADD CONSTRAINT analytics_rendition_snapshots_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE;

ALTER TABLE ONLY analytics_rendition_snapshots
    ADD CONSTRAINT analytics_rendition_snapshots_rendition_id_fkey FOREIGN KEY (rendition_id) REFERENCES renditions(id) ON DELETE CASCADE;

ALTER TABLE ONLY analytics_rendition_snapshots
    ADD CONSTRAINT analytics_rendition_snapshots_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY analytics_sync_states
    ADD CONSTRAINT analytics_sync_states_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY app_branding_profiles
    ADD CONSTRAINT app_branding_profiles_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY app_branding_profiles
    ADD CONSTRAINT app_branding_profiles_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY billing_checkout_attempts
    ADD CONSTRAINT billing_checkout_attempts_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY billing_checkout_attempts
    ADD CONSTRAINT billing_checkout_attempts_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY billing_checkout_attempts
    ADD CONSTRAINT billing_checkout_attempts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL;

ALTER TABLE ONLY billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY billing_subscriptions
    ADD CONSTRAINT billing_subscriptions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL;

ALTER TABLE ONLY bot_connection_nonces
    ADD CONSTRAINT bot_connection_nonces_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY bot_connection_nonces
    ADD CONSTRAINT bot_connection_nonces_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY bot_ingress_events
    ADD CONSTRAINT bot_ingress_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY conversations
    ADD CONSTRAINT conversations_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY design_revision_media_index_state
    ADD CONSTRAINT design_revision_media_index_state_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES design_revisions(id) ON DELETE CASCADE;

ALTER TABLE ONLY design_revision_media_references
    ADD CONSTRAINT design_revision_media_references_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY design_revision_media_references
    ADD CONSTRAINT design_revision_media_references_revision_id_fkey FOREIGN KEY (revision_id) REFERENCES design_revisions(id) ON DELETE CASCADE;

ALTER TABLE ONLY direct_messages
    ADD CONSTRAINT direct_messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_agent_requests
    ADD CONSTRAINT editor_agent_requests_caller_user_id_fkey FOREIGN KEY (caller_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_agent_requests
    ADD CONSTRAINT editor_agent_requests_session_id_fkey FOREIGN KEY (session_id) REFERENCES editor_agent_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_agent_requests
    ADD CONSTRAINT editor_agent_requests_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_agent_sessions
    ADD CONSTRAINT editor_agent_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_agent_sessions
    ADD CONSTRAINT editor_agent_sessions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_ai_calls
    ADD CONSTRAINT editor_ai_calls_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_ai_calls
    ADD CONSTRAINT editor_ai_calls_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_learning_settings
    ADD CONSTRAINT editor_learning_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_learning_settings
    ADD CONSTRAINT editor_learning_settings_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_library_choices
    ADD CONSTRAINT editor_library_choices_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_library_choices
    ADD CONSTRAINT editor_library_choices_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_library_favorites
    ADD CONSTRAINT editor_library_favorites_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_library_favorites
    ADD CONSTRAINT editor_library_favorites_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_preferences
    ADD CONSTRAINT editor_preferences_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY editor_styles
    ADD CONSTRAINT editor_styles_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY email_change_challenges
    ADD CONSTRAINT email_change_challenges_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_account_sync_states
    ADD CONSTRAINT engagement_account_sync_states_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_account_sync_states
    ADD CONSTRAINT engagement_account_sync_states_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_automation_optouts
    ADD CONSTRAINT engagement_automation_optouts_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_item_id_fkey FOREIGN KEY (item_id) REFERENCES engagement_items(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);

ALTER TABLE ONLY engagement_automation_replies
    ADD CONSTRAINT engagement_automation_replies_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_items
    ADD CONSTRAINT engagement_items_rendition_id_fkey FOREIGN KEY (rendition_id) REFERENCES renditions(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_items
    ADD CONSTRAINT engagement_items_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_operations
    ADD CONSTRAINT engagement_operations_item_id_fkey FOREIGN KEY (item_id) REFERENCES engagement_items(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_operations
    ADD CONSTRAINT engagement_operations_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_operations
    ADD CONSTRAINT engagement_operations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_review_operations
    ADD CONSTRAINT engagement_review_operations_item_id_fkey FOREIGN KEY (item_id) REFERENCES engagement_items(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_sync_states
    ADD CONSTRAINT engagement_sync_states_rendition_id_fkey FOREIGN KEY (rendition_id) REFERENCES renditions(id) ON DELETE CASCADE;

ALTER TABLE ONLY engagement_sync_states
    ADD CONSTRAINT engagement_sync_states_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_account_grants
    ADD CONSTRAINT external_app_account_grants_installation_id_workspace_id_fkey FOREIGN KEY (installation_id, workspace_id) REFERENCES external_app_workspace_grants(installation_id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_account_grants
    ADD CONSTRAINT external_app_account_grants_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_installations
    ADD CONSTRAINT external_app_installations_application_id_fkey FOREIGN KEY (application_id) REFERENCES external_applications(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_installations
    ADD CONSTRAINT external_app_installations_sponsor_user_id_fkey FOREIGN KEY (sponsor_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_workspace_grants
    ADD CONSTRAINT external_app_workspace_grants_installation_id_fkey FOREIGN KEY (installation_id) REFERENCES external_app_installations(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_app_workspace_grants
    ADD CONSTRAINT external_app_workspace_grants_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_applications
    ADD CONSTRAINT external_applications_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY external_oauth_codes
    ADD CONSTRAINT external_oauth_codes_installation_id_fkey FOREIGN KEY (installation_id) REFERENCES external_app_installations(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_refresh_tokens
    ADD CONSTRAINT external_refresh_tokens_installation_id_fkey FOREIGN KEY (installation_id) REFERENCES external_app_installations(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_webhook_deliveries
    ADD CONSTRAINT external_webhook_deliveries_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES external_webhook_subscriptions(id) ON DELETE CASCADE;

ALTER TABLE ONLY external_webhook_subscriptions
    ADD CONSTRAINT external_webhook_subscription_installation_id_workspace_id_fkey FOREIGN KEY (installation_id, workspace_id) REFERENCES external_app_workspace_grants(installation_id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY feedback_rate_limit_windows
    ADD CONSTRAINT feedback_rate_limit_windows_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY growth_recommendations
    ADD CONSTRAINT growth_recommendations_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY growth_recommendations
    ADD CONSTRAINT growth_recommendations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY growth_sync_states
    ADD CONSTRAINT growth_sync_states_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY growth_sync_states
    ADD CONSTRAINT growth_sync_states_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY identity_audit_events
    ADD CONSTRAINT identity_audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY identity_audit_events
    ADD CONSTRAINT identity_audit_events_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY identity_audit_events
    ADD CONSTRAINT identity_audit_events_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE SET NULL;

ALTER TABLE ONLY identity_audit_events
    ADD CONSTRAINT identity_audit_events_subject_user_id_fkey FOREIGN KEY (subject_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY identity_provider_domains
    ADD CONSTRAINT identity_provider_domains_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY identity_provider_domains
    ADD CONSTRAINT identity_provider_domains_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY identity_provider_domains
    ADD CONSTRAINT identity_provider_domains_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY identity_providers
    ADD CONSTRAINT identity_providers_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY identity_providers
    ADD CONSTRAINT identity_providers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY image_editor_effect_presets
    ADD CONSTRAINT image_editor_effect_presets_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_result_media_id_fkey FOREIGN KEY (result_media_id) REFERENCES media_attachments(id) ON DELETE SET NULL;

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_source_media_id_fkey FOREIGN KEY (source_media_id) REFERENCES media_attachments(id) ON DELETE SET NULL;

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY image_generation_runs
    ADD CONSTRAINT image_generation_runs_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY inbox_activity
    ADD CONSTRAINT inbox_activity_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY inbox_activity
    ADD CONSTRAINT inbox_activity_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY inbox_changes
    ADD CONSTRAINT inbox_changes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY inbox_heads
    ADD CONSTRAINT inbox_heads_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY mcp_media_upload_tickets
    ADD CONSTRAINT mcp_media_upload_tickets_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY mcp_media_upload_tickets
    ADD CONSTRAINT mcp_media_upload_tickets_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY media_generation_recipes
    ADD CONSTRAINT media_generation_recipes_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY media_generation_recipes
    ADD CONSTRAINT media_generation_recipes_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE CASCADE;

ALTER TABLE ONLY media_generation_recipes
    ADD CONSTRAINT media_generation_recipes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY media_provenance
    ADD CONSTRAINT media_provenance_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_event_checkpoints
    ADD CONSTRAINT message_event_checkpoints_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_history_checkpoints
    ADD CONSTRAINT message_history_checkpoints_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_operations
    ADD CONSTRAINT message_operations_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_operations
    ADD CONSTRAINT message_operations_message_id_fkey FOREIGN KEY (message_id) REFERENCES direct_messages(id);

ALTER TABLE ONLY message_operations
    ADD CONSTRAINT message_operations_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_operations
    ADD CONSTRAINT message_operations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY message_reactions
    ADD CONSTRAINT message_reactions_message_id_fkey FOREIGN KEY (message_id) REFERENCES direct_messages(id) ON DELETE CASCADE;

ALTER TABLE ONLY messaging_sync_states
    ADD CONSTRAINT messaging_sync_states_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY monthly_usage_reservations
    ADD CONSTRAINT monthly_usage_reservations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY oauth_grants
    ADD CONSTRAINT oauth_grants_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_session_id_fkey FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_auth_requests
    ADD CONSTRAINT oidc_auth_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_logout_events
    ADD CONSTRAINT oidc_logout_events_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_native_handoffs
    ADD CONSTRAINT oidc_native_handoffs_session_id_fkey FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY oidc_native_handoffs
    ADD CONSTRAINT oidc_native_handoffs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_lifecycle_audit_events
    ADD CONSTRAINT organization_lifecycle_audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY organization_ownership_audit_events
    ADD CONSTRAINT organization_ownership_audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY organization_ownership_audit_events
    ADD CONSTRAINT organization_ownership_audit_events_nominee_user_id_fkey FOREIGN KEY (nominee_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY organization_ownership_audit_events
    ADD CONSTRAINT organization_ownership_audit_events_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_ownership_transfers
    ADD CONSTRAINT organization_ownership_transfers_nominee_user_id_fkey FOREIGN KEY (nominee_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_ownership_transfers
    ADD CONSTRAINT organization_ownership_transfers_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_ownership_transfers
    ADD CONSTRAINT organization_ownership_transfers_prior_owner_user_id_fkey FOREIGN KEY (prior_owner_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_sso_policies
    ADD CONSTRAINT organization_sso_policies_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_sso_policies
    ADD CONSTRAINT organization_sso_policies_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY organization_theme_assets
    ADD CONSTRAINT organization_theme_assets_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_theme_draft_assets
    ADD CONSTRAINT organization_theme_draft_assets_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES organization_theme_assets(id) ON DELETE RESTRICT;

ALTER TABLE ONLY organization_theme_draft_assets
    ADD CONSTRAINT organization_theme_draft_assets_theme_id_fkey FOREIGN KEY (theme_id) REFERENCES organization_theme_drafts(theme_id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_theme_drafts
    ADD CONSTRAINT organization_theme_drafts_theme_id_organization_id_fkey FOREIGN KEY (theme_id, organization_id) REFERENCES organization_themes(id, organization_id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_theme_revision_assets
    ADD CONSTRAINT organization_theme_revision_assets_asset_id_fkey FOREIGN KEY (asset_id) REFERENCES organization_theme_assets(id) ON DELETE RESTRICT;

ALTER TABLE ONLY organization_theme_revision_assets
    ADD CONSTRAINT organization_theme_revision_assets_theme_id_revision_fkey FOREIGN KEY (theme_id, revision) REFERENCES organization_theme_revisions(theme_id, revision) ON DELETE CASCADE;

ALTER TABLE ONLY organization_theme_revisions
    ADD CONSTRAINT organization_theme_revisions_theme_id_organization_id_fkey FOREIGN KEY (theme_id, organization_id) REFERENCES organization_themes(id, organization_id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_theme_settings
    ADD CONSTRAINT organization_theme_settings_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY organization_themes
    ADD CONSTRAINT organization_themes_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE SET NULL;

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_project_id_fkey FOREIGN KEY (project_id) REFERENCES video_projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_uploaded_by_user_id_fkey FOREIGN KEY (uploaded_by_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY project_assets
    ADD CONSTRAINT project_assets_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_certification_checks
    ADD CONSTRAINT provider_certification_checks_certification_run_id_fkey FOREIGN KEY (certification_run_id) REFERENCES provider_certification_runs(id);

ALTER TABLE ONLY provider_certification_runs
    ADD CONSTRAINT provider_certification_runs_approval_review_id_provider_ap_fkey FOREIGN KEY (approval_review_id, provider, app_fingerprint, provider_environment, instance_fingerprint, approval_state_at_test, approval_tier_at_test) REFERENCES provider_approval_reviews(id, provider, app_fingerprint, provider_environment, instance_fingerprint, approval_state, approval_tier);

ALTER TABLE ONLY provider_conversation_tombstones
    ADD CONSTRAINT provider_conversation_tombstones_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbo_rendition_id_publication_id__fkey FOREIGN KEY (rendition_id, publication_id, social_account_id, target_key) REFERENCES renditions(id, publication_id, social_account_id, target_key) ON DELETE CASCADE;

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbox_current_attempt_id_fkey FOREIGN KEY (current_attempt_id) REFERENCES provider_write_attempts(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbox_publication_id_workspace_id_fkey FOREIGN KEY (publication_id, workspace_id) REFERENCES publications(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_deliveries
    ADD CONSTRAINT provider_deliveries_with_inbox_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_inbox_receipts
    ADD CONSTRAINT provider_inbox_receipts_account_id_fkey FOREIGN KEY (account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_inbox_receipts
    ADD CONSTRAINT provider_inbox_receipts_oauth_grant_id_fkey FOREIGN KEY (oauth_grant_id) REFERENCES oauth_grants(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_inbox_transport_leases
    ADD CONSTRAINT provider_inbox_transport_leases_account_id_fkey FOREIGN KEY (account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_message_tombstones
    ADD CONSTRAINT provider_message_tombstones_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_usage_events
    ADD CONSTRAINT provider_usage_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_usage_period_counters
    ADD CONSTRAINT provider_usage_period_counters_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_usage_reservations
    ADD CONSTRAINT provider_usage_reservations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_user_resolutions
    ADD CONSTRAINT provider_user_resolutions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_authorization_id_workspace_id_publ_fkey FOREIGN KEY (authorization_id, workspace_id, publication_id, rendition_id, social_account_id, target_key) REFERENCES publication_authorizations(id, workspace_id, publication_id, rendition_id, social_account_id, target_key) ON DELETE CASCADE;

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_publication_id_workspace_id_fkey FOREIGN KEY (publication_id, workspace_id) REFERENCES publications(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_rendition_id_publication_id_social_fkey FOREIGN KEY (rendition_id, publication_id, social_account_id, provider) REFERENCES renditions(id, publication_id, social_account_id, platform) ON DELETE CASCADE;

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_social_account_id_workspace_id_pro_fkey FOREIGN KEY (social_account_id, workspace_id, provider) REFERENCES social_accounts(id, workspace_id, platform) ON DELETE CASCADE;

ALTER TABLE ONLY provider_write_attempts
    ADD CONSTRAINT provider_write_attempts_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_authorizations
    ADD CONSTRAINT publication_authorizations_publication_id_workspace_id_fkey FOREIGN KEY (publication_id, workspace_id) REFERENCES publications(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_authorizations
    ADD CONSTRAINT publication_authorizations_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_build_assets
    ADD CONSTRAINT publication_build_assets_build_id_fkey FOREIGN KEY (build_id) REFERENCES publication_builds(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_build_assets
    ADD CONSTRAINT publication_build_assets_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_builds
    ADD CONSTRAINT publication_builds_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_reviews
    ADD CONSTRAINT publication_reviews_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE;

ALTER TABLE ONLY publication_reviews
    ADD CONSTRAINT publication_reviews_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY reauth_grants
    ADD CONSTRAINT reauth_grants_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY reauth_grants
    ADD CONSTRAINT reauth_grants_session_id_fkey FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY reauth_grants
    ADD CONSTRAINT reauth_grants_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_media_id_workspace_id_fkey FOREIGN KEY (media_id, workspace_id) REFERENCES media_attachments(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_publication_id_workspace_id_fkey FOREIGN KEY (publication_id, workspace_id) REFERENCES publications(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_rendition_id_media_id_fkey FOREIGN KEY (rendition_id, media_id) REFERENCES rendition_media(rendition_id, media_id) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_rendition_id_publication_id_soc_fkey FOREIGN KEY (rendition_id, publication_id, social_account_id, platform) REFERENCES renditions(id, publication_id, social_account_id, platform) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_deliveries
    ADD CONSTRAINT rendition_media_deliveries_social_account_id_workspace_id__fkey FOREIGN KEY (social_account_id, workspace_id, platform) REFERENCES social_accounts(id, workspace_id, platform) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_delivery_relations
    ADD CONSTRAINT rendition_media_delivery_rela_related_media_id_workspace_i_fkey FOREIGN KEY (related_media_id, workspace_id) REFERENCES media_attachments(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY rendition_media_delivery_relations
    ADD CONSTRAINT rendition_media_delivery_rela_rendition_id_delivery_media__fkey FOREIGN KEY (rendition_id, delivery_media_id, workspace_id) REFERENCES rendition_media_deliveries(rendition_id, media_id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_source_workspace_id_fkey FOREIGN KEY (source_workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_target_account_id_fkey FOREIGN KEY (target_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_account_grants
    ADD CONSTRAINT repost_account_grants_target_workspace_id_fkey FOREIGN KEY (target_workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_policy_id_fkey FOREIGN KEY (policy_id) REFERENCES repost_policies(id) ON DELETE SET NULL;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_publication_id_fkey FOREIGN KEY (publication_id) REFERENCES publications(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_rendition_id_fkey FOREIGN KEY (rendition_id) REFERENCES renditions(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_source_account_id_fkey FOREIGN KEY (source_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_target_account_id_fkey FOREIGN KEY (target_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_executions
    ADD CONSTRAINT repost_executions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_policies
    ADD CONSTRAINT repost_policies_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_policies
    ADD CONSTRAINT repost_policies_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_policies
    ADD CONSTRAINT repost_policies_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_policy_accounts
    ADD CONSTRAINT repost_policy_accounts_policy_id_fkey FOREIGN KEY (policy_id) REFERENCES repost_policies(id) ON DELETE CASCADE;

ALTER TABLE ONLY repost_policy_accounts
    ADD CONSTRAINT repost_policy_accounts_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY repurpose_suggestions
    ADD CONSTRAINT repurpose_suggestions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY repurpose_suggestions
    ADD CONSTRAINT repurpose_suggestions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY saved_mentions
    ADD CONSTRAINT saved_mentions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY screenshot_template_designs
    ADD CONSTRAINT screenshot_template_designs_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY screenshot_template_designs
    ADD CONSTRAINT screenshot_template_designs_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY screenshot_template_media_references
    ADD CONSTRAINT screenshot_template_media_references_design_id_fkey FOREIGN KEY (design_id) REFERENCES screenshot_template_designs(id) ON DELETE CASCADE;

ALTER TABLE ONLY screenshot_template_media_references
    ADD CONSTRAINT screenshot_template_media_references_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY screenshot_template_recipe_media_references
    ADD CONSTRAINT screenshot_template_recipe_media_reference_export_media_id_fkey FOREIGN KEY (export_media_id) REFERENCES media_generation_recipes(media_id) ON DELETE CASCADE;

ALTER TABLE ONLY screenshot_template_recipe_media_references
    ADD CONSTRAINT screenshot_template_recipe_media_references_media_id_fkey FOREIGN KEY (media_id) REFERENCES media_attachments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY session_identity_assurances
    ADD CONSTRAINT session_identity_assurances_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY session_identity_assurances
    ADD CONSTRAINT session_identity_assurances_session_id_fkey FOREIGN KEY (session_id) REFERENCES user_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY session_identity_assurances
    ADD CONSTRAINT session_identity_assurances_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY telegram_connections
    ADD CONSTRAINT telegram_connections_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY telegram_connections
    ADD CONSTRAINT telegram_connections_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY telegram_publish_receipts
    ADD CONSTRAINT telegram_publish_receipts_rendition_id_fkey FOREIGN KEY (rendition_id) REFERENCES renditions(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_provider_id_fkey FOREIGN KEY (provider_id) REFERENCES identity_providers(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_identities
    ADD CONSTRAINT user_identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_impersonation_grant_organizations
    ADD CONSTRAINT user_impersonation_grant_organizations_grant_id_fkey FOREIGN KEY (grant_id) REFERENCES user_impersonation_grants(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_impersonation_grant_organizations
    ADD CONSTRAINT user_impersonation_grant_organizations_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_mfa_recovery_codes
    ADD CONSTRAINT user_mfa_recovery_codes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_notification_digest_items
    ADD CONSTRAINT user_notification_digest_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_notification_mutes
    ADD CONSTRAINT user_notification_mutes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_notification_mutes
    ADD CONSTRAINT user_notification_mutes_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_notification_preferences
    ADD CONSTRAINT user_notification_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_notifications
    ADD CONSTRAINT user_notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_workspace_queue_reminders
    ADD CONSTRAINT user_workspace_queue_reminders_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY user_workspace_queue_reminders
    ADD CONSTRAINT user_workspace_queue_reminders_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY video_project_checkpoints
    ADD CONSTRAINT video_project_checkpoints_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY video_project_checkpoints
    ADD CONSTRAINT video_project_checkpoints_project_id_fkey FOREIGN KEY (project_id) REFERENCES video_projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY video_project_conflicts
    ADD CONSTRAINT video_project_conflicts_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY video_project_conflicts
    ADD CONSTRAINT video_project_conflicts_project_id_fkey FOREIGN KEY (project_id) REFERENCES video_projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY video_project_mutations
    ADD CONSTRAINT video_project_mutations_project_id_fkey FOREIGN KEY (project_id) REFERENCES video_projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY video_project_revisions
    ADD CONSTRAINT video_project_revisions_author_user_id_fkey FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY video_project_revisions
    ADD CONSTRAINT video_project_revisions_project_id_fkey FOREIGN KEY (project_id) REFERENCES video_projects(id) ON DELETE CASCADE;

ALTER TABLE ONLY video_projects
    ADD CONSTRAINT video_projects_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY video_projects
    ADD CONSTRAINT video_projects_updated_by_user_id_fkey FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY video_projects
    ADD CONSTRAINT video_projects_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY voice_profile_account_assignments
    ADD CONSTRAINT voice_profile_account_assignm_social_account_id_workspace__fkey FOREIGN KEY (social_account_id, workspace_id) REFERENCES social_accounts(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY voice_profile_account_assignments
    ADD CONSTRAINT voice_profile_account_assignm_voice_profile_id_workspace_i_fkey FOREIGN KEY (voice_profile_id, workspace_id) REFERENCES voice_profiles(id, workspace_id) ON DELETE CASCADE;

ALTER TABLE ONLY voice_profile_account_assignments
    ADD CONSTRAINT voice_profile_account_assignments_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY voice_profiles
    ADD CONSTRAINT voice_profiles_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_ai_usage
    ADD CONSTRAINT workflow_ai_usage_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_connections
    ADD CONSTRAINT workflow_connections_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_effects
    ADD CONSTRAINT workflow_effects_run_id_fkey FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_effects
    ADD CONSTRAINT workflow_effects_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_events
    ADD CONSTRAINT workflow_events_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_runs
    ADD CONSTRAINT workflow_runs_workflow_id_fkey FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflow_runs
    ADD CONSTRAINT workflow_runs_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workflows
    ADD CONSTRAINT workflows_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_access_audit_events
    ADD CONSTRAINT workspace_access_audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY workspace_access_audit_events
    ADD CONSTRAINT workspace_access_audit_events_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES workspace_invitations(id) ON DELETE SET NULL;

ALTER TABLE ONLY workspace_access_audit_events
    ADD CONSTRAINT workspace_access_audit_events_subject_user_id_fkey FOREIGN KEY (subject_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY workspace_access_audit_events
    ADD CONSTRAINT workspace_access_audit_events_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_invitation_delivery_events
    ADD CONSTRAINT workspace_invitation_delivery_events_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES workspace_invitations(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_invitation_resends
    ADD CONSTRAINT workspace_invitation_resends_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_invitation_resends
    ADD CONSTRAINT workspace_invitation_resends_invitation_id_fkey FOREIGN KEY (invitation_id) REFERENCES workspace_invitations(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_lifecycle_audit_events
    ADD CONSTRAINT workspace_lifecycle_audit_events_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE ONLY workspace_lifecycle_audit_events
    ADD CONSTRAINT workspace_lifecycle_audit_events_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_theme_assignments
    ADD CONSTRAINT workspace_theme_assignments_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE;

ALTER TABLE ONLY workspace_theme_assignments
    ADD CONSTRAINT workspace_theme_assignments_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_engagement_read_budgets
    ADD CONSTRAINT x_engagement_read_budgets_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_auth_requests
    ADD CONSTRAINT x_messaging_auth_requests_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_auth_requests
    ADD CONSTRAINT x_messaging_auth_requests_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_auth_requests
    ADD CONSTRAINT x_messaging_auth_requests_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_grants
    ADD CONSTRAINT x_messaging_grants_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_grants
    ADD CONSTRAINT x_messaging_grants_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_receipts
    ADD CONSTRAINT x_messaging_receipts_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_receipts
    ADD CONSTRAINT x_messaging_receipts_subscription_id_fkey FOREIGN KEY (subscription_id) REFERENCES x_messaging_subscriptions(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_subscriptions
    ADD CONSTRAINT x_messaging_subscriptions_social_account_id_fkey FOREIGN KEY (social_account_id) REFERENCES social_accounts(id) ON DELETE CASCADE;

ALTER TABLE ONLY x_messaging_subscriptions
    ADD CONSTRAINT x_messaging_subscriptions_workspace_id_fkey FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE;
