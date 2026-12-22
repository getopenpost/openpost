package zernio

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

func mockAccount(t *testing.T, network string, steps ...exchange) *Features {
	t.Helper()
	state := AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read, Messages: write, Comments: write}}
	return mock(t, steps...).Features(network, "dest", "user", state, func(context.Context) (string, error) { return "secret", nil }, func(context.Context, string) { t.Fatal("unexpected key revocation") })
}

func expectWrite(t *testing.T, body string) func(*http.Request) {
	return func(r *http.Request) {
		t.Helper()
		require.Equal(t, "pw_stable", r.Header.Get("Idempotency-Key"))
		data, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		require.JSONEq(t, body, string(data))
	}
}

func TestFeaturePermissions(t *testing.T) {
	for _, test := range []struct {
		network                            string
		stats, comments, messages, reviews bool
	}{
		{"instagram", true, true, true, false}, {"facebook", true, true, true, true},
		{"x", true, true, true, false}, {"bluesky", true, true, true, false}, {"tiktok", true, true, true, false},
		{"linkedin", true, true, false, false}, {"threads", true, true, false, false}, {"youtube", true, true, false, false},
		{"pinterest", true, false, false, false}, {"googlebusiness", false, false, false, true},
		{"telegram", false, false, true, false}, {"slack", false, false, true, false}, {"whatsapp", false, false, true, false}, {"discord", false, false, false, false},
	} {
		t.Run(test.network, func(t *testing.T) {
			f := mockAccount(t, test.network)
			require.Equal(t, test.stats, f.AnalyticsSupport().Content)
			require.Equal(t, test.comments, f.EngagementSupport().Enabled)
			require.Equal(t, test.messages, f.MessagingSupport().Enabled)
			require.Equal(t, test.reviews, len(f.AccountActivitySupport()) > 0)
		})
	}
	f := mockAccount(t, "instagram")
	a := access{DisabledResourceGroups: []string{"analytics"}, ReadOnlyResourceGroups: []string{"messages"}}
	f.state.FeatureAccess = a.features(map[string]string{"comments": "missing", "comments_read": "granted"}, true, true)
	require.False(t, f.AnalyticsSupport().Account)
	require.True(t, f.EngagementSupport().Enabled)
	require.False(t, f.EngagementSupport().CanReply)
	require.True(t, f.MessagingSupport().Enabled)
	require.False(t, f.MessagingSupport().CanSend)
	_, err := f.ReplyToComment(t.Context(), "", "user", "dest:post:comment", "answer")
	require.ErrorIs(t, err, ErrForbidden)
	_, err = f.SendMessage(t.Context(), "", platform.SendMessageRequest{AccountID: "user", RemoteConversationID: "c1", Body: "answer"})
	require.ErrorIs(t, err, ErrForbidden)
}

func TestMetricsSelectExactScopeAndExcludeUnavailableValues(t *testing.T) {
	f := mockAccount(t, "x",
		exchange{request: "GET /v2/metrics/accounts?accountId=dest", status: 200, body: `{"data":[{"accountId":"dest","profileId":"p1","platform":"twitter","metrics":{"followers":37,"following":null,"postCount":100}}]}`},
		exchange{request: "GET /v2/metrics/posts?platformPostId=123", status: 200, body: `{"data":[
   {"accountId":"other","profileId":"p1","platform":"twitter","platformPostId":"123","syncStatus":"synced","metrics":{"likes":500}},
   {"accountId":"dest","profileId":"p2","platform":"twitter","platformPostId":"123","syncStatus":"synced","metrics":{"likes":999}},
   {"accountId":"dest","profileId":"p1","platform":"twitter","platformPostId":"123","syncStatus":"synced","metrics":{"likes":6,"comments":0,"shares":null,"engagement":8,"engagementRate":5.2}}]}`},
		exchange{request: "GET /v2/metrics/posts?platformPostId=123", status: 200, body: `{"data":[{"accountId":"dest","profileId":"p1","platform":"twitter","platformPostId":"123","syncStatus":"pending","metrics":{"likes":0}}]}`},
	)
	got, err := f.FetchAccountAnalytics(t.Context(), "", platform.AccountAnalyticsRequest{AccountID: "user"})
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{"followers": 37}, got)
	input := platform.ContentAnalyticsRequest{AccountID: "user", ExternalIDs: []string{"123"}}
	got, err = f.FetchContentAnalytics(t.Context(), "", input)
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{"likes": 6, "comments": 0, "engagements": 8}, got)
	_, err = f.FetchContentAnalytics(t.Context(), "", input)
	var unavailable *platform.AnalyticsError
	require.ErrorAs(t, err, &unavailable)
	require.Equal(t, platform.AnalyticsStatusPending, unavailable.Status)
}

