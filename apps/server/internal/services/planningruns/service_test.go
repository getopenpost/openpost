package planningruns

import (
	"context"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func TestCancelStopsTheRunningProviderRequest(t *testing.T) {
	db := pgnotifytest.New(t)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "one@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
	require.NoError(t, err)

	providerStarted := make(chan struct{})
	providerStopped := make(chan error, 1)
	service := New(db)
	service.Register(KindDiscovery, func(ctx context.Context, _ Task) (Outcome, error) {
		close(providerStarted)
		<-ctx.Done()
		providerStopped <- ctx.Err()
		return Outcome{}, ctx.Err()
	}, "failed")
	actor := workspaceaccess.ActorFacts{UserID: "user-1"}
	run, err := service.Create(ctx, actor, "ws-1", KindDiscovery, "", map[string]string{"focus": "tools"})
	require.NoError(t, err)

	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).Where("type = ?", jobregistry.TypePlanningRun).Scan(ctx))
	handled := make(chan error, 1)
	go func() { handled <- service.HandleJob(ctx, job.Payload) }()
	<-providerStarted

	cancelled, err := service.Cancel(ctx, actor, KindDiscovery, run.ID)
	require.NoError(t, err)
	require.Equal(t, StateCancelled, cancelled.State)
	select {
	case stopErr := <-providerStopped:
		require.ErrorIs(t, stopErr, context.Canceled)
	case <-time.After(5 * time.Second):
		t.Fatal("cancelling the run did not stop the provider request")
	}
	require.NoError(t, <-handled)
	stored, err := service.Get(ctx, actor, KindDiscovery, run.ID)
	require.NoError(t, err)
	require.Equal(t, StateCancelled, stored.State)
}

func TestPruneFinishedKeepsActiveAndRecentRuns(t *testing.T) {
	db := pgnotifytest.New(t)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&models.User{ID: "user-1", Email: "one@example.test"}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.Workspace{ID: "ws-1", Name: "Launch"}).Exec(ctx)
	require.NoError(t, err)

	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	eightDaysAgo := now.Add(-8 * 24 * time.Hour)
	sixDaysAgo := now.Add(-6 * 24 * time.Hour)
	runs := []record{
		{ID: "old-ready", State: StateReady, UpdatedAt: eightDaysAgo},
		{ID: "old-failed", State: StateFailed, UpdatedAt: eightDaysAgo},
		{ID: "old-cancelled", State: StateCancelled, UpdatedAt: eightDaysAgo},
		{ID: "recent-ready", State: StateReady, UpdatedAt: sixDaysAgo},
		{ID: "old-queued", State: StateQueued, UpdatedAt: eightDaysAgo},
		{ID: "old-running", State: StateRunning, UpdatedAt: eightDaysAgo},
	}
	for i := range runs {
		runs[i].WorkspaceID, runs[i].UserID, runs[i].Kind = "ws-1", "user-1", string(KindDiscovery)
		runs[i].IdempotencyKey, runs[i].Fingerprint = runs[i].ID, runs[i].ID
		runs[i].AuthorityJSON, runs[i].RequestJSON, runs[i].ResultJSON, runs[i].UsageJSON = "{}", "{}", "null", "{}"
		runs[i].CreatedAt = runs[i].UpdatedAt
	}
	_, err = db.NewInsert().Model(&runs).Exec(ctx)
	require.NoError(t, err)

	pruned, err := PruneFinished(ctx, db, now)
	require.NoError(t, err)
	require.EqualValues(t, 3, pruned)

	var remaining []string
	require.NoError(t, db.NewSelect().Model((*record)(nil)).Column("id").Order("id").Scan(ctx, &remaining))
	require.Equal(t, []string{"old-queued", "old-running", "recent-ready"}, remaining)
}
