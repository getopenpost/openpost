package zernio

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

const callbackURL = "https://app.example/callback?state=nonce"
const launchResponse = `{"id":"c1","profileId":"profile","platform":"%s","status":"awaiting_authorization","authUrl":"%s","accountIds":[],"expiresAt":"2099-01-01T00:00:00Z"}`

func TestStartConnection(t *testing.T) {
	require.ElementsMatch(t, []string{"discord", "facebook", "googlebusiness", "instagram", "linkedin", "pinterest", "slack", "telegram", "threads", "tiktok", "whatsapp", "x", "youtube"}, ConnectionPlatforms())
	for _, tt := range []struct{ local, remote, method, login string }{
		{"instagram", "instagram", "", "https://www.instagram.com/oauth/authorize?client_id=client"},
		{"instagram", "instagram", "facebook_login", "https://www.facebook.com/v21.0/dialog/oauth?client_id=client"},
		{"facebook", "facebook", "", "https://www.facebook.com/dialog/oauth?client_id=client"},
		{"x", "twitter", "", "https://x.com/i/oauth2/authorize?state=nonce&redirect_uri=https%3A%2F%2Fzernio.com%2Fapi%2Fv1%2Fconnect%2Ftwitter%2Fcallback"},
		{"whatsapp", "whatsapp", "", "https://zernio.com/connect/whatsapp/embedded-signup?profileId=profile&connect_token=token&redirect_url=https%3A%2F%2Fapp.example%2Fcallback%3Fstate%3Dnonce"},
		{"slack", "slack", "", "https://slack.com/oauth/v2/authorize?state=nonce"},
		{"discord", "discord", "", "https://discord.com/oauth2/authorize?state=nonce"},
		{"linkedin", "linkedin", "", "https://zernio.com/connect/welcome?ticket=ticket"},
		{"googlebusiness", "googlebusiness", "", "https://accounts.google.com/o/oauth2/v2/auth?state=nonce"},
		{"threads", "threads", "", "https://www.threads.com/oauth/authorize?state=nonce"},
		{"pinterest", "pinterest", "", "https://www.pinterest.com/oauth/?state=nonce"},
		{"tiktok", "tiktok", "", "https://www.tiktok.com/v2/auth/authorize/?state=nonce"},
	} {
		t.Run(tt.local+tt.method, func(t *testing.T) {
			c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, tt.remote, tt.login), check: func(r *http.Request) {
				var body map[string]any
				require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
				want := map[string]any{"profileId": "profile", "platform": tt.remote, "hostedSelection": true, "redirectUrl": callbackURL}
				switch tt.local {
				case "instagram":
					want["loginMethod"] = "instagram_login"
					if tt.method != "" {
						want["loginMethod"] = tt.method
					}
				case "whatsapp":
					delete(want, "hostedSelection")
					want["signup"] = "hosted"
				}
				require.Equal(t, want, body)
			}})
			conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: tt.local, ProfileID: "profile", RedirectURL: callbackURL, LoginMethod: tt.method})
			require.NoError(t, err)
			require.Equal(t, Connection{ID: "c1", Platform: tt.local, ProfileID: "profile", Status: "awaiting_authorization", AuthURL: tt.login, ExpiresAt: time.Date(2099, 1, 1, 0, 0, 0, 0, time.UTC), AccountIDs: []string{}}, conn)
		})
	}
}

func TestTelegramCodeConnection(t *testing.T) {
	const response = `{"id":"c1","profileId":"profile","platform":"telegram","status":"awaiting_authorization","expiresAt":"2099-01-01T00:00:00Z","accessCode":{"code":"ZRN-ABC123","botUsername":"LateScheduleBot","instructions":["provider copy"]}}`
	input := ConnectionInput{Platform: "telegram", ProfileID: "profile"}
	c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: response, check: func(r *http.Request) {
		var body map[string]any
		require.NoError(t, json.NewDecoder(r.Body).Decode(&body))
		require.Equal(t, map[string]any{"profileId": "profile", "platform": "telegram"}, body)
	}})
	conn, err := c.StartConnection(t.Context(), "secret", input)
	require.NoError(t, err)
	require.Equal(t, "c1", conn.ID)
	require.Empty(t, conn.AuthURL)
	for _, invalid := range []string{
		strings.Replace(response, "LateScheduleBot", "AnotherBot", 1),
		strings.Replace(response, "ZRN-ABC123", "code @otherchannel", 1),
		strings.Replace(response, "ZRN-ABC123", "secret", 1),
		strings.Replace(response, "accessCode", "missing", 1),
		strings.Replace(response, "2099", "2000", 1),
		strings.Replace(response, `"accessCode"`, `"authUrl":"https://zernio.com/connect/welcome?ticket=1","accessCode"`, 1),
	} {
		client := mock(t, exchange{request: "POST /v2/connections", status: 201, body: invalid})
		rejected, err := client.StartConnection(t.Context(), "secret", input)
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, rejected)
	}
}

