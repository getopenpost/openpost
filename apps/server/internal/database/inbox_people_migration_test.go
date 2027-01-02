package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/stretchr/testify/require"
)

// Only the copy of a LinkedIn name leaves a notice. Its other facts and the
// notices of other networks stay as they were.
func TestMigrateRemovesCopiedLinkedInNames(t *testing.T) {
	t.Parallel()
	db := newV7Database(t, 185)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Org', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Studio')`,
		`INSERT INTO user_notifications (id, user_id, workspace_id, type, title, payload_json) VALUES
			('linkedin', 'user-1', 'ws-1', 'new_engagement', 'New reply', '{"provider":"linkedin","author_name":"Ana","engagement_id":"1"}'),
			('bluesky', 'user-1', 'ws-1', 'new_engagement', 'New reply', '{"provider":"bluesky","author_name":"Rui","engagement_id":"2"}')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	require.NoError(t, database.Migrate(ctx, db))

	payload := func(id string) (stored string) {
		require.NoError(t, db.NewRaw(`SELECT payload_json::text FROM user_notifications WHERE id = ?`, id).Scan(ctx, &stored))
		return stored
	}
	require.JSONEq(t, `{"provider":"linkedin","engagement_id":"1"}`, payload("linkedin"))
	require.JSONEq(t, `{"provider":"bluesky","author_name":"Rui","engagement_id":"2"}`, payload("bluesky"))
}
