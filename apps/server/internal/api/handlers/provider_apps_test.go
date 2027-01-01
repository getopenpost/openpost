package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerapps"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type providerAppAdminTestServer struct {
	echo      *echo.Echo
	db        *bun.DB
	encryptor *crypto.TokenEncryptor
}

func newProviderAppAdminTestServer(t *testing.T, isAdmin bool, options ...ProviderAppHandlerOption) *providerAppAdminTestServer {
	return newProviderAppAdminTestServerWithAuthenticator(t, isAdmin, browserSessionTestAuthenticator(), options...)
}

func newProviderAppAdminTestServerWithAuthenticator(
	t *testing.T,
	isAdmin bool,
	authenticator middleware.Authenticator,
	options ...ProviderAppHandlerOption,
) *providerAppAdminTestServer {
	t.Helper()

	db := testdb.New(t)
	ctx := context.Background()
	_, err := db.NewInsert().Model(&models.User{
		ID:           "user-1",
		Email:        "user@example.com",
		PasswordHash: "hash",
		IsAdmin:      isAdmin,
		CreatedAt:    time.Now().UTC(),
	}).Exec(ctx)
	require.NoError(t, err)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	encryptor := crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef")
	NewProviderAppHandler(providerapps.NewService(db, encryptor), db, authenticator, options...).RegisterRoutes(api)
	return &providerAppAdminTestServer{echo: e, db: db, encryptor: encryptor}
}

func (s *providerAppAdminTestServer) requestJSON(t *testing.T, method, path string, body any) *httptest.ResponseRecorder {
	return s.requestJSONWithToken(t, method, path, body, "web-token")
}

func (s *providerAppAdminTestServer) requestJSONWithToken(t *testing.T, method, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()

	var payload bytes.Buffer
	if body != nil {
		require.NoError(t, json.NewEncoder(&payload).Encode(body))
	}
	req := httptest.NewRequestWithContext(t.Context(), method, path, &payload)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	s.echo.ServeHTTP(rec, req)
	return rec
}

func TestProviderAppAdminUpsertsEncryptedAppAndListsRedactedRows(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true)
	secret := "x-secret"
	resp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider":      " X ",
		"client_id":     " x-client ",
		"client_secret": secret,
		"redirect_uri":  " https://app.test/api/v1/accounts/x/callback ",
	})

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	require.NotContains(t, resp.Body.String(), secret)
	var saved SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &saved))
	require.False(t, saved.Existed)
	require.True(t, saved.RequiresRestart)
	require.Equal(t, "x", saved.App.Provider)
	require.Equal(t, "x-client", saved.App.ClientID)
	require.True(t, saved.App.SecretConfigured)

	var stored models.ProviderApp
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", saved.App.ID).Scan(context.Background()))
	require.NotEqual(t, []byte(secret), stored.ClientSecretEnc)
	decrypted, err := srv.encryptor.Decrypt(stored.ClientSecretEnc)
	require.NoError(t, err)
	require.Equal(t, secret, decrypted)

	listResp := srv.requestJSON(t, http.MethodGet, "/api/v1/admin/provider-apps", nil)
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	require.NotContains(t, listResp.Body.String(), secret)
	var list []ProviderAppResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &list))
	require.Len(t, list, 1)
	require.Equal(t, saved.App.ID, list[0].ID)
	require.True(t, list[0].SecretConfigured)
}

