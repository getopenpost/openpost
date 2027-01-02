package workflows

import (
	"context"
	"log/slog"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/uptrace/bun"
)

// tellFailure tells the person who turned a workflow on that one of its runs
// failed. Someone who starts a run by hand sees how it ends. The run matters
// more than its notice, so a notice that cannot be stored never undoes it.
func (s *Service) tellFailure(ctx context.Context, tx bun.IDB, record runRecord) {
	if s.notifications == nil || record.Mode != ModeLive {
		return
	}
	err := tx.RunInTx(ctx, nil, func(ctx context.Context, savepoint bun.Tx) error {
		policy, err := loadAIPolicy(ctx, savepoint, record.ID)
		if err != nil || !policy.Automatic {
			return err
		}
		person := runAuthor(record)
		member, err := savepoint.NewSelect().Model((*models.WorkspaceMember)(nil)).
			Where("workspace_id = ? AND user_id = ? AND status = ?", record.WorkspaceID, person, models.WorkspaceMemberStatusActive).
			Exists(ctx)
		if err != nil || !member {
			return err
		}
		outcome, err := notifications.NewWorkflowFailureOutcome(notifications.WorkflowFailureFacts{
			RecipientUserID: person, WorkspaceID: record.WorkspaceID, WorkflowID: record.WorkflowID,
			WorkflowName: record.WorkflowName, RunID: record.ID, FailedAt: time.Now(),
		})
		if err != nil {
			return err
		}
		return s.notifications.RecordWithDB(ctx, savepoint, outcome)
	})
	if err != nil {
		slog.WarnContext(ctx, "Failed workflow run has no notification", "run_id", record.ID, "error", err)
	}
}
