package jobregistry_test

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

func TestPruneFinishedJobsKeepsActiveWorkAndRecentHistory(t *testing.T) {
	t.Parallel()
	forEachDatabase(t, testPruneFinishedJobs)
}

func testPruneFinishedJobs(t *testing.T, db *bun.DB) {
	now := time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)
	day := 24 * time.Hour
	storage, sync := jobregistry.TypeStorageDelete, jobregistry.TypeMessagesSync
	rows := []struct {
		id, jobType, status string
		age                 time.Duration
		kept                bool
	}{
		{"completed-old", storage, jobregistry.StatusCompleted, 31 * day, false},
		{"completed-older", storage, jobregistry.StatusCompleted, 200 * day, false},
		{"completed-recent", storage, jobregistry.StatusCompleted, 29 * day, true},
		// Recurring collection runs repeat constantly; their outcome lives in
		// the sync state, so only the last two days are kept.
		{"sync-completed-3d", sync, jobregistry.StatusCompleted, 3 * day, false},
		{"sync-completed-1d", sync, jobregistry.StatusCompleted, 1 * day, true},
		{"sync-failed-month", sync, jobregistry.StatusFailed, 45 * day, true},
		// Failed delivery stays inspectable on the Posts page for longer.
		{"failed-older", storage, jobregistry.StatusFailed, 91 * day, false},
		{"failed-month", storage, jobregistry.StatusFailed, 45 * day, true},
		{"pending-old", storage, jobregistry.StatusPending, 400 * day, true},
		{"processing-old", storage, jobregistry.StatusProcessing, 400 * day, true},
	}
	for _, row := range rows {
		payload := `{"keys":["a"]}`
		if row.jobType == sync {
			payload = `{"id":"` + row.id + `"}`
		}
		_, err := db.NewInsert().Model(&models.Job{
			ID: row.id, Type: row.jobType, Payload: payload,
			Status: row.status, RunAt: now.Add(-row.age), MaxAttempts: 3,
		}).Exec(t.Context())
		require.NoError(t, err)
	}

	pruned, err := jobregistry.PruneFinishedJobs(t.Context(), db, now)
	require.NoError(t, err)

	require.EqualValues(t, 4, pruned)
	var remaining []string
	require.NoError(t, db.NewSelect().Model((*models.Job)(nil)).Column("id").Order("id").Scan(t.Context(), &remaining))
	var expected []string
	for _, row := range rows {
		if row.kept {
			expected = append(expected, row.id)
		}
	}
	require.ElementsMatch(t, expected, remaining)
}
