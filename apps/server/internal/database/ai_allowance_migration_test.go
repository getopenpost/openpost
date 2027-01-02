package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/stretchr/testify/require"
)

// A run that a source started before the upgrade still leaves the last of the
// AI allowance to people.
func TestMigrateMarksRunsASourceStarted(t *testing.T) {
	t.Parallel()
	db := newV7Database(t, 185)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Org', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Studio')`,
		`INSERT INTO workflows (id, workspace_id, name, draft_json, created_at, updated_at) VALUES ('feed', 'ws-1', 'Feed', '{}', '2026-01-01', '2026-01-01')`,
		`INSERT INTO workflow_events (workflow_id, source_fingerprint, event_key, created_at) VALUES ('feed', 'f', 'one', '2026-01-02 10:00:00')`,
		`INSERT INTO workflow_runs (id, workflow_id, workspace_id, workflow_name, workflow_revision, mode, state, definition_json, authority_json, source_json, remaining_json, created_at, updated_at) VALUES
			('by source', 'feed', 'ws-1', 'Feed', 1, 'live', 'waiting', '{}', '{}', '{}', '[]', '2026-01-02 10:00:01', '2026-01-02'),
			('finished', 'feed', 'ws-1', 'Feed', 1, 'live', 'succeeded', '{}', '{}', '{}', '[]', '2026-01-02 10:00:01', '2026-01-02'),
			('by hand', 'feed', 'ws-1', 'Feed', 1, 'live', 'queued', '{}', '{}', '{}', '[]', '2026-01-02 10:05:00', '2026-01-02')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	require.NoError(t, database.Migrate(ctx, db))

	var automatic []string
	require.NoError(t, db.NewRaw(`SELECT run_id FROM workflow_ai_runs WHERE automatic ORDER BY run_id`).Scan(ctx, &automatic))
	require.Equal(t, []string{"by source"}, automatic)
}
