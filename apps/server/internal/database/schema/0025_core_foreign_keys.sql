-- v7 created the core tables (Workspaces, Publications, Renditions, Media,
-- Social Accounts, memberships, sessions and credentials) from Bun models,
-- so they had no foreign keys and Go deleted their children by hand. Deleting
-- a Publication removed only its row and left renditions, segments, media
-- links and lifecycle events behind. This migration adds the missing keys:
--
--   CASCADE   owned children, deleted with their parent.
--   SET NULL  optional references that survive their target.
--
-- Columns that store '' for "none" (for example workspaces.organization_id,
-- publications.social_set_id, api_tokens.workspace_id, prompts.user_id) and
-- retained evidence (lifecycle audit events, billing checkout cancellations,
-- publication authorizations by actor, jobs) get no key; their owners keep
-- deleting them explicitly.
--
-- Rows whose parent no longer exists are true orphans: nothing can reach
-- them. They are deleted (CASCADE) or cleared (SET NULL) first, parents
-- before children so the orphans of orphans go too, with a NOTICE per
-- column. Rows with a live parent are never touched. Each key is added NOT
-- VALID and then validated, and every key column gets an index led by it so
-- cascades do not scan the child table.
CREATE TEMP TABLE openpost_core_foreign_keys (
	position serial PRIMARY KEY,
	child_table text NOT NULL,
	child_column text NOT NULL,
	parent_table text NOT NULL,
	on_delete text NOT NULL CHECK (on_delete IN ('CASCADE', 'SET NULL'))
) ON COMMIT DROP;

INSERT INTO openpost_core_foreign_keys (child_table, child_column, parent_table, on_delete) VALUES
	('organization_members', 'organization_id', 'organizations', 'CASCADE'),
	('organization_members', 'user_id', 'users', 'CASCADE'),
	('organization_invitations', 'organization_id', 'organizations', 'CASCADE'),
	('organization_invitations', 'invited_by_user_id', 'users', 'CASCADE'),
	('organization_invitations', 'accepted_by_user_id', 'users', 'SET NULL'),
	('organization_invitations', 'default_workspace_id', 'workspaces', 'SET NULL'),
	('api_tokens', 'user_id', 'users', 'CASCADE'),
	('api_tokens', 'organization_id', 'organizations', 'CASCADE'),
	('mcp_oauth_codes', 'user_id', 'users', 'CASCADE'),
	('mcp_oauth_codes', 'organization_id', 'organizations', 'CASCADE'),
	('mcp_tool_calls', 'user_id', 'users', 'CASCADE'),
	('mcp_tool_calls', 'workspace_id', 'workspaces', 'CASCADE'),
	('user_sessions', 'user_id', 'users', 'CASCADE'),
	('user_passkeys', 'user_id', 'users', 'CASCADE'),
	('auth_challenges', 'user_id', 'users', 'CASCADE'),
	('password_reset_tokens', 'user_id', 'users', 'CASCADE'),
	('email_verification_challenges', 'user_id', 'users', 'CASCADE'),
	('workspace_members', 'workspace_id', 'workspaces', 'CASCADE'),
	('workspace_members', 'user_id', 'users', 'CASCADE'),
	('workspace_invitations', 'workspace_id', 'workspaces', 'CASCADE'),
	('workspace_invitations', 'invited_by_user_id', 'users', 'CASCADE'),
	('workspace_invitations', 'accepted_by_user_id', 'users', 'SET NULL'),
	('oauth_account_selections', 'workspace_id', 'workspaces', 'CASCADE'),
	('oauth_account_selections', 'user_id', 'users', 'CASCADE'),
	('x_oauth_request_tokens', 'workspace_id', 'workspaces', 'CASCADE'),
	('x_oauth_request_tokens', 'user_id', 'users', 'CASCADE'),
	('usage_counters', 'workspace_id', 'workspaces', 'CASCADE'),
	('posting_schedules', 'workspace_id', 'workspaces', 'CASCADE'),
	('social_accounts', 'workspace_id', 'workspaces', 'CASCADE'),
	('social_sets', 'workspace_id', 'workspaces', 'CASCADE'),
	('social_set_accounts', 'social_set_id', 'social_sets', 'CASCADE'),
	('social_set_accounts', 'social_account_id', 'social_accounts', 'CASCADE'),
	('media_attachments', 'workspace_id', 'workspaces', 'CASCADE'),
	('media_tags', 'workspace_id', 'workspaces', 'CASCADE'),
	('media_tag_assignments', 'tag_id', 'media_tags', 'CASCADE'),
	('media_tag_assignments', 'media_id', 'media_attachments', 'CASCADE'),
	('media_collections', 'workspace_id', 'workspaces', 'CASCADE'),
	('media_collection_items', 'collection_id', 'media_collections', 'CASCADE'),
	('media_collection_items', 'media_id', 'media_attachments', 'CASCADE'),
	('design_documents', 'source_media_id', 'media_attachments', 'SET NULL'),
	('publications', 'workspace_id', 'workspaces', 'CASCADE'),
	('publication_segments', 'publication_id', 'publications', 'CASCADE'),
	('publication_segment_media', 'segment_id', 'publication_segments', 'CASCADE'),
	('publication_segment_media', 'media_id', 'media_attachments', 'CASCADE'),
	('publication_assets', 'publication_id', 'publications', 'CASCADE'),
	('publication_assets', 'media_id', 'media_attachments', 'CASCADE'),
	('publication_aliases', 'publication_id', 'publications', 'CASCADE'),
	('publication_lifecycle_events', 'workspace_id', 'workspaces', 'CASCADE'),
	('publication_lifecycle_events', 'publication_id', 'publications', 'CASCADE'),
	('renditions', 'publication_id', 'publications', 'CASCADE'),
	('renditions', 'social_account_id', 'social_accounts', 'CASCADE'),
	('rendition_media', 'rendition_id', 'renditions', 'CASCADE'),
	('rendition_media', 'media_id', 'media_attachments', 'CASCADE'),
	('rendition_segments', 'rendition_id', 'renditions', 'CASCADE'),
	('rendition_segments', 'publication_segment_id', 'publication_segments', 'CASCADE'),
	('rendition_segment_media', 'rendition_segment_id', 'rendition_segments', 'CASCADE'),
	('rendition_segment_media', 'media_id', 'media_attachments', 'CASCADE'),
	('analytics_account_snapshots', 'workspace_id', 'workspaces', 'CASCADE'),
	('analytics_rendition_snapshots', 'workspace_id', 'workspaces', 'CASCADE'),
	('analytics_sync_states', 'workspace_id', 'workspaces', 'CASCADE'),
	('conversations', 'workspace_id', 'workspaces', 'CASCADE'),
	('direct_messages', 'workspace_id', 'workspaces', 'CASCADE'),
	('engagement_items', 'workspace_id', 'workspaces', 'CASCADE'),
	('engagement_sync_states', 'workspace_id', 'workspaces', 'CASCADE'),
	('messaging_sync_states', 'workspace_id', 'workspaces', 'CASCADE'),
	('imported_posts', 'workspace_id', 'workspaces', 'CASCADE'),
	('imported_posts', 'social_account_id', 'social_accounts', 'CASCADE'),
	('post_import_states', 'workspace_id', 'workspaces', 'CASCADE'),
	('post_import_states', 'social_account_id', 'social_accounts', 'CASCADE'),
	('account_features', 'workspace_id', 'workspaces', 'CASCADE'),
	('account_features', 'social_account_id', 'social_accounts', 'CASCADE'),
	('x_engagement_read_budgets', 'workspace_id', 'workspaces', 'CASCADE'),
	('provider_account_bindings', 'workspace_id', 'workspaces', 'CASCADE'),
	('provider_account_bindings', 'social_account_id', 'social_accounts', 'CASCADE'),
	('workspace_first_connections', 'workspace_id', 'workspaces', 'CASCADE'),
	('workspace_first_compositions', 'workspace_id', 'workspaces', 'CASCADE'),
	('connector_connection_sessions', 'workspace_id', 'workspaces', 'CASCADE');

