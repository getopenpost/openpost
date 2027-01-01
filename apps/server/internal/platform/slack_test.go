package platform

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSlackBotChannelAndPublication(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	const token = "xoxb-unit-token"
	var wrote, accepted bool
	member := false
	httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, "slack.com", r.URL.Host)
		require.Equal(t, "Bearer "+token, r.Header.Get("Authorization"))
		require.NotContains(t, r.URL.String(), token)
		switch r.URL.Path {
		case "/api/auth.test":
			return jsonResponse(r, `{"ok":true,"team_id":"T123","user_id":"U123","user":"openpost"}`), nil
		case "/api/conversations.info":
			require.Equal(t, "C1234567", r.URL.Query().Get("channel"))
			if !member {
				return jsonResponse(r, `{"ok":true,"channel":{"name":"marketing","is_channel":true,"is_member":false,"id":"C1234567"}}`), nil
			}
			return jsonResponse(r, `{"ok":true,"channel":{"name":"marketing","is_channel":true,"is_member":true,"id":"C1234567"}}`), nil
		case "/api/chat.postMessage":
			require.True(t, wrote)
			var payload map[string]any
			require.NoError(t, json.NewDecoder(r.Body).Decode(&payload))
			require.Equal(t, map[string]any{"channel": "C1234567", "text": "Hello", "mrkdwn": false, "parse": "none", "unfurl_links": false, "unfurl_media": false}, payload)
			return jsonResponse(r, `{"ok":true,"channel":"C1234567","ts":"1720000000.123456"}`), nil
		case "/api/chat.getPermalink":
			require.True(t, accepted)
			require.Equal(t, "1720000000.123456", r.URL.Query().Get("message_ts"))
			return jsonResponse(r, `{"ok":true,"channel":"C1234567","permalink":"https://demo.slack.com/archives/C1234567/p1720000000123456"}`), nil
		default:
			t.Fatalf("unexpected method %s", r.URL.Path)
		}
		return nil, nil
	})}
	s := &SlackAdapter{}
	_, err := s.Channel(t.Context(), token, "C1234567")
	require.Error(t, err)
	member = true
	profile, err := s.Channel(t.Context(), token, "C1234567")
	require.NoError(t, err)
	require.Equal(t, "#marketing", profile.Username)
	req := &PublishRequest{Content: "Hello"}
	req.SetWriteFence(func(r PublishResult) error {
		require.Equal(t, PublishRetryNever, r.RetrySafety)
		wrote = true
		return nil
	}, func(r PublishResult) error {
		require.Equal(t, "1720000000.123456", r.ExternalID)
		accepted = true
		return nil
	})
	result, err := s.Publish(t.Context(), token, profile.ID, req)
	require.NoError(t, err)
	require.Equal(t, PublishSubmissionAccepted, result.SubmissionState)
	require.EqualValues(t, "https://demo.slack.com/archives/C1234567/p1720000000123456", result.ExternalURL)
}

func TestSlackDoesNotRepeatAmbiguousWrites(t *testing.T) {
	old := httpClient
	t.Cleanup(func() { httpClient = old })
	for _, tc := range []struct {
		body     string
		rejected bool
	}{
		{"", false}, {`{"ok":true,"channel":"C9876543","ts":"1720000000.123456"}`, false},
		{`{"ok":false,"error":"internal_error"}`, false},
		{`{"ok":false,"error":"fatal_error"}`, false},
		{`{"ok":false,"error":"xoxb-unit-token"}`, false},
		{`{"ok":false,"error":"not_in_channel"}`, true},
		{`{"ok":false,"error":"restricted_action_read_only_channel"}`, true},
		{`{"ok":false,"error":"restricted_action_thread_only_channel"}`, true},
		{`{"ok":false,"error":"ekm_access_denied"}`, true},
		{`{"ok":false,"error":"invalid_auth"}`, true},
	} {
		calls := 0
		httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			calls++
			if tc.body == "" {
				return nil, context.DeadlineExceeded
			}
			return jsonResponse(r, tc.body), nil
		})}
		result, err := (&SlackAdapter{}).Publish(t.Context(), "xoxb-unit-token", "C1234567", &PublishRequest{Content: "Hello"})
		require.Error(t, err)
		require.NotContains(t, err.Error(), "xoxb-unit-token")
		require.Equal(t, 1, calls)
		if tc.rejected {
			require.Equal(t, RefusalAnswered, result.RefusalProof())
			require.Equal(t, PublishRetrySafe, result.RetrySafety)
		} else {
			require.Empty(t, result.RefusalProof())
			require.Equal(t, PublishRetryNever, result.RetrySafety)
			require.Equal(t, PublishSubmissionUnknown, result.SubmissionState)
		}
	}
}
