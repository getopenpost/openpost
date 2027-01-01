package workflows

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"time"

	"github.com/openpost/backend/internal/services/workspaceaccess"
)

type WorkflowNodeTestRequest struct {
	ExpectedRevision int            `json:"expected_revision" minimum:"1"`
	StepID           string         `json:"step_id" minLength:"1" maxLength:"64"`
	Data             map[string]any `json:"data"`
}

// TestNode dispatches only the selected data/tool node. Resolved inputs and the
// single-step definition are retained in the normal durable run history.
func (s *Service) TestNode(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, id string, request WorkflowNodeTestRequest) (Run, error) {
	authority, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelAdminister)
	if err != nil {
		return Run{}, err
	}
	record, draft, err := s.loadDraft(ctx, workspaceID, id, request.ExpectedRevision)
	if err != nil {
		return Run{}, err
	}
	step := findStep(draft.Steps, func(step Step) bool { return step.ID == request.StepID })
	if step == nil {
		return Run{}, ErrNotFound
	}
	// Build draft tests generate the posts but never commit them to a draft.
	if !isTransform(step.Kind) && !slices.Contains([]string{KindHTTP, KindFeed, KindAIText, KindAIDecision, KindAIRouter, KindCondition, KindBuild}, step.Kind) {
		return Run{}, invalid("use a workflow run to test publication actions")
	}
	if _, err := marshalBudgeted(request.Data, maxNodeTestDataBytes, "test data is too large"); err != nil {
		if errors.Is(err, ErrSizeLimit) {
			return Run{}, err
		}
		return Run{}, invalid("test data is too large")
	}
	available := suppliedFields(request.Data)
	if err := validateStep(*step, available, true); err != nil {
		return Run{}, err
	}
	inputs, err := resolveInputs(*step, request.Data)
	if err != nil {
		if errors.Is(err, ErrSizeLimit) {
			return Run{}, err
		}
		return Run{}, invalid(err.Error())
	}
	step.Then = nil
	step.Else = nil
	step.FallbackSteps = nil
	for i := range step.Routes {
		step.Routes[i].Steps = nil
	}
	definition := Definition{Schema: SchemaVersion, Source: Source{Kind: "manual"}, Steps: []Step{*step}}
	prepared := StepResult{StepID: step.ID, Kind: step.Kind, Name: step.Name, State: StateRunning, Inputs: inputs, Output: map[string]any{}, StartedAt: time.Now().UTC()}

	source, _ := request.Data["source"].(map[string]any)
	sourceJSON, err := marshalBudgeted(source, maxNodeTestDataBytes, "test data is too large")
	if err != nil {
		return Run{}, err
	}
	return s.admitRun(ctx, record, definition, authority, ModeTest, string(sourceJSON), runSeed{results: []StepResult{prepared}})
}

// Scope consists only of explicitly supplied input data for this test.
func suppliedFields(data map[string]any) map[string]bool {
	available := map[string]bool{"source": true}
	var fields func(any, string, int)
	fields = func(value any, path string, depth int) {
		if depth > 10 {
			return
		}
		available[path] = true
		if object, ok := value.(map[string]any); ok {
			for key, child := range object {
				fields(child, path+"."+key, depth+1)
			}
		}
		if items, ok := value.([]any); ok {
			for index, child := range items {
				fields(child, path+"."+strconv.Itoa(index), depth+1)
			}
		}
	}
	for key, value := range data {
		fields(value, key, 0)
	}
	return available
}
