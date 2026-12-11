package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/zernio"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/openpost/backend/internal/services/publishingconnections"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

const zernioSecret = "temporary-secret-for-redaction"

type zernioStub struct {
	destinations []zernio.Destination
	calls        int
	fail         bool
}

func (stub *zernioStub) Discover(_ context.Context, key string) (zernio.Identity, []zernio.Destination, error) {
	stub.calls++
	if stub.fail {
		return zernio.Identity{}, nil, errors.New("upstream error with " + key)
	}
	if key != zernioSecret {
		return zernio.Identity{}, nil, zernio.ErrUnauthorized
	}
	destinations := stub.destinations
	if destinations == nil {
		destinations = []zernio.Destination{{Platform: "instagram", ID: "destination", PlatformUserID: "ig", ProfileID: "profile", Username: "ada"}}
	}
	return zernio.Identity{UserID: "remote", WorkspaceID: "team"}, destinations, nil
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
	h := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, auth, false, "")
	remote := &zernioStub{}
	h.registerZernio(api, remote)
	request := func(token, path, body string, status int) string {
		t.Helper()
		method := http.MethodPost
		if body == "" {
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
	const discover = `{"workspace_id":"ws-1","api_key":"` + zernioSecret + `"}`
	const selected = `{"workspace_id":"ws-1","api_key":"` + zernioSecret + `","account_ids":["destination"]}`
	request(token, "/discover", discover, 403)
	request(token, "/import", selected, 403)
	request(token, "?workspace_id=ws-1", "", 403)
	_, err := db.ExecContext(ctx, "UPDATE workspace_members SET role = 'admin' WHERE workspace_id = 'ws-1'")
	require.NoError(t, err)
	// A workspace admin cannot introduce an integration the operator has not enabled.
	request(token, "/discover", discover, 403)
	request(token, "/import", selected, 403)
	request(token, "?workspace_id=ws-1", "", 403)
	_, err = db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id = 'user-1'")
	require.NoError(t, err)
	request("api-token", "/discover", discover, 403)
	request("other-workspace-token", "/discover", discover, 403)
	request(token, "/discover", discover[:len(discover)-1], 400)
	request(token, "/discover", `{"workspace_id":"ws-1","api_key":["`+zernioSecret+`"]}`, 422)
	request(token, "/import", `{"account_ids":[],"api_key":"`+zernioSecret+`"}`, 422)
	require.Zero(t, remote.calls)
	remote.fail = true
	request(token, "/discover", discover, 502)
	remote.fail = false
	response := request(token, "/discover", discover, 200)
	require.Contains(t, response, `"connected":false`)
	require.NotContains(t, response, "social_account_id")
	request(token, "/import", strings.Replace(selected, "destination", "native", 1), 400)
	request(token, "/discover", `{"workspace_id":"ws-1"}`, 400)
	response = request(token, "/import", selected, 200)
	require.Equal(t, 4, remote.calls)
	var result struct {
		Accounts []publishingconnections.Account `json:"accounts"`
	}
	require.NoError(t, json.Unmarshal([]byte(response), &result))
	require.Len(t, result.Accounts, 1)
	account := result.Accounts[0]
	require.Equal(t, "ada", account.Username)
	require.Equal(t, "destination", account.ID)
	require.True(t, account.Connected)
	require.NotEmpty(t, account.SocialAccountID)
	require.NotEqual(t, "native", account.SocialAccountID)
	response = request(token, "/discover", `{"workspace_id":"ws-1"}`, 200)
	require.Contains(t, response, account.SocialAccountID)
	require.Empty(t, request(token, "?workspace_id=ws-1", "", 204))
	request(token, "/discover", `{"workspace_id":"ws-1"}`, 400)
	var active []models.SocialAccount
	require.NoError(t, db.NewSelect().Model(&active).Where("is_active").Scan(ctx))
	require.Len(t, active, 1)
	require.Equal(t, "native-grant", active[0].OAuthGrantID)
}

func TestZernioSchedulesPrivateImageWithoutMeta(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	srv := newMCPTestServerOnDB(t, testdb.New(t), nil)
	db := srv.db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "")
	remote := &zernioStub{}
	oauth.registerZernio(api, remote)
	oauth.DisconnectAccount(api)
	handler := NewPublicationHandler(db, testAuthenticator{}, nil)
	handler.SetTextCardStorage(mediastore.NewLocalStorage(t.TempDir(), ""))
	handler.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	handler.RegisterRoutes(api)
	_, err := db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id = 'user-1'")
	require.NoError(t, err)
	imported := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/import", map[string]any{
		"workspace_id": "ws-1", "api_key": zernioSecret, "account_ids": []string{"destination"},
	})
	require.Equal(t, 200, imported.Code, imported.Body.String())
	var result struct {
		Accounts []publishingconnections.Account `json:"accounts"`
	}
	require.NoError(t, json.Unmarshal(imported.Body.Bytes(), &result))
	require.Len(t, result.Accounts, 1)
	id := result.Accounts[0].SocialAccountID
	_, err = db.ExecContext(ctx, "UPDATE users SET is_admin = FALSE WHERE id = 'user-1'")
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
	require.GreaterOrEqual(t, story.Code, 400, story.Body.String())
	require.Less(t, story.Code, 500, story.Body.String())
	_, err = db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id = 'user-1'")
	require.NoError(t, err)
	disconnected := publicationApplicationRequest(ctx, t, e, http.MethodDelete, "/api/v1/accounts/"+id, nil)
	require.Equal(t, http.StatusNoContent, disconnected.Code, disconnected.Body.String())
	configured, err := publishingconnections.Configured(ctx, db, "ws-1")
	require.NoError(t, err)
	require.True(t, configured)
}

