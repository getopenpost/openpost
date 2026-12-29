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
	require.Equal(t, platform.AnalyticsValues{"likes": 6, "comments": 0, "engagements": 8, "engagement_rate": 520}, got)
	_, err = f.FetchContentAnalytics(t.Context(), "", input)
	var unavailable *platform.AnalyticsError
	require.ErrorAs(t, err, &unavailable)
	require.Equal(t, platform.AnalyticsStatusPending, unavailable.Status)
}

func TestPostMetricsKeepPlatformSpecificMeasurements(t *testing.T) {
	for _, tt := range []struct {
		network, metrics string
		want             platform.AnalyticsValues
	}{
		{"linkedin", `{"sends":5,"profileViews":16,"follows":0,"views":null}`, platform.AnalyticsValues{"sends": 5, "profile_views": 16, "follows": 0}},
		{"instagram", `{"reposts":6,"shares":4,"totalWatchTime":24120,"averageWatchTime":6030.25,"skipRate":12.36}`, platform.AnalyticsValues{"reposts": 6, "shares": 4, "total_watch_time": 24120, "average_view_duration": 6030, "skip_rate": 1236}},
		{"facebook", `{"replays":3}`, platform.AnalyticsValues{"replays": 3}},
		{"tiktok", `{"websiteClicks":4,"clicks":10,"completionRate":0.4551}`, platform.AnalyticsValues{"website_clicks": 4, "clicks": 10, "completion_rate": 4551}},
	} {
		t.Run(tt.network, func(t *testing.T) {
			f := mockAccount(t, tt.network, exchange{
				request: "GET /v2/metrics/posts?platformPostId=123", status: 200,
				body: `{"data":[{"accountId":"dest","profileId":"p1","platform":"` + tt.network + `","platformPostId":"123","syncStatus":"synced","metrics":` + tt.metrics + `}]}`,
			})
			result, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{AccountID: "user", ExternalIDs: []string{"123"}})
			require.NoError(t, err)
			values, meta, err := result.ValuesAndMetadata("zernio")
			require.NoError(t, err)
			require.Equal(t, tt.want, values)
			if tt.network == "instagram" {
				require.Equal(t, platform.AnalyticsMetricUnitMilliseconds, meta["total_watch_time"].Unit)
				require.Equal(t, platform.AnalyticsMetricAggregationLifetimeTotal, meta["total_watch_time"].Aggregation)
				require.Equal(t, platform.AnalyticsMetricUnitMilliseconds, meta["average_view_duration"].Unit)
				require.Equal(t, platform.AnalyticsMetricAggregationCurrentSnapshot, meta["average_view_duration"].Aggregation)
				require.Equal(t, platform.AnalyticsMetricUnitBasisPoints, meta["skip_rate"].Unit)
				require.Equal(t, platform.AnalyticsMetricAggregationCurrentSnapshot, meta["skip_rate"].Aggregation)
			}
		})
	}
}

func TestManagedPinWithMissingOwnershipFlag(t *testing.T) {
	f := mockAccount(t, "pinterest", exchange{
		request: "GET /v2/metrics/posts?platformPostId=123", status: 200,
		body: `{"data":[{"accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"123","isOwner":null,"syncStatus":"synced","metrics":{"saves":8}}]}`,
	})
	values, err := f.FetchContentAnalytics(t.Context(), "", platform.ContentAnalyticsRequest{AccountID: "user", ExternalIDs: []string{"123"}, PublishedByOpenPost: true})
	require.NoError(t, err)
	require.Equal(t, int64(8), values[platform.MetricSaves])
}

