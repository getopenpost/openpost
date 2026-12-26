-- A first comment used to be stored as one more post of the account: a segment
-- that repeated its post's source. Every reader had to guess what it was, and
-- most took it for a post, so a video format asked the comment for a video.
-- The comment is now a setting of the post it belongs to, and what happened to
-- it is kept here.
CREATE TABLE rendition_first_comments (
	rendition_segment_id TEXT PRIMARY KEY REFERENCES rendition_segments (id) ON DELETE CASCADE,
	-- publishing: sent, and the network's answer is not known (yet).
	status TEXT NOT NULL CHECK (status IN ('publishing', 'published', 'failed')),
	external_id TEXT NOT NULL DEFAULT '',
	error_message TEXT NOT NULL DEFAULT '',
	error_kind TEXT NOT NULL DEFAULT '',
	error_code TEXT NOT NULL DEFAULT '',
	error_http_status INTEGER NOT NULL DEFAULT 0,
	created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Approvals and queued jobs cover the exact rows of a post. Until a moved post
-- is edited, its fingerprint is still taken from the rows it had before.
CREATE TABLE former_first_comments (
	rendition_segment_id TEXT PRIMARY KEY REFERENCES rendition_segments (id) ON DELETE CASCADE,
	settings_json JSONB NOT NULL,
	comment_json JSONB NOT NULL,
	media_json JSONB NOT NULL
);

CREATE TEMP TABLE moved_comments ON COMMIT DROP AS
SELECT comment.id AS comment_id, post.id AS post_id, rendition.id AS rendition_id, rendition.publication_id,
	rendition.status AS rendition_status, btrim(COALESCE(comment.body_override, comment.body)) AS message
FROM rendition_segments AS comment
JOIN renditions AS rendition ON rendition.id = comment.rendition_id
	AND rendition.platform IN ('linkedin', 'facebook', 'instagram', 'youtube', 'devnull')
JOIN rendition_segments AS post ON post.rendition_id = comment.rendition_id
	AND post.publication_segment_id = comment.publication_segment_id AND post.position < comment.position
WHERE (SELECT count(*) FROM rendition_segments AS same
		WHERE same.rendition_id = comment.rendition_id AND same.publication_segment_id = comment.publication_segment_id) = 2
	-- Comments always came after every post.
	AND NOT EXISTS (
		SELECT 1 FROM rendition_segments AS later
		WHERE later.rendition_id = comment.rendition_id AND later.position > comment.position
			AND NOT EXISTS (
				SELECT 1 FROM rendition_segments AS earlier
				WHERE earlier.rendition_id = later.rendition_id AND earlier.position < later.position
					AND earlier.publication_segment_id = later.publication_segment_id
			)
	);

INSERT INTO former_first_comments (rendition_segment_id, settings_json, comment_json, media_json)
SELECT post.id, post.settings_json,
	jsonb_build_object('position', comment.position, 'body', comment.body, 'title', comment.title,
		'description', comment.description, 'url', comment.url, 'settings', comment.settings_json),
	COALESCE((
		SELECT jsonb_agg(jsonb_build_object(
			'display_order', attached.display_order, 'role', attached.role, 'alt_text', attached.alt_text,
			'thumbnail_timestamp_ms', attached.thumbnail_timestamp_ms, 'settings_json', attached.settings_json::text,
			'media_id', media.id, 'file_hash', media.file_hash, 'mime_type', media.mime_type, 'size', media.size,
			'original_filename', media.original_filename, 'default_alt_text', media.alt_text
		) ORDER BY attached.display_order, media.id)
		FROM rendition_segment_media AS attached JOIN media_attachments AS media ON media.id = attached.media_id
		WHERE attached.rendition_segment_id = comment.id
	), '[]'::jsonb)
FROM moved_comments AS moved
JOIN rendition_segments AS post ON post.id = moved.post_id
JOIN rendition_segments AS comment ON comment.id = moved.comment_id;

-- A comment that failed before its post was finished is sent with the next retry.
INSERT INTO rendition_first_comments (rendition_segment_id, status, external_id, error_message, error_kind, error_code, error_http_status, created_at, updated_at)
SELECT moved.post_id, comment.status, comment.external_id, comment.error_message, comment.error_kind, comment.error_code, comment.error_http_status, comment.created_at, comment.updated_at
FROM moved_comments AS moved
JOIN rendition_segments AS comment ON comment.id = moved.comment_id
WHERE comment.status = 'published' OR comment.status = 'failed' AND moved.rendition_status = 'published';

UPDATE rendition_segments AS post
SET settings_json = post.settings_json || jsonb_build_object('first_comment', moved.message)
FROM moved_comments AS moved
WHERE post.id = moved.post_id AND moved.message <> '';

-- Earlier versions sent the comment as a second post, whose rejection replaced
-- the accepted delivery of the post itself.
UPDATE provider_deliveries AS delivery
SET state = 'live', terminal_reason = '', current_attempt_id = accepted.id, current_attempt_number = accepted.attempt_number,
	current_attempt_created_at = accepted.created_at, external_id = accepted.external_id, external_url = accepted.external_url,
	retry_safety = accepted.retry_safety, safe_error_class = accepted.safe_error_class, safe_error_code = accepted.safe_error_code,
	media_failure = accepted.media_failure, error_http_status = accepted.error_http_status,
	next_reconciliation_at = accepted.reconcile_after, updated_at = CURRENT_TIMESTAMP
FROM moved_comments AS moved
JOIN rendition_segments AS post ON post.id = moved.post_id AND post.status = 'published'
CROSS JOIN LATERAL (
	SELECT attempt.* FROM provider_write_attempts AS attempt
	WHERE attempt.rendition_id = moved.rendition_id AND attempt.status = 'accepted' AND attempt.external_id = post.external_id
		AND attempt.operation_id = 'authorization:' || attempt.authorization_id || ':' || moved.post_id || ':publish'
	ORDER BY attempt.created_at DESC LIMIT 1
) AS accepted
WHERE delivery.rendition_id = moved.rendition_id AND delivery.target_key = accepted.target_key AND delivery.state = 'rejected'
	AND EXISTS (
		SELECT 1 FROM provider_write_attempts AS rejected
		WHERE rejected.id = delivery.current_attempt_id
			AND rejected.operation_id = 'authorization:' || rejected.authorization_id || ':' || moved.comment_id || ':publish'
	);

-- What people are asked to approve shows the comment under its post too.
UPDATE publication_reviews AS review
SET snapshot_json = jsonb_set(review.snapshot_json, '{renditions}', (
	SELECT jsonb_agg(CASE WHEN jsonb_typeof(version.value -> 'segments') <> 'array' THEN version.value ELSE jsonb_set(version.value, '{segments}', (
		SELECT COALESCE(jsonb_agg(CASE WHEN moved.message <> '' THEN jsonb_set(part.value, '{settings}',
				(CASE jsonb_typeof(part.value -> 'settings') WHEN 'object' THEN part.value -> 'settings' ELSE '{}'::jsonb END) || jsonb_build_object('first_comment', moved.message))
			ELSE part.value END ORDER BY part.position), '[]'::jsonb)
		FROM jsonb_array_elements(version.value -> 'segments') WITH ORDINALITY AS part (value, position)
		LEFT JOIN moved_comments AS moved ON moved.post_id = part.value ->> 'id'
		WHERE NOT EXISTS (SELECT 1 FROM moved_comments AS comment WHERE comment.comment_id = part.value ->> 'id')
	)) END ORDER BY version.position)
	FROM jsonb_array_elements(review.snapshot_json -> 'renditions') WITH ORDINALITY AS version (value, position)
))
WHERE review.publication_id IN (SELECT publication_id FROM moved_comments)
	AND jsonb_typeof(review.snapshot_json -> 'renditions') = 'array' AND jsonb_array_length(review.snapshot_json -> 'renditions') > 0;

DELETE FROM rendition_media AS projected
USING moved_comments AS moved
WHERE projected.rendition_id = moved.rendition_id
	AND projected.media_id IN (SELECT media_id FROM rendition_segment_media WHERE rendition_segment_id = moved.comment_id)
	AND NOT EXISTS (
		SELECT 1 FROM rendition_segment_media AS attached
		JOIN rendition_segments AS segment ON segment.id = attached.rendition_segment_id
		WHERE segment.rendition_id = moved.rendition_id AND attached.media_id = projected.media_id
			AND segment.id NOT IN (SELECT comment_id FROM moved_comments)
	);

DELETE FROM rendition_segments WHERE id IN (SELECT comment_id FROM moved_comments);

-- Searching an account's version finds its comment too. internal/textsearch
-- holds the same expression.
DROP INDEX rendition_segments_search_idx;
CREATE INDEX rendition_segments_search_idx ON rendition_segments
	USING gin (openpost_search_document(title || ' ' || body || ' ' || description || ' ' || coalesce(settings_json ->> 'first_comment', '')))
	WHERE body_override IS NOT NULL OR title_override IS NOT NULL OR description_override IS NOT NULL OR source_overrides_json <> '[]' OR settings_json ->> 'first_comment' IS NOT NULL;