func TestProviderAppAdminInstagramConfigurationControlsLoginAfterReload(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true, WithProviderAppFrontendURL("https://app.test"))
	const path = "/api/v1/admin/provider-apps"
	const configID = "9876543210987654321"
	body := map[string]any{
		"provider": "instagram", "client_id": "meta-app", "client_secret": "app-secret",
		"config_id": " " + configID + " ",
	}
	save := func() {
		t.Helper()
		resp := srv.requestJSON(t, http.MethodPost, path, body)
		require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
		require.NotContains(t, resp.Body.String(), "app-secret")
	}
	login := func() url.Values {
		t.Helper()
		apps, err := providerapps.NewService(srv.db, srv.encryptor).ListActiveAppConfigs(t.Context())
		require.NoError(t, err)
		require.Len(t, apps, 1)
		require.Equal(t, "app-secret", apps[0].ClientSecret)
		adapters, _, err := platform.BuildAdapterRegistry(apps, platform.RegistryOptions{})
		require.NoError(t, err)
		require.Contains(t, adapters, "instagram")
		authURL, _ := adapters["instagram"].GenerateAuthURL("state")
		parsed, err := url.Parse(authURL)
		require.NoError(t, err)
		return parsed.Query()
	}
	save()
	list := srv.requestJSON(t, http.MethodGet, path, nil)
	require.Equal(t, http.StatusOK, list.Code)
	var rows []ProviderAppResponse
	require.NoError(t, json.Unmarshal(list.Body.Bytes(), &rows))
	require.Len(t, rows, 1)
	require.Equal(t, configID, rows[0].ConfigID)

	delete(body, "client_secret")
	delete(body, "config_id")
	save()
	require.Equal(t, configID, login().Get("config_id"))
	body["config_id"] = "1234567890123456789"
	save()
	require.Equal(t, "1234567890123456789", login().Get("config_id"))
	body["config_id"] = ""
	save()
	query := login()
	require.False(t, query.Has("config_id"))
	require.Contains(t, query.Get("scope"), "instagram_basic")
}

func TestProviderAppAdminStoresBotSecretsEncryptedAndReturnsOnlyPresence(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true, WithProviderAppFrontendURL("https://app.test"))
	clientSecret := "discord-client-secret"
	botToken := "discord-bot-token"
	resp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider": "discord", "connection_mode": "bot", "client_id": "discord-application-id",
		"client_secret": clientSecret, "bot_token": botToken,
	})

	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	require.NotContains(t, resp.Body.String(), clientSecret)
	require.NotContains(t, resp.Body.String(), botToken)
	var saved SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &saved))
	require.Equal(t, "bot", saved.App.ConnectionMode)
	require.True(t, saved.App.SecretConfigured)
	require.True(t, saved.App.BotTokenConfigured)
	require.False(t, saved.App.WebhookSecretConfigured)
	require.Equal(t, "https://app.test/api/v1/accounts/discord/callback", saved.App.RedirectURI)

	var stored models.ProviderApp
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", saved.App.ID).Scan(t.Context()))
	require.NotEqual(t, []byte(clientSecret), stored.ClientSecretEnc)
	require.NotEqual(t, []byte(botToken), stored.BotTokenEnc)
}

func TestProviderAppAdminUpdateCanPreserveExistingSecretAndDeactivate(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true)
	secret := "x-secret"
	createResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider":      "x",
		"client_id":     "x-client",
		"client_secret": secret,
	})
	require.Equal(t, http.StatusOK, createResp.Code, createResp.Body.String())
	var created SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(createResp.Body.Bytes(), &created))

	updateResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider":  "x",
		"client_id": "updated-client",
		"is_active": false,
	})
	require.Equal(t, http.StatusOK, updateResp.Code, updateResp.Body.String())
	var updated SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(updateResp.Body.Bytes(), &updated))
	require.True(t, updated.Existed)
	require.Equal(t, created.App.ID, updated.App.ID)
	require.False(t, updated.App.IsActive)

	var stored models.ProviderApp
	require.NoError(t, srv.db.NewSelect().Model(&stored).Where("id = ?", created.App.ID).Scan(context.Background()))
	require.Equal(t, "updated-client", stored.ClientID)
	require.False(t, stored.IsActive)
	decrypted, err := srv.encryptor.Decrypt(stored.ClientSecretEnc)
	require.NoError(t, err)
	require.Equal(t, secret, decrypted)
}

