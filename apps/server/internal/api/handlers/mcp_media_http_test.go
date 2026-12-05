package handlers

import (
	"net/http"
	"testing"

	"github.com/openpost/backend/internal/netguard"
	"github.com/stretchr/testify/require"
)

func TestMCPMediaRedirectChecksDestinationAndBoundsChain(t *testing.T) {
	// Use IP literals so the redirect policy can run without DNS or HTTP traffic.
	previous, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://1.1.1.1/image", nil)
	require.NoError(t, err)
	next, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://8.8.8.8/image", nil)
	require.NoError(t, err)
	local, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "http://127.0.0.1/image", nil)
	require.NoError(t, err)
	check := remoteMediaHTTPClient().CheckRedirect
	require.NoError(t, check(next, []*http.Request{previous}))
	require.ErrorContains(t, check(local, []*http.Request{previous}), "private or local address")

	chain := make([]*http.Request, 11)
	for i := range chain {
		chain[i] = previous
	}
	require.NoError(t, check(next, chain[:10]))
	require.ErrorIs(t, check(next, chain), netguard.ErrTooManyRedirects)
}
