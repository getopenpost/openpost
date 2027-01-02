package zernio

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

type resolver struct{}

func (resolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	ip := net.ParseIP("127.0.0.1")
	if host == "media.example" || host == "storage.example" {
		ip = net.ParseIP("8.8.8.8")
	}
	return []net.IPAddr{{IP: ip}}, nil
}

type exchange struct {
	request        string
	status         int
	body, location string
	check          func(*http.Request)
}

func mock(t *testing.T, calls ...exchange) *Client {
	t.Helper()
	c := New()
	c.policy.Resolver = resolver{}
	c.http.Transport = roundTrip(func(req *http.Request) (*http.Response, error) {
		t.Helper()
		require.NotEmpty(t, calls, "unexpected %s %s", req.Method, req.URL)
		step := calls[0]
		calls = calls[1:]
		target := req.URL.String()
		if req.URL.Host == "api.zernio.com" {
			require.Equal(t, "Bearer secret", req.Header.Get("Authorization"))
			require.True(t, strings.HasPrefix(target, "https://api.zernio.com/v2/"))
			target = req.URL.RequestURI()
		} else {
			require.Empty(t, req.Header.Get("Authorization"))
			require.Empty(t, req.Header.Get("Idempotency-Key"))
		}
		require.Equal(t, step.request, req.Method+" "+target)
		if step.check != nil {
			step.check(req)
		}
		if step.status == 0 {
			return nil, context.DeadlineExceeded
		}
		headers := http.Header{}
		if step.location != "" {
			headers.Set("Location", step.location)
		}
		return &http.Response{StatusCode: step.status, Header: headers, Body: io.NopCloser(strings.NewReader(step.body)), Request: req}, nil
	})
	t.Cleanup(func() { require.Empty(t, calls, "missing HTTP requests") })
	return c
}

const verified = `{"apiKeyId":"key1","key":{"id":"key1","permission":"read-write","scope":"full","profileIds":[]},"oauthToken":null,
"user":{"id":"user1"},"workspace":{"id":"ws1"},"access":{"readOnly":false,"disabledResourceGroups":["analytics"],"readOnlyResourceGroups":[]}}`

const instagramAccount = `{"id":"dest","profileId":"profile","platformUserId":"ig123","username":"handle","platform":"instagram","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active","profilePicture":"https://media.example/avatar.jpg"}`
const instagramHealth = `{"id":"dest","profileId":"profile","platform":"instagram","status":"warning","canPost":true,"needsReconnect":false,"tokenValid":true}`

func TestConnectedAccounts(t *testing.T) {
	c := mock(t,
		exchange{request: "GET /v2/auth/verify", status: 200, body: verified},
		exchange{request: "GET /v2/accounts/parked", status: 200, body: strings.NewReplacer("dest", "parked", "connected", "parked").Replace(instagramAccount)},
		exchange{request: "GET /v2/accounts/disabled", status: 200, body: strings.NewReplacer("dest", "disabled", "true", "false").Replace(instagramAccount)},
		exchange{request: "GET /v2/accounts/blocked", status: 200, body: strings.Replace(instagramAccount, "dest", "blocked", 1)},
		exchange{request: "GET /v2/accounts/blocked/health", status: 200, body: strings.NewReplacer("dest", "blocked", `"canPost":true`, `"canPost":false`).Replace(instagramHealth)},
		exchange{request: "GET /v2/accounts/dest", status: 200, body: instagramAccount},
		exchange{request: "GET /v2/accounts/dest/health", status: 200, body: instagramHealth},
	)
	id, dests, err := c.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "instagram", ProfileID: "profile", Status: "connected", AccountIDs: []string{"parked", "disabled", "blocked", "dest"}})
	require.NoError(t, err)
	require.Equal(t, Identity{UserID: "user1", WorkspaceID: "ws1"}, id)
	require.Equal(t, []Destination{{Platform: "instagram", ID: "dest", ProfileID: "profile", PlatformUserID: "ig123", Username: "handle", AvatarURL: "https://media.example/avatar.jpg", Features: FeatureAccess{Comments: write, Messages: write}}}, dests)
}

