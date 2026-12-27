package platform

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const slackTestToken = "xoxb-unit-token"

func TestSlackAnalyticsUsesConnectedBotAndChannel(t *testing.T) {
	adapter := &SlackAdapter{}
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	var requests []string
	scopes := "chat:write,groups:read"
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer "+slackTestToken, r.Header.Get("Authorization"))
		requests = append(requests, r.Method+" "+r.URL.String())
		var body string
		switch r.URL.Path {
		case "/api/auth.test":
			body = `{"ok":true,"team_id":"T123","user_id":"U123","bot_id":"B123"}`
		case "/api/conversations.info":
			body = `{"ok":true,"channel":{"id":"G1234567","name":"sales","is_group":true,"is_member":true,"num_members":17}}`
		case "/api/reactions.get":
			body = `{"ok":true,"type":"message","channel":"G1234567","message":{"type":"message","ts":"1720000000.123456","team":"T123","bot_id":"B123","reactions":[{"name":"wave","count":8,"users":["U1"]},{"name":"tada","count":3}],"reply_count":2}}`
		default:
			t.Fatalf("unexpected Slack request %s", r.URL)
		}
		response := jsonResponse(r, body)
		if r.URL.Path == "/api/conversations.info" {
			response.Header.Set("X-OAuth-Scopes", scopes)
		}
		return response, nil
	})}
	require.False(t, SupportsAnalytics("slack", ""), "do not backfill an enabled preference")
	require.False(t, adapter.AnalyticsSupportForAccount(AnalyticsAccountContext{AccountID: "G1234567"}).Account)
	account, err := adapter.Channel(t.Context(), slackTestToken, "G1234567")
	require.NoError(t, err)
	support := adapter.AnalyticsSupportForAccount(AnalyticsAccountContext{AccountID: account.ID, CapabilityState: account.CapabilityState})
	require.True(t, support.Account)
	require.Empty(t, support.ContentRequiredScopes, "post permissions must not block member counts")
	require.Equal(t, []string{"reactions:read"}, support.ContentOptionalScopes)
	values, err := adapter.FetchAccountAnalytics(t.Context(), slackTestToken, AccountAnalyticsRequest{AccountID: account.ID, CapabilityState: account.CapabilityState})
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"members": 17}, values)
	input := ContentAnalyticsRequest{AccountID: account.ID, CapabilityState: account.CapabilityState, ExternalIDs: []string{"1720000000.123456"}}
	_, err = adapter.FetchContentAnalytics(t.Context(), slackTestToken, input)
	var failure *AnalyticsError
	require.ErrorAs(t, err, &failure)
	require.Equal(t, AnalyticsStatusPermissionRequired, failure.Status)
	require.Contains(t, support.ContentScopeNotice, "reactions:read")

	scopes += ",reactions:read"
	account, err = adapter.Channel(t.Context(), slackTestToken, "G1234567")
	require.NoError(t, err)
	input.CapabilityState = account.CapabilityState
	support = adapter.AnalyticsSupportForAccount(AnalyticsAccountContext{AccountID: account.ID, CapabilityState: account.CapabilityState})
	require.True(t, support.Content)
	require.Empty(t, support.ContentOptionalScopes)
	values, err = adapter.FetchContentAnalytics(t.Context(), slackTestToken, input)
	require.NoError(t, err)
	require.Equal(t, AnalyticsValues{"reactions": 11, "comments": 2}, values)
	require.Equal(t, []string{
		"POST https://slack.com/api/auth.test",
		"GET https://slack.com/api/conversations.info?channel=G1234567",
		"GET https://slack.com/api/conversations.info?channel=G1234567&include_num_members=true",
		"POST https://slack.com/api/auth.test",
		"GET https://slack.com/api/conversations.info?channel=G1234567",
		"GET https://slack.com/api/reactions.get?channel=G1234567&timestamp=1720000000.123456",
	}, requests)
}

func TestSlackAnalyticsRefusesRedirects(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	var requests []string
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests = append(requests, r.URL.String())
		response := jsonResponseWithStatus(r, http.StatusFound, "")
		response.Header.Set("Location", "https://slack.com/api/conversations.history")
		return response, nil
	})}
	_, err := (&SlackAdapter{}).FetchAccountAnalytics(t.Context(), slackTestToken, AccountAnalyticsRequest{
		AccountID: "G1234567", CapabilityState: map[string]string{"slack_bot": "T123:U123"},
	})
	require.Error(t, err)
	require.Equal(t, []string{"https://slack.com/api/conversations.info?channel=G1234567&include_num_members=true"}, requests)
}

func TestSlackAnalyticsRequiresOnePublishedChannelMessage(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		t.Fatalf("unexpected Slack request %s", r.URL)
		return nil, nil
	})}
	state := map[string]string{"slack_bot": "T123:U123", "slack_reactions_read": "true"}
	for _, input := range []ContentAnalyticsRequest{
		{AccountID: "C1234567", CapabilityState: state},
		{AccountID: "D1234567", CapabilityState: state, ExternalIDs: []string{"1720000000.123456"}},
		{AccountID: "C1234567", CapabilityState: state, ExternalIDs: []string{"1720000000.123456&channel=C9999999"}},
		{AccountID: "C1234567", CapabilityState: state, ExternalIDs: []string{"1720000000.123456", "1720000000.123457"}},
		{AccountID: "C1234567", CapabilityState: map[string]string{"slack_reactions_read": "true"}, ExternalIDs: []string{"1720000000.123456"}},
	} {
		_, err := (&SlackAdapter{}).FetchContentAnalytics(t.Context(), slackTestToken, input)
		require.Error(t, err)
	}
}

