-- Designs, design templates and Brand Kits had no foreign keys, so deleting
-- a Workspace through its keys (0025) left them behind. This migration keys
-- them:
--
--   CASCADE   owned rows: a Workspace's designs, templates and Brand Kit, a
--             design's pages, revisions and media references.
--   SET NULL  optional pointers that survive their target: a design's Brand
--             Kit, cover and page previews and exports, template previews,
--             and the design a media item was exported from.
--   RESTRICT  media that a live design, template or Brand Kit font uses, as
--             design revision references already do. Media purge, design
--             deletion and Workspace deletion release these references
--             before the media goes.
--
-- Orphans are removed as in 0025: rows of a missing owner are deleted,
-- optional pointers to a missing row are cleared, and references to missing
-- media are deleted, since the media they protect is gone.
CREATE TEMP TABLE openpost_design_keys (
	position serial PRIMARY KEY,
	child_table text NOT NULL,
	child_column text NOT NULL,
	parent_table text NOT NULL,
	on_delete text NOT NULL CHECK (on_delete IN ('CASCADE', 'SET NULL', 'RESTRICT'))
) ON COMMIT DROP;

INSERT INTO openpost_design_keys (child_table, child_column, parent_table, on_delete) VALUES
	('brand_kits', 'workspace_id', 'workspaces', 'CASCADE'),
	('brand_fonts', 'brand_kit_id', 'brand_kits', 'CASCADE'),
	('brand_fonts', 'media_id', 'media_attachments', 'RESTRICT'),
	('design_documents', 'workspace_id', 'workspaces', 'CASCADE'),
	('design_documents', 'brand_kit_id', 'brand_kits', 'SET NULL'),
	('design_documents', 'cover_preview_media_id', 'media_attachments', 'SET NULL'),
	('design_pages', 'design_document_id', 'design_documents', 'CASCADE'),
	('design_pages', 'preview_media_id', 'media_attachments', 'SET NULL'),
	('design_pages', 'latest_export_media_id', 'media_attachments', 'SET NULL'),
	('design_revisions', 'design_document_id', 'design_documents', 'CASCADE'),
	('design_media_references', 'design_document_id', 'design_documents', 'CASCADE'),
	('design_media_references', 'design_page_id', 'design_pages', 'CASCADE'),
	('design_media_references', 'media_id', 'media_attachments', 'RESTRICT'),
	('design_templates', 'workspace_id', 'workspaces', 'CASCADE'),
	('design_templates', 'preview_media_id', 'media_attachments', 'SET NULL'),
	('design_template_media_references', 'design_template_id', 'design_templates', 'CASCADE'),
	('design_template_media_references', 'media_id', 'media_attachments', 'RESTRICT'),
	('design_return_tokens', 'workspace_id', 'workspaces', 'CASCADE'),
	('design_return_tokens', 'user_id', 'users', 'CASCADE'),
	('media_attachments', 'design_document_id', 'design_documents', 'SET NULL'),
	('media_attachments', 'design_page_id', 'design_pages', 'SET NULL');

DO $$
DECLARE
	key record;
	affected bigint;
BEGIN
	FOR key IN SELECT * FROM openpost_design_keys ORDER BY position LOOP
		IF key.on_delete IN ('CASCADE', 'RESTRICT') THEN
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
				CASE key.on_delete WHEN 'SET NULL' THEN 'cleared' ELSE 'deleted' END,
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

	FOR key IN SELECT * FROM openpost_design_keys ORDER BY position LOOP
		EXECUTE format('ALTER TABLE %I VALIDATE CONSTRAINT %I',
			key.child_table, key.child_table || '_' || key.child_column || '_fkey');
	END LOOP;
END
$$;
