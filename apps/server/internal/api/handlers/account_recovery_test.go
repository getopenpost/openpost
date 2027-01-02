package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/accountaccess"
	"github.com/openpost/backend/internal/services/apitokens"
	"github.com/openpost/backend/internal/services/auth"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	"github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/mcpoauth"
	"github.com/openpost/backend/internal/services/mfa"
	"github.com/openpost/backend/internal/services/secretlifecycle"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/testdb"
	"github.com/pquerna/otp/totp"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

const (
	recoveryOldPassword = "old-password-123"
	recoveryNewPassword = "new-password-456"
	recoveryVerifier    = "vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv"
	recoveryAgentURL    = "http://127.0.0.1:43210/callback"
	recoveryAppURL      = "https://exporter.example/callback"
)

// recoveryServer is a person's account as the API shows it, with every kind of
// credential that can act for them.
type recoveryServer struct {
	echo   *echo.Echo
	db     *bun.DB
	sender *recordingPasswordSender
	totp   string

	session      string
	apiToken     string
	appAccess    string
	appRefresh   string
	appClientID  string
	cliDevice    string
	mcpCode      string
	pendingLogin string
}

func newRecoveryServer(t *testing.T) *recoveryServer {
	t.Helper()
	db := testdb.New(t)
	authService := auth.NewService("test-secret")
	passwordHash, err := authService.HashPassword(recoveryOldPassword)
	require.NoError(t, err)
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "person@example.com", PasswordHash: passwordHash, CreatedAt: time.Now().UTC()},
		&models.Organization{ID: "org-1", Name: "Studio", CreatedByID: "user-1"},
		&models.Workspace{ID: "ws-1", OrganizationID: "org-1", Name: "Launch"},
		&models.WorkspaceMember{WorkspaceID: "ws-1", UserID: "user-1", Role: models.WorkspaceRoleAdmin},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}

	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	tokens, sessionService := apitokens.NewService(db), sessions.NewService(db)
	authenticator := middleware.NewCompositeServiceWithSessions(authService, tokens, sessionService)
	encryptor := crypto.NewTokenEncryptor("0123456789abcdef0123456789abcdef")
	mfaService, err := mfa.NewService("OpenPost", mfa.RelyingPartyConfig{Name: "OpenPost", ID: "localhost", Origins: []string{"http://localhost"}})
	require.NoError(t, err)

	sender := &recordingPasswordSender{}
	handler := NewAuthHandler(db, authService, authenticator, encryptor, mfaService, false)
	handler.SetSessionService(sessionService)
	handler.SetPasswordResetSender(sender, "https://app.openpost.test")
	handler.Login(api)
	handler.VerifyTOTPLogin(api)
	handler.RequestPasswordReset(api)
	handler.ResetPassword(api)
	handler.ChangePassword(api)
	handler.Me(api)
	NewWorkspaceHandler(db, authenticator).ListWorkspaces(api)
	NewAPITokenHandler(tokens, authenticator, db, handler).RegisterRoutes(api)
	NewCLIAuthHandler(cliauth.NewService(db, tokens), authenticator, "https://app.openpost.test").RegisterRoutes(api)
	apps := externalapps.NewService(db, tokens, "https://app.openpost.test")
	NewExternalApplicationHandler(apps, db, authenticator).RegisterRoutes(api)
	mcp := NewMCPOAuthHandler(mcpoauth.NewService(db, tokens), authenticator, "https://app.openpost.test")
	mcp.SetExternalApplicationService(apps)
	mcp.RegisterEchoRoutes(e)
	mcp.RegisterAPIRoutes(api)

	app, err := apps.RegisterApplication(t.Context(), externalapps.RegisterApplicationInput{
		Name: "Exporter", ClientType: externalapps.ClientTypePublic,
		RedirectURIs: []string{recoveryAppURL}, AllowedScopes: []string{externalapps.ScopeWorkspaceRead},
	})
	require.NoError(t, err)

	server := &recoveryServer{echo: e, db: db, sender: sender, appClientID: app.Application.ClientID}
	server.takeEverything(t, encryptor)
	return server
}

