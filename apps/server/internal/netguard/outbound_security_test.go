package netguard

import (
	"context"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return fn(req) }

func publicTestResolver() Resolver {
	return resolverFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
	})
}

func TestNewHTTPClientEnforcesDefaultRedirectLimit(t *testing.T) {
	t.Parallel()

	policy := URLPolicy{Label: "remote URL", AllowedSchemes: []string{"https"}, Resolver: publicTestResolver()}

	t.Run("five redirects succeed", func(t *testing.T) {
		t.Parallel()
		client := NewHTTPClient(5*time.Second, policy)
		hops := 0
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			hops++
			if hops <= DefaultMaxRedirects {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": {"https://example.test/hop/" + strconv.Itoa(hops)}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok")), Request: req}, nil
		})
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://example.test/start", nil)
		require.NoError(t, err)
		resp, err := client.Do(req)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.Equal(t, http.StatusOK, resp.StatusCode)
		require.Equal(t, DefaultMaxRedirects+1, hops)
	})

	t.Run("sixth redirect fails", func(t *testing.T) {
		t.Parallel()
		client := NewHTTPClient(5*time.Second, policy)
		hops := 0
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			hops++
			if hops <= 8 {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": {"https://example.test/hop/" + strconv.Itoa(hops)}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("ok")), Request: req}, nil
		})

		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://example.test/start", nil)
		require.NoError(t, err)
		resp, err := client.Do(req)
		if resp != nil {
			_ = resp.Body.Close()
		}
		require.ErrorIs(t, err, ErrTooManyRedirects)
		require.Equal(t, DefaultMaxRedirects+1, hops)
	})
}

func TestNewHTTPClientRefusesCrossOriginPOSTRedirectWithSecretOrBody(t *testing.T) {
	t.Parallel()

	policy := URLPolicy{Label: "remote URL", AllowedSchemes: []string{"https"}, Resolver: publicTestResolver()}

	for _, tc := range []struct {
		name     string
		method   string
		location string
		body     string
		header   string
		wantErr  error
	}{
		{
			name:     "307 POST with body and signature to foreign origin",
			method:   http.MethodPost,
			location: "https://attacker.test/steal",
			body:     "client_secret=top-secret",
			header:   "X-OpenPost-Signature",
			wantErr:  ErrCrossOriginRedirect,
		},
		{
			name:     "307 POST on same origin is still refused",
			method:   http.MethodPost,
			location: "https://issuer.test/oauth/token2",
			body:     "client_secret=top-secret",
			wantErr:  ErrRedirectDisallowedMethod,
		},
		{
			name:     "302 GET with Authorization to foreign origin",
			method:   http.MethodGet,
			location: "https://attacker.test/steal",
			header:   "Authorization",
			wantErr:  ErrCrossOriginRedirect,
		},
		{
			name:     "302 GET with signature header to foreign origin",
			method:   http.MethodGet,
			location: "https://attacker.test/steal",
			header:   "X-SSH-Signature",
			wantErr:  ErrCrossOriginRedirect,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			client := NewHTTPClient(5*time.Second, policy)
			var followed bool
			client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.URL.String() == tc.location {
					followed = true
					return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody, Request: req}, nil
				}
				status := http.StatusFound
				if tc.method == http.MethodPost {
					status = http.StatusTemporaryRedirect
				}
				return &http.Response{
					StatusCode: status,
					Header:     http.Header{"Location": {tc.location}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			})

			var reader io.Reader
			if tc.body != "" {
				reader = strings.NewReader(tc.body)
			}
			req, err := http.NewRequestWithContext(context.Background(), tc.method, "https://issuer.test/oauth/token", reader)
			require.NoError(t, err)
			if tc.header != "" {
				req.Header.Set(tc.header, "secret-value")
			}
			resp, err := client.Do(req)
			if resp != nil {
				_ = resp.Body.Close()
			}
			require.ErrorIs(t, err, tc.wantErr)
			require.False(t, followed)
		})
	}
}

