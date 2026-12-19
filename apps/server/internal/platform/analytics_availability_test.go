package platform

import (
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestAnalyticsRemotePostEvidence(t *testing.T) {
	original := httpClient
	t.Cleanup(func() { httpClient = original })
	for _, tc := range []struct {
		name        string
		adapter     AnalyticsAdapter
		url         string
		status      int
		body        string
		unavailable bool
	}{
		{"deleted", NewLemmyAdapter("https://home.example"), "https://home.example/api/v3/post?id=123", 200, `{"post_view":{"post":{"id":123,"deleted":true}}}`, true},
		{"removed", NewPieFedAdapter("https://home.example"), "https://home.example/api/alpha/post?id=123", 200, `{"post_view":{"post":{"id":123,"removed":true}}}`, true},
		{"wrong post", NewLemmyAdapter("https://home.example"), "https://home.example/api/v3/post?id=123", 200, `{"post_view":{"post":{"id":456,"deleted":true}}}`, false},
		{"unknown message", &DiscordBotAdapter{}, "https://discord.com/api/v10/channels/44/messages/123", 404, `{"code":10008,"message":"Unknown Message"}`, true},
		{"unknown channel", &DiscordBotAdapter{}, "https://discord.com/api/v10/channels/44/messages/123", 404, `{"code":10003,"message":"Unknown Channel"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var requests []string
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				requests = append(requests, req.Method+" "+req.URL.String())
				return jsonResponseWithStatus(req, tc.status, tc.body), nil
			})}
			_, err := tc.adapter.FetchContentAnalytics(t.Context(), "", ContentAnalyticsRequest{
				ExternalIDs: []string{"123"}, ProviderReferences: []string{"discord:44:123:"},
			})
			require.Equal(t, []string{"GET " + tc.url}, requests)
			require.Error(t, err)
			var analyticsErr *AnalyticsError
			if tc.unavailable {
				require.ErrorAs(t, err, &analyticsErr)
				require.Equal(t, AnalyticsStatusNotFound, analyticsErr.Status)
				require.Equal(t, "remote_post_unavailable", analyticsErr.Code)
				require.Equal(t, "123", analyticsErr.UnavailableExternalID)
			} else {
				require.NotContains(t, err.Error(), "remote_post_unavailable")
			}
		})
	}
}