DO $$
DECLARE
	key record;
	affected bigint;
	constraint_name text;
BEGIN
	FOR key IN SELECT * FROM openpost_core_foreign_keys ORDER BY position LOOP
		IF key.on_delete = 'CASCADE' THEN
			EXECUTE format(
				'DELETE FROM %1$I AS child WHERE child.%2$I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %3$I AS parent WHERE parent.id = child.%2$I)',
				key.child_table, key.child_column, key.parent_table);
		ELSE
			EXECUTE format(
				'UPDATE %1$I AS child SET %2$I = NULL WHERE child.%2$I IS NOT NULL AND NOT EXISTS (SELECT 1 FROM %3$I AS parent WHERE parent.id = child.%2$I)',
				key.child_table, key.child_column, key.parent_table);
		END IF;
		GET DIAGNOSTICS affected = ROW_COUNT;
		IF affected > 0 THEN
			RAISE NOTICE '% %.% rows whose % no longer exists: %',
				CASE key.on_delete WHEN 'CASCADE' THEN 'deleted' ELSE 'cleared' END,
				key.child_table, key.child_column, key.parent_table, affected;
		END IF;

		constraint_name := key.child_table || '_' || key.child_column || '_fkey';
		EXECUTE format(
			'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I (id) ON DELETE %s NOT VALID',
			key.child_table, constraint_name, key.child_column, key.parent_table, key.on_delete);

		IF NOT EXISTS (
			SELECT 1
			FROM pg_index AS i
			JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
			WHERE i.indrelid = key.child_table::regclass AND a.attname = key.child_column
		) THEN
			EXECUTE format('CREATE INDEX %I ON %I (%I)',
				key.child_table || '_' || key.child_column || '_idx', key.child_table, key.child_column);
		END IF;
	END LOOP;

	FOR key IN SELECT * FROM openpost_core_foreign_keys ORDER BY position LOOP
		EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I',
			key.child_table, key.child_table || '_' || key.child_column || '_fkey');
	END LOOP;
END
$$;