func TestNewHTTPClientAllowsUncredentialedCrossOriginGETAndNoRedirectOption(t *testing.T) {
	t.Parallel()

	policy := URLPolicy{Label: "remote URL", AllowedSchemes: []string{"https"}, Resolver: publicTestResolver()}

	t.Run("uncredentialed GET follows cross-origin public redirect", func(t *testing.T) {
		t.Parallel()
		client := NewHTTPClient(5*time.Second, policy)
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Host == "short.test" {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": {"https://target.test/article"}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("article")), Request: req}, nil
		})
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://short.test/1", nil)
		require.NoError(t, err)
		req.Header.Set("Accept", "text/html")
		req.Header.Set("User-Agent", "OpenPost/1.0")
		resp, err := client.Do(req)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.Equal(t, http.StatusOK, resp.StatusCode)
		require.Equal(t, "target.test", resp.Request.URL.Host)
	})

	t.Run("WithNoRedirects returns 3xx directly", func(t *testing.T) {
		t.Parallel()
		client := NewHTTPClient(5*time.Second, policy, WithNoRedirects())
		calls := 0
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			calls++
			return &http.Response{
				StatusCode: http.StatusTemporaryRedirect,
				Header:     http.Header{"Location": {"https://other.test/next"}},
				Body:       http.NoBody,
				Request:    req,
			}, nil
		})
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://start.test/1", nil)
		require.NoError(t, err)
		resp, err := client.Do(req)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.Equal(t, http.StatusTemporaryRedirect, resp.StatusCode)
		require.Equal(t, 1, calls)
	})
}

func TestNewFixedHostClientDefaultsAndCrossOriginRefusal(t *testing.T) {
	t.Parallel()

	client := NewFixedHostClient(0)
	require.Equal(t, DefaultTimeout, client.Timeout)

	noTimeout := NewFixedHostClient(0, WithNoTimeout())
	require.Zero(t, noTimeout.Timeout)

	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path == "/same" {
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     http.Header{"Location": {"https://api.github.com/final"}},
				Body:       http.NoBody,
				Request:    req,
			}, nil
		}
		if req.URL.Path == "/cross" {
			return &http.Response{
				StatusCode: http.StatusFound,
				Header:     http.Header{"Location": {"https://other.example/steal"}},
				Body:       http.NoBody,
				Request:    req,
			}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody, Request: req}, nil
	})

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://api.github.com/same", nil)
	require.NoError(t, err)
	resp, err := client.Do(req)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, "/final", resp.Request.URL.Path)

	crossReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://api.github.com/cross", nil)
	require.NoError(t, err)
	crossResp, err := client.Do(crossReq)
	if crossResp != nil {
		_ = crossResp.Body.Close()
	}
	require.ErrorIs(t, err, ErrCrossOriginRedirect)
}

func TestRedirectsAlwaysStripRefererHeader(t *testing.T) {
	t.Parallel()

	policy := URLPolicy{Label: "remote URL", AllowedSchemes: []string{"https"}, Resolver: publicTestResolver()}

	t.Run("cross-origin redirect drops signed Referer", func(t *testing.T) {
		t.Parallel()
		client := NewHTTPClient(5*time.Second, policy)
		var secondReferer string
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Host == "short.test" {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": {"https://target.test/article"}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			}
			secondReferer = req.Header.Get("Referer")
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody, Request: req}, nil
		})
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://short.test/doc?sig=secret-signature", nil)
		require.NoError(t, err)
		resp, err := client.Do(req)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.Empty(t, secondReferer, "Referer must be deleted on redirects")
	})

	t.Run("same-origin redirect drops Referer", func(t *testing.T) {
		t.Parallel()
		client := NewFixedHostClient(5 * time.Second)
		var secondReferer string
		client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
			if req.URL.Path == "/start" {
				return &http.Response{
					StatusCode: http.StatusFound,
					Header:     http.Header{"Location": {"https://api.example.test/next"}},
					Body:       http.NoBody,
					Request:    req,
				}, nil
			}
			secondReferer = req.Header.Get("Referer")
			return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody, Request: req}, nil
		})
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://api.example.test/start?sig=secret", nil)
		require.NoError(t, err)
		resp, err := client.Do(req)
		require.NoError(t, err)
		require.NoError(t, resp.Body.Close())
		require.Empty(t, secondReferer, "Referer must be deleted on same-origin redirects")
	})
}

