package netguard

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestTestsReachOnlyThisMachine(t *testing.T) {
	t.Parallel()
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	}))
	t.Cleanup(local.Close)

	for name, client := range map[string]*http.Client{
		"fixed host":           NewFixedHostClient(5 * time.Second),
		"cloned transport":     NewFixedHostClient(5*time.Second, WithTransport(CloneDefaultTransport())),
		"shared round tripper": NewFixedHostClient(5*time.Second, WithTransport(DefaultRoundTripper())),
		"an SDK's own client":  http.DefaultClient,
		"own dialer":           {Transport: &http.Transport{DialContext: NewDialer(time.Second).DialContext}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			require.NoError(t, fetch(t, client, local.URL))
			// An address reserved for documentation, which no server answers.
			require.ErrorIs(t, fetch(t, client, "http://192.0.2.1/"), ErrOtherMachine)
		})
	}

	// A guarded client already refuses every address of this machine.
	guarded := NewHTTPClient(5*time.Second, URLPolicy{AllowedSchemes: []string{"http"}})
	require.ErrorIs(t, fetch(t, guarded, "http://8.8.8.8/"), ErrOtherMachine)
}

func fetch(t *testing.T, client *http.Client, address string) error {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, address, nil)
	require.NoError(t, err)
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	return response.Body.Close()
}
