-- JSON documents stored as text become jsonb.
--
-- Each row names a column and the value an empty string becomes: NULL for a
-- nullable column, otherwise the empty JSON value the code reads for it.
-- jsonb rejects the \u0000 escape, so it is removed from text before the cast.
-- Any value that is still not JSON stops the migration with its table,
-- column, row count and up to five ids, and nothing is changed.
--
-- Columns that look like JSON but stay text: scope lists (space-delimited),
-- billing payloads compared or kept byte for byte (raw_payload,
-- entitlement_snapshot), opaque provider
-- cursors and external ids, thread-draft payloads (prefixed, not JSON),
-- signed webhook bodies (external_webhook_deliveries.payload_json), editor
-- agent requests (retries compare the stored bytes) and
-- idempotency_records.response_json (written as '' while a request runs).
--
-- A NOT NULL column without a default gets its empty value as the default, so
-- an insert that leaves the field empty stores valid JSON.
--
-- Columns absent from a database (legacy shapes) are skipped. The jobs
-- trigger lists payload in UPDATE OF, which blocks a type change, so it is
-- rebuilt without the cast.
CREATE FUNCTION pg_temp.openpost_strip_json_nul(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT AS $$
	-- Preserve pairs of backslashes and drop each NUL escape independently,
	-- including consecutive escapes. A literal \\u0000 stays intact.
	SELECT regexp_replace(value, '(\\\\)|\\u0000', '\1', 'g')
$$;

CREATE TEMP TABLE openpost_jsonb_columns (table_name text, column_name text, empty_value jsonb) ON COMMIT DROP;
INSERT INTO openpost_jsonb_columns (table_name, column_name, empty_value) VALUES
		('analytics_account_snapshots',     'metric_metadata_json',              '{}'),
		('analytics_account_snapshots',     'metrics_json',                      '{}'),
		('analytics_rendition_snapshots',   'metric_metadata_json',              '{}'),
		('analytics_rendition_snapshots',   'metrics_json',                      '{}'),
		('analytics_sync_states',           'metric_metadata_json',              '{}'),
		('analytics_sync_states',           'metrics_json',                      '{}'),
		('auth_challenges',                 'payload',                           '{}'),
		('bot_ingress_events',              'metrics_json',                      '{}'),
		('brand_kits',                      'backgrounds_json',                  '[]'),
		('brand_kits',                      'colors_json',                       '[]'),
		('brand_kits',                      'logos_json',                        '[]'),
		('brand_kits',                      'text_styles_json',                  '[]'),
		('design_pages',                    'background_json',                   '{}'),
		('design_pages',                    'scene_json',                        '[]'),
		('design_return_tokens',            'constraints_json',                  '{}'),
		('design_return_tokens',            'result_media_ids',                  '[]'),
		('design_templates',                'snapshot_json',                     '{}'),
		('direct_messages',                 'attachments_json',                  '[]'),
		('draft_revision_changes',          'changed_domains',                   '[]'),
		('engagement_items',                'attachments_json',                  '[]'),
		('engagement_items',                'subject_json',                      '{}'),
		('growth_recommendations',          'mutuals_json',                      '[]'),
		('growth_recommendations',          'signals_json',                      '[]'),
		('image_editor_effect_presets',     'effects_json',                      '{}'),
		('image_generation_runs',           'authority_json',                    '{}'),
		('image_generation_runs',           'request_json',                      '{}'),
		('jobs',                            'payload',                           '{}'),
		('media_attachments',               'thumbnails',                        NULL),
		('media_generation_recipes',        'recipe_json',                       '{}'),
		('oauth_account_selections',        'options_json',                      '[]'),
		('oauth_account_selections',        'token_extra_json',                  '{}'),
		('oauth_grants',                    'authorization_evidence_json',       '{}'),
		('organization_theme_drafts',       'manifest_json',                     '{}'),
		('project_assets',                  'preparation_json',                  '{}'),
		('provider_certification_runs',     'granted_scopes_json',               '[]'),
		('provider_certification_runs',     'required_scopes_json',              '[]'),
		('publication_builds',              'authority_json',                    '{}'),
		('publication_builds',              'request_json',                      '{}'),
		('publication_builds',              'result_json',                       '{}'),
		('publication_builds',              'usage_json',                        '{}'),
		('publication_builds',              'voice_snapshot_json',               '{}'),
		('publication_lifecycle_events',    'metadata_json',                     '{}'),
		('publication_segment_media',       'settings_json',                     '{}'),
		('publication_segments',            'settings_json',                     '{}'),
		('publications',                    'metadata_json',                     '{}'),
		('publications',                    'release_plan_json',                 '{}'),
		('publications',                    'repost_override_json',              '{}'),
		('rendition_segment_media',         'settings_json',                     '{}'),
		('rendition_segments',              'settings_json',                     '{}'),
		('rendition_segments',              'source_overrides_json',             '[]'),
		('renditions',                      'settings_json',                     '{}'),
		('repost_executions',               'last_metrics_json',                 '{}'),
		('repost_executions',               'rule_snapshot_json',                '{}'),
		('repost_executions',               'stage_history_json',                '[]'),
		('repost_policies',                 'stages_json',                       '[]'),
		('screenshot_template_designs',     'document_json',                     '{}'),
		('session_identity_assurances',     'amr',                               '[]'),
		('social_accounts',                 'capability_state_json',             '{}'),
		('social_set_accounts',             'default_segment_settings_json',     '{}'),
		('social_set_accounts',             'default_settings_json',             '{}'),
		('stock_search_cache',              'normalized_response_json',          '{}'),
		('user_notifications',              'payload_json',                      '{}'),
		('users',                           'public_profile_visibility_json',    '[]'),
		('video_project_conflicts',         'document_json',                     '{}'),
		('video_project_conflicts',         'overlap_targets_json',              '[]'),
		('video_project_revisions',         'document_json',                     '{}'),
		('video_project_revisions',         'touched_targets_json',              '[]'),
		('video_projects',                  'document_json',                     '{}'),
		('voice_profiles',                  'definition_json',                   '{}'),
		('workflow_effects',                'output_json',                       '{}'),
		('workflow_runs',                   'authority_json',                    '{}'),
		('workflow_runs',                   'definition_json',                   '{}'),
		('workflow_runs',                   'remaining_json',                    '[]'),
		('workflow_runs',                   'results_json',                      '[]'),
		('workflow_runs',                   'source_json',                       '{}'),
		('workflows',                       'authority_json',                    '{}'),
		('workflows',                       'draft_json',                        '{}'),
		('workflows',                       'published_json',                    '{}'),
		('x_messaging_quota_windows',       'requests_json',                     '[]'),
		('app_branding_profiles',           'profile_json',                      '{}'),
		('connector_connection_sessions',   'accounts_json',                     '[]'),
		('editor_styles',                   'definition_json',                   '{}'),
		('external_applications',           'redirect_uris_json',                '[]'),
		('organization_sso_policies',       'provider_ids',                      '[]'),
		('organization_theme_revisions',    'manifest_json',                     '{}'),
		('provider_installations',          'manifest_json',                     '{}'),
		('publication_reviews',             'fingerprints_json',                 '{}'),
		('publication_reviews',             'snapshot_json',                     '{}'),
		('repurpose_suggestions',           'authority_json',                    '{}'),
		('repurpose_suggestions',           'candidates_json',                   '[]'),
		('repurpose_suggestions',           'request_json',                      '{}'),
		('repurpose_suggestions',           'usage_json',                        '{}'),
		('saved_mentions',                  'profile_json',                      '{}'),
		('user_notification_preferences',   'preferences_json',                  '{}'),
		('user_passkeys',                   'credential_json',                   '{}');

DROP TRIGGER jobs_active_publication_scope_bind ON jobs;
-- Text checks on these columns become jsonb checks after the conversion.
ALTER TABLE app_branding_profiles DROP CONSTRAINT app_branding_profiles_check;
ALTER TABLE organization_theme_drafts DROP CONSTRAINT organization_theme_drafts_check;
ALTER TABLE organization_theme_revisions DROP CONSTRAINT organization_theme_revisions_check;
ALTER TABLE provider_certification_runs
	DROP CONSTRAINT provider_certification_runs_granted_scopes_json_check,
	DROP CONSTRAINT provider_certification_runs_required_scopes_json_check;

DO $$
DECLARE
	target record;
	invalid_count bigint;
	sample_ids text;
	problems text[] := '{}';
BEGIN
	FOR target IN
		SELECT j.table_name, j.column_name, j.empty_value, c.column_default,
			EXISTS (
				SELECT 1 FROM information_schema.columns id_column
				WHERE id_column.table_schema = 'public' AND id_column.table_name = j.table_name AND id_column.column_name = 'id'
			) AS has_id
		FROM openpost_jsonb_columns j
		JOIN information_schema.columns c
			ON c.table_schema = 'public' AND c.table_name = j.table_name AND c.column_name = j.column_name
		WHERE c.data_type IN ('text', 'character varying')
		ORDER BY j.table_name, j.column_name
	LOOP
		EXECUTE format(
			'UPDATE public.%1$I SET %2$I = CASE WHEN btrim(%2$I) = %4$L THEN %3$L ELSE pg_temp.openpost_strip_json_nul(%2$I) END
			WHERE btrim(%2$I) = %4$L OR (strpos(%2$I, %5$L) > 0 AND NOT pg_input_is_valid(%2$I, %6$L))',
			target.table_name, target.column_name, target.empty_value::text, '', '\u0000', 'jsonb'
		);
		EXECUTE format(
			'SELECT count(*), %3$s FROM public.%1$I WHERE %2$I IS NOT NULL AND NOT pg_input_is_valid(%2$I, %4$L)',
			target.table_name, target.column_name,
			CASE WHEN target.has_id
				THEN format('(array_to_string((array_agg(id::text ORDER BY id))[1:5], %L))', ', ')
				ELSE 'NULL::text' END,
			'jsonb'
		) INTO invalid_count, sample_ids;
		IF invalid_count > 0 THEN
			problems := problems || format('%s.%s: %s rows (ids %s)', target.table_name, target.column_name, invalid_count, coalesce(sample_ids, 'n/a'));
			CONTINUE;
		END IF;
		EXECUTE format(
			'ALTER TABLE public.%1$I ALTER COLUMN %2$I DROP DEFAULT, ALTER COLUMN %2$I TYPE jsonb USING %2$I::jsonb',
			target.table_name, target.column_name
		);
		IF target.column_default IS NOT NULL THEN
			EXECUTE format(
				'ALTER TABLE public.%1$I ALTER COLUMN %2$I SET DEFAULT %3$L::jsonb',
				target.table_name, target.column_name, substring(target.column_default from '^''(.*)''::')
			);
		ELSIF target.empty_value IS NOT NULL THEN
			EXECUTE format(
				'ALTER TABLE public.%1$I ALTER COLUMN %2$I SET DEFAULT %3$L::jsonb',
				target.table_name, target.column_name, target.empty_value::text
			);
		END IF;
	END LOOP;
	IF cardinality(problems) > 0 THEN
		RAISE EXCEPTION 'cannot convert JSON text columns to jsonb; these values are not valid JSON: %', array_to_string(problems, '; ')
			USING HINT = 'Repair or clear the listed rows, then start OpenPost again.';
	END IF;
END
$$;

ALTER TABLE app_branding_profiles ADD CONSTRAINT app_branding_profiles_check CHECK (scope_id <> '');
ALTER TABLE organization_theme_drafts ADD CONSTRAINT organization_theme_drafts_check CHECK (revision >= 1 AND name <> '');
ALTER TABLE organization_theme_revisions ADD CONSTRAINT organization_theme_revisions_check CHECK (revision >= 1 AND name <> '');
ALTER TABLE provider_certification_runs
	ADD CONSTRAINT provider_certification_runs_granted_scopes_json_check CHECK (jsonb_typeof(granted_scopes_json) = 'array'),
	ADD CONSTRAINT provider_certification_runs_required_scopes_json_check CHECK (jsonb_typeof(required_scopes_json) = 'array');

CREATE OR REPLACE FUNCTION openpost_bind_active_publication_job_scope() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.type IN ('publish_post', 'publish_publication')
		AND NEW.status IN ('pending', 'processing')
		AND COALESCE(BTRIM(NEW.scope_id), '') = '' THEN
		IF NEW.type = 'publish_post' THEN
			NEW.scope_id := COALESCE(BTRIM(NEW.payload ->> 'post_id'), '');
		ELSE
			NEW.scope_id := COALESCE(BTRIM(NEW.payload ->> 'publication_id'), '');
		END IF;
		IF NEW.scope_id = '' THEN
			RAISE EXCEPTION 'active publication jobs require scope_id';
		END IF;
	END IF;
	RETURN NEW;
END
$$;

CREATE TRIGGER jobs_active_publication_scope_bind
	BEFORE INSERT OR UPDATE OF type, status, scope_id, payload ON jobs
	FOR EACH ROW EXECUTE FUNCTION openpost_bind_active_publication_job_scope();