func TestProviderAppAdminAuthorization(t *testing.T) {
	t.Parallel()

	routes := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{name: "list", method: http.MethodGet, path: "/api/v1/admin/provider-apps"},
		{name: "save", method: http.MethodPost, path: "/api/v1/admin/provider-apps", body: map[string]any{"provider": "x", "client_id": "x-client"}},
		{name: "delete", method: http.MethodDelete, path: "/api/v1/admin/provider-apps/missing"},
	}

	t.Run("non-admin browser session", func(t *testing.T) {
		t.Parallel()

		srv := newProviderAppAdminTestServer(t, false)
		for _, route := range routes {
			resp := srv.requestJSON(t, route.method, route.path, route.body)
			require.Equal(t, http.StatusForbidden, resp.Code, route.name+": "+resp.Body.String())
			require.Contains(t, resp.Body.String(), "instance admin role required")
		}
	})

	t.Run("anonymous caller", func(t *testing.T) {
		t.Parallel()

		srv := newProviderAppAdminTestServer(t, true)
		for _, route := range routes {
			resp := srv.requestJSONWithToken(t, route.method, route.path, route.body, "")
			require.Equal(t, http.StatusUnauthorized, resp.Code, route.name+": "+resp.Body.String())
		}
	})

	t.Run("workspace-scoped credential", func(t *testing.T) {
		t.Parallel()

		srv := newProviderAppAdminTestServerWithAuthenticator(t, true, workspaceTestAuthenticator{
			"scoped-token": {
				UserID: "user-1", Email: "user@example.com", WorkspaceID: "ws-1", SessionID: "browser-session",
			},
		})
		for _, route := range routes {
			resp := srv.requestJSONWithToken(t, route.method, route.path, route.body, "scoped-token")
			require.Equal(t, http.StatusForbidden, resp.Code, route.name+": "+resp.Body.String())
			require.Contains(t, resp.Body.String(), "API tokens cannot.")
		}
	})

	t.Run("unscoped CLI bearer token", func(t *testing.T) {
		t.Parallel()

		srv := newProviderAppAdminTestServerWithAuthenticator(t, true, unboundCLIFullTestAuthenticator())
		for _, route := range routes {
			resp := srv.requestJSON(t, route.method, route.path, route.body)
			require.Equal(t, http.StatusForbidden, resp.Code, route.name+": "+resp.Body.String())
			require.Contains(t, resp.Body.String(), "API tokens cannot.")
		}
	})
}

func TestProviderAppAdminRejectsUnsupportedProvider(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true)
	for _, provider := range []string{"reddit", "bluesky"} {
		resp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
			"provider":  provider,
			"client_id": provider + "-client",
		})
		require.Equal(t, http.StatusBadRequest, resp.Code, resp.Body.String())
		require.Contains(t, resp.Body.String(), "unsupported provider app")
	}

	discordResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider": "discord", "connection_mode": "webhook",
	})
	require.Equal(t, http.StatusBadRequest, discordResp.Code, discordResp.Body.String())
	require.Contains(t, discordResp.Body.String(), "unsupported provider app")

	resp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider": "x", "client_id": "x-client", "instance_url": "https://example.social",
	})
	require.Equal(t, http.StatusBadRequest, resp.Code, resp.Body.String())
	require.Contains(t, resp.Body.String(), "instance_url is only supported for federated provider apps")

	for _, body := range []map[string]any{
		{"provider": "facebook", "client_id": "meta-app", "config_id": "1234"},
		{"provider": "instagram", "connection_mode": "instagram_login", "client_id": "ig-app", "client_secret": "secret", "redirect_uri": "https://app.test/callback", "config_id": "1234"},
	} {
		resp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", body)
		require.Equal(t, http.StatusBadRequest, resp.Code, resp.Body.String())
		require.Contains(t, resp.Body.String(), "config_id")
	}
}

func TestProviderAppAdminDeletionIsIdempotent(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true)
	createResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider":  "x",
		"client_id": "x-client",
	})
	require.Equal(t, http.StatusOK, createResp.Code, createResp.Body.String())
	var created SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(createResp.Body.Bytes(), &created))

	deleteResp := srv.requestJSON(t, http.MethodDelete, "/api/v1/admin/provider-apps/"+created.App.ID, nil)
	require.Equal(t, http.StatusOK, deleteResp.Code, deleteResp.Body.String())
	var deleted DeleteProviderAppResponse
	require.NoError(t, json.Unmarshal(deleteResp.Body.Bytes(), &deleted))
	require.True(t, deleted.RequiresRestart)

	listResp := srv.requestJSON(t, http.MethodGet, "/api/v1/admin/provider-apps", nil)
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	var list []ProviderAppResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &list))
	require.Empty(t, list)

	deleteResp = srv.requestJSON(t, http.MethodDelete, "/api/v1/admin/provider-apps/"+created.App.ID, nil)
	require.Equal(t, http.StatusOK, deleteResp.Code, deleteResp.Body.String())
}