func TestWithCrossOriginGETRedirectsAllowsDiscoveryButBlocksCredentialsAndPOST(t *testing.T) {
	t.Parallel()

	client := NewFixedHostClient(5*time.Second, WithCrossOriginGETRedirects())
	var secondReferer string
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Host == "login.example.test" {
			status := http.StatusFound
			if req.Method == http.MethodPost {
				status = http.StatusTemporaryRedirect
			}
			return &http.Response{
				StatusCode: status,
				Header:     http.Header{"Location": {"https://idp.example.net" + req.URL.Path}},
				Body:       http.NoBody,
				Request:    req,
			}, nil
		}
		secondReferer = req.Header.Get("Referer")
		return &http.Response{StatusCode: http.StatusOK, Body: http.NoBody, Request: req}, nil
	})

	discoveryReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://login.example.test/.well-known/openid-configuration", nil)
	require.NoError(t, err)
	resp, err := client.Do(discoveryReq)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.Equal(t, "idp.example.net", resp.Request.URL.Host)
	require.Empty(t, secondReferer)

	credReq, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://login.example.test/userinfo", nil)
	require.NoError(t, err)
	credReq.Header.Set("Authorization", "Bearer secret")
	credResp, err := client.Do(credReq)
	if credResp != nil {
		_ = credResp.Body.Close()
	}
	require.ErrorIs(t, err, ErrCrossOriginRedirect)

	postReq, err := http.NewRequestWithContext(context.Background(), http.MethodPost, "https://login.example.test/token", strings.NewReader("code=abc"))
	require.NoError(t, err)
	postResp, err := client.Do(postReq)
	if postResp != nil {
		_ = postResp.Body.Close()
	}
	require.ErrorIs(t, err, ErrCrossOriginRedirect)
}

func TestNewFixedHostClientUsesDefaultTransportPerRequest(t *testing.T) {
	client := NewFixedHostClient(5 * time.Second)
	require.Nil(t, client.Transport)

	original := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original })

	var intercepted bool
	http.DefaultTransport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		intercepted = true
		return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: req}, nil
	})

	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://service.example.test/ping", nil)
	require.NoError(t, err)
	resp, err := client.Do(req)
	require.NoError(t, err)
	require.NoError(t, resp.Body.Close())
	require.True(t, intercepted, "NewFixedHostClient must observe replacements of http.DefaultTransport")

	intercepted = false
	req2, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://service.example.test/ping", nil)
	require.NoError(t, err)
	resp2, err := DefaultRoundTripper().RoundTrip(req2)
	require.NoError(t, err)
	require.NoError(t, resp2.Body.Close())
	require.True(t, intercepted, "DefaultRoundTripper must observe replacements of http.DefaultTransport")
}

func TestReadBoundedAndDecodeJSON(t *testing.T) {
	t.Parallel()

	data, err := ReadBounded(strings.NewReader("12345"), 5)
	require.NoError(t, err)
	require.Equal(t, []byte("12345"), data)

	_, err = ReadBounded(strings.NewReader("123456"), 5)
	require.ErrorIs(t, err, ErrResponseTooLarge)

	var decoded struct {
		ID string `json:"id"`
	}
	require.NoError(t, DecodeJSON(strings.NewReader(`{"id":"ok"}`), 32, &decoded))
	require.Equal(t, "ok", decoded.ID)

	err = DecodeJSON(strings.NewReader(`{"id":"`+strings.Repeat("x", 64)+`"}`), 32, &decoded)
	require.ErrorIs(t, err, ErrResponseTooLarge)
}
