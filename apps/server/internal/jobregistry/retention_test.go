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
	rows := []struct {
		id, status string
		age        time.Duration
		kept       bool
	}{
		{"completed-old", jobregistry.StatusCompleted, 31 * day, false},
		{"completed-older", jobregistry.StatusCompleted, 200 * day, false},
		{"completed-recent", jobregistry.StatusCompleted, 29 * day, true},
		// Failed delivery stays inspectable on the Posts page for longer.
		{"failed-older", jobregistry.StatusFailed, 91 * day, false},
		{"failed-month", jobregistry.StatusFailed, 45 * day, true},
		{"pending-old", jobregistry.StatusPending, 400 * day, true},
		{"processing-old", jobregistry.StatusProcessing, 400 * day, true},
	}
	for _, row := range rows {
		_, err := db.NewInsert().Model(&models.Job{
			ID: row.id, Type: jobregistry.TypeStorageDelete, Payload: `{"keys":["a"]}`,
			Status: row.status, RunAt: now.Add(-row.age), MaxAttempts: 3,
		}).Exec(t.Context())
		require.NoError(t, err)
	}

	pruned, err := jobregistry.PruneFinishedJobs(t.Context(), db, now)
	require.NoError(t, err)

	require.EqualValues(t, 3, pruned)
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
