package workflows

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

func setMemberRole(t *testing.T, s *Service, userID, role string) {
	t.Helper()
	_, err := s.db.NewUpdate().Model((*models.WorkspaceMember)(nil)).
		Set("role = ?", role).Where("workspace_id = ? AND user_id = ?", "ws", userID).Exec(t.Context())
	require.NoError(t, err)
}

func TestApproverRoleDecidesApprovalWithoutAuthoring(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, actionFunc(approvalAction))
	run := parkApproval(t, s, actor)
	setMemberRole(t, s, actor.UserID, models.WorkspaceRoleApprover)

	approved, err := s.Approve(t.Context(), actor, "ws", run.ID, run.Revision, 1)
	require.NoError(t, err)
	require.NotEqual(t, StateApproval, approved.State)

	_, err = s.Save(t.Context(), actor, "ws", run.WorkflowID, SaveRequest{
		Name: "Renamed by an approver", Definition: run.Definition,
	})
	require.ErrorIs(t, err, ErrAccess)

	_, err = s.Start(t.Context(), actor, "ws", run.WorkflowID, ModeLive, map[string]any{}, run.WorkflowRevision)
	require.ErrorIs(t, err, ErrAccess)
}

func TestViewerRoleCannotDecideApproval(t *testing.T) {
	t.Parallel()
	s, actor := workflowTestService(t, actionFunc(approvalAction))
	run := parkApproval(t, s, actor)
	setMemberRole(t, s, actor.UserID, models.WorkspaceRoleViewer)
	_, err := s.Approve(t.Context(), actor, "ws", run.ID, run.Revision, 1)
	require.ErrorIs(t, err, ErrAccess)
}