func TestStartInstagramLoginWithFragment(t *testing.T) {
	const login = "https://www.instagram.com/oauth/authorize/?client_id=client&redirect_uri=https%3A%2F%2Fzernio.com%2Fapi%2Fv1%2Fconnect%2Finstagram%2Fcallback&state=a%2Bb%3D"
	client := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, "instagram", login+"#section")})
	conn, err := client.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "instagram", ProfileID: "profile", RedirectURL: callbackURL})
	require.NoError(t, err)
	require.Equal(t, login, conn.AuthURL)
}

func TestInstagramFragmentDoesNotBypassLoginValidation(t *testing.T) {
	for _, login := range []string{
		"https://www.instagram.com/redirect?state=nonce#section",
		"https://www.instagram.com/oauth/authorize/?redirect_uri=https://example.com/callback#section",
		"https://www.instagram.com/oauth/authorize/?state=sec%72et#section",
		"https://www.instagram.com/oauth/authorize/#?state=nonce",
		"https://zernio.com/connect/welcome?ticket=abc#section",
	} {
		c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, "instagram", login)})
		conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "instagram", ProfileID: "profile", RedirectURL: callbackURL})
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, conn)
	}
}

func TestStartTikTokLoginWithTrailingCallbackSlash(t *testing.T) {
	const login = "https://www.tiktok.com/v2/auth/authorize?client_key=client&state=nonce&redirect_uri=https%3A%2F%2Fzernio.com%2Fapi%2Fv1%2Fconnect%2Ftiktok%2Fcallback%2F"
	c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, "tiktok", login)})
	conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "tiktok", ProfileID: "profile", RedirectURL: callbackURL})
	require.NoError(t, err)
	require.Equal(t, login, conn.AuthURL)
}

func TestTikTokLoginRejectsUntrustedCallback(t *testing.T) {
	for _, callback := range []string{
		"https://zernio.com.example/api/v1/connect/tiktok/callback/",
		"https://zernio.com/api/v1/connect/tiktok/callback//",
		"https://zernio.com/other/callback/",
		"https://zernio.com/api/v1/connect/tiktok/callback/?next=other",
		"https://zernio.com/api/v1/connect/tiktok/callback/&redirect_uri=https://example.com/callback",
	} {
		login := "https://www.tiktok.com/v2/auth/authorize?state=nonce&redirect_uri=" + callback
		c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, "tiktok", login)})
		conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "tiktok", ProfileID: "profile", RedirectURL: callbackURL})
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, conn)
	}
}

func TestRejectedConnectionInputsMakeNoRequests(t *testing.T) {
	c := mock(t)
	for _, input := range []ConnectionInput{
		{"bluesky", "p", callbackURL, ""}, {"telegram", "p", callbackURL, ""}, {"snapchat", "p", callbackURL, ""}, {"twitter", "p", callbackURL, ""},
		{"slack", "p", callbackURL, "facebook_login"}, {"instagram", "p", callbackURL, "unsupported"},
		{"instagram", "../other", callbackURL, ""}, {"x", "p", "javascript:alert(1)", ""}, {"x", "p", callbackURL + "secret", ""},
	} {
		_, err := c.StartConnection(t.Context(), "secret", input)
		require.ErrorIs(t, err, errRequest)
	}
	_, err := c.GetConnection(t.Context(), "secret", "../accounts")
	require.ErrorIs(t, err, errRequest)
}

func TestStartRejectsUntrustedLogin(t *testing.T) {
	for _, login := range []string{
		"http://x.com/i/oauth2/authorize?state=nonce",
		"https://x.com@example.com/i/oauth2/authorize?state=nonce",
		"https://x.com.evil.example/i/oauth2/authorize?state=nonce",
		"https://x.com:444/i/oauth2/authorize?state=nonce",
		"https://x.com/redirect?to=https://example.com",
		"https://x.com/i/oauth2/authorize?redirect_uri=https%3A%2F%2Fexample.com%2Fcallback",
		"https://x.com/i/oauth2/authorize?redirect_uri=https://zernio.com/api/v1/connect/twitter/callback&redirect_uri=https://example.com",
		"https://x.com/i/oauth2/authorize?state=sec%72et",
		"https://x.com/i/oauth2/authorize?state=nonce#fragment",
		"https://x.com/i/oauth2/authorize?redirect_uri=https://zernio.com/api/v1/connect/tiktok/callback/",
		"https://www.instagram.com/oauth/authorize?state=nonce",
		"https://zernio.com/connect/whatsapp/embedded-signup?token=token",
	} {
		c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: fmt.Sprintf(launchResponse, "twitter", login)})
		conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "x", ProfileID: "profile", RedirectURL: callbackURL})
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, conn)
	}
}

const completedConnection = `{"id":"c1","profileId":"profile","platform":"twitter","status":"connected","accountIds":["tweet"],"expiresAt":"2099-01-01T00:00:00Z"}`