func TestProviderAppAdminShowsEnvironmentAppsAsLockedAndRejectsOverrides(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true, WithEnvironmentProviderApps([]platform.AppConfig{{
		Provider: "instagram", ClientID: "environment-client", ClientSecret: "environment-secret",
		RedirectURI: "https://app.test/api/v1/accounts/instagram/callback", ConfigID: "9876543210",
	}}))
	listResp := srv.requestJSON(t, http.MethodGet, "/api/v1/admin/provider-apps", nil)
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	require.NotContains(t, listResp.Body.String(), "environment-secret")
	var list []ProviderAppResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &list))
	require.Len(t, list, 1)
	require.Equal(t, "environment", list[0].Source)
	require.Equal(t, "9876543210", list[0].ConfigID)
	require.False(t, list[0].Editable)
	require.True(t, list[0].SecretConfigured)

	saveResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider": "instagram", "client_id": "database-client", "client_secret": "database-secret",
	})
	require.Equal(t, http.StatusConflict, saveResp.Code, saveResp.Body.String())
	require.NotContains(t, saveResp.Body.String(), "database-secret")
}

func TestProviderAppAdminExposesShadowedDatabaseFallbackForDeletion(t *testing.T) {
	t.Parallel()

	srv := newProviderAppAdminTestServer(t, true, WithEnvironmentProviderApps([]platform.AppConfig{{
		Provider: "x", ClientID: "environment-client", ClientSecret: "environment-secret",
	}}))
	secret, err := srv.encryptor.Encrypt("database-secret")
	require.NoError(t, err)
	_, err = srv.db.NewInsert().Model(&models.ProviderApp{
		ID: "database-x", Provider: "x", ClientID: "database-client", ClientSecretEnc: secret,
		IsActive: true, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)

	listResp := srv.requestJSON(t, http.MethodGet, "/api/v1/admin/provider-apps", nil)
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	var list []ProviderAppResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &list))
	require.Len(t, list, 2)
	var fallback ProviderAppResponse
	for _, app := range list {
		if app.Source == "database" {
			fallback = app
		}
	}
	require.True(t, fallback.Shadowed)
	require.False(t, fallback.Editable)
	require.True(t, fallback.Deletable)

	deleteResp := srv.requestJSON(t, http.MethodDelete, "/api/v1/admin/provider-apps/"+fallback.ID, nil)
	require.Equal(t, http.StatusOK, deleteResp.Code, deleteResp.Body.String())
}

