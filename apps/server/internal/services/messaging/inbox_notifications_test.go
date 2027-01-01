package messaging

import (
	"testing"

	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/notifications"
	"github.com/stretchr/testify/require"
)

func TestInboxMessageReadAndSendPreserveNewerNotificationsOnReplay(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, db, account, actor := messagingFixture(t)
	platformtest.Add(&s.Adapters, account.Platform, testProvider{})
	bell := notifications.NewService(db)
	receive := func(conversation, id string) {
		t.Helper()
		outcome, err := notifications.NewMessageReceivedOutcome(notifications.MessageReceivedFacts{
			RecipientUserID: actor.UserID, WorkspaceID: account.WorkspaceID, ConversationID: conversation, MessageID: id, Provider: account.Platform, SenderName: "Anna",
		})
		require.NoError(t, err)
		require.NoError(t, bell.Record(ctx, outcome))
	}
	check := func(total, unread int) {
		t.Helper()
		page, err := bell.List(ctx, actor.UserID, account.WorkspaceID, "", "", 10)
		require.NoError(t, err)
		require.Len(t, page.Items, total)
		require.Equal(t, unread, page.UnreadCount)
	}
	receive("other", "unrelated")
	receive("conversation", "first")
	receive("conversation", "second")
	check(3, 3)
	read := true
	require.NoError(t, s.SetConversationState(ctx, actor, account.WorkspaceID, "conversation", ConversationState{Read: &read}))
	check(3, 1)

	receive("conversation", "third")
	_, err := s.QueueMessage(ctx, actor, "conversation", "Thanks", "send")
	require.NoError(t, err)
	check(4, 1)
	receive("conversation", "fourth")
	_, err = s.QueueMessage(ctx, actor, "conversation", "Thanks", "send")
	require.NoError(t, err)
	check(5, 2)
}
