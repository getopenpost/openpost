package workspacedeletion

import (
	"database/sql"
	"testing"

	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Designs protect the media they use (ON DELETE RESTRICT). Deleting their
// Workspace must still remove the media, the designs and their revisions.
func TestDeleteWorkspaceDataRemovesDesignsThatProtectMedia(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	for _, statement := range []string{
		`INSERT INTO users (id, email, password_hash) VALUES ('user-1', 'owner@example.com', 'x')`,
		`INSERT INTO organizations (id, name, created_by) VALUES ('org-1', 'Organization', 'user-1')`,
		`INSERT INTO workspaces (id, organization_id, name) VALUES ('ws-1', 'org-1', 'Workspace')`,
		`INSERT INTO media_attachments (id, workspace_id, file_path) VALUES ('media-1', 'ws-1', 'a.png')`,
		`INSERT INTO design_documents (id, workspace_id, created_by_id, title, width_px, height_px, cover_preview_media_id) VALUES ('design-1', 'ws-1', 'user-1', 'Design', 1, 1, 'media-1')`,
		`INSERT INTO design_pages (id, design_document_id, name, display_order) VALUES ('page-1', 'design-1', 'Page', 0)`,
		`INSERT INTO design_media_references (design_document_id, design_page_id, media_id) VALUES ('design-1', 'page-1', 'media-1')`,
		`INSERT INTO design_revisions (id, design_document_id, revision, kind, snapshot, created_by_id) VALUES ('revision-1', 'design-1', 1, 'manual', '{}', 'user-1')`,
		`INSERT INTO design_revision_media_references (revision_id, media_id) VALUES ('revision-1', 'media-1')`,
	} {
		_, err := db.ExecContext(ctx, statement)
		require.NoError(t, err, statement)
	}

	_, err := db.ExecContext(ctx, `DELETE FROM media_attachments WHERE id = 'media-1'`)
	require.Error(t, err, "a design still protects its media")

	tx, err := db.BeginTx(ctx, &sql.TxOptions{})
	require.NoError(t, err)
	require.NoError(t, DeleteWorkspaceData(ctx, tx, []string{"ws-1"}))
	require.NoError(t, tx.Commit())

	for _, table := range []string{"workspaces", "media_attachments", "design_documents", "design_pages", "design_revisions", "design_media_references", "design_revision_media_references"} {
		var count int
		require.NoError(t, db.QueryRowContext(ctx, "SELECT count(*) FROM "+table).Scan(&count))
		require.Zero(t, count, table)
	}
}
