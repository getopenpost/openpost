package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/telemetry"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

const zernioSecret = "temporary-secret-for-redaction"

type zernioStub struct {
	calls       int
	profilesErr error
	startErr    error
	completeErr error
	fail        bool
	pending     bool
	redirect    string
	profileID   string
	platform    string
}

var zernioIdentity = zernio.Identity{UserID: "remote", WorkspaceID: "team"}

func (s *zernioStub) Profiles(_ context.Context, key string) (zernio.Identity, []zernio.Profile, error) {
	s.calls++
	if s.profilesErr != nil {
		return zernio.Identity{}, nil, s.profilesErr
	}
	if s.fail {
		return zernio.Identity{}, nil, errors.New("upstream error with " + key)
	}
	if key != zernioSecret {
		return zernio.Identity{}, nil, zernio.ErrUnauthorized
	}
	return zernioIdentity, []zernio.Profile{{ID: "profile", Name: "Orchard"}}, nil
}
func (s *zernioStub) CreateProfile(_ context.Context, _, name, external string) (zernio.Profile, error) {
	return zernio.Profile{ID: "created", Name: name, ExternalID: external}, nil
}
func (s *zernioStub) StartConnection(_ context.Context, key string, i zernio.ConnectionInput) (zernio.Connection, error) {
	if key != zernioSecret {
		return zernio.Connection{}, zernio.ErrUnauthorized
	}
	if s.startErr != nil {
		return zernio.Connection{}, s.startErr
	}
	s.redirect, s.platform, s.profileID = i.RedirectURL, i.Platform, i.ProfileID
	if i.Platform == "telegram" {
		return zernio.Connection{ID: "remote-flow", Platform: i.Platform, ProfileID: i.ProfileID,
			Status: "awaiting_authorization", ExpiresAt: time.Now().Add(time.Minute),
			AccessCode: &zernio.TelegramAccessCode{Code: "ZRN-ABC123", BotUsername: "LateScheduleBot"}}, nil
	}
	return zernio.Connection{ID: "remote-flow", Platform: i.Platform, ProfileID: i.ProfileID, Status: "awaiting_authorization", AuthURL: "https://www.instagram.com/oauth/authorize?state=provider"}, nil
}
func (s *zernioStub) GetConnection(context.Context, string, string) (zernio.Connection, error) {
	if s.completeErr != nil {
		return zernio.Connection{}, s.completeErr
	}
	if s.pending {
		return zernio.Connection{ID: "remote-flow", Platform: s.platform, ProfileID: s.profileID, Status: "awaiting_authorization"}, nil
	}
	return zernio.Connection{ID: "remote-flow", Platform: s.platform, ProfileID: s.profileID, Status: "connected", AccountIDs: []string{"z-" + s.platform}}, nil
}
func (s *zernioStub) ConnectedAccounts(_ context.Context, _ string, c zernio.Connection) (zernio.Identity, []zernio.Destination, error) {
	return zernioIdentity, []zernio.Destination{{ID: c.AccountIDs[0], Platform: c.Platform, PlatformUserID: "ig", ProfileID: c.ProfileID, Username: "ada"}}, nil
}
func (s *zernioStub) state(t *testing.T) string {
	t.Helper()
	u, err := url.Parse(s.redirect)
	require.NoError(t, err)
	require.Equal(t, "https://openpost.test/accounts", u.Scheme+"://"+u.Host+u.Path)
	return u.Query().Get("zernio_state")
}
func (s *zernioStub) signIn(t *testing.T, e *echo.Echo, network string) string {
	t.Helper()
	started := publicationApplicationRequest(t.Context(), t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": network})
	require.Equal(t, 200, started.Code, started.Body.String())
	var state string
	if network == "telegram" {
		var launch ZernioConnectOutputBody
		require.NoError(t, json.Unmarshal(started.Body.Bytes(), &launch))
		require.NotNil(t, launch.Telegram)
		state = launch.Telegram.State
	} else {
		state = s.state(t)
	}
	confirmed := publicationApplicationRequest(t.Context(), t, e, http.MethodPost, "/api/v1/accounts/zernio/complete", map[string]string{"state": state})
	require.Equal(t, 200, confirmed.Code, confirmed.Body.String())
	var body AccountConnectionResponse
	require.NoError(t, json.Unmarshal(confirmed.Body.Bytes(), &body))
	require.Equal(t, "ws-1", body.WorkspaceID)
	require.NotEmpty(t, body.AccountID)
	require.Equal(t, []string{body.AccountID}, body.AccountIDs)
	return body.AccountID
}
func setupSignIn(t *testing.T, e *echo.Echo, networks []string) {
	t.Helper()
	r := publicationApplicationRequest(t.Context(), t, e, http.MethodPut, "/api/v1/accounts/zernio", map[string]any{"workspace_id": "ws-1", "api_key": zernioSecret, "platforms": networks})
	require.Equal(t, 204, r.Code, r.Body.String())
}
func TestZernioSignInRateLimit(t *testing.T) {
	t.Parallel()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	oauth.registerZernio(api, remote)
	setupSignIn(t, e, []string{"instagram"})
	start := func() *httptest.ResponseRecorder {
		return publicationApplicationRequest(t.Context(), t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": "instagram"})
	}
	remote.startErr = &platform.HTTPError{StatusCode: 429, RetryAfter: 1500 * time.Millisecond, Code: zernioSecret}
	limited := start()
	require.Equal(t, http.StatusTooManyRequests, limited.Code, limited.Body.String())
	require.Equal(t, "2", limited.Header().Get("Retry-After"))
	require.NotContains(t, limited.Body.String(), zernioSecret)
	remote.startErr = &platform.HTTPError{StatusCode: 429}
	limited = start()
	require.Equal(t, http.StatusTooManyRequests, limited.Code)
	require.Empty(t, limited.Header().Get("Retry-After"))
	remote.startErr = &platform.HTTPError{StatusCode: 503, RetryAfter: time.Minute}
	require.Equal(t, http.StatusFailedDependency, start().Code)
	remote.startErr = nil
	require.Equal(t, http.StatusOK, start().Code, "a rate limit must not revoke the key")
	remote.completeErr = &platform.HTTPError{StatusCode: 429, RetryAfter: time.Minute}
	limited = publicationApplicationRequest(t.Context(), t, e, http.MethodPost, "/api/v1/accounts/zernio/complete", map[string]string{"state": remote.state(t)})
	require.Equal(t, http.StatusTooManyRequests, limited.Code)
	require.Equal(t, "60", limited.Header().Get("Retry-After"))
}

func TestZernioWorkspaceRoutes(t *testing.T) {
	ctx, db := t.Context(), testdb.New(t)
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "admin@example.test"},
		&models.Organization{ID: "org", Name: "Org"},
		&models.Workspace{ID: "ws-1", OrganizationID: "org", Name: "Workspace"},
		&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleEditor},
		&models.SocialAccount{ID: "native", WorkspaceID: "ws-1", Slug: "instagram-ada", Platform: "instagram", AccountID: "ig", OAuthGrantID: "native-grant", AccessTokenEnc: []byte{}, IsActive: true},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	auth := workspaceTestAuthenticator{
		"web-token":             {UserID: "user-1", SessionID: "browser-session"},
		"other-workspace-token": {UserID: "user-1", WorkspaceID: "ws-2", TokenID: "scoped"},
		"api-token":             {UserID: "user-1", TokenID: "unscoped"},
	}
	h := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, auth, false, "https://openpost.test")
	remote := &zernioStub{}
	h.registerZernio(api, remote)
	h.ListProviders(api)
	request := func(token, path, body string, status int) string {
		t.Helper()
		method := http.MethodPost
		switch {
		case path == "":
			method = http.MethodPut
		case body == "GET":
			method = http.MethodGet
			body = ""
		case body == "":
			method = http.MethodDelete
		}
		req := httptest.NewRequestWithContext(ctx, method, "/api/v1/accounts/zernio"+path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		require.NotContains(t, rec.Body.String(), zernioSecret)
		require.Equal(t, status, rec.Code, rec.Body.String())
		return rec.Body.String()
	}
	const token = "web-token"

	const profiles = `{"workspace_id":"ws-1","api_key":"` + zernioSecret + `"}`
	const settings = `{"workspace_id":"ws-1","api_key":"` + zernioSecret + `","profile_id":"profile","platforms":["instagram","whatsapp"]}`
	const connect = `{"workspace_id":"ws-1","platform":"instagram"}`
	request(token, "/profiles", profiles, 403)
	request(token, "", settings, 403)
	request(token, "?workspace_id=ws-1", "GET", 403)
	request(token, "/connect", connect, 403)
	request(token, "?workspace_id=ws-1", "", 403)
	_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'ws-1'")
	require.NoError(t, err)
	var initial ZernioSettings
	require.NoError(t, json.Unmarshal([]byte(request(token, "?workspace_id=ws-1", "GET", 200)), &initial))
	require.Equal(t, []string{}, initial.EnabledPlatforms)
	require.Contains(t, initial.Platforms, "instagram")
	request("api-token", "/profiles", profiles, 403)
	request("other-workspace-token", "/profiles", profiles, 403)
	request(token, "/profiles", profiles[:len(profiles)-1], 400)
	request(token, "/profiles", `{"workspace_id":"ws-1","api_key":["`+zernioSecret+`"]}`, 422)
	require.Zero(t, remote.calls)
	remote.fail = true
	request(token, "/profiles", profiles, 502)
	remote.fail = false
	response := request(token, "/profiles", profiles, 200)
	require.Contains(t, response, "Orchard")
	require.NotContains(t, response, "account_id")
	request(token, "", settings, 204)
	_, err = db.ExecContext(ctx, "UPDATE workspace_members SET role = 'editor' WHERE workspace_id='ws-1'")
	require.NoError(t, err)
	request(token, "/profiles", profiles, 403)
	request(token, "", settings, 403)
	request(token, "/connect", strings.Replace(connect, "instagram", "facebook", 1), 403)
	request("api-token", "/connect", connect, 403)
	request(token, "/connect", `{"workspace_id":"ws-1","platform":"instagram","api_key":"`+zernioSecret+`"}`, 422)
	result := request(token, "/connect", connect, 200)
	require.Contains(t, result, "auth_url")
	require.NotContains(t, result, "profile")
	state := remote.state(t)
	request(token, "/complete", `{"state":"`+state+`","account_ids":["native"]}`, 422)
	completed := request(token, "/complete", `{"state":"`+state+`"}`, 200)
	var account AccountConnectionResponse
	require.NoError(t, json.Unmarshal([]byte(completed), &account))
	require.NotEmpty(t, account.AccountID)
	require.NotEqual(t, "native", account.AccountID)
	require.NotContains(t, completed, "z-instagram")
	request(token, "/complete", `{"state":"`+state+`"}`, 400)
	request(token, "?workspace_id=ws-1", "", 403)
	_, err = db.ExecContext(ctx, "UPDATE workspace_members SET role = 'admin' WHERE workspace_id='ws-1'")
	require.NoError(t, err)
	require.Empty(t, request(token, "?workspace_id=ws-1", "", 204))
	request(token, "/connect", connect, 403)
	var active []models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&active).Where("is_active").Scan(ctx))
	require.Len(t, active, 1)
	require.Equal(t, "native-grant", active[0].OAuthGrantID)
}