func TestPostMetricsRefuseNonOwner(t *testing.T) {
	for _, owner := range []string{"false", "null"} {
		t.Run(owner, func(t *testing.T) {
			f := mockAccount(t, "pinterest", exchange{
				request: "GET /v2/metrics/posts?platformPostId=123", status: 200,
				body: `{"data":[{"externalPostId":"ext1","accountId":"dest","profileId":"p1","platform":"pinterest","platformPostId":"123","isOwner":` + owner + `,"syncStatus":"synced","metrics":{"saves":8}}]}`,
			})
			result, err := f.FetchContentAnalytics(t.Context(), "", platform.ContentAnalyticsRequest{AccountID: "user", ExternalIDs: []string{"123"}})
			var unavailable *platform.AnalyticsError
			require.ErrorAs(t, err, &unavailable)
			require.Equal(t, platform.AnalyticsStatusUnsupported, unavailable.Status)
			require.Empty(t, result)
		})
	}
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

func TestAccountAnalyticsPullsAllAccountAndPeriodMetrics(t *testing.T) {
	start := time.Date(2026, 11, 1, 10, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	f := mockAccount(t, "x",
		exchange{
			request: "GET /v2/metrics/accounts?accountId=dest&fromDate=2026-11-01&toDate=2026-12-01",
			status:  200,
			body: `{
				"meta": {"fromDate": "2026-11-01", "toDate": "2026-12-01"},
				"data": [{
					"accountId": "dest",
					"profileId": "p1",
					"platform": "twitter",
					"metrics": {
						"followers": 1200,
						"following": 140,
						"tweetCount": 310,
						"listedCount": 18,
						"boardCount": 4,
						"monthlyViews": 9500,
						"channelViews": 50000,
						"profileLikes": 4200,
						"impressions": 84000,
						"reach": 41000,
						"views": 12500,
						"likes": 910,
						"comments": 75,
						"shares": 62,
						"saves": 31,
						"clicks": 204,
						"engagement": 1078,
						"postCount": 19,
						"followersGrowth": -12,
						"engagementRate": 4.75,
						"followersGrowthPercent": -0.99
					}
				}]
			}`,
		},
		exchange{
			request: "GET /v2/metrics/posts?platformPostId=123",
			status:  200,
			body:    `{"data":[{"accountId":"dest","profileId":"p1","platform":"twitter","platformPostId":"123","syncStatus":"synced","metrics":{"likes":6,"engagement":8}}]}`,
		},
	)

	measurements, err := f.FetchAccountAnalyticsMeasurements(t.Context(), "", platform.AccountAnalyticsRequest{
		AccountID:            "user",
		ReportingPeriodStart: start,
		ReportingPeriodEnd:   end,
	})
	require.NoError(t, err)
	values, metadata, err := measurements.ValuesAndMetadata("zernio")
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{
		platform.MetricFollowers:   1200,
		platform.MetricFollowing:   140,
		platform.MetricPosts:       310,
		"listed_count":             18,
		"board_count":              4,
		"monthly_views":            9500,
		"channel_views":            50000,
		"profile_likes":            4200,
		platform.MetricImpressions: 84000,
		platform.MetricReach:       41000,
		platform.MetricViews:       12500,
		platform.MetricLikes:       910,
		platform.MetricComments:    75,
		platform.MetricShares:      62,
		platform.MetricSaves:       31,
		platform.MetricClicks:      204,
		platform.MetricEngagements: 1078,
		"period_posts":             19,
		"followers_growth":         -12,
		"engagement_rate":          475,
		"followers_growth_percent": -99,
	}, values)

	require.Equal(t, platform.AnalyticsMetricAggregationCurrentSnapshot, metadata[platform.MetricFollowers].Aggregation)
	require.Equal(t, platform.AnalyticsMetricAggregationCurrentSnapshot, metadata[platform.MetricPosts].Aggregation)
	require.Equal(t, platform.AnalyticsMetricAggregationLifetimeTotal, metadata["channel_views"].Aggregation)
	require.Equal(t, platform.AnalyticsMetricAggregationReportingPeriodTotal, metadata[platform.MetricImpressions].Aggregation)
	require.Equal(t, platform.AnalyticsMetricAggregationReportingPeriodTotal, metadata["followers_growth"].Aggregation)
	require.Equal(t, platform.AnalyticsMetricUnitBasisPoints, metadata["engagement_rate"].Unit)
	require.Equal(t, platform.AnalyticsMetricAggregationReportingPeriodAverage, metadata["engagement_rate"].Aggregation)
	require.Equal(t, platform.AnalyticsMetricUnitBasisPoints, metadata["followers_growth_percent"].Unit)
	require.NotNil(t, metadata[platform.MetricImpressions].PeriodStart)
	require.NotNil(t, metadata[platform.MetricImpressions].PeriodEnd)
	require.Equal(t, time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), *metadata[platform.MetricImpressions].PeriodStart)
	require.Equal(t, time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC), *metadata[platform.MetricImpressions].PeriodEnd)

	content, err := f.FetchContentAnalyticsMeasurements(t.Context(), "", platform.ContentAnalyticsRequest{AccountID: "user", ExternalIDs: []string{"123"}})
	require.NoError(t, err)
	contentValues, contentMeta, err := content.ValuesAndMetadata("zernio")
	require.NoError(t, err)
	require.Equal(t, platform.AnalyticsValues{platform.MetricLikes: 6, platform.MetricEngagements: 8}, contentValues)
	require.Equal(t, platform.AnalyticsMetricAggregationLifetimeTotal, contentMeta[platform.MetricEngagements].Aggregation)
	require.Equal(t, "zernio", contentMeta[platform.MetricEngagements].Source)
}

