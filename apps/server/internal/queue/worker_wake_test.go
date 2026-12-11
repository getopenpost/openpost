package queue

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// startIdleWorker runs a worker whose safety poll never fires during the test,
// so only notifications and the next scheduled job can wake it.
func startIdleWorker(t *testing.T, jobType string) (<-chan time.Time, string) {
	t.Helper()
	url := testdb.NewURL(t)
	db := testdb.Open(t, url)
	pgnotifytest.Attach(t, db, url)
	worker := NewWorker(db, "wake-"+jobType, time.Hour, Services{Storage: stubStorage{}})
	worker.SetJobTypes(jobType)
	claimed := make(chan time.Time, 4)
	worker.executors[jobregistry.ExecuteRefreshToken] = func(context.Context, *models.Job) error {
		claimed <- time.Now()
		return nil
	}
	idle := make(chan struct{}, 1)
	worker.onIdle = func() {
		select {
		case idle <- struct{}{}:
		default:
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	t.Cleanup(func() { cancel(); _ = worker.Wait(context.Background()) })
	go worker.Start(ctx)
	select {
	case <-idle:
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not reach idle state")
	}
	return claimed, url
}

// openWriter returns another process's pool, connected before any timing starts.
func openWriter(t *testing.T, url string) *bun.DB {
	t.Helper()
	writer := testdb.Open(t, url)
	require.NoError(t, writer.PingContext(t.Context()))
	return writer
}

func enqueueRefresh(t *testing.T, writer *bun.DB, runAt time.Time) {
	t.Helper()
	_, _, err := jobregistry.Enqueue(t.Context(), writer, jobregistry.Spec{Type: jobregistry.TypeRefreshToken, Payload: `{}`, RunAt: runAt})
	require.NoError(t, err)
}

func TestIdleWorkerClaimsCommittedJobWithoutWaitingForPoll(t *testing.T) {
	claimed, url := startIdleWorker(t, jobregistry.TypeRefreshToken)
	writer := openWriter(t, url)

	// Time from the insert, not from opening the writer's connection.
	enqueued := time.Now()
	enqueueRefresh(t, writer, enqueued)
	select {
	case at := <-claimed:
		// The safety poll is 1 hour, so claiming well under 2 seconds proves
		// the committed-job notification woke the idle lane.
		require.Less(t, at.Sub(enqueued), 2*time.Second)
	case <-time.After(5 * time.Second):
		t.Fatal("idle worker did not wake for a committed job")
	}
}

func TestIdleWorkerWakesAtTheNextScheduledJob(t *testing.T) {
	claimed, url := startIdleWorker(t, jobregistry.TypeRefreshToken)
	writer := openWriter(t, url)

	runAt := time.Now().Add(800 * time.Millisecond)
	enqueueRefresh(t, writer, runAt)
	select {
	case at := <-claimed:
		require.False(t, at.Before(runAt), "a scheduled job must not run early")
		require.Less(t, at.Sub(runAt), 500*time.Millisecond)
	case <-time.After(5 * time.Second):
		t.Fatal("idle worker did not wake at the scheduled run time")
	}
}