func TestZernioSchedulesPrivateImageWithoutMeta(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServer(t)
	db := srv.db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	oauth.registerZernio(api, remote)
	oauth.DisconnectAccount(api)
	handler := NewPublicationHandler(db, testAuthenticator{}, nil)
	handler.SetTextCardStorage(mediastore.NewLocalStorage(t.TempDir(), ""))
	handler.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	handler.RegisterRoutes(api)
	setupSignIn(t, e, []string{"instagram"})
	id := remote.signIn(t, e, "instagram")
	_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role = 'editor' WHERE workspace_id = 'ws-1' AND user_id = 'user-1'")
	require.NoError(t, err)
	for _, path := range []string{"/api/v1/accounts/" + id, "/api/v1/accounts/zernio?workspace_id=ws-1"} {
		denied := publicationApplicationRequest(ctx, t, e, http.MethodDelete, path, nil)
		require.Equal(t, http.StatusForbidden, denied.Code, denied.Body.String())
	}
	_, err = db.NewInsert().Model(&models.MediaAttachment{
		ID: "private", WorkspaceID: "ws-1", FilePath: "private.png", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, ProcessingStatus: "ready",
	}).Exec(ctx)
	require.NoError(t, err)
	draft := func(profile string) PublicationResponse {
		created := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
			"workspace_id": "ws-1", "content_profile": models.ContentProfileImagePost,
			"scheduled_at": time.Now().UTC().Add(time.Hour), "source_text": "A photo", "title": "Orchard",
			"segments":   []map[string]any{{"body": "A photo", "media": []map[string]any{{"media_id": "private", "alt_text": "A fruit tree"}}}},
			"renditions": []map[string]any{{"social_account_id": id, "output_profile": profile}},
		})
		require.Equal(t, http.StatusOK, created.Code, created.Body.String())
		var publication PublicationResponse
		require.NoError(t, json.Unmarshal(created.Body.Bytes(), &publication))
		return publication
	}
	schedule := func(p PublicationResponse) *httptest.ResponseRecorder {
		return publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+p.ID+"/schedule", map[string]any{"expected_revision": p.Revision})
	}
	publication := draft("instagram.feed")
	require.Len(t, publication.Renditions, 1)
	require.Equal(t, "instagram.feed", publication.Renditions[0].OutputProfile)
	require.NotContains(t, publication.Renditions[0].Settings, "text_card")
	scheduled := schedule(publication)
	require.Equal(t, http.StatusOK, scheduled.Code, scheduled.Body.String())
	require.Equal(t, 1, remote.calls, "scheduling must not contact Zernio")
	story := schedule(draft("instagram.story"))
	require.Equal(t, http.StatusOK, story.Code, story.Body.String())
	unsupported := schedule(draft("instagram.reel"))
	require.GreaterOrEqual(t, unsupported.Code, 400, unsupported.Body.String())
	require.Less(t, unsupported.Code, 500, unsupported.Body.String())
	_, err = db.ExecContext(ctx, "UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'ws-1' AND user_id = 'user-1'")
	require.NoError(t, err)
	started := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": "instagram"})
	require.Equal(t, 200, started.Code)
	disconnected := publicationApplicationRequest(ctx, t, e, http.MethodDelete, "/api/v1/accounts/"+id, nil)
	require.Equal(t, http.StatusNoContent, disconnected.Code, disconnected.Body.String())
	stale := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/complete", map[string]string{"state": remote.state(t)})
	require.Equal(t, http.StatusBadRequest, stale.Code, stale.Body.String())
	configured, err := publishingconnections.Configured(ctx, db, "ws-1")
	require.NoError(t, err)
	require.True(t, configured)
}

