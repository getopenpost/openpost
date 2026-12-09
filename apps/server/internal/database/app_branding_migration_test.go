package database_test

import (
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Organization branding keeps its name, logo and visibility; workspace
// overrides, dark logos and wordmarks go, and their stored images are queued
// for deletion.
func TestMigrateFoldsAppBrandingIntoOneOrganizationProfile(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	seedV7Database(t, db, 185)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-on', 'On', 'user-1'), ('org-reset', 'Reset', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-on', 'Client')`,
		`INSERT INTO app_branding_profiles (scope_id, organization_id, workspace_id, revision, profile_json, allow_workspace_override, updated_by) VALUES
			('organization:org-on', 'org-on', NULL, 3, '{"display_name":"Studio","logo":{"id":"logo-1"},"dark_logo":{"id":"dark-1"},"wordmark":{"id":"mark-1"}}', true, 'user-1'),
			('organization:org-reset', 'org-reset', NULL, 2, 'null', false, 'user-1'),
			('workspace:ws-1', 'org-on', 'ws-1', 1, '{"display_name":"Client","logo":{"id":"client-1"}}', false, 'user-1')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err)
	}

	require.NoError(t, database.Migrate(ctx, db))

	type profile struct {
		OrganizationID string `bun:"organization_id"`
		Revision       int    `bun:"revision"`
		Profile        string `bun:"profile"`
		Enabled        bool   `bun:"enabled"`
	}
	var profiles []profile
	require.NoError(t, db.NewRaw(`SELECT organization_id, revision, profile_json::text AS profile, enabled
		FROM app_branding_profiles ORDER BY organization_id`).Scan(ctx, &profiles))
	require.Equal(t, []profile{
		{"org-on", 3, `{"logo": {"id": "logo-1"}, "display_name": "Studio"}`, true},
		{"org-reset", 2, `{}`, false},
	}, profiles)

	var keys []string
	require.NoError(t, db.NewRaw(`SELECT jsonb_array_elements_text(payload -> 'keys') FROM jobs
		WHERE type = 'storage_delete' ORDER BY 1`).Scan(ctx, &keys))
	require.Equal(t, []string{
		"app-branding/org-on/client-1.png",
		"app-branding/org-on/dark-1.png",
		"app-branding/org-on/mark-1.png",
	}, keys)
}
