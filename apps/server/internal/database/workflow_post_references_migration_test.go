package database_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/stretchr/testify/require"
)

// Workflows that lost their post when it was saved find it again through the
// publishing receipts. Everything else in a workflow stays as it was.
func TestMigrateReconnectsWorkflowsToTheirPost(t *testing.T) {
	t.Parallel()
	db := newV7Database(t, 185)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Org', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Studio')`,
		`INSERT INTO social_accounts (id, workspace_id, platform, account_id, access_token_encrypted, slug) VALUES ('ig', 'ws-1', 'instagram', 'ig', '', 'ig')`,
		`INSERT INTO publications (id, workspace_id, created_by, title, source_content) VALUES ('post', 'ws-1', 'user-1', 'Launch', 'Launch')`,
		`INSERT INTO renditions (id, publication_id, social_account_id, platform, profile, target_key) VALUES ('current', 'post', 'ig', 'instagram', 'short_video', 'instagram')`,
		`INSERT INTO publication_authorizations (id, batch_id, workspace_id, publication_id, rendition_id, action, actor_origin, actor_user_id, publication_revision, social_account_id, target_key, scheduled_at, content_hash, media_hash, settings_hash, policy_mode, confirmed_at)
			VALUES ('receipt', 'batch', 'ws-1', 'post', 'replaced', 'publish', 'legacy', 'user-1', 1, 'ig', 'instagram', now(), 'sha256:' || repeat('a', 64), 'sha256:' || repeat('b', 64), 'sha256:' || repeat('c', 64), 'scheduled', now())`,
		`INSERT INTO workflows (id, workspace_id, name, draft_json, published_json, source_started_at, created_at, updated_at) VALUES
			('lost', 'ws-1', 'Lost', '{"source":{"kind":"comment_received","rendition_ids":["replaced"],"keywords":["Playbook"]},"steps":[]}', '{"source":{"kind":"comment_received","rendition_ids":["replaced"]},"steps":[{"id":"r","kind":"reply","inputs":{"rendition_id":{"literal":"replaced"}}}]}', '2026-01-02', '2026-01-01', '2026-01-01'),
			('fine', 'ws-1', 'Fine', '{"source":{"kind":"comment_received","rendition_ids":["current"]}}', '{"source":{"kind":"comment_received","rendition_ids":["current"]}}', '2026-01-02', '2026-01-01', '2026-01-01'),
			('unknown', 'ws-1', 'Unknown', '{"source":{"kind":"comment_received","rendition_ids":["deleted"]}}', '{}', '2026-01-02', '2026-01-01', '2026-01-01')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	require.NoError(t, database.Migrate(ctx, db))

	workflow := func(id string) (draft, published string, startedAt time.Time) {
		require.NoError(t, db.NewRaw(`SELECT draft_json::text, published_json::text, source_started_at FROM workflows WHERE id = ?`, id).Scan(ctx, &draft, &published, &startedAt))
		return draft, published, startedAt
	}
	before := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	draft, published, startedAt := workflow("lost")
	require.JSONEq(t, `{"source":{"kind":"comment_received","rendition_ids":["current"],"keywords":["Playbook"]},"steps":[]}`, draft)
	require.JSONEq(t, `{"source":{"kind":"comment_received","rendition_ids":["current"]},"steps":[{"id":"r","kind":"reply","inputs":{"rendition_id":{"literal":"current"}}}]}`, published)
	require.WithinDuration(t, time.Now(), startedAt, time.Minute, "comments from before the repair stay unanswered")
	_, published, startedAt = workflow("fine")
	require.JSONEq(t, `{"source":{"kind":"comment_received","rendition_ids":["current"]}}`, published)
	require.True(t, startedAt.Equal(before))
	draft, _, startedAt = workflow("unknown")
	require.JSONEq(t, `{"source":{"kind":"comment_received","rendition_ids":["deleted"]}}`, draft)
	require.True(t, startedAt.Equal(before))
}