func TestListCommentedPostsDiscovery(t *testing.T) {
	since := time.Date(2026, 12, 20, 15, 0, 0, 0, time.UTC)

	t.Run("passes platform param, skips ads and foreign rows, preserves empty page with hasMore", func(t *testing.T) {
		f := mockAccount(t, "x",
			exchange{
				request: "GET /v2/comments/posts?accountId=dest&limit=50&minComments=1&platform=twitter&since=2026-12-20T15%3A00%3A00Z&view=summary",
				status:  200,
				body: `{
					"data": [],
					"pagination": {"hasMore": true, "nextCursor": "page_2"},
					"meta": {"accountsQueried": 1, "accountsFailed": 0, "failedAccounts": []}
				}`,
			},
			exchange{
				request: "GET /v2/comments/posts?accountId=dest&cursor=page_2&limit=50&minComments=1&platform=twitter&since=2026-12-20T15%3A00%3A00Z&view=summary",
				status:  200,
				body: `{
					"data": [
						{"id": "ad_123:feed", "accountId": "dest", "platform": "twitter", "isAd": true, "commentCount": 9},
						{"id": "999", "accountId": "other", "platform": "twitter", "commentCount": 3},
						{"id": "888", "accountId": "dest", "platform": "instagram", "commentCount": 3},
						{"id": "bad id", "accountId": "dest", "platform": "twitter", "commentCount": 3},
						{"id": "189000111", "accountId": "dest", "platform": "twitter", "content": "Hello world", "permalink": "https://x.com/founder/status/189000111?s=20", "createdTime": "2026-12-21T10:00:00+0000", "commentCount": 4},
						{"id": "189000222", "accountId": "dest", "platform": "twitter", "content": "Unsafe link", "permalink": "javascript:alert(1)", "createdTime": "2026-12-22T10:00:00Z", "commentCount": 2}
					],
					"pagination": {"hasMore": false},
					"meta": {"accountsQueried": 1, "accountsFailed": 0, "failedAccounts": []}
				}`,
			},
		)

		first, err := f.ListCommentedPosts(t.Context(), since, "")
		require.NoError(t, err)
		require.Empty(t, first.Posts)
		require.True(t, first.HasMore)
		require.Equal(t, "page_2", first.NextCursor)

		second, err := f.ListCommentedPosts(t.Context(), since, first.NextCursor)
		require.NoError(t, err)
		require.False(t, second.HasMore)
		require.Empty(t, second.NextCursor)
		require.Len(t, second.Posts, 2)
		require.Equal(t, CommentedPost{
			ID:           "189000111",
			AccountID:    "dest",
			Platform:     "x",
			Content:      "Hello world",
			Permalink:    "https://x.com/founder/status/189000111",
			CreatedTime:  time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC),
			CommentCount: 4,
		}, second.Posts[0])
		require.Equal(t, CommentedPost{
			ID:           "189000222",
			AccountID:    "dest",
			Platform:     "x",
			Content:      "Unsafe link",
			Permalink:    "",
			CreatedTime:  time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC),
			CommentCount: 2,
		}, second.Posts[1])
	})

	t.Run("failed account in meta on HTTP 200 fails closed only for our account or malformed/incomplete meta", func(t *testing.T) {
		for _, body := range []string{
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":1,"failedAccounts":[]}}`,
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":0,"failedAccounts":[{"accountId":"dest"}]}}`,
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":2,"failedAccounts":[{"accountId":"other"}]}}`,
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":1,"failedAccounts":[{}]}}`,
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":1,"failedAccounts":[{"accountId":"   "}]}}`,
			`{"data":[],"pagination":{"hasMore":false},"meta":{"accountsFailed":1,"failedAccounts":["bad-entry"]}}`,
		} {
			f := mockAccount(t, "instagram", exchange{
				request: "GET /v2/comments/posts?accountId=dest&limit=50&minComments=1&platform=instagram&view=summary",
				status:  200,
				body:    body,
			})
			page, err := f.ListCommentedPosts(t.Context(), time.Time{}, "")
			require.ErrorIs(t, err, errResponse, "body=%s", body)
			require.Empty(t, page)
		}

		// Unrelated failed account is ignored.
		f := mockAccount(t, "instagram", exchange{
			request: "GET /v2/comments/posts?accountId=dest&limit=50&minComments=1&platform=instagram&view=summary",
			status:  200,
			body:    `{"data":[{"id":"p1","accountId":"dest","platform":"instagram","content":"kept","commentCount":2}],"pagination":{"hasMore":false},"meta":{"accountsFailed":1,"failedAccounts":[{"accountId":"other"}]}}`,
		})
		page, err := f.ListCommentedPosts(t.Context(), time.Time{}, "")
		require.NoError(t, err)
		require.Len(t, page.Posts, 1)
		require.Equal(t, "p1", page.Posts[0].ID)
	})

	t.Run("lenient createdTime ignores malformed skipped rows and parses unix or RFC3339 timestamps", func(t *testing.T) {
		f := mockAccount(t, "instagram", exchange{
			request: "GET /v2/comments/posts?accountId=dest&limit=50&minComments=1&platform=instagram&view=summary",
			status:  200,
			body: `{
				"data": [
					{"id": "ad:1", "accountId": "dest", "platform": "instagram", "isAd": true, "createdTime": {"unexpected": true}, "commentCount": 5},
					{"id": "foreign", "accountId": "other", "platform": "instagram", "createdTime": "not-a-date", "commentCount": 5},
					{"id": "unix_sec", "accountId": "dest", "platform": "instagram", "createdTime": 1766311200, "commentCount": 1},
					{"id": "unix_ms", "accountId": "dest", "platform": "instagram", "createdTime": 1766311200000, "commentCount": 1},
					{"id": "unix_str", "accountId": "dest", "platform": "instagram", "createdTime": "1766311200", "commentCount": 1},
					{"id": "bad_kept", "accountId": "dest", "platform": "instagram", "createdTime": "not-a-date", "commentCount": 1}
				],
				"pagination": {"hasMore": false}
			}`,
		})
		page, err := f.ListCommentedPosts(t.Context(), time.Time{}, "")
		require.NoError(t, err)
		require.Len(t, page.Posts, 4)
		wantTime := time.Unix(1766311200, 0).UTC()
		require.Equal(t, wantTime, page.Posts[0].CreatedTime)
		require.Equal(t, wantTime, page.Posts[1].CreatedTime)
		require.Equal(t, wantTime, page.Posts[2].CreatedTime)
		require.True(t, page.Posts[3].CreatedTime.IsZero())
	})

	t.Run("oversized cursor and whitespace nextCursor fail closed", func(t *testing.T) {
		f := mockAccount(t, "instagram")
		_, err := f.ListCommentedPosts(t.Context(), time.Time{}, strings.Repeat("c", 4097))
		require.ErrorIs(t, err, errRequest)

		require.False(t, (pagination{HasMore: true, NextCursor: "   "}).valid(""))
		require.False(t, (pagination{HasMore: false, NextCursor: "   "}).valid(""))
		require.True(t, (pagination{HasMore: true, NextCursor: "next"}).valid(""))
		require.True(t, (pagination{HasMore: false, NextCursor: ""}).valid(""))
	})

	t.Run("disabled engagement returns ErrForbidden", func(t *testing.T) {
		f := mockAccount(t, "pinterest")
		_, err := f.ListCommentedPosts(t.Context(), time.Time{}, "")
		require.ErrorIs(t, err, ErrForbidden)
	})

	t.Run("secret echo fails closed", func(t *testing.T) {
		f := mockAccount(t, "instagram", exchange{
			request: "GET /v2/comments/posts?accountId=dest&limit=50&minComments=1&platform=instagram&view=summary",
			status:  200,
			body:    `{"data":[{"id":"p1","accountId":"dest","platform":"instagram","content":"leaked s\u0065cret","commentCount":1}],"pagination":{"hasMore":false}}`,
		})
		_, err := f.ListCommentedPosts(t.Context(), time.Time{}, "")
		require.ErrorIs(t, err, errResponse)
	})
}

