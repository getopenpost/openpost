package handlers

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
	"github.com/uptrace/bun/dialect/pgdialect"
)

// requireNoReferences fails when any identifier-like column of any table
// still holds one of the deleted root ids. It reads the catalog, so a table
// added later is covered without listing it here. Tables in retained keep
// their rows on purpose (audit and billing evidence, finished jobs).
func requireNoReferences(t *testing.T, db *bun.DB, deletedIDs []string, retained ...string) {
	t.Helper()
	var columns []struct {
		Table  string `bun:"table_name"`
		Column string `bun:"column_name"`
	}
	require.NoError(t, db.NewRaw(`SELECT c.table_name, c.column_name
		FROM information_schema.columns AS c
		JOIN information_schema.tables AS t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
		WHERE c.table_schema = current_schema() AND t.table_type = 'BASE TABLE'
		  AND c.data_type IN ('text', 'character varying', 'citext')
		  AND (c.column_name = 'id' OR c.column_name LIKE '%\_id' OR c.column_name IN ('created_by', 'updated_by'))
		ORDER BY c.table_name, c.column_name`).Scan(t.Context(), &columns))
	require.NotEmpty(t, columns)
	leftovers := []string{}
	for _, column := range columns {
		if slices.Contains(retained, column.Table) {
			continue
		}
		var count int
		require.NoError(t, db.NewRaw("SELECT count(*) FROM ? WHERE ?::text = ANY(?)",
			bun.Ident(column.Table), bun.Ident(column.Column), pgdialect.Array(deletedIDs)).Scan(t.Context(), &count))
		if count > 0 {
			leftovers = append(leftovers, fmt.Sprintf("%s.%s: %d", column.Table, column.Column, count))
		}
	}
	require.Empty(t, leftovers, "rows still reference deleted records")
}

func TestDeletePublicationRemovesItsChildRecords(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServerOnDB(t, newHandlerSchemaTestDB(t), nil)
	ctx := t.Context()
	seedPipelinePublication(t, srv.db, models.PublicationStatusDraft)
	seedPipelineRendition(t, srv.db, "rendition-draft", "x:draft", models.RenditionStatusDraft, 0, time.Time{})
	now := time.Now().UTC()
	for _, model := range []any{
		&models.MediaAttachment{ID: "media-child", WorkspaceID: "ws-1", FilePath: "/uploads/child.jpg", MimeType: "image/jpeg", CreatedAt: now},
		&models.PublicationSegment{ID: "segment-child", PublicationID: pipelinePublicationID, Position: 0, Body: "Body", SettingsJSON: "{}"},
		&models.PublicationSegmentMedia{SegmentID: "segment-child", MediaID: "media-child", Role: "attachment", SettingsJSON: "{}"},
		&models.PublicationAsset{PublicationID: pipelinePublicationID, MediaID: "media-child"},
		&models.RenditionSegment{ID: "rendition-segment-child", RenditionID: "rendition-draft", PublicationSegmentID: "segment-child", SourceOverridesJSON: "[]", SettingsJSON: "{}"},
		&models.RenditionSegmentMedia{RenditionSegmentID: "rendition-segment-child", MediaID: "media-child", Role: "attachment", SettingsJSON: "{}"},
		&models.RenditionMedia{RenditionID: "rendition-draft", MediaID: "media-child", Role: "attachment"},
		&models.PublicationLifecycleEvent{ID: "event-child", WorkspaceID: "ws-1", PublicationID: pipelinePublicationID, RenditionID: "rendition-draft", Type: "created", MetadataJSON: "{}"},
	} {
		_, err := srv.db.NewInsert().Model(model).Exec(ctx)
		require.NoError(t, err)
	}

	require.NoError(t, srv.handler.publicationHandler().publicationApplication().Delete(ctx, "user-1", pipelinePublicationID, 1))

	requireNoReferences(t, srv.db, []string{pipelinePublicationID, "rendition-draft", "segment-child", "rendition-segment-child", "event-child"})
	require.Equal(t, 1, countRows[models.MediaAttachment](t, srv.db, "id = ?", "media-child"), "the Media Library keeps the file")
}
