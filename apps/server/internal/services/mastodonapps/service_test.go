package mastodonapps

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/services/crypto"
	"github.com/stretchr/testify/require"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func TestRegisterAppRejectsOversizedResponse(t *testing.T) {
	t.Parallel()

	oversized := `{"client_id":"cid","client_secret":"csec","padding":"` + strings.Repeat("a", 256*1024) + `"}`
	service := NewService(nil, crypto.NewTokenEncryptor("test-key"), Options{
		HTTPClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}},
				Body:       io.NopCloser(strings.NewReader(oversized)),
				Request:    req,
			}, nil
		})},
		Validator: func(context.Context, *url.URL) error { return nil },
	})

	_, err := service.registerApp(t.Context(), "https://social.example")
	require.Error(t, err, "registerApp must reject responses exceeding the size limit")
}

func TestRegisterAppAcceptsValidBoundedResponse(t *testing.T) {
	t.Parallel()

	service := NewService(nil, crypto.NewTokenEncryptor("test-key"), Options{
		HTTPClient: &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": {"application/json"}},
				Body:       io.NopCloser(strings.NewReader(`{"client_id":"cid","client_secret":"csec"}`)),
				Request:    req,
			}, nil
		})},
		Validator: func(context.Context, *url.URL) error { return nil },
	})

	app, err := service.registerApp(t.Context(), "https://social.example")
	require.NoError(t, err)
	require.Equal(t, "cid", app.ClientID)
	require.Equal(t, "csec", app.ClientSecret)
}

func TestRegisterAppRefusesRedirect(t *testing.T) {
	t.Parallel()

	service := NewService(nil, crypto.NewTokenEncryptor("test-key"), Options{
		Validator: func(context.Context, *url.URL) error { return nil },
	})
	client := service.client()
	var followed bool
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "1.1.1.1" {
			followed = true
			return &http.Response{
				StatusCode: http.StatusOK,
				Body:       io.NopCloser(strings.NewReader(`{"client_id":"cid","client_secret":"csec"}`)),
				Request:    req,
			}, nil
		}
		return &http.Response{
			StatusCode: http.StatusTemporaryRedirect,
			Header:     http.Header{"Location": {"https://1.1.1.1/api/v1/apps"}},
			Body:       http.NoBody,
			Request:    req,
		}, nil
	})
	service.httpClient = client

	_, err := service.registerApp(t.Context(), "https://8.8.8.8")
	require.Error(t, err)
	require.ErrorContains(t, err, "redirects")
	require.ErrorContains(t, err, "use the final address")
	require.False(t, followed, "registerApp must not follow POST redirects")
}