func TestCommentPagesAndScopedWrites(t *testing.T) {
	ctx := platform.WithWriteKey(t.Context(), "pw_stable")
	f := mockAccount(t, "facebook",
		exchange{request: "GET /v2/comments?accountId=dest&limit=100&postId=post", status: 200, body: `{"pagination":{"hasMore":false},"data":[{"platform":"facebook","id":"dest:post:1","message":"Hello","canReply":true,"canHide":true,"canLike":true,"repliesHasMore":true,"replies":[{"platform":"facebook","id":"dest:post:2","message":"Thanks"}]}]}`},
		exchange{request: "GET /v2/comments?accountId=dest&limit=100&parentCommentId=dest%3Apost%3A1&postId=post", status: 200, body: `{"pagination":{"hasMore":false},"data":[{"platform":"facebook","id":"dest:post:2"},{"platform":"facebook","id":"dest:post:3","message":"Me too"}]}`},
		exchange{request: "POST /v2/comments/dest:post:1/replies", status: 201, check: expectWrite(t, `{"text":"Hi!"}`), body: `{"platform":"facebook","id":"dest:post:4","isReply":true}`},
		exchange{request: "PATCH /v2/comments/dest:post:1", status: 200, body: `{"platform":"facebook","id":"dest:post:1","hidden":true}`},
		exchange{request: "PATCH /v2/comments/dest:post:1", status: 200, body: `{"platform":"facebook","id":"dest:post:1","liked":false}`},
		exchange{request: "DELETE /v2/comments/dest:post:1", status: 200, body: `{"platform":"facebook","id":"dest:post:1"}`},
	)
	comments, err := f.ListComments(ctx, "", "user", "post")
	require.NoError(t, err)
	require.Len(t, comments, 3)
	require.True(t, comments[0].CanReply)
	require.False(t, comments[1].CanReply)
	require.Equal(t, comments[0].ID, comments[2].ParentID)
	_, err = f.ReplyToComment(ctx, "", "user", "other:post:1", "Hi!")
	require.ErrorIs(t, err, ErrForbidden)
	id, err := f.ReplyToComment(ctx, "", "user", "dest:post:1", "Hi!")
	require.NoError(t, err)
	require.Equal(t, "dest:post:4", id)
	require.NoError(t, f.HideComment(ctx, "", "user", "dest:post:1"))
	require.Error(t, f.LikeComment(ctx, "", "user", "dest:post:1"))
	require.NoError(t, f.DeleteComment(ctx, "", "user", "dest:post:1"))
}

// Without the reason, every refusal reads as a network failure.
func TestCommentReadKeepsTheReasonForARefusal(t *testing.T) {
	for _, tt := range []struct {
		name     string
		response int
		code     string
		status   int
	}{
		{"platform refuses the post", 403, "platform_api_error", 403},
		{"account needs a new sign-in", 401, "reconnect_required", 401},
		{"account needs a new sign-in, reported as a conflict", 409, "reconnect_required", 401},
		{"post no longer accepted", 400, "platform_api_error", 400},
	} {
		t.Run(tt.name, func(t *testing.T) {
			f := mockAccount(t, "youtube", exchange{
				request: "GET /v2/comments?accountId=dest&limit=100&postId=post", status: tt.response,
				body: `{"error":{"code":"` + tt.code + `","type":"api_error","message":"private detail"}}`,
			})
			_, err := f.ListComments(t.Context(), "", "user", "post")
			var reason *platform.HTTPError
			require.ErrorAs(t, err, &reason)
			require.Equal(t, tt.status, reason.StatusCode)
			require.Equal(t, tt.code, reason.Code)
			require.NotContains(t, err.Error(), "private detail")
		})
	}
}

