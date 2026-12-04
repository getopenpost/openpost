package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/providerreadiness"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

type recordingXCallbackAdapter struct {
	directOAuthTestAdapter
	code  string
	extra map[string]string
}

func (a *recordingXCallbackAdapter) ExchangeCode(_ context.Context, code string, extra map[string]string) (*platform.TokenResult, error) {
	a.code = code
	a.extra = extra
	return &platform.TokenResult{AccessToken: "oauth2-access", RefreshToken: "oauth2-refresh", ExpiresIn: 7200, TokenType: platform.XOAuth2TokenType}, nil
}

func newXOAuth2TestEcho(t *testing.T, db *bun.DB, adapter platform.Adapter, register func(*OAuthHandler, huma.API)) *echo.Echo {
	t.Helper()
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	handler := NewOAuthHandler(db, crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef"), map[string]platform.Adapter{
		"x": adapter,
	}, testAuthenticator{}, false, "https://app.openpost.test")
	handler.SetProviderReadiness(oauthConnectionReadiness(
		t,
		&oauthReadinessLedger{control: providerreadiness.RuntimeControlStateEnabled, approved: true},
		platform.AppConfig{Provider: "x", ClientID: "x-app", OAuth2ClientID: "x-oauth2-client"},
	))
	register(handler, api)
	return e
}

func TestXOAuth2ConnectRoundTripsEncryptedPKCEVerifier(t *testing.T) {
	t.Parallel()

	db := createHandlerTestDB(t,
		(*models.WorkspaceMember)(nil),
		(*models.AuthChallenge)(nil),
		(*models.OAuthAccountSelection)(nil),
		(*models.SocialAccount)(nil),
		(*models.Job)(nil),
	)
	seedOAuthTestWorkspace(t, db)
	seedHandlerUsers(t, db, "user-1")
	_, err := db.NewInsert().Model(&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin}).Exec(t.Context())
	require.NoError(t, err)

	xAdapter := platform.NewXAdapter("x-app", "x-app-secret", "https://app.openpost.test/api/v1/accounts/x/callback")
	xAdapter.SetOAuth2Client("x-oauth2-client", "x-oauth2-secret")
	start := newXOAuth2TestEcho(t, db, xAdapter, func(h *OAuthHandler, api huma.API) { h.GetAuthURL(api) })

	resp := oauthSelectionRequest(t, start, http.MethodGet, "/api/v1/accounts/x/auth-url?workspace_id=ws-1", nil, true)
	require.Equal(t, http.StatusOK, resp.Code, resp.Body.String())
	var body struct {
		URL string `json:"url"`
	}
	require.NoError(t, json.Unmarshal(resp.Body.Bytes(), &body))
	authURL, err := url.Parse(body.URL)
	require.NoError(t, err)
	require.Equal(t, "x.com", authURL.Host)
	query := authURL.Query()
	require.Equal(t, "x-oauth2-client", query.Get("client_id"))
	require.Equal(t, "S256", query.Get("code_challenge_method"))
	state, challenge := query.Get("state"), query.Get("code_challenge")
	require.NotEmpty(t, state)
	require.NotEmpty(t, challenge)

	var stored models.AuthChallenge
	require.NoError(t, db.NewSelect().Model(&stored).Where("id = ?", state).Scan(t.Context()))
	require.Contains(t, stored.Payload, "code_verifier_encrypted")

	recorder := &recordingXCallbackAdapter{}
	finish := newXOAuth2TestEcho(t, db, recorder, func(h *OAuthHandler, api huma.API) { h.Callback(api) })
	callback := oauthSelectionRequest(t, finish, http.MethodGet, "/api/v1/accounts/x/callback?code=provider-code&state="+url.QueryEscape(state), nil, true)
	result := callback.Result()
	t.Cleanup(func() { _ = result.Body.Close() })
	require.Equal(t, http.StatusTemporaryRedirect, result.StatusCode)
	require.NotContains(t, result.Header.Get("Location"), "oauth_status=failed", result.Header.Get("Location"))

	require.Equal(t, "provider-code", recorder.code)
	verifier := recorder.extra["code_verifier"]
	require.NotEmpty(t, verifier)
	require.False(t, strings.Contains(stored.Payload, verifier), "the verifier must not be stored in plaintext")
	digest := sha256.Sum256([]byte(verifier))
	require.Equal(t, challenge, base64.RawURLEncoding.EncodeToString(digest[:]))
}
