package workflows

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/bytebudget"
	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/aiusage"
	"github.com/openpost/backend/internal/services/organizationguard"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/uptrace/bun"
)

const runLeaseDuration = 3 * time.Minute

func (s *Service) executeRun(ctx context.Context, id string) error {
	now := time.Now().UTC()
	leaseUntil := now.Add(runLeaseDuration)
	token := uuid.NewString()
	var record runRecord
	err := s.db.NewUpdate().Model(&record).Set("lease_token = ?, lease_until = ?, state = ?", token, leaseUntil, StateRunning).
		Where("id = ? AND state IN (?)", id, bun.List([]string{StateQueued, StateRunning, StateWaiting})).
		Where("(wake_at IS NULL OR wake_at <= ?) AND (lease_until IS NULL OR lease_until <= ?)", now, now).Returning("*").Scan(ctx)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	run, err := decodeRun(record)
	if err != nil {
		return err
	}
	var remaining []Step
	if err := json.Unmarshal([]byte(record.RemainingJSON), &remaining); err != nil {
		return err
	}
	var authority workspaceaccess.StoredAuthority
	if err := json.Unmarshal([]byte(record.AuthorityJSON), &authority); err != nil {
		return err
	}
	policy, err := loadAIPolicy(ctx, s.db, id)
	if err != nil {
		return err
	}
	if policy.Automatic {
		ctx = aiusage.Background(ctx)
	}
	record.CreatedAt = policy.clock(record)
	if now.After(record.CreatedAt.Add(MaxRunAge)) {
		return s.finishRunStep(ctx, record, run.Steps, remaining, StateFailed, "The run reached its 30 day limit.", nil, false)
	}
	level := workspaceaccess.LevelEdit
	if record.Mode != ModePreview {
		level = workspaceaccess.LevelAdminister
	}
	decision, err := workspaceaccess.NewAuthorizer(s.db).AuthorizeStored(ctx, authority, level)
	if err != nil {
		return err
	}
	if !decision.Allowed {
		return s.finishRunStep(ctx, record, run.Steps, remaining, StateFailed, ErrAccess.Error(), nil, false)
	}
	if len(remaining) == 0 {
		return s.finishRunStep(ctx, record, run.Steps, remaining, StateSucceeded, "", nil, false)
	}
	return s.advanceRun(ctx, record, &run, remaining, authority)
}

func (s *Service) advanceRun(ctx context.Context, record runRecord, run *Run, remaining []Step, authority workspaceaccess.StoredAuthority) error {
	step := remaining[0]
	index, prepared, err := s.prepareRunStep(ctx, record, run, step)
	if err != nil || !prepared {
		return err
	}
	result := run.Steps[index]
	progress := stepProgress{result: result, remaining: remaining[1:], state: StateQueued}
	if result.Error == "" {
		stepCtx := database.TrackAvailability(ctx)
		progress, err = s.evaluateStep(stepCtx, record, authority, step, result, remaining)
		if err != nil {
			if database.Lost(stepCtx) {
				// That says nothing about the step. The queue and the sweep
				// bring the run back, and the step repeats as itself.
				return err
			}
			var exhausted *aiusage.Exhausted
			if errors.As(err, &exhausted) && exhausted.Reset.After(time.Now()) {
				progress.result.State = StateWaiting
				progress.result.Output = map[string]any{"reason": aiusage.AllowanceCode, "until": exhausted.Reset.Format(time.RFC3339)}
				run.Steps[index] = progress.result
				return s.finishRunStep(ctx, record, run.Steps, remaining, StateWaiting, exhausted.Error(), &exhausted.Reset, false)
			}
			progress.result.Error = err.Error()
		}
	}
	completed := time.Now().UTC()
	switch {
	case progress.result.Error != "":
		progress.state = StateFailed
		progress.remaining = remaining
		progress.result.State = StateFailed
		progress.result.CompletedAt = &completed
	case progress.state == StateWaiting || progress.state == StateApproval:
		progress.result.State = progress.state
	case progress.skipped:
		progress.result.State = StateSkipped
		progress.result.CompletedAt = &completed
	default:
		progress.result.State = StateSucceeded
		progress.result.CompletedAt = &completed
	}
	if progress.state == StateQueued && len(progress.remaining) == 0 {
		progress.state = StateSucceeded
	}
	run.Steps[index] = progress.result
	compacted := enforcePostStepBudgets(record, step, run, index, remaining, completed, &progress)
	return s.finishRunStep(ctx, record, run.Steps, progress.remaining, progress.state, progress.result.Error, progress.wakeAt, compacted)
}

