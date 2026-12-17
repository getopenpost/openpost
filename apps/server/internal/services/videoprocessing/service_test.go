package videoprocessing

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestAnalysisSkipsUploadReservations(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "user", Email: "user@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "org", Name: "Org", CreatedByID: "user"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws", Name: "Workspace", OrganizationID: "org"}).Exec(ctx)
	require.NoError(t, err)
	media := []models.MediaAttachment{
		{ID: "retired", FileHash: "pending:retired", ProcessingStatus: "failed", AnalysisStatus: "pending"},
		{ID: "incomplete", FileHash: "pending:incomplete", ProcessingStatus: "processing", AnalysisStatus: "pending"},
		{ID: "finalized", FileHash: "verified", ProcessingStatus: "processing", AnalysisStatus: "pending"},
		{ID: "legacy", ProcessingStatus: "ready", AnalysisStatus: "ready"},
	}
	for i := range media {
		media[i].WorkspaceID = "ws"
		media[i].MimeType = "video/mp4"
		media[i].FilePath = media[i].ID + ".mp4"
	}
	_, err = db.NewInsert().Model(&media).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.MediaAttachment)(nil)).Set("file_hash = NULL").Where("id = 'legacy'").Exec(ctx)
	require.NoError(t, err)
	service := NewService(db, mediastore.NewLocalStorage(t.TempDir(), ""), nil)

	t.Run("startup", func(t *testing.T) {
		require.NoError(t, service.EnqueuePendingAnalysis(ctx))
		var queued []string
		require.NoError(t, db.NewSelect().Model((*models.Job)(nil)).
			ColumnExpr("payload::jsonb ->> 'media_id'").Where("type = ?", JobTypeAnalyze).Scan(ctx, &queued))
		require.ElementsMatch(t, []string{"finalized", "legacy"}, queued)
	})

	t.Run("already queued before deduplication", func(t *testing.T) {
		require.NoError(t, service.HandleJob(ctx, JobTypeAnalyze, `{"media_id":"retired"}`))
		var retired models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&retired).Where("id = 'retired'").Scan(ctx))
		require.Equal(t, "failed", retired.ProcessingStatus)
		require.Empty(t, retired.AnalysisError)
	})
}
