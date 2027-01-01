package handlers

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/config"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform/platformtest"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/editoragent"
	"github.com/openpost/backend/internal/services/growth"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/reposts"
	"github.com/openpost/backend/internal/services/workspaceaccess"
	"github.com/openpost/backend/internal/services/workspaceaccess/authoritytest"
	"github.com/stretchr/testify/require"
)

func TestHandlersRetainInstallation(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	installMCPApp(t, srv)
	_, err := srv.db.NewInsert().Model(&models.ExternalAppAccountGrant{InstallationID: "studio", WorkspaceID: "ws-1", SocialAccountID: "account-1"}).Exec(t.Context())
	require.NoError(t, err)
	// Isolate the handler boundary. The REST operation allowlist also limits
	// which installations can reach these routes in production.
	principal := workspaceTestAuthenticator{"delegated": {UserID: "user-1", InstallationID: "studio", TokenID: "token"}}
	api := humaecho.NewV4WithGroup(srv.echo, srv.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	NewThemeHandler(srv.db, principal, mediastore.NewLocalStorage(t.TempDir(), "/theme-assets")).RegisterRoutes(api)
	NewGrowthHandler(growth.NewService(srv.db, staticGrowthTokenSource{}, nil), principal).RegisterRoutes(api)
	NewRepostHandler(srv.db, reposts.NewService(srv.db, nil), principal).RegisterRoutes(api)
	client := repostCredentialTestServer{echo: srv.echo, db: srv.db}
	_, err = srv.db.ExecContext(t.Context(), "UPDATE workspace_members SET role='admin' WHERE workspace_id='ws-2'")
	require.NoError(t, err)
	get := func(t *testing.T, path string, want int) string {
		t.Helper()
		res := client.request(t, http.MethodGet, "/api/v1/"+path, nil, "delegated")
		require.Equal(t, want, res.Code, path)
		return res.Body.String()
	}
	const rules = "repost-automation?workspace_id=ws-1"
	paths := []string{"themes/available?workspace_id=ws-1", "growth?workspace_id=ws-1&account_id=account-1", rules}
	for _, path := range paths {
		get(t, path, http.StatusOK)
	}
	t.Run("other workspace", func(t *testing.T) {
		body := get(t, rules, http.StatusOK)
		require.Contains(t, body, "account-1")
		require.NotContains(t, body, "account-other-workspace")
	})
	_, err = srv.db.ExecContext(t.Context(), "UPDATE external_app_workspace_grants SET revoked_at=now()")
	require.NoError(t, err)
	for _, path := range paths {
		t.Run(path, func(t *testing.T) { get(t, path, http.StatusForbidden) })
	}
}

func TestEditorRechecksCallerBeforeDelivery(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]string{
		"grant":        "UPDATE external_app_workspace_grants SET revoked_at=now()",
		"installation": "UPDATE external_app_installations SET revoked_at=now()",
		"scope":        "UPDATE external_app_installations SET scopes='mcp:read'",
		"membership":   "DELETE FROM workspace_members WHERE workspace_id='ws-1'",
		"token":        "UPDATE api_tokens SET revoked_at=now()",
		"browser":      "UPDATE user_sessions SET revoked_at=now()",
		"live":         "",
	} {
		t.Run(name, func(t *testing.T) {
			srv := newMCPTestServer(t)
			token := installMCPApp(t, srv)
			app, err := srv.handler.auth.AuthenticateBearer(t.Context(), token)
			require.NoError(t, err)
			ctx := middleware.WithPrincipal(t.Context(), app)
			_, err = srv.db.NewInsert().Model(&models.UserSession{ID: "browser-session", UserID: "user-1", ExpiresAt: time.Now().Add(time.Hour)}).Exec(ctx)
			require.NoError(t, err)
			api := humaecho.NewV4WithGroup(srv.echo, srv.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
			NewEditorAgentHandler(srv.db, browserSessionTestAuthenticator()).RegisterRoutes(api)
			const root = "/api/v1/editor-agent/sessions"
			client := repostCredentialTestServer{echo: srv.echo, db: srv.db}
			res := client.request(t, http.MethodPost, root, map[string]string{"workspace_id": "ws-1", "editor_kind": "video", "project_id": "film"}, "web-token")
			require.Equal(t, 200, res.Code, res.Body.String())
			var registration editorAgentRegisterOutput
			require.NoError(t, json.Unmarshal(res.Body.Bytes(), &registration.Body))
			relay := editoragent.NewRelay(srv.db)
			session, err := relay.ActiveSession(ctx, registration.Body.Session.ID, "ws-1")
			require.NoError(t, err)
			_, err = relay.Enqueue(ctx, session, middleware.Actor(ctx), workspaceaccess.LevelEdit, "key", "video_edit", json.RawMessage(`{"name":"pending cut"}`))
			require.NoError(t, err)
			if change != "" {
				_, err = srv.db.ExecContext(ctx, change)
				require.NoError(t, err)
			}
			response := client.request(t, http.MethodGet, root+"/"+session.ID+"/next?epoch="+registration.Body.Epoch, nil, "web-token")
			if change == "" {
				require.Equal(t, 200, response.Code, response.Body.String())
				require.Contains(t, response.Body.String(), "pending cut")
			} else {
				require.NotContains(t, response.Body.String(), "pending cut", "stale editor authority must not release work")
				if name == "browser" || name == "membership" {
					require.Equal(t, http.StatusNotFound, response.Code)
				} else {
					require.Equal(t, http.StatusOK, response.Code, "a refused caller must not disconnect the browser")
				}
			}
		})
	}
}

func TestStoredWorkGrowth(t *testing.T) {
	t.Parallel()
	authoritytest.StoredWork(t, func(t *testing.T, change authoritytest.Change) {
		srv := newGrowthTestServer(t)
		provider := &countingGrowthProvider{}
		platformtest.Add(&srv.svc.Adapters, "bluesky", provider)
		ctx := t.Context()
		_, err := srv.db.ExecContext(ctx, "UPDATE workspace_members SET role='admin' WHERE workspace_id='ws-1'")
		require.NoError(t, err)
		actor, apply := change.Submitter(t, srv.db, "user-1", "ws-1", "acc-bluesky")
		now := time.Now().UTC()
		_, err = srv.db.NewInsert().Model(&models.GrowthRecommendation{
			ID: "rec", WorkspaceID: "ws-1", SocialAccountID: "acc-bluesky", Platform: "bluesky", RemoteAccountID: "remote", Handle: "reader", GenerationID: "gen", FollowState: models.GrowthRecommendationFollowIdle, CreatedAt: now, UpdatedAt: now, LastSeenAt: now,
		}).Exec(ctx)
		require.NoError(t, err)
		follow, err := srv.svc.QueueFollow(ctx, actor, "ws-1", "rec")
		require.NoError(t, err)
		refresh, err := srv.svc.QueueRefresh(ctx, actor, "ws-1", "acc-bluesky")
		require.NoError(t, err)
		apply()
		followErr := executeGrowthJob(t, srv.db, srv.svc, follow)
		refreshErr := executeGrowthJob(t, srv.db, srv.svc, refresh)
		if change.Allowed {
			require.NoError(t, followErr)
			require.NoError(t, refreshErr)
		} else {
			require.Error(t, followErr)
			require.ErrorIs(t, refreshErr, growth.ErrAccessDenied)
		}
		require.Equal(t, change.Allowed, provider.followCount == 1)
		require.Equal(t, change.Allowed, provider.discoverCount == 1)
	})
}

func TestConnectionLinksRequireAnUnboundBrowserSession(t *testing.T) {
	t.Parallel()
	srv := newMCPTestServer(t)
	token := installMCPApp(t, srv)
	app, err := srv.handler.auth.AuthenticateBearer(t.Context(), token)
	require.NoError(t, err)
	// Also exercise the service guard behind the REST operation allowlist.
	_, err = srv.db.NewInsert().Model(&models.UserSession{ID: "browser", UserID: app.UserID, ExpiresAt: time.Now().Add(time.Hour)}).Exec(t.Context())
	require.NoError(t, err)
	auth := workspaceTestAuthenticator{
		"app":   *app,
		"mixed": {UserID: app.UserID, SessionID: "browser", DelegatedScopes: "accounts:read"},
	}
	api := humaecho.NewV4WithGroup(srv.echo, srv.echo.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewOAuthHandler(srv.db, crypto.NewTokenEncryptor("test-master-key"), nil, auth, false, "https://openpost.test")
	h.zernio = config.ZernioKey{InstanceAPIKey: zernioSecret, InstancePlatforms: []string{"instagram"}}
	h.registerZernio(api, &connectionLinkProvider{})
	client := repostCredentialTestServer{echo: srv.echo, db: srv.db}
	for _, credential := range []string{"app", "mixed"} {
		res := client.request(t, http.MethodPost, "/api/v1/connection-links", map[string]any{"workspace_id": "ws-1", "platforms": []string{"instagram"}, "days": 1}, credential)
		require.Equal(t, http.StatusForbidden, res.Code, res.Body.String())
	}
	count, err := srv.db.NewSelect().Table("account_connection_links").Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, count)
}
