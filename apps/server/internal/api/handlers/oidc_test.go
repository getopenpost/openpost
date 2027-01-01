package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/danielgtaylor/huma/v2/humatest"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/services/auth"
	"github.com/openpost/backend/internal/services/billing"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

type passwordReauthTestAuthenticator struct{}

func (passwordReauthTestAuthenticator) AuthenticateBearer(
	_ context.Context,
	_ string,
) (*middleware.Principal, error) {
	return &middleware.Principal{
		UserID:    "user-1",
		Email:     "user@example.com",
		SessionID: "session-1",
	}, nil
}

func TestOIDCSignupRequiresTheHostedPurchaseChoiceBeforeRedirecting(t *testing.T) {
	t.Parallel()
	choiceService := billing.NewService(nil, "", billing.PaddleConfig{
		Plans: billing.DefaultPlanCatalog(
			billing.PaddlePriceIDs{}, billing.PaddlePriceIDs{}, billing.PaddlePriceIDs{},
		),
		PurchaseChoiceSecret: "pppppppppppppppppppppppppppppppp",
	})
	authHandler := NewAuthHandler(nil, auth.NewService("oidc-choice-secret"), nil, nil, nil, false)
	authHandler.SetPurchaseChoices(choiceService, true)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewOIDCHandler(nil, authHandler, nil).registerPublicRoutes(api)

	missing := jsonRequest(
		t,
		e,
		http.MethodGet,
		"/api/v1/auth/oidc/google/start?signup=true&return_path=%2Fonboarding%3Fplan%3Dfounder%26billing_period%3Dmonthly",
		nil,
		"",
	)
	require.Equal(t, http.StatusBadRequest, missing.Code, missing.Body.String())
	require.Contains(t, missing.Body.String(), "purchase choice is required")

	invalid := jsonRequest(
		t,
		e,
		http.MethodGet,
		"/api/v1/auth/oidc/google/start?signup=true&plan_id=founder&billing_period=monthly&purchase_choice_token=invalid&return_path=%2Fonboarding%3Fplan%3Dfounder%26billing_period%3Dmonthly",
		nil,
		"",
	)
	require.Equal(t, http.StatusBadRequest, invalid.Code, invalid.Body.String())
	require.Contains(t, invalid.Body.String(), "purchase choice is invalid")

	choice, err := choiceService.CreatePurchaseChoice("team", "annual")
	require.NoError(t, err)
	missingSelection := jsonRequest(
		t,
		e,
		http.MethodGet,
		"/api/v1/auth/oidc/google/start?signup=true&purchase_choice_token="+choice.Token,
		nil,
		"",
	)
	require.Equal(t, http.StatusBadRequest, missingSelection.Code, missingSelection.Body.String())
	require.Contains(t, missingSelection.Body.String(), "purchase choice is required")

	mismatched := jsonRequest(
		t,
		e,
		http.MethodGet,
		"/api/v1/auth/oidc/google/start?signup=true&plan_id=founder&billing_period=monthly&purchase_choice_token="+choice.Token,
		nil,
		"",
	)
	require.Equal(t, http.StatusBadRequest, mismatched.Code, mismatched.Body.String())
	require.Contains(t, mismatched.Body.String(), "does not match")
}

func TestPasswordReauthenticationRejectsPasswordDisabledByRequiredSSO(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	authService := auth.NewService("password-reauth-test-secret")
	passwordHash, err := authService.HashPassword("correct-password-123")
	require.NoError(t, err)
	now := time.Now().UTC()
	rows := []any{
		&models.User{
			ID: "user-1", Email: "user@example.com", PasswordHash: passwordHash, CreatedAt: now,
		},
		&models.Organization{
			ID: "organization-1", Name: "Required SSO", CreatedByID: "user-1",
			CreatedAt: now, UpdatedAt: now,
		},
		&models.OrganizationMember{
			OrganizationID: "organization-1", UserID: "user-1",
			Role: models.OrganizationRoleOwner, CreatedAt: now,
		},
		&models.OrganizationSSOPolicy{
			OrganizationID: "organization-1", Mode: models.OrganizationSSOModeRequired,
			ProviderIDs: `["instance"]`, AssuranceMaxAgeSeconds: 3600,
			PasswordLoginAllowed: false, APITokenMode: models.OrganizationSSOTokensScoped,
			MaxTokenLifetimeSeconds: 3600, RequireTokenReauth: true,
			CreatedAt: now, UpdatedAt: now,
		},
	}
	for _, row := range rows {
		_, err = db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}

	identityService := identity.NewService(db, nil, identity.Config{})
	authHandler := NewAuthHandler(db, authService, passwordReauthTestAuthenticator{}, nil, nil, false)
	authHandler.SetIdentityService(identityService)
	profile := authHandler.profileForUser(t.Context(), rows[0].(*models.User))
	require.True(t, profile.HasPassword, "the stored credential remains present")
	require.False(t, profile.PasswordUsable, "required SSO disables password step-up")

	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewOIDCHandler(identityService, authHandler, passwordReauthTestAuthenticator{}).RegisterRoutes(api)

	response := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/reauth/password", map[string]string{
		"action": "identity.email.change", "password": "correct-password-123",
	}, "web-token")
	require.Equal(t, http.StatusUnauthorized, response.Code, response.Body.String())

	grantCount, err := db.NewSelect().Model((*models.ReauthGrant)(nil)).Count(t.Context())
	require.NoError(t, err)
	require.Zero(t, grantCount, "a disabled password must not mint a reauthentication grant")
}