func TestGetConnectionThenReadConfirmedAccounts(t *testing.T) {
	c := mock(t,
		exchange{request: "GET /v2/connections/c1", status: 200, body: completedConnection},
		exchange{request: "GET /v2/auth/verify", status: 200, body: verified},
		exchange{request: "GET /v2/accounts/tweet", status: 200, body: `{"id":"tweet","profileId":"profile","platformUserId":"123","username":"birds","platform":"twitter","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"}`},
		exchange{request: "GET /v2/accounts/tweet/health", status: 200, body: `{"id":"tweet","profileId":"profile","platform":"twitter","status":"healthy","canPost":true,"tokenValid":true}`})
	conn, err := c.GetConnection(t.Context(), "secret", "c1")
	require.NoError(t, err)
	require.Equal(t, "x", conn.Platform)
	require.Equal(t, []string{"tweet"}, conn.AccountIDs)
	id, dests, err := c.ConnectedAccounts(t.Context(), "secret", conn)
	require.NoError(t, err)
	require.Equal(t, Identity{UserID: "user1", WorkspaceID: "ws1"}, id)
	require.Equal(t, []Destination{{ID: "tweet", ProfileID: "profile", Platform: "x", PlatformUserID: "123", Username: "birds", Features: FeatureAccess{Comments: write, Messages: write}}}, dests)
}

func TestGetConnectionRejectsUnconfirmedAccounts(t *testing.T) {
	for _, tt := range []struct{ from, to string }{
		{"c1", "other"}, {"twitter", "x"}, {"twitter", "bluesky"}, {"connected", "failed"}, {"tweet", "../other"}, {"tweet", "secret"},
		{`["tweet"]`, `[]`}, {`["tweet"]`, `["tweet","tweet"]`},
	} {
		c := mock(t, exchange{request: "GET /v2/connections/c1", status: 200, body: strings.Replace(completedConnection, tt.from, tt.to, 1)})
		conn, err := c.GetConnection(t.Context(), "secret", "c1")
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, conn)
	}
}

func TestAccountAndHealthMustMatchConnection(t *testing.T) {
	for _, tt := range []struct {
		from, to string
		health   bool
	}{
		{"dest", "other", false}, {`"profile"`, `"other"`, false}, {"instagram", "facebook", false}, {"handle", "key-secret", false},
		{"avatar.jpg", "sec%72et.jpg", false},
		{"dest", "other", true}, {`"profile"`, `"other"`, true}, {"instagram", "facebook", true},
	} {
		steps := []exchange{{request: "GET /v2/auth/verify", status: 200, body: verified}, {request: "GET /v2/accounts/dest", status: 200, body: instagramAccount}}
		if tt.health {
			steps = append(steps, exchange{request: "GET /v2/accounts/dest/health", status: 200, body: instagramHealth})
		}
		last := &steps[len(steps)-1]
		last.body = strings.Replace(last.body, tt.from, tt.to, 1)
		c := mock(t, steps...)
		_, dests, err := c.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "instagram", ProfileID: "profile", Status: "connected", AccountIDs: []string{"dest"}})
		require.ErrorIs(t, err, errResponse)
		require.Nil(t, dests)
	}
}

func TestRotateExistingCredentialOnlyDestination(t *testing.T) {
	c := mock(t,
		exchange{request: "GET /v2/auth/verify", status: 200, body: verified},
		exchange{request: "GET /v2/accounts/social", status: 200, body: `{"id":"social","profileId":"p","platformUserId":"did:plc:abc","username":"sky","platform":"bluesky","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"}`},
		exchange{request: "GET /v2/accounts/social/health", status: 200, body: `{"id":"social","profileId":"p","platform":"bluesky","status":"warning","canPost":false,"tokenValid":true,"publishingRestriction":{"blocksPublishNow":true}}`})
	_, dests, err := c.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "bluesky", ProfileID: "p", Status: "connected", AccountIDs: []string{"social"}})
	require.NoError(t, err)
	require.Equal(t, []Destination{{ID: "social", ProfileID: "p", PlatformUserID: "did:plc:abc", Username: "sky", Platform: "bluesky", TemporarilyBlocked: true, Features: FeatureAccess{Comments: write, Messages: write}}}, dests)
}

func TestStartConnectionRequiresRequestedNetworkAndProfile(t *testing.T) {
	launch := fmt.Sprintf(launchResponse, "twitter", "https://x.com/i/oauth2/authorize?state=nonce")
	for _, tt := range []struct{ from, to string }{
		{"twitter", "linkedin"}, {`"profile"`, `"other"`}, {"2099", "2000"}, {"c1", "sec\u0072et"},
	} {
		c := mock(t, exchange{request: "POST /v2/connections", status: 201, body: strings.Replace(launch, tt.from, tt.to, 1)})
		conn, err := c.StartConnection(t.Context(), "secret", ConnectionInput{Platform: "x", ProfileID: "profile", RedirectURL: callbackURL})
		require.ErrorIs(t, err, errResponse)
		require.Empty(t, conn)
	}
}

func TestConnectedAccountsRequiresCurrentProfileAccess(t *testing.T) {
	c := mock(t, exchange{request: "GET /v2/auth/verify", status: 200, body: scopedKey})
	_, dests, err := c.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "instagram", ProfileID: "other", Status: "connected", AccountIDs: []string{"dest"}})
	require.ErrorIs(t, err, ErrForbidden)
	require.Nil(t, dests)
}
