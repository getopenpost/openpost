package workflows

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

func (s *Service) Start(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id, mode string, source map[string]any, expected int) (Run, error) {
	level := workspaceaccess.LevelEdit
	if mode == ModeLive {
		level = workspaceaccess.LevelAdminister
	}
	authority, err := s.authorize(ctx, actor, workspaceID, level)
	if err != nil {
		return Run{}, err
	}
	if mode != ModeLive && mode != ModePreview {
		return Run{}, invalid("choose preview or live execution")
	}
	record, def, err := s.loadDraft(ctx, workspaceID, id, expected)
	if err != nil {
		return Run{}, err
	}
	if err := Validate(def, true); err != nil {
		return Run{}, err
	}
	data, err := marshalBudgeted(source, maxSourceInputBytes, "sample is too large")
	if err != nil {
		if errors.Is(err, ErrSizeLimit) {
			return Run{}, err
		}
		return Run{}, invalid("sample is too large")
	}
	return s.admitRun(ctx, record, def, authority, mode, string(data), runSeed{})
}

// runSeed starts a run part-way through its snapshot. A zero seed runs every
// step of the definition from the beginning.
type runSeed struct {
	remaining []Step
	results   []StepResult
	revision  int
}

func (s *Service) admitRun(ctx context.Context, record workflowRecord, definition Definition, authority workspaceaccess.StoredAuthority, mode, sourceJSON string, seed runSeed) (Run, error) {
	workspaceID := record.WorkspaceID
	var run runRecord
	err := organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		count, err := tx.NewSelect().Model((*runRecord)(nil)).Where("workspace_id = ? AND state IN (?)", workspaceID, bun.List(activeRunStates)).Count(ctx)
		if err != nil {
			return err
		}
		if count >= maxActiveRuns {
			return invalid("workspace has reached 1000 active workflow runs")
		}
		run, err = createRun(ctx, tx, record, definition, authority, mode, sourceJSON, seed)
		return err
	})
	if err != nil {
		return Run{}, err
	}
	return decodeRun(run)
}

func createRun(ctx context.Context, db bun.IDB, workflow workflowRecord, def Definition, authority workspaceaccess.StoredAuthority, mode, sourceJSON string, seed runSeed) (runRecord, error) {
	now := time.Now().UTC()
	definitionJSON, err := marshalBudgeted(def, maxDefinitionBytes, "workflow is too large")
	if err != nil {
		return runRecord{}, err
	}
	authorityJSON, err := marshalControlJSON(authority)
	if err != nil {
		return runRecord{}, err
	}
	if seed.remaining == nil {
		seed.remaining = def.Steps
	}
	stepsJSON, err := marshalBudgeted(seed.remaining, maxDefinitionBytes, "workflow is too large")
	if err != nil {
		return runRecord{}, err
	}
	if seed.results == nil {
		seed.results = []StepResult{}
	}
	resultsJSON, err := marshalStepResults(seed.results)
	if err != nil {
		return runRecord{}, err
	}
	revision := seed.revision
	if revision == 0 {
		revision = workflow.Revision
		if workflow.PublishedRevision > 0 && database.SameJSON(workflow.PublishedJSON, string(definitionJSON)) {
			revision = workflow.PublishedRevision
		}
	}
	record := runRecord{
		ID: uuid.NewString(), WorkflowID: workflow.ID, WorkspaceID: workflow.WorkspaceID,
		WorkflowName: workflow.Name, WorkflowRevision: revision, Mode: mode, State: StateQueued, Revision: 1,
		DefinitionJSON: string(definitionJSON), AuthorityJSON: string(authorityJSON), SourceJSON: sourceJSON,
		RemainingJSON: string(stepsJSON), ResultsJSON: string(resultsJSON), CreatedAt: now, UpdatedAt: now,
	}
	if _, err := db.NewInsert().Model(&record).Exec(ctx); err != nil {
		return record, err
	}
	return record, enqueueRun(ctx, db, record, now)
}

func (s *Service) listRuns(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, workflowID string, query *bun.SelectQuery) ([]runRecord, error) {
	if _, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	var records []runRecord
	query = query.Model(&records).Where("workspace_id = ?", workspaceID).Order("created_at DESC").Limit(50)
	if workflowID != "" {
		query = query.Where("workflow_id = ?", workflowID)
	}
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	return records, nil
}

func (s *Service) Runs(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, workflowID string) ([]Run, error) {
	records, err := s.listRuns(ctx, actor, workspaceID, workflowID, s.db.NewSelect().
		Column("id", "workflow_id", "workspace_id", "workflow_name", "workflow_revision", "mode", "state", "revision", "definition_json", "source_json", "results_json", "current_step_id", "error", "wake_at", "created_at", "updated_at"))
	if err != nil {
		return nil, err
	}
	result := make([]Run, 0, len(records))
	for _, record := range records {
		item, err := decodeRun(record)
		if err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, nil
}

func (s *Service) GetRun(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string) (Run, error) {
	if _, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return Run{}, err
	}
	record, err := s.loadRun(ctx, workspaceID, id)
	if err != nil {
		return Run{}, err
	}
	return decodeRun(record)
}

