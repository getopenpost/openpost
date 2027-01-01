package videoprocessing

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/mediaanalysis"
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

type stubAnalyzerFunc func(context.Context, mediaanalysis.Input) (mediaanalysis.Result, error)

func (f stubAnalyzerFunc) Analyze(ctx context.Context, input mediaanalysis.Input) (mediaanalysis.Result, error) {
	return f(ctx, input)
}

func TestHandleJobSanitizesStoredAnalysisError(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.NewInsert().Model(&models.User{ID: "u1", Email: "u1@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Organization{ID: "o1", Name: "Org", CreatedByID: "u1"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "w1", Name: "WS", OrganizationID: "o1"}).Exec(ctx)
	require.NoError(t, err)

	storage := mediastore.NewLocalStorage(t.TempDir(), "")
	seedMedia := func(id, filename, content string) {
		t.Helper()
		_, saveErr := mediastore.SaveWithContentType(ctx, storage, filename, strings.NewReader(content), "video/mp4")
		require.NoError(t, saveErr)
		_, insErr := db.NewInsert().Model(&models.MediaAttachment{
			ID:               id,
			WorkspaceID:      "w1",
			FileHash:         "hash-" + id,
			FilePath:         filename,
			OriginalFilename: filename,
			MimeType:         "video/mp4",
			Size:             int64(len(content)),
			ProcessingStatus: "processing",
			AnalysisStatus:   "pending",
		}).Exec(ctx)
		require.NoError(t, insErr)
	}

	t.Run("raw ffprobe error and temp path are not persisted", func(t *testing.T) {
		seedMedia("m-bad", "bad.mp4", "ffconcat version 1.0\nfile other.mp4\n")
		svc := NewService(db, storage, mediaanalysis.FFmpegAnalyzer{})
		jobErr := svc.HandleJob(ctx, JobTypeAnalyze, `{"media_id":"m-bad"}`)
		require.Error(t, jobErr)

		var row models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&row).Where("id = ?", "m-bad").Scan(ctx))
		require.Equal(t, "failed", row.AnalysisStatus)
		require.Equal(t, "failed", row.ProcessingStatus)
		require.Empty(t, row.AnalysisError, "raw ffprobe output and temp paths must not be stored in analysis_error")
	})

	t.Run("known timeout stores plain message while returning raw cause", func(t *testing.T) {
		seedMedia("m-timeout", "slow.mp4", "not-a-real-video")
		svc := NewService(db, storage, stubAnalyzerFunc(func(context.Context, mediaanalysis.Input) (mediaanalysis.Result, error) {
			return mediaanalysis.Result{}, fmt.Errorf("ffprobe /tmp/openpost-video-123.mp4: %w", context.DeadlineExceeded)
		}))
		jobErr := svc.HandleJob(ctx, JobTypeAnalyze, `{"media_id":"m-timeout"}`)
		require.ErrorIs(t, jobErr, context.DeadlineExceeded)

		var row models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&row).Where("id = ?", "m-timeout").Scan(ctx))
		require.Equal(t, "failed", row.AnalysisStatus)
		require.Equal(t, "Video analysis timed out. Try a shorter or smaller file.", row.AnalysisError)
	})

	t.Run("persists failed status even when job context is canceled", func(t *testing.T) {
		seedMedia("m-canceled", "canceled.mp4", "not-a-real-video")
		jobCtx, cancel := context.WithCancel(ctx)
		svc := NewService(db, storage, stubAnalyzerFunc(func(context.Context, mediaanalysis.Input) (mediaanalysis.Result, error) {
			cancel()
			return mediaanalysis.Result{}, context.Canceled
		}))
		jobErr := svc.HandleJob(jobCtx, JobTypeAnalyze, `{"media_id":"m-canceled"}`)
		require.ErrorIs(t, jobErr, context.Canceled)

		var row models.MediaAttachment
		require.NoError(t, db.NewSelect().Model(&row).Where("id = ?", "m-canceled").Scan(ctx))
		require.Equal(t, "failed", row.ProcessingStatus, "canceled job must not leave media stuck in processing")
		require.Equal(t, "failed", row.AnalysisStatus)
		require.Empty(t, row.AnalysisError)
	})
}
