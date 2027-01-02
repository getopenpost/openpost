package zernio

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

var copyState = AccountState{ProfileID: "p1", FeatureAccess: FeatureAccess{Analytics: read}}

func syncStep(t *testing.T, status int) exchange {
	return exchange{request: "POST /v2/accounts/dest/external-posts/syncs", status: status, body: `{"id":"job1","status":"queued"}`, check: func(r *http.Request) {
		require.NotEmpty(t, r.Header.Get("Idempotency-Key"))
	}}
}

func postsRequest(network, cursor, from string) string {
	q := url.Values{"accountId": {"dest"}, "profileId": {"p1"}, "platform": {network}, "limit": {"50"}}
	if cursor != "" {
		q.Set("cursor", cursor)
	}
	if from != "" {
		q.Set("fromDate", from)
	}
	return "GET /v2/external-posts?" + q.Encode()
}

func storedPost(network, id, at, fields string) string {
	return fmt.Sprintf(`{"id":"rec-%s","accountId":"dest","profileId":"p1","platform":%q,"platformPostId":%q,"platformPostUrl":null,"publishedAt":%q,
		"mediaType":"text","mediaProductType":null,"thumbnailUrl":null,"mediaItems":[],"upcomingStartAt":null%s}`, id, network, id, at, fields)
}

func storedPage(cursor string, posts ...string) string {
	next := "null"
	if cursor != "" {
		next = `"` + cursor + `"`
	}
	return fmt.Sprintf(`{"data":[%s],"pagination":{"hasMore":%t,"nextCursor":%s}}`, strings.Join(posts, ","), cursor != "", next)
}

func ids(page platform.AuthoredPostPage) []string {
	result := make([]string, 0, len(page.Posts))
	for _, post := range page.Posts {
		result = append(result, post.ID)
	}
	return result
}

func TestAuthoredPostsOfAThreadsConnection(t *testing.T) {
	since := time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC)
	carousel := `,"content":"Whole text\nfor @jo.","mediaType":"carousel","mediaItems":[
		{"type":"image","url":"https://cdn.example/f?sig=1","altText":null,"mediaStatus":"available"},
		{"type":"image","url":"https://cdn.example/f?sig=2","altText":"snow","mediaStatus":null},
		{"type":"video","url":"https://cdn.example/old","mediaStatus":"unavailable","unavailableReason":"platform_withheld"}]`
	f := mockAccountForUser(t, "threads", "dest", "42", copyState, nil,
		syncStep(t, 202),
		exchange{request: postsRequest("threads", "", "2026-12-30"), status: 200, body: storedPage("c2",
			storedPost("threads", "106", "2026-12-30T10:20:00.900Z", `,"content":""`),
			storedPost("threads", "105", "2026-12-30T10:20:00.500Z", `,"content":"Same second"`),
			storedPost("threads", "104", "2026-12-30T10:20:00.100Z", `,"content":"First of that second"`),
			strings.Replace(storedPost("threads", "103", "2026-12-30T10:15:00.000Z", `,"content":"Somebody else"`), `"dest"`, `"other"`, 1),
			storedPost("threads", "bad id", "never", `,"content":"Odd"`))},
		exchange{request: postsRequest("threads", "c2", "2026-12-30"), status: 200, body: storedPage("",
			storedPost("threads", "102", "2026-12-30T10:11:12.000Z", carousel),
			storedPost("threads", "101", "2026-12-30T10:11:00.000Z", `,"content":"Cleared","contentNotRetained":true`),
			storedPost("threads", "100", "2026-12-30T08:00:00.000Z", `,"content":"Before"`))},
		// The next check sees the same list and nothing new.
		syncStep(t, 500),
		exchange{request: postsRequest("threads", "", "2026-12-30"), status: 200, body: storedPage("c2",
			storedPost("threads", "106", "2026-12-30T10:20:00.900Z", `,"content":""`),
			storedPost("threads", "105", "2026-12-30T10:20:00.500Z", `,"content":"Same second"`),
			storedPost("threads", "102", "2026-12-30T10:11:12.000Z", carousel))},
		exchange{request: postsRequest("threads", "", ""), status: 200, body: storedPage("c2", storedPost("threads", "105", "2026-12-30T10:20:00.500Z", `,"content":"x"`))},
		exchange{request: postsRequest("threads", "c2", ""), status: 200, body: storedPage("", storedPost("threads", "102", "2026-12-30T10:11:12.000Z", carousel))},
		exchange{request: postsRequest("threads", "", ""), status: 200, body: storedPage("")},
	)
	input := platform.AuthoredPostRequest{AccountID: "42", Since: since}
	page, err := f.ListAuthoredPosts(t.Context(), "", input)
	require.NoError(t, err)
	require.Equal(t, []string{"102", "104", "105"}, ids(page))
	require.False(t, page.More)

	input.Position = page.Next
	again, err := f.ListAuthoredPosts(t.Context(), "", input)
	require.NoError(t, err, "a failed sync never fails the check")
	require.Empty(t, again.Posts)
	require.Equal(t, page.Next, again.Next)

	thread, err := f.ReadAuthoredThread(t.Context(), "", input, "102")
	require.NoError(t, err)
	require.Len(t, thread.Posts, 1)
	post := thread.Posts[0]
	require.Equal(t, "Whole text\nfor @jo.", post.Text)
	require.Equal(t, platform.AuthoredAudienceUnknown, post.Audience)
	require.Equal(t, []platform.AuthoredMention{{Start: 15, End: 18, Handle: "jo"}}, post.Mentions)
	require.Len(t, post.Media, 3)
	require.Equal(t, []string{"102 1", "102 2", "102 3"}, []string{post.Media[0].ID, post.Media[1].ID, post.Media[2].ID})
	require.Equal(t, "https://cdn.example/f?sig=2", post.Media[1].URL)
	require.Equal(t, "snow", post.Media[1].AltText)
	require.Equal(t, platform.AuthoredVideo, post.Media[2].Kind)
	require.Empty(t, post.Media[2].URL)

	_, err = f.ReadAuthoredThread(t.Context(), "", input, "102")
	require.ErrorIs(t, err, platform.ErrAuthoredPostGone)
}

