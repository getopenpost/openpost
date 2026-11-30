package handlers

import (
	"context"
	"database/sql"
	"testing"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// Reordering a thread rewrites segment positions in place. The positions are
// unique per Publication, so every step must commit cleanly and keep segment
// IDs, which destination outputs reference.
func TestPublicationSegmentReordersKeepIDsAndPositions(t *testing.T) {
	srv := newMCPTestServerOnDB(t, testdb.New(t), nil)
	ctx := t.Context()
	app := srv.handler.publicationHandler().publicationApplication()

	created, err := app.Create(ctx, "user-1", CreatePublicationBody{WorkspaceID: "ws-1", Segments: []PublicationSegmentInput{
		{Body: "A"}, {Body: "B"}, {Body: "C"},
	}})
	require.NoError(t, err)
	require.Len(t, created.Segments, 3)
	ids := map[string]string{}
	for _, segment := range created.Segments {
		ids[segment.Body] = segment.ID
	}
	revision := created.Revision

	steps := []struct {
		name   string
		bodies []string
	}{
		{name: "swap", bodies: []string{"B", "A", "C"}},
		{name: "move first to last", bodies: []string{"A", "C", "B"}},
		{name: "insert in the middle", bodies: []string{"A", "New", "C", "B"}},
		{name: "remove and reverse", bodies: []string{"B", "C", "A"}},
	}
	for _, step := range steps {
		inputs := make([]PublicationSegmentInput, 0, len(step.bodies))
		for _, body := range step.bodies {
			inputs = append(inputs, PublicationSegmentInput{ID: ids[body], Body: body})
		}
		require.NoError(t, app.Update(ctx, "user-1", created.ID, PublicationUpdateBody{ExpectedRevision: revision, Segments: inputs}), step.name)
		revision++

		var rows []models.PublicationSegment
		require.NoError(t, srv.db.NewSelect().Model(&rows).Where("publication_id = ?", created.ID).Order("position ASC").Scan(ctx))
		require.Len(t, rows, len(step.bodies), step.name)
		for position, row := range rows {
			require.Equal(t, position, row.Position, step.name)
			require.Equal(t, step.bodies[position], row.Body, step.name)
			if id, known := ids[row.Body]; known {
				require.Equal(t, id, row.ID, step.name)
			} else {
				ids[row.Body] = row.ID
			}
		}
	}
}

// Positions are checked at commit, so a transaction may pass through
// duplicates while it reorders, but it cannot commit them, and two
// transactions that each claim one position cannot both commit.
func TestSegmentPositionDuplicatesFailAtCommit(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Date(2026, 11, 30, 9, 0, 0, 0, time.UTC)
	_, err := db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "Workspace"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Publication{ID: "pub-1", WorkspaceID: "ws-1", CreatedAt: now, UpdatedAt: now}).Exec(ctx)
	require.NoError(t, err)
	segment := func(id string, position int) *models.PublicationSegment {
		return &models.PublicationSegment{ID: id, PublicationID: "pub-1", Position: position, SettingsJSON: "{}", CreatedAt: now, UpdatedAt: now}
	}
	_, err = db.NewInsert().Model(segment("seg-0", 0)).Exec(ctx)
	require.NoError(t, err)

	duplicate, err := db.BeginTx(ctx, nil)
	require.NoError(t, err)
	_, err = duplicate.NewInsert().Model(segment("seg-dup", 0)).Exec(ctx)
	require.NoError(t, err, "the check is deferred to commit")
	require.True(t, database.IsUniqueViolation(duplicate.Commit(), "publication_segments_position_idx"))

	first, err := db.BeginTx(ctx, &sql.TxOptions{})
	require.NoError(t, err)
	second, err := db.BeginTx(ctx, &sql.TxOptions{})
	require.NoError(t, err)
	_, err = first.NewInsert().Model(segment("seg-first", 1)).Exec(ctx)
	require.NoError(t, err)
	_, err = second.NewInsert().Model(segment("seg-second", 1)).Exec(ctx)
	require.NoError(t, err)
	require.NoError(t, first.Commit())
	require.True(t, database.IsUniqueViolation(second.Commit(), "publication_segments_position_idx"))

	count, err := db.NewSelect().Model((*models.PublicationSegment)(nil)).Where("publication_id = ?", "pub-1").Count(context.Background())
	require.NoError(t, err)
	require.EqualValues(t, 2, count)
}
