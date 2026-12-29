package platform

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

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

func TestXSignInKeepsResponsePrivateAndBounded(t *testing.T) {
	for _, tc := range []struct {
		name, body string
		status     int
	}{
		{"refusal", "private diagnostics", 401},
		{"oversized", "oauth_token=request&oauth_token_secret=secret&oauth_callback_confirmed=true&padding=" + strings.Repeat("x", 65536), 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			x := NewXAdapter("key", "secret", "https://app.example/callback")
			x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				return jsonResponseWithStatus(r, tc.status, tc.body), nil
			})}
			_, err := x.GenerateAuthURLWithIntent("user", "workspace", "production")
			require.Error(t, err)
			require.NotContains(t, err.Error(), "private diagnostics")
		})
	}
}

func TestXOAuthRequestExpiresAtItsDeadline(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		x := NewXAdapter("key", "secret", "https://app.example/callback")
		x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			return jsonResponse(r, "oauth_token=request&oauth_token_secret=secret&oauth_callback_confirmed=true"), nil
		})}
		_, err := x.GenerateAuthURLWithIntent("user", "workspace", "production")
		require.NoError(t, err)
		_, ok := x.GetRequestMetaForRequestToken("request")
		require.True(t, ok)
		synctest.Wait()
		time.Sleep(10*time.Minute + time.Millisecond)
		synctest.Wait()
		_, ok = x.GetRequestMetaForRequestToken("request")
		require.False(t, ok)
	})
}

func TestXOAuthExchangeHonorsCancellationAndConsumesOnce(t *testing.T) {
	x := NewXAdapter("key", "secret", "https://app.example/callback")
	calls := 0
	x.httpClient = &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path == "/oauth/request_token" {
			return jsonResponse(r, "oauth_token=request&oauth_token_secret=secret&oauth_callback_confirmed=true"), nil
		}
		calls++
		deadline, ok := r.Context().Deadline()
		require.True(t, ok)
		require.LessOrEqual(t, time.Until(deadline), time.Second)
		return jsonResponse(r, "oauth_token=access&oauth_token_secret=secret"), nil
	})}
	// Keep the legacy SDK fallback inside the fixture as well.
	previous := http.DefaultClient
	http.DefaultClient = x.httpClient
	t.Cleanup(func() { http.DefaultClient = previous })
	_, err := x.GenerateAuthURLWithIntent("user", "workspace", "production")
	require.NoError(t, err)
	extra := map[string]string{"oauth_token": "request", "oauth_verifier": "verifier"}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	_, err = x.ExchangeCode(ctx, "", extra)
	require.ErrorIs(t, err, context.Canceled)
	require.Zero(t, calls)
	ctx, stop := context.WithTimeout(t.Context(), time.Second)
	defer stop()
	result, err := x.ExchangeCode(ctx, "", extra)
	require.NoError(t, err)
	require.Equal(t, "access|secret", result.AccessToken)
	_, err = x.ExchangeCode(ctx, "", extra)
	require.Error(t, err)
	require.Equal(t, 1, calls)
}
