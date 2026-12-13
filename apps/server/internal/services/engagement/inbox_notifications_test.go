package engagement

import (
	"testing"
	"time"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
)

func TestInboxReplyAcknowledgesOnlyActorsEngagementNotification(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	bell := notifications.NewService(s.db)
	actor := Actor{UserID: "u"}
	for _, row := range []any{
		&models.User{ID: "peer", Email: "peer@example.test", PasswordHash: "hash"},
		&models.Workspace{ID: "elsewhere", Name: "Other", OrganizationID: "o"},
		&models.UserNotification{ID: "peer", UserID: "peer", WorkspaceID: "w", Type: notifications.TypeNewEngagement, PayloadJSON: `{"engagement_id":"c"}`},
		&models.UserNotification{ID: "elsewhere", UserID: "u", WorkspaceID: "elsewhere", Type: notifications.TypeNewEngagement, PayloadJSON: `{"engagement_id":"c"}`},
		&models.UserNotification{ID: "failed", UserID: "u", WorkspaceID: "w", Type: notifications.TypeReplyFailed, PayloadJSON: `{"engagement_id":"c"}`},
		&models.UserNotification{ID: "other", UserID: "u", WorkspaceID: "w", Type: notifications.TypeNewEngagement, PayloadJSON: `{"engagement_id":"other"}`},
		&models.UserNotification{ID: "newer", UserID: "u", WorkspaceID: "w", Type: notifications.TypeNewEngagement, PayloadJSON: `{"engagement_id":"c"}`, CreatedAt: time.Now().Add(time.Hour)},
	} {
		_, err := s.db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	outcome, err := notifications.NewEngagementReceivedOutcome(notifications.EngagementReceivedFacts{
		RecipientUserID: actor.UserID, WorkspaceID: "w", EngagementID: "c", EventID: "incoming", Provider: "bluesky",
	})
	require.NoError(t, err)
	require.NoError(t, bell.Record(ctx, outcome))
	_, err = s.QueueEngagementActionReceipt(ctx, actor, "c", "reply", "", "reply")
	require.Error(t, err)
	before, err := bell.List(ctx, actor.UserID, "w", "", "", 10)
	require.NoError(t, err)
	require.Equal(t, 4, before.UnreadCount)

	_, err = s.QueueEngagementActionReceipt(ctx, actor, "c", "reply", "Thanks", "reply")
	require.NoError(t, err)
	after, err := bell.List(ctx, actor.UserID, "w", "", "", 10)
	require.NoError(t, err)
	require.Equal(t, 3, after.UnreadCount)
	require.Len(t, after.Items, 4)
	var unread []string
	require.NoError(t, s.db.NewSelect().Model((*models.UserNotification)(nil)).Column("id").Where("read_at IS NULL").Scan(ctx, &unread))
	require.ElementsMatch(t, []string{"peer", "elsewhere", "failed", "other", "newer"}, unread)
}

func TestInboxEngagementReadAcknowledgesOnlyMatchingItems(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := admissionTestService(t)
	actor := Actor{UserID: "u"}
	_, err := s.db.NewInsert().Model(&models.EngagementItem{ID: "second", WorkspaceID: "w", SocialAccountID: "a", Platform: "bluesky", RemoteID: "second", Body: "Nice", LastSeenAt: time.Now().UTC()}).Exec(ctx)
	require.NoError(t, err)
	bell := notifications.NewService(s.db)
	for _, id := range []string{"c", "second"} {
		outcome, err := notifications.NewEngagementReceivedOutcome(notifications.EngagementReceivedFacts{
			RecipientUserID: actor.UserID, WorkspaceID: "w", EngagementID: id, Provider: "bluesky",
		})
		require.NoError(t, err)
		require.NoError(t, bell.Record(ctx, outcome))
	}
	count, err := s.MarkAllRead(ctx, actor, Query{WorkspaceID: "w", Search: "question"})
	require.NoError(t, err)
	require.Equal(t, 1, count)
	read := false
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"second"}, StateChange{Read: &read}))
	page, err := bell.List(ctx, actor.UserID, "w", "", "", 10)
	require.NoError(t, err)
	require.Equal(t, 1, page.UnreadCount)

	read = true
	require.NoError(t, s.SetEngagementState(ctx, actor, "w", []string{"second"}, StateChange{Read: &read}))
	page, err = bell.List(ctx, actor.UserID, "w", "", "", 10)
	require.NoError(t, err)
	require.Zero(t, page.UnreadCount)
	require.Len(t, page.Items, 2)
}