func TestServerZernioKeyRequiresWorkspaceAdminAndMatchingWorkspace(t *testing.T) {
	ctx := t.Context()
	srv := newMCPTestServer(t)
	_, err := srv.db.ExecContext(ctx, "UPDATE workspace_members SET role='editor' WHERE workspace_id='ws-1'; UPDATE workspace_members SET role='admin' WHERE workspace_id='ws-2'")
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(srv.db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	h.zernio = config.ZernioKey{WorkspaceID: "ws-1", APIKey: zernioSecret}
	h.ListProviders(api)
	h.registerZernio(api, &zernioStub{})
	h.RegisterSlack(api)
	rejected := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/slack/channel", map[string]string{"workspace_id": "ws-1", "bot_token": "xoxb-fake", "channel_id": "C1234567"})
	require.Equal(t, 403, rejected.Code)
	require.NotContains(t, rejected.Body.String(), "xoxb-fake")
	hidden := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts/providers?workspace_id=ws-1", nil)
	require.Equal(t, 200, hidden.Code)
	require.NotContains(t, hidden.Body.String(), "zernio_")
	denied := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/profiles", map[string]string{"workspace_id": "ws-1"})
	require.Equal(t, 403, denied.Code)
	_, err = srv.db.ExecContext(ctx, "UPDATE workspace_members SET role='admin' WHERE workspace_id='ws-1'")
	require.NoError(t, err)
	for _, id := range []string{"ws-1", "ws-2"} {
		response := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts/providers?workspace_id="+id, nil)
		require.Equal(t, 200, response.Code)
		require.NotContains(t, response.Body.String(), zernioSecret)
		var providers []ProviderInfo
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &providers))
		var names []string
		for _, p := range providers {
			if p.ZernioServerKey {
				names = append(names, p.Platform)
			}
		}
		if id == "ws-1" {
			require.ElementsMatch(t, []string{"instagram", "facebook", "linkedin", "x", "threads", "bluesky", "tiktok", "youtube", "telegram", "discord", "googlebusiness", "pinterest"}, names)
		} else {
			require.Empty(t, names)
		}
		discovered := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/profiles", map[string]string{"workspace_id": id})
		require.NotContains(t, discovered.Body.String(), zernioSecret)
		if id == "ws-1" {
			require.Equal(t, 200, discovered.Code)
		} else {
			require.Equal(t, 400, discovered.Code)
		}
	}
}

