package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestEveryRouteKnowsTheRequestItAnswers(t *testing.T) {
	type seen struct {
		ip, agent       string
		secure, browser bool
		identified      bool
	}
	var got seen
	look := func(ctx context.Context) {
		got = seen{GetClientIP(ctx), GetUserAgent(ctx), IsSecureRequest(ctx), HasBrowserOrigin(ctx), NetworkCaller(ctx).Identified()}
	}
	e := echo.New()
	UseTrustedProxies(e, []string{"10.0.0.0/24"})
	e.GET("/plain", func(c echo.Context) error {
		look(c.Request().Context())
		return c.NoContent(http.StatusNoContent)
	})
	api := humaecho.NewV4(e, huma.DefaultConfig("Test", "1.0.0"))
	huma.Register(api, huma.Operation{OperationID: "typed", Method: http.MethodGet, Path: "/typed"},
		func(ctx context.Context, _ *struct{}) (*struct{}, error) { look(ctx); return nil, nil })

	for _, path := range []string{"/plain", "/typed"} {
		for _, tc := range []struct {
			name, peer, forwarded, proto, origin string
			want                                 seen
		}{
			{"behind the proxy", "10.0.0.2:1", "203.0.113.4", "https", "https://app.example.test", seen{"203.0.113.4", "agent", true, true, true}},
			{"direct caller naming itself", "203.0.113.9:1", "198.51.100.1", "https", "", seen{"203.0.113.9", "agent", false, false, true}},
			{"caller adding hops before the proxy", "10.0.0.2:1", "198.51.100.1, 203.0.113.4", "http", "", seen{"203.0.113.4", "agent", false, false, true}},
			{"IPv6", "[2001:db8::1]:1", "", "", "", seen{"2001:db8::1", "agent", false, false, true}},
			{"no address", "@", "", "", "", seen{"", "agent", false, false, false}},
		} {
			t.Run(path+"/"+tc.name, func(t *testing.T) {
				req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, path, nil)
				req.RemoteAddr = tc.peer
				for header, value := range map[string]string{
					"X-Forwarded-For": tc.forwarded, "X-Real-Ip": tc.forwarded, "X-Forwarded-Proto": tc.proto, "Origin": tc.origin, "User-Agent": "agent",
				} {
					if value != "" {
						req.Header.Set(header, value)
					}
				}
				got = seen{}
				rec := httptest.NewRecorder()
				e.ServeHTTP(rec, req)
				require.Equal(t, http.StatusNoContent, rec.Code)
				require.Equal(t, tc.want, got)
			})
		}
	}
}

// Proxies may add a line of their own instead of extending the one they got.
func TestRepeatedForwardingHeadersReadAsOneList(t *testing.T) {
	var ip string
	var secure bool
	e := echo.New()
	UseTrustedProxies(e, []string{"10.0.0.0/24"})
	e.GET("/", func(c echo.Context) error {
		ip, secure = GetClientIP(c.Request().Context()), IsSecureRequest(c.Request().Context())
		return c.NoContent(http.StatusNoContent)
	})
	for _, tc := range []struct {
		name           string
		forwarded      []string
		proto          []string
		client         string
		secureExpected bool
	}{
		{"the proxy's line comes last", []string{"198.51.100.1", "203.0.113.4"}, nil, "203.0.113.4", false},
		{"two proxies", []string{"198.51.100.1", "203.0.113.4, 10.0.0.3"}, nil, "203.0.113.4", false},
		{"an empty first line", []string{"", "203.0.113.4"}, nil, "203.0.113.4", false},
		{"one scheme, said twice", []string{"203.0.113.4"}, []string{"https", "https"}, "203.0.113.4", true},
		{"two schemes", []string{"203.0.113.4"}, []string{"https", "http"}, "203.0.113.4", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil)
			req.RemoteAddr = "10.0.0.2:1"
			req.Header["X-Forwarded-For"] = tc.forwarded
			req.Header["X-Forwarded-Proto"] = tc.proto
			e.ServeHTTP(httptest.NewRecorder(), req)
			require.Equal(t, tc.client, ip)
			require.Equal(t, tc.secureExpected, secure)
		})
	}
}
