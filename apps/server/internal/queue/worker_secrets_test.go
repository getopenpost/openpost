package queue

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/stretchr/testify/require"
)

func TestOnlyTheGeneralLanePurgesExpiredCredentials(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	_, err := db.ExecContext(t.Context(), `INSERT INTO oauth_account_selection_reservations (selection_id, reserved_at)
VALUES ('abandoned', now() - interval '1 hour'), ('held', now())`)
	require.NoError(t, err)
	// A worker that is already told to stop still does its first pass.
	runOnce := func(jobTypes ...string) []string {
		worker := &BackgroundWorker{db: db, workerID: "worker-test", jobTypes: jobTypes, quiesce: make(chan struct{})}
		close(worker.quiesce)
		ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
		defer cancel()
		worker.runMaintenance(ctx)
		var left []string
		require.NoError(t, db.NewRaw("SELECT selection_id FROM oauth_account_selection_reservations ORDER BY 1").Scan(t.Context(), &left))
		return left
	}
	require.Equal(t, []string{"abandoned", "held"}, runOnce(jobregistry.TypeMediaCleanup))
	require.Equal(t, []string{"held"}, runOnce())
}