func (s *recoveryServer) post(t *testing.T, path string, body any, token string) *httptest.ResponseRecorder {
	t.Helper()
	return jsonRequest(t, s.echo, http.MethodPost, "/api/v1"+path, body, token)
}

func (s *recoveryServer) answer(t *testing.T, response *httptest.ResponseRecorder, into any) {
	t.Helper()
	require.Less(t, response.Code, 300, response.Body.String())
	require.NoError(t, json.Unmarshal(response.Body.Bytes(), into))
}

func (s *recoveryServer) form(t *testing.T, path string, values url.Values) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequestWithContext(t.Context(), http.MethodPost, path, strings.NewReader(values.Encode()))
	request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	response := httptest.NewRecorder()
	s.echo.ServeHTTP(response, request)
	return response
}

func (s *recoveryServer) login(t *testing.T, password string) *httptest.ResponseRecorder {
	t.Helper()
	return s.post(t, "/auth/login", map[string]string{"email": "person@example.com", "password": password}, "")
}

// takeEverything is what someone with one signed-in browser can leave behind.
func (s *recoveryServer) takeEverything(t *testing.T, encryptor *crypto.TokenEncryptor) {
	t.Helper()
	var signedIn struct{ Token string }
	s.answer(t, s.login(t, recoveryOldPassword), &signedIn)
	s.session = signedIn.Token
	require.NotEmpty(t, s.session)

	var created struct{ Token string }
	s.answer(t, s.post(t, "/api-tokens", map[string]any{"name": "Backdoor", "never_expires": true, "current_password": recoveryOldPassword}, s.session), &created)
	s.apiToken = created.Token

	var pairing struct {
		DeviceCode string `json:"device_code"`
		UserCode   string `json:"user_code"`
	}
	s.answer(t, s.post(t, "/cli/auth/start", map[string]string{"client_name": "CLI", "client_os": "linux", "client_version": "1.0.0", "requested_scopes": "cli:full"}, ""), &pairing)
	s.answer(t, s.post(t, "/cli/auth/approve", map[string]string{"user_code": pairing.UserCode}, s.session), &struct{}{})
	s.cliDevice = pairing.DeviceCode

	sum := sha256.Sum256([]byte(recoveryVerifier))
	challenge := base64.RawURLEncoding.EncodeToString(sum[:])
	var consent struct {
		RedirectURL string `json:"redirect_url"`
	}
	s.answer(t, s.post(t, "/mcp/oauth/authorize", map[string]any{
		"approved": true, "response_type": "code", "client_id": "agent", "redirect_uri": recoveryAgentURL,
		"scope": "mcp:full", "code_challenge": challenge, "code_challenge_method": "S256", "resource": "https://app.openpost.test/mcp",
	}, s.session), &consent)
	s.mcpCode = codeFrom(t, consent.RedirectURL)

	exchanged := s.exchangeApp(t, s.authorizeApp(t))
	var app struct {
		AccessToken  string `json:"access_token"`
		RefreshToken string `json:"refresh_token"`
	}
	s.answer(t, exchanged, &app)
	s.appAccess, s.appRefresh = app.AccessToken, app.RefreshToken

	// A sign-in with the old password that still owes the second factor.
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "OpenPost", AccountName: "person@example.com"})
	require.NoError(t, err)
	s.totp = key.Secret()
	secret, err := encryptor.Encrypt(s.totp)
	require.NoError(t, err)
	_, err = s.db.NewUpdate().Model((*models.User)(nil)).Set("totp_secret_encrypted = ?", secret).Where("id = 'user-1'").Exec(t.Context())
	require.NoError(t, err)
	var half struct {
		MFAToken string `json:"mfa_token"`
	}
	s.answer(t, s.login(t, recoveryOldPassword), &half)
	s.pendingLogin = half.MFAToken
	require.NotEmpty(t, s.pendingLogin)
}

