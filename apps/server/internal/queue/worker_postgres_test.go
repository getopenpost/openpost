package queue

import (
	"context"
	"io"
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestPostgresWorkersClaimDifferentDueJobsWithoutWaiting(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	db.SetMaxOpenConns(4)

	runAt := time.Now().UTC().Add(-time.Minute)
	jobs := []models.Job{
		{ID: "first", Type: jobTypeStorageDelete, Payload: `{"keys":["first"]}`, Status: jobStatusPending, RunAt: runAt, MaxAttempts: 3},
		{ID: "second", Type: jobTypeStorageDelete, Payload: `{"keys":["second"]}`, Status: jobStatusPending, RunAt: runAt, MaxAttempts: 3},
	}
	_, err := db.NewInsert().Model(&jobs).Exec(ctx)
	require.NoError(t, err)

	lockTx, err := db.BeginTx(ctx, nil)
	require.NoError(t, err)
	locked := true
	t.Cleanup(func() {
		if !locked {
			return
		}
		require.NoError(t, lockTx.Rollback())
	})
	var lockedID string
	require.NoError(t, lockTx.NewSelect().Model((*models.Job)(nil)).
		Column("id").
		Where("id = ?", "first").
		For("UPDATE").
		Scan(ctx, &lockedID))
	require.Equal(t, "first", lockedID)

	storage := &recordingDeleteStorage{claimed: make(chan string, 1)}
	worker := NewWorker(db, "worker-1", time.Second, Services{Storage: storage})
	result := make(chan bool, 1)
	go func() { result <- worker.processNextJobIfAvailable(ctx) }()

	select {
	case processed := <-result:
		require.True(t, processed)
	case <-time.After(3 * time.Second):
		require.NoError(t, lockTx.Rollback())
		locked = false
		t.Fatal("PostgreSQL worker waited on the locked oldest job instead of skipping it")
	}
	require.Equal(t, "second", <-storage.claimed)

	var first, second models.Job
	require.NoError(t, db.NewSelect().Model(&first).Where("id = ?", "first").Scan(ctx))
	require.NoError(t, db.NewSelect().Model(&second).Where("id = ?", "second").Scan(ctx))
	require.Equal(t, jobStatusPending, first.Status)
	require.Equal(t, jobStatusCompleted, second.Status)
	require.NoError(t, lockTx.Rollback())
	locked = false
}

type recordingDeleteStorage struct {
	claimed chan string
}

func (*recordingDeleteStorage) Driver() string { return "test" }

func (*recordingDeleteStorage) Save(context.Context, string, io.Reader) (string, error) {
	return "", nil
}

func (s *recordingDeleteStorage) Delete(_ context.Context, key string) error {
	s.claimed <- key
	return nil
}

func (*recordingDeleteStorage) GetURL(string) string { return "" }

func (*recordingDeleteStorage) Open(context.Context, string) (io.ReadCloser, error) {
	return io.NopCloser(&emptyReader{}), nil
}

// A deployment migrates while the previous version still works, and a rollback
// starts it again on the newer schema.
func TestWorkerRunsJobsOnTheNextReleaseSchema(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	_, err := db.ExecContext(ctx, `ALTER TABLE jobs ADD COLUMN from_next_release varchar NOT NULL DEFAULT 'set'`)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Job{
		ID: "due", Type: jobTypeStorageDelete, Payload: `{"keys":["file"]}`, Status: jobStatusPending,
		RunAt: time.Now().UTC().Add(-time.Minute), MaxAttempts: 3,
	}).Exec(ctx)
	require.NoError(t, err)

	storage := &recordingDeleteStorage{claimed: make(chan string, 1)}
	worker := NewWorker(db, "worker-1", time.Second, Services{Storage: storage})
	require.True(t, worker.processNextJobIfAvailable(ctx))
	require.Equal(t, "file", <-storage.claimed)

	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Where("id = ?", "due").Scan(ctx))
	require.Equal(t, jobStatusCompleted, job.Status)
}