func TestOIDCPolicyContractOnlyAdvertisesSupportedAPITokenModes(t *testing.T) {
	t.Parallel()

	db := testdb.New(t)
	authService := auth.NewService("oidc-policy-openapi-test-secret")
	authenticator := passwordReauthTestAuthenticator{}
	authHandler := NewAuthHandler(db, authService, authenticator, nil, nil, false)
	identityService := identity.NewService(db, nil, identity.Config{})
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewOIDCHandler(identityService, authHandler, authenticator).registerAdministrationRoutes(api)

	for _, schemaName := range []string{"OIDCPolicyInputBody", "Policy"} {
		schema := api.OpenAPI().Components.Schemas.Map()[schemaName]
		require.NotNil(t, schema, schemaName)
		apiTokenMode := schema.Properties["api_token_mode"]
		require.NotNil(t, apiTokenMode, schemaName)
		require.Equal(t, []any{"scoped", "deny"}, apiTokenMode.Enum, schemaName)
	}
}

func TestOIDCProblemsReturnPeopleToWhereTheyStarted(t *testing.T) {
	t.Parallel()
	hash := func(raw string) string {
		sum := sha256.Sum256([]byte(raw))
		return hex.EncodeToString(sum[:])
	}
	db := testdb.New(t)
	now := time.Now().UTC()
	_, err := db.NewInsert().Model(&models.IdentityProvider{
		ID: "google", Name: "Google", Source: "first_party", CreatedAt: now, UpdatedAt: now,
	}).Exec(t.Context())
	require.NoError(t, err)
	service := identity.NewService(db, nil, identity.Config{PublicURL: "https://app.example"})
	handler := NewOIDCHandler(service, NewAuthHandler(db, nil, nil, nil, nil, false), nil)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	handler.registerPublicRoutes(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))

	// landed follows a provider's refusal and says which page someone sees, and with what.
	landed := func(t *testing.T, state, binding string) (string, url.Values) {
		t.Helper()
		request := httptest.NewRequestWithContext(t.Context(), http.MethodGet,
			"/api/v1/auth/oidc/google/callback?error=access_denied&state="+state, nil)
		request.AddCookie(&http.Cookie{Name: oidcBindingCookieName, Value: binding})
		response := httptest.NewRecorder()
		e.ServeHTTP(response, request)
		location, err := url.Parse(response.Header().Get("Location"))
		require.NoError(t, err)
		require.Equal(t, "app.example", location.Host, response.Body.String())
		return location.Path, location.Query()
	}
	begin := func(t *testing.T, state, intent, returnPath string) {
		t.Helper()
		_, err := db.NewInsert().Model(&models.OIDCAuthRequest{
			ID: state, ProviderID: "google", StateHash: hash(state), NonceHash: "nonce",
			BrowserBindingHash: hash("this-browser"), PKCEVerifierEnc: []byte("verifier"),
			Intent: intent, ReturnPath: returnPath, ExpiresAt: now.Add(time.Minute), CreatedAt: now,
		}).Exec(t.Context())
		require.NoError(t, err)
	}
	const setup = "/onboarding?plan=team&billing_period=annual&purchase_choice=token&redirect=%2Fcalendar&source=signup"

	t.Run("a cancelled sign-up keeps its plan", func(t *testing.T) {
		begin(t, "signup", models.OIDCIntentSignup, setup)
		page, query := landed(t, "signup", "this-browser")
		require.Equal(t, "/register", page)
		require.Contains(t, query.Get("oidc_error"), "cancelled")
		query.Del("oidc_error")
		require.Equal(t, url.Values{
			"plan": {"team"}, "billing_period": {"annual"}, "purchase_choice": {"token"}, "redirect": {"/calendar"},
		}, query)
	})
	t.Run("a cancelled sign-in keeps its destination", func(t *testing.T) {
		begin(t, "login", models.OIDCIntentLogin, "/calendar?view=week")
		page, query := landed(t, "login", "this-browser")
		require.Equal(t, "/login", page)
		require.Equal(t, "/calendar?view=week", query.Get("redirect"))
	})
	t.Run("another browser learns nothing about the attempt", func(t *testing.T) {
		begin(t, "foreign", models.OIDCIntentSignup, setup)
		page, query := landed(t, "foreign", "other-browser")
		require.Equal(t, "/login", page)
		require.Len(t, query, 1)
	})
	for _, test := range []struct {
		name, intent, page string
		err                error
	}{
		{"signing in without an account leads to sign-up", models.OIDCIntentLogin, "/register", identity.ErrExplicitSignupRequired},
		{"signing up with a used email leads to sign-in", models.OIDCIntentSignup, "/login", identity.ErrEmailConflict},
	} {
		t.Run(test.name, func(t *testing.T) {
			response, err := handler.returnToStart(&models.OIDCAuthRequest{Intent: test.intent, ReturnPath: setup}, test.err)
			require.NoError(t, err)
			recorder := httptest.NewRecorder()
			response.Body(humatest.NewContext(&huma.Operation{}, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil), recorder))
			location, err := url.Parse(recorder.Header().Get("Location"))
			require.NoError(t, err)
			require.Equal(t, test.page, location.Path)
			require.Equal(t, "team", location.Query().Get("plan"))
		})
	}
}
