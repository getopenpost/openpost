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
		return trimHistory(ctx, tx, "cut", oneDocument*2)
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