func TestHostedWorkspacesCannotManageZernioKeys(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServer(t)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(srv.db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	h.ListProviders(api)
	h.DisconnectAccount(api)
	h.registerZernio(api, remote)
	setupSignIn(t, e, []string{"linkedin"})
	id := remote.signIn(t, e, "linkedin")

	// The same workspace, key and account, now served by Hosted.
	h.zernio = config.ZernioKey{Hosted: true, InstanceAPIKey: "operator-key", InstancePlatforms: []string{"instagram"}}
	e = echo.New()
	api = humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h.ListProviders(api)
	h.DisconnectAccount(api)
	h.registerZernio(api, remote)

	var providers []ProviderInfo
	response := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts/providers?workspace_id=ws-1", nil)
	require.Equal(t, 200, response.Code)
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), &providers))
	var offered []string
	for _, p := range providers {
		require.False(t, p.ZernioManage || p.ZernioConfigured || p.ZernioServerKey, p.Platform)
		if p.ZernioAvailable {
			offered = append(offered, p.Platform)
		}
	}
	require.Equal(t, []string{"instagram"}, offered)

	calls := remote.calls
	for _, request := range []struct {
		method, path string
		body         any
	}{
		{http.MethodPost, "/profiles", map[string]any{"workspace_id": "ws-1", "api_key": zernioSecret}},
		{http.MethodPut, "", map[string]any{"workspace_id": "ws-1", "api_key": zernioSecret, "platforms": []string{"linkedin"}}},
		{http.MethodPost, "/connect", map[string]any{"workspace_id": "ws-1", "platform": "linkedin"}},
	} {
		denied := publicationApplicationRequest(ctx, t, e, request.method, "/api/v1/accounts/zernio"+request.path, request.body)
		require.Equal(t, http.StatusForbidden, denied.Code, denied.Body.String())
	}
	require.Equal(t, calls, remote.calls)

	disconnected := publicationApplicationRequest(ctx, t, e, http.MethodDelete, "/api/v1/accounts/"+id, nil)
	require.Equal(t, http.StatusNoContent, disconnected.Code, disconnected.Body.String())
}