// authorizeApp connects the app in the browser and returns its one-time code.
func (s *recoveryServer) authorizeApp(t *testing.T) string {
	t.Helper()
	var consent struct {
		RedirectURL string `json:"redirect_url"`
	}
	s.answer(t, s.requestApp(t), &consent)
	return codeFrom(t, consent.RedirectURL)
}

func (s *recoveryServer) requestApp(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	sum := sha256.Sum256([]byte(recoveryVerifier))
	return s.post(t, "/external-applications/oauth/authorize", map[string]any{
		"approved": true, "client_id": s.appClientID, "redirect_uri": recoveryAppURL, "scope": externalapps.ScopeWorkspaceRead,
		"code_challenge":   base64.RawURLEncoding.EncodeToString(sum[:]),
		"workspace_grants": []map[string]any{{"workspace_id": "ws-1"}},
	}, s.session)
}

func (s *recoveryServer) exchangeApp(t *testing.T, code string) *httptest.ResponseRecorder {
	t.Helper()
	return s.form(t, "/oauth/token", url.Values{
		"grant_type": {"authorization_code"}, "code": {code}, "client_id": {s.appClientID},
		"redirect_uri": {recoveryAppURL}, "code_verifier": {recoveryVerifier},
	})
}

func codeFrom(t *testing.T, redirect string) string {
	t.Helper()
	target, err := url.Parse(redirect)
	require.NoError(t, err)
	code := target.Query().Get("code")
	require.NotEmpty(t, code, redirect)
	return code
}

// ways presents each credential once and returns what the API answers.
func (s *recoveryServer) ways(t *testing.T) map[string]func() *httptest.ResponseRecorder {
	t.Helper()
	me := func(token string) func() *httptest.ResponseRecorder {
		return func() *httptest.ResponseRecorder {
			return jsonRequest(t, s.echo, http.MethodGet, "/api/v1/auth/me", nil, token)
		}
	}
	return map[string]func() *httptest.ResponseRecorder{
		"browser session": me(s.session),
		"API token":       me(s.apiToken),
		"connected app": func() *httptest.ResponseRecorder {
			return jsonRequest(t, s.echo, http.MethodGet, "/api/v1/workspaces", nil, s.appAccess)
		},
		"connected app's refresh token": func() *httptest.ResponseRecorder {
			return s.form(t, "/oauth/token", url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.appRefresh}, "client_id": {s.appClientID}})
		},
		"approved command line": func() *httptest.ResponseRecorder {
			return s.post(t, "/cli/auth/poll", map[string]string{"device_code": s.cliDevice}, "")
		},
		"approved agent": func() *httptest.ResponseRecorder {
			return s.form(t, "/oauth/token", url.Values{
				"grant_type": {"authorization_code"}, "code": {s.mcpCode}, "client_id": {"agent"},
				"redirect_uri": {recoveryAgentURL}, "code_verifier": {recoveryVerifier}, "resource": {"https://app.openpost.test/mcp"},
			})
		},
		"sign-in that owes a second factor": func() *httptest.ResponseRecorder {
			code, err := totp.GenerateCode(s.totp, time.Now())
			require.NoError(t, err)
			return s.post(t, "/auth/login/totp", map[string]string{"mfa_token": s.pendingLogin, "code": code}, "")
		},
	}
}

func (s *recoveryServer) reset(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	requested := s.post(t, "/auth/password-reset/request", map[string]string{"email": "person@example.com"}, "")
	require.Equal(t, http.StatusOK, requested.Code, requested.Body.String())
	link := s.sender.messages[len(s.sender.messages)-1].ResetURL
	token, err := url.QueryUnescape(link[strings.Index(link, "token=")+len("token="):])
	require.NoError(t, err)
	response := s.post(t, "/auth/password-reset/confirm", map[string]string{"token": token, "new_password": recoveryNewPassword}, "")
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	return response
}

