package aiusage

import (
	"context"
	"time"

	"github.com/google/uuid"
	"github.com/uptrace/bun"
)

// RecordGenerationDispatch reports whether this is the first time the run goes
// to the provider.
func RecordGenerationDispatch(ctx context.Context, db bun.IDB, identity EditorIdentity, organizationID, provider, model, operation string) (first bool, err error) {
	call := EditorCall{ID: uuid.NewString(), OrganizationID: organizationID, WorkspaceID: identity.WorkspaceID, UserID: identity.UserID, ProjectID: identity.ProjectID, RunID: identity.RunID, Step: 1, RequestedModel: model, Model: model, Provider: provider, Operation: operation, State: "dispatched", CreatedAt: time.Now().UTC()}
	added, err := db.NewInsert().Model(&call).On("CONFLICT (run_id, step) DO NOTHING").Exec(ctx)
	if err != nil {
		return false, err
	}
	count, err := added.RowsAffected()
	return count == 1, err
}

// SetGenerationOutcome does nothing for a run the ledger does not hold.
func SetGenerationOutcome(ctx context.Context, db bun.IDB, runID, receipt, state string, cost *int64) error {
	query := db.NewUpdate().Model((*EditorCall)(nil)).Set("provider_request_id = ?", receipt).Set("state = ?", state).Set("cost_microusd = ?", cost).Where("run_id = ? AND step = 1 AND provider <> 'openrouter'", runID)
	if state == "completed" || state == "failed" || state == "unknown" {
		query = query.Set("finished_at = ?", time.Now().UTC())
	}
	_, err := query.Exec(ctx)
	return err
}

func SetImageTokens(ctx context.Context, db bun.IDB, runID string, input, output, total *int64) error {
	_, err := db.NewUpdate().Model((*EditorCall)(nil)).
		Set("input_tokens = ?", input).Set("output_tokens = ?", output).Set("total_tokens = ?", total).
		Where("run_id = ? AND step = 1 AND provider = 'openai'", runID).Exec(ctx)
	return err
}
