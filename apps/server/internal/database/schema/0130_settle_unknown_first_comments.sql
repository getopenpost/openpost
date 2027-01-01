-- Earlier releases left a first comment as publishing when its worker stopped or
-- the network never answered. Nothing returns to such a comment, so it is stored
-- the way the current release stores an unknown outcome.
--
-- The previous release may still be sending during a deploy. Its job ends after
-- 30 minutes at most, so an older claim has no send behind it. That release reads
-- failed comments already and never sends a comment that has a row.
UPDATE rendition_first_comments
SET status = 'failed',
	error_kind = 'unknown',
	error_code = 'ambiguous_provider_write',
	error_message = 'The provider did not confirm the first comment. Check the post before you add it yourself.',
	updated_at = CURRENT_TIMESTAMP
WHERE status = 'publishing' AND updated_at < CURRENT_TIMESTAMP - INTERVAL '1 hour';
