package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/handlers"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/automationcatalog"
	"github.com/openpost/backend/internal/diagnostics"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/secondfactor"
	"github.com/openpost/backend/internal/services/apitokens"
	authservice "github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	cliauth "github.com/openpost/backend/internal/services/cli_auth"
	"github.com/openpost/backend/internal/services/emailchange"
	"github.com/openpost/backend/internal/services/externalapps"
	"github.com/openpost/backend/internal/services/feedback"
	"github.com/openpost/backend/internal/services/mediastore"
	"github.com/openpost/backend/internal/services/sessions"
	"github.com/openpost/backend/internal/services/themes"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

func TestWorkspaceTokenCannotReachAccountTokensAppsProfileOrDeletion(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	authSvc := authservice.NewService("token-reach-jwt-secret")
	passwordHash, err := authSvc.HashPassword("correct horse battery staple")
	require.NoError(t, err)
	sessionSvc := sessions.NewService(db)
	tokenSvc := apitokens.NewService(db)
	cliAuthSvc := cliauth.NewService(db, tokenSvc)
	externalAppSvc := externalapps.NewService(db, tokenSvc, "https://app.openpost.test")
	emailChangeSvc := emailchange.NewService(db, emailchange.Config{Secret: "token-reach-email-change-secret"})

	for _, row := range []any{
		&models.User{
			ID:           "user-1",
			Email:        "founder@example.test",
			Username:     "founder",
			DisplayName:  "Founder",
			PasswordHash: passwordHash,
			IsAdmin:      true,
			CreatedAt:    now,
		},
		&models.User{
			ID:           "user-2",
			Email:        "teammate@example.test",
			Username:     "teammate",
			PasswordHash: passwordHash,
			CreatedAt:    now,
		},
		&models.Organization{ID: "org-1", Name: "Studio", CreatedByID: "user-1", CreatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-1", UserID: "user-1", Role: models.OrganizationRoleOwner, CreatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-1", UserID: "user-2", Role: models.OrganizationRoleMember, CreatedAt: now},
		&models.Workspace{ID: "ws-a", OrganizationID: "org-1", Name: "Workspace A", CreatedAt: now},
		&models.Workspace{ID: "ws-b", OrganizationID: "org-1", Name: "Workspace B", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-a", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.WorkspaceMember{WorkspaceID: "ws-b", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.ExternalApplication{ID: "app-1", ClientID: "op_app_1", ClientType: "public", Name: "Connected App", CreatedAt: now},
		&models.ExternalAppInstallation{ID: "inst-1", ApplicationID: "app-1", SponsorUserID: "user-1", Scopes: "workspace:read", CreatedAt: now},
		&models.ExternalAppWorkspaceGrant{InstallationID: "inst-1", WorkspaceID: "ws-a", CreatedAt: now},
	} {
		_, err = db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	pendingEmail, err := emailChangeSvc.Begin(ctx, "user-1", "new-founder@example.test")
	require.NoError(t, err)

	wsToken, err := tokenSvc.GenerateTokenWithOptions(ctx, "user-1", "CI workspace A", apitokens.ScopeCLI, apitokens.GenerateOptions{
		WorkspaceID: "ws-a",
	})
	require.NoError(t, err)
	otherToken, err := tokenSvc.GenerateTokenWithOptions(ctx, "user-1", "Personal CLI", apitokens.ScopeCLI, apitokens.GenerateOptions{
		WorkspaceID: "ws-b",
	})
	require.NoError(t, err)
	readToken, err := tokenSvc.GenerateTokenWithOptions(ctx, "user-1", "Read bot", apitokens.ScopeAPIRead, apitokens.GenerateOptions{
		WorkspaceID: "ws-a",
	})
	require.NoError(t, err)

	session, err := sessionSvc.CreateSession(ctx, secondfactor.ByTrustedProxy(&models.User{ID: "user-1", PasswordHash: passwordHash}), sessions.CreateInput{
		ExpiresAt: now.Add(time.Hour),
	})
	require.NoError(t, err)
	sessionJWT, err := authSvc.GenerateTokenWithSession(secondfactor.ByTrustedProxy(&models.User{ID: "user-1", PasswordHash: passwordHash}), "founder@example.test", session.ID, session.ExpiresAt)
	require.NoError(t, err)

	authenticator := middleware.NewCompositeServiceWithSessions(authSvc, tokenSvc, sessionSvc)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	humaAPI := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0"))
	RegisterHumaRoutes(humaAPI, RouteDeps{
		DB:                    db,
		AuthService:           authSvc,
		Authenticator:         authenticator,
		SessionService:        sessionSvc,
		APITokenService:       tokenSvc,
		CLIAuthService:        cliAuthSvc,
		ExternalApps:          externalAppSvc,
		EmailChangeService:    emailChangeSvc,
		PublicProfilesEnabled: true,
	})

	call := func(method, path, bearer, cookie string, body any) *httptest.ResponseRecorder {
		t.Helper()
		var payload bytes.Buffer
		if body != nil {
			require.NoError(t, json.NewEncoder(&payload).Encode(body))
		}
		req := httptest.NewRequestWithContext(ctx, method, "/api/v1"+path, &payload)
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: "openpost_session", Value: cookie})
			req.Header.Set("Origin", "http://"+req.Host)
		}
		rec := httptest.NewRecorder()
		e.ServeHTTP(rec, req)
		return rec
	}

	// A workspace-bound cli:full token must be refused on every person-level operation.
	refusedCases := []struct {
		name   string
		method string
		path   string
		body   any
	}{
		{"list api tokens", http.MethodGet, "/api-tokens", nil},
		{"create api token", http.MethodPost, "/api-tokens", map[string]any{"name": "Minted", "scope": "cli:full"}},
		{"revoke other api token", http.MethodDelete, "/api-tokens/" + otherToken.Model.ID, nil},
		{"list external app installations", http.MethodGet, "/external-applications/installations", nil},
		{"revoke external app installation", http.MethodDelete, "/external-applications/installations/inst-1", nil},
		{"revoke external app workspace grant", http.MethodDelete, "/external-applications/installations/inst-1/workspaces/ws-a", nil},
		{"update profile public", http.MethodPatch, "/auth/profile", map[string]any{
			"display_name":                  "Hijacked",
			"public_profile_enabled":        true,
			"public_profile_visible_fields": []string{"display_name"},
		}},
		{"read pending email change", http.MethodGet, "/auth/email-change", nil},
		{"resend pending email change", http.MethodPost, "/auth/email-change/" + pendingEmail.Challenge.ID + "/resend", nil},
		{"confirm pending email change", http.MethodPost, "/auth/email-change/" + pendingEmail.Challenge.ID + "/confirm", map[string]any{"code": pendingEmail.Code}},
		{"cancel pending email change", http.MethodDelete, "/auth/email-change/" + pendingEmail.Challenge.ID, nil},
		{"read account deletion impact", http.MethodGet, "/auth/account/deletion-impact", nil},
		{"export account data", http.MethodPost, "/auth/account/export", map[string]any{"current_password": "correct horse battery staple"}},
		{"delete account", http.MethodDelete, "/auth/account", map[string]any{
			"current_password": "correct horse battery staple",
			"confirm_email":    "founder@example.test",
		}},
	}
	for _, tc := range refusedCases {
		t.Run("workspace token refused: "+tc.name, func(t *testing.T) {
			rec := call(tc.method, tc.path, wsToken.Token, "", tc.body)
			require.Equal(t, http.StatusForbidden, rec.Code, "%s: %s", tc.name, rec.Body.String())
			require.Empty(t, rec.Header().Get("WWW-Authenticate"), "403 refusals must not emit invalid_token challenge")
		})
	}

	// Verify nothing was mutated: other token still valid, installation intact, profile private, user still exists.
	_, err = tokenSvc.ValidateToken(ctx, otherToken.Token)
	require.NoError(t, err, "other API token must remain active")
	var user models.User
	require.NoError(t, db.NewSelect().Model(&user).Where("id = ?", "user-1").Scan(ctx))
	require.False(t, user.PublicProfile)
	require.Equal(t, "Founder", user.DisplayName)

	// Counter cases: phone bearer session JWT and web session cookie both work,
	// including optional-session bootstrap and session state routes.
	for _, mode := range []struct {
		name, bearer, cookie string
	}{
		{"phone bearer session", sessionJWT, ""},
		{"web cookie session", "", sessionJWT},
	} {
		t.Run(mode.name+" allowed", func(t *testing.T) {
			bootstrapRec := call(http.MethodGet, "/app/bootstrap", mode.bearer, mode.cookie, nil)
			require.Equal(t, http.StatusOK, bootstrapRec.Code, bootstrapRec.Body.String())
			require.Contains(t, bootstrapRec.Body.String(), `"authenticated":true`)
			sessionStateRec := call(http.MethodGet, "/auth/session-state", mode.bearer, mode.cookie, nil)
			require.Equal(t, http.StatusOK, sessionStateRec.Code, sessionStateRec.Body.String())
			require.Contains(t, sessionStateRec.Body.String(), `"authenticated":true`)
			tokensRec := call(http.MethodGet, "/api-tokens", mode.bearer, mode.cookie, nil)
			require.Equal(t, http.StatusOK, tokensRec.Code, tokensRec.Body.String())
			impactRec := call(http.MethodGet, "/auth/account/deletion-impact", mode.bearer, mode.cookie, nil)
			require.Equal(t, http.StatusOK, impactRec.Code, impactRec.Body.String())
			profileRec := call(http.MethodPatch, "/auth/profile", mode.bearer, mode.cookie, map[string]any{"display_name": "Founder Updated"})
			require.Equal(t, http.StatusOK, profileRec.Code, profileRec.Body.String())
		})
	}

	// Counter case: a phone paired with a code holds a token like the CLI. It
	// opens the app, reads its workspace and ends the token when it signs out.
	t.Run("paired device opens the app and signs out", func(t *testing.T) {
		startRec := call(http.MethodPost, "/cli/auth/start", "", "", map[string]any{
			"client_name":    "OpenPost Mobile",
			"client_version": "1.0.0",
			"client_os":      "ios",
		})
		require.Equal(t, http.StatusOK, startRec.Code, startRec.Body.String())
		var started struct {
			DeviceCode string `json:"device_code"`
			UserCode   string `json:"user_code"`
		}
		require.NoError(t, json.Unmarshal(startRec.Body.Bytes(), &started))

		reviewRec := call(http.MethodGet, "/cli/auth/session?user_code="+started.UserCode, "", sessionJWT, nil)
		require.Equal(t, http.StatusOK, reviewRec.Code, reviewRec.Body.String())

		approveRec := call(http.MethodPost, "/cli/auth/approve", "", sessionJWT, map[string]any{
			"user_code":    started.UserCode,
			"workspace_id": "ws-a",
		})
		require.Equal(t, http.StatusOK, approveRec.Code, approveRec.Body.String())

		pollRec := call(http.MethodPost, "/cli/auth/poll", "", "", map[string]any{
			"device_code": started.DeviceCode,
		})
		require.Equal(t, http.StatusOK, pollRec.Code, pollRec.Body.String())
		var polled struct {
			Status string `json:"status"`
			Token  string `json:"token"`
		}
		require.NoError(t, json.Unmarshal(pollRec.Body.Bytes(), &polled))
		require.Equal(t, "approved", polled.Status)
		require.NotEmpty(t, polled.Token)

		meRec := call(http.MethodGet, "/auth/me", polled.Token, "", nil)
		require.Equal(t, http.StatusOK, meRec.Code, meRec.Body.String())
		require.Contains(t, meRec.Body.String(), `"founder@example.test"`)

		validated, err := tokenSvc.ValidateToken(ctx, polled.Token)
		require.NoError(t, err)
		require.NotEmpty(t, validated.TokenID)

		wsRec := call(http.MethodGet, "/workspaces", polled.Token, "", nil)
		require.Equal(t, http.StatusOK, wsRec.Code, wsRec.Body.String())
		require.Contains(t, wsRec.Body.String(), `"ws-a"`)
		require.NotContains(t, wsRec.Body.String(), `"ws-b"`)

		startState := call(http.MethodGet, "/app/bootstrap", polled.Token, "", nil)
		require.Equal(t, http.StatusOK, startState.Code, startState.Body.String())
		require.Contains(t, startState.Body.String(), `"authenticated":true`)
		require.Contains(t, startState.Body.String(), `"ws-a"`)
		require.NotContains(t, startState.Body.String(), `"ws-b"`)

		logoutRec := call(http.MethodPost, "/auth/logout", polled.Token, "", nil)
		require.Equal(t, http.StatusOK, logoutRec.Code, logoutRec.Body.String())
		require.Contains(t, logoutRec.Body.String(), `"ended":"api_token"`)

		afterLogout := call(http.MethodGet, "/auth/me", polled.Token, "", nil)
		require.Equal(t, http.StatusUnauthorized, afterLogout.Code, afterLogout.Body.String())
		require.Equal(t, `Bearer error="invalid_token"`, afterLogout.Header().Get("WWW-Authenticate"))
	})

	// Counter case: API tokens keep workspace automation and self-read/self-revoke.
	for _, tok := range []struct {
		name     string
		token    *apitokens.GeneratedToken
		opensApp bool
	}{
		{"workspace cli token", wsToken, true},
		{"workspace api:read token", readToken, false},
	} {
		t.Run(tok.name+" self-read workspace and self-revoke", func(t *testing.T) {
			meRec := call(http.MethodGet, "/auth/me", tok.token.Token, "", nil)
			require.Equal(t, http.StatusOK, meRec.Code, meRec.Body.String())
			require.Contains(t, meRec.Body.String(), `"founder@example.test"`)

			wsRec := call(http.MethodGet, "/workspaces", tok.token.Token, "", nil)
			require.Equal(t, http.StatusOK, wsRec.Code, wsRec.Body.String())
			require.Contains(t, wsRec.Body.String(), `"ws-a"`)
			require.NotContains(t, wsRec.Body.String(), `"ws-b"`)

			pubsRec := call(http.MethodGet, "/publications?workspace_id=ws-a", tok.token.Token, "", nil)
			require.Equal(t, http.StatusOK, pubsRec.Code, pubsRec.Body.String())

			bootstrapRec := call(http.MethodGet, "/app/bootstrap", tok.token.Token, "", nil)
			require.Equal(t, http.StatusOK, bootstrapRec.Code, bootstrapRec.Body.String())
			require.Contains(t, bootstrapRec.Body.String(), fmt.Sprintf(`"authenticated":%t`, tok.opensApp))

			selfRevoke := call(http.MethodDelete, "/api-tokens/"+tok.token.Model.ID, tok.token.Token, "", nil)
			require.Equal(t, http.StatusOK, selfRevoke.Code, selfRevoke.Body.String())
			_, err := tokenSvc.ValidateToken(ctx, tok.token.Token)
			require.ErrorIs(t, err, apitokens.ErrRevokedToken)
		})
	}

	// Counter case: invalid credential gets 401 WITH WWW-Authenticate challenge.
	invalidRec := call(http.MethodGet, "/api-tokens", "not-a-valid-token", "", nil)
	require.Equal(t, http.StatusUnauthorized, invalidRec.Code)
	require.Equal(t, `Bearer error="invalid_token"`, invalidRec.Header().Get("WWW-Authenticate"))
}

