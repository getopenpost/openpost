package queue

import (
	"context"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/jobregistry"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/providerwrite"
	"github.com/openpost/backend/internal/services/publisher"
	"github.com/stretchr/testify/require"
)

type leaseActionKind int

const (
	actAcquire leaseActionKind = iota
	actHeartbeat
	actAdvanceClock
	actStaleSweep
	actBeginWriteFence
	actProviderCall
	actCheckpoint
	actClaimFirstComment
	actPostFirstComment
	actSaveFirstComment
	actFinalizeComplete
	actFinalizeFail
	actRecurringReset
	leaseActionCount
)

type providerOutcome int

const (
	outcomeOK providerOutcome = iota
	outcomeTimeout
	outcomeReject
	outcomeCrash
)

type leaseAction struct {
	kind      leaseActionKind
	worker    int
	deltaSec  int64
	outcome   providerOutcome
	retryable bool
	commentOK bool
}

func (a leaseAction) String() string {
	switch a.kind {
	case actAcquire:
		return fmt.Sprintf("Acquire(w=%d)", a.worker)
	case actHeartbeat:
		return fmt.Sprintf("Heartbeat(w=%d)", a.worker)
	case actAdvanceClock:
		return fmt.Sprintf("AdvanceClock(+%ds)", a.deltaSec)
	case actStaleSweep:
		return "StaleSweep()"
	case actBeginWriteFence:
		return fmt.Sprintf("BeginWriteFence(w=%d)", a.worker)
	case actProviderCall:
		names := []string{"ok", "timeout", "reject", "crash"}
		return fmt.Sprintf("ProviderCall(w=%d, %s)", a.worker, names[a.outcome])
	case actCheckpoint:
		return fmt.Sprintf("Checkpoint(w=%d)", a.worker)
	case actClaimFirstComment:
		return fmt.Sprintf("ClaimFirstComment(w=%d)", a.worker)
	case actPostFirstComment:
		return fmt.Sprintf("PostFirstComment(w=%d, ok=%t)", a.worker, a.commentOK)
	case actSaveFirstComment:
		return fmt.Sprintf("SaveFirstComment(w=%d)", a.worker)
	case actFinalizeComplete:
		return fmt.Sprintf("FinalizeComplete(w=%d)", a.worker)
	case actFinalizeFail:
		return fmt.Sprintf("FinalizeFail(w=%d, retryable=%t)", a.worker, a.retryable)
	case actRecurringReset:
		return fmt.Sprintf("RecurringReset(w=%d)", a.worker)
	default:
		return fmt.Sprintf("Unknown(%d)", a.kind)
	}
}

// leaseModel faithfully mirrors the database and worker invariants implemented
// in queue/worker.go, providerwrite/service.go, publisher/first_comment.go and
// publisher/job_end.go under a deterministic virtual clock.
type leaseModel struct {
	clock      int64
	staleAge   int64
	idempotent bool
	recurring  bool

	// Job row.
	jobStatus       string
	lockedBy        int // -1 when unlocked
	lockedAt        int64
	leaseGeneration int64
	attempts        int
	maxAttempts     int
	runAt           int64
	settled         bool

	// ProviderWriteAttempt + provider side effects.
	attemptStatus      string
	submissionState    string
	retrySafety        string
	externalID         string
	providerRef        string
	nonIdempotentSends int // sends whose outcome was not a definitive safe rejection
	acceptedWrites     int
	definitiveRejects  int
	acceptedExternalID string
	seenAcceptedOnce   bool

	// RenditionFirstComment + provider side effects.
	commentClaimed   bool
	commentStatus    string
	commentPostCalls int

	// Per-worker local state.
	workers []modelWorker
}

type modelWorker struct {
	holding        bool
	gen            int64
	attempts       int
	lockedAt       int64
	hasFence       bool
	claimedComment bool
	commentPosted  bool
	commentOutcome string
}

