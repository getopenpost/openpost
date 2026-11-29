package workflows

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"

	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const (
	RetryFromFailedStep = "failed_step"
	RetryFromStart      = "start"
)

type WorkflowRunRetryRequest struct {
	From string `json:"from" enum:"failed_step,start" doc:"failed_step reuses the original snapshot and the outputs of steps that succeeded; start runs the saved draft again with the original source data"`
}

// Retry admits a new run instead of rewinding the finished one. The original
// run keeps its immutable history, and the new run ID gives every native,
// Builder and external effect a fresh receipt, so nothing is replayed from the
// failed attempt. Steps that succeeded before the failure keep their recorded
// outputs; they are not executed again.
func (s *Service) Retry(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id, from string) (Run, error) {
	original, run, authority, err := s.loadRetryableRun(ctx, actor, workspaceID, id)
	if err != nil {
		return Run{}, err
	}
	record, err := s.loadWorkflow(ctx, workspaceID, original.WorkflowID)
	if err != nil {
		return Run{}, err
	}
	switch from {
	case RetryFromFailedStep:
		return s.retryFromFailedStep(ctx, record, original, run, authority)
	case RetryFromStart:
		return s.retryFromStart(ctx, record, original, run, authority)
	default:
		return Run{}, invalid("choose failed_step or start")
	}
}

// loadRetryableRun loads a finished run, checks the actor may retry it and
// rejects runs whose effects cannot be repeated safely.
func (s *Service) loadRetryableRun(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string) (runRecord, Run, workspaceaccess.StoredAuthority, error) {
	var original runRecord
	err := s.db.NewSelect().Model(&original).Where("id = ? AND workspace_id = ?", id, workspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, ErrNotFound
	}
	if err != nil {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, err
	}
	level := workspaceaccess.LevelAdminister
	if original.Mode == ModePreview {
		level = workspaceaccess.LevelEdit
	}
	authority, err := s.authorize(ctx, actor, workspaceID, level)
	if err != nil {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, err
	}
	if original.Mode == ModeTest {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, invalid("test the step again from the workflow editor")
	}
	run, err := decodeRun(original)
	if err != nil {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, err
	}
	if run.Definition.Source.Kind == "comment_received" || definitionHasCommentAction(run.Definition.Steps) {
		return runRecord{}, Run{}, workspaceaccess.StoredAuthority{}, invalid("comment reply runs keep their original reply claim and cannot be retried")
	}
	return original, run, authority, nil
}

// retryFromFailedStep reuses the original snapshot and keeps only the outputs
// of steps that succeeded; the failed attempt is prepared again from them.
func (s *Service) retryFromFailedStep(ctx context.Context, record workflowRecord, original runRecord, run Run, authority workspaceaccess.StoredAuthority) (Run, error) {
	if original.State != StateFailed {
		return Run{}, ErrState
	}
	var remaining []Step
	if err := json.Unmarshal([]byte(original.RemainingJSON), &remaining); err != nil {
		return Run{}, err
	}
	if len(remaining) == 0 {
		return Run{}, ErrState
	}
	results := []StepResult{}
	for _, result := range run.Steps {
		if result.State == StateSucceeded && result.StepID != remaining[0].ID {
			results = append(results, result)
		}
	}
	return s.admitRun(ctx, record, run.Definition, authority, original.Mode, run.Source, runSeed{remaining: remaining, results: results, revision: original.WorkflowRevision})
}

// retryFromStart runs the saved workflow again with the original source data.
func (s *Service) retryFromStart(ctx context.Context, record workflowRecord, original runRecord, run Run, authority workspaceaccess.StoredAuthority) (Run, error) {
	if slices.Contains([]string{StateQueued, StateRunning, StateWaiting, StateApproval}, original.State) {
		return Run{}, ErrState
	}
	item, err := decodeWorkflow(record)
	if err != nil {
		return Run{}, err
	}
	if err := Validate(item.Definition, true); err != nil {
		return Run{}, err
	}
	return s.admitRun(ctx, record, item.Definition, authority, original.Mode, run.Source, runSeed{})
}

func definitionHasCommentAction(steps []Step) bool {
	for _, step := range steps {
		if isCommentAction(step.Kind) || definitionHasCommentAction(step.Then) || definitionHasCommentAction(step.Else) {
			return true
		}
	}
	return false
}
