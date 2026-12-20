package platform

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestInstagramUnifiedLoginDiscoversSharedAccountsAndKeepsSystemToken(t *testing.T) {
	t.Setenv("META_GRAPH_API_VERSION", "v25.0")
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	firstPages, nextPages, profiles := 0, 0, 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "Bearer system-token", req.Header.Get(headerAuthorization))
		require.Empty(t, req.URL.Query().Get(oauthParamAccessToken))
		switch req.URL.Path {
		case "/v25.0/me/assigned_instagram_accounts":
			if req.URL.Query().Get("after") == "next" {
				nextPages++
				return jsonResponse(req, `{"data":[{"id":"ig-2","username":"second"},{"id":"ig-1","username":"first"}]}`), nil
			}
			firstPages++
			require.Equal(t, "id,username", req.URL.Query().Get("fields"))
			return jsonResponse(req, `{"data":[{"id":"ig-1","username":"first"}],"paging":{"next":"https://graph.facebook.com/v25.0/me/assigned_instagram_accounts?after=next"}}`), nil
		case "/v25.0/ig-2":
			profiles++
			require.Equal(t, "id,username,name,profile_picture_url", req.URL.Query().Get("fields"), "Facebook-hosted IGUser has no account_type field (#218)")
			return jsonResponse(req, `{"id":"ig-2","username":"second","name":"Second Brand","profile_picture_url":"https://cdn.example/second.jpg"}`), nil
		default:
			t.Fatalf("Unified Login must not discover Facebook Pages: %s", req.URL.Path)
			return nil, nil
		}
	})}
	adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
	adapter.configID = "config-1"
	token := &TokenResult{AccessToken: "system-token", TokenType: "bearer", ExpiresIn: 5184000, Extra: map[string]string{"scope": "instagram_basic instagram_content_publish", "connection_type": "unified_login"}}
	options, err := adapter.ListAccountSelections(context.Background(), token)
	require.NoError(t, err)
	require.Len(t, options, 2)
	require.Equal(t, "ig-1", options[0].ID)
	require.Equal(t, "ig-2", options[1].ID)
	require.Equal(t, "second", options[1].Username)
	selected, err := adapter.SelectAccount(context.Background(), token, "ig-2")
	require.NoError(t, err)
	require.Equal(t, "ig-2", selected.AccountID)
	require.Equal(t, "second", selected.AccountUsername)
	require.Equal(t, "https://cdn.example/second.jpg", selected.AccountAvatarURL)
	require.Equal(t, "system-token", selected.Token.AccessToken)
	require.Equal(t, int64(5184000), int64(selected.Token.ExpiresIn))
	require.Equal(t, token.Extra["scope"], selected.Token.Extra["scope"])
	require.Equal(t, "unified_login", selected.CapabilityState["connection_type"])
	require.Equal(t, "professional", selected.CapabilityState["instagram_account_type"])
	require.NotContains(t, selected.CapabilityState, "facebook_page_id")
	selected.Token.Extra["scope"] = "changed"
	require.Equal(t, "instagram_basic instagram_content_publish", token.Extra["scope"])
	token.ExpiresIn = 0
	selected, err = adapter.SelectAccount(context.Background(), token, "ig-2")
	require.NoError(t, err)
	require.Equal(t, "system-token", selected.Token.AccessToken)
	require.Zero(t, selected.Token.ExpiresIn, "never-expiring system-user tokens must remain non-expiring")
	require.Equal(t, 3, firstPages)
	require.Equal(t, 3, nextPages)
	require.Equal(t, 2, profiles)
}

