package handlers

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"testing"

	"github.com/openpost/backend/internal/netguard"
	"github.com/stretchr/testify/require"
)

func TestMCPMediaRedirectChecksDestinationAndBoundsChain(t *testing.T) {
	disallowed := errors.New("destination rejected")
	handler := MCPHandler{
		mediaURLValidator: func(_ context.Context, destination *url.URL) error {
			if destination.Hostname() != "cdn.example" {
				return disallowed
			}
			return nil
		},
	}
	previous, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://media.example/image", nil)
	require.NoError(t, err)
	next, err := http.NewRequestWithContext(t.Context(), http.MethodGet, "https://cdn.example/image", nil)
	require.NoError(t, err)
	check := handler.remoteMediaHTTPClient().CheckRedirect
	require.NoError(t, check(next, []*http.Request{previous}))
	require.ErrorIs(t, check(previous, []*http.Request{next}), disallowed)

	chain := make([]*http.Request, 11)
	for i := range chain {
		chain[i] = previous
	}
	require.NoError(t, check(next, chain[:10]))
	require.ErrorIs(t, check(next, chain), netguard.ErrTooManyRedirects)
}