func TestServerZernioKeyRequiresInstanceAdminAndMatchingWorkspace(t *testing.T) {
	ctx := t.Context()
	srv := newMCPTestServerOnDB(t, testdb.New(t), nil)
	_, err := srv.db.ExecContext(ctx, "UPDATE workspace_members SET role='admin' WHERE workspace_id='ws-2'")
	require.NoError(t, err)
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(srv.db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "")
	h.selfHostedConnections = true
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
	denied := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/discover", map[string]string{"workspace_id": "ws-1"})
	require.Equal(t, 403, denied.Code)
	_, err = srv.db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id = 'user-1'")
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
		discovered := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/discover", map[string]string{"workspace_id": id})
		require.NotContains(t, discovered.Body.String(), zernioSecret)
		if id == "ws-1" {
			require.Equal(t, 200, discovered.Code)
		} else {
			require.Equal(t, 400, discovered.Code)
		}
	}
}

func TestZernioOneKeySchedulesAcrossNetworks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := newMCPTestServerOnDB(t, testdb.New(t), nil).db
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	oauth := NewOAuthHandler(db, crypto.NewTokenEncryptor("test-master-key"), nil, browserSessionTestAuthenticator(), false, "")
	remote := &zernioStub{}
	networks := []string{"facebook", "threads", "linkedin", "x", "bluesky", "discord", "telegram", "googlebusiness", "instagram", "pinterest", "youtube", "tiktok", "slack", "snapchat", "whatsapp"}
	ids := make([]string, 0, len(networks))
	for _, network := range networks {
		id := "z-" + network
		ids = append(ids, id)
		remote.destinations = append(remote.destinations, zernio.Destination{ID: id, Platform: network, PlatformUserID: "same", ProfileID: "one", Username: "ada"})
	}
	oauth.registerZernio(api, remote)
	h := NewPublicationHandler(db, testAuthenticator{}, nil)
	h.SetTextCardStorage(mediastore.NewLocalStorage(t.TempDir(), ""))
	h.SetProviderReadiness(providerreadiness.NewService(providerreadiness.NewRepository(db), providerreadiness.ServiceOptions{DefaultControl: providerreadiness.RuntimeControlStateEnabled}))
	h.RegisterRoutes(api)
	_, err := db.ExecContext(ctx, "UPDATE users SET is_admin = TRUE WHERE id='user-1'")
	require.NoError(t, err)
	imported := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/accounts/zernio/import", map[string]any{"workspace_id": "ws-1", "api_key": zernioSecret, "account_ids": ids})
	require.Equal(t, 200, imported.Code, imported.Body.String())
	var result struct {
		Accounts []publishingconnections.Account
	}
	require.NoError(t, json.Unmarshal(imported.Body.Bytes(), &result))
	require.Len(t, result.Accounts, len(networks))
	_, err = db.ExecContext(ctx, "UPDATE users SET is_admin = FALSE WHERE id='user-1'")
	require.NoError(t, err)
	for _, item := range []*models.MediaAttachment{
		{ID: "photo", WorkspaceID: "ws-1", FilePath: "test.png", MimeType: "image/png", Size: 1 << 20, Width: 1080, Height: 1080, ProcessingStatus: "ready"},
		{ID: "video", FileHash: "video-hash", WorkspaceID: "ws-1", FilePath: "test.mp4", MimeType: "video/mp4", Size: 4 << 20, Width: 1080, Height: 1920, DurationMS: 15000, ProcessingStatus: "ready"},
	} {
		_, err = db.NewInsert().Model(item).Exec(ctx)
		require.NoError(t, err)
	}
	for i, account := range result.Accounts {
		require.Equal(t, networks[i], account.Platform)
		t.Run(account.Platform, func(t *testing.T) {
			segment := map[string]any{"body": "Orchard in bloom"}
			rendition := map[string]any{"social_account_id": account.SocialAccountID}
			profile := "short_text"
			switch account.Platform {
			case "instagram", "pinterest":
				profile = "image_post"
				segment["media"] = []map[string]string{{"media_id": "photo"}}
				if account.Platform == "pinterest" {
					rendition["settings"] = map[string]any{"board_id": "123"}
				}
			case "snapchat":
				profile = "short_video"
				segment["media"] = []map[string]string{{"media_id": "video"}}
			case "youtube", "tiktok":
				profile = "short_video"
				segment["media"] = []map[string]string{{"media_id": "video"}}
				rendition["title"] = "Orchard"
				rendition["settings"] = map[string]any{"privacy": "unlisted"}
				if account.Platform == "tiktok" {
					rendition["settings"] = map[string]any{"privacy_level": "SELF_ONLY", "content_preview_confirmed": true, "express_consent_given": true}
				}
			}
			created := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications", map[string]any{
				"workspace_id": "ws-1", "content_profile": profile, "source_text": "Orchard in bloom", "title": "Orchard",
				"scheduled_at": time.Now().UTC().Add(time.Hour), "segments": []map[string]any{segment}, "renditions": []map[string]any{rendition},
			})
			if account.Platform == "whatsapp" && created.Code == 400 {
				return
			}
			require.Equal(t, 200, created.Code, created.Body.String())
			var pub PublicationResponse
			require.NoError(t, json.Unmarshal(created.Body.Bytes(), &pub))
			res := publicationApplicationRequest(ctx, t, e, http.MethodPost, "/api/v1/publications/"+pub.ID+"/schedule", map[string]any{"expected_revision": pub.Revision})
			if account.Platform == "whatsapp" {
				require.Contains(t, []int{400, 422}, res.Code, res.Body.String())
				return
			}
			require.Equal(t, 200, res.Code, res.Body.String())
		})
	}
	require.Equal(t, 1, remote.calls)
}
