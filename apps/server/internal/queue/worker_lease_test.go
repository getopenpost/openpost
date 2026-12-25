package queue

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// failureGuard bounds a test wait so a missing cancellation fails the test
// instead of hanging it. It is never used to order events.
const failureGuard = 5 * time.Second

func insertDueJob(t *testing.T, db *bun.DB, id, jobType string) {
	t.Helper()
	job, err := jobregistry.NewJob(jobType, `{"id":"`+id+`"}`, time.Now().UTC().Add(-time.Minute))
	require.NoError(t, err)
	job.ID = id
	if job.ScopeID == "" {
		job.ScopeID = id
	}
	_, err = db.NewInsert().Model(job).Exec(t.Context())
	require.NoError(t, err)
}

func loadJob(t *testing.T, db *bun.DB, id string) models.Job {
	t.Helper()
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Where("id = ?", id).Scan(t.Context()))
	return job
}

func TestLostLeaseCancelsTheRunningJob(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	insertDueJob(t, db, "workflow-run", jobregistry.TypeWorkflowRun)
	worker := NewWorker(db, "worker-a", time.Hour, Services{Storage: stubStorage{}})
	ticks := make(chan time.Time)
	worker.heartbeatTick = ticks
	observed := make(chan error, 1)
	worker.executors[jobregistry.ExecuteWorkflow] = func(ctx context.Context, job *models.Job) error {
		// Recovery hands the job to another worker while this attempt runs.
		_, err := db.NewUpdate().Model((*models.Job)(nil)).
			Set("locked_by = ?", "worker-b").
			Set("lease_generation = lease_generation + 1").
			Where("id = ?", job.ID).Exec(context.WithoutCancel(ctx))
		require.NoError(t, err)
		ticks <- time.Now()
		select {
		case <-ctx.Done():
			observed <- context.Cause(ctx)
			return ctx.Err()
		case <-time.After(failureGuard):
			observed <- nil
			return errors.New("job kept running after its lease was lost")
		}
	}

	require.True(t, worker.processNextJobIfAvailable(t.Context()))

	require.ErrorIs(t, <-observed, errJobLeaseLost)
	owned := loadJob(t, db, "workflow-run")
	require.Equal(t, jobStatusProcessing, owned.Status, "the new owner keeps the job")
	require.Equal(t, "worker-b", owned.LockedBy)
}

func TestEveryJobRunsWithItsRegisteredDeadline(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	insertDueJob(t, db, "media-analyze", jobregistry.TypeMediaAnalyze)
	worker := NewWorker(db, "worker-deadline", time.Hour, Services{Storage: stubStorage{}})
	var deadline time.Time
	var hasDeadline bool
	worker.executors[jobregistry.ExecuteVideo] = func(ctx context.Context, _ *models.Job) error {
		deadline, hasDeadline = ctx.Deadline()
		return nil
	}
	claimedAt := time.Now()

	require.True(t, worker.processNextJobIfAvailable(t.Context()))

	require.True(t, hasDeadline, "the job context has a deadline")
	definition, ok := jobregistry.Lookup(jobregistry.TypeMediaAnalyze)
	require.True(t, ok)
	require.Positive(t, definition.Timeout)
	require.WithinDuration(t, claimedAt.Add(definition.Timeout), deadline, time.Minute)
	require.Equal(t, jobStatusCompleted, loadJob(t, db, "media-analyze").Status)
}

func TestJobPastItsDeadlineReleasesTheLaneAndItsLease(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	insertDueJob(t, db, "stuck-probe", jobregistry.TypeMediaAnalyze)
	worker := NewWorker(db, "worker-stuck", time.Hour, Services{Storage: stubStorage{}})
	worker.jobTimeout = func(jobType string) time.Duration {
		if jobType == jobregistry.TypeMediaAnalyze {
			return time.Millisecond
		}
		return jobregistry.Timeout(jobType)
	}
	worker.abandonGrace = time.Millisecond
	ticks := make(chan time.Time)
	worker.heartbeatTick = ticks
	release, returned := make(chan struct{}), make(chan struct{})
	worker.executors[jobregistry.ExecuteVideo] = func(context.Context, *models.Job) error {
		// A probe that ignores cancellation, such as a hung child process.
		defer close(returned)
		<-release
		return nil
	}
	worker.executors[jobregistry.ExecuteWorkflow] = func(context.Context, *models.Job) error { return nil }

	require.True(t, worker.processNextJobIfAvailable(t.Context()))

	stuck := loadJob(t, db, "stuck-probe")
	require.Equal(t, jobStatusProcessing, stuck.Status, "an abandoned attempt is left for lease recovery")
	select {
	case ticks <- time.Now():
		t.Fatal("the heartbeat still renews the lease of a job past its deadline")
	default:
	}
	insertDueJob(t, db, "next-job", jobregistry.TypeWorkflowRun)
	require.True(t, worker.processNextJobIfAvailable(t.Context()), "the lane claims the next job")
	require.Equal(t, jobStatusCompleted, loadJob(t, db, "next-job").Status)

	close(release)
	<-returned
	late := loadJob(t, db, "stuck-probe")
	require.Equal(t, jobStatusProcessing, late.Status, "a late return does not finalize an abandoned attempt")
	require.True(t, late.LockedAt.Equal(stuck.LockedAt), "the abandoned lease is never renewed")
}

// A build can take ten minutes. Posts keep their times and short work, such as
// an email, keeps moving meanwhile.
func TestALongBuildHoldsUpNeitherPostsNorShortWork(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	insertDueJob(t, db, "slow-build", jobregistry.TypePublicationBuild)
	insertDueJob(t, db, "scheduled-post", jobregistry.TypePublishPublication)
	insertDueJob(t, db, "email", jobregistry.TypeNotificationEmail)
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	laneWorker := func(lane jobregistry.Lane) *BackgroundWorker {
		worker := NewWorker(db, string(lane), time.Second, Services{})
		worker.SetLane(lane)
		for _, execution := range []jobregistry.ExecutionKind{jobregistry.ExecutePublishPublication, jobregistry.ExecuteNotification} {
			worker.executors[execution] = func(context.Context, *models.Job) error { return nil }
		}
		worker.executors[jobregistry.ExecutePublicationBuild] = func(context.Context, *models.Job) error {
			close(entered)
			<-release
			return nil
		}
		return worker
	}
	building := laneWorker(jobregistry.LaneBuild)
	go func() { defer close(done); building.processNextJobIfAvailable(t.Context()) }()
	select {
	case <-entered:
	case <-done:
		t.Fatal("the build lane did not claim the build")
	}

	for lane, jobID := range map[jobregistry.Lane]string{
		jobregistry.LanePublish: "scheduled-post",
		jobregistry.LaneGeneral: "email",
	} {
		worker := laneWorker(lane)
		require.True(t, worker.processNextJobIfAvailable(t.Context()))
		require.Equal(t, jobStatusCompleted, loadJob(t, db, jobID).Status)
		require.False(t, worker.processNextJobIfAvailable(t.Context()), "the %s lane claims only its own jobs", lane)
	}
	close(release)
	<-done
	require.Equal(t, jobStatusCompleted, loadJob(t, db, "slow-build").Status)
}
