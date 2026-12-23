package platform

import (
	"errors"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestXSignInSeparatesARefusedAppFromAPassingFailure(t *testing.T) {
	for _, tc := range []struct {
		name    string
		status  int
		body    string
		refused bool
	}{
		{"bad keys", http.StatusUnauthorized, `{"errors":[{"code":32,"message":"Could not authenticate you."}]}`, true},
		{"callback not approved", http.StatusForbidden, `{"errors":[{"code":415,"message":"Callback URL not approved for this client application."}]}`, true},
		{"rate limited", http.StatusTooManyRequests, "", false},
		{"X is down", http.StatusServiceUnavailable, "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			adapter := NewXAdapter("consumer-key", "consumer-secret", "https://app.example/callback")
			defer close(adapter.cleanupDone)
			calls := 0
			adapter.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				require.Equal(t, "https://api.twitter.com/oauth/request_token", r.URL.String())
				response := jsonResponse(r, tc.body)
				response.StatusCode = tc.status
				return response, nil
			})}

			_, err := adapter.GenerateAuthURLWithIntent("user-1", "ws-1", "production")
			require.Error(t, err)
			require.Equal(t, 1, calls)
			require.Equal(t, tc.refused, errors.Is(err, ErrAppRefused))
		})
	}
}