func newLeaseModel(numWorkers int, recurring, idempotent bool) *leaseModel {
	return &leaseModel{
		clock:           100,
		staleAge:        300,
		idempotent:      idempotent,
		recurring:       recurring,
		jobStatus:       jobStatusPending,
		lockedBy:        -1,
		maxAttempts:     3,
		runAt:           100,
		attemptStatus:   "none",
		submissionState: "not_sent",
		retrySafety:     "never",
		commentStatus:   "none",
		workers:         make([]modelWorker, numWorkers),
	}
}

func (m *leaseModel) isCurrentOwner(wIdx int) bool {
	w := m.workers[wIdx]
	return w.holding &&
		m.jobStatus == jobStatusProcessing &&
		m.lockedBy == wIdx &&
		m.leaseGeneration == w.gen
}

// requireCurrentJobExecution mirrors providerwrite.RequireCurrentJobExecution.
func (m *leaseModel) requireCurrentJobExecution(wIdx int) bool {
	w := m.workers[wIdx]
	return w.holding &&
		m.jobStatus == jobStatusProcessing &&
		w.gen > 0 &&
		m.leaseGeneration == w.gen
}

func (m *leaseModel) step(act leaseAction) error {
	prevGen := m.leaseGeneration
	prevAccepted := m.seenAcceptedOnce
	prevExtID := m.acceptedExternalID

	if act.worker < 0 || act.worker >= len(m.workers) {
		return nil
	}
	w := &m.workers[act.worker]
	staleBefore := w.holding && (m.jobStatus != jobStatusProcessing || m.leaseGeneration != w.gen)

	switch act.kind {
	case actAcquire:
		if m.jobStatus == jobStatusPending && m.clock >= m.runAt && !w.holding {
			m.jobStatus = jobStatusProcessing
			m.lockedBy = act.worker
			m.lockedAt = m.clock
			m.leaseGeneration++
			*w = modelWorker{
				holding:  true,
				gen:      m.leaseGeneration,
				attempts: m.attempts,
				lockedAt: m.lockedAt,
			}
			if m.leaseGeneration != prevGen+1 {
				return fmt.Errorf("acquire did not increment lease_generation: %d -> %d", prevGen, m.leaseGeneration)
			}
		}

	case actHeartbeat:
		if !w.holding {
			break
		}
		if m.isCurrentOwner(act.worker) {
			if staleBefore {
				return fmt.Errorf("stale worker %d renewed heartbeat", act.worker)
			}
			m.lockedAt = m.clock
		} else {
			// Heartbeat affected 0 rows -> worker cancels its lease.
			w.holding = false
			w.hasFence = false
		}

	case actAdvanceClock:
		if act.deltaSec > 0 {
			m.clock += act.deltaSec
		}

	case actStaleSweep:
		if m.jobStatus == jobStatusProcessing && m.clock-m.lockedAt >= m.staleAge {
			// MarkStaleJobAttempts fences in-flight writes before requeuing.
			if m.attemptStatus == providerwrite.StatusSending {
				m.attemptStatus = providerwrite.StatusAmbiguous
				if m.submissionState == "pending" {
					m.retrySafety = "reconcile_only"
				} else {
					m.submissionState = "unknown"
					if m.idempotent {
						m.retrySafety = "idempotent"
					} else {
						m.retrySafety = "never"
					}
				}
			}
			m.jobStatus = jobStatusPending
			m.lockedBy = -1
			m.lockedAt = 0
			m.runAt = m.clock
		}

	case actBeginWriteFence:
		if !w.holding || w.hasFence {
			break
		}
		if !m.requireCurrentJobExecution(act.worker) {
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d entered write fence", act.worker)
		}
		// Mirror providerwrite.Service.Execute attempt state transitions.
		canPrepare := m.attemptStatus == "none" ||
			(m.attemptStatus == providerwrite.StatusDefiniteFailure && (m.retrySafety == "safe" || m.retrySafety == "idempotent")) ||
			(m.attemptStatus == providerwrite.StatusAmbiguous && m.retrySafety == "idempotent")
		if !canPrepare {
			break
		}
		m.attemptStatus = providerwrite.StatusSending
		m.submissionState = "unknown"
		if m.idempotent {
			m.retrySafety = "idempotent"
		} else {
			m.retrySafety = "never"
		}
		w.hasFence = true

	case actCheckpoint:
		if !w.hasFence {
			break
		}
		if m.attemptStatus == providerwrite.StatusSending {
			m.submissionState = "pending"
			m.providerRef = "prov-ref-1"
			m.retrySafety = "reconcile_only"
		}

	case actProviderCall:
		if !w.hasFence {
			break
		}
		w.hasFence = false
		switch act.outcome {
		case outcomeOK:
			if !m.idempotent {
				m.nonIdempotentSends++
			}
			m.acceptedWrites++
			// Mirror sendPrepared: even if StaleSweep marked attempt ambiguous,
			// the fence owner's confirmed acceptance is persisted verbatim.
			if m.attemptStatus == providerwrite.StatusSending || m.attemptStatus == providerwrite.StatusAmbiguous {
				m.attemptStatus = providerwrite.StatusAccepted
				m.submissionState = "accepted"
				if m.externalID == "" {
					m.externalID = fmt.Sprintf("ext-gen-%d", w.gen)
				}
				m.seenAcceptedOnce = true
				if m.acceptedExternalID == "" {
					m.acceptedExternalID = m.externalID
				}
			}
		case outcomeTimeout:
			if !m.idempotent {
				m.nonIdempotentSends++
			}
			if m.attemptStatus == providerwrite.StatusSending {
				m.attemptStatus = providerwrite.StatusAmbiguous
				m.submissionState = "unknown"
				if m.idempotent {
					m.retrySafety = "idempotent"
				} else {
					m.retrySafety = "never"
				}
			}
		case outcomeReject:
			m.definitiveRejects++
			if m.attemptStatus == providerwrite.StatusSending {
				m.attemptStatus = providerwrite.StatusDefiniteFailure
				m.submissionState = "rejected"
				m.retrySafety = "safe"
			}
			// If StaleSweep already marked it ambiguous, keep ambiguous.
		case outcomeCrash:
			if !m.idempotent {
				m.nonIdempotentSends++
			}
			// Worker crashes mid-flight; attempt stays sending until StaleSweep.
			w.holding = false
			w.claimedComment = false
			w.commentPosted = false
		}

	case actClaimFirstComment:
		if !w.holding || m.attemptStatus != providerwrite.StatusAccepted {
			break
		}
		// fencedTx requires current job execution.
		if !m.requireCurrentJobExecution(act.worker) {
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d claimed first comment", act.worker)
		}
		if !m.commentClaimed {
			m.commentClaimed = true
			m.commentStatus = models.RenditionStatusPublishing
			w.claimedComment = true
		}

	case actPostFirstComment:
		if !w.claimedComment || w.commentPosted {
			break
		}
		// publishFirstComment rechecks RequireCurrentJobExecution right before PostFirstComment.
		if !m.requireCurrentJobExecution(act.worker) {
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d posted first comment", act.worker)
		}
		m.commentPostCalls++
		w.commentPosted = true
		if act.commentOK {
			w.commentOutcome = models.RenditionStatusPublished
		} else {
			w.commentOutcome = models.RenditionStatusFailed
		}

	case actSaveFirstComment:
		if !w.commentPosted {
			break
		}
		if !m.requireCurrentJobExecution(act.worker) {
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d saved first comment", act.worker)
		}
		m.commentStatus = w.commentOutcome
		w.claimedComment = false
		w.commentPosted = false

	case actFinalizeComplete:
		if !w.holding || m.recurring {
			break
		}
		if !m.isCurrentOwner(act.worker) {
			w.holding = false
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d finalized complete", act.worker)
		}
		m.jobStatus = jobStatusCompleted
		m.lockedBy = -1
		m.lockedAt = 0
		w.holding = false
		w.hasFence = false

	case actFinalizeFail:
		if !w.holding {
			break
		}
		if !m.isCurrentOwner(act.worker) {
			w.holding = false
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d finalized failure", act.worker)
		}
		m.attempts++
		switch {
		case m.recurring && act.retryable && m.attempts >= m.maxAttempts:
			// Recurring job resets attempts to 0 on retry exhaustion.
			m.jobStatus = jobStatusPending
			m.attempts = 0
			m.runAt = m.clock
		case !act.retryable || m.attempts >= m.maxAttempts:
			m.jobStatus = jobStatusFailed
			m.settled = true
		default:
			m.jobStatus = jobStatusPending
			m.runAt = m.clock
		}
		m.lockedBy = -1
		m.lockedAt = 0
		w.holding = false
		w.hasFence = false

	case actRecurringReset:
		if !w.holding || !m.recurring {
			break
		}
		if !m.isCurrentOwner(act.worker) {
			w.holding = false
			break
		}
		if staleBefore {
			return fmt.Errorf("stale worker %d performed recurring reset", act.worker)
		}
		m.jobStatus = jobStatusPending
		m.attempts = 0
		m.lockedBy = -1
		m.lockedAt = 0
		m.runAt = m.clock
		w.holding = false
		w.hasFence = false
	}

	return m.checkInvariants(prevGen, prevAccepted, prevExtID)
}

