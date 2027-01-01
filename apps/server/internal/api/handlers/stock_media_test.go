package handlers

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/openpost/backend/internal/api/middleware"
	"github.com/openpost/backend/internal/stockmedia"
	"github.com/openpost/backend/internal/testdb"
	"github.com/stretchr/testify/require"
	"github.com/uptrace/bun"
)

// countingStock is Pexels: it answers every request and counts it.
type countingStock struct{ calls atomic.Int64 }

func (s *countingStock) RoundTrip(req *http.Request) (*http.Response, error) {
	s.calls.Add(1)
	body := `{"page":1,"per_page":24,"total_results":0,"photos":[]}`
	if strings.Contains(req.URL.Path, "/photos/") {
		body = `{"id":1,"width":10,"height":10,"src":{"original":"https://images.pexels.com/1.jpeg"}}`
	}
	return &http.Response{StatusCode: http.StatusOK, Header: http.Header{}, Body: io.NopCloser(strings.NewReader(body))}, nil
}

// stockServer is one web replica behind a proxy at 10.0.0.2.
func stockServer(t *testing.T, db *bun.DB, provider *countingStock) *echo.Echo {
	t.Helper()
	handler := NewStockMediaHandler(db, true, "", "", "")
	handler.adapters["pexels"] = stockmedia.NewPexels("key", &http.Client{Transport: provider}, handler.spend)
	e := echo.New()
	middleware.UseTrustedProxies(e, []string{"10.0.0.0/24"})
	handler.RegisterRoutes(humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0")))
	return e
}

func stockRequest(t *testing.T, e *echo.Echo, peer, forwarded, query string) int {
	t.Helper()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/stock-media/search?provider=pexels&query="+query, nil)
	if query == "" {
		req = httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/stock-media/selections", strings.NewReader(`{"provider":"pexels","external_id":"photo:1"}`))
		req.Header.Set("Content-Type", "application/json")
	}
	req.RemoteAddr = peer + ":443"
	if forwarded != "" {
		req.Header.Set("X-Forwarded-For", forwarded)
		req.Header.Set("X-Real-Ip", forwarded)
	}
	rec := httptest.NewRecorder()
	e.ServeHTTP(rec, req)
	return rec.Code
}

func TestStockMediaLimitsBelongToOneVisitor(t *testing.T) {
	for _, tc := range []struct{ name, query string }{{"search", "desk"}, {"selection", ""}} {
		t.Run(tc.name, func(t *testing.T) {
			e := stockServer(t, testdb.New(t), &countingStock{})
			status := http.StatusOK
			for range 200 {
				if status = stockRequest(t, e, "10.0.0.2", "203.0.113.7", tc.query); status != http.StatusOK {
					break
				}
			}
			require.Equal(t, http.StatusTooManyRequests, status, "one visitor must reach a limit")
			require.Equal(t, http.StatusOK, stockRequest(t, e, "10.0.0.2", "198.51.100.4", tc.query), "another visitor keeps their own limit")
		})
	}
}

func TestStockMediaLimitIgnoresAnAddressTheVisitorChose(t *testing.T) {
	e := stockServer(t, testdb.New(t), &countingStock{})
	status := http.StatusOK
	for i := range 200 {
		if status = stockRequest(t, e, "203.0.113.7", fmt.Sprintf("198.51.100.%d", i), "desk"); status != http.StatusOK {
			break
		}
	}
	require.Equal(t, http.StatusTooManyRequests, status)
}

func TestStockProviderBudgetStopsCallsOnEveryReplica(t *testing.T) {
	db, provider := testdb.New(t), &countingStock{}
	replicas := []*echo.Echo{stockServer(t, db, provider), stockServer(t, db, provider)}
	require.Equal(t, http.StatusOK, stockRequest(t, replicas[0], "192.0.2.1", "", "cached"))

	refused := 0
	for visitor := range 60 {
		for search := range 10 {
			peer := fmt.Sprintf("203.0.113.%d", visitor)
			if stockRequest(t, replicas[search%2], peer, "", fmt.Sprintf("q%d-%d", visitor, search)) == http.StatusTooManyRequests {
				refused++
			}
		}
	}
	// Pexels allows 200 requests an hour for one key.
	require.LessOrEqual(t, provider.calls.Load(), int64(200))
	require.Positive(t, refused)
	require.Equal(t, http.StatusOK, stockRequest(t, replicas[1], "192.0.2.2", "", "cached"), "saved results cost the provider nothing")
}