func TestRejectCredentialsBeforeProfiles(t *testing.T) {
	for _, test := range []struct {
		name, from, to string
		want           error
	}{
		{"OAuth", `"oauthToken":null`, `"oauthToken":{"clientId":"app"}`, ErrUnauthorized},
		{"read only key", "read-write", "read", ErrForbidden},
		{"viewer", "false", "true", ErrForbidden},
		{"disabled accounts", "analytics", "accounts", ErrForbidden},
		{"disabled publishing", "analytics", "publishing", ErrForbidden},
		{"read only publishing", `"readOnlyResourceGroups":[]`, `"readOnlyResourceGroups":["publishing"]`, ErrForbidden},
		{"read only accounts", `"readOnlyResourceGroups":[]`, `"readOnlyResourceGroups":["accounts"]`, ErrForbidden},
		{"reflected user", "user1", "secret", errResponse},
	} {
		t.Run(test.name, func(t *testing.T) {
			c := mock(t, exchange{request: "GET /v2/auth/verify", status: 200, body: strings.Replace(verified, test.from, test.to, 1)})
			_, _, err := c.Profiles(t.Context(), "secret")
			require.ErrorIs(t, err, test.want)
		})
	}
}

func TestNoRedirects(t *testing.T) {
	c := mock(t, exchange{request: "GET /v2/auth/verify", status: 302, location: "https://api.zernio.com/leaked?key=secret"})
	_, _, err := c.Profiles(t.Context(), "secret")
	require.Error(t, err)
	require.NotContains(t, err.Error(), "secret")
}

func TestWhatsAppConnectionRequiresMessageAccessNotPosting(t *testing.T) {
	const accountBody = `{"id":"wa","profileId":"profile","platformUserId":"+351123456789","username":"Business","platform":"whatsapp","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"}`
	for _, tt := range []struct {
		key   string
		count int
	}{{verified, 1}, {strings.Replace(verified, "analytics", "messages", 1), 0}} {
		c := mock(t,
			exchange{request: "GET /v2/auth/verify", status: 200, body: tt.key},
			exchange{request: "GET /v2/accounts/wa", status: 200, body: accountBody},
			exchange{request: "GET /v2/accounts/wa/health", status: 200, body: `{"id":"wa","profileId":"profile","platform":"whatsapp","status":"healthy","canPost":false,"tokenValid":true}`})
		_, destinations, err := c.ConnectedAccounts(t.Context(), "secret", Connection{Platform: "whatsapp", ProfileID: "profile", Status: "connected", AccountIDs: []string{"wa"}})
		require.NoError(t, err)
		require.Len(t, destinations, tt.count)
	}
}

func TestOnlyAnInvalidKeyIsRejected(t *testing.T) {
	for name, tc := range map[string]struct {
		status   int
		body     string
		rejected []string
	}{
		"invalid key":        {401, `{"error":{"code":"invalid_credentials"}}`, []string{"secret"}},
		"key without a code": {401, `{}`, []string{"secret"}},
		"account signed out": {401, `{"error":{"code":"account_disconnected"}}`, nil},
		"permission":         {403, `{"error":{"code":"forbidden"}}`, nil},
		"too many requests":  {429, `{}`, nil},
		"outage":             {503, `{}`, nil},
		"no answer":          {0, "", nil},
	} {
		t.Run(name, func(t *testing.T) {
			var rejected []string
			client := mock(t, exchange{request: "GET /v2/accounts", status: tc.status, body: tc.body}).
				OnRejected(func(key string) { rejected = append(rejected, key) })
			require.Error(t, client.get(t.Context(), "secret", "/accounts", &struct{}{}))
			require.Equal(t, tc.rejected, rejected)
		})
	}
}
