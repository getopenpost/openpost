package queue

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const sameLeaseWorkerID = "worker-same"

// hijackLeaseSameWorker runs production stale-lease recovery and re-acquires
// the exact same job with a second BackgroundWorker sharing sameLeaseWorkerID,
// so locked_by is identical across both generations and ONLY lease_generation
// distinguishes generation 1 from generation 2. Returns errors instead of
// calling t.Fatal so executor goroutines never exit via runtime.Goexit and hang
// worker.handleLockedJob.
func hijackLeaseSameWorker(
	ctx context.Context,
	db *bun.DB,
	jobID string,
	execKind jobregistry.ExecutionKind,
	onExec func(execCtx context.Context, job *models.Job) error,
) (models.Job, <-chan bool, error) {
	staleAt := time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute)
	if _, err := db.NewUpdate().Model((*models.Job)(nil)).Set("locked_at = ?", staleAt).Where("id = ?", jobID).Exec(ctx); err != nil {
		return models.Job{}, nil, fmt.Errorf("mark job %s stale: %w", jobID, err)
	}

	fresh := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
	fresh.requeueStaleProcessingJobs(ctx)
	var requeued models.Job
	if err := db.NewSelect().Model(&requeued).Where("id = ?", jobID).Scan(ctx); err != nil {
		return models.Job{}, nil, fmt.Errorf("load requeued job %s: %w", jobID, err)
	}
	if requeued.Status != jobStatusPending {
		return models.Job{}, nil, fmt.Errorf("requeued job %s status = %q, want %q", jobID, requeued.Status, jobStatusPending)
	}

	claimed := make(chan models.Job, 1)
	done := make(chan bool, 1)
	fresh.executors[execKind] = func(execCtx context.Context, job *models.Job) error {
		claimed <- *job
		return onExec(execCtx, job)
	}
	go func() {
		done <- fresh.processNextJobIfAvailable(ctx)
	}()

	select {
	case gen2 := <-claimed:
		return gen2, done, nil
	case <-time.After(failureGuard):
		return models.Job{}, done, fmt.Errorf("same-worker re-acquisition of %s timed out", jobID)
	}
}

func waitForLockedAtAfter(ctx context.Context, db *bun.DB, jobID string, after time.Time) error {
	deadline := time.Now().Add(failureGuard)
	for time.Now().Before(deadline) {
		var current models.Job
		if err := db.NewSelect().Model(&current).Where("id = ?", jobID).Scan(ctx); err != nil {
			return err
		}
		if current.LockedAt.After(after) {
			return nil
		}
		time.Sleep(5 * time.Millisecond)
	}
	return fmt.Errorf("job %s locked_at did not advance after %s within %s", jobID, after, failureGuard)
}

type failAmbiguousRaceHook struct {
	mu    sync.Mutex
	db    *bun.DB
	jobID string
	fired bool
}

func (*failAmbiguousRaceHook) BeforeQuery(ctx context.Context, _ *bun.QueryEvent) context.Context {
	return ctx
}

func (h *failAmbiguousRaceHook) AfterQuery(ctx context.Context, event *bun.QueryEvent) {
	if !strings.Contains(event.Query, "SELECT") || !strings.Contains(event.Query, jobregistry.TypeRepostExecute) {
		return
	}
	h.mu.Lock()
	if h.fired {
		h.mu.Unlock()
		return
	}
	h.fired = true
	h.mu.Unlock()

	// Advance lease_generation while keeping locked_by, status, and stale
	// locked_at identical so only failAmbiguousStaleJobs's lease_generation
	// guard prevents failing the newer generation.
	_, _ = h.db.NewUpdate().Model((*models.Job)(nil)).
		Set("lease_generation = lease_generation + 1").
		Where("id = ?", h.jobID).
		Exec(context.WithoutCancel(ctx))
}

