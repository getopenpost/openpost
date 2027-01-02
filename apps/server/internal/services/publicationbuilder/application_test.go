package publicationbuilder

import (
	"context"
	"errors"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/notifications"
	publicationservice "github.com/openpost/backend/internal/services/publications"
	"github.com/openpost/backend/internal/services/sourcecontext"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type packageBuilderFunc func(context.Context, BuildInput) (BuildResult, error)

func (fn packageBuilderFunc) Build(ctx context.Context, input BuildInput) (BuildResult, error) {
	return fn(ctx, input)
}

type assetLoaderFunc func(context.Context, string, []BuildAsset) (LoadedAssets, error)

func (fn assetLoaderFunc) Load(ctx context.Context, workspaceID string, assets []BuildAsset) (LoadedAssets, error) {
	return fn(ctx, workspaceID, assets)
}

type sourceLoaderFunc func(context.Context, string) (sourcecontext.Document, error)

func (fn sourceLoaderFunc) Load(ctx context.Context, sourceURL string) (sourcecontext.Document, error) {
	return fn(ctx, sourceURL)
}

type publicationApplicationStub struct {
	publication publicationservice.Publication
	createCalls int
	command     publicationservice.CreateCommand
}

func (stub *publicationApplicationStub) CreateFromBuild(_ context.Context, _ string, buildID string, command publicationservice.CreateCommand, _ []string) (publicationservice.Publication, error) {
	stub.createCalls++
	stub.command = command
	stub.publication = publicationservice.Publication{ID: "publication-" + buildID, WorkspaceID: command.WorkspaceID}
	return stub.publication, nil
}

func TestApplicationFailureNeverReturnsOrStoresPrivateModelText(t *testing.T) {
	privateFailure := errors.New("private customer transcript and raw model output")
	for expectedCode, failure := range map[string]error{
		"generation_failed":       privateFailure,
		"director_output_invalid": &generationFailure{code: "director_output_invalid", cause: privateFailure},
		"review_rejected":         &generationFailure{code: "review_rejected", cause: privateFailure},
		"generation_timeout":      fmt.Errorf("private context: %w", context.DeadlineExceeded),
	} {
		t.Run(expectedCode, func(t *testing.T) {
			db := newBuilderApplicationTestDB(t)
			now := time.Date(2026, 8, 23, 14, 0, 0, 0, time.UTC)
			application, err := NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
				return BuildResult{}, failure
			}), ApplicationConfig{
				Now:             func() time.Time { return now },
				AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil },
			})
			require.NoError(t, err)
			build, _, err := application.Enqueue(t.Context(), testBuildRequest(now, "safe-error"))
			require.NoError(t, err)
			payload, err := EncodeBuildJobPayload(build.ID)
			require.NoError(t, err)
			err = application.HandleJob(t.Context(), jobregistry.TypePublicationBuild, payload)
			require.Error(t, err)
			message := err.Error()
			require.NotEmpty(t, message)
			require.NotContains(t, err.Error(), "private customer")
			var coded interface{ FailureCode() string }
			require.ErrorAs(t, err, &coded)
			require.Equal(t, expectedCode, coded.FailureCode())
			require.Nil(t, errors.Unwrap(err), "private generation failures must not remain reachable from the queue error")

			failed, err := application.Get(t.Context(), "user-1", build.ID)
			require.NoError(t, err)
			require.Equal(t, BuildStateFailed, failed.State)
			require.Equal(t, expectedCode, failed.ErrorCode)
			require.Equal(t, message, failed.ErrorMessage)
			require.NotContains(t, failed.ErrorMessage, "private customer")
		})
	}
}

