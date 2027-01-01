package planningruns

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/pgnotify/pgnotifytest"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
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

func TestSlowRunTellsTheRequesterOnceItEnds(t *testing.T) {
	base := time.Now().UTC().Truncate(time.Second)
	for _, tt := range []struct {
		name      string
		took      time.Duration
		failure   error
		cancel    bool
		loseLease bool
		terminal  bool
		want      []string
	}{
		{name: "slow", took: 21 * time.Second, want: []string{"Your ideas are ready"}},
		{name: "fast", took: 20 * time.Second},
		{name: "cancelled", took: time.Minute, cancel: true},
		{name: "lost lease", took: time.Minute, loseLease: true},
		{name: "failed", took: time.Minute, failure: errors.New("provider down"), want: []string{"We could not find ideas this time"}},
		{name: "interrupted for good", took: time.Minute, terminal: true, want: []string{"We could not find ideas this time"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			db := pgnotifytest.New(t)
			ctx := t.Context()
			for _, row := range []any{
				&models.User{ID: "user-1", Email: "one@example.test"},
				&models.Organization{ID: "org-1", Name: "Launch"},
				&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Launch"},
				&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
			} {
				_, err := db.NewInsert().Model(row).Exec(ctx)
				require.NoError(t, err)
			}
			now := base
			actor := workspaceaccess.ActorFacts{UserID: "user-1"}
			service := New(db)
			service.now = func() time.Time { return now }
			service.SetNotifier(notifications.NewService(db))
			service.Register(KindDiscovery, func(ctx context.Context, task Task) (Outcome, error) {
				now = base.Add(tt.took)
				if tt.cancel {
					_, err := service.Cancel(ctx, actor, KindDiscovery, task.ID)
					require.NoError(t, err)
				}
				if tt.loseLease {
					_, err := db.NewUpdate().Model((*record)(nil)).Set("lease_token = 'new-owner'").Where("id = ?", task.ID).Exec(ctx)
					require.NoError(t, err)
				}
				return Outcome{Result: "ideas"}, tt.failure
			}, "failed")
			run, err := service.Create(ctx, actor, "ws-1", KindDiscovery, "", map[string]string{"focus": "tools"})
			require.NoError(t, err)
			var job models.Job
			require.NoError(t, db.NewSelect().Model(&job).Where("type = ?", jobregistry.TypePlanningRun).Scan(ctx))
			if tt.terminal {
				now = base.Add(tt.took)
			} else {
				require.NoError(t, service.HandleJob(ctx, job.Payload))
			}
			if !tt.loseLease { // The queue's own lease keeps a displaced worker from getting this far.
				require.NoError(t, service.MarkTerminalJobFailure(ctx, db, job.Payload))
				require.NoError(t, service.HandleJob(ctx, job.Payload))
			}

			var titles []string
			require.NoError(t, db.NewSelect().Model((*models.UserNotification)(nil)).Column("title").Where("user_id = 'user-1' AND href = ?", "/ideas?ideas="+run.ID).Scan(ctx, &titles))
			require.Equal(t, tt.want, titles)
		})
	}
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

func TestStoredWorkPlanning(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		db := pgnotifytest.New(t)
		ctx := t.Context()
		for _, row := range []any{
			&models.User{ID: "user", Email: "user@example.test"},
			&models.Workspace{ID: "ws", Name: "Launch"},
			&models.WorkspaceMember{WorkspaceID: "ws", UserID: "user", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		} {
			_, err := db.NewInsert().Model(row).Exec(ctx)
			require.NoError(t, err)
		}
		actor, apply := change.Submitter(t, db, "user", "ws", "")
		s := New(db)
		called := false
		s.Register(KindDiscovery, func(context.Context, Task) (Outcome, error) {
			called = true
			return Outcome{Result: "ideas"}, nil
		}, "failed")
		_, err := s.Create(ctx, actor, "ws", KindDiscovery, "", map[string]string{"focus": "tools"})
		require.NoError(t, err)
		var job models.Job
		require.NoError(t, db.NewSelect().Model(&job).Where("type = ?", jobregistry.TypePlanningRun).Scan(ctx))
		apply()
		require.NoError(t, s.HandleJob(ctx, job.Payload))
		require.Equal(t, change.Allowed, called)
	})
}
