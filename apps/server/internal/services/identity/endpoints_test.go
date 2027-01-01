package identity

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"

	"github.com/openpost/backend/internal/models"
	servicecrypto "github.com/openpost/backend/internal/services/crypto"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
)

// metadataIssuer serves discovery with the given entries laid over ordinary ones.
func metadataIssuer(t *testing.T, secure bool, overrides map[string]string) *httptest.Server {
	t.Helper()
	server := httptest.NewUnstartedServer(nil)
	server.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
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
	})
	if secure {
		server.StartTLS()
	} else {
		server.Start()
	}
	t.Cleanup(server.Close)
	return server
}

func TestProviderEndpointsAreCheckedBeforeUse(t *testing.T) {
	t.Parallel()
	service := NewService(testdb.New(t), servicecrypto.NewTokenEncryptor("endpoint-test-key"), Config{PublicURL: "https://openpost.example"})
	secret, err := service.encryptor.Encrypt("secret")
	require.NoError(t, err)

	hostileUserInfo := map[string]string{"userinfo_endpoint": "https://a:b@id.example/userinfo"}
	for _, test := range []struct {
		name, source string
		secure       bool
		userInfo     bool
		overrides    map[string]string
		refused      string
		noLogout     bool
	}{
		{name: "organization", source: "database", secure: true, userInfo: true},
		{name: "organization without optional entries", source: "database", secure: true, overrides: map[string]string{"userinfo_endpoint": "", "end_session_endpoint": ""}, noLogout: true},
		{name: "operator over http", source: "environment"},
		{name: "organization over http", source: "database", refused: "authorization_endpoint"},
		{name: "script", source: "database", secure: true, overrides: map[string]string{"authorization_endpoint": "javascript:alert(1)//"}, refused: "authorization_endpoint"},
		{name: "operator script", source: "environment", overrides: map[string]string{"authorization_endpoint": "javascript:alert(1)//"}, refused: "authorization_endpoint"},
		{name: "http token", source: "database", secure: true, overrides: map[string]string{"token_endpoint": "http://id.example/token"}, refused: "token_endpoint"},
		{name: "missing token", source: "database", secure: true, overrides: map[string]string{"token_endpoint": ""}, refused: "token_endpoint"},
		{name: "relative keys", source: "database", secure: true, overrides: map[string]string{"jwks_uri": "/jwks"}, refused: "jwks_uri"},
		{name: "credentials in user info", source: "database", secure: true, userInfo: true, overrides: hostileUserInfo, refused: "userinfo_endpoint"},
		{name: "missing user info", source: "database", secure: true, userInfo: true, overrides: map[string]string{"userinfo_endpoint": ""}, refused: "userinfo_endpoint"},
		{name: "unused user info", source: "database", secure: true, overrides: hostileUserInfo},
		{name: "fragment in logout", source: "database", secure: true, overrides: map[string]string{"end_session_endpoint": "https://id.example/logout#part"}, noLogout: true},
		{name: "data logout", source: "database", secure: true, overrides: map[string]string{"end_session_endpoint": "data:text/html,x"}, noLogout: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			issuer := metadataIssuer(t, test.secure, test.overrides)
			provider := models.IdentityProvider{
				ID: test.name, Source: test.source, Issuer: issuer.URL, ClientID: "client", ClientSecretEnc: secret, Scopes: "openid", UseUserInfo: test.userInfo,
			}
			service.SetHTTPClient(provider.ID, issuer.Client())

			runtime, err := service.runtime(t.Context(), provider)
			service.mu.Lock()
			_, cached := service.runtimes[provider.ID]
			service.mu.Unlock()
			if test.refused != "" {
				require.ErrorIs(t, err, ErrProviderEndpoints)
				require.ErrorContains(t, err, test.refused)
				for _, address := range test.overrides {
					if address != "" {
						require.NotContains(t, err.Error(), address)
					}
				}
				require.False(t, cached, "a refused provider must be read again next time")
				return
			}
			require.NoError(t, err)
			require.True(t, cached)
			require.Equal(t, issuer.URL+"/authorize", runtime.OAuth2.Endpoint.AuthURL)
			require.Equal(t, issuer.URL+"/token", runtime.OAuth2.Endpoint.TokenURL)
			require.Equal(t, test.noLogout, runtime.endSession.IsZero())
		})
	}
}

func TestProviderEndpointsAreUsedAsChecked(t *testing.T) {
	t.Parallel()
	issuer := metadataIssuer(t, true, map[string]string{
		"authorization_endpoint": " https://id.example/authorize\n", "token_endpoint": "\thttps://id.example/token ",
	})
	service := NewService(testdb.New(t), servicecrypto.NewTokenEncryptor("endpoint-test-key"), Config{PublicURL: "https://openpost.example"})
	service.SetHTTPClient("spaces", issuer.Client())
	runtime, err := service.runtime(t.Context(), models.IdentityProvider{ID: "spaces", Source: "environment", Issuer: issuer.URL, ClientID: "client", Scopes: "openid"})
	require.NoError(t, err)
	require.Equal(t, "https://id.example/authorize", runtime.OAuth2.Endpoint.AuthURL)
	require.Equal(t, "https://id.example/token", runtime.OAuth2.Endpoint.TokenURL)
}

func TestLogoutUsesTheCheckedEndpoint(t *testing.T) {
	t.Parallel()
	issuer := metadataIssuer(t, false, nil)
	service := NewService(testdb.New(t), servicecrypto.NewTokenEncryptor("endpoint-test-key"), Config{
		PublicURL: "https://openpost.example",
		Environment: EnvironmentProviderConfig{
			Issuer: issuer.URL, ClientID: "client", ClientSecret: "secret", Name: "Test SSO", Scopes: []string{"openid"},
		},
	})
	require.NoError(t, service.SyncEnvironmentProvider(t.Context()))

	target, err := service.RPLogoutURL(t.Context(), EnvironmentProviderID, "/login")
	require.NoError(t, err)
	parsed, err := url.Parse(target.String())
	require.NoError(t, err)
	require.Equal(t, issuer.URL+"/logout", parsed.Scheme+"://"+parsed.Host+parsed.Path)
	require.Equal(t, "https://openpost.example/login", parsed.Query().Get("post_logout_redirect_uri"))
}
