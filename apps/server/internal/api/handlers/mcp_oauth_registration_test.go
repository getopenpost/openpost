package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/stretchr/testify/require"
)

func newDCRTestServer(t *testing.T) *mcpOAuthTestServer {
	t.Helper()
	srv := newMCPOAuthTestServer(t)
	apps := externalapps.NewService(srv.db, srv.apiTokens, "https://app.openpost.test")
	apps.SetDynamicRegistrationEnabled(true)
	handler := NewMCPOAuthHandler(srv.oauth, mcpOAuthTestAuthenticator{tokens: srv.apiTokens}, "https://app.openpost.test")
	handler.SetExternalApplicationService(apps)
	srv.echo = echo.New()
	handler.RegisterEchoRoutes(srv.echo)
	return srv
}

func TestDynamicRegistrationAcceptsStandardMetadata(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	resp := srv.request(t, http.MethodPost, "/oauth/register", map[string]any{
		"client_name":                "ChatGPT",
		"redirect_uris":              []string{"https://chatgpt.com/connector_platform_oauth_redirect"},
		"token_endpoint_auth_method": "none",
		"scope":                      "workspace:read accounts:read publications:read",
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"logo_uri":                   "https://chatgpt.com/logo.png",
		"software_id":                "chatgpt",
	}, "")
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	var body struct {
		GrantTypes    []string `json:"grant_types"`
		ResponseTypes []string `json:"response_types"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	require.Equal(t, []string{"authorization_code", "refresh_token"}, body.GrantTypes)
	require.Equal(t, []string{"code"}, body.ResponseTypes)
}

// Grant types are not stored per client, so the response states the grants the
// server honors instead of echoing a narrower request.
func TestDynamicRegistrationReportsHonoredGrantTypes(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	resp := srv.request(t, http.MethodPost, "/oauth/register", map[string]any{
		"client_name": "Narrow", "redirect_uris": []string{"https://example.com/cb"},
		"scope": "workspace:read", "grant_types": []string{"authorization_code"},
	}, "")
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	var body struct {
		GrantTypes []string `json:"grant_types"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	require.Equal(t, []string{"authorization_code", "refresh_token"}, body.GrantTypes)
}

func TestDynamicRegistrationRejectsUnsupportedMetadata(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	for _, tc := range []struct {
		name, want string
		extra      map[string]any
	}{
		{"grant type", "client_credentials", map[string]any{"grant_types": []string{"authorization_code", "client_credentials"}}},
		{"response type", "token", map[string]any{"response_types": []string{"token"}}},
		{"mixed mcp and granular scopes", "mcp:", map[string]any{"scope": "mcp:full workspace:read"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			body := map[string]any{"client_name": "X", "redirect_uris": []string{"https://example.com/cb"}, "scope": "workspace:read"}
			for k, v := range tc.extra {
				body[k] = v
			}
			resp := srv.request(t, http.MethodPost, "/oauth/register", body, "")
			require.Equal(t, http.StatusBadRequest, resp.Code, resp.Body.String())
			var out map[string]string
			require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
			require.Equal(t, "invalid_client_metadata", out["error"])
			require.Contains(t, out["error_description"], tc.want)
		})
	}
}

func TestDiscoveryDocumentsAgreeOnScopes(t *testing.T) {
	t.Parallel()
	srv, _ := newMCPDCRServer(t)
	var authServer, resource struct {
		Scopes []string `json:"scopes_supported"`
	}
	resp := srv.request(t, http.MethodGet, "/.well-known/oauth-authorization-server", nil, "")
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &authServer))
	resp = srv.request(t, http.MethodGet, "/.well-known/oauth-protected-resource", nil, "")
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &resource))
	require.ElementsMatch(t, externalapps.SupportedScopes(), authServer.Scopes)
	require.Subset(t, authServer.Scopes, resource.Scopes)
	require.Equal(t, mcpScopeFull, "mcp:full")
}