func TestZernioManagedTelegram(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	h.zernio = config.ZernioKey{InstanceAPIKey: zernioSecret, InstancePlatforms: []string{"telegram"}}
	remote := &zernioStub{pending: true}
	recorder := &telemetry.MemoryRecorder{}
	h.SetTelemetry(recorder)
	h.registerZernio(api, remote)
	started := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": "telegram"})
	require.Equal(t, http.StatusOK, started.Code, started.Body.String())
	require.Equal(t, "no-store", started.Header().Get("Cache-Control"))
	require.Empty(t, remote.redirect)
	var launch ZernioConnectOutputBody
	require.NoError(t, json.Unmarshal(started.Body.Bytes(), &launch))
	require.Empty(t, launch.AuthURL)
	require.NotNil(t, launch.Telegram)
	require.Equal(t, "ZRN-ABC123", launch.Telegram.Code)
	require.Equal(t, "LateScheduleBot", launch.Telegram.BotUsername)
	var challenge models.AuthChallenge
	require.NoError(t, db.NewSelect().Model(&challenge).Where("type = 'zernio_connect'").Scan(ctx))
	require.NotContains(t, challenge.Payload, launch.Telegram.Code)
	require.NotContains(t, challenge.Payload, launch.Telegram.State)
	require.WithinDuration(t, time.Now().Add(time.Minute), challenge.ExpiresAt, 5*time.Second)
	complete := func() *httptest.ResponseRecorder {
		return publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/complete", map[string]string{"state": launch.Telegram.State})
	}
	pending := complete()
	require.Equal(t, http.StatusConflict, pending.Code)
	require.Contains(t, pending.Body.String(), "zernio_pending")
	require.Empty(t, recorder.Events, "a sign-in still waiting for the person is not a failure")
	remote.pending = false
	confirmed := complete()
	require.Equal(t, http.StatusOK, confirmed.Code, confirmed.Body.String())
	require.NotContains(t, confirmed.Body.String(), launch.Telegram.Code)
	require.Equal(t, http.StatusBadRequest, complete().Code)
	require.Len(t, recorder.Events, 1, "a repeated confirmation is neither a second connection nor a failure")
	require.Equal(t, telemetry.EventDestinationConnected, recorder.Events[0].Name)
	require.Equal(t, "ws-1", recorder.Events[0].WorkspaceID)
	require.Equal(t, map[string]any{"platform": "telegram", "account_count": 1, "first_connection": true}, recorder.Events[0].Properties)

	refused := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": "linkedin"})
	require.Equal(t, http.StatusForbidden, refused.Code, refused.Body.String())
	require.Len(t, recorder.Events, 2)
	require.Equal(t, telemetry.EventDestinationConnectionFailed, recorder.Events[1].Name)
	require.Equal(t, map[string]any{"platform": "linkedin", "reason": "provider_unavailable"}, recorder.Events[1].Properties)
}

