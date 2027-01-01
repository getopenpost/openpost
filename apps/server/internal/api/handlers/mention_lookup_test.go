package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type mentionExternalAuthenticator struct{}

func (mentionExternalAuthenticator) AuthenticateBearer(context.Context, string) (*middleware.Principal, error) {
	return &middleware.Principal{UserID: "user-1", WorkspaceID: "workspace-1", TokenID: "external-token", Scope: apitokens.ScopeExternalApp, Audience: "https://app.example/api/v1", InstallationID: "installation-1", DelegatedScopes: "accounts:read"}, nil
}

func TestMentionLookupAcceptsBareDiscordBotQuery(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	seedHandlerAccount(t, db, "bot", "discord")
	seedHandlerAccount(t, db, "webhook", "discord")
	seedHandlerAccount(t, db, "bsky", "bluesky")
	_, err = db.NewUpdate().Model((*models.SocialAccount)(nil)).Set("capability_state_json = ?", `{"connection_type":"bot"}`).Where("id = ?", "bot").Exec(t.Context())
	require.NoError(t, err)

	discord := &mentionLookupTestAdapter{target: posttext.MentionTarget{Provider: "discord", Kind: "role", ID: "555"}}
	bluesky := &mentionLookupTestAdapter{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewDestinationOptionsHandler(db, testAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{
		"discord:bot": discord, "bluesky": bluesky,
	}, nil), &destinationOptionsTokenSource{})
	h.RegisterRoutes(api)
	for _, tt := range []struct {
		path string
		want int
	}{
		{"bot/mentions?query=", http.StatusOK},
		{"bot/mentions?query=a", http.StatusOK},
		{"webhook/mentions?query=", http.StatusBadRequest},
		{"bsky/mentions?query=", http.StatusBadRequest},
		{"bsky/mentions?query=a", http.StatusBadRequest},
	} {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/accounts/"+tt.path, nil)
		req.Header.Set("Authorization", "Bearer web-token")
		out := httptest.NewRecorder()
		e.ServeHTTP(out, req)
		require.Equal(t, tt.want, out.Code, "%s: %s", tt.path, out.Body.String())
	}
	require.Equal(t, 2, discord.calls)
	require.Zero(t, bluesky.calls)
}

func TestMentionLookupHonorsCurrentDelegatedAccountGrantsBeforeProviderIO(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)
	seedFKInstallation(t, db)
	_, err = db.NewInsert().Model(&models.ExternalAppWorkspaceGrant{InstallationID: "installation-1", WorkspaceID: "workspace-1"}).Exec(t.Context())
	require.NoError(t, err)
	seedHandlerAccount(t, db, "bsky", "bluesky")
	adapter := &mentionLookupTestAdapter{target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:ewvi7nxzyoun6zhxrhs64oiz"}}
	tokens := &destinationOptionsTokenSource{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1"))
	h := NewDestinationOptionsHandler(db, mentionExternalAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{"bluesky": adapter}, nil), tokens)
	h.RegisterRoutes(api)
	invoke := func() *httptest.ResponseRecorder {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/accounts/bsky/mentions?query=alice", nil)
		req.Header.Set("Authorization", "Bearer external-token")
		out := httptest.NewRecorder()
		e.ServeHTTP(out, req)
		return out
	}
	response := invoke()
	require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	require.Empty(t, tokens.accountID)
	require.Zero(t, adapter.calls)
	_, err = db.NewInsert().Model(&models.ExternalAppAccountGrant{InstallationID: "installation-1", WorkspaceID: "workspace-1", SocialAccountID: "bsky"}).Exec(t.Context())
	require.NoError(t, err)
	response = invoke()
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	require.Equal(t, "bsky", tokens.accountID)
	require.Equal(t, 1, adapter.calls)
	_, err = db.NewDelete().Model((*models.ExternalAppAccountGrant)(nil)).Where("installation_id = ?", "installation-1").Exec(t.Context())
	require.NoError(t, err)
	tokens.accountID = ""
	response = invoke()
	require.Equal(t, http.StatusForbidden, response.Code, response.Body.String())
	require.Empty(t, tokens.accountID)
	require.Equal(t, 1, adapter.calls)
}

func TestZernioAccountMentionLookupReturnsUnsupportedWithoutTokenRead(t *testing.T) {
	t.Parallel()
	db := testdb.New(t)
	ctx := t.Context()
	seedFKWorkspace(t, db, "workspace-1", "", "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "workspace-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(ctx)
	require.NoError(t, err)
	_, err = db.ExecContext(ctx, "INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id) VALUES ('pc-1','workspace-1','zernio','u','w')")
	require.NoError(t, err)
	_, err = db.NewInsert().Model(&models.SocialAccount{
		ID: "bsky-zernio", WorkspaceID: "workspace-1", Slug: "bsky-z", Platform: "bluesky", AccountID: "did:plc:z",
		AccessTokenEnc: []byte{}, PublishingConnectionID: "pc-1", PublishingBackend: models.PublishingBackendZernio,
		BackendAccountID: "z-bsky-1", IsActive: true,
	}).Exec(ctx)
	require.NoError(t, err)

	adapter := &mentionLookupTestAdapter{target: posttext.MentionTarget{Provider: "bluesky", Kind: "person", ID: "did:plc:test"}}
	tokens := &destinationOptionsTokenSource{}
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	h := NewDestinationOptionsHandler(db, testAuthenticator{}, platform.NewRegistry(map[string]platform.Adapter{"bluesky": adapter}, nil), tokens)
	h.RegisterRoutes(api)

	req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/accounts/bsky-zernio/mentions?query=alice", nil)
	req.Header.Set("Authorization", "Bearer web-token")
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
	require.Contains(t, rec.Body.String(), "does not support account mention lookup")
	require.Empty(t, tokens.accountID)
	require.Zero(t, adapter.calls)
}