// TestWorkerLeaseGenerationFencingRealPostgres drives real production worker.go
// methods, providerwrite.RequireCurrentJobExecution, and RenditionFirstComment
// claim-before-send against PostgreSQL using the SAME worker ID across
// consecutive leases. Removing any lease_generation predicate in worker.go or
// providerwrite/types.go causes the corresponding subtest to fail immediately.
func TestWorkerLeaseGenerationFencingRealPostgres(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	ctx := t.Context()

	// Guard 5 (worker.go heartbeatJobLock) + Guard 6 (providerwrite.RequireCurrentJobExecution)
	// + healthy heartbeat moving locked_at without breaking the active lease.
	t.Run("heartbeatJobLock cancels stale same-worker lease and RequireCurrentJobExecution tracks lease_generation", func(t *testing.T) {
		insertDueJob(t, db, "guard-hb", jobregistry.TypeWorkflowRun)

		staleWorker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		ticks := make(chan time.Time)
		staleWorker.heartbeatTick = ticks

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }
		defer release()

		var gen2Done <-chan bool
		var gen2LockedAt time.Time
		var gen1Cause error
		var gen1CheckErr, gen2CheckErr error

		staleWorker.executors[jobregistry.ExecuteWorkflow] = func(execCtx context.Context, job *models.Job) error {
			if job.LeaseGeneration != 1 {
				gen1CheckErr = fmt.Errorf("expected generation 1, got %d", job.LeaseGeneration)
				return gen1CheckErr
			}
			// Move locked_at via healthy heartbeat; RequireCurrentJobExecution must stay valid.
			ticks <- time.Now()
			if err := waitForLockedAtAfter(ctx, db, job.ID, job.LockedAt); err != nil {
				gen1CheckErr = err
				return err
			}
			if err := providerwrite.RequireCurrentJobExecution(execCtx, db, job.ID); err != nil {
				gen1CheckErr = fmt.Errorf("moving locked_at via healthy heartbeat invalidated lease_generation: %w", err)
				return gen1CheckErr
			}

			// Same worker ID re-acquires generation 2 after stale sweep.
			var gen2 models.Job
			var hijackErr error
			gen2, gen2Done, hijackErr = hijackLeaseSameWorker(ctx, db, job.ID, jobregistry.ExecuteWorkflow, func(gen2Ctx context.Context, j2 *models.Job) error {
				if j2.LeaseGeneration != 2 {
					gen2CheckErr = fmt.Errorf("expected gen2 generation 2, got %d", j2.LeaseGeneration)
				} else if err := providerwrite.RequireCurrentJobExecution(gen2Ctx, db, j2.ID); err != nil {
					gen2CheckErr = fmt.Errorf("gen2 RequireCurrentJobExecution: %w", err)
				}
				<-releaseGen2
				return nil
			})
			if hijackErr != nil {
				gen1CheckErr = hijackErr
				return hijackErr
			}
			if gen2.LeaseGeneration != 2 {
				gen1CheckErr = fmt.Errorf("expected hijacked generation 2, got %d", gen2.LeaseGeneration)
				return gen1CheckErr
			}
			// Pin gen2's locked_at to a distinct past timestamp (not stale) so any
			// illegal renewal by generation 1 is immediately detectable.
			gen2LockedAt = time.Now().UTC().Add(-30 * time.Second).Truncate(time.Microsecond)
			if _, err := db.NewUpdate().Model((*models.Job)(nil)).Set("locked_at = ?", gen2LockedAt).Where("id = ?", job.ID).Exec(ctx); err != nil {
				gen1CheckErr = err
				return err
			}

			// Generation 1's RequireCurrentJobExecution must fail even though locked_by matches.
			if err := providerwrite.RequireCurrentJobExecution(execCtx, db, job.ID); !errors.Is(err, providerwrite.ErrWriteInProgress) {
				gen1CheckErr = fmt.Errorf("expected stale gen1 ErrWriteInProgress, got %v", err)
				return gen1CheckErr
			}

			// Tick generation 1's real heartbeatJobLock -> must observe 0 rows and cancel gen 1.
			ticks <- time.Now()
			select {
			case <-execCtx.Done():
				gen1Cause = context.Cause(execCtx)
			case <-time.After(failureGuard):
				gen1CheckErr = errors.New("heartbeatJobLock did not cancel stale same-worker lease")
				return gen1CheckErr
			}
			return execCtx.Err()
		}

		require.True(t, staleWorker.processNextJobIfAvailable(ctx))
		require.NoError(t, gen1CheckErr)
		require.ErrorIs(t, gen1Cause, errJobLeaseLost)

		stillGen2 := loadJob(t, db, "guard-hb")
		require.Equal(t, jobStatusProcessing, stillGen2.Status)
		require.Equal(t, int64(2), stillGen2.LeaseGeneration)
		require.True(t, stillGen2.LockedAt.Equal(gen2LockedAt),
			"stale same-worker heartbeat must not update generation 2 locked_at")

		release()
		require.True(t, <-gen2Done)
		require.NoError(t, gen2CheckErr)
		require.Equal(t, jobStatusCompleted, loadJob(t, db, "guard-hb").Status)
	})

	// Guard 3 (worker.go handleLockedJob non-recurring completion).
	t.Run("handleLockedJob completion fences stale same-worker lease", func(t *testing.T) {
		insertDueJob(t, db, "guard-complete", jobregistry.TypeWorkflowRun)

		staleWorker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		staleWorker.heartbeatTick = make(chan time.Time) // never ticks, so handleLockedJob executes completion UPDATE

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }
		defer release()

		var gen2Done <-chan bool
		var gen1CheckErr, gen2CheckErr error

		staleWorker.executors[jobregistry.ExecuteWorkflow] = func(_ context.Context, job *models.Job) error {
			if job.LeaseGeneration != 1 {
				gen1CheckErr = fmt.Errorf("expected generation 1, got %d", job.LeaseGeneration)
				return gen1CheckErr
			}
			var hijackErr error
			_, gen2Done, hijackErr = hijackLeaseSameWorker(ctx, db, job.ID, jobregistry.ExecuteWorkflow, func(_ context.Context, j2 *models.Job) error {
				if j2.LeaseGeneration != 2 {
					gen2CheckErr = fmt.Errorf("expected gen2 generation 2, got %d", j2.LeaseGeneration)
				}
				<-releaseGen2
				return nil
			})
			if hijackErr != nil {
				gen1CheckErr = hijackErr
				return hijackErr
			}
			return nil // triggers handleLockedJob completion UPDATE with lease_generation = 1
		}

		require.True(t, staleWorker.processNextJobIfAvailable(ctx))
		require.NoError(t, gen1CheckErr)

		stillGen2 := loadJob(t, db, "guard-complete")
		require.Equal(t, jobStatusProcessing, stillGen2.Status, "stale same-worker completion must not complete generation 2")
		require.Equal(t, sameLeaseWorkerID, stillGen2.LockedBy)
		require.Equal(t, int64(2), stillGen2.LeaseGeneration)

		release()
		require.True(t, <-gen2Done)
		require.NoError(t, gen2CheckErr)
		require.Equal(t, jobStatusCompleted, loadJob(t, db, "guard-complete").Status)
	})

	// Guard 4 (worker.go finishFailedJob).
	t.Run("finishFailedJob fences stale same-worker lease", func(t *testing.T) {
		insertDueJob(t, db, "guard-fail", jobregistry.TypeWorkflowRun)

		staleWorker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		staleWorker.heartbeatTick = make(chan time.Time)

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }
		defer release()

		var gen2Done <-chan bool
		var gen1CheckErr, gen2CheckErr error

		staleWorker.executors[jobregistry.ExecuteWorkflow] = func(_ context.Context, job *models.Job) error {
			if job.LeaseGeneration != 1 {
				gen1CheckErr = fmt.Errorf("expected generation 1, got %d", job.LeaseGeneration)
				return gen1CheckErr
			}
			var hijackErr error
			_, gen2Done, hijackErr = hijackLeaseSameWorker(ctx, db, job.ID, jobregistry.ExecuteWorkflow, func(_ context.Context, j2 *models.Job) error {
				if j2.LeaseGeneration != 2 {
					gen2CheckErr = fmt.Errorf("expected gen2 generation 2, got %d", j2.LeaseGeneration)
				}
				<-releaseGen2
				return nil
			})
			if hijackErr != nil {
				gen1CheckErr = hijackErr
				return hijackErr
			}
			return errors.New("stale worker error") // triggers finishFailedJob UPDATE with lease_generation = 1
		}

		require.True(t, staleWorker.processNextJobIfAvailable(ctx))
		require.NoError(t, gen1CheckErr)

		stillGen2 := loadJob(t, db, "guard-fail")
		require.Equal(t, jobStatusProcessing, stillGen2.Status, "stale same-worker finishFailedJob must not overwrite generation 2")
		require.Equal(t, sameLeaseWorkerID, stillGen2.LockedBy)
		require.Equal(t, int64(2), stillGen2.LeaseGeneration)
		require.Equal(t, 0, stillGen2.Attempts)
		require.Empty(t, stillGen2.LastError)

		release()
		require.True(t, <-gen2Done)
		require.NoError(t, gen2CheckErr)
		require.Equal(t, jobStatusCompleted, loadJob(t, db, "guard-fail").Status)
	})

	// Guard 2 (worker.go handleLockedJob recurring reschedule) + recurring attempts = 0 reset fencing.
	t.Run("recurring reschedule and attempts=0 reset fence stale same-worker lease", func(t *testing.T) {
		insertDueJob(t, db, "guard-recurring", jobregistry.TypeTrackedLinkSweep)

		staleWorker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		staleWorker.heartbeatTick = make(chan time.Time)

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }
		defer release()

		var gen2Done <-chan bool
		var staleGen1 models.Job
		var staleCtx1 context.Context
		var gen1CheckErr, gen2CheckErr, gen3CheckErr error

		staleWorker.executors[jobregistry.ExecuteTrackedLinkSweep] = func(execCtx context.Context, job *models.Job) error {
			staleGen1 = *job
			staleCtx1 = context.WithoutCancel(execCtx)
			if job.LeaseGeneration != 1 || job.Attempts != 0 {
				gen1CheckErr = fmt.Errorf("expected gen1 attempts=0, got gen=%d attempts=%d", job.LeaseGeneration, job.Attempts)
				return gen1CheckErr
			}
			var hijackErr error
			_, gen2Done, hijackErr = hijackLeaseSameWorker(ctx, db, job.ID, jobregistry.ExecuteTrackedLinkSweep, func(_ context.Context, j2 *models.Job) error {
				if j2.LeaseGeneration != 2 || j2.Attempts != 0 {
					gen2CheckErr = fmt.Errorf("expected gen2 attempts=0, got gen=%d attempts=%d", j2.LeaseGeneration, j2.Attempts)
				}
				<-releaseGen2
				return nil
			})
			if hijackErr != nil {
				gen1CheckErr = hijackErr
				return hijackErr
			}
			return nil // triggers handleLockedJob recurring reschedule UPDATE with lease_generation = 1
		}

		require.True(t, staleWorker.processNextJobIfAvailable(ctx))
		require.NoError(t, gen1CheckErr)

		stillGen2 := loadJob(t, db, "guard-recurring")
		require.Equal(t, jobStatusProcessing, stillGen2.Status, "stale same-worker recurring reschedule must not reset generation 2")
		require.Equal(t, int64(2), stillGen2.LeaseGeneration)

		// Let generation 2 complete and reschedule with attempts = 0, then acquire generation 3.
		release()
		require.True(t, <-gen2Done)
		require.NoError(t, gen2CheckErr)
		rescheduled := loadJob(t, db, "guard-recurring")
		require.Equal(t, jobStatusPending, rescheduled.Status)
		require.Equal(t, 0, rescheduled.Attempts)
		require.Equal(t, int64(2), rescheduled.LeaseGeneration)

		_, err := db.NewUpdate().Model((*models.Job)(nil)).Set("run_at = ?", time.Now().UTC().Add(-time.Second)).Where("id = ?", "guard-recurring").Exec(ctx)
		require.NoError(t, err)
		gen3Worker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		gen3Worker.executors[jobregistry.ExecuteTrackedLinkSweep] = func(execCtx context.Context, job *models.Job) error {
			if job.LeaseGeneration != 3 || job.Attempts != 0 {
				gen3CheckErr = fmt.Errorf("expected gen3 attempts=0, got gen=%d attempts=%d", job.LeaseGeneration, job.Attempts)
				return gen3CheckErr
			}
			// Both gen 1 and gen 3 have locked_by == sameLeaseWorkerID and attempts == 0;
			// only lease_generation fences gen 1.
			if err := providerwrite.RequireCurrentJobExecution(staleCtx1, db, staleGen1.ID); !errors.Is(err, providerwrite.ErrWriteInProgress) {
				gen3CheckErr = fmt.Errorf("expected stale gen1 ErrWriteInProgress, got %v", err)
				return gen3CheckErr
			}
			if err := providerwrite.RequireCurrentJobExecution(execCtx, db, job.ID); err != nil {
				gen3CheckErr = fmt.Errorf("gen3 RequireCurrentJobExecution: %w", err)
				return gen3CheckErr
			}
			staleCopy := staleGen1
			staleWorker.finishFailedJob(ctx, &staleCopy, errors.New("late recurring failure"))
			var cur models.Job
			if err := db.NewSelect().Model(&cur).Where("id = ?", job.ID).Scan(ctx); err != nil {
				gen3CheckErr = err
				return err
			}
			if cur.Status != jobStatusProcessing || cur.LeaseGeneration != 3 {
				gen3CheckErr = fmt.Errorf("stale finishFailedJob mutated gen3: status=%q gen=%d", cur.Status, cur.LeaseGeneration)
				return gen3CheckErr
			}
			return nil
		}
		require.True(t, gen3Worker.processNextJobIfAvailable(ctx))
		require.NoError(t, gen3CheckErr)
	})

	// Guard 1 (worker.go failAmbiguousStaleJobs).
	t.Run("failAmbiguousStaleJobs fences concurrent same-worker generation bump", func(t *testing.T) {
		insertDueJob(t, db, "guard-ambiguous", jobregistry.TypeRepostExecute)
		staleAt := time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute)
		_, err := db.NewUpdate().Model((*models.Job)(nil)).
			Set("status = ?, locked_by = ?, locked_at = ?, lease_generation = 1", jobStatusProcessing, sameLeaseWorkerID, staleAt).
			Where("id = ?", "guard-ambiguous").
			Exec(ctx)
		require.NoError(t, err)

		// One-shot query hook on this test's shared DB handle (subtests run sequentially).
		hook := &failAmbiguousRaceHook{db: db, jobID: "guard-ambiguous"}
		db.AddQueryHook(hook)

		sweeper := NewWorker(db, "sweeper", time.Hour, Services{Storage: stubStorage{}})
		cutoff := time.Now().UTC().Add(-jobregistry.StaleProcessingAge)
		require.NoError(t, sweeper.failAmbiguousStaleJobs(ctx, cutoff))
		require.True(t, hook.fired, "test hook must intercept failAmbiguousStaleJobs SELECT")

		// Because lease_generation advanced from 1 to 2 between SELECT and UPDATE,
		// failAmbiguousStaleJobs must NOT fail generation 2 even though locked_by
		// and locked_at still match.
		after := loadJob(t, db, "guard-ambiguous")
		require.Equal(t, jobStatusProcessing, after.Status, "failAmbiguousStaleJobs must fence on lease_generation")
		require.Equal(t, int64(2), after.LeaseGeneration)
		require.Equal(t, sameLeaseWorkerID, after.LockedBy)
	})

	// First-comment claim-before-send + lease fencing against real Postgres.
	t.Run("first-comment claim-before-send is fenced by lease_generation and at-most-once", func(t *testing.T) {
		_, err := db.NewInsert().Model(&models.User{ID: "fc-user", Email: "fc@example.test"}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Workspace{ID: "fc-ws", Name: "FC Workspace"}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.SocialAccount{
			ID: "fc-acc", WorkspaceID: "fc-ws", Slug: "fc-acc", Platform: "linkedin",
			AccountID: "p-fc", AccountUsername: "fc", AccessTokenEnc: []byte("tok"), IsActive: true, CapabilityState: "{}",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Publication{
			ID: "fc-pub", WorkspaceID: "fc-ws", CreatedByID: "fc-user", Title: "FC",
			SourceContent: "FC", MetadataJSON: "{}", ReleasePlanJSON: "{}",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.PublicationSegment{
			ID: "fc-pseg", PublicationID: "fc-pub", Position: 0, Body: "FC", SettingsJSON: "{}",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.Rendition{
			ID: "fc-ren", PublicationID: "fc-pub", SocialAccountID: "fc-acc", TargetKey: "linkedin:fc",
			Platform: "linkedin", Status: models.RenditionStatusPublished, SettingsJSON: "{}",
		}).Exec(ctx)
		require.NoError(t, err)
		_, err = db.NewInsert().Model(&models.RenditionSegment{
			ID: "fc-rseg", RenditionID: "fc-ren", PublicationSegmentID: "fc-pseg", Position: 0,
			Body: "FC", Status: models.RenditionStatusPublished, SettingsJSON: "{}", SourceOverridesJSON: "[]",
		}).Exec(ctx)
		require.NoError(t, err)

		insertDueJob(t, db, "guard-fc", jobregistry.TypeWorkflowRun)

		claimComment := func(execCtx context.Context, segID string) (bool, error) {
			claimed := false
			err := db.RunInTx(execCtx, &sql.TxOptions{}, func(txCtx context.Context, tx bun.Tx) error {
				if err := providerwrite.RequireCurrentJobExecution(txCtx, tx, ""); err != nil {
					return err
				}
				res, err := tx.NewInsert().Model(&models.RenditionFirstComment{
					RenditionSegmentID: segID, Status: models.RenditionStatusPublishing,
				}).On("CONFLICT (rendition_segment_id) DO NOTHING").Exec(txCtx)
				if err != nil {
					return err
				}
				rows, err := res.RowsAffected()
				claimed = rows == 1
				return err
			})
			return claimed, err
		}

		staleWorker := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		staleWorker.heartbeatTick = make(chan time.Time)

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }
		defer release()

		var gen2Done <-chan bool
		commentPosts := 0
		var fcCheckErr error

		staleWorker.executors[jobregistry.ExecuteWorkflow] = func(staleCtx context.Context, job *models.Job) error {
			var gen2Ctx context.Context
			gen2Ready := make(chan struct{})
			var hijackErr error
			_, gen2Done, hijackErr = hijackLeaseSameWorker(ctx, db, job.ID, jobregistry.ExecuteWorkflow, func(g2Ctx context.Context, _ *models.Job) error {
				gen2Ctx = g2Ctx
				close(gen2Ready)
				<-releaseGen2
				return nil
			})
			if hijackErr != nil {
				fcCheckErr = hijackErr
				return hijackErr
			}
			<-gen2Ready

			// Stale gen 1 cannot claim first comment.
			claimed, err := claimComment(staleCtx, "fc-rseg")
			if !errors.Is(err, providerwrite.ErrWriteInProgress) || claimed {
				fcCheckErr = fmt.Errorf("stale gen1 claimComment = (%v, %v), want (false, ErrWriteInProgress)", claimed, err)
				return fcCheckErr
			}

			// Active gen 2 claims once and posts once.
			claimed, err = claimComment(gen2Ctx, "fc-rseg")
			if err != nil || !claimed {
				fcCheckErr = fmt.Errorf("active gen2 claimComment = (%v, %v), want (true, nil)", claimed, err)
				return fcCheckErr
			}
			commentPosts++

			// Re-claiming the same segment under active gen 2 returns false (at-most-once).
			claimedAgain, err := claimComment(gen2Ctx, "fc-rseg")
			if err != nil || claimedAgain {
				fcCheckErr = fmt.Errorf("duplicate gen2 claimComment = (%v, %v), want (false, nil)", claimedAgain, err)
				return fcCheckErr
			}
			return nil
		}

		require.True(t, staleWorker.processNextJobIfAvailable(ctx))
		require.NoError(t, fcCheckErr)
		release()
		require.True(t, <-gen2Done)
		require.Equal(t, 1, commentPosts)
	})
}

// TestWorkerLeaseGenerationInterleavedScheduleRealPostgres exhaustively runs
// all 16 combinations of (recurring, heartbeatBeforeSteal, failGen1, failGen2)
// directly against PostgreSQL using real BackgroundWorker methods and the SAME
// worker ID across generations.
func TestWorkerLeaseGenerationInterleavedScheduleRealPostgres(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	ctx := t.Context()

	for mask := range 16 {
		recurring := mask&1 != 0
		doHeartbeatBeforeSteal := mask&2 != 0
		failGen1 := mask&4 != 0
		failGen2 := mask&8 != 0
		jobID := fmt.Sprintf("sched-%d", mask)
		jobType := jobregistry.TypeWorkflowRun
		execKind := jobregistry.ExecuteWorkflow
		if recurring {
			jobType = jobregistry.TypeTrackedLinkSweep
			execKind = jobregistry.ExecuteTrackedLinkSweep
		}
		insertDueJob(t, db, jobID, jobType)

		w1 := NewWorker(db, sameLeaseWorkerID, time.Hour, Services{Storage: stubStorage{}})
		ticks := make(chan time.Time)
		w1.heartbeatTick = ticks

		releaseGen2 := make(chan struct{})
		var releaseOnce sync.Once
		release := func() { releaseOnce.Do(func() { close(releaseGen2) }) }

		var gen2Done <-chan bool
		var staleGen1Ctx context.Context
		var gen2Num int64
		var gen1CheckErr, gen2CheckErr error

		w1.executors[execKind] = func(execCtx context.Context, job *models.Job) error {
			gen1 := job.LeaseGeneration
			if gen1 != 1 {
				gen1CheckErr = fmt.Errorf("mask=%d: initial lease_generation = %d, want 1", mask, gen1)
				return gen1CheckErr
			}
			staleGen1Ctx = context.WithoutCancel(execCtx)

			if doHeartbeatBeforeSteal {
				ticks <- time.Now()
				if err := waitForLockedAtAfter(ctx, db, jobID, job.LockedAt); err != nil {
					gen1CheckErr = fmt.Errorf("mask=%d: %w", mask, err)
					return gen1CheckErr
				}
				if err := providerwrite.RequireCurrentJobExecution(execCtx, db, jobID); err != nil {
					gen1CheckErr = fmt.Errorf("mask=%d: RequireCurrentJobExecution: %w", mask, err)
					return gen1CheckErr
				}
			}

			gen2, done, hijackErr := hijackLeaseSameWorker(ctx, db, jobID, execKind, func(gen2Ctx context.Context, j2 *models.Job) error {
				if j2.LeaseGeneration != gen1+1 {
					gen2CheckErr = fmt.Errorf("mask=%d: gen2 lease_generation = %d, want %d", mask, j2.LeaseGeneration, gen1+1)
				} else if err := providerwrite.RequireCurrentJobExecution(gen2Ctx, db, jobID); err != nil {
					gen2CheckErr = fmt.Errorf("mask=%d: gen2 RequireCurrentJobExecution: %w", mask, err)
				}
				<-releaseGen2
				if failGen2 {
					return errors.New("gen2 transient error")
				}
				return nil
			})
			gen2Done = done
			if hijackErr != nil {
				gen1CheckErr = fmt.Errorf("mask=%d: %w", mask, hijackErr)
				return gen1CheckErr
			}
			gen2Num = gen2.LeaseGeneration

			// Stale gen 1 fence check must always fail against real Postgres.
			if err := providerwrite.RequireCurrentJobExecution(staleGen1Ctx, db, jobID); !errors.Is(err, providerwrite.ErrWriteInProgress) {
				gen1CheckErr = fmt.Errorf("mask=%d: stale gen1 RequireCurrentJobExecution = %v, want ErrWriteInProgress", mask, err)
				return gen1CheckErr
			}

			if failGen1 {
				return errors.New("gen1 stale failure")
			}
			return nil
		}

		require.True(t, w1.processNextJobIfAvailable(ctx), "mask=%d", mask)
		if gen1CheckErr != nil {
			release()
			if gen2Done != nil {
				<-gen2Done
			}
			require.NoError(t, gen1CheckErr)
		}

		// Regardless of whether gen 1 returned nil or error, gen 2 must remain processing and untouched.
		mid := loadJob(t, db, jobID)
		if mid.Status != jobStatusProcessing || mid.LockedBy != sameLeaseWorkerID || mid.LeaseGeneration != gen2Num || mid.Attempts != 0 {
			release()
			<-gen2Done
		}
		require.Equal(t, jobStatusProcessing, mid.Status, "mask=%d", mask)
		require.Equal(t, sameLeaseWorkerID, mid.LockedBy, "mask=%d", mask)
		require.Equal(t, gen2Num, mid.LeaseGeneration, "mask=%d", mask)
		require.Equal(t, 0, mid.Attempts, "mask=%d", mask)

		release()
		require.True(t, <-gen2Done, "mask=%d", mask)
		require.NoError(t, gen2CheckErr)

		final := loadJob(t, db, jobID)
		require.Equal(t, gen2Num, final.LeaseGeneration, "mask=%d", mask)
		require.Empty(t, final.LockedBy, "mask=%d", mask)
		switch {
		case failGen2:
			require.Equal(t, jobStatusPending, final.Status, "mask=%d", mask)
			require.Equal(t, 1, final.Attempts, "mask=%d", mask)
		case recurring:
			require.Equal(t, jobStatusPending, final.Status, "mask=%d", mask)
			require.Equal(t, 0, final.Attempts, "mask=%d", mask)
		default:
			require.Equal(t, jobStatusCompleted, final.Status, "mask=%d", mask)
		}
		// Even after finalization, stale gen 1's RequireCurrentJobExecution must stay rejected.
		require.ErrorIs(t, providerwrite.RequireCurrentJobExecution(staleGen1Ctx, db, jobID), providerwrite.ErrWriteInProgress, "mask=%d", mask)

		_, err := db.NewDelete().Model((*models.Job)(nil)).Where("id = ?", jobID).Exec(ctx)
		require.NoError(t, err, "mask=%d", mask)
	}
}