func TestCommentRepliesHasMoreAndThreadBudgetTruncation(t *testing.T) {
	t.Run("RepliesHasMore omitted or false does not fetch child replies", func(t *testing.T) {
		f := mockAccount(t, "facebook", exchange{
			request: "GET /v2/comments?accountId=dest&limit=100&postId=post",
			status:  200,
			body: `{"pagination":{"hasMore":false},"data":[
				{"platform":"facebook","id":"dest:post:1","message":"Omitted field"},
				{"platform":"facebook","id":"dest:post:2","message":"Explicit false","repliesHasMore":false}
			]}`,
		})
		comments, err := f.ListComments(t.Context(), "", "user", "post")
		require.NoError(t, err)
		require.Len(t, comments, 2)
	})

	t.Run("exhausting 32-page budget returns collected comments with platform.ErrCommentThreadTruncated", func(t *testing.T) {
		steps := make([]exchange, 0, 32)
		for i := range 32 {
			req := "GET /v2/comments?accountId=dest&limit=100&postId=huge"
			if i > 0 {
				req = "GET /v2/comments?accountId=dest&cursor=p" + string(rune('a'+i/26)) + string(rune('a'+i%26)) + "&limit=100&postId=huge"
			}
			next := "p" + string(rune('a'+(i+1)/26)) + string(rune('a'+(i+1)%26))
			steps = append(steps, exchange{
				request: req,
				status:  200,
				body:    `{"pagination":{"hasMore":true,"nextCursor":"` + next + `"},"data":[{"platform":"instagram","id":"dest:huge:c` + next + `","message":"hi"}]}`,
			})
		}
		f := mockAccount(t, "instagram", steps...)
		comments, err := f.ListComments(t.Context(), "", "user", "huge")
		require.ErrorIs(t, err, ErrCommentThreadTruncated)
		require.ErrorIs(t, err, platform.ErrCommentThreadTruncated)
		require.Len(t, comments, 32)
	})

	t.Run("collects all top-level comments on page before fetching deep reply follow-ups", func(t *testing.T) {
		steps := make([]exchange, 0, 32)
		// Page 1 uses 1 page of budget and has 3 top-level comments, where comment #1 has deep replies.
		steps = append(steps, exchange{
			request: "GET /v2/comments?accountId=dest&limit=100&postId=post",
			status:  200,
			body: `{"pagination":{"hasMore":false},"data":[
				{"platform":"instagram","id":"dest:post:c1","message":"first","repliesHasMore":true,"replies":[{"platform":"instagram","id":"dest:post:c1r0","message":"inline"}]},
				{"platform":"instagram","id":"dest:post:c2","message":"second"},
				{"platform":"instagram","id":"dest:post:c3","message":"third"}
			]}`,
		})
		// Follow-up replies for c1 consume all remaining 31 pages of budget and still have hasMore=true.
		for i := range 31 {
			req := "GET /v2/comments?accountId=dest&limit=100&parentCommentId=dest%3Apost%3Ac1&postId=post"
			if i > 0 {
				req = "GET /v2/comments?accountId=dest&cursor=r" + string(rune('a'+i/26)) + string(rune('a'+i%26)) + "&limit=100&parentCommentId=dest%3Apost%3Ac1&postId=post"
			}
			next := "r" + string(rune('a'+(i+1)/26)) + string(rune('a'+(i+1)%26))
			steps = append(steps, exchange{
				request: req,
				status:  200,
				body:    `{"pagination":{"hasMore":true,"nextCursor":"` + next + `"},"data":[{"platform":"instagram","id":"dest:post:rep_` + next + `","message":"reply"}]}`,
			})
		}
		f := mockAccount(t, "instagram", steps...)
		comments, err := f.ListComments(t.Context(), "", "user", "post")
		require.ErrorIs(t, err, platform.ErrCommentThreadTruncated)
		// 4 items from page 1 (c1, c1r0, c2, c3) + 31 paginated replies = 35 comments.
		require.Len(t, comments, 35)
		require.Equal(t, "dest:post:c1", comments[0].ID)
		require.Equal(t, "dest:post:c1r0", comments[1].ID)
		require.Equal(t, "dest:post:c2", comments[2].ID)
		require.Equal(t, "dest:post:c3", comments[3].ID)
	})

	t.Run("collect validates parentId and commentID validates trailing colons and URN/AT-URI suffixes", func(t *testing.T) {
		for _, badParent := range []string{
			"dest:post:c1",      // self-parent
			"dest:post:",        // empty comment suffix
			"dest:post:bad id",  // invalid characters
			"other:post:parent", // foreign account
		} {
			f := mockAccount(t, "instagram", exchange{
				request: "GET /v2/comments?accountId=dest&limit=100&postId=post",
				status:  200,
				body:    `{"pagination":{"hasMore":false},"data":[{"platform":"instagram","id":"dest:post:c1","parentId":"` + badParent + `","message":"hi"}]}`,
			})
			rows, err := f.ListComments(t.Context(), "", "user", "post")
			require.ErrorIs(t, err, errResponse, "parentId=%q", badParent)
			require.Nil(t, rows)
		}

		f := mockAccount(t, "linkedin")
		require.True(t, f.commentID("dest:post:1"))
		require.True(t, f.commentID("dest:urn:li:share:123:cmt_1"))
		require.True(t, f.commentID("dest:urn:li:ugcPost:123:urn:li:comment:(urn:li:ugcPost:123,456)"))
		require.True(t, f.commentID("dest:at://did:plc:abc/app.bsky.feed.post/3k1:rkey1"))
		require.True(t, f.commentID("dest:at://did:plc:abc/app.bsky.feed.post/3k1:at://did:plc:def/app.bsky.feed.post/3k2"))

		for _, badID := range []string{
			"dest:post:1:",
			"dest:post:",
			"dest:urn:li:share:123",
			"dest:urn:li:share:123:",
			"dest:urn:li:ugcPost:123",
			"dest:at://did:plc:abc/app.bsky.feed.post/3k1",
			"dest:at://did:plc:abc/app.bsky.feed.post/3k1:",
		} {
			require.False(t, f.commentID(badID), "expected commentID rejected: %q", badID)
		}
	})

	t.Run("cursor cycle fails closed with errResponse", func(t *testing.T) {
		f := mockAccount(t, "instagram",
			exchange{
				request: "GET /v2/comments?accountId=dest&limit=100&postId=loop",
				status:  200,
				body:    `{"pagination":{"hasMore":true,"nextCursor":"c1"},"data":[{"platform":"instagram","id":"dest:loop:1","message":"one"}]}`,
			},
			exchange{
				request: "GET /v2/comments?accountId=dest&cursor=c1&limit=100&postId=loop",
				status:  200,
				body:    `{"pagination":{"hasMore":true,"nextCursor":"c2"},"data":[{"platform":"instagram","id":"dest:loop:2","message":"two"}]}`,
			},
			exchange{
				request: "GET /v2/comments?accountId=dest&cursor=c2&limit=100&postId=loop",
				status:  200,
				body:    `{"pagination":{"hasMore":true,"nextCursor":"c1"},"data":[{"platform":"instagram","id":"dest:loop:3","message":"three"}]}`,
			},
		)
		comments, err := f.ListComments(t.Context(), "", "user", "loop")
		require.ErrorIs(t, err, errResponse)
		require.Nil(t, comments)
	})
}

func TestTikTokPublishReceiptRejectedBeforeCommentRequest(t *testing.T) {
	t.Parallel()
	// Zero HTTP exchanges registered: any outbound request fails the test.
	f := mockAccount(t, "tiktok")
	comments, err := f.ListComments(t.Context(), "", "user", "v_pub_url~v2.7724443096917985319")
	require.ErrorIs(t, err, platform.ErrUnsupportedCommentAction)
	require.Nil(t, comments)
}
