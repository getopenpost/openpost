package database_test

import (
	"os"
	"testing"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type themeAssignment struct {
	WorkspaceID      string `bun:"workspace_id"`
	ReferenceKind    string `bun:"reference_kind"`
	ReferenceID      string `bun:"reference_id"`
	ReferenceVersion int    `bun:"reference_version"`
}

type themeDefault struct {
	OrganizationID string `bun:"organization_id"`
	Kind           string `bun:"default_reference_kind"`
	ID             string `bun:"default_reference_id"`
	Version        int    `bun:"default_reference_version"`
}

func themeReferences(t *testing.T, db *bun.DB) ([]themeAssignment, []themeDefault) {
	t.Helper()
	var assignments []themeAssignment
	require.NoError(t, db.NewRaw(`SELECT workspace_id, reference_kind, reference_id, reference_version
		FROM workspace_theme_assignments ORDER BY workspace_id`).Scan(t.Context(), &assignments))
	var defaults []themeDefault
	require.NoError(t, db.NewRaw(`SELECT organization_id, default_reference_kind, default_reference_id, default_reference_version
		FROM organization_theme_settings ORDER BY organization_id`).Scan(t.Context(), &defaults))
	return assignments, defaults
}

// A v7 database from before migration 185 still points at the retired
// built-in themes; 0063 moves it onto the five-palette catalogue.
func TestMigrateMovesRetiredBuiltInThemeReferences(t *testing.T) {
	t.Parallel()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	seedV7Database(t, db, 184)
	ctx := t.Context()

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`)
	require.NoError(t, err)
	for _, organization := range []string{"org-1", "org-calm", "org-custom", "org-moss", "org-studio"} {
		_, err = db.ExecContext(ctx, `INSERT INTO organizations (id, name, created_by) VALUES (?, ?, 'user-1')`, organization, organization)
		require.NoError(t, err)
	}
	for _, assignment := range []themeAssignment{
		{"ws-calm", "built_in", "calm", 1},
		{"ws-custom", "custom", "theme-1", 2},
		{"ws-ferrari", "built_in", "ferrari", 1},
		{"ws-moss", "built_in", "dither-moss", 1},
		{"ws-studio", "built_in", "studio", 2},
		{"ws-workshop", "built_in", "workshop", 3},
	} {
		_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, organization_id, name) VALUES (?, 'org-1', ?)`, assignment.WorkspaceID, assignment.WorkspaceID)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO workspace_theme_assignments
			(workspace_id, organization_id, reference_kind, reference_id, reference_version, updated_by)
			VALUES (?, 'org-1', ?, ?, ?, 'user-1')`,
			assignment.WorkspaceID, assignment.ReferenceKind, assignment.ReferenceID, assignment.ReferenceVersion)
		require.NoError(t, err)
	}
	for _, setting := range []themeDefault{
		{"org-calm", "built_in", "calm", 2},
		{"org-custom", "custom", "theme-1", 2},
		{"org-moss", "built_in", "dither-moss", 2},
		{"org-studio", "built_in", "studio", 2},
	} {
		_, err = db.ExecContext(ctx, `INSERT INTO organization_theme_settings
			(organization_id, default_reference_kind, default_reference_id, default_reference_version)
			VALUES (?, ?, ?, ?)`, setting.OrganizationID, setting.Kind, setting.ID, setting.Version)
		require.NoError(t, err)
	}

	require.NoError(t, database.Migrate(ctx, db))

	wantAssignments := []themeAssignment{
		{"ws-custom", "custom", "theme-1", 2},
		{"ws-moss", "built_in", "moss", 1},
		{"ws-studio", "built_in", "studio", 3},
		{"ws-workshop", "built_in", "workshop", 4},
	}
	wantDefaults := []themeDefault{
		{"org-calm", "built_in", "workshop", 4},
		{"org-custom", "custom", "theme-1", 2},
		{"org-moss", "built_in", "moss", 1},
		{"org-studio", "built_in", "studio", 3},
	}
	assignments, defaults := themeReferences(t, db)
	require.Equal(t, wantAssignments, assignments, "retired built-ins follow the organization default again")
	require.Equal(t, wantDefaults, defaults)

	// A database v7 already moved (migration 185) runs 0063 again unchanged.
	consolidation, err := os.ReadFile("schema/0063_theme_catalogue_consolidation.sql")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, string(consolidation))
	require.NoError(t, err)
	assignments, defaults = themeReferences(t, db)
	require.Equal(t, wantAssignments, assignments)
	require.Equal(t, wantDefaults, defaults)
}
