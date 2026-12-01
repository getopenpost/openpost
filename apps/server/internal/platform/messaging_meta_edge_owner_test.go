package platform

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

// Instagram accounts connected through Facebook Login hold a Page token. Meta
// serves their conversations and messages on the Page, not on the Instagram
// user ID, which answers with an empty list and "user cannot be found".
func TestInstagramMessagingRoutesThroughTheEdgeOwnerForItsLoginMode(t *testing.T) {
	const igUserID = "17841400000000123"
	for _, tc := range []struct {
		name    string
		adapter *InstagramAdapter
		owner   string
	}{
		{"facebook login uses the page", NewInstagramAdapter("", "", ""), "me"},
		{"instagram login uses the professional account", NewInstagramLoginAdapter("", "", ""), igUserID},
	} {
		t.Run(tc.name, func(t *testing.T) {
			previous := httpClient
			t.Cleanup(func() { httpClient = previous })
			var paths []string
			httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				paths = append(paths, r.Method+" "+r.URL.Path)
				if r.Method == http.MethodPost {
					return jsonResponse(r, `{"recipient_id":"alice","message_id":"m-sent"}`), nil
				}
				return jsonResponse(r, `{"data":[{"id":"c1","updated_time":"2026-10-26T21:04:00Z",
					"participants":{"data":[{"id":"`+igUserID+`","username":"brand"},{"id":"alice","username":"alice"}]},
					"messages":{"data":[{"id":"m1","message":"hi","from":{"id":"alice"},"created_time":"2026-10-26T21:01:00Z"}]}}]}`), nil
			})}

			fetched, err := tc.adapter.FetchMessages(t.Context(), "token", FetchMessagesRequest{AccountID: igUserID})
			require.NoError(t, err)
			require.Len(t, fetched.Conversations, 1)
			require.Equal(t, "alice", fetched.Conversations[0].CounterpartRemoteID)

			sent, err := tc.adapter.SendMessage(t.Context(), "token", SendMessageRequest{AccountID: igUserID, CounterpartRemoteID: "alice", Body: "thanks"})
			require.NoError(t, err)
			require.Equal(t, "m-sent", sent.RemoteMessageID)

			_, err = tc.adapter.NormalizeMessagingWebhook(t.Context(), "token", igUserID, json.RawMessage(
				`{"sender":{"id":"alice"},"recipient":{"id":"`+igUserID+`"},"timestamp":1792490400000,"message":{"mid":"m2","text":"hello"}}`))
			require.NoError(t, err)

			require.Len(t, paths, 3)
			require.Regexp(t, `^GET /(v[0-9.]+/)?`+tc.owner+`/conversations$`, paths[0])
			require.Regexp(t, `^POST /(v[0-9.]+/)?`+tc.owner+`/messages$`, paths[1])
			require.Regexp(t, `^GET /(v[0-9.]+/)?`+tc.owner+`/conversations$`, paths[2])
		})
	}
}