// TestEveryOperationIsClassifiedAndMatchesDeclaredSecurity walks every
// registered operation, hidden ones included, and fails if any operation is
// unclassified, if any classification entry is stale, or if the operation's
// declared security disagrees with its class.
func TestEveryOperationIsClassifiedAndMatchesDeclaredSecurity(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	feedbackService, err := feedback.NewConfiguredService(
		db,
		feedback.Config{Enabled: true, Hosted: true, Recipient: "OpenPost", AppVersion: "1.0.0"},
		"https://discord.test/api/webhooks/test",
	)
	require.NoError(t, err)

	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := &recordingAPI{
		API:        humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0")),
		operations: map[string]*huma.Operation{},
	}
	RegisterHumaRoutes(api, RouteDeps{
		DB:                    db,
		PublicProfilesEnabled: true,
		StockMediaEnabled:     true,
		PexelsAPIKey:          "key",
		FeedbackService:       feedbackService,
		DiagnosticsIngester: diagnostics.NewIngester(diagnostics.IngestConfig{
			DB: db, Enabled: true, DiscordWebhookURL: "https://discord.test/api/webhooks/test", DeploymentSecret: "deployment",
		}),
	})
	FinalizeOpenAPIContract(api)

	require.Greater(t, len(api.operations), 300, "the walk must inspect the whole API")

	usedPathGroups := map[string]bool{}
	usedOverrides := map[string]bool{}
	usedSessionOverrides := map[string]bool{}

	sortedIDs := make([]string, 0, len(api.operations))
	for id := range api.operations {
		sortedIDs = append(sortedIDs, id)
	}
	slices.Sort(sortedIDs)

	for _, id := range sortedIDs {
		op := api.operations[id]
		t.Run(id, func(t *testing.T) {
			class, ok := classifyOperation(op)
			require.True(t, ok, "operation %q (%s %s) is not classified; add its path group %q or an explicit override in api/config.go",
				id, op.Method, op.Path, operationPathGroup(op.Path))

			if _, public := publicOperations[id]; !public {
				if override, hasOverride := operationClassOverrides[id]; hasOverride {
					usedOverrides[id] = true
					groupClass, hasGroup := pathGroupClasses[operationPathGroup(op.Path)]
					require.False(t, hasGroup && groupClass == override,
						"operationClassOverrides[%q] repeats path group %q class %q", id, operationPathGroup(op.Path), groupClass)
				} else {
					usedPathGroups[operationPathGroup(op.Path)] = true
				}
			}

			optionalSecurity, isOptional := optionalAuthOperations[id]
			_, isTokenSelf := tokenSelfOperationIDs[id]
			_, isSessionOverride := sessionOnlyOperationOverrides[id]
			if isSessionOverride {
				usedSessionOverrides[id] = true
				require.True(t, class == classWorkspace || class == classOrganization,
					"sessionOnlyOperationOverrides[%q] belongs only on workspace or organization operations, got %q", id, class)
			}

			switch class {
			case classPublic:
				if op.Hidden {
					require.Empty(t, op.Security, "hidden public operation %q must not declare security", id)
				} else {
					require.NotNil(t, op.Security, "public operation %q must declare empty security []", id)
					require.Empty(t, op.Security, "public operation %q must declare empty security []", id)
				}
			case classInstance:
				require.False(t, op.Hidden, "instance operation %q must not be hidden", id)
				require.Equal(t, middleware.SessionOnlySecurity, op.Security,
					"instance operation %q must declare middleware.SessionOnlySecurity", id)
			case classPerson:
				require.False(t, op.Hidden, "person operation %q must not be hidden", id)
				switch {
				case isOptional:
					require.Equal(t, optionalSecurity, op.Security,
						"optional operation %q must declare the security listed in optionalAuthOperations", id)
				case isTokenSelf:
					require.Nil(t, op.Security,
						"token-self operation %q must inherit bearer + session security", id)
				default:
					require.Equal(t, middleware.SessionOnlySecurity, op.Security,
						"person operation %q must declare middleware.SessionOnlySecurity", id)
				}
			case classOrganization, classWorkspace:
				require.False(t, op.Hidden, "%s operation %q must not be hidden", class, id)
				if isSessionOverride {
					require.Equal(t, middleware.SessionOnlySecurity, op.Security,
						"session-only %s operation %q must declare middleware.SessionOnlySecurity", class, id)
				} else {
					require.Nil(t, op.Security,
						"%s operation %q must inherit bearer + session security (or be added to sessionOnlyOperationOverrides)", class, id)
				}
			default:
				t.Fatalf("unexpected operation class %q for %q", class, id)
			}

			if _, inCatalog := automationcatalog.Lookup(id); inCatalog {
				require.False(t, middleware.OperationRequiresSession(op),
					"automation catalog operation %q must accept API tokens", id)
				require.False(t, isOptional,
					"automation catalog operation %q must not be optional-session-only", id)
			}
		})
	}

	for group := range pathGroupClasses {
		require.True(t, usedPathGroups[group], "pathGroupClasses lists unused path group %q", group)
	}
	for id := range operationClassOverrides {
		require.True(t, usedOverrides[id], "operationClassOverrides lists unknown or public operation %q", id)
	}
	for id := range sessionOnlyOperationOverrides {
		require.True(t, usedSessionOverrides[id], "sessionOnlyOperationOverrides lists unknown operation %q", id)
	}
	for id := range optionalAuthOperations {
		require.Contains(t, api.operations, id, "optionalAuthOperations lists unknown operation %q", id)
	}
	for id := range tokenSelfOperationIDs {
		require.Contains(t, api.operations, id, "tokenSelfOperationIDs lists unknown operation %q", id)
	}
}

