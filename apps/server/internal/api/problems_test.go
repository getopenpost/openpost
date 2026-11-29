package api

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestServerFaultsNeverEchoTheirCause(t *testing.T) {
	InstallProblemDetails()
	e := echo.New()
	api := humaecho.NewV4WithGroup(e, e.Group("/api/v1"), huma.DefaultConfig("Test", "1.0.0"))
	register := func(path string, cause error) {
		huma.Register(api, huma.Operation{OperationID: path, Method: http.MethodGet, Path: "/" + path},
			func(context.Context, *struct{}) (*struct{}, error) { return nil, cause })
	}
	register("busy", fmt.Errorf("count media: %w", &pgconn.PgError{Code: "40P01", Message: "deadlock detected"}))
	register("broken", errors.New("pq: relation \"jobs\" does not exist"))

	busy := httptest.NewRecorder()
	e.ServeHTTP(busy, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/busy", nil))
	require.Equal(t, http.StatusServiceUnavailable, busy.Code, busy.Body.String())
	require.Equal(t, "5", busy.Header().Get("Retry-After"))
	require.Contains(t, busy.Body.String(), "Try again in a few seconds.")
	require.NotContains(t, busy.Body.String(), "deadlock")
	require.Contains(t, busy.Body.String(), `"code":"service_unavailable"`)

	broken := httptest.NewRecorder()
	e.ServeHTTP(broken, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/broken", nil))
	require.Equal(t, http.StatusInternalServerError, broken.Code, broken.Body.String())
	require.NotContains(t, broken.Body.String(), "relation")
	require.Contains(t, broken.Body.String(), `"code":"internal_error"`)
}
