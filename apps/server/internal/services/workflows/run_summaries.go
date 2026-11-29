package workflows

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/services/workspaceaccess"
)

// WorkflowRunSummary retains the immutable diagram and execution status needed
// by run lists. Source data and step inputs/outputs remain in the full run read.
type WorkflowRunSummary struct {
	ID               string                `json:"id"`
	WorkflowID       string                `json:"workflow_id"`
	WorkspaceID      string                `json:"workspace_id"`
	WorkflowName     string                `json:"workflow_name"`
	WorkflowRevision int                   `json:"workflow_revision"`
	Mode             string                `json:"mode"`
	State            string                `json:"state"`
	Revision         int                   `json:"revision"`
	Definition       Definition            `json:"definition"`
	Steps            []WorkflowStepSummary `json:"steps"`
	CurrentStepID    string                `json:"current_step_id,omitempty"`
	Error            string                `json:"error,omitempty"`
	WakeAt           *time.Time            `json:"wake_at,omitempty"`
	CreatedAt        time.Time             `json:"created_at"`
	UpdatedAt        time.Time             `json:"updated_at"`
}

type WorkflowStepSummary struct {
	StepID string `json:"step_id"`
	State  string `json:"state"`
}

func (s *Service) RunSummaries(ctx context.Context, actor workspaceaccess.ActorFacts, workspaceID, workflowID string) ([]WorkflowRunSummary, error) {
	if _, err := s.authorize(ctx, actor, workspaceID, workspaceaccess.LevelRead); err != nil {
		return nil, err
	}
	records := []runRecord{}
	query := s.db.NewSelect().Model(&records).
		Column("id", "workflow_id", "workspace_id", "workflow_name", "workflow_revision", "mode", "state", "revision", "definition_json", "current_step_id", "error", "wake_at", "created_at", "updated_at").
		Where("workspace_id = ?", workspaceID).Order("created_at DESC").Limit(50)
	if workflowID != "" {
		query = query.Where("workflow_id = ?", workflowID)
	}
	// Extract only the status fields before crossing the database boundary. Keep
	// result order and JSON value types, including legacy null result lists.
	query = query.ColumnExpr(`(SELECT COALESCE(jsonb_agg(CASE WHEN jsonb_typeof(value) = 'object'
   THEN jsonb_build_object('step_id', value->'step_id', 'state', value->'state') ELSE value END ORDER BY position), '[]'::jsonb)
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(results_json) = 'null' THEN '[]'::jsonb ELSE results_json END) WITH ORDINALITY AS result(value, position)) AS results_json`)
	if err := query.Scan(ctx); err != nil {
		return nil, err
	}
	result := make([]WorkflowRunSummary, 0, len(records))
	for _, record := range records {
		run := WorkflowRunSummary{ID: record.ID, WorkflowID: record.WorkflowID, WorkspaceID: record.WorkspaceID, WorkflowName: record.WorkflowName, WorkflowRevision: record.WorkflowRevision, Mode: record.Mode, State: record.State, Revision: record.Revision, CurrentStepID: record.CurrentStepID, Error: record.Error, WakeAt: record.WakeAt, CreatedAt: record.CreatedAt, UpdatedAt: record.UpdatedAt}
		if err := json.Unmarshal([]byte(record.DefinitionJSON), &run.Definition); err != nil {
			return nil, fmt.Errorf("decode workflow run definition: %w", err)
		}
		if err := json.Unmarshal([]byte(record.ResultsJSON), &run.Steps); err != nil {
			return nil, fmt.Errorf("decode workflow run summary: %w", err)
		}
		if run.Steps == nil {
			run.Steps = []WorkflowStepSummary{}
		}
		result = append(result, run)
	}
	return result, nil
}

// marshalStepResults encodes step results for results_json. Provider and model
// output can carry NUL characters, which jsonb cannot store, so they are dropped.
func marshalStepResults(results any) ([]byte, error) {
	raw, err := json.Marshal(results)
	if err != nil {
		return nil, err
	}
	return database.StripJSONNUL(raw), nil
}
