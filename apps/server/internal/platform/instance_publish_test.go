package platform_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync/atomic"
	"testing"

	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mastodonapps"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestCompatibleConnectKeepsMastodonPublishing(t *testing.T) {
	ctx := t.Context()
	db := testdb.New(t)
	enc := crypto.NewTokenEncryptor("test-secret-key")
	worker := platform.NewRegistry(nil, mastodonapps.NewService(db, enc, mastodonapps.Options{}))
	var registrations, posts atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/apps":
			registrations.Add(1)
			_, _ = w.Write([]byte(`{"client_id":"shared","client_secret":"secret"}`))
		case "/api/v1/statuses":
			if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer original-token" || r.FormValue("status") != "Hello" {
				http.Error(w, "unexpected post", http.StatusBadRequest)
				return
			}
			posts.Add(1)
			_, _ = w.Write([]byte(`{"id":"posted"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	platform.ReplaceHTTPClientForTest(t, server.Client())
	web := platform.NewRegistry(nil, mastodonapps.NewService(db, enc, mastodonapps.Options{
		HTTPClient: server.Client(), Validator: func(context.Context, *url.URL) error { return nil },
	}))
	account := models.SocialAccount{Platform: "mastodon", InstanceURL: server.URL}
	require.Nil(t, worker.ForAccount(ctx, db, account))
	_, _, err := web.ConnectInstance(ctx, "mastodon", server.URL)
	require.NoError(t, err)
	other, _, err := web.ConnectInstance(ctx, "pixelfed", server.URL)
	require.NoError(t, err)
	require.IsType(t, &platform.PixelfedAdapter{}, other)
	adapter := worker.ForAccount(ctx, db, account)
	require.IsType(t, &platform.MastodonAdapter{}, adapter)
	result, err := adapter.Publish(ctx, "original-token", "original-account", &platform.PublishRequest{Content: "Hello"})
	require.NoError(t, err)
	require.Equal(t, "posted", result.ExternalID)
	require.Equal(t, int32(1), posts.Load())
	require.Equal(t, int32(1), registrations.Load())
}
