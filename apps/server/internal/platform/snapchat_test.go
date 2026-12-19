package platform

import (
	"net/http"
	"net/url"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSnapchatOAuthPublicProfile(t *testing.T) {
	const redirect = "https://post.example/api/v1/accounts/snapchat/callback"
	app := AppConfig{Provider: "snapchat", ClientID: "client", ClientSecret: "fixture", RedirectURI: redirect}
	require.Error(t, ValidateAppConfig(app))
	require.False(t, IsManagedProviderApp("snapchat", "oauth"))
	app.SnapchatPublicProfileApproved = true
	adapters, _, err := BuildAdapterRegistry([]AppConfig{app}, RegistryOptions{})
	require.NoError(t, err)
	a := adapters["snapchat"]
	auth, _ := a.GenerateAuthURL("state & value")
	parsed, err := url.Parse(auth)
	require.NoError(t, err)
	require.Equal(t, "https://accounts.snapchat.com/login/oauth2/authorize", parsed.Scheme+"://"+parsed.Host+parsed.Path)
	require.Equal(t, url.Values{"client_id": {"client"}, "scope": {"snapchat-profile-api"}, "response_type": {"code"}, "redirect_uri": {redirect}, "state": {"state & value"}}, parsed.Query())
	var requests int
	ReplaceHTTPClientForTest(t, &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		requests++
		if requests == 1 || requests == 2 || requests == 5 {
			require.Equal(t, "POST", r.Method)
			require.Equal(t, "https://accounts.snapchat.com/login/oauth2/access_token", r.URL.String())
			require.Equal(t, "application/x-www-form-urlencoded", r.Header.Get("Content-Type"))
			require.NoError(t, r.ParseForm())
			expected := url.Values{"client_id": {"client"}, "client_secret": {"fixture"}, "grant_type": {"authorization_code"}, "redirect_uri": {redirect}, "code": {"code"}}
			if requests == 2 {
				expected = url.Values{"client_id": {"client"}, "client_secret": {"fixture"}, "grant_type": {"refresh_token"}, "refresh_token": {"refresh"}}
			}
			require.Equal(t, expected, r.PostForm)
			switch requests {
			case 1:
				return jsonResponse(r, `{"access_token":"access","refresh_token":"refresh","token_type":"Bearer","expires_in":3600,"scope":"snapchat-profile-api"}`), nil
			case 2:
				return jsonResponse(r, `{"access_token":"renewed","refresh_token":"rotated","token_type":"Bearer","expires_in":3600,"scope":"snapchat-profile-api"}`), nil
			default:
				return jsonResponse(r, `{"access_token":"other","refresh_token":"other","token_type":"Bearer","expires_in":3600,"scope":"snapchat-marketing-api"}`), nil
			}
		}
		require.Equal(t, "GET", r.Method)
		require.Equal(t, "https://businessapi.snapchat.com/v1/public_profiles/my_profile", r.URL.String())
		require.Equal(t, "Bearer renewed", r.Header.Get("Authorization"))
		if requests == 3 {
			return jsonResponse(r, `{"request_status":"SUCCESS","public_profile":{"id":"ce641d8e-6cb7-4487-b07f-520bbd1783ae","snap_user_name":"studio","display_name":"Studio","profile_type":"PUBLIC_PROFILE"}}`), nil
		}
		return jsonResponse(r, `{"request_status":"SUCCESS","public_profile":{"id":"ce641d8e-6cb7-4487-b07f-520bbd1783ae","snap_user_name":"personal","profile_type":"PERSONAL"}}`), nil
	})})
	token, err := a.ExchangeCode(t.Context(), "code", nil)
	require.NoError(t, err)
	require.Equal(t, "snapchat-profile-api", token.Extra["scope"])
	token, err = a.RefreshToken(t.Context(), RefreshTokenInput{RefreshToken: token.RefreshToken})
	require.NoError(t, err)
	require.Equal(t, "rotated", token.RefreshToken)
	profile, err := a.GetProfile(t.Context(), token.AccessToken)
	require.NoError(t, err)
	require.Equal(t, &UserProfile{ID: "ce641d8e-6cb7-4487-b07f-520bbd1783ae", Username: "studio", DisplayName: "Studio"}, profile)
	_, err = a.GetProfile(t.Context(), token.AccessToken)
	require.Error(t, err)
	_, err = a.ExchangeCode(t.Context(), "code", nil)
	require.Error(t, err)
	require.Equal(t, 5, requests)
}
