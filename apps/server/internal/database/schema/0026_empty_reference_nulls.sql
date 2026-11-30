-- Some reference columns stored '' for "none", so 0025 could not key them.
-- They now store NULL for "none" and get foreign keys:
--
--   CASCADE   rows that belong to their target (credentials, sessions and
--             prompts scoped to a Workspace or user, a Workspace's
--             Organization).
--   SET NULL  optional references that survive their target (a
--             Publication's Social Set).
--
-- '' becomes NULL first. Non-empty values whose target no longer exists are
-- orphans: CASCADE rows are deleted and SET NULL references are cleared,
-- with a NOTICE per column. Each key is added NOT VALID and then validated,
-- and every key column gets an index led by it. Application models keep Go
-- strings with nullzero, so the API still returns "" for "none".
CREATE TEMP TABLE openpost_empty_reference_keys (
	position serial PRIMARY KEY,
	child_table text NOT NULL,
	child_column text NOT NULL,
	parent_table text NOT NULL,
	on_delete text NOT NULL CHECK (on_delete IN ('CASCADE', 'SET NULL'))
) ON COMMIT DROP;

INSERT INTO openpost_empty_reference_keys (child_table, child_column, parent_table, on_delete) VALUES
	('workspaces', 'organization_id', 'organizations', 'CASCADE'),
	('publications', 'social_set_id', 'social_sets', 'SET NULL'),
	('api_tokens', 'workspace_id', 'workspaces', 'CASCADE'),
	('mcp_oauth_codes', 'workspace_id', 'workspaces', 'CASCADE'),
	('prompts', 'workspace_id', 'workspaces', 'CASCADE'),
	('prompts', 'user_id', 'users', 'CASCADE'),
	('user_notifications', 'workspace_id', 'workspaces', 'CASCADE'),
	('cli_auth_sessions', 'user_id', 'users', 'CASCADE'),
	('cli_auth_sessions', 'organization_id', 'organizations', 'CASCADE'),
	('cli_auth_sessions', 'workspace_id', 'workspaces', 'CASCADE');

DO $$
DECLARE
	key record;
	affected bigint;
BEGIN
	FOR key IN SELECT * FROM openpost_empty_reference_keys ORDER BY position LOOP
		EXECUTE format('ALTER TABLE %I ALTER COLUMN %I DROP NOT NULL, ALTER COLUMN %I DROP DEFAULT',
			key.child_table, key.child_column, key.child_column);
		EXECUTE format('UPDATE %1$I SET %2$I = NULL WHERE %2$I = %3$L', key.child_table, key.child_column, '');
		GET DIAGNOSTICS affected = ROW_COUNT;
		IF affected > 0 THEN
			RAISE NOTICE 'converted %.% empty references to NULL: %', key.child_table, key.child_column, affected;
		END IF;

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

		EXECUTE format(
			'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I) REFERENCES %I (id) ON DELETE %s NOT VALID',
			key.child_table, key.child_table || '_' || key.child_column || '_fkey',
			key.child_column, key.parent_table, key.on_delete);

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

	FOR key IN SELECT * FROM openpost_empty_reference_keys ORDER BY position LOOP
		EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I',
			key.child_table, key.child_table || '_' || key.child_column || '_fkey');
	END LOOP;
END
$$;
