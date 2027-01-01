package platform

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/netguard"
	"github.com/stretchr/testify/require"
)

func TestDefaultProviderHTTPRejectsPrivateNetwork(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { requests++; _, _ = w.Write([]byte(`{}`)) }))
	defer server.Close()
	req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, server.URL, nil)
	require.NoError(t, err)
	resp, err := newDefaultHTTPClient().Do(req)
	if resp != nil {
		_ = resp.Body.Close()
	}
	require.Error(t, err)
	require.Zero(t, requests)
}

// Local provider fixtures explicitly replace the existing shared client seam.
// Tests using it run sequentially. Production uses the guarded transport.
func newProviderTestServer(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(handler)
	original := httpClient
	httpClient = server.Client()
	t.Cleanup(func() { httpClient = original })
	return server
}

func newProviderTLSTestServer(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	original := httpClient
	httpClient = server.Client()
	t.Cleanup(func() { httpClient = original })
	return server
}

func TestProviderRedirectDoesNotForwardCredentialsToAnotherOrigin(t *testing.T) {
	for _, header := range []string{"Authorization", "X-API-Key", "X-Custom-Secret"} {
		t.Run(header, func(t *testing.T) {
			client := newDefaultHTTPClient()
			requests := 0
			client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				requests++
				if requests > 1 {
					return jsonResponse(req, `{}`), nil
				}
				return &http.Response{StatusCode: http.StatusFound, Header: http.Header{"Location": {"https://1.1.1.1/steal"}}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
			})
			req, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://8.8.8.8/api", nil)
			require.NoError(t, err)
			req.Header.Set(header, "synthetic-secret")
			resp, err := client.Do(req)
			if resp != nil {
				_ = resp.Body.Close()
			}
			require.ErrorContains(t, err, "redirect changed origin")
			require.Equal(t, 1, requests)
		})
	}
}

func TestProviderRedirectDoesNotReplayLoginBodyToAnotherOrigin(t *testing.T) {
	client := newDefaultHTTPClient()
	requests := 0
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		if requests > 1 {
			return jsonResponse(req, `{}`), nil
		}
		return &http.Response{StatusCode: http.StatusTemporaryRedirect, Header: http.Header{"Location": {"https://1.1.1.1/steal"}}, Body: io.NopCloser(strings.NewReader("")), Request: req}, nil
	})
	req, err := http.NewRequestWithContext(t.Context(), http.MethodPost, "https://8.8.8.8/login", strings.NewReader(`{"password":"secret"}`))
	require.NoError(t, err)
	resp, err := client.Do(req)
	if resp != nil {
		_ = resp.Body.Close()
	}
	require.ErrorContains(t, err, "redirect changed origin")
	require.Equal(t, 1, requests)
}

func TestProviderAndYouTubeErrorsStripSecretURLAndPreserveClassifications(t *testing.T) {
	const (
		secretPath  = "/bot123456:SECRET_TOKEN/send"
		secretQuery = "access_token=meta-secret-123"
		secretURL   = "https://graph.facebook.com" + secretPath + "?" + secretQuery
	)

	t.Run("DoRequest strips URL and preserves cancellation, timeout, and redirect refusal", func(t *testing.T) {
		original := httpClient
		t.Cleanup(func() { httpClient = original })

		httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, context.Canceled
		})}
		_, err := DoRequest(t.Context(), http.MethodGet, secretURL, nil, nil)
		require.ErrorIs(t, err, context.Canceled)
		require.NotContains(t, err.Error(), secretPath)
		require.NotContains(t, err.Error(), secretQuery)
		var uerr *url.Error
		require.False(t, errors.As(err, &uerr))

		httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, context.DeadlineExceeded
		})}
		_, err = DoRequest(t.Context(), http.MethodGet, secretURL, nil, nil)
		require.ErrorIs(t, err, context.DeadlineExceeded)
		var netErr net.Error
		require.ErrorAs(t, err, &netErr)
		require.True(t, netErr.Timeout())
		require.NotContains(t, err.Error(), secretPath)
		require.NotContains(t, err.Error(), secretQuery)

		httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, netguard.ErrCrossOriginRedirect
		})}
		_, err = DoRequest(t.Context(), http.MethodGet, secretURL, nil, nil)
		require.ErrorIs(t, err, netguard.ErrCrossOriginRedirect)
		require.NotContains(t, err.Error(), secretPath)
		require.NotContains(t, err.Error(), secretQuery)
	})

	t.Run("doYouTubeRequest strips URL and preserves typed refusal and timeout", func(t *testing.T) {
		original := httpClient
		t.Cleanup(func() { httpClient = original })

		httpClient = &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			return nil, context.DeadlineExceeded
		})}
		_, err := doYouTubeRequest(t.Context(), http.MethodGet, secretURL, nil, nil)
		require.ErrorIs(t, err, context.DeadlineExceeded)
		var netErr net.Error
		require.ErrorAs(t, err, &netErr)
		require.True(t, netErr.Timeout())
		require.NotContains(t, err.Error(), secretPath)
		require.NotContains(t, err.Error(), secretQuery)
		var uerr *url.Error
		require.False(t, errors.As(err, &uerr))
	})
}