func TestZernioOneKeySchedulesAcrossNetworks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	networks := zernio.ConnectionPlatforms()
	oauth.registerZernio(api, remote)
	h := NewPublicationHandler(db, testAuthenticator{}, nil)
	h.ConnectionCapabilities = func(_ context.Context, account models.SocialAccount, input platform.AccountCapabilityInput) (platform.AccountCapabilityResult, error) {
		require.Equal(t, "tiktok", account.Platform)
		require.Contains(t, []string{"tiktok.video", "tiktok.photo"}, input.OutputProfile)
		return platform.AccountCapabilityResult{SettingOptions: map[string][]string{"privacy_level": {"SELF_ONLY"}}}, nil
	}
	h.SetTextCardStorage(mediastore.NewLocalStorage(t.TempDir(), ""))
	h.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	h.RegisterRoutes(api)
	setupSignIn(t, e, networks)
	var err error
	for _, item := range []*models.MediaAttachment{
		{ID: "photo", WorkspaceID: "ws-1", FilePath: "test.png", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, ProcessingStatus: "ready"},
		{ID: "video", FileHash: "video-hash", WorkspaceID: "ws-1", FilePath: "test.mp4", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, ProcessingStatus: "ready"},
	} {
		_, err = db.NewInsert().Model(item).Exec(ctx)
		require.NoError(t, err)
	}
	for _, network := range networks {
		t.Run(network, func(t *testing.T) {
			id := remote.signIn(t, e, network)
			segment := map[string]any{"body": "Orchard in bloom"}
			rendition := map[string]any{"social_account_id": id}
			profile := "short_text"
			switch network {
			case "instagram", "pinterest":
				profile = "image_post"
				segment["media"] = []map[string]string{{"media_id": "photo"}}
				if network == "pinterest" {
					rendition["settings"] = map[string]any{"board_id": "123"}
				}
			case "youtube", "tiktok":
				profile = "short_video"
				segment["media"] = []map[string]string{{"media_id": "video"}}
				rendition["title"] = "Orchard"
				rendition["settings"] = map[string]any{"privacy": "unlisted"}
				if network == "tiktok" {
					rendition["settings"] = map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}
				}
			}
			created := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
				"workspace_id": "ws-1", "content_profile": profile, "source_text": "Orchard in bloom", "title": "Orchard",
				"scheduled_at": time.Now().UTC().Add(time.Hour), "segments": []map[string]any{segment}, "renditions": []map[string]any{rendition},
			})
			if network == "whatsapp" {
				require.Equal(t, http.StatusBadRequest, created.Code, created.Body.String())
				require.Contains(t, created.Body.String(), "WhatsApp")
				return
			}
			require.Equal(t, 200, created.Code, created.Body.String())
			var pub PublicationResponse
			require.NoError(t, json.Unmarshal(created.Body.Bytes(), &pub))
			res := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+pub.ID+"/schedule", map[string]any{"expected_revision": pub.Revision})
			require.Equal(t, 200, res.Code, res.Body.String())
			if network == "tiktok" {
				photoCreated := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
					"workspace_id": "ws-1", "content_profile": "carousel", "source_text": "Orchard photos", "title": "Orchard",
					"scheduled_at": time.Now().UTC().Add(time.Hour),
					"segments":     []map[string]any{{"body": "Orchard photos", "media": []map[string]string{{"media_id": "photo"}}}},
					"renditions":   []map[string]any{{"social_account_id": id, "settings": map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}}},
				})
				require.Equal(t, 200, photoCreated.Code, photoCreated.Body.String())
				var photoPub PublicationResponse
				require.NoError(t, json.Unmarshal(photoCreated.Body.Bytes(), &photoPub))
				require.Equal(t, "tiktok.photo", photoPub.Renditions[0].OutputProfile)
				photoRes := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+photoPub.ID+"/schedule", map[string]any{"expected_revision": photoPub.Revision})
				require.Equal(t, 200, photoRes.Code, photoRes.Body.String())
			}
		})
	}
	require.Equal(t, 1, remote.calls)
}