func enforcePostStepBudgets(record runRecord, step Step, run *Run, index int, remaining []Step, completed time.Time, progress *stepProgress) bool {
	if progress.result.Error != "" {
		return false
	}
	outputErr := bytebudget.ReserveValue(bytebudget.NewScoped("output", maxStepOutputBytes), progress.result.Output)
	runErr := reserveStepResults(bytebudget.NewScoped("run", maxRunStepsBytes), run.Steps)
	var budgetErr error
	switch {
	case errors.Is(outputErr, bytebudget.ErrExceeded):
		budgetErr = outputErr
	case errors.Is(runErr, bytebudget.ErrExceeded):
		budgetErr = runErr
	default:
		return false
	}
	if hasSideEffect(step.Kind, record.Mode) {
		// The effect already happened; keep a compact identifying output and
		// preserve its succeeded/waiting state so retrying never repeats it.
		progress.result.Output = compactEffectOutput(progress.result.Output)
		run.Steps[index] = progress.result
		return true
	}
	sizeErr := runSizeLimitError(budgetErr)
	if outputErr != nil {
		sizeErr = stepOutputLimitError(outputErr)
	}
	progress.result.Output = map[string]any{}
	progress.result.Error = sizeErr.Error()
	progress.result.State = StateFailed
	progress.result.CompletedAt = &completed
	progress.state = StateFailed
	progress.remaining = remaining
	progress.wakeAt = nil
	run.Steps[index] = progress.result
	return false
}

func (s *Service) executeEffect(ctx context.Context, record runRecord, authority workspaceaccess.StoredAuthority, step Step, result StepResult) (EffectResult, error) {
	inputs := result.Inputs
	if s.actions == nil {
		return EffectResult{}, errors.New("native workflow actions are unavailable")
	}
	active, err := s.db.NewSelect().Model((*runRecord)(nil)).Where("id = ? AND state = ? AND lease_token = ?", record.ID, StateRunning, record.LeaseToken).Exists(ctx)
	if err != nil {
		return EffectResult{}, err
	}
	if !active {
		return EffectResult{}, ErrCancelled
	}
	if step.Kind == KindSchedule {
		if err := requireScheduleApproval(record, inputs); err != nil {
			return EffectResult{}, err
		}
	}
	if record.Mode == ModeTest && step.Kind != KindBuild {
		return EffectResult{}, errors.New("use a workflow run to test publication actions")
	}
	request := EffectRequest{
		Kind: step.Kind, Inputs: inputs, Authority: authority,
		WorkflowID: record.WorkflowID, RunID: record.ID, StepID: step.ID,
		ExpiresAt: record.CreatedAt.Add(MaxRunAge + 24*time.Hour), Test: record.Mode == ModeTest,
	}
	if result.State == StateWaiting {
		request.Previous = result.Output
		request.ResumeAfterAllowance = result.Output["reason"] == aiusage.AllowanceCode
	}
	return s.actions.Execute(ctx, request)
}

// requireScheduleApproval checks that this run approved the same publication
// and revision before a schedule step may publish it.
func requireScheduleApproval(record runRecord, inputs map[string]any) error {
	var results []StepResult
	if err := json.Unmarshal([]byte(record.ResultsJSON), &results); err != nil {
		return err
	}
	for _, result := range results {
		if result.Kind != KindApproval || result.State != StateSucceeded || result.Output["approved_by"] == nil {
			continue
		}
		sameRevision, err := equalValues(inputs["revision"], result.Output["revision"])
		if err == nil && sameRevision && inputs["publication_id"] == result.Output["publication_id"] {
			return nil
		}
	}
	return errors.New("schedule requires approval of this publication and revision in this run")
}