func TestMessagingReadWindowAndScopedSend(t *testing.T) {
	ctx := platform.WithWriteKey(t.Context(), "pw_stable")
	const thread = `{"accountId":"dest","platform":"instagram","id":"thread","participantId":"fan","participantName":"Alex","unreadCount":2,"lastMessage":"Hi"}`
	f := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[` + thread + `],"pagination":{"hasMore":true,"nextCursor":"older"}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[{"id":"m1","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","message":"Hi","createdAt":"2026-12-10T12:00:00Z","attachments":[{"type":"image","url":"https://example.test/private"}]}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations/thread", status: 200, body: strings.Replace(thread, "dest", "another", 1)},
		exchange{request: "GET /v2/conversations/thread", status: 200, body: thread},
		exchange{request: "POST /v2/messages", status: 200, check: expectWrite(t, `{"conversationId":"thread","message":"Hello"}`), body: `{"conversationId":"thread","messageId":"m2"}`},
	)
	page, err := f.FetchMessages(ctx, "", platform.FetchMessagesRequest{AccountID: "user", Limit: 100})
	require.NoError(t, err)
	require.Equal(t, "older", page.NextCursor)
	require.Len(t, page.Conversations, 1)
	c := page.Conversations[0]
	require.Equal(t, time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC), c.ReplyWindowExpiresAt)
	require.Equal(t, "inbound", c.Messages[0].Direction)
	require.Empty(t, c.Messages[0].Attachments[0].URL)
	input := platform.SendMessageRequest{AccountID: "user", RemoteConversationID: c.ID, CounterpartRemoteID: "fan", Body: "Hello"}
	_, err = f.SendMessage(ctx, "", input)
	require.ErrorIs(t, err, ErrForbidden)
	result, err := f.SendMessage(ctx, "", input)
	require.NoError(t, err)
	require.Equal(t, "m2", result.RemoteMessageID)
}

func TestReviewReplyIsBoundToLocation(t *testing.T) {
	ctx := platform.WithWriteKey(t.Context(), "pw_stable")
	const reviewBody = `{"accountId":"dest","id":"dest:123","platform":"googlebusiness","reviewer":{"name":"Sam"},"text":"Great","rating":5,"createdAt":"2026-11-11T12:00:00Z","hasReply":false}`
	f := mockAccount(t, "googlebusiness",
		exchange{request: "GET /v2/reviews?accountId=dest&limit=50", status: 200, body: `{"data":[` + reviewBody + `],"pagination":{"hasMore":false}}`},
		exchange{request: "POST /v2/reviews/dest:123/replies", status: 200, body: strings.Replace(reviewBody, `"hasReply":false`, `"hasReply":true,"reply":{"text":"Thank you"}`, 1)},
		exchange{request: "DELETE /v2/reviews/dest:123/replies", status: 200, body: reviewBody},
	)
	page, err := f.ListAccountActivity(ctx, "", "user", platform.AccountActivityRequest{Feed: "reviews"})
	require.NoError(t, err)
	require.Equal(t, 5, *page.Items[0].Subject.Review.Stars)
	_, err = f.SetReviewReply(ctx, "", "user", "foreign:123", "Thank you")
	require.ErrorIs(t, err, ErrForbidden)
	reply, err := f.SetReviewReply(ctx, "", "user", "dest:123", "Thank you")
	require.NoError(t, err)
	require.Equal(t, "Thank you", reply.Text)
	require.NoError(t, f.DeleteReviewReply(ctx, "", "user", "dest:123"))
}

func TestCommentAccountMismatchAndSecretEchoFailClosed(t *testing.T) {
	for _, body := range []string{
		`{"id":"another:p:1","platform":"instagram"}`,
		`{"id":"dest:p:1","platform":"instagram","message":"s\u0065cret"}`,
	} {
		f := mockAccount(t, "instagram", exchange{request: "GET /v2/comments?accountId=dest&limit=100&postId=p", status: 200, body: `{"data":[` + body + `],"pagination":{"hasMore":false}}`})
		rows, err := f.ListComments(t.Context(), "", "user", "p")
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, rows)
	}
}