func TestZernioSchedulesThreadsWithEachPost(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	remote := &zernioStub{}
	oauth.registerZernio(api, remote)
	h := NewPublicationHandler(db, testAuthenticator{}, nil)
	h.SetTextCardStorage(mediastore.NewLocalStorage(t.TempDir(), ""))
	h.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	h.RegisterRoutes(api)
	setupSignIn(t, e, []string{"x", "threads"})
	var err error
	for _, item := range []*models.MediaAttachment{
		{ID: "photo", WorkspaceID: "ws-1", FilePath: "test.png", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, ProcessingStatus: "ready"},
		{ID: "video", FileHash: "video-hash", WorkspaceID: "ws-1", FilePath: "test.mp4", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, ProcessingStatus: "ready"},
	} {
		_, err = db.NewInsert().Model(item).Exec(ctx)
		require.NoError(t, err)
	}
	create := func(rendition map[string]any) *httptest.ResponseRecorder {
		return publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
			"workspace_id": "ws-1", "content_profile": models.ContentProfileThread, "source_text": "Orchard", "title": "Orchard",
			"scheduled_at": time.Now().UTC().Add(time.Hour),
			"segments": []map[string]any{
				{"body": "First", "media": []map[string]any{{"media_id": "photo", "alt_text": "Blossom"}}},
				{"body": "Second"},
				{"body": "Third", "media": []map[string]string{{"media_id": "video"}}},
			},
			"renditions": []map[string]any{rendition},
		})
	}
	for _, network := range []string{"x", "threads", "bluesky"} {
		t.Run(network, func(t *testing.T) {
			var id string
			if network == "bluesky" {
				// Bluesky accounts are linked in Zernio, not through its sign-in.
				var connection string
				require.NoError(t, db.NewSelect().Table("publishing_connections").Column("id").Where("workspace_id = 'ws-1'").Scan(ctx, &connection))
				id = "bluesky-zernio"
				_, err := db.NewInsert().Model(&models.SocialAccount{
					ID: id, WorkspaceID: "ws-1", Platform: "bluesky", AccountID: "did:plc:orchard", Slug: "orchard-bsky", AccessTokenEnc: []byte{},
					PublishingBackend: models.PublishingBackendZernio, PublishingConnectionID: connection, BackendAccountID: "zernio-bluesky",
					CapabilityCheckedAt: time.Now().UTC(), IsActive: true,
				}).Exec(ctx)
				require.NoError(t, err)
			} else {
				id = remote.signIn(t, e, network)
			}
			created := create(map[string]any{"social_account_id": id})
			require.Equal(t, http.StatusOK, created.Code, created.Body.String())
			var pub PublicationResponse
			require.NoError(t, json.Unmarshal(created.Body.Bytes(), &pub))
			require.Len(t, pub.Renditions, 1)
			rendition := pub.Renditions[0]
			require.Equal(t, network+".thread", rendition.OutputProfile)
			require.Len(t, rendition.Segments, 3)
			for i, body := range []string{"First", "Second", "Third"} {
				require.Equal(t, body, rendition.Segments[i].Body)
			}
			scheduled := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+pub.ID+"/schedule", map[string]any{"expected_revision": pub.Revision})
			require.Equal(t, http.StatusOK, scheduled.Code, scheduled.Body.String())

			// A single-post format cannot carry several destination posts.
			explicit := create(map[string]any{"social_account_id": id, "output_profile": network + ".post", "segments": []map[string]any{{"body": "First"}, {"body": "Second"}}})
			if explicit.Code == http.StatusOK {
				require.NoError(t, json.Unmarshal(explicit.Body.Bytes(), &pub))
				explicit = publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+pub.ID+"/schedule", map[string]any{"expected_revision": pub.Revision})
			}
			require.GreaterOrEqual(t, explicit.Code, 400, explicit.Body.String())
			require.Less(t, explicit.Code, 500, explicit.Body.String())
		})
	}
	require.Equal(t, 1, remote.calls, "scheduling must not contact Zernio")
}

