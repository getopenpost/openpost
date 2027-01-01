package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humaecho"
	"github.com/labstack/echo/v4"
	"github.com/stretchr/testify/require"
)

func TestServerErrorsWrittenAfterTheClientLeftAreClosedRequests(t *testing.T) {
	t.Parallel()
	e := echo.New()
	e.Use(RecordClientClosedRequests())
	api := humaecho.NewV4(e, huma.DefaultConfig("Test", "1.0.0"))
	huma.Register(api, huma.Operation{OperationID: "huma", Method: http.MethodGet, Path: "/huma"},
		func(context.Context, *struct{}) (*struct{}, error) {
			return nil, huma.Error500InternalServerError("could not load posts")
		})
	e.GET("/echo", func(c echo.Context) error { return c.Request().Context().Err() })
	e.GET("/unavailable", func(echo.Context) error { return echo.NewHTTPError(http.StatusServiceUnavailable) })
	e.GET("/missing", func(echo.Context) error { return echo.NewHTTPError(http.StatusNotFound) })
	e.GET("/failed", func(echo.Context) error { return echo.NewHTTPError(http.StatusInternalServerError) })

	left, leave := context.WithCancel(t.Context())
	leave()
	timedOut, stop := context.WithDeadline(t.Context(), time.Now().Add(-time.Second))
	defer stop()
	for _, tc := range []struct {
		name, path string
		ctx        context.Context
		status     int
	}{
		{"Huma handler, client left", "/huma", left, StatusClientClosedRequest},
		{"Echo handler, client left", "/echo", left, StatusClientClosedRequest},
		{"unavailable, client left", "/unavailable", left, StatusClientClosedRequest},
		{"client error, client left", "/missing", left, http.StatusNotFound},
		{"Huma handler, client waits", "/huma", t.Context(), http.StatusInternalServerError},
		{"Echo handler, client waits", "/failed", t.Context(), http.StatusInternalServerError},
		{"Echo handler, server timeout", "/echo", timedOut, http.StatusInternalServerError},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			e.ServeHTTP(response, httptest.NewRequestWithContext(tc.ctx, http.MethodGet, tc.path, nil))
			require.Equal(t, tc.status, response.Code, response.Body.String())
		})
	}
}
