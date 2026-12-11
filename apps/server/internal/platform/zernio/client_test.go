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

const verified = `{"apiKeyId":"key1","key":{"id":"key1","permission":"read-write"},"oauthToken":null,
"user":{"id":"user1"},"workspace":{"id":"ws1"},"access":{"readOnly":false,"disabledResourceGroups":["analytics"],"readOnlyResourceGroups":["accounts"]}}`

func TestDiscover(t *testing.T) {
	const eligible = `{"id":"dest","profileId":"profile","platformUserId":"ig123","username":"handle","platform":"instagram","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active","profilePicture":"https://media.example/avatar.jpg"}`
	const health = `{"id":"dest","profileId":"profile","platform":"instagram","status":"warning","canPost":true,"needsReconnect":false,"tokenValid":true}`
	c := mock(t,
		exchange{request: "GET /v2/auth/verify", status: 200, body: verified},
		exchange{request: "GET /v2/accounts?limit=100", status: 200, body: `{"pagination":{"hasMore":true,"nextCursor":"p+/="},"data":[` +
			strings.Replace(eligible, "connected", "parked", 1) + "," +
			strings.Replace(eligible, "instagram", "unknown", 1) + "," +
			strings.Replace(eligible, "true", "false", 1) + "," +
			strings.Replace(eligible, "dest", "blocked", 1) + `]}`},
		exchange{request: "GET /v2/accounts/blocked/health", status: 200, body: strings.Replace(strings.Replace(health, "dest", "blocked", 1), `"canPost":true`, `"canPost":false`, 1)},
		exchange{request: "GET /v2/accounts?cursor=p%2B%2F%3D&limit=100", status: 200, body: `{"pagination":{"hasMore":false,"nextCursor":null},"data":[` + eligible + `]}`},
		exchange{request: "GET /v2/accounts/dest/health", status: 200, body: health},
	)
	id, dests, err := c.Discover(t.Context(), "secret")
	require.NoError(t, err)
	require.Equal(t, Identity{UserID: "user1", WorkspaceID: "ws1"}, id)
	require.Equal(t, []Destination{{Platform: "instagram", ID: "dest", ProfileID: "profile", PlatformUserID: "ig123", Username: "handle", AvatarURL: "https://media.example/avatar.jpg", Features: FeatureAccess{Comments: write, Messages: write}}}, dests)
}

func TestRejectCredentialsBeforeDiscovery(t *testing.T) {
	for _, test := range []struct {
		name, from, to string
		want           error
	}{
		{"OAuth", `"oauthToken":null`, `"oauthToken":{"clientId":"app"}`, ErrUnauthorized},
		{"read only key", "read-write", "read", ErrForbidden},
		{"viewer", "false", "true", ErrForbidden},
		{"disabled accounts", "analytics", "accounts", ErrForbidden},
		{"disabled publishing", "analytics", "publishing", ErrForbidden},
		{"read only publishing", "accounts", "publishing", ErrForbidden},
	} {
		t.Run(test.name, func(t *testing.T) {
			c := mock(t, exchange{request: "GET /v2/auth/verify", status: 200, body: strings.Replace(verified, test.from, test.to, 1)})
			_, _, err := c.Discover(t.Context(), "secret")
			require.ErrorIs(t, err, test.want)
		})
	}
}

func TestNoRedirects(t *testing.T) {
	c := mock(t, exchange{request: "GET /v2/auth/verify", status: 302, location: "https://api.zernio.com/leaked?key=secret"})
	_, _, err := c.Discover(t.Context(), "secret")
	require.Error(t, err)
	require.NotContains(t, err.Error(), "secret")
}

func TestWhatsAppDiscoveryRequiresMessageAccessNotPosting(t *testing.T) {
	const accounts = `{"pagination":{"hasMore":false},"data":[{"id":"wa","profileId":"profile","platformUserId":"+351123456789","username":"Business","platform":"whatsapp","status":"connected","isEnabled":true,"isActive":true,"platformStatus":"active"}]}`
	for _, tt := range []struct {
		key   string
		count int
	}{{verified, 1}, {strings.Replace(verified, "analytics", "messages", 1), 0}} {
		c := mock(t,
			exchange{request: "GET /v2/auth/verify", status: 200, body: tt.key},
			exchange{request: "GET /v2/accounts?limit=100", status: 200, body: accounts},
			exchange{request: "GET /v2/accounts/wa/health", status: 200, body: `{"id":"wa","profileId":"profile","platform":"whatsapp","status":"healthy","canPost":false,"tokenValid":true}`})
		_, destinations, err := c.Discover(t.Context(), "secret")
		require.NoError(t, err)
		require.Len(t, destinations, tt.count)
	}
}
