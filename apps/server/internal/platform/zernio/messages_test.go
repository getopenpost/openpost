package zernio

import (
	"net/url"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestInboxChangesCheckOneOlderPageForDeletions(t *testing.T) {
	const since = "2026-12-10T12:00:00Z"
	const next = "2026-12-10T12:15:00Z"
	const thread = `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false},"sync":{"nextUpdatedSince":"` + next + `"}}`
	const newest = `{"data":[
		{"id":"in","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","message":"Hi","createdAt":"2026-12-10T11:59:00Z"}
	],"pagination":{"hasMore":true,"nextCursor":"older/2"}}`
	const older = `{"data":[
		{"id":"gone","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true,"createdAt":"2026-11-01T10:00:00Z","deletedAt":"2026-12-10T12:05:00Z"},
		{"id":"history","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","message":"Old","createdAt":"2026-10-01T10:00:00Z"}
	],"pagination":{"hasMore":true,"nextCursor":"older/3"}}`
	for _, status := range []int{200, 500} {
		f := mockAccount(t, "instagram",
			exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10&updatedSince=" + url.QueryEscape(since), status: 200, body: thread},
			exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: newest},
			exchange{request: "GET /v2/conversations/thread/messages?cursor=older%2F2&limit=100&sort=sent-desc", status: status, body: older})
		page, err := f.FetchMessageEvents(t.Context(), "", platform.FetchMessageEventsRequest{AccountID: "user", Limit: 10, Cursor: since})
		if status == 500 {
			require.Error(t, err)
			require.Empty(t, page)
			continue
		}
		require.NoError(t, err)
		require.Equal(t, []platform.DeletedProviderMessage{{ConversationID: "thread", MessageID: "gone"}}, page.DeletedMessages)
		require.Equal(t, next, page.NextCursor)
		require.Len(t, page.Conversations, 1)
		c := page.Conversations[0]
		require.Len(t, c.Messages, 1)
		require.Equal(t, "in", c.Messages[0].ID)
		require.Equal(t, time.Date(2026, 12, 11, 11, 59, 0, 0, time.UTC), c.ReplyWindowExpiresAt)
	}
}
