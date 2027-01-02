package workflows

import (
	"context"
	"encoding/json"
	"slices"
	"time"

	"github.com/openpost/backend/internal/services/workspaceaccess"
)

const (
	RetryFromFailedStep = "failed_step"
	RetryFromStart      = "start"
)

type WorkflowRunRetryRequest struct {
	From string `json:"from" enum:"failed_step,start" doc:"failed_step reuses the original snapshot and the outputs of steps that succeeded; start runs the saved draft again with the original source data"`
}

// Retry preserves the original run and gives every new effect a fresh receipt.
func (s *Service) Retry(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id, from string) (Run, error) {
	original, err := s.loadRun(ctx, workspaceID, id)
	if err != nil {
		return Run{}, err
	}
	level := workspaceaccess.LevelAdminister
	if original.Mode == ModePreview {
		level = workspaceaccess.LevelEdit
	}
	authority, err := s.authorize(ctx, actor, workspaceID, level)
	if err != nil {
		return Run{}, err
	}
	if original.Mode == ModeTest {
		return Run{}, invalid("test the step again from the workflow editor")
	}
	run, err := decodeRun(original)
	if err != nil {
		return Run{}, err
	}
	if run.Definition.Source.Kind == "comment_received" || commentResponseSteps(run.Definition.Steps) {
		return Run{}, invalid("comment reply runs keep their original reply claim and cannot be retried")
	}
	record, err := s.loadWorkflow(ctx, workspaceID, original.WorkflowID)
	if err != nil {
		return Run{}, err
	}
	switch from {
	case RetryFromFailedStep:
		return s.retryFromFailedStep(ctx, record, original, run, authority)
	case RetryFromStart:
		if slices.Contains(activeRunStates, original.State) {
			return Run{}, ErrState
		}
		item, err := decodeWorkflow(record)
		if err != nil {
			return Run{}, err
		}
		if err := Validate(item.Definition, true); err != nil {
			return Run{}, err
		}
		return s.admitRun(ctx, record, item.Definition, authority, original.Mode, original.SourceJSON, runSeed{})
	default:
		return Run{}, invalid("choose failed_step or start")
	}
}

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
	followed, err := s.handedOver(ctx, original, findResult(run.Steps, remaining[0].ID))
	if err != nil {
		return Run{}, err
	}
	if followed != nil {
		results = append(results, *followed)
	}
	return s.admitRun(ctx, record, run.Definition, authority, original.Mode, original.SourceJSON, runSeed{remaining: remaining, results: results, revision: original.WorkflowRevision})
}

// handedOver returns the step that a retry begins with as one that waits, when
// what the failed run started there is under way or done.
func (s *Service) handedOver(ctx context.Context, original runRecord, result *StepResult) (*StepResult, error) {
	follower, ok := s.actions.(EffectFollower)
	if !ok || result == nil || original.Mode != ModeLive {
		return nil, nil
	}
	var authority workspaceaccess.StoredAuthority
	if err := json.Unmarshal([]byte(original.AuthorityJSON), &authority); err != nil {
		return nil, err
	}
	output, err := follower.FollowEffect(ctx, EffectRequest{
		Kind: result.Kind, Inputs: result.Inputs, Previous: result.Output, Authority: authority,
		WorkflowID: original.WorkflowID, RunID: original.ID, StepID: result.StepID,
	})
	if err != nil || output == nil {
		return nil, err
	}
	return &StepResult{
		StepID: result.StepID, Kind: result.Kind, Name: result.Name, State: StateWaiting,
		Inputs: result.Inputs, Output: output, StartedAt: time.Now().UTC(),
	}, nil
}