func TestWorkflowBuildWaitsForDurableRetries(t *testing.T) {
	db := newBuilderApplicationTestDB(t)
	now := time.Now().UTC()
	ctx := t.Context()
	application, err := NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
		return BuildResult{}, &generationFailure{code: "review_rejected", cause: errors.New("review rejected")}
	}), ApplicationConfig{
		Now:             func() time.Time { return now },
		AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil },
	})
	require.NoError(t, err)
	req := testBuildRequest(now, WorkflowBuildKey("release", "builder"))
	build, _, err := application.Enqueue(ctx, req)
	require.NoError(t, err)
	payload, err := EncodeBuildJobPayload(build.ID)
	require.NoError(t, err)
	require.Error(t, application.HandleJob(ctx, jobregistry.TypePublicationBuild, payload))
	lookup := func() Build {
		item, found, lookupErr := application.FindByKey(ctx, req.WorkspaceID, req.CreatedByID, req.IdempotencyKey)
		require.NoError(t, lookupErr)
		require.True(t, found)
		require.Equal(t, build.ID, item.ID)
		return item
	}
	for _, state := range []string{jobregistry.StatusPending, jobregistry.StatusProcessing, jobregistry.StatusFailed} {
		_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("status = ?", state).
			Where("type = ? AND scope_id = ?", jobregistry.TypePublicationBuild, build.ID).Exec(ctx)
		require.NoError(t, err)
		item := lookup()
		if state == jobregistry.StatusFailed {
			require.Equal(t, BuildStateFailed, item.State)
			require.Equal(t, "review_rejected", item.ErrorCode)
		} else {
			require.Equal(t, BuildStateQueued, item.State)
			require.Empty(t, item.ErrorCode)
			require.Empty(t, item.ErrorMessage)
		}
	}
}

func TestApplicationReclaimsExpiredBuildLeaseAndFencesOldWorker(t *testing.T) {
	db := newBuilderApplicationTestDB(t)
	base := time.Date(2026, 8, 23, 15, 0, 0, 0, time.UTC)
	var nowUnix atomic.Int64
	nowUnix.Store(base.UnixNano())
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	var calls atomic.Int32
	application, err := NewApplication(db, packageBuilderFunc(func(_ context.Context, _ BuildInput) (BuildResult, error) {
		call := calls.Add(1)
		if call == 1 {
			close(firstStarted)
			<-releaseFirst
			return BuildResult{CanonicalText: "stale worker result"}, nil
		}
		return BuildResult{CanonicalText: "reclaimed worker result"}, nil
	}), ApplicationConfig{
		Now: func() time.Time { return time.Unix(0, nowUnix.Load()).UTC() }, LeaseDuration: time.Minute,
		AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil },
	})
	require.NoError(t, err)
	build, _, err := application.Enqueue(t.Context(), testBuildRequest(base, "lease-reclaim"))
	require.NoError(t, err)
	payload, err := EncodeBuildJobPayload(build.ID)
	require.NoError(t, err)
	firstDone := make(chan error, 1)
	go func() {
		firstDone <- application.HandleJob(context.Background(), jobregistry.TypePublicationBuild, payload)
	}()
	<-firstStarted
	nowUnix.Store(base.Add(2 * time.Minute).UnixNano())
	require.NoError(t, application.HandleJob(t.Context(), jobregistry.TypePublicationBuild, payload))
	close(releaseFirst)
	require.NoError(t, <-firstDone)

	ready, err := application.Get(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	require.Equal(t, BuildStateReady, ready.State)
	require.Equal(t, "reclaimed worker result", ready.Result.CanonicalText)
	require.EqualValues(t, 2, calls.Load())
}

// Retry must requeue the failed build and clear the previous worker's
// ownership fields on the job row. This is a service-level contract: it does
// not exercise the worker's own finalization fence.
func TestApplicationRetryRequeuesFailedBuildAndClearsPreviousWorkerOwnership(t *testing.T) {
	db := newBuilderApplicationTestDB(t)
	now := time.Date(2026, 8, 23, 16, 15, 0, 0, time.UTC)
	application, err := NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
		return BuildResult{}, nil
	}), ApplicationConfig{
		Now:             func() time.Time { return now },
		AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil },
	})
	require.NoError(t, err)
	build, _, err := application.Enqueue(t.Context(), testBuildRequest(now, "retry-processing"))
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*BuildRecord)(nil)).
		Set("state = ?", BuildStateFailed).Set("phase = ?", BuildPhaseFailed).
		Where("id = ?", build.ID).Exec(t.Context())
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", jobregistry.StatusProcessing).
		Set("attempts = 1").
		Set("locked_at = ?", now.Add(-time.Minute)).
		Set("locked_by = ?", "old-worker").
		Where("type = ? AND scope_id = ?", jobregistry.TypePublicationBuild, build.ID).
		Exec(t.Context())
	require.NoError(t, err)

	retried, err := application.Retry(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	require.Equal(t, BuildStateQueued, retried.State)
	var job models.Job
	require.NoError(t, db.NewSelect().Model(&job).
		Where("type = ? AND scope_id = ?", jobregistry.TypePublicationBuild, build.ID).
		Scan(t.Context()))
	require.Equal(t, jobregistry.StatusPending, job.Status)
	require.Zero(t, job.Attempts)
	require.Empty(t, job.LockedBy)
	require.True(t, job.LockedAt.IsZero())
	require.Equal(t, now.Unix(), job.RunAt.Unix())

	// This mirrors the old worker's ownership predicate against the requeued row.
	// It is the test's own copy of that predicate, not the worker's finalization
	// path, so it demonstrates the row no longer matches; it does not prove the
	// worker's fence.
	oldWorkerFence, err := db.NewUpdate().Model((*models.Job)(nil)).
		Set("status = ?", jobregistry.StatusFailed).
		Where("id = ? AND status = ? AND locked_by = ?", job.ID, jobregistry.StatusProcessing, "old-worker").
		Exec(t.Context())
	require.NoError(t, err)
	rows, err := oldWorkerFence.RowsAffected()
	require.NoError(t, err)
	require.Zero(t, rows, "the old worker no longer owns the requeued job")
}

