package zernio

import (
	"fmt"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func TestInboxBurstStopsOnePageAfterDeletedCheckpointBoundary(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	inbound := now.Add(-time.Hour)
	since := now.Add(-2 * time.Hour).Format(time.RFC3339)
	outgoing := make([]string, 0, 100)
	for i := range 100 {
		outgoing = append(outgoing, fmt.Sprintf(`{"id":"out%d","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"outgoing","createdAt":"%s"}`, i, now.Format(time.RFC3339)))
	}
	thread := `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false},"sync":{"nextUpdatedSince":"` + now.Format(time.RFC3339) + `"}}`
	newest := `{"data":[` + strings.Join(outgoing, ",") + `],"pagination":{"hasMore":true,"nextCursor":"p2"}}`
	older := `{"data":[
		{"id":"in","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","createdAt":"` + inbound.Format(time.RFC3339) + `"},
		{"id":"removed","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true,"createdAt":"2020-01-01T00:00:00Z"}
	],"pagination":{"hasMore":true,"nextCursor":"p3"}}`
	for _, cursor := range []string{"p4", "p2"} {
		t.Run(cursor, func(t *testing.T) {
			lookback := `{"data":[{"id":"old","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","createdAt":"2019-01-01T00:00:00Z"}],"pagination":{"hasMore":true,"nextCursor":"` + cursor + `"}}`
			f := mockAccount(t, "instagram",
				exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10&updatedSince=" + url.QueryEscape(since), status: 200, body: thread},
				exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: newest},
				exchange{request: "GET /v2/conversations/thread/messages?cursor=p2&limit=100&sort=sent-desc", status: 200, body: older},
				exchange{request: "GET /v2/conversations/thread/messages?cursor=p3&limit=100&sort=sent-desc", status: 200, body: lookback})
			page, err := f.FetchMessageEvents(t.Context(), "", platform.FetchMessageEventsRequest{AccountID: "user", Limit: 10, Cursor: since})
			if cursor == "p2" {
				require.ErrorIs(t, err, errResponse)
				require.Empty(t, page)
				return
			}
			require.NoError(t, err)
			require.Equal(t, now.Format(time.RFC3339), page.NextCursor)
			require.Equal(t, []platform.DeletedProviderMessage{{ConversationID: "thread", MessageID: "removed"}}, page.DeletedMessages)
			require.Len(t, page.Conversations, 1)
			c := page.Conversations[0]
			require.Len(t, c.Messages, 101)
			require.Equal(t, "in", c.Messages[100].ID)
			require.Equal(t, inbound.Add(24*time.Hour), c.ReplyWindowExpiresAt)
		})
	}
}

func TestFirstSyncNeedsDatedRetainedInboundForReplyWindow(t *testing.T) {
	f := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[
			{"id":"undated","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming"},
			{"id":"gone","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","contentNotRetained":true,"createdAt":"2020-01-01T00:00:00Z"}
		],"pagination":{"hasMore":true,"nextCursor":"older"}}`})
	page, err := f.FetchMessages(t.Context(), "", platform.FetchMessagesRequest{AccountID: "user", Limit: 10})
	require.NoError(t, err)
	require.Len(t, page.Conversations, 1)
	require.Zero(t, page.Conversations[0].ReplyWindowExpiresAt)
}

func TestMessageHistoryRejectsOversizedPage(t *testing.T) {
	f := mockAccount(t, "instagram", exchange{request: "GET /v2/conversations/thread/messages?limit=1&sort=sent-desc", status: 200, body: `{"data":[
		{"id":"one","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true},
		{"id":"two","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true}
	],"pagination":{"hasMore":false}}`})
	page, err := f.FetchMessageHistory(t.Context(), "", platform.FetchMessageHistoryRequest{AccountID: "user", ConversationID: "thread", Limit: 1})
	require.ErrorIs(t, err, errResponse)
	require.Empty(t, page)
}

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

func TestConversationsAcceptGraphStyleTimestamps(t *testing.T) {
	// Instagram conversations synced from Graph carry offsets without a colon.
	f := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[{"accountId":"dest","platform":"instagram","id":"thread","updatedTime":"2026-09-13T11:11:05+0000"}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[],"pagination":{"hasMore":false}}`})
	page, err := f.FetchMessages(t.Context(), "", platform.FetchMessagesRequest{AccountID: "user", Limit: 10})
	require.NoError(t, err)
	require.Len(t, page.Conversations, 1)
	require.True(t, page.Conversations[0].LastMessageAt.Equal(time.Date(2026, 9, 13, 11, 11, 5, 0, time.UTC)))
}