func (s *Service) finishRunStep(ctx context.Context, record runRecord, results []StepResult, remaining []Step, state, message string, wakeAt *time.Time, compacted bool) error {
	resultJSON, remainingJSON, err := marshalFinishedRunStep(results, remaining, state, compacted)
	if err != nil {
		return err
	}
	committed := false
	var current runRecord
	err = organizationguard.WithWorkspace(ctx, s.db, record.WorkspaceID, func(ctx context.Context, tx bun.IDB) error {
		if err := tx.NewSelect().Model(&current).Where("id = ? AND lease_token = ?", record.ID, record.LeaseToken).Scan(ctx); err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil
			}
			return err
		}
		if current.State == StateCancelled {
			state = StateCancelled
			wakeAt = nil
		}
		currentStep := ""
		if len(remaining) > 0 {
			currentStep = remaining[0].ID
		}
		updated, err := tx.NewUpdate().Model((*runRecord)(nil)).
			Set("results_json = ?, remaining_json = ?, state = ?, error = ?, wake_at = ?, current_step_id = ?", string(resultJSON), string(remainingJSON), state, message, wakeAt, currentStep).
			Set("revision = revision + 1, lease_token = '', lease_until = NULL, updated_at = ?", time.Now().UTC()).
			Where("id = ? AND lease_token = ? AND revision = ?", record.ID, record.LeaseToken, current.Revision).Exec(ctx)
		if err != nil {
			return err
		}
		if n, _ := updated.RowsAffected(); n != 1 {
			return nil
		}
		committed = true
		current.Revision++
		current.CurrentStepID = currentStep
		if state == StateFailed {
			s.tellFailure(ctx, tx, current)
		}
		return s.scheduleNextStep(ctx, tx, current, state, message, wakeAt)
	})
	if err == nil && committed {
		s.captureFinishedRun(ctx, record, state, len(results))
		if state == StateApproval {
			s.tryApprovalNotice(ctx, current, "waiting")
		}
	}
	return err
}

func marshalFinishedRunStep(results []StepResult, remaining []Step, state string, compacted bool) ([]byte, []byte, error) {
	var (
		resultJSON []byte
		err        error
	)
	switch {
	case compacted:
		resultJSON, err = marshalCompactedStepResults(results)
	case state == StateFailed:
		resultJSON, err = marshalFailedStepResults(results)
	default:
		resultJSON, err = marshalStepResults(results)
	}
	if err != nil {
		return nil, nil, err
	}
	remainingJSON, err := marshalBudgeted(remaining, maxDefinitionBytes, "workflow is too large")
	if err != nil {
		return nil, nil, err
	}
	return resultJSON, remainingJSON, nil
}

func number(value any) (float64, error) {
	var result float64
	var err error
	switch v := value.(type) {
	case float64:
		result = v
	case int:
		result = float64(v)
	case json.Number:
		result, err = v.Float64()
	case string:
		result, err = strconv.ParseFloat(strings.TrimSpace(v), 64)
	default:
		return 0, errors.New("expected a number")
	}
	if err != nil || math.IsNaN(result) || math.IsInf(result, 0) {
		return 0, errors.New("expected a finite number")
	}
	return result, nil
}

