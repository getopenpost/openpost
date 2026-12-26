-- Saving a scheduled post used to give every account's version a new ID, so a
-- workflow that listened to that post lost it without an error. The immutable
-- publishing receipts still say which post and account an old ID belonged to.
-- Repaired workflows only answer comments that arrive from now on, because
-- replying to days-old comments at once would surprise people.
DO $$
DECLARE
	reference record;
BEGIN
	FOR reference IN
		WITH mentioned AS (
			SELECT workflow.id AS workflow_id, workflow.workspace_id, mention.value #>> '{}' AS stale_id
			FROM workflows AS workflow
			CROSS JOIN LATERAL (VALUES (workflow.draft_json), (workflow.published_json)) AS definition (value)
			CROSS JOIN LATERAL (
				SELECT jsonb_path_query(definition.value, '$.source.rendition_ids[*]')
				UNION ALL
				SELECT jsonb_path_query(definition.value, '$.**.rendition_id.literal')
			) AS mention (value)
		)
		SELECT DISTINCT mentioned.workflow_id, mentioned.stale_id, live.id AS live_id
		FROM mentioned
		JOIN publication_authorizations AS receipt
			ON receipt.rendition_id = mentioned.stale_id AND receipt.workspace_id = mentioned.workspace_id
		JOIN renditions AS live
			ON live.publication_id = receipt.publication_id
			AND live.social_account_id = receipt.social_account_id
			AND live.target_key = receipt.target_key
		WHERE NOT EXISTS (SELECT 1 FROM renditions WHERE renditions.id = mentioned.stale_id)
	LOOP
		UPDATE workflows SET
			draft_json = replace(draft_json::text, to_json(reference.stale_id)::text, to_json(reference.live_id)::text)::jsonb,
			published_json = replace(published_json::text, to_json(reference.stale_id)::text, to_json(reference.live_id)::text)::jsonb,
			source_started_at = CASE
				WHEN published_json @> jsonb_build_object('source', jsonb_build_object('rendition_ids', jsonb_build_array(reference.stale_id)))
				THEN CURRENT_TIMESTAMP ELSE source_started_at END
		WHERE id = reference.workflow_id;
	END LOOP;
END $$;
