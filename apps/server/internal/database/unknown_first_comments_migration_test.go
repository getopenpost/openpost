package database_test

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Only a claim that no worker can still be sending gets its unknown outcome.
func TestMigrationSettlesFirstCommentsWhoseAnswerNeverCame(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user', 'owner@example.test', now())`,
		`INSERT INTO workspaces (id, name) VALUES ('ws', 'Studio')`,
		`INSERT INTO social_accounts (id, workspace_id, platform, account_id, access_token_encrypted, slug) VALUES ('ig', 'ws', 'instagram', 'ig', '', 'ig')`,
		`INSERT INTO publications (id, workspace_id, created_by, title, source_content) VALUES ('post', 'ws', 'user', 'Launch', 'Launch')`,
		`INSERT INTO publication_segments (id, publication_id, position, body) VALUES ('source', 'post', 0, 'Launch')`,
		`INSERT INTO renditions (id, publication_id, social_account_id, platform, profile, output_profile, target_key, status) VALUES ('rendition', 'post', 'ig', 'instagram', 'feed_media', 'instagram.feed', 'instagram', 'published')`,
		`INSERT INTO rendition_segments (id, rendition_id, publication_segment_id, position, body, status, external_id)
			SELECT name, 'rendition', 'source', position, 'Launch', 'published', name FROM unnest(ARRAY['stuck', 'sending', 'sent', 'refused']) WITH ORDINALITY AS segment (name, position)`,
		`INSERT INTO rendition_first_comments (rendition_segment_id, status, external_id, error_message, error_kind, error_code, updated_at) VALUES
			('stuck', 'publishing', '', '', '', '', now() - interval '2 hours'),
			('sending', 'publishing', '', '', '', '', now() - interval '30 minutes'),
			('sent', 'published', 'comment-1', '', '', '', now() - interval '2 hours'),
			('refused', 'failed', '', 'Instagram refused it.', 'validation', 'meta:1', now() - interval '2 hours')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}
	migration, err := os.ReadFile("schema/0130_settle_unknown_first_comments.sql")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, string(migration))
	require.NoError(t, err)

	var comments []string
	require.NoError(t, db.NewRaw(`SELECT concat_ws('|', rendition_segment_id, status, external_id, error_kind, error_code, error_message) FROM rendition_first_comments ORDER BY 1`).Scan(ctx, &comments))
	require.Equal(t, []string{
		"refused|failed||validation|meta:1|Instagram refused it.",
		"sending|publishing||||",
		"sent|published|comment-1|||",
		"stuck|failed||unknown|ambiguous_provider_write|The provider did not confirm the first comment. Check the post before you add it yourself.",
	}, comments)
}