func (m *leaseModel) checkInvariants(prevGen int64, prevAccepted bool, prevExtID string) error {
	if m.leaseGeneration < prevGen {
		return fmt.Errorf("lease_generation regressed: %d -> %d", prevGen, m.leaseGeneration)
	}
	if !m.idempotent && m.nonIdempotentSends > 1 {
		return fmt.Errorf("non-idempotent provider write executed %d times (>1)", m.nonIdempotentSends)
	}
	if !m.idempotent && m.acceptedWrites > 1 {
		return fmt.Errorf("non-idempotent provider write accepted %d times (>1)", m.acceptedWrites)
	}
	if m.commentPostCalls > 1 {
		return fmt.Errorf("first comment posted %d times (>1)", m.commentPostCalls)
	}
	if prevAccepted {
		if m.attemptStatus != providerwrite.StatusAccepted {
			return fmt.Errorf("accepted write reverted to %q", m.attemptStatus)
		}
		if m.externalID != prevExtID {
			return fmt.Errorf("accepted external_id changed: %q -> %q", prevExtID, m.externalID)
		}
	}
	if m.jobStatus == jobStatusFailed {
		if !m.settled {
			return fmt.Errorf("terminal failed job was not settled atomically")
		}
		if m.lockedBy != -1 || m.lockedAt != 0 {
			return fmt.Errorf("terminal failed job retained lock (worker=%d lockedAt=%d)", m.lockedBy, m.lockedAt)
		}
	}
	if m.jobStatus == jobStatusCompleted && (m.lockedBy != -1 || m.lockedAt != 0) {
		return fmt.Errorf("completed job retained lock (worker=%d lockedAt=%d)", m.lockedBy, m.lockedAt)
	}
	return nil
}