// TestEveryPersonAndInstanceOperationRefusesTokensBeforeHandler walks every
// person, instance, and session-only operation with both a workspace-bound
// cli:full token and an unbound cli:full token and verifies that AuthMiddleware
// refuses them with 403 before the handler runs.
func TestEveryPersonAndInstanceOperationRefusesTokensBeforeHandler(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	authSvc := authservice.NewService("token-sweep-jwt-secret")
	passwordHash, err := authSvc.HashPassword("correct horse battery staple")
	require.NoError(t, err)
	sessionSvc := sessions.NewService(db)
	tokenSvc := apitokens.NewService(db)

	for _, row := range []any{
		&models.User{
			ID:           "admin-1",
			Email:        "admin@example.test",
			Username:     "admin",
			DisplayName:  "Admin",
			PasswordHash: passwordHash,
			IsAdmin:      true,
			CreatedAt:    now,
		},
		&models.Organization{ID: "org-1", Name: "Studio", CreatedByID: "admin-1", CreatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-1", UserID: "admin-1", Role: models.OrganizationRoleOwner, CreatedAt: now},
		&models.Workspace{ID: "ws-a", OrganizationID: "org-1", Name: "Workspace A", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-a", UserID: "admin-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
	} {
		_, err = db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	wsToken, err := tokenSvc.GenerateTokenWithOptions(ctx, "admin-1", "Workspace CLI", apitokens.ScopeCLI, apitokens.GenerateOptions{
		WorkspaceID: "ws-a",
	})
	require.NoError(t, err)
	unboundToken, err := tokenSvc.GenerateToken(ctx, "admin-1", "Unbound CLI", apitokens.ScopeCLI, nil)
	require.NoError(t, err)

	feedbackService, err := feedback.NewConfiguredService(
		db,
		feedback.Config{Enabled: true, Hosted: true, Recipient: "OpenPost", AppVersion: "1.0.0"},
		"https://discord.test/api/webhooks/test",
	)
	require.NoError(t, err)

	reachedHandler := map[string]bool{}
	config := OpenAPIConfig("1.0.0")
	// Append a spy middleware after every operation's own middlewares so any
	// request that slips past AuthMiddleware is caught before handler execution.
	config.OnAddOperation = append(config.OnAddOperation, func(_ *huma.OpenAPI, op *huma.Operation) {
		if !middleware.OperationRequiresSession(op) {
			return
		}
		opID := op.OperationID
		op.Middlewares = append(op.Middlewares, func(hctx huma.Context, _ func(huma.Context)) {
			reachedHandler[opID] = true
			hctx.SetStatus(http.StatusTeapot)
		})
	})

	authenticator := middleware.NewCompositeServiceWithSessions(authSvc, tokenSvc, sessionSvc)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := &recordingAPI{
		API:        humaecho.NewV4WithGroup(e, e.Group("/api/v1"), config),
		operations: map[string]*huma.Operation{},
	}
	RegisterHumaRoutes(api, RouteDeps{
		DB:                    db,
		AuthService:           authSvc,
		Authenticator:         authenticator,
		SessionService:        sessionSvc,
		APITokenService:       tokenSvc,
		PublicProfilesEnabled: true,
		StockMediaEnabled:     true,
		PexelsAPIKey:          "key",
		Edition:               "cloud",
		AccountPolicy:         handlers.AccountPolicy{OwnerUserID: "admin-1"},
		FeedbackService:       feedbackService,
		DiagnosticsIngester: diagnostics.NewIngester(diagnostics.IngestConfig{
			DB: db, Enabled: true, DiscordWebhookURL: "https://discord.test/api/webhooks/test", DeploymentSecret: "deployment",
		}),
	})
	FinalizeOpenAPIContract(api)

	rawSchemas, err := json.Marshal(api.OpenAPI().Components.Schemas)
	require.NoError(t, err)
	var schemas sweepSchemas
	require.NoError(t, json.Unmarshal(rawSchemas, &schemas))

	tokens := []struct {
		name  string
		value string
	}{
		{"workspace cli:full", wsToken.Token},
		{"unbound cli:full", unboundToken.Token},
	}

	sortedIDs := make([]string, 0, len(api.operations))
	for id := range api.operations {
		sortedIDs = append(sortedIDs, id)
	}
	slices.Sort(sortedIDs)

	checkedSessionOnly := 0
	for _, id := range sortedIDs {
		op := api.operations[id]
		class, ok := classifyOperation(op)
		require.True(t, ok)

		if _, optional := optionalAuthOperations[id]; optional {
			// A paired phone starts with this read, which the paired device test covers.
			if id == "get-app-bootstrap" {
				continue
			}
			t.Run("optional/"+id, func(t *testing.T) {
				for _, tok := range tokens {
					req := publicOperationRequest(t, schemas, op)
					req.Header.Set("Authorization", "Bearer "+tok.value)
					rec := httptest.NewRecorder()
					e.ServeHTTP(rec, req)
					require.Equal(t, http.StatusOK, rec.Code, "%s (%s): %s", id, tok.name, rec.Body.String())
					require.Contains(t, rec.Body.String(), `"authenticated":false`,
						"%s must ignore %s token", id, tok.name)
				}
			})
			continue
		}

		if _, selfOp := tokenSelfOperationIDs[id]; selfOp {
			continue
		}

		_, sessionOverride := sessionOnlyOperationOverrides[id]
		if class != classPerson && class != classInstance && !sessionOverride {
			continue
		}

		checkedSessionOnly++
		t.Run(string(class)+"/"+id, func(t *testing.T) {
			for _, tok := range tokens {
				reachedHandler[id] = false
				req := publicOperationRequest(t, schemas, op)
				req.Header.Set("Authorization", "Bearer "+tok.value)
				rec := httptest.NewRecorder()
				e.ServeHTTP(rec, req)
				require.False(t, reachedHandler[id], "%s (%s): handler must not run for API token", id, tok.name)
				require.Equal(t, http.StatusForbidden, rec.Code, "%s (%s): %s", id, tok.name, rec.Body.String())
				require.Empty(t, rec.Header().Get("WWW-Authenticate"),
					"%s (%s): 403 refusal must not emit WWW-Authenticate", id, tok.name)
				require.Contains(t, rec.Body.String(), "Sign in to OpenPost",
					"%s (%s): refusal must come from AuthMiddleware in plain words", id, tok.name)
				require.Contains(t, rec.Body.String(), "API tokens cannot.",
					"%s (%s): refusal must explain API tokens cannot call this", id, tok.name)
			}
		})
	}
	require.Greater(t, checkedSessionOnly, 100, "sweep must cover all person, instance, and session-only operations")

	// Prove the spy middleware itself is active: a real session reaches it.
	session, err := sessionSvc.CreateSession(ctx, secondfactor.ByTrustedProxy(&models.User{ID: "admin-1", PasswordHash: passwordHash}), sessions.CreateInput{
		ExpiresAt: now.Add(time.Hour),
	})
	require.NoError(t, err)
	sessionJWT, err := authSvc.GenerateTokenWithSession(secondfactor.ByTrustedProxy(&models.User{ID: "admin-1", PasswordHash: passwordHash}), "admin@example.test", session.ID, session.ExpiresAt)
	require.NoError(t, err)
	spyCheck := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/api-tokens", nil)
	spyCheck.Header.Set("Authorization", "Bearer "+sessionJWT)
	spyRec := httptest.NewRecorder()
	e.ServeHTTP(spyRec, spyCheck)
	require.True(t, reachedHandler["list-api-tokens"], "session request must reach spy middleware")
	require.Equal(t, http.StatusTeapot, spyRec.Code)

	// Token self-operations still work for both workspace-bound and unbound tokens.
	for _, tok := range tokens {
		t.Run("self/get-me/"+tok.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(ctx, http.MethodGet, "/api/v1/auth/me", nil)
			req.Header.Set("Authorization", "Bearer "+tok.value)
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			require.Equal(t, http.StatusOK, rec.Code, rec.Body.String())
			require.Contains(t, rec.Body.String(), `"admin@example.test"`)
		})
	}
}

// TestSessionOnlyEchoRoutesRefuseAPITokens verifies that legacy Echo routes
// protecting profile uploads and instance backups also enforce session-only
// access at the middleware boundary.
func TestSessionOnlyEchoRoutesRefuseAPITokens(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	authSvc := authservice.NewService("echo-session-secret")
	sessionSvc := sessions.NewService(db)
	tokenSvc := apitokens.NewService(db)
	_, err := db.NewInsert().Model(&models.User{
		ID: "admin-1", Email: "admin@example.test", IsAdmin: true, CreatedAt: now,
	}).Exec(ctx)
	require.NoError(t, err)

	unboundToken, err := tokenSvc.GenerateToken(ctx, "admin-1", "Unbound CLI", apitokens.ScopeCLI, nil)
	require.NoError(t, err)

	authenticator := middleware.NewCompositeServiceWithSessions(authSvc, tokenSvc, sessionSvc)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	handlers.NewProfileHandler(db, authenticator, nil).RegisterLegacyRoutes(e)
	handlers.NewInstanceBackupHandler(db, authenticator, handlers.InstanceBackupConfig{}).RegisterRoutes(e)

	for _, tc := range []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/v1/auth/profile/avatar"},
		{http.MethodGet, "/api/v1/admin/backup"},
		{http.MethodGet, "/api/v1/admin/backup/export"},
		{http.MethodPost, "/api/v1/admin/backup/restore/confirm"},
		{http.MethodDelete, "/api/v1/admin/backup/restore/pending"},
	} {
		t.Run(tc.method+" "+tc.path, func(t *testing.T) {
			req := httptest.NewRequestWithContext(ctx, tc.method, tc.path, strings.NewReader("{}"))
			req.Header.Set("Authorization", "Bearer "+unboundToken.Token)
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			require.Equal(t, http.StatusForbidden, rec.Code, rec.Body.String())
			require.Empty(t, rec.Header().Get("WWW-Authenticate"))
			require.Contains(t, rec.Body.String(), "API tokens cannot.")
		})
	}
}

// TestWorkspaceBoundTokenCannotReachOrganizationOperations walks every
// non-session-only organization operation with a workspace-bound cli:full token
// and verifies it is refused with 403.
func TestWorkspaceBoundTokenCannotReachOrganizationOperations(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	ctx := t.Context()
	now := time.Now().UTC().Truncate(time.Second)

	authSvc := authservice.NewService("org-sweep-jwt-secret")
	sessionSvc := sessions.NewService(db)
	tokenSvc := apitokens.NewService(db)
	billingSvc := billing.NewService(db, "", billing.PaddleConfig{
		Environment: "sandbox",
		ClientToken: "test_client_token",
		AppURL:      "https://app.openpost.test",
		Plans: billing.DefaultPlanCatalog(
			billing.PaddlePriceIDs{Monthly: "pri_founder_monthly"},
			billing.PaddlePriceIDs{Monthly: "pri_team_monthly"},
			billing.PaddlePriceIDs{Monthly: "pri_agency_monthly"},
		),
	})

	for _, row := range []any{
		&models.User{ID: "user-1", Email: "owner@example.test", CreatedAt: now},
		&models.Organization{ID: "org-1", Name: "Studio", CreatedByID: "user-1", CreatedAt: now},
		&models.OrganizationMember{OrganizationID: "org-1", UserID: "user-1", Role: models.OrganizationRoleOwner, CreatedAt: now},
		&models.Workspace{ID: "ws-a", OrganizationID: "org-1", Name: "Workspace A", CreatedAt: now},
		&models.WorkspaceMember{WorkspaceID: "ws-a", UserID: "user-1", Role: models.WorkspaceRoleAdmin, Status: models.WorkspaceMemberStatusActive},
		&models.BillingCheckoutAttempt{
			CheckoutAttemptID: "chkat_org_sweep",
			OrganizationID:    "org-1",
			WorkspaceID:       "ws-a",
			UserID:            "user-1",
			Provider:          billing.ProviderPaddle,
			ProviderPriceID:   "pri_team_monthly",
			PlanID:            "team",
			BillingPeriod:     "monthly",
			Status:            "created",
			CreatedAt:         now,
			UpdatedAt:         now,
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(ctx)
		require.NoError(t, err)
	}

	wsToken, err := tokenSvc.GenerateTokenWithOptions(ctx, "user-1", "Workspace A CLI", apitokens.ScopeCLI, apitokens.GenerateOptions{
		WorkspaceID: "ws-a",
	})
	require.NoError(t, err)

	authenticator := middleware.NewCompositeServiceWithSessions(authSvc, tokenSvc, sessionSvc)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := &recordingAPI{
		API:        humaecho.NewV4WithGroup(e, e.Group("/api/v1"), OpenAPIConfig("1.0.0")),
		operations: map[string]*huma.Operation{},
	}
	RegisterHumaRoutes(api, RouteDeps{
		DB:              db,
		AuthService:     authSvc,
		Authenticator:   authenticator,
		SessionService:  sessionSvc,
		APITokenService: tokenSvc,
		BillingService:  billingSvc,
		MediaStorage:    mediastore.NewLocalStorage(t.TempDir(), "/media"),
	})
	FinalizeOpenAPIContract(api)

	rawSchemas, err := json.Marshal(api.OpenAPI().Components.Schemas)
	require.NoError(t, err)
	var schemas sweepSchemas
	require.NoError(t, json.Unmarshal(rawSchemas, &schemas))

	builtIns := themes.NewWithStorage(db, nil).ListBuiltIns()
	require.NotEmpty(t, builtIns)

	orgBodies := map[string]any{
		"create-billing-checkout": map[string]any{
			"workspace_id":   "ws-a",
			"plan_id":        "team",
			"billing_period": "monthly",
		},
		"create-billing-portal-session": map[string]any{
			"workspace_id": "ws-a",
		},
		"create-organization-billing-checkout": map[string]any{
			"plan_id":        "team",
			"billing_period": "monthly",
		},
		"preview-organization-plan-change": map[string]any{
			"plan_id":        "team",
			"billing_period": "monthly",
		},
		"change-organization-plan": map[string]any{
			"plan_id":           "team",
			"billing_period":    "monthly",
			"expected_due_now":  "0",
			"expected_currency": "USD",
		},
		"create-workspace": map[string]any{
			"name": "Second Workspace",
		},
		"create-organization-theme": map[string]any{
			"organization_id":       "org-1",
			"name":                  "Custom",
			"duplicate_built_in_id": themes.DefaultBuiltInID,
		},
		"update-theme-draft": map[string]any{
			"organization_id":   "org-1",
			"expected_revision": 1,
			"name":              "Custom",
			"manifest":          builtIns[0],
		},
		"publish-theme": map[string]any{
			"organization_id":             "org-1",
			"expected_draft_revision":     1,
			"expected_published_revision": 0,
		},
		"rollback-theme": map[string]any{
			"organization_id":             "org-1",
			"source_revision":             1,
			"expected_draft_revision":     2,
			"expected_published_revision": 2,
		},
		"update-organization-theme-settings": map[string]any{
			"organization_id":    "org-1",
			"default_reference":  map[string]any{"kind": "built_in", "id": themes.DefaultBuiltInID, "version": 1},
			"assignments_locked": false,
		},
		"upload-theme-asset": map[string]any{
			"organization_id": "org-1",
			"kind":            "background",
			"name":            "bg.png",
			"media_type":      "image/png",
			"content_base64":  "AQID",
		},
		"update-app-branding": map[string]any{
			"expected_revision": 0,
			"enabled":           false,
			"profile":           map[string]any{"display_name": "Studio"},
		},
		"save-organization-oidc-provider": map[string]any{
			"name":      "Okta",
			"issuer":    "https://idp.example.test",
			"client_id": "client-1",
			"is_active": true,
		},
		"save-organization-sso-policy": map[string]any{
			"mode":                       "optional",
			"provider_ids":               []string{},
			"assurance_max_age_seconds":  3600,
			"password_login_allowed":     true,
			"api_token_mode":             "scoped",
			"max_token_lifetime_seconds": 3600,
		},
		"create-organization-sso-domain": map[string]any{
			"provider_id": "idp-1",
			"domain":      "example.test",
		},
	}

	sortedIDs := make([]string, 0, len(api.operations))
	for id := range api.operations {
		sortedIDs = append(sortedIDs, id)
	}
	slices.Sort(sortedIDs)

	checked := 0
	for _, id := range sortedIDs {
		op := api.operations[id]
		class, ok := classifyOperation(op)
		require.True(t, ok)
		if class != classOrganization || middleware.OperationRequiresSession(op) {
			continue
		}
		checked++
		t.Run(id, func(t *testing.T) {
			raw, err := json.Marshal(op)
			require.NoError(t, err)
			var document map[string]any
			require.NoError(t, json.Unmarshal(raw, &document))

			path := op.Path
			query := []string{}
			for _, rawParam := range anySlice(document["parameters"]) {
				param, _ := rawParam.(map[string]any)
				name, _ := param["name"].(string)
				switch param["in"] {
				case "path":
					val := "example"
					switch name {
					case "id", "organization_id":
						val = "org-1"
					case "workspace_id":
						val = "ws-a"
					case "attempt_id":
						val = "chkat_org_sweep"
					case "revision":
						val = "1"
					}
					path = strings.ReplaceAll(path, "{"+name+"}", val)
				case "query":
					if required, _ := param["required"].(bool); required {
						switch name {
						case "organization_id":
							query = append(query, "organization_id=org-1")
						case "confirm":
							query = append(query, "confirm=true")
						default:
							schema, _ := param["schema"].(map[string]any)
							val, _ := schemas.example(name, schema, 0).(string)
							query = append(query, name+"="+val)
						}
					}
				}
			}
			if id == "get-billing-status" {
				query = append(query, "workspace_id=ws-a")
			}

			body := bytes.NewBuffer(nil)
			if payload, ok := orgBodies[id]; ok {
				require.NoError(t, json.NewEncoder(body).Encode(payload))
			} else if requestBody, ok := document["requestBody"].(map[string]any); ok {
				content, _ := requestBody["content"].(map[string]any)
				media, _ := content["application/json"].(map[string]any)
				schema, _ := media["schema"].(map[string]any)
				require.NoError(t, json.NewEncoder(body).Encode(schemas.example("", schema, 0)))
			}

			target := "/api/v1" + path
			if len(query) > 0 {
				target += "?" + strings.Join(query, "&")
			}
			req := httptest.NewRequestWithContext(ctx, op.Method, target, body)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+wsToken.Token)
			rec := httptest.NewRecorder()
			e.ServeHTTP(rec, req)
			require.Equal(t, http.StatusForbidden, rec.Code, "%s: %s", id, rec.Body.String())
			require.Empty(t, rec.Header().Get("WWW-Authenticate"))
		})
	}
	require.Greater(t, checked, 30, "must sweep all non-session-only organization operations")
}