func (s *Service) loadRun(ctx context.Context, workspaceID, id string) (runRecord, error) {
	var record runRecord
	err := s.db.NewSelect().Model(&record).Where("id = ? AND workspace_id = ?", id, workspaceID).Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return record, ErrNotFound
	}
	return record, err
}

func (s *Service) Cancel(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string, expected int) (Run, error) {
	if _, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelAdminister); err != nil {
		return Run{}, err
	}
	var cancelled runRecord
	err := organizationguard.WithWorkspace(ctx, s.db, workspaceID, func(ctx context.Context, tx bun.IDB) error {
		runs, err := s.cancelActiveRuns(ctx, tx, workspaceID, tx.NewUpdate().Where("id = ? AND revision = ?", id, expected))
		if err != nil {
			return err
		}
		if len(runs) != 1 {
			return ErrState
		}
		cancelled = runs[0]
		return s.stopReplies(ctx, tx, workspaceID, "", id)
	})
	if err != nil {
		return Run{}, err
	}
	s.tryApprovalNotice(ctx, cancelled, "resolved")
	return s.GetRun(ctx, actor, workspaceID, id)
}

func (s *Service) stopReplies(ctx context.Context, tx bun.IDB, workspaceID, workflowID, runID string) error {
	stopper, ok := s.actions.(ReplyStopper)
	if !ok {
		return nil
	}
	return stopper.StopReplies(ctx, tx, workspaceID, workflowID, runID)
}

func findResult(results []StepResult, stepID string) *StepResult {
	for i := range results {
		if results[i].StepID == stepID {
			return &results[i]
		}
	}
	return nil
}

// Approve binds approval to the current native publication revision. The next
// scheduling command receives that revision and rejects intervening edits.
func (s *Service) Approve(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string, expected, publicationRevision int, replyText ...string) (Run, error) {
	authority, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelApprove)
	if err != nil {
		return Run{}, err
	}
	record, err := s.loadRun(ctx, workspaceID, id)
	if err != nil {
		return Run{}, ErrNotFound
	}
	if record.State != StateApproval || record.Revision != expected {
		return Run{}, ErrState
	}
	run, err := decodeRun(record)
	if err != nil {
		return Run{}, err
	}
	step := findResult(run.Steps, record.CurrentStepID)
	if step == nil {
		return Run{}, ErrState
	}
	if s.actions == nil {
		return Run{}, errors.New("native workflow actions are unavailable")
	}
	if isCommentReply(step.Kind) {
		if _, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelAdminister); err != nil {
			return Run{}, err
		}
		inputs := map[string]any{}
		maps.Copy(inputs, step.Inputs)
		inputs["approved"] = true
		if len(replyText) > 0 {
			inputs["text"] = replyText[0]
		}
		effect, err := s.actions.Execute(ctx, EffectRequest{Kind: step.Kind, Inputs: inputs, Authority: authority, WorkflowID: record.WorkflowID, RunID: id, StepID: step.StepID})
		if err != nil {
			return Run{}, err
		}
		if effect.Stop {
			return s.Cancel(ctx, actor, workspaceID, id, expected)
		}
		// The native receipt must confirm delivery before this step can advance.
		step.Inputs["text"] = effect.Output["text"]
		step.Output = effect.Output
		step.State = StateQueued
	} else {
		output, err := s.approvePost(ctx, record, authority, step, publicationRevision)
		if err != nil {
			return Run{}, err
		}
		now := time.Now().UTC()
		step.Output = output
		step.Output["approved_by"] = actor.UserID
		step.State = StateSucceeded
		step.CompletedAt = &now
	}
	if err := s.resumeApprovedRun(ctx, record, run.Steps, step.State == StateSucceeded); err != nil {
		return Run{}, err
	}
	return s.GetRun(ctx, actor, workspaceID, id)
}

func (s *Service) approvePost(ctx context.Context, record runRecord, authority workspaceaccess.StoredAuthority, step *StepResult, revision int) (map[string]any, error) {
	policy, err := loadAIPolicy(ctx, s.db, record.ID)
	if err != nil {
		return nil, err
	}
	approved, err := s.actions.Execute(ctx, EffectRequest{
		Kind: KindApproval, Inputs: map[string]any{"publication_id": step.Inputs["publication_id"], "revision": revision},
		Authority: authority, WorkflowID: record.WorkflowID, RunID: record.ID, StepID: step.StepID, ExpiresAt: policy.clock(record).Add(MaxRunAge),
	})
	return approved.Output, err
}