func TestDynamicRegistrationAcceptsEveryAdvertisedValue(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	metadataResp := srv.request(t, http.MethodGet, "/.well-known/oauth-authorization-server", nil, "")
	var metadata struct {
		Scopes      []string `json:"scopes_supported"`
		Grants      []string `json:"grant_types_supported"`
		Responses   []string `json:"response_types_supported"`
		AuthMethods []string `json:"token_endpoint_auth_methods_supported"`
		Challenges  []string `json:"code_challenge_methods_supported"`
	}
	require.NoError(t, json.Unmarshal(metadataResp.Body.Bytes(), &metadata))
	require.NotEmpty(t, metadata.Scopes)
	require.Equal(t, []string{"S256"}, metadata.Challenges)

	register := func(t *testing.T, body map[string]any) {
		t.Helper()
		srv := newDCRTestServer(t) // registrations are rate limited per handler
		body["client_name"] = "Probe"
		body["redirect_uris"] = []string{"https://example.com/cb"}
		resp := srv.request(t, http.MethodPost, "/oauth/register", body, "")
		require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	}
	var granular, mcpScopes []string
	for _, scope := range metadata.Scopes {
		if strings.HasPrefix(scope, "mcp:") {
			mcpScopes = append(mcpScopes, scope)
		} else {
			granular = append(granular, scope)
		}
	}
	require.NotEmpty(t, mcpScopes)
	t.Run("all granular scopes together", func(t *testing.T) { register(t, map[string]any{"scope": strings.Join(granular, " ")}) })
	t.Run("all mcp scopes together", func(t *testing.T) { register(t, map[string]any{"scope": strings.Join(mcpScopes, " ")}) })
	for _, scope := range metadata.Scopes {
		t.Run("scope "+scope, func(t *testing.T) { register(t, map[string]any{"scope": scope}) })
	}
	for _, method := range metadata.AuthMethods {
		t.Run("auth method "+method, func(t *testing.T) {
			register(t, map[string]any{"token_endpoint_auth_method": method, "scope": "workspace:read"})
		})
	}
	t.Run("all grants and responses", func(t *testing.T) {
		register(t, map[string]any{"grant_types": metadata.Grants, "response_types": metadata.Responses})
	})
}