func TestGoogleBusinessLocationInsights(t *testing.T) {
	start := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	input := platform.AccountAnalyticsRequest{AccountID: "user", ReportingPeriodStart: start, ReportingPeriodEnd: start.AddDate(0, 0, 3)}
	body := `{"meta":{"entity":"insights","accountId":"dest","platform":"googlebusiness","groupBy":"none","granularity":"total","fromDate":"2026-11-02","toDate":"2026-11-04"},"data":[{"metrics":{"websiteClicks":12,"calls":null,"directions":0}}]}`
	for _, scoped := range []bool{true, false} {
		response := body
		if !scoped {
			response = strings.Replace(body, "dest", "another", 1)
		}
		f := mockAccount(t, "googlebusiness", exchange{request: "GET /v2/metrics/insights?accountId=dest&fromDate=2026-11-02&granularity=total&toDate=2026-11-04", status: 200, body: response}).ForAccount()
		require.True(t, f.AnalyticsSupport().Account)
		require.False(t, f.AnalyticsSupport().Content)
		vals, err := f.FetchAccountAnalytics(t.Context(), "", input)
		if !scoped {
			require.Error(t, err)
			require.Empty(t, vals)
			continue
		}
		require.NoError(t, err)
		require.Equal(t, platform.AnalyticsValues{"websiteClicks": 12, "directions": 0}, vals)
	}
}

func TestSnapshotForwardsDeletionsWithoutRepeatingOldPreview(t *testing.T) {
	f := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[{"accountId":"dest","platform":"instagram","id":"thread","lastMessage":"gone"}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[
 {"id":"m3","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true},
 {"id":"m2","accountId":"dest","platform":"instagram","conversationId":"thread","contentNotRetained":true},
 {"id":"m1","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","message":"hi","createdAt":"2026-12-10T12:00:00Z"}],"pagination":{"hasMore":false}}`})
	page, err := f.FetchMessages(t.Context(), "", platform.FetchMessagesRequest{AccountID: "user", Limit: 100})
	require.NoError(t, err)
	require.Equal(t, []platform.DeletedProviderMessage{{ConversationID: "thread", MessageID: "m3"}, {ConversationID: "thread", MessageID: "m2"}}, page.DeletedMessages)
	require.Len(t, page.Conversations, 1)
	thread := page.Conversations[0]
	require.Len(t, thread.Messages, 1)
	require.Equal(t, "hi", thread.Messages[0].Body)
	require.NotContains(t, thread.LastMessagePreview, "gone")
}

func TestReviewWriteDistinguishesDenialFromAmbiguousTimeout(t *testing.T) {
	ctx := platform.WithWriteKey(t.Context(), "pw_stable")
	f := mockAccount(t, "googlebusiness",
		exchange{request: "POST /v2/reviews/dest:123/replies", status: 403},
		exchange{request: "DELETE /v2/reviews/dest:123/replies", status: 0})
	_, err := f.SetReviewReply(ctx, "", "user", "dest:123", "Thanks")
	var failure *platform.HTTPError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, http.StatusForbidden, failure.StatusCode)
	require.ErrorIs(t, err, ErrForbidden)
	err = f.DeleteReviewReply(ctx, "", "user", "dest:123")
	require.ErrorIs(t, err, errRequest)
	require.NotErrorAs(t, err, &failure)
}

func TestFailedConversationAccountIsNotAnEmptyInbox(t *testing.T) {
	f := mockAccount(t, "instagram", exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[],"pagination":{"hasMore":false},"meta":{"accountsQueried":1,"accountsFailed":1,"failedAccounts":[{"accountId":"dest"}]}}`})
	page, err := f.FetchMessages(t.Context(), "", platform.FetchMessagesRequest{AccountID: "user", Limit: 100})
	require.Error(t, err)
	require.Empty(t, page)
}