// Text from form fields adopts the type of a referenced scalar. Two text values
// keep exact text equality, so identifiers such as "001" and "1" stay distinct.
func equalityOperand(value, example any) (any, error) {
	switch value.(type) {
	case float64, int, json.Number:
		return number(value)
	}
	text, ok := value.(string)
	if !ok {
		return value, nil
	}
	switch example.(type) {
	case float64, int, json.Number:
		return number(text)
	case bool:
		trimmed := strings.TrimSpace(text)
		switch {
		case strings.EqualFold(trimmed, "true"):
			return true, nil
		case strings.EqualFold(trimmed, "false"):
			return false, nil
		default:
			return nil, errors.New("enter true or false to compare a boolean value")
		}
	}
	return value, nil
}
func equalValues(left, right any) (bool, error) {
	left, err := equalityOperand(left, right)
	if err != nil {
		return false, err
	}
	right, err = equalityOperand(right, left)
	if err != nil {
		return false, err
	}
	return reflect.DeepEqual(left, right), nil
}
func compare(inputs map[string]any) (bool, error) {
	left, lExists := inputs["left"]
	right, rExists := inputs["right"]
	if !lExists || !rExists {
		return false, errors.New("both condition values are required")
	}
	operator, _ := inputs["operator"].(string)
	switch operator {
	case "equals":
		return equalValues(left, right)
	case "not_equals":
		equal, err := equalValues(left, right)
		return !equal, err
	case "contains":
		l, ok := left.(string)
		r, okR := right.(string)
		if !ok || !okR {
			return false, errors.New("contains requires two text values")
		}
		lowerL, err := bytebudget.ToLower(bytebudget.NewScoped("field", maxResolvedFieldBytes), l)
		if err != nil {
			return false, fieldLimitError(err)
		}
		lowerR, err := bytebudget.ToLower(bytebudget.NewScoped("field", maxResolvedFieldBytes), r)
		if err != nil {
			return false, fieldLimitError(err)
		}
		return strings.Contains(lowerL, lowerR), nil
	case "greater_than", "at_least", "less_than":
		l, err := number(left)
		if err != nil {
			return false, errors.New("the first condition value is not a number")
		}
		r, err := number(right)
		if err != nil {
			return false, errors.New("the second condition value is not a number")
		}
		if operator == "greater_than" {
			return l > r, nil
		}
		if operator == "at_least" {
			return l >= r, nil
		}
		return l < r, nil
	default:
		return false, errors.New("choose a supported condition operator")
	}
}
func previewOutput(step Step, inputs map[string]any) map[string]any {
	output := map[string]any{"preview": true}
	switch step.Kind {
	case KindDraft, KindBuild:
		output["id"] = "preview-" + step.ID
		output["revision"] = 1
		output["text"] = inputs["text"]
		output["title"] = inputs["title"]
		output["status"] = "draft"
	case KindApproval:
		output["publication_id"] = inputs["publication_id"]
		output["revision"] = 1
		output["approved"] = true
	case KindSchedule:
		output["renditions"] = []any{}
		output["publication_id"] = inputs["publication_id"]
		output["scheduled_at"] = inputs["scheduled_at"]
		output["status"] = "scheduled"
	case KindCommentReply, KindPrivateReply, KindCommentHandoff:
		output["engagement_id"] = inputs["engagement_id"]
		output["text"] = inputs["text"]
		output["channel"] = inputs["channel"]
		output["status"] = "preview"
	case KindReply:
		output["rendition_id"] = inputs["rendition_id"]
		output["status"] = "published"
	case KindMetrics:
		output["likes"] = float64(10)
		output["comments"] = float64(2)
		output["impressions"] = float64(100)
		output["observed_at"] = time.Now().UTC().Format(time.RFC3339)
	case KindCreateLink:
		output["id"] = "preview-" + step.ID
		output["short_url"] = "https://links.example.com/preview"
		output["destination"] = inputs["destination"]
		output["domain"] = "links.example.com"
		output["slug"] = "preview"
		output["status"] = "active"
	case KindLinkReport:
		output["clicks"] = float64(25)
		output["partial"] = false
		output["days"] = float64(30)
		output["updated_at"] = time.Now().UTC().Format(time.RFC3339)
		output["daily"] = []any{}
		output["breakdowns"] = []any{}
	}
	return output
}

func (s *Service) scheduleNextStep(ctx context.Context, tx bun.IDB, current runRecord, state, message string, wakeAt *time.Time) error {
	switch state {
	case StateApproval:
		return s.enqueueApprovalNotice(ctx, tx, current, current.CurrentStepID, "waiting")
	case StateQueued, StateWaiting:
		runAt := time.Now().UTC()
		if wakeAt != nil {
			runAt = *wakeAt
		}
		if state == StateWaiting && message != "" && wakeAt != nil {
			if _, err := tx.ExecContext(ctx, `INSERT INTO workflow_ai_runs (run_id,automatic,paused_seconds) VALUES (?,false,?)
				ON CONFLICT (run_id) DO UPDATE SET paused_seconds=workflow_ai_runs.paused_seconds+excluded.paused_seconds`, current.ID, int64(time.Until(runAt).Seconds())); err != nil {
				return err
			}
		}
		return enqueueRun(ctx, tx, current, runAt)
	}
	return nil
}