func TestApplicationTellsTheAuthorOnlyWhenASlowBuildReallyEnds(t *testing.T) {
	base := time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC)
	type run struct {
		application *Application
		payload     string
		buildID     string
		db          *bun.DB
	}
	for _, tt := range []struct {
		name    string
		took    time.Duration
		plain   bool
		key     string
		failure error
		during  func(*testing.T, run)
		after   func(*testing.T, run)
		want    []string
	}{
		{name: "slow build", took: 21 * time.Second, want: []string{"Your posts are ready"}},
		{name: "handled twice", took: 21 * time.Second, want: []string{"Your posts are ready"}, after: func(t *testing.T, r run) {
			require.NoError(t, r.application.HandleJob(t.Context(), jobregistry.TypePublicationBuild, r.payload))
			require.NoError(t, r.application.MarkTerminalJobFailure(t.Context(), r.db, r.payload))
		}},
		{name: "fast build", took: 20 * time.Second},
		{name: "plain API build", took: time.Minute, plain: true},
		{name: "workflow build", took: time.Minute, key: WorkflowBuildKey("run-1", "step-1")},
		{name: "cancelled build", took: time.Minute, during: func(t *testing.T, r run) {
			_, err := r.application.Cancel(t.Context(), "user-1", r.buildID)
			require.NoError(t, err)
		}, after: func(t *testing.T, r run) {
			require.NoError(t, r.application.MarkTerminalJobFailure(t.Context(), r.db, r.payload))
		}},
		{name: "lost lease", took: time.Minute, during: func(t *testing.T, r run) {
			_, err := r.db.NewUpdate().Model((*BuildRecord)(nil)).Set("lease_token = 'new-owner'").Where("id = ?", r.buildID).Exec(t.Context())
			require.NoError(t, err)
		}},
		{name: "failed attempt that will be retried", took: time.Minute, failure: errors.New("provider down")},
		{name: "failed for good", took: time.Minute, failure: errors.New("provider down"), want: []string{"Your posts could not be written"}, after: func(t *testing.T, r run) {
			require.NoError(t, r.application.MarkTerminalJobFailure(t.Context(), r.db, r.payload))
			require.NoError(t, r.application.MarkTerminalJobFailure(t.Context(), r.db, r.payload))
		}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			db := newBuilderApplicationTestDB(t)
			_, err := db.NewInsert().Model(&models.Organization{ID: "organization-1", Name: "Test"}).Exec(t.Context())
			require.NoError(t, err)
			_, err = db.NewUpdate().Model((*models.Workspace)(nil)).Set("organization_id = 'organization-1'").Where("id = 'workspace-1'").Exec(t.Context())
			require.NoError(t, err)
			now := base
			current := run{db: db}
			current.application, err = NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
				now = base.Add(tt.took)
				if tt.during != nil {
					tt.during(t, current)
				}
				return BuildResult{CanonicalText: "Written."}, tt.failure
			}), ApplicationConfig{
				Now: func() time.Time { return now }, Notifier: notifications.NewService(db),
				AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil },
			})
			require.NoError(t, err)
			key := tt.key
			if key == "" {
				key = "slow-build-key"
			}
			request := testBuildRequest(base, key)
			if !tt.plain {
				request.Input.OptionCount = 4
			}
			build, _, err := current.application.Enqueue(t.Context(), request)
			require.NoError(t, err)
			current.buildID = build.ID
			current.payload, err = EncodeBuildJobPayload(build.ID)
			require.NoError(t, err)
			err = current.application.HandleJob(t.Context(), jobregistry.TypePublicationBuild, current.payload)
			require.Equal(t, tt.failure != nil, err != nil)
			if tt.after != nil {
				tt.after(t, current)
			}

			var notices []models.UserNotification
			require.NoError(t, db.NewSelect().Model(&notices).Scan(t.Context()))
			require.Len(t, notices, len(tt.want))
			for index, notice := range notices {
				require.Equal(t, tt.want[index], notice.Title)
				require.Equal(t, "user-1", notice.UserID)
				require.Equal(t, "/ideas?build="+build.ID, notice.Href)
			}
		})
	}
}