func TestPasswordResetEndsEveryWayIn(t *testing.T) {
	t.Parallel()
	working := newRecoveryServer(t)
	for name, present := range working.ways(t) {
		response := present()
		require.Less(t, response.Code, 300, "%s must work before a reset for its refusal to mean anything: %s", name, response.Body.String())
	}

	server := newRecoveryServer(t)
	for _, row := range []any{
		&[]models.IdentityProvider{
			{ID: "google", Issuer: "https://accounts.example", Name: "Google", ClientID: "one", IsActive: true},
			{ID: "retired", Issuer: "https://retired.example", Name: "Retired", ClientID: "two"},
		},
		&[]models.UserIdentity{
			{ID: "linked", ProviderID: "google", Subject: "person", UserID: "user-1"},
			{ID: "unusable", ProviderID: "retired", Subject: "person", UserID: "user-1"},
		},
	} {
		_, err := server.db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	var told struct {
		Ended         accountaccess.Ended
		LinkedSignIns []string `json:"linked_sign_ins"`
	}
	server.answer(t, server.reset(t), &told)
	require.Equal(t, accountaccess.Ended{Sessions: 1, Tokens: 1, Apps: 1}, told.Ended)
	require.Equal(t, []string{"Google"}, told.LinkedSignIns)
	for name, present := range server.ways(t) {
		t.Run(name, func(t *testing.T) {
			response := present()
			require.GreaterOrEqual(t, response.Code, 400, "%s still opens the account after a reset: %s", name, response.Body.String())
			require.Less(t, response.Code, 500, response.Body.String())
		})
	}
	require.Equal(t, http.StatusUnauthorized, server.login(t, recoveryOldPassword).Code)
	require.Equal(t, http.StatusOK, server.login(t, recoveryNewPassword).Code)
}

func (s *recoveryServer) changePassword(t *testing.T, endApps bool) passwordChange {
	t.Helper()
	var changed passwordChange
	s.answer(t, s.post(t, "/auth/password", map[string]any{
		"current_password": recoveryOldPassword, "new_password": recoveryNewPassword, "end_apps": endApps,
	}, s.session), &changed)
	return changed
}

type passwordChange struct {
	Ended         accountaccess.Ended
	APITokens     int `json:"api_tokens"`
	ConnectedApps int `json:"connected_apps"`
}

// Changing a password keeps what the person is using. Approvals and sign-ins
// that were still under way rest on the old password and always end.
func TestPasswordChangeEndsWhatThePersonChooses(t *testing.T) {
	t.Parallel()
	inUse := []string{"API token", "connected app", "connected app's refresh token"}
	for _, endApps := range []bool{false, true} {
		t.Run(fmt.Sprintf("end_apps=%t", endApps), func(t *testing.T) {
			t.Parallel()
			server := newRecoveryServer(t)
			changed := server.changePassword(t, endApps)
			if endApps {
				require.Equal(t, passwordChange{Ended: accountaccess.Ended{Tokens: 1, Apps: 1}}, changed)
			} else {
				require.Equal(t, passwordChange{APITokens: 1, ConnectedApps: 1}, changed)
			}
			for name, present := range server.ways(t) {
				response := present()
				if name == "browser session" || !endApps && slices.Contains(inUse, name) {
					require.Less(t, response.Code, 300, "%s must keep working: %s", name, response.Body.String())
					continue
				}
				require.GreaterOrEqual(t, response.Code, 400, "%s still opens the account: %s", name, response.Body.String())
				require.Less(t, response.Code, 500, response.Body.String())
			}
		})
	}
}

// An app whose approval nobody collected has no access to keep or to end.
func TestAnAppThatNeverCollectedItsAccessIsNotConnected(t *testing.T) {
	t.Parallel()
	s := newRecoveryServer(t)
	connected := func() []string {
		response := jsonRequest(t, s.echo, http.MethodGet, "/api/v1/external-applications/installations", nil, s.session)
		require.Equal(t, http.StatusOK, response.Code, response.Body.String())
		var list []struct{ Status string }
		require.NoError(t, json.Unmarshal(response.Body.Bytes(), &list))
		states := make([]string, 0, len(list))
		for _, installation := range list {
			states = append(states, installation.Status)
		}
		return states
	}
	require.Equal(t, []string{"active"}, connected())
	// Connect the app again and close the tab before it collects the code.
	s.authorizeApp(t)
	_, err := secretlifecycle.PurgeExpired(t.Context(), s.db, time.Now().Add(48*time.Hour))
	require.NoError(t, err)
	require.Equal(t, []string{"inactive", "revoked"}, connected())
	require.Equal(t, passwordChange{APITokens: 1}, s.changePassword(t, false))
}

// A browser left open is not enough to make a token that outlives it.
func TestCreatingAnAPITokenAsksWhoIsThere(t *testing.T) {
	t.Parallel()
	server := newRecoveryServer(t)
	for password, status := range map[string]int{"": http.StatusBadRequest, "wrong-password-000": http.StatusUnauthorized, recoveryOldPassword: http.StatusCreated} {
		response := server.post(t, "/api-tokens", map[string]any{"name": "Script", "current_password": password}, server.session)
		require.Equal(t, status, response.Code, response.Body.String())
	}
	tokens, _, err := accountaccess.InUse(t.Context(), server.db, "user-1")
	require.NoError(t, err)
	require.Equal(t, 2, tokens, "one from before and the confirmed one")
}

// A recovery and a request that stores new access can arrive together. The
// person's row puts them in order: either the request sees that its access
// ended, or the recovery ends what the request just stored.
func TestNewAccessCannotSlipPastAPasswordReset(t *testing.T) {
	t.Parallel()
	type request struct {
		// waitsFor is a table the request writes after it holds the person.
		waitsFor string
		prepare  func(t *testing.T, server *recoveryServer) string
		send     func(t *testing.T, server *recoveryServer, prepared string) *httptest.ResponseRecorder
		token    string
	}
	wayIn := func(name string) func(*testing.T, *recoveryServer, string) *httptest.ResponseRecorder {
		return func(t *testing.T, server *recoveryServer, _ string) *httptest.ResponseRecorder {
			t.Helper()
			return server.ways(t)[name]()
		}
	}
	for name, test := range map[string]request{
		"command line pickup": {waitsFor: "api_tokens", send: wayIn("approved command line"), token: "token"},
		"agent code exchange": {waitsFor: "api_tokens", send: wayIn("approved agent"), token: "access_token"},
		"app code exchange": {
			waitsFor: "api_tokens", token: "access_token",
			prepare: func(t *testing.T, server *recoveryServer) string { t.Helper(); return server.authorizeApp(t) },
			send: func(t *testing.T, server *recoveryServer, code string) *httptest.ResponseRecorder {
				t.Helper()
				return server.exchangeApp(t, code)
			},
		},
		"app refresh": {waitsFor: "api_tokens", send: wayIn("connected app's refresh token"), token: "access_token"},
		"API token": {
			waitsFor: "api_tokens", token: "token",
			send: func(t *testing.T, server *recoveryServer, _ string) *httptest.ResponseRecorder {
				t.Helper()
				return server.post(t, "/api-tokens", map[string]any{"name": "Script", "current_password": recoveryOldPassword}, server.session)
			},
		},
		"app authorization": {
			waitsFor: "external_app_installations",
			send: func(t *testing.T, server *recoveryServer, _ string) *httptest.ResponseRecorder {
				t.Helper()
				return server.requestApp(t)
			},
		},
		"sign-in": {waitsFor: "user_sessions", send: wayIn("sign-in that owes a second factor"), token: "token"},
	} {
		start := func(t *testing.T) (*recoveryServer, func() <-chan *httptest.ResponseRecorder) {
			t.Helper()
			server, prepared := newRecoveryServer(t), ""
			if test.prepare != nil {
				prepared = test.prepare(t, server)
			}
			return server, func() <-chan *httptest.ResponseRecorder {
				done := make(chan *httptest.ResponseRecorder, 1)
				go func() { done <- test.send(t, server, prepared) }()
				return done
			}
		}
		t.Run(name+"/reset first", func(t *testing.T) {
			t.Parallel()
			server, send := start(t)
			reset, err := server.db.BeginTx(t.Context(), nil)
			require.NoError(t, err)
			defer func() { _ = reset.Rollback() }()
			_, err = accountaccess.SetPassword(t.Context(), reset, "user-1", "new", accountaccess.Keep{}, time.Now().UTC())
			require.NoError(t, err)

			answered := send()
			waitForLocks(t, server.db, 1)
			require.NoError(t, reset.Commit())
			response := <-answered
			require.GreaterOrEqual(t, response.Code, 400, response.Body.String())
			require.Less(t, response.Code, 500, response.Body.String())
			server.requireNoAccess(t)
		})
		t.Run(name+"/new access first", func(t *testing.T) {
			t.Parallel()
			server, send := start(t)
			pause, err := server.db.BeginTx(t.Context(), nil)
			require.NoError(t, err)
			defer func() { _ = pause.Rollback() }()
			_, err = pause.ExecContext(t.Context(), "LOCK TABLE ? IN EXCLUSIVE MODE", bun.Ident(test.waitsFor))
			require.NoError(t, err)

			answered := send()
			waitForLocks(t, server.db, 1)
			reset := make(chan error, 1)
			go func() {
				reset <- server.db.RunInTx(t.Context(), nil, func(ctx context.Context, tx bun.Tx) error {
					_, err := accountaccess.SetPassword(ctx, tx, "user-1", "new", accountaccess.Keep{}, time.Now().UTC())
					return err
				})
			}()
			waitForLocks(t, server.db, 2)
			require.NoError(t, pause.Commit())
			response := <-answered
			require.Less(t, response.Code, 300, response.Body.String())
			require.NoError(t, <-reset)
			server.requireNoAccess(t)
			if test.token == "" {
				return
			}
			var stored map[string]any
			server.answer(t, response, &stored)
			require.NotEmpty(t, stored[test.token])
			refused := jsonRequest(t, server.echo, http.MethodGet, "/api/v1/workspaces", nil, stored[test.token].(string))
			require.Equal(t, http.StatusUnauthorized, refused.Code, refused.Body.String())
		})
	}
}

// requireNoAccess looks at what is stored instead of at what the API answers,
// so access nobody presents yet counts too.
func (s *recoveryServer) requireNoAccess(t *testing.T) {
	t.Helper()
	for _, live := range []string{
		"user_sessions WHERE revoked_at IS NULL",
		"api_tokens WHERE revoked_at IS NULL",
		"external_app_installations WHERE revoked_at IS NULL",
		"external_refresh_tokens WHERE revoked_at IS NULL",
		"external_oauth_codes",
		"mcp_oauth_codes",
		"cli_auth_sessions WHERE status = 'approved'",
		"auth_challenges",
	} {
		var count int
		require.NoError(t, s.db.NewRaw("SELECT count(*) FROM "+live).Scan(t.Context(), &count))
		require.Zero(t, count, live)
	}
}

// waitForLocks returns once that many requests wait for a lock someone holds.
func waitForLocks(t *testing.T, db *bun.DB, want int) {
	t.Helper()
	require.Eventually(t, func() bool {
		var waiting int
		err := db.NewRaw(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`).
			Scan(t.Context(), &waiting)
		return err == nil && waiting == want
	}, 20*time.Second, 5*time.Millisecond)
}
