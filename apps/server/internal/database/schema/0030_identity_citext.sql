-- Emails, usernames, invitation emails and Social Set names compare without
-- case. citext makes the unique keys enforce that and lets equality lookups
-- use them, so queries no longer wrap columns in LOWER().
--
-- Emails and Social Set names that differ only in case would violate the
-- new unique keys. They are separate accounts or sets that someone must merge
-- or rename deliberately, so the migration stops and names the counts
-- instead of choosing a winner. Usernames already had a lower() unique index.
DO $$
DECLARE
	email_duplicates bigint;
	social_set_duplicates bigint;
BEGIN
	SELECT count(*) INTO email_duplicates
	FROM (SELECT 1 FROM users GROUP BY lower(email) HAVING count(*) > 1) duplicate;
	SELECT count(*) INTO social_set_duplicates
	FROM (SELECT 1 FROM social_sets GROUP BY workspace_id, lower(name) HAVING count(*) > 1) duplicate;
	IF email_duplicates + social_set_duplicates > 0 THEN
		RAISE EXCEPTION 'case-insensitive duplicates block the citext migration: % user email(s), % Social Set name(s)',
			email_duplicates, social_set_duplicates
			USING HINT = 'Merge or rename the rows that differ only in letter case (for example SELECT lower(email), count(*) FROM users GROUP BY 1 HAVING count(*) > 1), then start OpenPost again.';
	END IF;
END
$$;

-- The lower(username) expression index becomes a plain unique index on the
-- citext column. Empty usernames stay unconstrained.
DROP INDEX idx_users_username_unique;

ALTER TABLE users
	ALTER COLUMN username DROP DEFAULT,
	ALTER COLUMN email TYPE citext,
	ALTER COLUMN username TYPE citext,
	ALTER COLUMN username SET DEFAULT '';

CREATE UNIQUE INDEX users_username_key ON users (username) WHERE username <> '';

ALTER TABLE workspace_invitations ALTER COLUMN email TYPE citext;
ALTER TABLE organization_invitations ALTER COLUMN email TYPE citext;
ALTER TABLE social_sets ALTER COLUMN name TYPE citext;
