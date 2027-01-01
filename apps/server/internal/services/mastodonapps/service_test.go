package mastodonapps

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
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

func TestSharedRegistrationKeepsItsProviderAndBlockAcrossSpellings(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	registrations := 0
	service := NewService(db, crypto.NewTokenEncryptor("test-key"), Options{
		HTTPClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
			registrations++
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"client_id":"shared","client_secret":"secret"}`))}, nil
		})},
		Validator: func(context.Context, *url.URL) error { return nil },
	})
	registry := platform.NewRegistry(nil, service)
	const origin = "https://social.example"
	_, canonical, err := registry.ConnectInstance(ctx, "mastodon", origin+":443/")
	require.NoError(t, err)
	require.Equal(t, origin, canonical)
	// Older installations stored the explicit default port.
	_, err = db.NewUpdate().Model((*models.MastodonInstance)(nil)).Set("instance_url = ?", origin+":443").Where("instance_url = ?", origin).Exec(ctx)
	require.NoError(t, err)
	adapter, canonical, err := registry.ConnectInstance(ctx, "pixelfed", origin)
	require.NoError(t, err)
	require.IsType(t, &platform.PixelfedAdapter{}, adapter)
	require.Equal(t, origin, canonical)
	require.Equal(t, 1, registrations)
	var row models.MastodonInstance
	require.NoError(t, db.NewSelect().Model(&row).Where("instance_url = ?", origin+":443").Scan(ctx))
	require.Equal(t, "mastodon", row.Provider)

	service.redirectURI = "https://app.example/callback"
	_, _, err = registry.ConnectInstance(ctx, "pixelfed", origin)
	require.NoError(t, err)
	require.Equal(t, 2, registrations)
	require.NoError(t, db.NewSelect().Model(&row).WherePK().Scan(ctx))
	require.Equal(t, "mastodon", row.Provider)
	_, err = db.NewUpdate().Model(&row).Set("blocked_at = now()").WherePK().Exec(ctx)
	require.NoError(t, err)
	service.redirectURI = "https://other.example/callback"
	_, _, err = registry.ConnectInstance(ctx, "mastodon", origin)
	require.ErrorContains(t, err, "blocked")
	require.Equal(t, 2, registrations)
}