func TestInstagramUnifiedLoginValidatesSelectedProfile(t *testing.T) {
	for _, tc := range []struct {
		name      string
		body      string
		wantError string
	}{
		{name: "different identity", body: `{"id":"other"}`, wantError: "identity mismatch"},
		{name: "missing identity", body: `{"username":"brand"}`, wantError: "returned no id"},
		{name: "professional account", body: `{"id":"ig-1","username":"brand"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })
			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				if strings.HasSuffix(req.URL.Path, "/me/assigned_instagram_accounts") {
					return jsonResponse(req, `{"data":[{"id":"ig-1","username":"first"}]}`), nil
				}
				require.True(t, strings.HasSuffix(req.URL.Path, "/ig-1"))
				return jsonResponse(req, tc.body), nil
			})}
			adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
			adapter.configID = "config-1"
			selected, err := adapter.SelectAccount(context.Background(), &TokenResult{AccessToken: "system-token", Extra: map[string]string{"connection_type": "unified_login"}}, "ig-1")
			if tc.wantError != "" {
				require.ErrorContains(t, err, tc.wantError)
				require.Nil(t, selected)
			} else {
				require.NoError(t, err)
				require.Equal(t, "professional", selected.CapabilityState["instagram_account_type"])
			}
			require.Equal(t, 2, calls)
		})
	}
}

func TestInstagramUnifiedLoginRejectsAnUnsharedAccount(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		require.Contains(t, req.URL.Path, "/me/assigned_instagram_accounts")
		return jsonResponse(req, `{"data":[{"id":"ig-allowed","username":"allowed"}]}`), nil
	})}
	adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
	adapter.configID = "config-1"
	selected, err := adapter.SelectAccount(context.Background(), &TokenResult{AccessToken: "system-token", Extra: map[string]string{"connection_type": "unified_login"}}, "ig-unshared")
	require.ErrorContains(t, err, "was not shared")
	require.Nil(t, selected)
	require.Equal(t, 1, calls, "must reject before querying an unshared account")
}

func TestInstagramUnifiedLoginDiscoveryFailsClosed(t *testing.T) {
	for _, tc := range []struct {
		name     string
		body     string
		nextBody string
	}{
		{name: "empty assignments", body: `{"data":[]}`},
		{name: "provider error", body: `{"error":{"message":"Permission denied","type":"OAuthException","code":10}}`},
		{name: "later page fails", body: `{"data":[{"id":"ig-1"}],"paging":{"next":"https://graph.facebook.com/v25.0/me/assigned_instagram_accounts?after=next"}}`, nextBody: `{"error":{"message":"Permission denied","type":"OAuthException","code":10}}`},
		{name: "untrusted pagination", body: `{"data":[{"id":"ig-1"}],"paging":{"next":"https://untrusted.example/accounts"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })
			calls := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				calls++
				require.Equal(t, "graph.facebook.com", req.URL.Host)
				if req.URL.Query().Get("after") == "next" {
					return jsonResponse(req, tc.nextBody), nil
				}
				return jsonResponse(req, tc.body), nil
			})}
			adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
			adapter.configID = "config-1"
			options, err := adapter.ListAccountSelections(context.Background(), &TokenResult{AccessToken: "system-token", Extra: map[string]string{"connection_type": "unified_login"}})
			require.Error(t, err)
			require.Nil(t, options)
			if tc.nextBody != "" {
				require.Equal(t, 2, calls, "a later-page failure must discard the partial result")
			} else {
				require.Equal(t, 1, calls)
			}
		})
	}
}
func TestInstagramUnifiedLoginRequiresAccessToken(t *testing.T) {
	originalClient := httpClient
	t.Cleanup(func() { httpClient = originalClient })
	calls := 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		return jsonResponse(req, `{"data":[]}`), nil
	})}
	adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
	adapter.configID = "config-1"
	for _, token := range []*TokenResult{{Extra: map[string]string{"connection_type": "unified_login"}}, {AccessToken: " ", Extra: map[string]string{"connection_type": "unified_login"}}} {
		options, err := adapter.ListAccountSelections(context.Background(), token)
		require.ErrorContains(t, err, "requires an access token")
		require.Nil(t, options)
		selected, err := adapter.SelectAccount(context.Background(), token, "ig-1")
		require.ErrorContains(t, err, "requires an access token")
		require.Nil(t, selected)
	}
	require.Zero(t, calls, "invalid grants must be rejected before provider requests")
}

