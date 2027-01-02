package workflows

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/uptrace/bun"
)

// aiPolicy is what a run's AI steps follow. Most runs have no row.
type aiPolicy struct {
	// Automatic runs began at a source, not by hand.
	Automatic bool
	// PausedSeconds is how long the run waited for the AI allowance.
	PausedSeconds int64
}

func loadAIPolicy(ctx context.Context, db bun.IDB, runID string) (aiPolicy, error) {
	var policy aiPolicy
	err := db.NewRaw("SELECT automatic,paused_seconds FROM workflow_ai_runs WHERE run_id=?", runID).Scan(ctx, &policy)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return policy, err
}

// clock is when the 30 days of a run began. Waiting for the AI allowance is
// not part of them.
func (p aiPolicy) clock(record runRecord) time.Time {
	return record.CreatedAt.Add(time.Duration(p.PausedSeconds) * time.Second)
}

// runClock is the same moment in a query over runs.
const runClock = "?TableAlias.created_at + COALESCE((SELECT paused_seconds FROM workflow_ai_runs WHERE run_id=?TableAlias.id),0) * interval '1 second'"

// resumeWithAllowance wakes runs that wait for the allowance when it has room
// before its reset, for example after a change to a bigger plan. Only this wait
// carries a message. One that ends within minutes needs no help.
func (s *Service) resumeWithAllowance(ctx context.Context, now time.Time) error {
	later := now.Add(10 * time.Minute)
	var waiting []struct {
		WorkspaceID string
		Automatic   bool
	}
	if err := s.db.NewRaw(`SELECT DISTINCT r.workspace_id,a.automatic FROM workflow_runs r JOIN workflow_ai_runs a ON a.run_id=r.id
 WHERE r.state=? AND r.wake_at>? AND r.error<>''`, StateWaiting, later).Scan(ctx, &waiting); err != nil {
		return err
	}
	var failures error
	for _, group := range waiting {
		room, err := aiusage.HasRoom(ctx, s.db, group.WorkspaceID, group.Automatic, now)
		if err == nil && room {
			err = s.resumePaused(ctx, group.WorkspaceID, group.Automatic, now, later)
		}
		failures = errors.Join(failures, err)
	}
	return failures
}

func (s *Service) resumePaused(ctx context.Context, workspaceID string, automatic bool, now, later time.Time) error {
	return s.db.RunInTx(ctx, nil, func(ctx context.Context, tx bun.Tx) error {
		var runs []struct {
			ID       string
			Revision int
		}
		// The wait was counted in full when it began. The next sweep wakes the rest.
		if err := tx.NewRaw(`WITH paused AS (
 SELECT r.id,r.wake_at FROM workflow_runs r JOIN workflow_ai_runs a ON a.run_id=r.id
 WHERE r.workspace_id=? AND a.automatic=? AND r.state=? AND r.wake_at>? AND r.error<>'' ORDER BY r.created_at,r.id LIMIT 500 FOR UPDATE OF r
), counted AS (
 UPDATE workflow_ai_runs a SET paused_seconds=GREATEST(0,a.paused_seconds-EXTRACT(epoch FROM paused.wake_at-?)::bigint) FROM paused WHERE a.run_id=paused.id
)
UPDATE workflow_runs r SET wake_at=?,updated_at=?,revision=r.revision+1 FROM paused WHERE r.id=paused.id
RETURNING r.id,r.revision`, workspaceID, automatic, StateWaiting, later, now, now, now).Scan(ctx, &runs); err != nil {
			return err
		}
		for _, run := range runs {
			if err := enqueueRun(ctx, tx, runRecord{ID: run.ID, WorkspaceID: workspaceID, Revision: run.Revision}, now); err != nil {
				return err
			}
		}
		return nil
	})
}