func TestDynamicRegistrationAcceptsClaudeShapedBody(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	resp := srv.request(t, http.MethodPost, "/oauth/register", map[string]any{
		"client_name":                "Claude",
		"redirect_uris":              []string{"https://claude.ai/api/mcp/auth_callback"},
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
		"client_uri":                 "https://claude.ai",
	}, "")
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	var body struct {
		Scope string `json:"scope"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	require.NotEmpty(t, body.Scope)
	require.NotContains(t, body.Scope, "write")
	require.NotContains(t, body.Scope, "publish")
}

func TestDynamicRegistrationRejectsWithSpecificErrors(t *testing.T) {
	t.Parallel()
	srv := newDCRTestServer(t)
	for _, tc := range []struct {
		name string
		body string
		want string
	}{
		{"auth method", `{"client_name":"X","redirect_uris":["https://e.com/cb"],"token_endpoint_auth_method":"private_key_jwt"}`, "private_key_jwt"},
		{"refresh only", `{"client_name":"X","redirect_uris":["https://e.com/cb"],"grant_types":["refresh_token"]}`, "authorization_code"},
		{"implicit grant", `{"client_name":"X","redirect_uris":["https://e.com/cb"],"grant_types":["implicit"]}`, "implicit"},
		{"wrong type", `{"client_name":"X","redirect_uris":"https://e.com/cb"}`, "redirect_uris"},
		{"not json", `nope`, "JSON"},
		{"http redirect", `{"client_name":"X","redirect_uris":["http://e.com/cb"]}`, "redirect_uris"},
		{"missing name", `{"redirect_uris":["https://e.com/cb"]}`, "client_name"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/oauth/register", strings.NewReader(tc.body))
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			srv.echo.ServeHTTP(rec, req)
			require.Equal(t, http.StatusBadRequest, rec.Code, rec.Body.String())
			var out map[string]string
			require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &out))
			require.Equal(t, "invalid_client_metadata", out["error"])
			require.Contains(t, out["error_description"], tc.want)
		})
	}
}

// newMCPDCRServer serves OAuth discovery, dynamic registration, token exchange
// and /mcp from one router, like production.
func newMCPDCRServer(t *testing.T) (*mcpOAuthTestServer, *externalapps.Service) {
	t.Helper()
	srv := newMCPOAuthTestServer(t)
	apps := externalapps.NewService(srv.db, srv.apiTokens, "https://app.openpost.test")
	apps.SetDynamicRegistrationEnabled(true)
	authenticator := mcpOAuthTestAuthenticator{tokens: srv.apiTokens}
	oauth := NewMCPOAuthHandler(srv.oauth, authenticator, "https://app.openpost.test")
	oauth.SetExternalApplicationService(apps)
	mcp := NewMCPHandler(srv.db, authenticator)
	mcp.SetPublicURL("https://app.openpost.test")
	srv.echo = echo.New()
	oauth.RegisterEchoRoutes(srv.echo)
	mcp.RegisterRoutes(srv.echo)
	return srv, apps
}

// listMCPTools calls tools/list at /mcp with token and requires success.
func (s *mcpOAuthTestServer) listMCPTools(t *testing.T, token string) map[string]any {
	t.Helper()
	resp := s.request(t, http.MethodPost, "/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": map[string]any{
		"protocolVersion": "2025-06-18", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "t", "version": "1"},
	}}, token)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out map[string]any
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	require.NotContains(t, out, "error", resp.Body.String())
	return out
}

func mcpToolNames(t *testing.T, listed map[string]any) []string {
	t.Helper()
	tools := listed["result"].(map[string]any)["tools"].([]any)
	names := make([]string, 0, len(tools))
	for _, tool := range tools {
		names = append(names, tool.(map[string]any)["name"].(string))
	}
	return names
}

// registerAndConnect registers a client from body, authorizes requestedScope
// for the MCP resource, and exchanges the code.
func registerAndConnect(t *testing.T, srv *mcpOAuthTestServer, apps *externalapps.Service, body map[string]any, requestedScope string) (clientID string, tokens map[string]any) {
	t.Helper()
	resp := srv.request(t, http.MethodPost, "/oauth/register", body, "")
	require.Equal(t, http.StatusCreated, resp.Code, resp.Body.String())
	var registered struct {
		ClientID string `json:"client_id"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &registered))
	redirect := body["redirect_uris"].([]string)[0]
	verifier := strings.Repeat("c", 43)
	authorized, err := apps.Authorize(t.Context(), externalapps.AuthorizeInput{
		UserID: "user-1", SessionID: "session-1", ClientID: registered.ClientID, RedirectURI: redirect,
		Scopes:          strings.Fields(requestedScope),
		WorkspaceGrants: []externalapps.WorkspaceGrantInput{{WorkspaceID: "ws-1", AllCurrentAccounts: true}},
		CodeChallenge:   mcpOAuthPKCEChallenge(verifier),
	})
	require.NoError(t, err)
	tokenResp := srv.form(t, "/oauth/token", url.Values{
		"grant_type": {"authorization_code"}, "code": {authorized.Code}, "redirect_uri": {redirect},
		"client_id": {registered.ClientID}, "code_verifier": {verifier}, "resource": {"https://app.openpost.test/mcp"},
	})
	require.Equal(t, http.StatusOK, tokenResp.Code, tokenResp.Body.String())
	require.NoError(t, json.Unmarshal(tokenResp.Body.Bytes(), &tokens))
	return registered.ClientID, tokens
}

func refreshTokens(t *testing.T, srv *mcpOAuthTestServer, clientID string, tokens map[string]any) map[string]any {
	t.Helper()
	resp := srv.form(t, "/oauth/token", url.Values{
		"grant_type": {"refresh_token"}, "refresh_token": {tokens["refresh_token"].(string)},
		"client_id": {clientID}, "resource": {"https://app.openpost.test/mcp"},
	})
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var out map[string]any
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &out))
	return out
}

func TestChatGPTDynamicRegistrationConnectsToMCPEndToEnd(t *testing.T) {
	t.Parallel()
	srv, apps := newMCPDCRServer(t)
	clientID, tokens := registerAndConnect(t, srv, apps, map[string]any{
		"client_name":                "ChatGPT",
		"redirect_uris":              []string{"https://chatgpt.com/connector_platform_oauth_redirect"},
		"token_endpoint_auth_method": "none",
		"scope":                      "mcp:read mcp:full",
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
	}, "mcp:full")
	require.Equal(t, "https://app.openpost.test/mcp", tokens["resource"])
	require.Contains(t, mcpToolNames(t, srv.listMCPTools(t, tokens["access_token"].(string))), "create_post")

	refreshed := refreshTokens(t, srv, clientID, tokens)
	require.NotEqual(t, tokens["access_token"], refreshed["access_token"])
	require.Contains(t, mcpToolNames(t, srv.listMCPTools(t, refreshed["access_token"].(string))), "create_post")
}