func TestManagedNetworkSignIn(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServer(t).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "https://openpost.test")
	networks := []string{"instagram", "tiktok", "facebook", "threads", "whatsapp", "googlebusiness", "pinterest", "telegram"}
	oauth.zernio = config.ZernioKey{InstanceAPIKey: zernioSecret, InstancePlatforms: networks}
	remote := &zernioStub{}
	oauth.registerZernio(api, remote)
	oauth.ListProviders(api)
	oauth.ListAccounts(api)
	oauth.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	list := func(path string) []byte {
		response := publicationApplicationRequest(ctx, t, e, http.MethodGet, "/api/v1/accounts"+path+"?workspace_id=ws-1", nil)
		require.Equal(t, 200, response.Code)
		require.NotContains(t, response.Body.String(), zernioSecret)
		return response.Body.Bytes()
	}
	var providers []ProviderInfo
	require.NoError(t, json.Unmarshal(list("/providers"), &providers))
	var managed []string
	for _, p := range providers {
		require.False(t, p.ZernioManage, "new workspaces shouldn't be asked for a key")
		if p.ZernioManaged {
			managed = append(managed, p.Platform)
			require.True(t, p.ZernioAvailable && p.Configured && p.Readiness.Connectable, p.Platform)
			require.Empty(t, p.ConfiguredConnectionModes)
			require.Equal(t, "zernio", p.AuthMode)
		}
	}
	require.ElementsMatch(t, networks, managed)
	require.Zero(t, remote.calls)
	remote.profilesErr = zernio.ErrUnauthorized
	refused := ask(t, e, http.MethodPost, "/api/v1/accounts/zernio/connect", map[string]string{"workspace_id": "ws-1", "platform": "instagram"})
	require.Equal(t, answered{424, problemOutsideRefused, "Connecting this account is not working right now. You did nothing wrong. Try again later.", "", false}, refused)
	remote.profilesErr = nil
	_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role='editor' WHERE workspace_id='ws-1' AND user_id='user-1'")
	require.NoError(t, err)
	id := remote.signIn(t, e, "instagram")
	whatsAppID := remote.signIn(t, e, "whatsapp")
	var accounts []AccountResponse
	require.NoError(t, json.Unmarshal(list(""), &accounts))
	var messagingOnly []string
	var found bool
	for _, account := range accounts {
		if account.MessagingOnly {
			messagingOnly = append(messagingOnly, account.ID)
		}
		if account.ID == id {
			found = true
			require.True(t, account.ZernioManaged)
		}
	}
	require.True(t, found)
	require.Equal(t, []string{whatsAppID}, messagingOnly)
	var a models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&a).Where("id = ?", id).Scan(ctx))
	cap, ok := capabilities.ZernioCapability("instagram", "image_post", "instagram.feed")
	require.True(t, ok)
	for _, key := range []string{zernioSecret, "different-key", ""} {
		opts := providerreadiness.ServiceOptions{ManagedProduction: true, DefaultControl: providerreadiness.RuntimeControlStateEnabled, ZernioInstanceFingerprint: config.ZernioKey{InstanceAPIKey: key}.InstanceFingerprint()}
		ready := providerreadiness.NewService(providerreadiness.NewRepository(db), opts)
		decision := ready.DecideAccountPublication(ctx, a, cap, providerreadiness.OperationPublishScheduled, providerreadiness.ExecutionIntentProduction, "")
		require.Equal(t, key == zernioSecret, decision.Publishable, "%+v", decision)
	}
}