func TestInstagramConfiguredLoginSelectsDiscoveryByTokenType(t *testing.T) {
	t.Setenv("META_GRAPH_API_VERSION", "v25.0")
	adapters, _, err := BuildAdapterRegistry([]AppConfig{{
		Provider: "instagram", ClientID: "client-id", ClientSecret: "client-secret",
		RedirectURI: "https://app.example/api/v1/accounts/instagram/callback", ConfigID: "config-1",
	}}, RegistryOptions{})
	require.NoError(t, err)
	adapter, ok := adapters["instagram"].(*InstagramAdapter)
	require.True(t, ok)
	for _, tokenType := range []string{"USER", "SYSTEM_USER"} {
		t.Run(tokenType, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })
			inspections, pageReads, assignedReads := 0, 0, 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				switch req.URL.Path {
				case "/v25.0/oauth/access_token":
					return jsonResponse(req, `{"access_token":"configured-token","token_type":"bearer","expires_in":5184000}`), nil
				case "/v25.0/me/permissions":
					return jsonResponse(req, `{"data":[{"permission":"instagram_basic","status":"granted"}]}`), nil
				case "/v25.0/debug_token":
					inspections++
					require.Equal(t, "Bearer client-id|client-secret", req.Header.Get(headerAuthorization))
					require.Equal(t, "configured-token", req.URL.Query().Get("input_token"))
					require.Empty(t, req.URL.Query().Get(oauthParamAccessToken))
					return jsonResponse(req, `{"data":{"app_id":"client-id","is_valid":true,"type":"`+tokenType+`"}}`), nil
				case "/v25.0/me/accounts":
					pageReads++
					if tokenType == "SYSTEM_USER" {
						return jsonResponse(req, `{"data":[]}`), nil
					}
					return jsonResponse(req, `{"data":[{"id":"page-1","access_token":"page-token","instagram_business_account":{"id":"ig-1","username":"brand"}}]}`), nil
				case "/v25.0/me/assigned_instagram_accounts":
					assignedReads++
					return jsonResponse(req, `{"data":[{"id":"ig-1","username":"brand"}]}`), nil
				case "/v25.0/ig-1":
					return jsonResponse(req, `{"id":"ig-1","username":"brand"}`), nil
				default:
					t.Fatalf("unexpected request %s", req.URL.Path)
					return nil, nil
				}
			})}
			token, err := adapter.ExchangeCode(context.Background(), "auth-code", nil)
			require.NoError(t, err)
			options, err := adapter.ListAccountSelections(context.Background(), token)
			require.NoError(t, err)
			require.Len(t, options, 1)
			require.Equal(t, "ig-1", options[0].ID)
			selected, err := adapter.SelectAccount(context.Background(), token, options[0].ID)
			require.NoError(t, err)
			if tokenType == "USER" {
				require.Equal(t, 2, pageReads)
				require.Zero(t, assignedReads)
				require.Equal(t, "page-token", selected.Token.AccessToken)
				require.Equal(t, "page-1", selected.CapabilityState["facebook_page_id"])
			} else {
				require.Zero(t, pageReads)
				require.Equal(t, 2, assignedReads)
				require.Equal(t, "configured-token", selected.Token.AccessToken)
			}
			require.Equal(t, 1, inspections)
		})
	}
}

func TestInstagramConfiguredLoginRejectsUnverifiedToken(t *testing.T) {
	t.Setenv("META_GRAPH_API_VERSION", "v25.0")
	for _, tc := range []struct {
		name string
		body string
	}{
		{name: "different app", body: `{"data":{"app_id":"other-app","is_valid":true,"type":"SYSTEM_USER"}}`},
		{name: "revoked token", body: `{"data":{"app_id":"client-id","is_valid":false,"type":"SYSTEM_USER"}}`},
		{name: "unsupported token", body: `{"data":{"app_id":"client-id","is_valid":true,"type":"APP"}}`},
		{name: "missing token data", body: `{}`},
		{name: "provider error", body: `{"error":{"message":"Permission denied","code":10}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			originalClient := httpClient
			t.Cleanup(func() { httpClient = originalClient })
			inspections := 0
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				switch req.URL.Path {
				case "/v25.0/oauth/access_token":
					return jsonResponse(req, `{"access_token":"configured-token","token_type":"bearer","expires_in":5184000}`), nil
				case "/v25.0/me/permissions":
					return jsonResponse(req, `{"data":[]}`), nil
				case "/v25.0/debug_token":
					inspections++
					return jsonResponse(req, tc.body), nil
				default:
					t.Fatalf("unexpected request %s", req.URL.Path)
					return nil, nil
				}
			})}
			adapter := NewInstagramAdapter("client-id", "client-secret", "https://app.example/callback")
			adapter.configID = "config-1"
			token, err := adapter.ExchangeCode(context.Background(), "auth-code", nil)
			require.Error(t, err)
			require.Nil(t, token)
			require.Equal(t, 1, inspections)
			require.NotContains(t, err.Error(), "configured-token")
			require.NotContains(t, err.Error(), "client-secret")
		})
	}
}