func TestClaudeDynamicRegistrationWithoutScopeAuthorizesMCPFull(t *testing.T) {
	t.Parallel()
	srv, apps := newMCPDCRServer(t)
	_, tokens := registerAndConnect(t, srv, apps, map[string]any{
		"client_name":                "Claude",
		"redirect_uris":              []string{"https://claude.ai/api/mcp/auth_callback"},
		"grant_types":                []string{"authorization_code", "refresh_token"},
		"response_types":             []string{"code"},
		"token_endpoint_auth_method": "none",
	}, "mcp:full")
	require.Contains(t, mcpToolNames(t, srv.listMCPTools(t, tokens["access_token"].(string))), "create_post")
}

func TestReadOnlyDynamicClientStaysReadOnlyAtMCP(t *testing.T) {
	t.Parallel()
	srv, apps := newMCPDCRServer(t)
	clientID, tokens := registerAndConnect(t, srv, apps, map[string]any{
		"client_name": "Reader", "redirect_uris": []string{"https://example.com/cb"}, "scope": "mcp:read mcp:full",
	}, "mcp:read")
	for _, token := range []string{tokens["access_token"].(string), refreshTokens(t, srv, clientID, tokens)["access_token"].(string)} {
		tools := mcpToolNames(t, srv.listMCPTools(t, token))
		require.NotContains(t, tools, "create_post")
		require.Contains(t, tools, "list_posts")
	}
}

func TestRevokedInstallationMCPTokenIsRejected(t *testing.T) {
	t.Parallel()
	srv, apps := newMCPDCRServer(t)
	_, tokens := registerAndConnect(t, srv, apps, map[string]any{
		"client_name": "ChatGPT", "redirect_uris": []string{"https://chatgpt.com/cb"}, "scope": "mcp:read mcp:full",
	}, "mcp:full")
	access := tokens["access_token"].(string)
	srv.listMCPTools(t, access)
	_, err := srv.db.NewUpdate().Model((*models.ExternalAppInstallation)(nil)).Set("revoked_at = ?", time.Now().UTC()).Where("revoked_at IS NULL").Exec(t.Context())
	require.NoError(t, err)
	resp := srv.request(t, http.MethodPost, "/mcp", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"}, access)
	require.Equal(t, http.StatusUnauthorized, resp.Code, resp.Body.String())
}

func TestDynamicMCPClientCannotExceedConsentedBoundaries(t *testing.T) {
	t.Parallel()
	srv, apps := newMCPDCRServer(t)
	granularReg := srv.request(t, http.MethodPost, "/oauth/register", map[string]any{
		"client_name": "Granular", "redirect_uris": []string{"https://example.com/cb"}, "scope": "workspace:read",
	}, "")
	require.Equal(t, http.StatusCreated, granularReg.Code, granularReg.Body.String())
	var granular struct {
		ClientID string `json:"client_id"`
	}
	require.NoError(t, json.Unmarshal(granularReg.Body.Bytes(), &granular))
	_, err := apps.Authorize(t.Context(), externalapps.AuthorizeInput{
		UserID: "user-1", SessionID: "session-1", ClientID: granular.ClientID, RedirectURI: "https://example.com/cb",
		Scopes: []string{"mcp:full"}, CodeChallenge: mcpOAuthPKCEChallenge(strings.Repeat("c", 43)),
		WorkspaceGrants: []externalapps.WorkspaceGrantInput{{WorkspaceID: "ws-1", AllCurrentAccounts: true}},
	})
	require.ErrorIs(t, err, externalapps.ErrInvalidScope)

	mixed := srv.request(t, http.MethodPost, "/oauth/register", map[string]any{
		"client_name": "Mixed", "redirect_uris": []string{"https://example.com/cb"}, "scope": "mcp:full workspace:read",
	}, "")
	require.Equal(t, http.StatusBadRequest, mixed.Code, mixed.Body.String())
	require.Contains(t, mixed.Body.String(), "mcp:")
}