func replayLeaseTrace(numWorkers int, recurring, idempotent bool, trace []leaseAction) error {
	model := newLeaseModel(numWorkers, recurring, idempotent)
	for i, act := range trace {
		if err := model.step(act); err != nil {
			return fmt.Errorf("step %d (%s): %w", i, act, err)
		}
	}
	return nil
}

// shrinkLeaseTrace runs delta-debugging (ddmin) to find a minimal failing trace.
func shrinkLeaseTrace(trace []leaseAction, fails func([]leaseAction) bool) []leaseAction {
	current := slices.Clone(trace)
	granularity := 2
	for len(current) >= 2 {
		chunkSize := (len(current) + granularity - 1) / granularity
		reduced := false
		for start := 0; start < len(current); start += chunkSize {
			end := min(start+chunkSize, len(current))
			candidate := make([]leaseAction, 0, len(current)-(end-start))
			candidate = append(candidate, current[:start]...)
			candidate = append(candidate, current[end:]...)
			if len(candidate) > 0 && fails(candidate) {
				current = candidate
				granularity = max(granularity-1, 2)
				reduced = true
				break
			}
		}
		if !reduced {
			if granularity >= len(current) {
				break
			}
			granularity = min(granularity*2, len(current))
		}
	}
	return current
}

func formatTrace(trace []leaseAction) string {
	parts := make([]string, len(trace))
	for i, act := range trace {
		parts[i] = fmt.Sprintf("[%d] %s", i, act)
	}
	return strings.Join(parts, " -> ")
}