func TestInboxChangesResumeEveryPageBeforeAdvancingTime(t *testing.T) {
	ctx := t.Context()
	feed, ok := mockAccount(t, "instagram").ForAccount().(platform.IncrementalMessagingAdapter)
	require.True(t, ok)
	input := platform.FetchMessageEventsRequest{AccountID: "user", Limit: 20}
	head, err := feed.FetchMessageEvents(ctx, "", input)
	require.NoError(t, err)
	require.True(t, head.Bootstrap)
	_, err = time.Parse(time.RFC3339Nano, head.NextCursor)
	require.NoError(t, err)
	query := "include=unreadCount&limit=10&updatedSince=" + url.QueryEscape(head.NextCursor)
	const next = "2026-12-11T22:56:40Z"
	adapter := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&" + query, status: 200, body: `{"data":[],"pagination":{"hasMore":true,"nextCursor":"page/2"},"sync":{"nextUpdatedSince":null}}`},
		exchange{request: "GET /v2/conversations?accountId=dest&cursor=page%2F2&" + query, status: 200, body: `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false},"sync":{"nextUpdatedSince":"` + next + `"}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[{"id":"gone","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10&updatedSince=" + url.QueryEscape(next), status: 200, body: `{"data":[],"pagination":{"hasMore":false},"sync":{"nextUpdatedSince":null}}`})
	feed = adapter.ForAccount().(platform.IncrementalMessagingAdapter)
	input.Cursor = head.NextCursor
	first, err := feed.FetchMessageEvents(ctx, "", input)
	require.NoError(t, err)
	require.True(t, first.HasMore)
	input.Cursor = first.NextCursor
	second, err := feed.FetchMessageEvents(ctx, "", input)
	require.NoError(t, err)
	require.False(t, second.HasMore)
	require.Equal(t, next, second.NextCursor)
	require.Equal(t, []platform.DeletedProviderMessage{{ConversationID: "thread", MessageID: "gone"}}, second.DeletedMessages)
	input.Cursor = second.NextCursor
	invalid, err := feed.FetchMessageEvents(ctx, "", input)
	require.Error(t, err)
	require.Empty(t, invalid)
}

func TestConversationHistoryContinuesBeforeAdvancingInbox(t *testing.T) {
	const thread = `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false},"sync":{"nextUpdatedSince":"2026-12-10T12:15:00Z"}}`
	const newest = `{"data":[{"id":"out","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"outgoing","message":"OK"}],"pagination":{"hasMore":true,"nextCursor":"older/2"}}`
	const older = `{"data":[{"id":"in","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","message":"Hi","createdAt":"2026-12-10T12:12:00Z"},{"id":"gone","accountId":"dest","platform":"instagram","conversationId":"thread","isDeleted":true}],"pagination":{"hasMore":false}}`
	input := platform.FetchMessageEventsRequest{AccountID: "user", Limit: 10, Cursor: "2026-12-10T12:00:00Z"}
	for _, status := range []int{200, 500} {
		f := mockAccount(t, "instagram",
			exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10&updatedSince=" + url.QueryEscape(input.Cursor), status: 200, body: thread},
			exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: newest},
			exchange{request: "GET /v2/conversations/thread/messages?cursor=older%2F2&limit=100&sort=sent-desc", status: status, body: older})
		page, err := f.FetchMessageEvents(t.Context(), "", input)
		if status == 500 {
			require.Error(t, err)
			require.Empty(t, page)
			continue
		}
		require.NoError(t, err)
		require.Equal(t, "2026-12-10T12:15:00Z", page.NextCursor)
		require.Len(t, page.Conversations, 1)
		require.Len(t, page.Conversations[0].Messages, 2)
		require.Equal(t, "out", page.Conversations[0].LastRemoteMessageID)
		require.Equal(t, time.Date(2026, 12, 11, 12, 12, 0, 0, time.UTC), page.Conversations[0].ReplyWindowExpiresAt)
		require.Equal(t, []platform.DeletedProviderMessage{{ConversationID: "thread", MessageID: "gone"}}, page.DeletedMessages)
	}
}

func TestFirstSyncFindsReplyWindowBeyondNewestPage(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Second)
	inbound := now.Add(-time.Hour)
	f := mockAccount(t, "instagram",
		exchange{request: "GET /v2/conversations?accountId=dest&include=unreadCount&limit=10", status: 200, body: `{"data":[{"accountId":"dest","platform":"instagram","id":"thread"}],"pagination":{"hasMore":false}}`},
		exchange{request: "GET /v2/conversations/thread/messages?limit=100&sort=sent-desc", status: 200, body: `{"data":[{"id":"out","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"outgoing","createdAt":"` + now.Format(time.RFC3339) + `"}],"pagination":{"hasMore":true,"nextCursor":"older"}}`},
		exchange{request: "GET /v2/conversations/thread/messages?cursor=older&limit=100&sort=sent-desc", status: 200, body: `{"data":[{"id":"in","accountId":"dest","platform":"instagram","conversationId":"thread","direction":"incoming","createdAt":"` + inbound.Format(time.RFC3339) + `"}],"pagination":{"hasMore":true,"nextCursor":"earlier"}}`})
	page, err := f.FetchMessages(t.Context(), "", platform.FetchMessagesRequest{AccountID: "user", Limit: 10})
	require.NoError(t, err)
	require.Len(t, page.Conversations, 1)
	require.Equal(t, inbound.Add(24*time.Hour), page.Conversations[0].ReplyWindowExpiresAt)
}
