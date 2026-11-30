package database_test

import (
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

// seedThemeReferences opens a v7 database at latestMigration holding the
// given workspace assignments and organization defaults.
func seedThemeReferences(t *testing.T, latestMigration int64, assignments []themeAssignment, defaults []themeDefault) *bun.DB {
	t.Helper()
	db := testdb.Open(t, testdb.NewEmptyURL(t))
	seedV7Database(t, db, latestMigration)
	ctx := t.Context()

	_, err := db.ExecContext(ctx, `INSERT INTO users (id, email, created_at) VALUES ('user-1', 'owner@example.test', now())`)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, `INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'org-1', 'user-1')`)
	require.NoError(t, err)
	for _, setting := range defaults {
		_, err = db.ExecContext(ctx, `INSERT INTO organizations (id, name, created_by) VALUES (?, ?, 'user-1') ON CONFLICT DO NOTHING`,
			setting.OrganizationID, setting.OrganizationID)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO organization_theme_settings
			(organization_id, default_reference_kind, default_reference_id, default_reference_version)
			VALUES (?, ?, ?, ?)`, setting.OrganizationID, setting.Kind, setting.ID, setting.Version)
		require.NoError(t, err)
	}
	for _, assignment := range assignments {
		_, err = db.ExecContext(ctx, `INSERT INTO workspaces (id, organization_id, name) VALUES (?, 'org-1', ?)`, assignment.WorkspaceID, assignment.WorkspaceID)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO workspace_theme_assignments
			(workspace_id, organization_id, reference_kind, reference_id, reference_version, updated_by)
			VALUES (?, 'org-1', ?, ?, ?, 'user-1')`,
			assignment.WorkspaceID, assignment.ReferenceKind, assignment.ReferenceID, assignment.ReferenceVersion)
		require.NoError(t, err)
	}
	return db
}

// A v7 database from before migration 185 still points at the themes that
// came before the five palettes; 0063 and then 0071 move it onto the
// style-and-colour catalogue.
func TestMigrateMovesPrePaletteBuiltInThemeReferences(t *testing.T) {
	t.Parallel()
	db := seedThemeReferences(t, 184,
		[]themeAssignment{
			{"ws-calm", "built_in", "calm", 1},
			{"ws-custom", "custom", "theme-1", 2},
			{"ws-ferrari", "built_in", "ferrari", 1},
			{"ws-moss", "built_in", "dither-moss", 1},
			{"ws-studio", "built_in", "studio", 2},
			{"ws-workshop", "built_in", "workshop", 3},
		},
		[]themeDefault{
			{"org-calm", "built_in", "calm", 2},
			{"org-custom", "custom", "theme-1", 2},
			{"org-moss", "built_in", "dither-moss", 2},
			{"org-studio", "built_in", "studio", 2},
		})

	require.NoError(t, database.Migrate(t.Context(), db))

	assignments, defaults := themeReferences(t, db)
	require.Equal(t, []themeAssignment{
		{"ws-custom", "custom", "theme-1", 2},
		{"ws-moss", "built_in", "dither-green", 1},
		{"ws-studio", "built_in", "dither-blue", 1},
		{"ws-workshop", "built_in", "dither-orange", 1},
	}, assignments, "retired built-ins without a successor follow the organization default again")
	require.Equal(t, []themeDefault{
		{"org-calm", "built_in", "dither-orange", 1},
		{"org-custom", "custom", "theme-1", 2},
		{"org-moss", "built_in", "dither-green", 1},
		{"org-studio", "built_in", "dither-blue", 1},
	}, defaults)
}

// A v7.45 database (migration 185 applied) uses the five palettes, which were
// all the dithered style; each moves to Dithered in its own colour.
func TestMigrateMovesPaletteThemeReferencesToDitheredColors(t *testing.T) {
	t.Parallel()
	db := seedThemeReferences(t, 185,
		[]themeAssignment{
			{"ws-custom", "custom", "theme-1", 2},
			{"ws-graphite", "built_in", "graphite", 1},
			{"ws-iris", "built_in", "iris", 1},
			{"ws-moss", "built_in", "moss", 1},
			{"ws-studio", "built_in", "studio", 3},
			{"ws-workshop", "built_in", "workshop", 4},
		},
		[]themeDefault{
			{"org-custom", "custom", "theme-1", 2},
			{"org-graphite", "built_in", "graphite", 1},
			{"org-iris", "built_in", "iris", 1},
			{"org-workshop", "built_in", "workshop", 4},
		})

	require.NoError(t, database.Migrate(t.Context(), db))

	assignments, defaults := themeReferences(t, db)
	require.Equal(t, []themeAssignment{
		{"ws-custom", "custom", "theme-1", 2},
		{"ws-graphite", "built_in", "dither-graphite", 1},
		{"ws-iris", "built_in", "dither-violet", 1},
		{"ws-moss", "built_in", "dither-green", 1},
		{"ws-studio", "built_in", "dither-blue", 1},
		{"ws-workshop", "built_in", "dither-orange", 1},
	}, assignments)
	require.Equal(t, []themeDefault{
		{"org-custom", "custom", "theme-1", 2},
		{"org-graphite", "built_in", "dither-graphite", 1},
		{"org-iris", "built_in", "dither-violet", 1},
		{"org-workshop", "built_in", "dither-orange", 1},
	}, defaults)
}