func TestLeaseTraceShrinkerMinimizesTrace(t *testing.T) {
	t.Parallel()
	trace := make([]leaseAction, 20)
	for i := range trace {
		trace[i] = leaseAction{kind: actHeartbeat, worker: i % 3}
	}
	trace[4] = leaseAction{kind: actAcquire, worker: 0}
	trace[11] = leaseAction{kind: actStaleSweep}
	trace[17] = leaseAction{kind: actFinalizeComplete, worker: 0}

	minimal := shrinkLeaseTrace(trace, func(cand []leaseAction) bool {
		hasAcq, hasSweep, hasFin := false, false, false
		for _, a := range cand {
			switch a.kind {
			case actAcquire:
				hasAcq = true
			case actStaleSweep:
				if hasAcq {
					hasSweep = true
				}
			case actFinalizeComplete:
				if hasSweep {
					hasFin = true
				}
			}
		}
		return hasFin
	})
	require.Len(t, minimal, 3)
	require.Equal(t, []leaseActionKind{actAcquire, actStaleSweep, actFinalizeComplete}, []leaseActionKind{minimal[0].kind, minimal[1].kind, minimal[2].kind})
}

func TestLeaseGenerationFencingModel(t *testing.T) {
	t.Parallel()
	const traces = 2000
	const stepsPerTrace = 30

	for seed := uint64(1); seed <= traces; seed++ {
		rng := rand.New(rand.NewPCG(seed, seed^0x517cc1b727220a95))
		numWorkers := 2 + rng.IntN(3) // 2..4 concurrent workers
		recurring := seed%4 == 0
		idempotent := seed%5 == 0

		trace := make([]leaseAction, stepsPerTrace)
		for i := range stepsPerTrace {
			trace[i] = leaseAction{
				kind:      leaseActionKind(rng.IntN(int(leaseActionCount))),
				worker:    rng.IntN(numWorkers),
				deltaSec:  int64(1 + rng.IntN(340)),
				outcome:   providerOutcome(rng.IntN(4)),
				retryable: rng.IntN(2) == 0,
				commentOK: rng.IntN(2) == 0,
			}
		}

		if err := replayLeaseTrace(numWorkers, recurring, idempotent, trace); err != nil {
			minimal := shrinkLeaseTrace(trace, func(cand []leaseAction) bool {
				return replayLeaseTrace(numWorkers, recurring, idempotent, cand) != nil
			})
			t.Fatalf("seed=%d workers=%d recurring=%t idempotent=%t failed: %v\nminimal trace (%d steps): %s",
				seed, numWorkers, recurring, idempotent, err, len(minimal), formatTrace(minimal))
		}
	}
}