func newBuilderApplicationTestDB(t *testing.T) *bun.DB {
	t.Helper()
	db := testdb.NewNoFK(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.Workspace{ID: "workspace-1", Name: "Test"}).Exec(ctx)
	require.NoError(t, err)
	return db
}

func testBuildRequest(now time.Time, idempotencyKey string) CreateBuildRequest {
	return CreateBuildRequest{
		WorkspaceID: "workspace-1", CreatedByID: "user-1", IdempotencyKey: idempotencyKey,
		Authority: workspaceaccess.StoredAuthority{UserID: "user-1", WorkspaceID: "workspace-1", AssuredAt: now},
		Input: BuildInput{
			Idea: "A real source idea.",
			Destinations: []Destination{{
				AccountID: "account-1", Platform: "x",
				AllowedOutputProfiles: []OutputProfile{{Key: "x.short_text", TextLimit: 280, MaxSegments: 1}},
			}},
			DestinationPolicy: DestinationPolicyRecommend,
		},
	}
}

func TestStoredWorkBuild(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		db := newBuilderApplicationTestDB(t)
		now := time.Now().UTC()
		ctx := t.Context()
		req := testBuildRequest(now, "accepted")
		_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: req.WorkspaceID, UserID: req.CreatedByID, Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive}).Exec(ctx)
		require.NoError(t, err)
		actor, apply := change.Submitter(t, db, req.CreatedByID, req.WorkspaceID, "")
		req.Authority = actor.WorkSnapshot(req.WorkspaceID, workspaceaccess.Decision{}, now)
		called := false
		app, err := NewApplication(db, packageBuilderFunc(func(context.Context, BuildInput) (BuildResult, error) {
			called = true
			return BuildResult{CanonicalText: "Written."}, nil
		}), ApplicationConfig{})
		require.NoError(t, err)
		build, _, err := app.Enqueue(ctx, req)
		require.NoError(t, err)
		payload, err := EncodeBuildJobPayload(build.ID)
		require.NoError(t, err)
		apply()
		err = app.HandleJob(ctx, jobregistry.TypePublicationBuild, payload)
		require.Equal(t, change.Allowed, called)
		if change.Allowed {
			require.NoError(t, err)
		} else {
			require.Error(t, err)
		}
	})
}

func TestAllowanceStopKeepsBuildForRetry(t *testing.T) {
	db := newBuilderApplicationTestDB(t)
	now := time.Date(2027, 1, 31, 14, 0, 0, 0, time.UTC)
	app, err := NewApplication(db, packageBuilderFunc(func(_ context.Context, input BuildInput) (BuildResult, error) {
		require.Equal(t, "We just opened our second bakery.", input.Idea)
		return BuildResult{}, fmt.Errorf("draft: %w", &aiusage.Exhausted{Reset: time.Date(2027, 2, 1, 0, 0, 0, 0, time.UTC)})
	}), ApplicationConfig{Now: func() time.Time { return now }, AuthorizeStored: func(context.Context, workspaceaccess.StoredAuthority) error { return nil }})
	require.NoError(t, err)
	req := testBuildRequest(now, "allowance")
	req.Input.Idea = "We just opened our second bakery."
	build, _, err := app.Enqueue(t.Context(), req)
	require.NoError(t, err)
	payload, err := EncodeBuildJobPayload(build.ID)
	require.NoError(t, err)
	require.NoError(t, app.HandleJob(t.Context(), jobregistry.TypePublicationBuild, payload))
	failed, err := app.Get(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	require.Equal(t, "ai_allowance_used", failed.ErrorCode)
	require.Equal(t, "We just opened our second bakery.", failed.Input.Idea)
	retry, err := app.Retry(t.Context(), "user-1", build.ID)
	require.NoError(t, err)
	require.Equal(t, BuildStateQueued, retry.State)
	require.Equal(t, failed.Input.Idea, retry.Input.Idea)
}
