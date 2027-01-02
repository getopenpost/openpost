package workflows

import (
	"context"
	"errors"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/stretchr/testify/require"
)

func failingWorkflow(t *testing.T) (*Service, workspaceaccess.ActorFacts, Workflow) {
	t.Helper()
	s, actor := workflowTestService(t, actionFunc(func(context.Context, EffectRequest) (EffectResult, error) {
		return EffectResult{}, errors.New("the account is disconnected")
	}))
	s.SetNotificationService(notifications.NewService(s.db))
	workflow := saveTestWorkflow(t, s, actor, []Step{{ID: "draft", Kind: KindDraft, Inputs: map[string]Value{"text": literal("News")}}})
	return s, actor, workflow
}

// failRun starts a run, as its source would when automatic, and lets it fail.
func failRun(t *testing.T, s *Service, actor workspaceaccess.ActorFacts, workflow Workflow, automatic bool) Run {
	t.Helper()
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	if automatic {
		_, err = s.db.ExecContext(t.Context(), "INSERT INTO workflow_ai_runs (run_id,automatic) VALUES (?,true)", run.ID)
		require.NoError(t, err)
	}
	runJob(t, s, run.ID)
	require.Equal(t, StateFailed, storedRun(t, s, run.ID).State)
	return run
}

func failureNotices(t *testing.T, s *Service) []models.UserNotification {
	t.Helper()
	rows := []models.UserNotification{}
	require.NoError(t, s.db.NewSelect().Model(&rows).Where("type = ?", notifications.TypeWorkflowFailed).Order("created_at ASC").Scan(t.Context()))
	return rows
}

func TestAWorkflowThatFailsByItselfTellsItsPersonOnceADay(t *testing.T) {
	t.Parallel()
	s, actor, workflow := failingWorkflow(t)

	failRun(t, s, actor, workflow, false)
	require.Empty(t, failureNotices(t, s), "someone who starts a run sees how it ends")

	first := failRun(t, s, actor, workflow, true)
	failRun(t, s, actor, workflow, true)
	notices := failureNotices(t, s)
	require.Len(t, notices, 1)
	require.Equal(t, "user", notices[0].UserID)
	require.Contains(t, notices[0].Body, workflow.Name)
	require.Contains(t, notices[0].Href, "run="+first.ID)

	_, err := s.db.ExecContext(t.Context(), "UPDATE user_notifications SET dedup_key=dedup_key||':yesterday'")
	require.NoError(t, err)
	failRun(t, s, actor, workflow, true)
	require.Len(t, failureNotices(t, s), 2, "another day is another notice")
}

func TestAPersonWhoLeftHearsNothingAboutTheirWorkflow(t *testing.T) {
	t.Parallel()
	s, actor, workflow := failingWorkflow(t)
	run, err := s.Start(t.Context(), actor, "ws", workflow.ID, ModeLive, map[string]any{}, workflow.Revision)
	require.NoError(t, err)
	_, err = s.db.ExecContext(t.Context(), "INSERT INTO workflow_ai_runs (run_id,automatic) VALUES (?,true)", run.ID)
	require.NoError(t, err)
	_, err = s.db.NewDelete().Model((*models.WorkspaceMember)(nil)).Where("workspace_id = ? AND user_id = ?", "ws", "user").Exec(t.Context())
	require.NoError(t, err)
	_, err = s.db.NewDelete().Model((*models.OrganizationMember)(nil)).Where("organization_id = ? AND user_id = ?", "org", "user").Exec(t.Context())
	require.NoError(t, err)
	runJob(t, s, run.ID)
	require.Equal(t, StateFailed, storedRun(t, s, run.ID).State)
	require.Empty(t, failureNotices(t, s))
}
