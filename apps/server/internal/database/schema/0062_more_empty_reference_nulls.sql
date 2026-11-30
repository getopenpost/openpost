-- More reference columns stored '' for "none" without foreign keys. They now
-- store NULL for "none" and get keys, following 0026:
--
--   CASCADE   a digest item belongs to its Workspace.
--   SET NULL  optional references that survive their target (a schedule's
--             legacy Social Set, a Publication's current review, the
--             Social Account a bot event arrived on).
--
-- Not converted: design_return_tokens.design_id (designs live outside the
-- database, there is no parent table) and
-- publication_authorizations.actor_user_id (audit history that a CHECK
-- requires to be non-empty and that must keep the user id after the user is
-- deleted).
--
-- Orphans are handled as in 0026. Models keep Go strings with nullzero.
CREATE TEMP TABLE openpost_empty_reference_keys (
	position serial PRIMARY KEY,
	child_table text NOT NULL,
	child_column text NOT NULL,
	parent_table text NOT NULL,
	on_delete text NOT NULL CHECK (on_delete IN ('CASCADE', 'SET NULL'))
) ON COMMIT DROP;

INSERT INTO openpost_empty_reference_keys (child_table, child_column, parent_table, on_delete) VALUES
	('posting_schedules', 'set_id', 'social_sets', 'SET NULL'),
	('publications', 'review_id', 'publication_reviews', 'SET NULL'),
	('bot_ingress_events', 'social_account_id', 'social_accounts', 'SET NULL'),
	('user_notification_digest_items', 'workspace_id', 'workspaces', 'CASCADE');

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