func TestAuthoredPostsLeaveOutStoriesAndOtherPages(t *testing.T) {
	input := platform.AuthoredPostRequest{AccountID: "42", Since: time.Date(2026, 12, 30, 9, 0, 0, 0, time.UTC)}
	f := mockAccountForUser(t, "instagram", "dest", "42", copyState, nil, syncStep(t, 202),
		exchange{request: postsRequest("instagram", "", "2026-12-30"), status: 200, body: storedPage("",
			storedPost("instagram", "3", "2026-12-30T10:03:00Z", `,"content":"A day","mediaProductType":"STORY"`),
			storedPost("instagram", "2", "2026-12-30T10:02:00Z", `,"content":"Later","upcomingStartAt":"2027-01-01T00:00:00Z"`),
			storedPost("instagram", "1", "2026-12-30T10:01:00Z", `,"content":"Lost file","mediaType":"image"`))})
	page, err := f.ListAuthoredPosts(t.Context(), "", input)
	require.NoError(t, err)
	require.Equal(t, []string{"1"}, ids(page))
	require.NotEmpty(t, page.Posts[0].OtherParts)

	metrics := func(id, owner string) string {
		return fmt.Sprintf(`{"externalPostId":"rec-%s","platformPostId":%q,"accountId":"dest","profileId":"p1","platform":"facebook","isOwner":%s}`, id, id, owner)
	}
	lookup := url.Values{"postId": {"rec-42_1,rec-42_2,rec-7_9"}, "metrics": {"engagement"}}
	f = mockAccountForUser(t, "facebook", "dest", "42", copyState, nil, syncStep(t, 202),
		exchange{request: postsRequest("facebook", "", "2026-12-30"), status: 200, body: storedPage("",
			storedPost("facebook", "7_9", "2026-12-30T10:03:00Z", `,"content":"Another Page"`),
			storedPost("facebook", "42_2", "2026-12-30T10:02:00Z", `,"content":"Too new for metrics"`),
			storedPost("facebook", "42_1", "2026-12-30T10:01:00Z", `,"content":"Ours"`))},
		exchange{request: "GET /v2/metrics/posts?" + lookup.Encode(), status: 200, body: `{"data":[` + metrics("42_1", "true") + `,` + metrics("7_9", "true") + `],"meta":{"missingIds":["rec-42_2"]}}`})
	page, err = f.ListAuthoredPosts(t.Context(), "", input)
	require.NoError(t, err)
	require.Equal(t, []string{"42_1", "42_2"}, ids(page))
	require.Equal(t, "1798624980:7_9", page.Next)
}

func TestARateLimitedSyncPausesOnlyTheSync(t *testing.T) {
	list := exchange{request: postsRequest("threads", "", ""), status: 200, body: storedPage("")}
	f := mockAccountForUser(t, "threads", "dest", "42", copyState, nil, syncStep(t, 429), list, list)
	for range 2 {
		_, err := f.ListAuthoredPosts(t.Context(), "", platform.AuthoredPostRequest{AccountID: "42"})
		require.NoError(t, err)
	}
}

func TestWhichConnectionsCanBeCopiedFrom(t *testing.T) {
	for network, review := range map[string]bool{"threads": true, "facebook": true, "instagram": false} {
		support := mockAccountForUser(t, network, "dest", "42", copyState, nil).AuthoredPostSupport()
		require.True(t, support.Supported, network)
		require.True(t, support.AudienceUnknown, network)
		require.Equal(t, review, support.NeedsReview, network)
		require.NotEmpty(t, support.Note, network)
	}
	blocked := AccountState{ProfileID: "p1"}
	require.False(t, mockAccountForUser(t, "threads", "dest", "42", blocked, nil).AuthoredPostSupport().Supported)
	for _, network := range []string{"linkedin", "tiktok", "youtube", "pinterest", "bluesky", "x"} {
		f := mockAccountForUser(t, network, "dest", "42", copyState, nil)
		require.False(t, f.AuthoredPostSupport().Supported, network)
		require.NotEmpty(t, f.AuthoredPostSupport().UnavailableReason, network)
		_, err := f.ListAuthoredPosts(t.Context(), "", platform.AuthoredPostRequest{AccountID: "42"})
		var refused *platform.NativePostError
		require.ErrorAs(t, err, &refused, network)
		require.Equal(t, platform.NativePostUnsupported, refused.Status)
	}
}