func TestSlackAnalyticsMeasurementsAndFailures(t *testing.T) {
	adapter := &SlackAdapter{}
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	const channel = `{"ok":true,"channel":{"id":"C1234567","is_channel":true,"is_member":true`
	const post = `{"ok":true,"type":"message","channel":"C1234567","message":{"type":"message","ts":"1720000000.123456","team":"T123","user":"U123"`
	state := map[string]string{"slack_bot": "T123:U123", "slack_bot_id": "B123", "slack_reactions_read": "true"}
	for _, tc := range []struct {
		name    string
		account bool
		body    string
		values  AnalyticsValues
		status  AnalyticsStatus
	}{
		{"zero members", true, channel + `,"num_members":0}}`, AnalyticsValues{"members": 0}, ""},
		{"missing members", true, channel + `}}`, nil, AnalyticsStatusPending},
		{"wrong channel", true, strings.Replace(channel, "C1234567", "C9999999", 1) + `,"num_members":45}}`, nil, AnalyticsStatusNotFound},
		{"removed from channel", true, strings.Replace(channel, `"is_member":true`, `"is_member":false`, 1) + `,"num_members":45}}`, nil, AnalyticsStatusPermissionRequired},
		{"no replies field", false, post + `,"reactions":[]}}`, AnalyticsValues{"reactions": 0}, ""},
		{"no reactions field", false, post + `,"reply_count":0}}`, AnalyticsValues{"comments": 0}, ""},
		{"no counters", false, post + `}}`, nil, AnalyticsStatusPending},
		{"incomplete reaction total", false, post + `,"reactions":[{"count":3},{}]}}`, nil, AnalyticsStatusFailed},
		{"negative replies", false, post + `,"reply_count":-1}}`, nil, AnalyticsStatusFailed},
		{"wrong author", false, strings.Replace(post, "U123", "U999", 1) + `,"reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"wrong bot", false, post + `,"bot_id":"B999","reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"wrong workspace", false, strings.Replace(post, "T123", "T999", 1) + `,"reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"wrong timestamp", false, strings.Replace(post, ".123456", ".123457", 1) + `,"reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"wrong message channel", false, strings.Replace(post, "C1234567", "C9999999", 1) + `,"reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"thread reply", false, post + `,"thread_ts":"1720000000.000010","reply_count":3}}`, nil, AnalyticsStatusNotFound},
		{"missing author", false, strings.Replace(post, `,"user":"U123"`, "", 1) + `,"reply_count":2}}`, nil, AnalyticsStatusNotFound},
		{"scope lost", false, `{"ok":false,"error":"missing_scope"}`, nil, AnalyticsStatusPermissionRequired},
		{"expired", true, `{"ok":false,"error":"token_expired"}`, nil, AnalyticsStatusPermissionRequired},
		{"deleted", false, `{"ok":false,"error":"message_not_found"}`, nil, AnalyticsStatusNotFound},
		{"incomplete error", false, `{"error":"message_not_found"}`, nil, AnalyticsStatusFailed},
		{"channel gone", false, `{"ok":false,"error":"channel_not_found"}`, nil, AnalyticsStatusNotFound},
		{"rate limit", false, `{"ok":false,"error":"ratelimited"}`, nil, AnalyticsStatusRateLimited},
		{"HTTP rate limit", true, `{"error":"xoxb-unit-token"}`, nil, AnalyticsStatusRateLimited},
		{"provider failure", false, `{"ok":false,"error":"xoxb-unit-token"}`, nil, AnalyticsStatusFailed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				response := jsonResponse(r, tc.body)
				if tc.name == "HTTP rate limit" {
					response.StatusCode = 429
				}
				response.Header.Set("Retry-After", "78")
				return response, nil
			})}
			var values AnalyticsValues
			var err error
			if tc.account {
				values, err = adapter.FetchAccountAnalytics(t.Context(), slackTestToken, AccountAnalyticsRequest{AccountID: "C1234567", CapabilityState: state})
			} else {
				values, err = adapter.FetchContentAnalytics(t.Context(), slackTestToken, ContentAnalyticsRequest{AccountID: "C1234567", ExternalIDs: []string{"1720000000.123456"}, CapabilityState: state})
			}
			require.Equal(t, 1, calls)
			require.Equal(t, tc.values, values)
			if tc.status == "" {
				require.NoError(t, err)
				return
			}
			var failure *AnalyticsError
			require.ErrorAs(t, err, &failure)
			require.Equal(t, tc.status, failure.Status)
			require.NotContains(t, err.Error(), slackTestToken)
			if tc.status == AnalyticsStatusRateLimited {
				require.Equal(t, 78*time.Second, failure.RetryAfter)
			}
			if tc.name == "deleted" {
				require.Equal(t, "1720000000.123456", failure.UnavailableExternalID)
			} else {
				require.Empty(t, failure.UnavailableExternalID)
			}
		})
	}
}
