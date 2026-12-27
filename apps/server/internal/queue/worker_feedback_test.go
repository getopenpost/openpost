package queue

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestFounderChatPollLifecycle(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	loadPolls := func() []models.Job {
		t.Helper()
		var jobs []models.Job
		require.NoError(t, db.NewSelect().Model(&jobs).Where("type = ?", jobregistry.TypeFeedbackChatSync).Scan(ctx))
		return jobs
	}
	config := feedback.Config{Hosted: true}
	disabled, err := feedback.NewConfiguredService(db, config, "")
	require.NoError(t, err)
	off := NewWorker(db, "disabled", time.Second, Services{Feedback: disabled})
	off.scheduleDueJobs(ctx)
	NewWorker(db, "missing", time.Second, Services{}).scheduleDueJobs(ctx)
	require.Empty(t, loadPolls())

	service, err := feedback.NewConfiguredService(db, config, "")
	require.NoError(t, err)
	service.ConfigureChat("token", "123", "456")
	services := Services{Feedback: service}
	poller := NewWorker(db, "poller", time.Second, services)
	poller.SetLane(jobregistry.LaneInboxCollection)
	poller.scheduleDueJobs(ctx)
	require.Empty(t, loadPolls(), "only the general lane bootstraps polling")

	NewWorker(db, "one", time.Second, services).scheduleDueJobs(ctx)
	NewWorker(db, "two", time.Second, services).scheduleDueJobs(ctx)
	jobs := loadPolls()
	require.Len(t, jobs, 1)
	id := jobs[0].ID
	// With no conversations to sync, the real executor should simply reschedule.
	require.True(t, poller.processNextJobIfAvailable(ctx))
	checkNextPoll := func() {
		t.Helper()
		jobs := loadPolls()
		require.Len(t, jobs, 1)
		require.Equal(t, id, jobs[0].ID)
		require.Equal(t, jobregistry.StatusPending, jobs[0].Status)
		require.Zero(t, jobs[0].Attempts)
		require.WithinDuration(t, time.Now().Add(10*time.Second), jobs[0].RunAt, 2*time.Second)
	}
	checkNextPoll()

	// A temporary outage must not permanently stop the recurring job.
	_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("run_at = NOW()").
		Set("attempts = max_attempts - 1").Where("id = ?", id).Exec(ctx)
	require.NoError(t, err)
	poller.executors[jobregistry.ExecuteFeedbackChatSync] = func(context.Context, *models.Job) error {
		return errors.New("Discord unavailable")
	}
	require.True(t, poller.processNextJobIfAvailable(ctx))
	checkNextPoll()

	_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("run_at = NOW()").Where("id = ?", id).Exec(ctx)
	require.NoError(t, err)
	off.SetLane(jobregistry.LaneInboxCollection)
	require.True(t, off.processNextJobIfAvailable(ctx))
	jobs = loadPolls()
	require.Len(t, jobs, 1)
	require.Equal(t, jobregistry.StatusCompleted, jobs[0].Status)
}

func TestFounderMessageRetryWithNoPendingReport(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	// Legacy feedback has no destination. A replay whose chat message is
	// already gone should still complete without trying that webhook.
	service := feedback.NewService(db, feedback.Config{Hosted: true}, nil)
	service.ConfigureChat("token", "123", "456")
	job, _, err := jobregistry.Enqueue(ctx, db, jobregistry.Spec{
		Type: jobregistry.TypeFounderMessage, Payload: `{"id":123}`,
	})
	require.NoError(t, err)
	sender := NewWorker(db, "sender", time.Second, Services{Feedback: service})
	sender.SetLane(jobregistry.LaneInboxSend)
	require.True(t, sender.processNextJobIfAvailable(ctx))
	require.NoError(t, db.NewSelect().Model(job).WherePK().Scan(ctx))
	require.Equal(t, jobregistry.StatusCompleted, job.Status)
}