func TestProviderAppAdminExposesReadinessFingerprintsForApprovalReviewRoundTrip(t *testing.T) {
	t.Parallel()

	googleApp := platform.AppConfig{
		Provider:     "googlebusiness",
		ClientID:     "123456-google-client.apps.googleusercontent.com",
		ClientSecret: "google-secret-should-never-leak",
		RedirectURI:  "https://post.example.com/api/v1/accounts/googlebusiness/callback",
	}
	telegramApp := platform.AppConfig{
		Provider:      "telegram",
		BotToken:      "123456:telegram-secret",
		BotUsername:   "@openpost_bot",
		WebhookSecret: "telegram-webhook-secret",
	}
	expectedGoogleFP, err := providerreadiness.AppFingerprint(googleApp)
	require.NoError(t, err)
	expectedTelegramFP, err := providerreadiness.AppFingerprint(telegramApp)
	require.NoError(t, err)

	db := testdb.New(t)
	_, err = db.NewInsert().Model(&models.User{
		ID: "user-1", Email: "admin@example.com", PasswordHash: "hash",
		IsAdmin: true, CreatedAt: time.Now().UTC(),
	}).Exec(t.Context())
	require.NoError(t, err)

	envApps := []platform.AppConfig{googleApp, telegramApp}
	catalog, err := providerreadiness.NewConfigurationCatalog(
		providerreadiness.OperatorRuntimeApps(envApps, providerreadiness.ProviderEnvironmentDevelopment),
	)
	require.NoError(t, err)
	readiness := providerreadiness.NewService(
		providerreadiness.NewRepository(db),
		providerreadiness.ServiceOptions{
			Configurations: catalog,
			DefaultControl: providerreadiness.RuntimeControlStateEnabled,
		},
	)

	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	encryptor := crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef")
	authenticator := browserSessionTestAuthenticator()
	NewProviderAppHandler(
		providerapps.NewService(db, encryptor),
		db,
		authenticator,
		WithEnvironmentProviderApps(envApps),
		WithProviderAppFrontendURL("https://post.example.com"),
		WithProviderAppEnvironment(readiness.ProviderEnvironment()),
	).RegisterRoutes(api)
	NewProviderReadinessAdminHandler(db, authenticator, readiness).RegisterRoutes(api)
	srv := &providerAppAdminTestServer{echo: e, db: db, encryptor: encryptor}

	// Database-backed federated Mastodon app also exposes app_fingerprint and instance_fingerprint.
	saveResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-apps", map[string]any{
		"provider":      "mastodon",
		"client_id":     "mastodon-client",
		"client_secret": "mastodon-secret",
		"instance_url":  "https://mastodon.example/",
	})
	require.Equal(t, http.StatusOK, saveResp.Code, saveResp.Body.String())
	var saved SaveProviderAppResponse
	require.NoError(t, json.Unmarshal(saveResp.Body.Bytes(), &saved))
	expectedMastodonFP, err := providerreadiness.AppFingerprint(platform.AppConfig{
		Provider:    "mastodon",
		ClientID:    "mastodon-client",
		RedirectURI: "urn:ietf:wg:oauth:2.0:oob",
		InstanceURL: "https://mastodon.example",
	})
	require.NoError(t, err)
	expectedMastodonInstanceFP, err := providerreadiness.InstanceFingerprint("https://mastodon.example")
	require.NoError(t, err)
	require.Equal(t, expectedMastodonFP, saved.App.AppFingerprint)
	require.Equal(t, expectedMastodonInstanceFP, saved.App.InstanceFingerprint)
	require.Equal(t, string(providerreadiness.ProviderEnvironmentDevelopment), saved.App.ProviderEnvironment)

	// Listing exposes matching readiness metadata for environment and database apps without leaking secrets.
	listResp := srv.requestJSON(t, http.MethodGet, "/api/v1/admin/provider-apps", nil)
	require.Equal(t, http.StatusOK, listResp.Code, listResp.Body.String())
	require.NotContains(t, listResp.Body.String(), "google-secret-should-never-leak")
	require.NotContains(t, listResp.Body.String(), "telegram-secret")
	var list []ProviderAppResponse
	require.NoError(t, json.Unmarshal(listResp.Body.Bytes(), &list))
	byProvider := make(map[string]ProviderAppResponse, len(list))
	for _, app := range list {
		byProvider[app.Provider] = app
	}
	require.Equal(t, expectedGoogleFP, byProvider["googlebusiness"].AppFingerprint)
	require.Empty(t, byProvider["googlebusiness"].InstanceFingerprint)
	require.Equal(t, "development", byProvider["googlebusiness"].ProviderEnvironment)
	require.Equal(t, expectedTelegramFP, byProvider["telegram"].AppFingerprint)
	require.Equal(t, "development", byProvider["telegram"].ProviderEnvironment)
	require.Equal(t, expectedMastodonFP, byProvider["mastodon"].AppFingerprint)
	require.Equal(t, expectedMastodonInstanceFP, byProvider["mastodon"].InstanceFingerprint)

	// Before approval review, self-hosted Google Business connection is blocked by missing approval.
	before := readiness.DecideConnection(t.Context(), "googlebusiness", "", providerreadiness.ExecutionIntentProduction)
	require.False(t, before.Connectable)
	require.Equal(t, providerreadiness.EffectiveStateApprovalRequired, before.State)

	// Submitting the exact values returned by GET /api/v1/admin/provider-apps lifts the connection gate.
	now := time.Now().UTC().Truncate(time.Second)
	reviewResp := srv.requestJSON(t, http.MethodPost, "/api/v1/admin/provider-readiness/approval-reviews", map[string]any{
		"provider":             byProvider["googlebusiness"].Provider,
		"app_fingerprint":      byProvider["googlebusiness"].AppFingerprint,
		"provider_environment": byProvider["googlebusiness"].ProviderEnvironment,
		"state":                "approved",
		"tier":                 "standard",
		"source_url":           "https://developers.google.com/my-business/content/prereqs",
		"reviewed_at":          now.Add(-time.Minute),
		"expires_at":           now.Add(24 * time.Hour),
	})
	require.Equal(t, http.StatusOK, reviewResp.Code, reviewResp.Body.String())

	after := readiness.DecideConnection(t.Context(), "googlebusiness", "", providerreadiness.ExecutionIntentProduction)
	require.True(t, after.Connectable)
	require.Equal(t, providerreadiness.EffectiveStateHealthy, after.State)
}
