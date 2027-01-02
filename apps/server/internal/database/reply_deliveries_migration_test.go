package database_test

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Only a delivery that tells of a reply goes. The post it stood for keeps its
// own status, identity and address.
func TestMigrationRemovesRepliesFromDeliveries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user', 'owner@example.test', now())`,
		`INSERT INTO workspaces (id, name) VALUES ('ws', 'Studio')`,
		`INSERT INTO social_accounts (id, workspace_id, platform, account_id, access_token_encrypted, slug) VALUES ('x', 'ws', 'x', 'x', '', 'x')`,
		`INSERT INTO publications (id, workspace_id, created_by, title, source_content) VALUES ('post', 'ws', 'user', 'Launch', 'Launch')`,
		`INSERT INTO renditions (id, publication_id, social_account_id, platform, profile, output_profile, target_key, status, external_id, external_url)
			SELECT name, 'post', 'x', 'x', 'short_text', 'x.post', name, 'published', name, 'https://x.com/openpost/status/' || name FROM unnest(ARRAY['answered', 'plain']) AS name`,
		`INSERT INTO publication_authorizations (id, batch_id, workspace_id, publication_id, rendition_id, action, actor_origin, actor_user_id, publication_revision, social_account_id, target_key, scheduled_at, content_hash, media_hash, settings_hash, policy_mode, confirmed_at)
			SELECT name, name, 'ws', 'post', name, 'publish', 'worker', 'user', 1, 'x', name, now(), 'sha256:c', 'sha256:m', 'sha256:s', 'immediate', now() FROM unnest(ARRAY['answered', 'plain']) AS name`,
		`INSERT INTO provider_write_attempts (id, operation_id, attempt_number, authorization_id, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, operation, payload_fingerprint, status, submission_state, retry_safety)
			SELECT name || '-' || operation, name || '-' || operation, 1, name, 'ws', 'post', name, 'x', name, 'x', operation, 'sha256:p', 'accepted', 'accepted', 'never'
			FROM (VALUES ('answered', 'publish'), ('answered', 'reply'), ('plain', 'publish')) AS written (name, operation)`,
		`INSERT INTO provider_deliveries (id, workspace_id, publication_id, rendition_id, social_account_id, target_key, provider, state, current_attempt_id, current_attempt_number, current_attempt_created_at)
			SELECT name, 'ws', 'post', name, 'x', name, 'x', 'live', attempt, 1, now() FROM (VALUES ('answered', 'answered-reply'), ('plain', 'plain-publish')) AS current (name, attempt)`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}
	migration, err := os.ReadFile("schema/0146_reply_deliveries.sql")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, string(migration))
	require.NoError(t, err)

	var deliveries, posts []string
	require.NoError(t, db.NewRaw(`SELECT rendition_id FROM provider_deliveries`).Scan(ctx, &deliveries))
	require.Equal(t, []string{"plain"}, deliveries)
	require.NoError(t, db.NewRaw(`SELECT concat_ws('|', id, status, external_url) FROM renditions ORDER BY id`).Scan(ctx, &posts))
	require.Equal(t, []string{
		"answered|published|https://x.com/openpost/status/answered",
		"plain|published|https://x.com/openpost/status/plain",
	}, posts)
}
