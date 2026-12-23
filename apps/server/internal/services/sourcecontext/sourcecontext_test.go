package sourcecontext

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

type resolverFunc func(context.Context, string) ([]net.IPAddr, error)

func (function resolverFunc) LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error) {
	return function(ctx, host)
}

func TestLoadRejectsPrivateLocalCredentialsAndCustomPorts(t *testing.T) {
	t.Parallel()

	loader, err := New(Config{})
	require.NoError(t, err)

	tests := []struct {
		name string
		url  string
		want error
	}{
		{name: "loopback IPv4", url: "http://127.0.0.1/private", want: ErrURLNotPublic},
		{name: "private IPv4", url: "http://10.0.0.8/private", want: ErrURLNotPublic},
		{name: "loopback IPv6", url: "http://[::1]/private", want: ErrURLNotPublic},
		{name: "local hostname", url: "http://localhost/private", want: ErrURLNotPublic},
		{name: "credentials", url: "https://user:secret@example.com/private", want: ErrCredentialsNotAllowed},
		{name: "custom port", url: "https://example.com:8443/private", want: ErrCustomPortNotAllowed},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			_, loadErr := loader.Load(t.Context(), test.url)
			require.ErrorIs(t, loadErr, test.want)
		})
	}
}

func TestLoadRejectsDialTimeDNSRebinding(t *testing.T) {
	t.Parallel()

	var mutex sync.Mutex
	lookups := 0
	resolver := resolverFunc(func(context.Context, string) ([]net.IPAddr, error) {
		mutex.Lock()
		defer mutex.Unlock()
		lookups++
		if lookups == 1 {
			return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
		}
		return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
	})
	loader, err := newURLLoader(Config{Timeout: 250 * time.Millisecond}, resolver, nil)
	require.NoError(t, err)

	_, err = loader.Load(t.Context(), "http://rebind.example/article")
	require.ErrorIs(t, err, ErrFetchFailed)
	require.GreaterOrEqual(t, lookups, 2)
}

type roundTripperFunc func(*http.Request) (*http.Response, error)

func (function roundTripperFunc) RoundTrip(request *http.Request) (*http.Response, error) {
	return function(request)
}

func TestFetchKeepsLoaderLimits(t *testing.T) {
	t.Parallel()

	public := resolverFunc(func(_ context.Context, host string) ([]net.IPAddr, error) {
		if address := net.ParseIP(host); address != nil {
			return []net.IPAddr{{IP: address}}, nil
		}
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
	})
	loader, err := newURLLoader(Config{}, public, roundTripperFunc(func(request *http.Request) (*http.Response, error) {
		respond := func(status int, contentType, body string) (*http.Response, error) {
			return &http.Response{
				StatusCode: status, Header: http.Header{"Content-Type": {contentType}},
				Body: io.NopCloser(strings.NewReader(body)), ContentLength: -1, Request: request,
			}, nil
		}
		switch request.URL.Path {
		case "/to-private":
			response, respondErr := respond(http.StatusFound, "text/html", "")
			response.Header.Set("Location", "http://169.254.169.254/latest/meta-data")
			return response, respondErr
		case "/blocked":
			return respond(http.StatusForbidden, "text/html", "no")
		case "/large.css":
			return respond(http.StatusOK, "text/css", strings.Repeat("a", 65))
		default:
			return respond(http.StatusOK, "text/css; charset=utf-8", "a{color:red}")
		}
	}))
	require.NoError(t, err)
	css := FetchOptions{Accept: "text/css", MediaTypes: []string{"text/css"}, MaxBytes: 64}

	resource, err := loader.Fetch(t.Context(), "https://studio.example/site.css", css)
	require.NoError(t, err)
	require.Equal(t, "a{color:red}", string(resource.Body))

	_, err = loader.Fetch(t.Context(), "https://studio.example/to-private", css)
	require.ErrorIs(t, err, ErrURLNotPublic)

	_, err = loader.Fetch(t.Context(), "https://studio.example/large.css", css)
	require.ErrorIs(t, err, ErrResponseTooLarge)

	_, err = loader.Fetch(t.Context(), "https://studio.example/site.css", FetchOptions{MediaTypes: []string{"image/"}})
	require.ErrorIs(t, err, ErrUnsupportedContentType)

	_, err = loader.Fetch(t.Context(), "https://studio.example/blocked", css)
	var status *StatusError
	require.ErrorAs(t, err, &status)
	require.Equal(t, http.StatusForbidden, status.Code)
	require.ErrorIs(t, err, ErrHTTPStatus)
}