func (s *Service) resumeApprovedRun(ctx context.Context, record runRecord, results []StepResult, advance bool) error {
	resultsJSON, err := marshalStepResults(results)
	if errors.Is(err, ErrSizeLimit) {
		if step := findResult(results, record.CurrentStepID); step != nil {
			step.Output = compactEffectOutput(step.Output)
			resultsJSON, err = marshalCompactedStepResults(results)
		}
	}
	if err != nil {
		return err
	}
	var remainingJSON []byte
	if advance {
		var remaining []Step
		if err := json.Unmarshal([]byte(record.RemainingJSON), &remaining); err != nil {
			return err
		}
		if len(remaining) == 0 || remaining[0].ID != record.CurrentStepID {
			return ErrState
		}
		remainingJSON, err = marshalBudgeted(remaining[1:], maxDefinitionBytes, "workflow is too large")
		if err != nil {
			return err
		}
	}
	now := time.Now().UTC()
	err = organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		update := tx.NewUpdate().Model((*runRecord)(nil)).
			Set("state = ?, results_json = ?, revision = revision + 1, updated_at = ?", StateQueued, string(resultsJSON), now).
			Where("id = ? AND workspace_id = ? AND revision = ? AND state = ?", record.ID, record.WorkspaceID, record.Revision, StateApproval)
		if advance {
			update = update.Set("remaining_json = ?, current_step_id = ''", string(remainingJSON))
		}
		result, err := update.Exec(ctx)
		if err != nil {
			return err
		}
		if n, _ := result.RowsAffected(); n != 1 {
			return ErrState
		}
		record.Revision++
		if err := s.enqueueApprovalNotice(ctx, tx, record, record.CurrentStepID, "resolved"); err != nil {
			return err
		}
		return enqueueRun(ctx, tx, record, now)
	})
	if err != nil {
		return err
	}
	s.tryApprovalNotice(ctx, record, "resolved")
	return nil
}

// marshalStepResults measures step inputs and outputs against maxRunStepsBytes
// before encoding results_json without HTML escaping. Provider and model output
// can carry NUL characters, which jsonb cannot store, so they are dropped.
func marshalStepResults(results []StepResult) ([]byte, error) {
	return marshalStepResultsCapped(results, maxRunStepsBytes)
}

func marshalFailedStepResults(results []StepResult) ([]byte, error) {
	return marshalStepResultsCapped(results, maxRunStepsBytes+failureRecordHeadroom)
}

func marshalCompactedStepResults(results []StepResult) ([]byte, error) {
	return marshalStepResultsCapped(results, maxRunStepsBytes+compactEffectHeadroom)
}

func marshalStepResultsCapped(results []StepResult, capBytes int64) ([]byte, error) {
	raw, err := bytebudget.MarshalJSON(bytebudget.NewScoped("run", capBytes), stepResults(results))
	if err != nil {
		if errors.Is(err, bytebudget.ErrExceeded) {
			return nil, runSizeLimitError(err)
		}
		return nil, err
	}
	return database.StripJSONNUL(raw), nil
}

func decodeRun(record runRecord) (Run, error) {
	run := Run{ID: record.ID, WorkflowID: record.WorkflowID, WorkspaceID: record.WorkspaceID, WorkflowName: record.WorkflowName, WorkflowRevision: record.WorkflowRevision, Mode: record.Mode, State: record.State, Revision: record.Revision, CurrentStepID: record.CurrentStepID, Error: record.Error, WakeAt: record.WakeAt, CreatedAt: record.CreatedAt, UpdatedAt: record.UpdatedAt, Steps: []StepResult{}}
	for _, entry := range []struct {
		data   string
		target any
	}{{record.DefinitionJSON, &run.Definition}, {record.SourceJSON, &run.Source}, {record.ResultsJSON, &run.Steps}} {
		if err := json.Unmarshal([]byte(entry.data), entry.target); err != nil {
			return Run{}, fmt.Errorf("decode workflow run: %w", err)
		}
	}
	return run, nil
}

// CancelCommentReplyRuns is the internal workflow half of Inbox takeover. The
// engagement owner supplies only runs holding native claims for that comment.
func (s *Service) CancelCommentReplyRuns(ctx context.Context, tx bun.Tx, workspaceID string, ids []string) error {
	_, err := s.cancelActiveRuns(ctx, tx, workspaceID, tx.NewUpdate().Where("id IN (?)", bun.List(ids)))
	return err
}

// RunActive reports whether a run may still act. To a caller that holds the lock
// of the organization, or of the job with this run's reply, no cancellation can
// overtake the answer.
func RunActive(ctx context.Context, db bun.IDB, runID string) (bool, error) {
	return db.NewSelect().Model((*runRecord)(nil)).Where("id = ? AND state IN (?)", runID, bun.List(activeRunStates)).Exists(ctx)
}

func (s *Service) cancelActiveRuns(ctx context.Context, tx bun.IDB, workspaceID string, update *bun.UpdateQuery) ([]runRecord, error) {
	var runs []runRecord
	err := update.Model((*runRecord)(nil)).
		Set("state = ?, revision = revision + 1, wake_at = NULL, updated_at = ?", StateCancelled, time.Now().UTC()).
		Where("workspace_id = ? AND state IN (?)", workspaceID, bun.List(activeRunStates)).
		Returning("id, workspace_id, current_step_id, results_json").Scan(ctx, &runs)
	if err != nil {
		return nil, err
	}
	for _, run := range runs {
		if step, ok := parkedApproval(decodeRunResults(run)); ok {
			if err := s.enqueueApprovalNotice(ctx, tx, run, step.StepID, "resolved"); err != nil {
				return nil, err
			}
		}
	}
	return runs, nil
}
