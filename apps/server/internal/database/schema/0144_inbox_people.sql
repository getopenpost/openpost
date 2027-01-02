-- LinkedIn lists comments without names, and lets an app keep the name, handle
-- and picture of a member for a day. Until when a row may hold them, or until
-- when nobody needs to ask LinkedIn for them again. Empty on other networks.
ALTER TABLE engagement_items ADD COLUMN author_known_until timestamptz;

CREATE INDEX engagement_items_linkedin_names_idx ON engagement_items (workspace_id)
	WHERE platform = 'linkedin' AND (author_name <> '' OR author_handle <> '' OR author_avatar_url <> '');

-- A notice reads the name from the comment itself, so its own copy goes.
UPDATE user_notifications SET payload_json = payload_json - 'author_name'
WHERE type = 'new_engagement' AND payload_json->>'provider' = 'linkedin' AND payload_json->>'author_name' IS NOT NULL;

-- One X read now covers many posts of an account. The account remembers when
-- it was last read, when its turn comes again, and a read that has more pages.
ALTER TABLE x_engagement_read_budgets
	ADD COLUMN last_read_at timestamptz,
	ADD COLUMN next_read_at timestamptz,
	ADD COLUMN continuation text NOT NULL DEFAULT '';
