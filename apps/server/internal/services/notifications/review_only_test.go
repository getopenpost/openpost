package notifications

import (
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/stretchr/testify/require"
)

// Producers address every active member of a workspace. A review-only approver
// must not learn about the inbox, the accounts or failed posts that way, by
// notification or by email, and still hears about reviews and published posts.
func TestReviewOnlyClientReceivesOnlyNotificationsInsideTheirScope(t *testing.T) {
	db := notificationsTestDB(t)
	ctx := t.Context()
	_, err := db.NewInsert().Model(&[]models.User{{ID: "client-1", Email: "client@example.com", PasswordHash: "hash"}, {ID: "client-2", Email: "free@example.com", PasswordHash: "hash"}}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&[]models.WorkspaceMember{
		{WorkspaceID: "workspace-1", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "workspace-2", UserID: "client-1", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
		{WorkspaceID: "workspace-2", UserID: "client-2", Role: models.WorkspaceRoleApprover, Status: models.WorkspaceMemberStatusActive},
	}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.NewUpdate().Model((*models.Workspace)(nil)).Set("approver_review_only = ?", true).Where("id = ?", "workspace-1").Exec(ctx)
	require.NoError(t, err)
	sender := &recordingNotificationSender{}
	service := NewService(db, Options{EmailDelivery: sender, PublicURL: "https://app.example.com"})

	record := func(recipient, workspace, id string) {
		t.Helper()
		for _, build := range []func() (Outcome, error){
			func() (Outcome, error) {
				return NewEngagementReceivedOutcome(EngagementReceivedFacts{RecipientUserID: recipient, WorkspaceID: workspace, EngagementID: "engagement-" + id, Provider: "x", AuthorName: "A stranger"})
			},
			func() (Outcome, error) {
				return NewPostReviewOutcome(PostReviewFacts{RecipientUserID: recipient, WorkspaceID: workspace, PublicationID: "post-" + id, ReviewID: "review-" + id, State: "pending"})
			},
		} {
			outcome, err := build()
			require.NoError(t, err)
			require.NoError(t, service.RecordWithDB(ctx, db, outcome))
		}
	}
	types := func(recipient, workspace string) []string {
		t.Helper()
		var stored []string
		require.NoError(t, db.NewSelect().Model((*models.UserNotification)(nil)).Column("type").Where("user_id = ? AND workspace_id = ?", recipient, workspace).Order("type").Scan(ctx, &stored))
		return stored
	}

	record("client-1", "workspace-1", "confined")
	require.Equal(t, []string{TypePostReview}, types("client-1", "workspace-1"))
	// The same person in a workspace that leaves the setting off, the team in
	// the confining workspace, and other clients elsewhere are unaffected.
	record("client-1", "workspace-2", "ordinary")
	require.Equal(t, []string{TypeNewEngagement, TypePostReview}, types("client-1", "workspace-2"))
	record("user-1", "workspace-1", "team")
	require.Equal(t, []string{TypeNewEngagement, TypePostReview}, types("user-1", "workspace-1"))
}
