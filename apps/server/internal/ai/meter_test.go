package ai

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/require"
)

// till notes what a call cost in the end.
type till struct{ settled []int64 }

func (m *till) Hold(context.Context, int64) (func(int64), error) {
	return func(amount int64) { m.settled = append(m.settled, amount) }, nil
}
func (*till) ReconcileImage(context.Context, int64) error { return nil }

func TestAFailedCallCostsNothingUnlessItMayHaveRun(t *testing.T) {
	request := GenerateRequest{Model: "gpt-6-luna", UserPrompt: "hello", MaxOutputTokens: 1000}
	free, held := int64(0), request.estimate()
	require.Positive(t, held)
	ask := func(t *testing.T, address string) int64 {
		meter := &till{}
		client, err := Account{Meter: meter}.Client(NewOpenRouter(OpenRouterConfig{APIKey: "test-key", BaseURL: address, MaxRetries: 1}))
		require.NoError(t, err)
		_, err = client.Generate(t.Context(), request)
		require.Error(t, err)
		require.Len(t, meter.settled, 1)
		return meter.settled[0]
	}
	for status, cost := range map[int]int64{
		http.StatusUnauthorized: free, http.StatusTooManyRequests: free, http.StatusInternalServerError: free,
		http.StatusBadGateway: free, http.StatusServiceUnavailable: free,
		http.StatusRequestTimeout: held, http.StatusGatewayTimeout: held, 524: held,
	} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Retry-After-Ms", "1")
				http.Error(w, `{"error":{"message":"no"}}`, status)
			}))
			defer server.Close()
			require.Equal(t, cost, ask(t, server.URL))
		})
	}
	t.Run("nobody listens", func(t *testing.T) {
		server := httptest.NewServer(http.NotFoundHandler())
		server.Close()
		require.Equal(t, free, ask(t, server.URL))
	})
	t.Run("the answer got lost", func(t *testing.T) {
		server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
			panic(http.ErrAbortHandler)
		}))
		defer server.Close()
		require.Equal(t, held, ask(t, server.URL))
	})
}
