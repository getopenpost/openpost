package migrations

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func TestThemeCatalogueConsolidationMovesRetiredBuiltInReferences(t *testing.T) {
	t.Parallel()
	db := newMigrationsTestDB(t)
	require.NoError(t, runTestMigrations(t, db))
	ctx := t.Context()

	// Seed references from the previous catalogue, then replay migration 185
	// as an upgrading instance would.
	_, err := db.ExecContext(ctx, "PRAGMA foreign_keys=OFF")
	require.NoError(t, err)
	workspaces := []struct {
		id, referenceKind, referenceID string
		version                        int
	}{
		{"ws-moss", "built_in", "dither-moss", 1},
		{"ws-studio", "built_in", "studio", 2},
		{"ws-workshop", "built_in", "workshop", 3},
		{"ws-calm", "built_in", "calm", 1},
		{"ws-ferrari", "built_in", "ferrari", 1},
		{"ws-custom", "custom", "theme-1", 2},
	}
	for _, workspace := range workspaces {
		_, err = db.NewInsert().Model(&models.Workspace{ID: workspace.id, OrganizationID: "org-1", Name: workspace.id}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.ExecContext(ctx, `INSERT INTO workspace_theme_assignments
			(workspace_id, organization_id, reference_kind, reference_id, reference_version, updated_by)
			VALUES (?, 'org-1', ?, ?, ?, 'user-1')`, workspace.id, workspace.referenceKind, workspace.referenceID, workspace.version)
		require.NoError(t, err)
	}
	organizations := []struct{ id, referenceKind, referenceID string }{
		{"org-calm", "built_in", "calm"},
		{"org-moss", "built_in", "dither-moss"},
		{"org-studio", "built_in", "studio"},
		{"org-custom", "custom", "theme-1"},
	}
	for _, organization := range organizations {
		_, err = db.ExecContext(ctx, `INSERT INTO organization_theme_settings
			(organization_id, default_reference_kind, default_reference_id, default_reference_version)
			VALUES (?, ?, ?, 2)`, organization.id, organization.referenceKind, organization.referenceID)
		require.NoError(t, err)
	}
	_, err = db.ExecContext(ctx, "PRAGMA foreign_keys=ON")
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "DELETE FROM schema_migrations WHERE version = 185")
	require.NoError(t, err)
	require.NoError(t, runTestMigrations(t, db))

	type assignment struct {
		WorkspaceID      string `bun:"workspace_id"`
		ReferenceKind    string `bun:"reference_kind"`
		ReferenceID      string `bun:"reference_id"`
		ReferenceVersion int    `bun:"reference_version"`
	}
	var assignments []assignment
	require.NoError(t, db.NewSelect().TableExpr("workspace_theme_assignments").
		Column("workspace_id", "reference_kind", "reference_id", "reference_version").
		OrderExpr("workspace_id").Scan(ctx, &assignments))
	require.Equal(t, []assignment{
		{"ws-custom", "custom", "theme-1", 2},
		{"ws-moss", "built_in", "moss", 1},
		{"ws-studio", "built_in", "studio", 3},
		{"ws-workshop", "built_in", "workshop", 4},
	}, assignments, "retired built-ins follow the organization default again")

	type settings struct {
		OrganizationID string `bun:"organization_id"`
		Kind           string `bun:"default_reference_kind"`
		ID             string `bun:"default_reference_id"`
		Version        int    `bun:"default_reference_version"`
	}
	var defaults []settings
	require.NoError(t, db.NewSelect().TableExpr("organization_theme_settings").
		Column("organization_id", "default_reference_kind", "default_reference_id", "default_reference_version").
		OrderExpr("organization_id").Scan(ctx, &defaults))
	require.Equal(t, []settings{
		{"org-calm", "built_in", "workshop", 4},
		{"org-custom", "custom", "theme-1", 2},
		{"org-moss", "built_in", "moss", 1},
		{"org-studio", "built_in", "studio", 3},
	}, defaults)
}
