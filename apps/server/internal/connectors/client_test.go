package connectors

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/platform"
	"github.com/stretchr/testify/require"
)

type resolverFunc func(context.Context, string) ([]net.IPAddr, error)

func (fn resolverFunc) LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error) {
	return fn(ctx, host)
}

func TestClientRejectsCredentialBearingRedirects(t *testing.T) {
	t.Parallel()

	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Fatal("redirect target must not receive connector credentials")
	}))
	defer target.Close()
	source := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		http.Redirect(response, request, target.URL, http.StatusTemporaryRedirect)
	}))
	defer source.Close()

	client := newPrivateTestClient(t, source.URL)
	_, err := client.Manifest(context.Background())
	require.ErrorContains(t, err, "HTTP status 307")
}

func TestClientDoesNotExposeMalformedRedirectLocation(t *testing.T) {
	t.Parallel()

	server := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		response.Header().Set("Location", "https://redirect.example/%zz?token=redirect-secret")
		response.WriteHeader(http.StatusFound)
	}))
	defer server.Close()

	client := newPrivateTestClient(t, server.URL)
	_, err := client.Manifest(context.Background())
	require.Error(t, err)
	require.NotContains(t, err.Error(), "redirect-secret")
}

func TestClientRejectsPrivateAddressOutsideConfiguredCIDR(t *testing.T) {
	t.Parallel()

	parsed, err := url.Parse("http://connector.test:8090")
	require.NoError(t, err)
	client, err := NewClient(InstallationConfig{
		ID: "blocked", BearerToken: "secret",
		Endpoint: EndpointConfig{
			Mode: TransportPrivateAllow, BaseURL: parsed.String(),
			AllowedHosts: []string{"connector.test"},
			AllowedCIDRs: []netip.Prefix{netip.MustParsePrefix("10.0.0.0/8")},
			AllowedPorts: []int{8090},
		},
	}, ClientOptions{Resolver: resolverFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
	})})
	require.NoError(t, err)
	_, err = client.Manifest(context.Background())
	require.ErrorIs(t, err, errConnectorAddressOutsideAllowlist)
	require.ErrorContains(t, err, "outside the private connector allowlist")
	require.NotContains(t, err.Error(), "connector.test")
}

func TestClientTransportErrorsOmitURLAndPreserveTimeoutAndCancellation(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer server.Close()

	client := newPrivateTestClient(t, server.URL)
	_, err := client.Manifest(ctx)
	require.ErrorIs(t, err, context.Canceled)
	require.NotContains(t, err.Error(), "connector.test")
	require.NotContains(t, err.Error(), "/v1/manifest")
}

func newPrivateTestClient(t *testing.T, rawURL string) *Client {
	t.Helper()
	parsed, err := url.Parse(rawURL)
	require.NoError(t, err)
	port, err := strconv.Atoi(parsed.Port())
	require.NoError(t, err)
	baseURL := "http://connector.test:" + parsed.Port()
	client, err := NewClient(InstallationConfig{
		ID: "directus-main", BearerToken: "connector-secret",
		Endpoint: EndpointConfig{
			Mode: TransportPrivateAllow, BaseURL: baseURL,
			AllowedHosts: []string{"connector.test"},
			AllowedCIDRs: []netip.Prefix{netip.MustParsePrefix("127.0.0.0/8")},
			AllowedPorts: []int{port},
		},
	}, ClientOptions{
		Timeout: 2 * time.Second,
		Resolver: resolverFunc(func(_ context.Context, host string) ([]net.IPAddr, error) {
			require.Equal(t, "connector.test", host)
			return []net.IPAddr{{IP: net.ParseIP(parsed.Hostname())}}, nil
		}),
	})
	require.NoError(t, err)
	return client
}

func TestConnectorBoundsInitialLookup(t *testing.T) {
	var deadline time.Time
	_, err := NewClient(InstallationConfig{ID: "test", BearerToken: "test-key", Endpoint: EndpointConfig{Mode: TransportPublicHTTPS, BaseURL: "https://connector.example"}}, ClientOptions{Timeout: time.Second, Resolver: resolverFunc(func(ctx context.Context, _ string) ([]net.IPAddr, error) {
		deadline, _ = ctx.Deadline()
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
	})})
	require.NoError(t, err)
	require.False(t, deadline.IsZero())
	require.LessOrEqual(t, time.Until(deadline), time.Second)
}

func TestConnectorKeepsStatusAndLongestCooldown(t *testing.T) {
	for _, test := range []struct {
		name, body string
		delay      time.Duration
	}{
		{"html", "<html>slow down</html>", time.Minute},
		{"oversize", strings.Repeat("x", (1<<20)+1), time.Minute},
		{"problem", `{"retry_after":90,"status":401}`, 90 * time.Second},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Retry-After", "60")
				w.WriteHeader(429)
				_, _ = w.Write([]byte(test.body))
			}))
			defer server.Close()
			_, err := newPrivateTestClient(t, server.URL).Operation(t.Context(), "operation")
			var failure *platform.HTTPError
			require.ErrorAs(t, connectorPublishError(err), &failure)
			require.Equal(t, 429, failure.StatusCode)
			require.Equal(t, test.delay, failure.RetryAfter)
			var provider *HTTPError
			require.ErrorAs(t, err, &provider)
			require.Equal(t, 429, provider.Problem.Status)
		})
	}
}

func TestConnectorKeepsWholeCharacters(t *testing.T) {
	state, err := publishResult(PublishResponse{Status: "pending", ProviderReference: strings.Repeat("x", 127) + "☀"}, "receipt")
	require.NoError(t, err)
	require.Equal(t, strings.Repeat("x", 127), state.ProviderState)
	require.Equal(t, strings.Repeat("x", 239), safeStatusDetail(strings.Repeat("x", 239)+"☀"))
}