// TestPostgresLeaseGenerationFencesStaleStealAndRecurringReset exercises the
// exact production SQL fencing clauses against PostgreSQL for transitions not
// covered by worker_lease_test.go:
//  1. Healthy heartbeat moves locked_at while RequireCurrentJobExecution still succeeds.
//  2. Stale sweep + worker B steal increments lease_generation and fences worker A's
//     stale heartbeat, stale RequireCurrentJobExecution, and stale finalization writes.
//  3. Recurring job completion resets attempts = 0, yet lease_generation still fences
//     an earlier worker whose snapshot also had attempts = 0.
func TestPostgresLeaseGenerationFencesStaleStealAndRecurringReset(t *testing.T) {
	t.Parallel()
	db := createTestDB(t)
	ctx := t.Context()

	t.Run("steal fences stale heartbeat, write check, and finalization even after locked_at moves", func(t *testing.T) {
		insertDueJob(t, db, "fence-steal", jobregistry.TypeWorkflowRun)

		// Worker A claims the job (lease_generation = 1).
		workerA := NewWorker(db, "worker-a", time.Hour, Services{})
		workerB := NewWorker(db, "worker-b", time.Hour, Services{})

		claim := func(workerID string) models.Job {
			t.Helper()
			var job models.Job
			err := db.NewRaw(`
				WITH next_job AS (
					SELECT id FROM jobs WHERE id = 'fence-steal' AND status = ? FOR UPDATE SKIP LOCKED LIMIT 1
				)
				UPDATE jobs
				SET status = ?, locked_at = CURRENT_TIMESTAMP, locked_by = ?, lease_generation = lease_generation + 1
				FROM next_job
				WHERE jobs.id = next_job.id AND jobs.status = ?
				RETURNING jobs.id, jobs.type, jobs.scope_id, jobs.dedupe_key, jobs.payload, jobs.status, jobs.run_at,
					jobs.attempts, jobs.max_attempts, jobs.last_error, jobs.locked_at, jobs.locked_by, jobs.lease_generation, jobs.created_at
			`, jobStatusPending, jobStatusProcessing, workerID, jobStatusPending).Scan(ctx, &job)
			require.NoError(t, err)
			return job
		}

		leaseA := claim("worker-a")
		require.Equal(t, int64(1), leaseA.LeaseGeneration)

		// Healthy heartbeat moves locked_at forward; RequireCurrentJobExecution
		// with leaseA's original LockedAt must still succeed because
		// lease_generation is the lease identity.
		movedLockedAt := leaseA.LockedAt.Add(30 * time.Second).UTC()
		res, err := db.NewUpdate().Model((*models.Job)(nil)).
			Set("locked_at = ?", movedLockedAt).
			Where("id = ? AND status = ? AND locked_by = ? AND lease_generation = ?", leaseA.ID, jobStatusProcessing, "worker-a", leaseA.LeaseGeneration).
			Exec(ctx)
		require.NoError(t, err)
		rows, err := res.RowsAffected()
		require.NoError(t, err)
		require.Equal(t, int64(1), rows)

		ctxA := publisher.WithJobExecution(ctx, leaseA.ID, leaseA.Attempts, leaseA.LockedAt, leaseA.LeaseGeneration)
		require.NoError(t, providerwrite.RequireCurrentJobExecution(ctxA, db, leaseA.ID),
			"moving locked_at via healthy heartbeat must not invalidate lease_generation")

		// Age the lease past StaleProcessingAge and run production stale recovery.
		staleAt := time.Now().UTC().Add(-jobregistry.StaleProcessingAge - time.Minute)
		_, err = db.NewUpdate().Model((*models.Job)(nil)).Set("locked_at = ?", staleAt).Where("id = ?", leaseA.ID).Exec(ctx)
		require.NoError(t, err)
		workerB.requeueStaleProcessingJobs(ctx)

		requeued := loadJob(t, db, leaseA.ID)
		require.Equal(t, jobStatusPending, requeued.Status)
		require.Equal(t, int64(1), requeued.LeaseGeneration)

		// Worker B steals the job -> lease_generation becomes 2.
		leaseB := claim("worker-b")
		require.Equal(t, int64(2), leaseB.LeaseGeneration)
		require.Equal(t, "worker-b", leaseB.LockedBy)

		// Worker A's stale heartbeat must affect 0 rows and leave worker B's lock untouched.
		staleHB, err := db.NewUpdate().Model((*models.Job)(nil)).
			Set("locked_at = ?", time.Now().UTC()).
			Where("id = ? AND status = ? AND locked_by = ? AND lease_generation = ?", leaseA.ID, jobStatusProcessing, "worker-a", leaseA.LeaseGeneration).
			Exec(ctx)
		require.NoError(t, err)
		hbRows, err := staleHB.RowsAffected()
		require.NoError(t, err)
		require.Zero(t, hbRows)

		// Worker A's stale providerwrite fence check must fail with ErrWriteInProgress.
		require.ErrorIs(t, providerwrite.RequireCurrentJobExecution(ctxA, db, leaseA.ID), providerwrite.ErrWriteInProgress)

		// Worker B's fence check must succeed.
		ctxB := publisher.WithJobExecution(ctx, leaseB.ID, leaseB.Attempts, leaseB.LockedAt, leaseB.LeaseGeneration)
		require.NoError(t, providerwrite.RequireCurrentJobExecution(ctxB, db, leaseB.ID))

		// Worker A's stale finishFailedJob must not overwrite worker B's active lease.
		workerA.finishFailedJob(ctx, &leaseA, context.DeadlineExceeded)
		stillOwnedByB := loadJob(t, db, leaseA.ID)
		require.Equal(t, jobStatusProcessing, stillOwnedByB.Status)
		require.Equal(t, "worker-b", stillOwnedByB.LockedBy)
		require.Equal(t, int64(2), stillOwnedByB.LeaseGeneration)
	})

	t.Run("recurring job attempts reset to 0 still fences prior lease_generation", func(t *testing.T) {
		insertDueJob(t, db, "fence-recurring", jobregistry.TypeTrackedLinkSweep)

		workerA := NewWorker(db, "worker-a", time.Hour, Services{})
		workerB := NewWorker(db, "worker-b", time.Hour, Services{})

		var capturedA models.Job
		workerA.executors[jobregistry.ExecuteTrackedLinkSweep] = func(_ context.Context, job *models.Job) error {
			capturedA = *job
			return nil
		}
		require.True(t, workerA.processNextJobIfAvailable(ctx))
		require.Equal(t, int64(1), capturedA.LeaseGeneration)
		require.Equal(t, 0, capturedA.Attempts)

		// After recurring reschedule, status is pending and attempts reset to 0.
		rescheduled := loadJob(t, db, "fence-recurring")
		require.Equal(t, jobStatusPending, rescheduled.Status)
		require.Equal(t, 0, rescheduled.Attempts)
		require.Equal(t, int64(1), rescheduled.LeaseGeneration)

		// Make the next occurrence due now so worker B claims it (attempts still 0, lease_generation = 2).
		_, err := db.NewUpdate().Model((*models.Job)(nil)).Set("run_at = ?", time.Now().UTC().Add(-time.Second)).Where("id = ?", "fence-recurring").Exec(ctx)
		require.NoError(t, err)

		var capturedB models.Job
		workerB.executors[jobregistry.ExecuteTrackedLinkSweep] = func(execCtx context.Context, job *models.Job) error {
			capturedB = *job
			// Both worker A and worker B observed attempts == 0, yet worker A's
			// generation (1) is rejected while worker B's generation (2) passes.
			require.Equal(t, 0, job.Attempts)
			require.Equal(t, int64(2), job.LeaseGeneration)
			staleCtxA := publisher.WithJobExecution(execCtx, capturedA.ID, capturedA.Attempts, capturedA.LockedAt, capturedA.LeaseGeneration)
			require.ErrorIs(t, providerwrite.RequireCurrentJobExecution(staleCtxA, db, capturedA.ID), providerwrite.ErrWriteInProgress)
			require.NoError(t, providerwrite.RequireCurrentJobExecution(execCtx, db, job.ID))

			// Worker A's stale finishFailedJob must not disturb worker B's run.
			staleCopy := capturedA
			workerA.finishFailedJob(execCtx, &staleCopy, context.Canceled)
			cur := loadJob(t, db, "fence-recurring")
			require.Equal(t, jobStatusProcessing, cur.Status)
			require.Equal(t, "worker-b", cur.LockedBy)
			require.Equal(t, int64(2), cur.LeaseGeneration)
			return nil
		}
		require.True(t, workerB.processNextJobIfAvailable(ctx))
		require.Equal(t, int64(2), capturedB.LeaseGeneration)
	})
}
