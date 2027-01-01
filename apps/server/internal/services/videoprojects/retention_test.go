package videoprojects

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestHistoryStorageBudgetAndExpiry(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC()
	for _, row := range []any{
		&models.User{ID: "editor", Email: "editor@example.com"},
		&models.Workspace{ID: "studio", Name: "Studio"},
		&models.VideoProject{ID: "cut", WorkspaceID: "studio", Name: "Cut", HeadRevision: 7, CreatedByUserID: "editor", UpdatedByUserID: "editor"},
		&models.VideoProjectCheckpoint{ID: "approved", Name: "Approved", ProjectID: "cut", Revision: 1, CreatedByUserID: "editor"},
		&models.VideoProjectConflict{ID: "phone", ProjectID: "cut", Name: "Phone", BaseRevision: 2, HeadRevision: 3, MutationID: "phone", AuthorUserID: "editor"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	var rows []models.VideoProjectRevision
	for i := 1; i <= 7; i++ {
		rows = append(rows, models.VideoProjectRevision{ID: fmt.Sprint(i), ProjectID: "cut", Revision: int64(i), Kind: "autosave",
			DocumentJSON: `{"name":"launch"}`, AuthorUserID: "editor", ExpiresAt: now.Add(-time.Hour)})
	}
	_, err := db.NewInsert().Model(&rows).Exec(ctx)
	require.NoError(t, err)
	var oneDocument int
	require.NoError(t, db.NewSelect().Model((*models.VideoProjectRevision)(nil)).ColumnExpr("pg_column_size(document_json)").Where("revision = 6").Scan(ctx, &oneDocument))
	kept := func() []int64 {
		var kept []int64
		require.NoError(t, db.NewSelect().Model((*models.VideoProjectRevision)(nil)).Column("revision").Order("revision").Scan(ctx, &kept))
		return kept
	}
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		return trimHistory(ctx, tx, "cut", now, oneDocument*2)
	}))
	require.Equal(t, []int64{1, 2, 3, 5, 6, 7}, kept())

	// An in-flight save could be pinning a revision for a new conflict.
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, writer bun.Tx) error {
		if _, err := lockProject(ctx, writer, "studio", "cut"); err != nil {
			return err
		}
		return db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, sweep bun.Tx) error {
			return PruneExpiredRevisions(ctx, sweep, "studio", now)
		})
	}))
	require.Equal(t, []int64{1, 2, 3, 5, 6, 7}, kept())
	require.NoError(t, db.RunInTx(ctx, &sql.TxOptions{}, func(ctx context.Context, tx bun.Tx) error {
		return PruneExpiredRevisions(ctx, tx, "studio", now)
	}))
	require.Equal(t, []int64{1, 2, 3, 7}, kept())
}

func TestHistoryThinsByAgeAndBoundsDeletes(t *testing.T) {
	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(6 * time.Hour)
	for _, row := range []any{
		&models.User{ID: "editor", Email: "editor@example.com"},
		&models.Workspace{ID: "studio", Name: "Studio"},
		&models.VideoProject{ID: "cut", WorkspaceID: "studio", Name: "Cut", HeadRevision: 601, CreatedByUserID: "editor", UpdatedByUserID: "editor"},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	var rows []models.VideoProjectRevision
	for i := 1; i <= 601; i++ {
		at := now.Add(-time.Duration(601-i) * time.Second)
		if i <= 8 {
			at = now.Add(-time.Duration([]int{72, 71, 66, 65, 21, 20, 19, 18}[i-1]) * time.Hour)
		}
		if i == 6 || i == 8 {
			at = rows[i-2].CreatedAt.Add(time.Minute)
		}
		device := ""
		if i == 1 || i == 3 {
			device = "tablet"
		}
		rows = append(rows, models.VideoProjectRevision{ID: fmt.Sprint(i), ProjectID: "cut", Revision: int64(i), Kind: "autosave", AuthorUserID: "editor", DocumentJSON: `{"name":"launch"}`, CreatedAt: at, ExpiresAt: at.Add(30 * 24 * time.Hour), DeviceID: device})
	}
	reset := func() {
		_, err := db.NewDelete().Model((*models.VideoProjectRevision)(nil)).Where("project_id = 'cut'").Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&rows).Exec(ctx)
		require.NoError(t, err)
	}
	reset()
	kept := func() []int64 {
		var kept []int64
		require.NoError(t, db.NewSelect().Model((*models.VideoProjectRevision)(nil)).Column("revision").Order("revision").Scan(ctx, &kept))
		return kept
	}
	trim := func() {
		require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return trimHistory(ctx, tx, "cut", now, maxHistoryBytes) }))
	}
	trim()
	first := kept()
	require.Equal(t, 345, len(first))
	require.Equal(t, []int64{2, 3, 4, 6, 8, 262}, first[:6])
	trim()
	last := kept()
	require.Equal(t, 134, len(last))
	require.Equal(t, []int64{2, 3, 4, 6, 8, 473}, last[:6])
	require.Equal(t, int64(601), last[len(last)-1])
	// Only the samples that survive thinning spend the storage budget.
	var one int
	require.NoError(t, db.NewSelect().Model((*models.VideoProjectRevision)(nil)).ColumnExpr("pg_column_size(document_json)").Where("revision = 6").Scan(ctx, &one))
	reset()
	for range 2 {
		require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error { return trimHistory(ctx, tx, "cut", now, 129*one) }))
	}
	require.Equal(t, []int64{3, 8, 473}, kept()[:3])
	reset()
	require.NoError(t, db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		return PruneExpiredRevisions(ctx, tx, "studio", now.Add(31*24*time.Hour))
	}))
	require.Len(t, kept(), 345)
	require.Equal(t, []int64{3, 258}, kept()[:2])
}
