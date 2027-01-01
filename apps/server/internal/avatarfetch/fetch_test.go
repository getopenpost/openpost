package avatarfetch

import (
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/openpost/backend/internal/netguard"
	"github.com/stretchr/testify/require"
)

type resolverFunc func(context.Context, string) ([]net.IPAddr, error)

func (fn resolverFunc) LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error) {
	return fn(ctx, host)
}

func publicResolver() netguard.Resolver {
	return resolverFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("93.184.216.34")}}, nil
	})
}

func privateResolver() netguard.Resolver {
	return resolverFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("10.0.0.5")}}, nil
	})
}

func TestFetchRejectsCredentialedURL(t *testing.T) {
	t.Parallel()

	_, err := Fetch(context.Background(), "https://user:secret@example.com/photo.jpg", Bounds{
		Label: "profile photo", Timeout: 5 * time.Second, MaxBytes: 4 * 1024 * 1024, Resolver: publicResolver(),
	})
	require.ErrorContains(t, err, "credential")
}

func TestFetchRejectsNonPublicHost(t *testing.T) {
	t.Parallel()

	_, err := Fetch(context.Background(), "https://cdn.example/photo.jpg", Bounds{
		Label: "profile photo", Timeout: 5 * time.Second, MaxBytes: 4 * 1024 * 1024, Resolver: privateResolver(),
	})
	require.ErrorContains(t, err, "private or local")
}

func TestFetchValidatesEveryRedirect(t *testing.T) {
	t.Parallel()

	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		require.Equal(t, "cdn.example", req.URL.Hostname())
		return &http.Response{
			StatusCode: http.StatusFound,
			Header:     http.Header{"Location": []string{"http://169.254.169.254/latest/meta-data"}},
			Body:       http.NoBody,
			Request:    req,
		}, nil
	})}
	_, err := Fetch(context.Background(), "https://cdn.example/photo.jpg", Bounds{
		Label: "profile photo", Timeout: 5 * time.Second, MaxBytes: 4 * 1024 * 1024,
		Resolver: publicResolver(), Client: client,
	})
	require.Error(t, err)
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (fn roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return fn(req)
}

func TestFetchUsesPrivateRedirectPolicyAndBoundsRedirects(t *testing.T) {
	var calls int
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return nil }}
	client.Transport = roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if calls > 10 {
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("photo"))}, nil
		}
		return &http.Response{StatusCode: 302, Header: http.Header{"Location": {"https://cdn.example/again"}}, Body: http.NoBody, Request: req}, nil
	})
	_, err := Fetch(t.Context(), "https://cdn.example/start", Bounds{Resolver: publicResolver(), Client: client})
	require.ErrorContains(t, err, "redirect limit")
	require.Equal(t, 10, calls)
}

func TestFetchDoesNotMutateSharedClient(t *testing.T) {
	client := &http.Client{}
	client.Transport = roundTripFunc(func(_ *http.Request) (*http.Response, error) {
		require.Nil(t, client.CheckRedirect)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("photo"))}, nil
	})
	result, err := Fetch(t.Context(), "https://cdn.example/photo", Bounds{Resolver: publicResolver(), Client: client})
	require.NoError(t, err)
	require.Equal(t, []byte("photo"), result.Data)
}

func TestFetchTimeoutIncludesNameResolution(t *testing.T) {
	resolver := resolverFunc(func(ctx context.Context, _ string) ([]net.IPAddr, error) {
		deadline, ok := ctx.Deadline()
		require.True(t, ok)
		require.LessOrEqual(t, time.Until(deadline), time.Second)
		return nil, context.DeadlineExceeded
	})
	_, err := Fetch(t.Context(), "https://cdn.example/photo", Bounds{Resolver: resolver, Timeout: time.Second})
	require.Error(t, err)
}

func TestFetchAcceptsAVIFWithinMaxPixels(t *testing.T) {
	avifData, err := os.ReadFile(filepath.Join("..", "services", "themes", "testdata", "valid-rotated.avif"))
	require.NoError(t, err)
	client := &http.Client{Transport: roundTripFunc(func(_ *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(bytes.NewReader(avifData))}, nil
	})}
	result, err := Fetch(t.Context(), "https://cdn.example/avatar.avif", Bounds{
		Resolver: publicResolver(), Client: client, MaxPixels: 16_000_000,
	})
	require.NoError(t, err)
	require.Equal(t, avifData, result.Data)
}
