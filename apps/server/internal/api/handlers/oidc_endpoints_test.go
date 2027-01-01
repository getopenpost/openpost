package handlers

import (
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
	"github.com/openpost/backend/internal/services/auth"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/services/identity"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// discoveryIssuer serves a discovery document over TLS, with the given entries
// laid over ordinary ones.
func discoveryIssuer(t *testing.T, overrides map[string]string) *httptest.Server {
	t.Helper()
	var server *httptest.Server
	server = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		document := map[string]string{
			"issuer":                 server.URL,
			"authorization_endpoint": server.URL + "/authorize",
			"token_endpoint":         server.URL + "/token",
			"userinfo_endpoint":      server.URL + "/userinfo",
			"jwks_uri":               server.URL + "/jwks",
			"end_session_endpoint":   server.URL + "/logout",
		}
		for key, value := range overrides {
			document[key] = value
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(document)
	}))
	t.Cleanup(server.Close)
	return server
}

func TestOIDCStartOnlyHandsOutWebAddresses(t *testing.T) {
	t.Parallel()
	const hostile = "javascript:alert(document.domain)//"

	for _, test := range []struct {
		name      string
		overrides map[string]string
		works     bool
	}{
		{name: "ordinary issuer", works: true},
		{name: "script authorization endpoint", overrides: map[string]string{"authorization_endpoint": hostile}},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			issuer := discoveryIssuer(t, test.overrides)
			e, service := newOIDCEndpointServer(t, issuer)

			start := jsonRequest(t, e, http.MethodGet, "/api/v1/auth/oidc/tenant/start", nil, "")
			require.Equal(t, http.StatusSeeOther, start.Code)
			require.NotContains(t, start.Header().Get("Location"), "javascript")

			reauth := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/oidc/tenant/reauth",
				map[string]string{"action": "identity.email.change"}, "web-token")
			grant, err := service.CreateReauthGrant(t.Context(), "user-1", "session-1", reauthActionIdentityLink, "password", "")
			require.NoError(t, err)
			link := jsonRequest(t, e, http.MethodPost, "/api/v1/auth/oidc/tenant/link",
				map[string]string{"reauth_grant": grant}, "web-token")

			for _, response := range []*httptest.ResponseRecorder{reauth, link} {
				require.NotContains(t, response.Body.String(), "javascript")
				if !test.works {
					require.GreaterOrEqual(t, response.Code, http.StatusBadRequest)
					require.NotContains(t, response.Body.String(), "authorization_url")
					continue
				}
				require.Equal(t, http.StatusOK, response.Code, response.Body.String())
				var body struct {
					AuthorizationURL string `json:"authorization_url"`
				}
				require.NoError(t, json.Unmarshal(response.Body.Bytes(), &body))
				parsed, err := url.Parse(body.AuthorizationURL)
				require.NoError(t, err)
				require.Equal(t, issuer.URL+"/authorize", parsed.Scheme+"://"+parsed.Host+parsed.Path)
			}
			if test.works {
				require.Contains(t, start.Header().Get("Location"), issuer.URL+"/authorize?")
			} else {
				require.Contains(t, start.Header().Get("Location"), "https://openpost.example/login?oidc_error=")
			}
		})
	}
}

func newOIDCEndpointServer(t *testing.T, issuer *httptest.Server) (*echo.Echo, *identity.Service) {
	t.Helper()
	db := testdb.New(t)
	now := time.Now().UTC()
	encryptor := servicecrypto.NewTokenEncryptor("oidc-endpoint-test-key")
	secret, err := encryptor.Encrypt("client-secret")
	require.NoError(t, err)
	for _, row := range []any{
		&models.User{ID: "user-1", Email: "user@example.com", CreatedAt: now},
		&models.UserSession{ID: "session-1", UserID: "user-1", CreatedAt: now, LastUsedAt: now, ExpiresAt: now.Add(time.Hour)},
		&models.Organization{ID: "organization-1", Name: "Tenant", CreatedByID: "user-1", CreatedAt: now, UpdatedAt: now},
		&models.IdentityProvider{
			ID: "tenant", OrganizationID: "organization-1", Source: "database", Issuer: issuer.URL,
			Name: "Tenant SSO", ClientID: "client", ClientSecretEnc: secret, Scopes: "openid",
			EmailClaim: "email", NameClaim: "name", PictureClaim: "picture", IsActive: true,
			HealthStatus: "unchecked", CreatedByUserID: "user-1", CreatedAt: now, UpdatedAt: now,
		},
	} {
		_, err := db.NewInsert().Model(row).Exec(t.Context())
		require.NoError(t, err)
	}
	service := identity.NewService(db, encryptor, identity.Config{PublicURL: "https://openpost.example"})
	service.SetHTTPClient("tenant", issuer.Client())
	authHandler := NewAuthHandler(db, auth.NewService("oidc-endpoint-test-secret"), passwordReauthTestAuthenticator{}, nil, nil, false)
	authHandler.SetIdentityService(service)
	e := echo.New()
	middleware.UseTrustedProxies(e, nil)
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	NewOIDCHandler(service, authHandler, passwordReauthTestAuthenticator{}).RegisterRoutes(api)
	return e, service
}
