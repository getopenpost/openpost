-- Who a person on a network is to this workspace is read from what they wrote.
-- The header of every open conversation asks for one person, so the answer must
-- come from an index however large the inbox is.
CREATE INDEX engagement_items_author_idx
	ON engagement_items (workspace_id, platform, author_remote_id, (COALESCE(remote_created_at, created_at)))
	WHERE NOT is_ours AND author_remote_id <> '';
CREATE INDEX conversations_counterpart_idx
	ON conversations (workspace_id, platform, counterpart_remote_id)
	WHERE counterpart_remote_id <> '';

-- What this workspace answered. The job that carried a reply is pruned after a
-- month, and with it went the only copy of the words.
ALTER TABLE engagement_items ADD COLUMN reply_text text NOT NULL DEFAULT '';

UPDATE engagement_items SET reply_text = sent.message
FROM (
	SELECT DISTINCT ON (payload->>'item_id') payload->>'item_id' AS item_id, payload->>'message' AS message
	FROM jobs
	WHERE type IN ('engagement_action', 'engagement_review_action') AND status = 'completed'
		AND payload->>'action' IN ('reply', 'private_reply') AND COALESCE(payload->>'message', '') <> ''
	ORDER BY payload->>'item_id', run_at DESC
) AS sent
WHERE engagement_items.id = sent.item_id AND engagement_items.replied_at IS NOT NULL;

-- One line about a person, written by hand and shared by the workspace. A person
-- is one identity on one network; network_scope is the server address on
-- networks where ids are only unique within a server.
CREATE TABLE person_notes (
	workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
	platform text NOT NULL,
	network_scope text NOT NULL DEFAULT '',
	remote_id text NOT NULL CHECK (remote_id <> ''),
	body text NOT NULL CHECK (body <> '' AND char_length(body) <= 280),
	revision integer NOT NULL DEFAULT 1,
	updated_by_user_id text REFERENCES users(id) ON DELETE SET NULL,
	created_at timestamptz NOT NULL DEFAULT now(),
	updated_at timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (workspace_id, platform, network_scope, remote_id)
);
