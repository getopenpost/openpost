package notifications

import (
	"time"

	"github.com/openpost/backend/internal/models"
)

// TypeWorkflowFailed covers a workflow that failed while nobody watched it.
const TypeWorkflowFailed = "workflow_failed"

// WorkflowFailureFacts describe one failed run that its source started.
type WorkflowFailureFacts struct {
	RecipientUserID, WorkspaceID    string
	WorkflowID, WorkflowName, RunID string
	FailedAt                        time.Time
}

// NewWorkflowFailureOutcome is one notice a day for each workflow. A source with
// many new items can fail many runs for the same reason.
func NewWorkflowFailureOutcome(facts WorkflowFailureFacts) (Outcome, error) {
	if facts.WorkflowID == "" || facts.RunID == "" || facts.FailedAt.IsZero() {
		return nil, ErrInvalidOutcome
	}
	payload := map[string]any{"run_id": facts.RunID}
	putOptionalFact(payload, "workflow_name", facts.WorkflowName)
	return newOutcome(semanticOutcome{
		recipientID: facts.RecipientUserID, workspaceID: facts.WorkspaceID,
		topic: TypeWorkflowFailed, eventID: facts.WorkflowID + ":" + facts.FailedAt.UTC().Format(time.DateOnly), payload: payload,
	})
}

func materializeWorkflowFailure(value semanticOutcome) (createInput, error) {
	input := baseOutcomeInput(value)
	input.Title, input.Body = "A workflow failed", "Open the run to see why and fix it."
	if name := payloadString(value.payload["workflow_name"]); name != "" {
		input.Body = `"` + name + `" could not finish. Open the run to see why and fix it.`
	}
	input.Href = workflowRunHref(payloadString(value.payload["run_id"]), value.workspaceID)
	input.Actions = []models.NotificationAction{{Label: "View workflow run", Href: input.Href, Kind: "primary"}}
	return input, nil
}
