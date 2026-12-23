-- Cleanup used to take a temporary picture as soon as its post was published, so
-- Calendar and Posts showed a broken image and then lost it for good. Bring back
-- the ones that are still in Trash; a picture now stays as long as its post.
UPDATE media_attachments media
SET trashed_at = NULL, purge_after = NULL, trash_reason = '', public_url_checked_at = NULL
WHERE media.trashed_at IS NOT NULL
	AND media.trash_reason IN ('published', 'expired')
	AND media.mime_type LIKE 'image/%'
	AND (
		EXISTS (SELECT 1 FROM publication_assets link WHERE link.media_id = media.id)
		OR EXISTS (SELECT 1 FROM publication_segment_media link WHERE link.media_id = media.id)
		OR EXISTS (SELECT 1 FROM rendition_media link WHERE link.media_id = media.id)
		OR EXISTS (SELECT 1 FROM rendition_segment_media link WHERE link.media_id = media.id)
	);
