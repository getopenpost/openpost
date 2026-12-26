-- Index media references stored inside settings JSONB payloads and add missing
-- media library, hash reuse, video project asset, and billable storage indexes.
--
-- openpost_settings_media_refs extracts every media ID that medialifecycle
-- protects inside publication, rendition, segment, or segment-media settings:
--   * cover_media_id, thumbnail_media_id, caption_media_id at any nesting depth
--     (excluding empty strings and http(s) URLs).
--   * caption_tracks[*].media_id at any nesting depth (excluding empty strings
--     and http(s) URLs).
--
-- Keeping extraction in an IMMUTABLE function backed by expression GIN indexes
-- lets medialifecycle query candidate IDs with && without requiring writers to
-- maintain a separate reference table.
CREATE FUNCTION public.openpost_settings_media_refs(settings jsonb)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
COST 1000
SET search_path = pg_catalog
AS $$
BEGIN
	IF settings = '{}'::jsonb THEN
		RETURN '{}'::text[];
	END IF;
	RETURN COALESCE(
		(
			SELECT ARRAY(
				SELECT DISTINCT ref
				FROM (
					SELECT btrim(val #>> '{}', E' \t\n\r\f\v') AS ref
					FROM jsonb_path_query(settings, '$.**.cover_media_id') AS val
					WHERE jsonb_typeof(val) = 'string'
					UNION ALL
					SELECT btrim(val #>> '{}', E' \t\n\r\f\v') AS ref
					FROM jsonb_path_query(settings, '$.**.thumbnail_media_id') AS val
					WHERE jsonb_typeof(val) = 'string'
					UNION ALL
					SELECT btrim(val #>> '{}', E' \t\n\r\f\v') AS ref
					FROM jsonb_path_query(settings, '$.**.caption_media_id') AS val
					WHERE jsonb_typeof(val) = 'string'
					UNION ALL
					SELECT btrim(val #>> '{}', E' \t\n\r\f\v') AS ref
					FROM jsonb_path_query(settings, '$.**.caption_tracks[*].media_id') AS val
					WHERE jsonb_typeof(val) = 'string'
				) AS raw
				WHERE ref <> ''
				  AND ref NOT LIKE 'http://%'
				  AND ref NOT LIKE 'https://%'
			)
		),
		'{}'::text[]
	);
END;
$$;

CREATE INDEX renditions_settings_media_refs_idx
	ON renditions USING gin (public.openpost_settings_media_refs(settings_json))
	WHERE settings_json <> '{}'::jsonb;

CREATE INDEX publication_segments_settings_media_refs_idx
	ON publication_segments USING gin (public.openpost_settings_media_refs(settings_json))
	WHERE settings_json <> '{}'::jsonb;

CREATE INDEX rendition_segments_settings_media_refs_idx
	ON rendition_segments USING gin (public.openpost_settings_media_refs(settings_json))
	WHERE settings_json <> '{}'::jsonb;

CREATE INDEX publication_segment_media_settings_media_refs_idx
	ON publication_segment_media USING gin (public.openpost_settings_media_refs(settings_json))
	WHERE settings_json <> '{}'::jsonb;

CREATE INDEX rendition_segment_media_settings_media_refs_idx
	ON rendition_segment_media USING gin (public.openpost_settings_media_refs(settings_json))
	WHERE settings_json <> '{}'::jsonb;

-- Default Media Library listing (workspace_id, created_at DESC, id DESC).
CREATE INDEX media_attachments_workspace_created_idx
	ON media_attachments (workspace_id, created_at DESC, id DESC);

-- Active hash lookup for text-card reuse and non-upload deduplication.
CREATE INDEX media_attachments_workspace_active_hash_idx
	ON media_attachments (workspace_id, file_hash)
	WHERE trashed_at IS NULL;

-- Video project asset protection and FK cleanup by media_id.
CREATE INDEX project_assets_media_id_idx
	ON project_assets (media_id);

-- Covering partial index so StoredBytes answers SUM(size) with an index-only scan.
CREATE INDEX media_attachments_workspace_billable_bytes_idx
	ON media_attachments (workspace_id) INCLUDE (size, id)
	WHERE COALESCE(asset_kind, '') NOT IN ('design_preview', 'template_preview');
